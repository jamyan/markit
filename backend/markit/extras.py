import csv
import io
import os
from datetime import UTC, date, datetime, timedelta
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import update

from .auth import authenticated
from .db import accounts
from .domain import validate_tree
from .settings import validate_settings
from .store import locked_store, now, uid
from .tasks import TaskInput

router = APIRouter(dependencies=[Depends(authenticated)])
EXPORT_KINDS = ("categories", "lists", "tasks", "notifications")
PUSH_HOSTS = {
    "fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com",
    "notify.windows.com", "wns.windows.com",
}


def valid_endpoint(value):
    try:
        url = urlsplit(value)
        host = url.hostname or ""
        return (
            url.scheme == "https" and url.port in (None, 443) and not url.username
            and not url.password and not url.fragment and url.path.startswith("/")
            and (host in PUSH_HOSTS or host.endswith(".notify.windows.com"))
        )
    except ValueError:
        return False


class Subscription(BaseModel):
    endpoint: str = Field(max_length=4096)
    keys: dict[str, str]
    name: str = Field(default="Браузер", max_length=100)


@router.get("/push")
def push_status():
    with locked_store() as (store, _):
        return {
            "public_key": os.getenv("VAPID_PUBLIC_KEY", ""),
            "subscriptions": [{k: item[k] for k in ("id", "name")} for item in store.data["subscriptions"].values()],
        }


@router.post("/push/subscriptions")
def subscribe(body: Subscription):
    if not valid_endpoint(body.endpoint) or not all(1 <= len(body.keys.get(k, "")) <= 256 for k in ("auth", "p256dh")):
        raise ValueError("Некорректная подписка Web Push")
    with locked_store() as (store, _):
        existing = next((item for item in store.data["subscriptions"].values() if item["endpoint"] == body.endpoint), {})
        key = existing.get("id", uid())
        store.put("subscriptions", {"id": key, **body.model_dump()})
        return {"id": key}


@router.delete("/push/subscriptions/{key}")
def unsubscribe(key: str):
    with locked_store() as (store, _):
        store.remove("subscriptions", key)
    return {"ok": True}


def enqueue(store, title, body, task_id=None, due=None, key=None, url=None, reminder_index=None):
    key = key or uid()
    if key in store.data["notifications"]:
        return store.data["notifications"][key]
    return store.put("notifications", {
        "id": key, "title": title, "body": body, "task_id": task_id, "created_at": now(),
        "read_at": None, "due_at": due or now(), "delivery": {}, "status": "pending", "url": url,
        "reminder_index": reminder_index,
    })


@router.post("/push/test")
def test_push():
    with locked_store() as (store, _):
        if not store.data["subscriptions"]:
            raise HTTPException(409, "Сначала подпишите устройство")
        if not all(os.getenv(key) for key in ("VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT")):
            raise HTTPException(409, "Настройте VAPID на сервере")
        cutoff = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
        if any(item["title"] == "Тестовое уведомление Mark it" and item["created_at"] >= cutoff for item in store.data["notifications"].values()):
            raise HTTPException(429, "Повторите через минуту")
        return enqueue(store, "Тестовое уведомление Mark it", "Уведомления включены")


@router.post("/notifications/{key}/read")
def read_notification(key: str):
    with locked_store() as (store, _):
        item = store.data["notifications"].get(key)
        if item is None:
            raise HTTPException(404, "Уведомление не найдено")
        return store.put("notifications", {**item, "read_at": now()})


class Snooze(BaseModel):
    minutes: int = Field(ge=1, le=1440)


@router.post("/notifications/{key}/snooze")
def snooze(key: str, body: Snooze):
    with locked_store() as (store, _):
        item = store.data["notifications"].get(key)
        if item is None:
            raise HTTPException(404, "Уведомление не найдено")
        due = (datetime.now(UTC) + timedelta(minutes=body.minutes)).isoformat()
        return enqueue(store, item["title"], item["body"], item["task_id"], due)


@router.get("/export/json")
def export_json():
    with locked_store() as (store, account):
        return {"version": 1, "settings": account["settings"], **{kind: list(store.data[kind].values()) for kind in EXPORT_KINDS}}


@router.get("/export/csv")
def export_csv():
    output = io.StringIO()
    writer = csv.writer(output)
    keys = ("title", "description", "planned_date", "planned_time", "deadline", "priority", "completed_at", "deleted_at")
    writer.writerow(keys)
    with locked_store() as (store, _):
        for task in store.data["tasks"].values():
            row = []
            for key in keys:
                value = task.get(key)
                if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
                    value = "'" + value
                row.append(value)
            writer.writerow(row)
    return Response("\ufeff" + output.getvalue(), media_type="text/csv", headers={"Content-Disposition": 'attachment; filename="markit.csv"'})


def validated_export(body):
    if body.get("version") != 1 or not isinstance(body.get("settings"), dict):
        raise ValueError("Неизвестный формат экспорта")
    validate_settings(body["settings"])
    result = {}
    for kind in EXPORT_KINDS:
        if not isinstance(body.get(kind), list):
            raise ValueError(f"Отсутствует раздел {kind}")
        result[kind] = {}
        for item in body[kind]:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str) or str(UUID(item["id"])) != item["id"]:
                raise ValueError(f"Некорректный идентификатор в разделе {kind}")
            key = item["id"]
            if key in result[kind]:
                raise ValueError("Дублирующийся идентификатор")
            if kind == "tasks":
                model = TaskInput.model_validate(item)
                if not model.title.strip() or model.position is None:
                    raise ValueError("Некорректная задача")
                item = {**item, **model.model_dump(mode="json")}
                for field in ("occurrence", "generated_through", "series_anchor"):
                    if item.get(field) is not None:
                        value = item[field]
                        if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
                            raise ValueError("Некорректная дата экземпляра")
                for field in ("created_at", "updated_at", "deleted_at", "paused_at", "skipped_at"):
                    value = item.get(field)
                    if value is None and field not in ("created_at", "updated_at"):
                        continue
                    if not isinstance(value, str) or datetime.fromisoformat(value).tzinfo is None:
                        raise ValueError("Некорректная отметка времени задачи")
                if type(item.get("occurrence_number", 1)) is not int or item.get("occurrence_number", 1) < 0:
                    raise ValueError("Некорректный номер экземпляра")
                for field in ("series_id", "generated_from", "deleted_by"):
                    value = item.get(field)
                    if value is not None and (not isinstance(value, str) or str(UUID(value)) != value):
                        raise ValueError("Некорректный идентификатор серии")
                if item.get("generated_through") and not item.get("occurrence"):
                    raise ValueError("У серии нет начальной даты")
                template = item.get("series_template")
                if template is not None:
                    template_data = TaskInput.model_validate(template)
                    if not template_data.planned_date or not template_data.recurrence:
                        raise ValueError("Некорректный шаблон повторения")
                    item["series_template"] = template_data.model_dump(mode="json", exclude_unset=True)
            elif kind != "notifications":
                if not isinstance(item.get("name"), str) or not item["name"].strip() or type(item.get("position")) not in (int, float):
                    raise ValueError("Некорректная категория или список")
            else:
                if any(not isinstance(item.get(field), str) for field in ("title", "body", "due_at", "created_at")):
                    raise ValueError("Некорректное уведомление")
                item = {**item, "status": "done", "delivery": {}}
            result[kind][key] = item
    validate_tree(result["tasks"])
    for item in result["lists"].values():
        if item.get("category_id") not in result["categories"]:
            raise ValueError("Список ссылается на отсутствующую категорию")
    for item in result["tasks"].values():
        for kind, key in (("categories", "category_id"), ("lists", "list_id")):
            if item.get(key) and item[key] not in result[kind]:
                raise ValueError("Задача ссылается на отсутствующую категорию или список")
        if item.get("list_id") and result["lists"][item["list_id"]]["category_id"] != item.get("category_id"):
            raise ValueError("Категория задачи отличается от категории списка")
        if item.get("parent_id"):
            parent = result["tasks"][item["parent_id"]]
            if any(item.get(key) != parent.get(key) for key in ("category_id", "list_id")):
                raise ValueError("Подзадача находится вне родительского списка")
    return result


@router.post("/import/preview")
def preview(body: dict):
    return {kind: len(items) for kind, items in validated_export(body).items()}


@router.post("/import/restore")
def restore(body: dict):
    data = validated_export(body)
    with locked_store() as (store, account):
        for kind in (*EXPORT_KINDS, "requests"):
            for key in list(store.data.get(kind, {})):
                store.remove(kind, key)
        for kind, items in data.items():
            for item in items.values():
                store.put(kind, item)
        store.db.execute(update(accounts).where(accounts.c.id == account["id"]).values(settings=body["settings"]))
    return {"ok": True}

import csv
import io
from datetime import date, datetime
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from sqlalchemy import update

from .auth import authenticated
from .db import accounts
from .domain import validate_tree
from .settings import current_settings, validate_settings
from .store import locked_store
from .tasks import TaskInput

router = APIRouter(dependencies=[Depends(authenticated)])
EXPORT_KINDS = ("categories", "lists", "tasks")


@router.get("/export/json")
def export_json():
    with locked_store() as (store, account):
        return {"version": 1, "settings": current_settings(account["settings"]), **{kind: list(store.data[kind].values()) for kind in EXPORT_KINDS}}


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
                item.pop("reminders", None)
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
            else:
                if not isinstance(item.get("name"), str) or not item["name"].strip() or type(item.get("position")) not in (int, float):
                    raise ValueError("Некорректная категория или список")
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
        store.db.execute(update(accounts).where(accounts.c.id == account["id"]).values(settings=current_settings(body["settings"])))
    return {"ok": True}

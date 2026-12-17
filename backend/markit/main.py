import os
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, FiniteFloat
from sqlalchemy import select, update

from .auth import authenticated, router as auth_router
from .db import Session, accounts
from .domain import descendants
from .extras import router as extras_router
from .settings import current_settings, validate_settings
from .store import locked_store, now, uid
from .sync import SyncOperation, account_owner, apply_sync, fingerprint, task_id_available
from .tasks import TaskInput, complete, edit_series, ensure_completion_successor, generate_scheduled, make_task, move_schedule_controller, next_position, save_task

ORIGIN = os.getenv("APP_ORIGIN", "http://localhost:5173").rstrip("/")
app = FastAPI(title="Mark it", docs_url=None, redoc_url=None, openapi_url=None)
api = APIRouter(prefix="/api")
secured = APIRouter(dependencies=[Depends(authenticated)])


@app.middleware("http")
async def protect(request: Request, call_next):
    if request.method not in {"GET", "HEAD", "OPTIONS"} and request.headers.get("origin") != ORIGIN:
        response = JSONResponse({"detail": "Недопустимый источник запроса"}, status_code=403)
    else:
        response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    return response


@app.exception_handler(ValueError)
async def validation_error(_request, error):
    return JSONResponse({"detail": str(error)}, status_code=422)


@api.get("/health")
def health():
    with Session() as db:
        db.execute(select(accounts.c.id).limit(1)).first()
    return {"ok": True}


@secured.get("/state")
def state(since: str | None = None):
    with locked_store() as (store, account):
        generate_scheduled(store, account["settings"])
        snapshot = {
            **{key: sorted(store.data[key].values(), key=lambda item: item["id"]) for key in ("tasks", "lists", "categories")},
            "settings": current_settings(account["settings"]),
            "owner": account_owner(store, account["id"]),
        }
        revision = fingerprint(snapshot)
        return Response(status_code=304) if since == revision else {**snapshot, "revision": revision}


@secured.post("/tasks", status_code=201)
def create_task(body: TaskInput, request: Request):
    if body.completed_at is not None:
        raise ValueError("Создайте задачу перед её завершением")
    with locked_store() as (store, _):
        key = request.headers.get("Idempotency-Key")
        if key and len(key) <= 100:
            from uuid import NAMESPACE_URL, uuid5
            record_id = str(uuid5(NAMESPACE_URL, key))
            existing = store.data.get("requests", {}).get(record_id)
            if existing is not None:
                result = store.data["tasks"].get(existing["task_id"])
                if result is None:
                    raise HTTPException(410, "Задача уже удалена")
                return result
            task = save_task(store, make_task(body.model_dump(mode="json", exclude_unset=True), store))
            store.put("requests", {"id": record_id, "task_id": task["id"]})
            return task
        return save_task(store, make_task(body.model_dump(mode="json", exclude_unset=True), store))


def get_item(store, kind, key, include_deleted=False):
    item = store.data[kind].get(key)
    if item is None or (item.get("deleted_at") and not include_deleted):
        raise HTTPException(404, "Объект не найден")
    return item


@secured.patch("/tasks/{key}")
def update_task(key: str, body: TaskInput, request: Request, scope: Literal["current", "future", "all"] = "current"):
    values = body.model_dump(mode="json", exclude_unset=True)
    with locked_store() as (store, account):
        original = get_item(store, "tasks", key)
        expected = request.headers.get("If-Match")
        if expected is not None and expected.strip('"') != original["updated_at"]:
            raise HTTPException(409, "Задача уже изменена на другом устройстве")
        return patch_task(store, account["settings"], original, values, scope)


def patch_task(store, settings, original, values, scope):
    completion = values.pop("completed_at", ...)
    if "category_id" in values and "list_id" not in values and values["category_id"] != original["category_id"]:
        values["list_id"] = None
    task = edit_series(store, original, values, scope)
    if completion is not ...:
        if completion:
            apply_completion(store, task, settings, False)
        else:
            reopen(store, task)
        task = store.data["tasks"][task["id"]]
    return task


def mark_deleted(store, kind, key, marker):
    item = store.data[kind][key]
    if not item.get("deleted_at"):
        store.put(kind, {**item, "deleted_at": now(), "deleted_by": marker})


def delete_task_tree(store, key, marker):
    for child in [key, *descendants(store.data["tasks"], key)]:
        mark_deleted(store, "tasks", child, marker)


@secured.delete("/tasks/{key}")
def delete_task(key: str):
    with locked_store() as (store, _):
        get_item(store, "tasks", key, True)
        delete_task_tree(store, key, key)
    return {"ok": True}


def restore_items(store, marker):
    for kind in ("categories", "lists", "tasks"):
        for item in list(store.data[kind].values()):
            if item.get("deleted_by") == marker:
                store.put(kind, {**item, "deleted_at": None, "deleted_by": None})


def require_root_delete(item):
    if not item.get("deleted_at") or item.get("deleted_by") != item["id"]:
        raise HTTPException(409, "Сначала восстановите или удалите объект, который помещён в корзину вместе с содержимым")


def apply_completion(store, task, settings, confirm, timestamp=None):
    tasks = store.data["tasks"]
    pending = [
        key for key in descendants(tasks, task["id"])
        if not any(tasks[key].get(field) for field in ("completed_at", "deleted_at", "skipped_at"))
    ]
    if pending and not confirm:
        raise HTTPException(409, "У задачи остались открытые подзадачи")
    return complete(store, task, settings, timestamp=timestamp)


def reopen(store, task):
    for item in list(store.data["tasks"].values()):
        if item.get("generated_from") == task["id"] and item.get("occurrence_number", 0):
            if (
                item.get("completed_at") or item.get("skipped_at") or item.get("deleted_at")
                or item["updated_at"] != item["created_at"] or descendants(store.data["tasks"], item["id"])
            ):
                raise HTTPException(409, "Следующее повторение уже изменено")
            store.remove("tasks", item["id"])
    return store.put("tasks", {**task, "completed_at": None, "skipped_at": None, "updated_at": now()})


@secured.post("/tasks/{key}/{action}")
def task_action(key: str, action: Literal["restore", "complete", "reopen", "duplicate", "purge", "skip", "pause", "resume"], confirm: bool = False):
    with locked_store() as (store, account):
        return apply_task_action(store, account["settings"], key, action, confirm)


def apply_task_action(store, settings, key, action, confirm, requested_ids=None, timestamp=None):
    task = get_item(store, "tasks", key, action in {"restore", "purge"})
    if action in {"restore", "purge"}:
        require_root_delete(task)
        if action == "restore":
            parent = task.get("parent_id")
            if parent:
                get_item(store, "tasks", parent)
            for kind, field in (("lists", "list_id"), ("categories", "category_id")):
                if task.get(field):
                    get_item(store, kind, task[field])
            restore_items(store, key)
            return store.data["tasks"][key]
        doomed = [key, *descendants(store.data["tasks"], key)]
        for child in reversed(doomed):
            move_schedule_controller(store, store.data["tasks"][child], doomed)
            store.remove("tasks", child)
        return {"ok": True}
    if action == "complete":
        return apply_completion(store, task, settings, confirm, timestamp)
    if action == "skip":
        if not task.get("recurrence"):
            raise HTTPException(409, "У задачи нет повторения")
        return complete(store, task, settings, "skipped_at", timestamp)
    if action == "reopen":
        return reopen(store, task)
    if action in {"pause", "resume"}:
        if not task.get("series_id"):
            raise HTTPException(409, "У задачи нет повторения")
        for item in list(store.data["tasks"].values()):
            if item.get("series_id") == task["series_id"]:
                applies = action == "resume" and item.get("paused_at") and not item.get("deleted_at") and not item.get("series_ended")
                updated = store.put("tasks", {**item, "paused_at": now() if action == "pause" else None})
                if applies:
                    ensure_completion_successor(store, updated, settings)
        return store.data["tasks"][key]
    requested_ids = requested_ids or {}
    copies = {}
    for original_id in [key, *descendants(store.data["tasks"], key)]:
        original = store.data["tasks"][original_id]
        if original["deleted_at"] or (original_id != key and original["parent_id"] not in copies):
            continue
        values = TaskInput.model_validate(original).model_dump(mode="json")
        values.update(position=None, completed_at=None, parent_id=copies.get(original["parent_id"], original["parent_id"]))
        copy = make_task(values, store)
        if original_id in requested_ids:
            copy["id"] = requested_ids[original_id]
            task_id_available(store, copy["id"])
        duplicate = save_task(store, copy)
        copies[original_id] = duplicate["id"]
    return store.data["tasks"][copies[key]]


@secured.post("/sync/tasks")
def sync_task(body: SyncOperation, account: Annotated[dict, Depends(authenticated)]):
    with locked_store() as (store, locked_account):
        if locked_account is None or locked_account["id"] != account["id"]:
            raise HTTPException(403, "Учётная запись изменилась")
        return apply_sync(store, locked_account, body, patch_task, delete_task_tree, apply_task_action)


class GroupInput(BaseModel):
    name: str = Field(default="", max_length=200)
    color: str = Field(default="#606f85", pattern=r"^#[0-9a-fA-F]{6}$")
    icon: str = Field(default="folder", max_length=80)
    category_id: str | None = None
    position: FiniteFloat | None = None
    archived_at: datetime | None = None
    collapsed: bool = False


@secured.post("/{kind}", status_code=201)
def create_group(kind: Literal["categories", "lists"], body: GroupInput):
    with locked_store() as (store, _):
        item = {"id": uid(), **body.model_dump(mode="json"), "deleted_at": None}
        item["position"] = next_position(store.data[kind]) if item["position"] is None else item["position"]
        return save_group(store, kind, item)


def save_group(store, kind, item):
    item["name"] = item["name"].strip()
    if not item["name"]:
        raise ValueError("Укажите название")
    if kind == "lists":
        get_item(store, "categories", item.get("category_id"))
        for task in list(store.data["tasks"].values()):
            if task["list_id"] == item["id"] and task["category_id"] != item["category_id"]:
                store.put("tasks", {**task, "category_id": item["category_id"], "updated_at": now()})
    return store.put(kind, item)


@secured.patch("/{kind}/{key}")
def update_group(kind: Literal["categories", "lists"], key: str, body: GroupInput):
    with locked_store() as (store, _):
        original = get_item(store, kind, key)
        changes = body.model_dump(mode="json", exclude_unset=True)
        if changes.get("position", 0) is None:
            changes.pop("position")
        return save_group(store, kind, {**original, **changes})


@secured.delete("/{kind}/{key}")
def delete_group(kind: Literal["categories", "lists"], key: str, strategy: Literal["trash", "inbox", "move"] = "trash", target: str | None = None):
    with locked_store() as (store, _):
        original = get_item(store, kind, key, True)
        if original["deleted_at"]:
            return {"ok": True}
        field = "category_id" if kind == "categories" else "list_id"
        if strategy == "move":
            get_item(store, kind, target)
            if key == target:
                raise ValueError("Выберите другое место назначения")
        else:
            target = None
        for task in list(store.data["tasks"].values()):
            if task[field] != key:
                continue
            if strategy == "trash":
                mark_deleted(store, "tasks", task["id"], key)
            else:
                destination = store.data["lists"].get(target, {})
                category_id = target if kind == "categories" else destination.get("category_id", original["category_id"] if strategy == "move" else None)
                list_id = task["list_id"] if kind == "categories" and target else target if kind == "lists" else None
                store.put("tasks", {**task, "category_id": category_id, "list_id": list_id, "updated_at": now()})
        if kind == "categories":
            for item in list(store.data["lists"].values()):
                if item["category_id"] == key:
                    if strategy == "move":
                        store.put("lists", {**item, "category_id": target})
                    else:
                        mark_deleted(store, "lists", item["id"], key)
        mark_deleted(store, kind, key, key)
    return {"ok": True}


@secured.post("/{kind}/{key}/{action}")
def group_action(kind: Literal["categories", "lists"], key: str, action: Literal["restore", "purge"]):
    with locked_store() as (store, _):
        item = get_item(store, kind, key, True)
        require_root_delete(item)
        if action == "restore":
            if kind == "lists":
                get_item(store, "categories", item["category_id"])
            restore_items(store, key)
            return store.data[kind][key]
        field = "category_id" if kind == "categories" else "list_id"
        for task in list(store.data["tasks"].values()):
            if task[field] == key:
                store.remove("tasks", task["id"])
        if kind == "categories":
            for item in list(store.data["lists"].values()):
                if item["category_id"] == key:
                    store.remove("lists", item["id"])
        store.remove(kind, key)
        return {"ok": True}


@secured.patch("/settings")
def settings(values: dict):
    validate_settings(values)
    with locked_store() as (store, account):
        result = current_settings({**account["settings"], **values})
        store.db.execute(update(accounts).where(accounts.c.id == account["id"]).values(settings=result))
        return result


api.include_router(auth_router)
api.include_router(extras_router)
api.include_router(secured)
app.include_router(api)

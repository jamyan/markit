from datetime import UTC, datetime
from hashlib import sha256
from json import dumps
from typing import Literal
from uuid import UUID

from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, Field, ValidationError
from sqlalchemy import insert, select

from .db import sync_owners, sync_receipts
from .domain import descendants
from .store import strip_legacy_fields, uid
from .tasks import TASK_FIELDS, TaskInput, make_task, save_task

LOCATION = {"category_id", "list_id", "parent_id"}
STATUS = {"completed_at", "skipped_at"}
VERSION_FIELDS = set(TASK_FIELDS) | STATUS | {"position", "paused_at", "deleted_at", "deleted_by", "series_id"}


class SyncOperation(BaseModel):
    owner: UUID
    id: UUID
    task_id: UUID
    action: Literal["create", "patch", "delete", "complete", "reopen", "restore", "purge", "skip", "pause", "resume", "duplicate"]
    data: dict = Field(default_factory=dict)
    base: dict | None = None
    related: dict[str, dict] | None = None
    createdAt: AwareDatetime | None = None
    scope: Literal["current", "future", "all"] = "current"
    force: bool = False
    confirm: bool = False


def fingerprint(data):
    return sha256(dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def account_owner(store, account_id):
    owner = store.db.scalar(select(sync_owners.c.owner).where(sync_owners.c.account_id == account_id))
    if owner is None:
        owner = uid()
        store.db.execute(insert(sync_owners).values(account_id=account_id, owner=owner))
    return owner


def conflict(message):
    raise HTTPException(409, message)


def task_id_available(store, key):
    if key in store.data["tasks"] or key in store.data.get("task_tombstones", {}):
        conflict("Идентификатор задачи уже использован")


def validated_values(data):
    try:
        return TaskInput.model_validate(data).model_dump(mode="json", exclude_unset=True)
    except ValidationError as error:
        raise HTTPException(422, "; ".join(item["msg"] for item in error.errors())) from error


def require_location(store, task):
    parent_id = task.get("parent_id")
    if parent_id:
        parent = store.data["tasks"].get(parent_id)
        if parent is None or parent.get("deleted_at"):
            conflict("Родительская задача недоступна")
        task = parent
    list_id = task.get("list_id")
    category_id = task.get("category_id")
    if list_id:
        folder = store.data["lists"].get(list_id)
        if folder is None or folder.get("deleted_at"):
            conflict("Список назначения недоступен")
        category_id = folder["category_id"]
    if category_id:
        category = store.data["categories"].get(category_id)
        if category is None or category.get("deleted_at"):
            conflict("Категория назначения недоступна")


def comparison_value(item, field):
    value = item.get(field)
    if field in STATUS | {"deleted_at", "paused_at"}:
        return bool(value)
    if field in {"planned_time", "recurrence"}:
        # Legacy and projected records can omit defaults or seconds.
        try:
            return getattr(TaskInput.model_validate({field: value}), field)
        except ValidationError:
            return value
    return value


def differs(first, second, field):
    return comparison_value(first, field) != comparison_value(second, field)


def check_version(operation, task, values):
    if operation.base is None or operation.base.get("id") != task["id"]:
        conflict("Нет базовой версии задачи")
    if operation.force:
        return
    if operation.action == "patch" and operation.scope == "current":
        fields = set(values)
        if LOCATION & fields:
            fields |= LOCATION
        if STATUS & fields:
            fields |= STATUS
    elif operation.action in {"complete", "reopen", "skip"}:
        fields = STATUS | {"recurrence", "series_id", "paused_at"}
    else:
        fields = VERSION_FIELDS
    if any(differs(task, operation.base, field) and (
        field not in values or differs(task, values, field) or field in LOCATION
    ) for field in fields):
        conflict("Задача изменена на другом устройстве")


def check_related(store, operation, task, values):
    if operation.related is None or operation.force:
        return
    tasks = store.data["tasks"]
    keys = set()
    if operation.action in {"delete", "purge", "duplicate", "restore"} or LOCATION & values.keys():
        keys.update(descendants(tasks, task["id"]))
    if operation.action == "delete":
        keys = {key for key in keys if not tasks[key].get("deleted_at")}
    if operation.action == "restore":
        keys = {key for key in keys if tasks[key].get("deleted_by") == task["id"]}
    fields = LOCATION | {"deleted_at"} if operation.scope == "current" and LOCATION & values.keys() else VERSION_FIELDS
    series_id = task.get("series_id")
    if series_id and (operation.action in {"pause", "resume"} or operation.scope != "current"):
        boundary = task.get("occurrence") or task.get("planned_date") or ""
        keys.update(
            key for key, item in tasks.items()
            if key != task["id"] and item.get("series_id") == series_id
            and (
                operation.action in {"pause", "resume"} or (
                    not item.get("deleted_at")
                    and not any(item.get(field) for field in STATUS)
                    and (operation.scope == "all" or (item.get("occurrence") or "") >= boundary)
                )
            )
            and (key in operation.related or not item.get("generated_from") or item["updated_at"] != item["created_at"])
        )
    if keys - operation.related.keys() or any(
        any(differs(tasks[key], operation.related[key], field) for field in fields)
        for key in keys
    ):
        conflict("Связанные задачи изменены на другом устройстве")


def duplicate_ids(data):
    ids = data.get("ids", {})
    if not isinstance(ids, dict):
        raise HTTPException(422, "Неверные идентификаторы копий")
    try:
        result = {str(UUID(key)): str(UUID(value)) for key, value in ids.items()}
    except (AttributeError, ValueError, TypeError) as error:
        raise HTTPException(422, "Неверные идентификаторы копий") from error
    if len(set(result.values())) != len(result):
        raise HTTPException(422, "Идентификаторы копий должны быть уникальными")
    return result


def run_operation(store, settings, operation, patch_task, delete_task_tree, task_action):
    key = str(operation.task_id)
    action = operation.action
    task = store.data["tasks"].get(key)
    if action == "create":
        task_id_available(store, key)
        values = validated_values(operation.data)
        if values.get("completed_at") is not None:
            raise HTTPException(422, "Создайте задачу перед её завершением")
        require_location(store, values)
        return save_task(store, {**make_task(values, store), "id": key})
    if task is None or (task.get("deleted_at") and action not in {"purge", "restore"}):
        conflict("Задача была удалена")
    values = validated_values(operation.data) if action == "patch" else {}
    check_version(operation, task, values)
    check_related(store, operation, task, values)
    if action == "patch":
        destination = {**task, **values}
        if "category_id" in values and "list_id" not in values and values["category_id"] != task["category_id"]:
            destination["list_id"] = None
        require_location(store, destination)
        return patch_task(store, settings, task, values, operation.scope)
    if action == "delete":
        delete_task_tree(store, key, key)
        return store.data["tasks"][key]
    if action in {"restore", "duplicate"}:
        require_location(store, task)
    ids = duplicate_ids(operation.data) if action == "duplicate" else None
    # Clamp future client clocks while preserving the offline completion day.
    timestamp = min(operation.createdAt, datetime.now(UTC)).astimezone(UTC).isoformat() if operation.createdAt else None
    result = task_action(store, settings, key, action, operation.confirm, ids, timestamp)
    return result if action != "purge" else None


def apply_sync(store, account, operation, patch_task, delete_task_tree, task_action):
    owner = account_owner(store, account["id"])
    if owner != str(operation.owner):
        raise HTTPException(403, "Операция сохранена для другой учётной записи")
    receipt_id = str(operation.id)
    signature = fingerprint(operation.model_dump(mode="json"))
    receipt = store.db.execute(select(sync_receipts).where(
        sync_receipts.c.owner == owner, sync_receipts.c.id == receipt_id,
    )).mappings().one_or_none()
    if receipt is not None:
        if receipt["fingerprint"] != signature:
            conflict("Идентификатор операции уже связан с другим изменением")
        result = receipt["result"]
        for task in (result["task"], *result["changes"].values()):
            if task:
                strip_legacy_fields(task)
        current = {key: store.data["tasks"].get(key) for key in result["changes"]}
        return {**result, "current": current}
    result = run_operation(store, account["settings"], operation, patch_task, delete_task_tree, task_action)
    changes = {key: store.data["tasks"].get(key) for key in store.changed_tasks}
    result = {"task": result, "changes": changes}
    store.db.execute(insert(sync_receipts).values(owner=owner, id=receipt_id, fingerprint=signature, result=result))
    return result

from datetime import date, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, FiniteFloat, field_validator, model_validator

from .domain import descendants, validate_tree
from .recurrence import next_date, normalize_rule
from .store import now, uid

TASK_FIELDS = (
    "title", "description", "category_id", "list_id", "parent_id", "planned_date", "planned_time",
    "deadline", "priority", "recurrence", "reminders",
)


class Reminder(BaseModel):
    kind: Literal["planned", "deadline", "absolute", "overdue"]
    minutes_before: int = Field(default=0, ge=0, le=10 * 365 * 1440)
    at: datetime | None = None
    daily: bool = False

    @model_validator(mode="after")
    def validate_absolute_time(self):
        if self.kind == "absolute" and self.at is None:
            raise ValueError("Укажите дату и время напоминания")
        return self


class TaskInput(BaseModel):
    model_config = ConfigDict(extra="ignore")
    title: str = Field(default="", max_length=500)
    description: str = Field(default="", max_length=100000)
    category_id: str | None = None
    list_id: str | None = None
    parent_id: str | None = None
    planned_date: date | None = None
    planned_time: time | None = None
    deadline: date | None = None
    priority: int = Field(default=0, ge=0, le=3)
    position: FiniteFloat | None = None
    completed_at: datetime | None = None
    recurrence: dict | None = None
    reminders: list[Reminder] = Field(default_factory=list, max_length=100)

    @field_validator("recurrence")
    @classmethod
    def rule(cls, value):
        return normalize_rule(value) if value else None

    @field_validator("planned_time")
    @classmethod
    def local_wall_time(cls, value):
        if value is not None and value.tzinfo is not None:
            raise ValueError("Время задачи задаётся в часовом поясе приложения")
        return value


def next_position(items):
    return max((item["position"] for item in items.values()), default=-1) + 1


def make_task(values, store):
    tasks = store.data["tasks"]
    stamp = now()
    return {
        **TaskInput().model_dump(mode="json"),
        "position": next_position(tasks), "created_at": stamp, "updated_at": stamp, "deleted_at": None,
        **values, "id": uid(),
    }


def place(task, store):
    tasks = store.data["tasks"]
    key = task["id"]
    if not task["title"].strip():
        raise ValueError("Укажите название задачи")
    task["title"] = task["title"].strip()
    if task.get("position") is None:
        task["position"] = next_position(tasks)
    validate_tree({**tasks, key: task})
    parent = task.get("parent_id")
    if parent:
        original = tasks[parent]
        if original.get("deleted_at"):
            raise ValueError("Родительская задача удалена")
        task.update(category_id=original["category_id"], list_id=original["list_id"])
    if task.get("list_id"):
        target = store.data["lists"].get(task["list_id"])
        if target is None or target.get("deleted_at"):
            raise ValueError("Список недоступен")
        task["category_id"] = target["category_id"]
    if task.get("category_id"):
        target = store.data["categories"].get(task["category_id"])
        if target is None or target.get("deleted_at"):
            raise ValueError("Категория недоступна")
    if task.get("recurrence") and not task.get("planned_date"):
        raise ValueError("Для повторения назначьте дату")
    return task


def save_task(store, task, preserve_series=False):
    tasks = store.data["tasks"]
    previous = tasks.get(task["id"], {})
    place(task, store)
    if not preserve_series and (previous.get("recurrence") != task.get("recurrence") or (task.get("recurrence") and not task.get("series_id"))):
        task.update(
            series_id=uid() if task.get("recurrence") else None,
            occurrence=task.get("planned_date"),
            generated_through=task.get("planned_date"),
            occurrence_number=1,
            series_template={field: task[field] for field in TASK_FIELDS} if task.get("recurrence") else None,
        )
    task["updated_at"] = now()
    store.put("tasks", task)
    if any(previous.get(field) != task.get(field) for field in ("list_id", "category_id")):
        for key in descendants(tasks, task["id"]):
            store.put("tasks", {**tasks[key], "list_id": task["list_id"], "category_id": task["category_id"], "updated_at": now()})
    return task


def edit_series(store, original, values, scope):
    task = {**original, **values}
    series_id = original.get("series_id")
    if not series_id:
        return save_task(store, task)
    tasks = store.data["tasks"]
    members = [
        item for item in tasks.values()
        if item.get("series_id") == series_id and not item.get("deleted_at")
    ]
    controller = next((
        item for item in tasks.values()
        if item.get("series_id") == series_id and item.get("generated_through")
        and not item.get("series_ended")
        and (not item.get("deleted_at") or item.get("deleted_by") == item["id"])
    ), None)
    if scope == "current":
        if (original.get("recurrence") or {}).get("mode") == "completion":
            if original.get("recurrence") != task.get("recurrence"):
                raise ValueError("Для изменения правила серии после выполнения выберите этот и следующие экземпляры")
        if original.get("generated_through") and not original.get("series_template"):
            task["series_template"] = {field: original[field] for field in TASK_FIELDS}
        return save_task(store, task, preserve_series=True)

    changed = {key: value for key, value in values.items() if value != original.get(key)}
    result = save_task(store, task, preserve_series=True)
    if not changed:
        return result
    boundary = original.get("occurrence") or original.get("planned_date") or ""
    if scope == "all":
        boundary = min((item.get("occurrence") or item.get("planned_date") or boundary for item in members), default=boundary)
    propagating = {key: value for key, value in changed.items() if key not in {"planned_date", "position", "deadline", "reminders", "parent_id", "recurrence"}}
    for item in members:
        if item["id"] == original["id"] or item.get("completed_at") or item.get("skipped_at"):
            continue
        if (item.get("occurrence") or "") < boundary:
            continue
        if propagating:
            save_task(store, {**tasks[item["id"]], **propagating}, preserve_series=True)
    if "recurrence" not in changed and controller is not None:
        template = controller.get("series_template") or {field: controller[field] for field in TASK_FIELDS}
        for field in propagating:
            if field in TASK_FIELDS:
                template[field] = result[field]
        store.put("tasks", {**tasks[controller["id"]], "series_template": template})
        return tasks[result["id"]]
    if "recurrence" not in changed:
        return result

    if controller is not None and controller["id"] != result["id"]:
        store.put("tasks", {**tasks[controller["id"]], "series_ended": True})
    for item in members:
        if (
            item["id"] == result["id"] or item.get("completed_at") or item.get("skipped_at")
            or (item.get("occurrence") or "") < boundary
        ):
            continue
        if item.get("generated_from") and item["updated_at"] == item["created_at"] and not descendants(tasks, item["id"]):
            store.put("tasks", {
                **tasks[item["id"]], "deleted_at": now(), "deleted_by": item["id"],
                "series_id": None, "recurrence": None,
            })
    anchor = result.get("planned_date")
    updated = {
        **result,
        "series_template": {field: result[field] for field in TASK_FIELDS} if result.get("recurrence") else None,
        "series_anchor": anchor,
        "occurrence": anchor,
        "generated_through": anchor if result.get("recurrence") else None,
        "series_ended": False,
    }
    if not result.get("recurrence"):
        updated["series_id"] = None
    return store.put("tasks", updated)


def move_schedule_controller(store, task, excluded):
    rule = (task.get("series_template") or task).get("recurrence")
    if not rule or rule["mode"] != "schedule" or not task.get("generated_through") or task.get("series_ended"):
        return
    alternate = min(
        (
            item for item in store.data["tasks"].values()
            if item["id"] not in excluded and not item.get("deleted_at")
            and item.get("series_id") == task["series_id"]
        ),
        key=lambda item: item["occurrence"],
        default=None,
    )
    if alternate is None:
        return
    store.put("tasks", {
        **alternate,
        "series_anchor": task.get("series_anchor") or task["occurrence"],
        "generated_through": task["generated_through"],
        "series_template": task.get("series_template") or {field: task[field] for field in TASK_FIELDS},
    })
    store.put("tasks", {**task, "generated_through": None})


def today(settings):
    return datetime.now(ZoneInfo(settings.get("timezone", "Asia/Irkutsk"))).date()


def spawn_occurrence(store, task, day, number):
    values = {field: task[field] for field in TASK_FIELDS}
    if not number and task.get("series_template"):
        values.update(task["series_template"])
    delta = day - date.fromisoformat(values["planned_date"])
    values["planned_date"] = day.isoformat()
    if values["deadline"]:
        values["deadline"] = (date.fromisoformat(values["deadline"]) + delta).isoformat()
    values["reminders"] = [
        {**reminder, "at": (datetime.fromisoformat(reminder["at"]) + delta).isoformat()}
        if reminder.get("at") else reminder
        for reminder in values["reminders"]
    ]
    result = make_task(values, store)
    result.update(series_id=task["series_id"], occurrence=day.isoformat(), occurrence_number=number, generated_from=task["id"])
    return store.put("tasks", place(result, store))


def complete(store, task, settings, status="completed_at", timestamp=None):
    if task.get("completed_at") or task.get("skipped_at"):
        return task
    task = {**task, status: timestamp or now(), "updated_at": now()}
    store.put("tasks", task)
    ensure_completion_successor(store, task, settings)
    return task


def ensure_completion_successor(store, task, settings):
    rule = task.get("recurrence")
    timestamp = task.get("completed_at") or task.get("skipped_at")
    if timestamp and rule and rule["mode"] == "completion" and not task.get("paused_at"):
        if any(item.get("generated_from") == task["id"] for item in store.data["tasks"].values()):
            return
        count = rule.get("count")
        number = task.get("occurrence_number", 1) + 1
        if count is None or number <= count:
            timezone = ZoneInfo(settings.get("timezone", "Asia/Irkutsk"))
            anchor = datetime.fromisoformat(timestamp).astimezone(timezone).date()
            next_day = next_date(anchor, anchor, {**rule, "count": None})
            if next_day:
                spawn_occurrence(store, task, next_day, number)


def generate_scheduled(store, settings):
    tasks = store.data["tasks"]
    horizon = today(settings) + timedelta(days=30)
    occupied = {(item.get("series_id"), item.get("occurrence")) for item in tasks.values()}
    for task in list(tasks.values()):
        rule = (task.get("series_template") or task).get("recurrence")
        if not rule or rule["mode"] != "schedule" or not task.get("generated_through"):
            continue
        if (task.get("deleted_at") and task.get("deleted_by") != task["id"]) or task.get("paused_at") or task.get("series_ended"):
            continue
        source = task.get("series_template") or task
        parent = tasks.get(source.get("parent_id"))
        if source.get("parent_id") and (parent is None or parent.get("deleted_at")):
            continue
        location = parent or source
        group = store.data["lists"].get(location.get("list_id"), {})
        category = store.data["categories"].get(group.get("category_id") or location.get("category_id"), {})
        if (location.get("list_id") and not group) or (location.get("category_id") and not category):
            continue
        if any(item.get("archived_at") or item.get("deleted_at") for item in (group, category)):
            continue
        anchor = date.fromisoformat(task.get("series_anchor") or task["occurrence"])
        cursor = date.fromisoformat(task["generated_through"])
        for _ in range(100):
            day = next_date(anchor, cursor, rule)
            if day is None or day > horizon:
                break
            key = task["series_id"], day.isoformat()
            if key not in occupied:
                spawn_occurrence(store, task, day, 0)
                occupied.add(key)
            cursor = day
        if cursor.isoformat() != task["generated_through"]:
            store.put("tasks", {**task, "generated_through": cursor.isoformat()})

import json
import logging
import os
import signal
import threading
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5
from zoneinfo import ZoneInfo

from pywebpush import WebPushException, webpush
from requests import Session as HTTPSession

from .extras import enqueue, valid_endpoint
from .store import locked_store
from .tasks import generate_scheduled

log = logging.getLogger("markit.worker")
STOP = threading.Event()
KEY = os.getenv("VAPID_PRIVATE_KEY")
SUBJECT = os.getenv("VAPID_SUBJECT")


class PushSession(HTTPSession):
    def post(self, url, **kwargs):
        return super().post(url, allow_redirects=False, **kwargs)


def stable_key(*parts):
    return str(uuid5(NAMESPACE_URL, ":".join(map(str, parts))))


def reminder_times(task, reminder, local):
    key = reminder["kind"]
    if key == "absolute" and reminder.get("at"):
        value = datetime.fromisoformat(reminder["at"])
        moment = value if value.tzinfo else value.replace(tzinfo=local.tzinfo)
    elif key == "overdue":
        value = task.get("deadline") or task.get("planned_date")
        if not value or date.fromisoformat(value) >= local.date():
            return None
        moment = datetime.combine(local.date(), time(9), local.tzinfo)
    else:
        raw = task.get("deadline" if key == "deadline" else "planned_date")
        if not raw:
            return None
        hour = time.fromisoformat(task["planned_time"]) if key == "planned" and task.get("planned_time") else time(9)
        moment = datetime.combine(date.fromisoformat(raw), hour, local.tzinfo)
        moment -= timedelta(minutes=reminder.get("minutes_before", 0))
    if reminder.get("daily") and moment.date() < local.date():
        moment = datetime.combine(local.date(), moment.timetz())
    return moment.astimezone(UTC)


def active(store, task):
    if not task or any(task.get(k) for k in ("completed_at", "skipped_at", "deleted_at", "paused_at")):
        return False
    for kind, key in (("categories", "category_id"), ("lists", "list_id")):
        group = store.data[kind].get(task.get(key), {})
        if group.get("archived_at") or group.get("deleted_at"):
            return False
    return True


def schedule(store, settings, clock):
    local = clock.astimezone(ZoneInfo(settings.get("timezone", "Asia/Irkutsk")))
    day = local.date().isoformat()
    tomorrow = (local.date() + timedelta(days=1)).isoformat()
    tasks = list(store.data["tasks"].values())
    active_tasks = [task for task in tasks if active(store, task)]
    for task in active_tasks:
        for index, reminder in enumerate(task["reminders"]):
            moment = reminder_times(task, reminder, local)
            if moment is not None and moment <= clock:
                key = stable_key(task["id"], index, moment.isoformat())
                enqueue(
                    store, task["title"], "Напоминание о задаче", task["id"],
                    moment.isoformat(), key, reminder_index=index,
                )
    for mode, title in (("morning", "Планы на сегодня"), ("evening", "Вечернее планирование")):
        hour = settings.get(f"{mode}_time")
        if not hour or local.time() < time.fromisoformat(hour):
            continue
        today_count = sum(task.get("planned_date") == day for task in active_tasks)
        if mode == "morning":
            overdue = sum(any(value and value < day for value in (task.get("planned_date"), task.get("deadline"))) for task in active_tasks)
            nearest = sorted(task["deadline"] for task in active_tasks if task.get("deadline") and task["deadline"] >= day)[:3]
            categories = {}
            for task in active_tasks:
                if task.get("planned_date") == day:
                    name = store.data["categories"].get(task.get("category_id"), {}).get("name", "Входящие")
                    categories[name] = categories.get(name, 0) + 1
            breakdown = ", ".join(f"{name} — {count}" for name, count in categories.items())
            body = f"Сегодня {today_count}, просрочено {overdue}."
            if breakdown:
                body += f" {breakdown}."
            if nearest:
                body += " Дедлайны: " + ", ".join(nearest)
        else:
            done = sum(
                bool(task.get("completed_at")) and datetime.fromisoformat(task["completed_at"]).astimezone(local.tzinfo).date() == local.date()
                for task in tasks
            )
            planned = sum(task.get("planned_date") == tomorrow for task in active_tasks)
            body = f"Выполнено {done}, осталось {today_count}, на завтра {planned}. Откройте вечернее планирование."
        enqueue(store, title, body, key=stable_key(mode, day), url="/planning" if mode == "evening" else "/today")


def is_quiet(settings, clock):
    start, end = (settings.get(key) for key in ("quiet_start", "quiet_end"))
    if not start or not end:
        return False
    start, end = time.fromisoformat(start), time.fromisoformat(end)
    local = clock.astimezone(ZoneInfo(settings.get("timezone", "Asia/Irkutsk"))).time()
    return start <= local < end if start <= end else local >= start or local < end


def claim():
    clock = datetime.now(UTC)
    with locked_store() as (store, account):
        if account is None:
            return None
        settings = account["settings"]
        generate_scheduled(store, settings)
        schedule(store, settings, clock)
        for item in store.data["notifications"].values():
            if item["status"] != "pending" or datetime.fromisoformat(item["due_at"]) > clock:
                continue
            task_id = item["task_id"]
            task = store.data["tasks"].get(task_id)
            index = item.get("reminder_index")
            if task_id and (not active(store, task) or (index is not None and not reminder_matches(task, index, item, settings))):
                store.put("notifications", {**item, "status": "cancelled"})
                continue
            if settings.get("notifications_enabled", True) and is_quiet(settings, clock):
                continue
            if not (KEY and SUBJECT and settings.get("notifications_enabled", True)):
                store.put("notifications", {**item, "status": "done"})
                continue
            deliveries = item["delivery"]
            keys = store.data["subscriptions"]
            for subscription_id, subscription in keys.items():
                delivery = deliveries.get(subscription_id, {})
                if delivery.get("done") or delivery.get("next", "") > clock.isoformat():
                    continue
                attempt = delivery.get("attempt", 0) + 1
                if attempt > 5:
                    deliveries[subscription_id] = {"done": True}
                    continue
                lease = (clock + timedelta(minutes=2)).isoformat()
                deliveries[subscription_id] = {"attempt": attempt, "next": lease}
                store.put("notifications", {**item, "delivery": deliveries})
                return item, subscription, attempt
            if all(deliveries.get(key, {}).get("done") for key in keys):
                item["status"] = "done"
            store.put("notifications", {**item, "delivery": deliveries})
    return None


def reminder_matches(task, index, item, settings):
    reminders = task["reminders"]
    if index >= len(reminders):
        return False
    due = datetime.fromisoformat(item["due_at"])
    local_due = due.astimezone(ZoneInfo(settings.get("timezone", "Asia/Irkutsk")))
    return reminder_times(task, reminders[index], local_due) == due


def send(item, subscription, attempt):
    subscription_id = subscription["id"]
    endpoint = subscription["endpoint"]
    invalid = not valid_endpoint(endpoint)
    success = False
    if not invalid:
        try:
            with PushSession() as transport:
                response = webpush(
                    subscription_info={"endpoint": endpoint, "keys": subscription["keys"]},
                    data=json.dumps({**{key: item[key] for key in ("id", "title", "body", "task_id")}, "url": item.get("url")}),
                    vapid_private_key=KEY,
                    vapid_claims={"sub": SUBJECT},
                    ttl=3600,
                    timeout=10,
                    headers={"Topic": item["id"].replace("-", "")},
                    requests_session=transport,
                )
                success = 200 <= response.status_code < 300
        except WebPushException as exc:
            status = exc.response.status_code if exc.response is not None else None
            invalid = status in (404, 410)
            log.warning("Push delivery failed (status=%s, attempt=%s)", status, attempt)
        except Exception as exc:
            log.warning("Push transport failed (%s, attempt=%s)", type(exc).__name__, attempt)
    with locked_store() as (store, _):
        if invalid and store.data["subscriptions"].get(subscription_id, {}).get("endpoint") == endpoint:
            store.remove("subscriptions", subscription_id)
        stored = store.data["notifications"].get(item["id"])
        if stored is None:
            return
        delivery = stored["delivery"].get(subscription_id, {})
        if delivery.get("attempt") != attempt:
            return
        if success or invalid or attempt >= 5:
            delivery["done"] = True
        else:
            delivery["next"] = (datetime.now(UTC) + timedelta(seconds=30 * 2**attempt)).isoformat()
        store.put("notifications", stored)


def main():
    logging.basicConfig(level=logging.INFO)
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: STOP.set())
    while not STOP.is_set():
        try:
            job = claim()
            Path("/tmp/markit-worker").touch()
            if job:
                send(*job)
            else:
                STOP.wait(15)
        except Exception:
            log.exception("Worker cycle failed")
            STOP.wait(15)


if __name__ == "__main__":
    main()

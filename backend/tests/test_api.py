import os
import tempfile
import unittest
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

try:
    from fastapi.testclient import TestClient
    from sqlalchemy import insert
    from sqlalchemy.engine import make_url
except ImportError as exc:
    if os.getenv("MARKIT_REQUIRE_API_TESTS"):
        raise
    raise unittest.SkipTest(f"Установите зависимости API и httpx: {exc}") from exc

sandbox = tempfile.TemporaryDirectory()
test_url = os.getenv("TEST_DATABASE_URL")
if test_url and make_url(test_url).database != "markit_api_test":
    raise RuntimeError("Интеграционные тесты удаляют таблицы. Используйте отдельную одноразовую БД markit_api_test.")
os.environ["DATABASE_URL"] = test_url or f"sqlite:///{Path(sandbox.name, 'test.sqlite3').as_posix()}"
os.environ["APP_ORIGIN"] = "http://localhost:5173"
os.environ["COOKIE_SECURE"] = "false"

from markit.db import Session, accounts, engine, metadata  # noqa: E402
from markit.main import app  # noqa: E402
from markit.security import hash_password  # noqa: E402
from markit.store import locked_store  # noqa: E402
from markit.worker import schedule  # noqa: E402


def tearDownModule():
    engine.dispose()
    sandbox.cleanup()


class ApiTests(unittest.TestCase):
    def setUp(self):
        metadata.create_all(engine)
        with Session.begin() as db:
            db.execute(insert(accounts).values(id=1, username="test", password=hash_password("Test password 12345"), settings={}))
        self.client = TestClient(app, base_url="http://localhost:5173", headers={"Origin": "http://localhost:5173"})

    def tearDown(self):
        self.client.close()
        metadata.drop_all(engine)

    def login(self):
        response = self.client.post("/api/auth/login", json={"username": "test", "password": "Test password 12345"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("HttpOnly", response.headers["set-cookie"])

    def task(self, **values):
        response = self.client.post("/api/tasks", json=values)
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()["id"]

    def test_security(self):
        self.assertEqual(self.client.get("/api/state").status_code, 401)
        self.login()
        self.assertEqual(self.client.post("/api/tasks", headers={"Origin": "https://wrong.example"}, json={"title": "A"}).status_code, 403)
        self.assertEqual(self.client.post("/api/auth/logout").status_code, 200)
        self.assertEqual(self.client.get("/api/state").status_code, 401)

    def test_create_move_complete_and_restore_tree(self):
        self.login()
        group = self.client.post("/api/categories", json={"name": "Работа"}).json()["id"]
        root = self.task(title="Родитель")
        child = self.task(title="Потомок", parent_id=root)
        self.assertEqual(self.client.patch(f"/api/tasks/{root}", json={"parent_id": child}).status_code, 422)
        self.assertEqual(self.client.patch(f"/api/tasks/{root}", json={"category_id": group}).status_code, 200)
        self.assertEqual(self.client.post(f"/api/tasks/{root}/complete").status_code, 409)
        self.assertEqual(self.client.post(f"/api/tasks/{root}/complete?confirm=true").status_code, 200)
        self.assertEqual(self.client.delete(f"/api/tasks/{root}").status_code, 200)
        self.assertEqual(self.client.post(f"/api/tasks/{root}/restore").status_code, 200)
        tasks = {item["id"]: item for item in self.client.get("/api/state").json()["tasks"]}
        self.assertEqual(tasks[child]["category_id"], group)
        self.assertIsNone(tasks[child]["deleted_at"])

    def test_idempotency_optimistic_patch_and_export(self):
        self.login()
        headers = {"Idempotency-Key": "create-once"}
        first = self.client.post("/api/tasks", json={"title": "Единственная"}, headers=headers).json()
        replay = self.client.post("/api/tasks", json={"title": "Единственная"}, headers=headers).json()
        self.assertEqual(first["id"], replay["id"])
        self.assertEqual(self.client.patch(f"/api/tasks/{first['id']}", json={"title": "Изменена"}, headers={"If-Match": "stale"}).status_code, 409)
        exported = self.client.get("/api/export/json").json()
        preview = self.client.post("/api/import/preview", json=exported)
        self.assertEqual(preview.json()["tasks"], 1)
        self.assertEqual(self.client.post("/api/import/restore", json=exported).status_code, 200)

    def test_schedule_materializes_missed_occurrences_once(self):
        self.login()
        start = date.today() - timedelta(days=7)
        self.task(title="Каждый день", planned_date=start.isoformat(), recurrence={"frequency": "daily", "count": 4})
        for _ in range(2):
            tasks = self.client.get("/api/state").json()["tasks"]
            self.assertEqual(
                sorted(task["planned_date"] for task in tasks),
                [(start + timedelta(days=index)).isoformat() for index in range(4)],
            )

    def test_completion_based_successor_is_reversible(self):
        self.login()
        key = self.task(
            title="Фильтр", planned_date="2022-11-20",
            recurrence={"frequency": "daily", "interval": 90, "mode": "completion", "count": 2},
        )
        for _ in range(2):
            self.assertEqual(self.client.post(f"/api/tasks/{key}/complete").status_code, 200)
        tasks = self.client.get("/api/state").json()["tasks"]
        self.assertEqual(len(tasks), 2)
        self.assertEqual(self.client.post(f"/api/tasks/{key}/reopen").status_code, 200)
        self.assertEqual(len(self.client.get("/api/state").json()["tasks"]), 1)

    def test_completion_based_pause_resumes_and_reopen_preserves_edited_successor(self):
        self.login()
        key = self.task(
            title="Продлить подписку", planned_date="2026-11-28",
            recurrence={"frequency": "monthly", "mode": "completion"},
        )
        for action in ("pause", "complete"):
            self.assertEqual(self.client.post(f"/api/tasks/{key}/{action}").status_code, 200)
        self.assertEqual(len(self.client.get("/api/state").json()["tasks"]), 1)
        self.assertEqual(self.client.post(f"/api/tasks/{key}/resume").status_code, 200)
        successor = next(task for task in self.client.get("/api/state").json()["tasks"] if task["id"] != key)
        response = self.client.patch(f"/api/tasks/{successor['id']}", json={"description": "Новые сведения"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.client.post(f"/api/tasks/{key}/reopen").status_code, 409)
        self.assertEqual(len(self.client.get("/api/state").json()["tasks"]), 2)

    def test_rejects_invalid_worker_metadata_during_import_preview(self):
        self.login()
        self.task(title="Проверка", planned_date="2026-11-28", recurrence={"frequency": "monthly"})
        self.assertEqual(self.client.patch("/api/settings", json={"morning_time": "08:00+01:00"}).status_code, 422)
        data = self.client.get("/api/export/json").json()
        data["tasks"][0]["generated_through"] = "invalid"
        response = self.client.post("/api/import/preview", json=data)
        self.assertEqual(response.status_code, 422, response.text)

    def test_current_edit_does_not_change_template_and_future_edit_applies(self):
        self.login()
        start = date.today()
        key = self.task(title="Исходная", planned_date=start.isoformat(), recurrence={"frequency": "daily", "count": 4})
        response = self.client.patch(f"/api/tasks/{key}", json={"title": "Исключение"})
        self.assertEqual(response.status_code, 200, response.text)
        tasks = sorted(self.client.get("/api/state").json()["tasks"], key=lambda task: task["planned_date"])
        self.assertEqual([task["title"] for task in tasks], ["Исключение", "Исходная", "Исходная", "Исходная"])
        response = self.client.patch(f"/api/tasks/{tasks[2]['id']}?scope=future", json={"title": "Новая"})
        self.assertEqual(response.status_code, 200, response.text)
        tasks = sorted(self.client.get("/api/state").json()["tasks"], key=lambda task: task["planned_date"])
        self.assertEqual([task["title"] for task in tasks], ["Исключение", "Исходная", "Новая", "Новая"])

    def test_deleting_schedule_controller_keeps_remaining_occurrences(self):
        self.login()
        start = date(2026, 11, 28)
        key = self.task(title="Оплата", planned_date=start.isoformat(), recurrence={"frequency": "daily", "interval": 15})
        with patch("markit.tasks.today", return_value=start):
            self.assertEqual(len(self.client.get("/api/state").json()["tasks"]), 3)
        self.assertEqual(self.client.delete(f"/api/tasks/{key}").status_code, 200)
        self.assertEqual(self.client.post(f"/api/tasks/{key}/purge").status_code, 200)
        with patch("markit.tasks.today", return_value=start + timedelta(days=15)):
            tasks = self.client.get("/api/state").json()["tasks"]
        self.assertEqual(
            sorted(task["planned_date"] for task in tasks),
            [(start + timedelta(days=offset)).isoformat() for offset in (15, 30, 45)],
        )

    def test_worker_uses_local_reminder_time_and_deduplicates(self):
        self.login()
        self.task(title="Оплата", planned_date="2026-11-28", planned_time="09:00", reminders=[{"kind": "planned"}])
        with locked_store() as (store, account):
            for _ in range(2):
                schedule(store, account["settings"], datetime(2026, 11, 28, 1, tzinfo=UTC))
            notifications = list(store.data["notifications"].values())
            self.assertEqual(len(notifications), 1)
            self.assertEqual(notifications[0]["due_at"], "2026-11-28T01:00:00+00:00")

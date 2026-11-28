from contextlib import contextmanager
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import delete, insert, select, update

from .db import Session, accounts, records


def now():
    return datetime.now(UTC).isoformat()


def uid():
    return str(uuid4())


class Store:
    def __init__(self, db):
        self.db = db
        self.data = {name: {} for name in ("tasks", "categories", "lists", "notifications", "subscriptions")}
        for kind, key, data in db.execute(select(records)):
            self.data.setdefault(kind, {})[key] = data

    def put(self, kind, data):
        key = data["id"]
        if key in self.data.setdefault(kind, {}):
            self.db.execute(update(records).where(records.c.kind == kind, records.c.id == key).values(data=data))
        else:
            self.db.execute(insert(records).values(kind=kind, id=key, data=data))
        self.data[kind][key] = data
        return data

    def remove(self, kind, key):
        self.db.execute(delete(records).where(records.c.kind == kind, records.c.id == key))
        self.data[kind].pop(key, None)


@contextmanager
def locked_store():
    with Session.begin() as db:
        account = db.execute(select(accounts).where(accounts.c.id == 1).with_for_update()).mappings().first()
        yield Store(db), account

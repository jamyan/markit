import os

from sqlalchemy import JSON, Column, DateTime, ForeignKey, Integer, MetaData, String, Table, create_engine, event
from sqlalchemy.orm import sessionmaker

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///markit.db")
engine = create_engine(DATABASE_URL, pool_pre_ping=True)
metadata = MetaData()
Session = sessionmaker(engine)

if engine.dialect.name == "sqlite":
    @event.listens_for(engine, "connect")
    def sqlite_foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")


accounts = Table(
    "accounts", metadata,
    Column("id", Integer, primary_key=True),
    Column("username", String(100), nullable=False, unique=True),
    Column("password", String(240), nullable=False),
    Column("settings", JSON, nullable=False),
)
sessions = Table(
    "sessions", metadata,
    Column("token", String(64), primary_key=True),
    Column("account_id", ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False),
    Column("expires", DateTime(timezone=True), nullable=False),
)
rate_limits = Table(
    "rate_limits", metadata,
    Column("key", String(100), primary_key=True),
    Column("window", Integer, nullable=False),
    Column("count", Integer, nullable=False),
)
records = Table(
    "records", metadata,
    Column("kind", String(24), primary_key=True),
    Column("id", String(36), primary_key=True),
    Column("data", JSON, nullable=False),
)
sync_owners = Table(
    "sync_owners", metadata,
    Column("account_id", ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True),
    Column("owner", String(36), nullable=False, unique=True),
)
sync_receipts = Table(
    "sync_receipts", metadata,
    Column("owner", ForeignKey("sync_owners.owner", ondelete="CASCADE"), primary_key=True),
    Column("id", String(36), primary_key=True),
    Column("fingerprint", String(64), nullable=False),
    Column("result", JSON, nullable=False),
)

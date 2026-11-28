import os
import secrets
import time
from datetime import UTC, datetime, timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, StringConstraints
from sqlalchemy import delete, insert, select, update

from .db import Session, accounts, rate_limits, sessions
from .security import hash_password, token_digest, verify_password

router = APIRouter(prefix="/auth")
COOKIE = "markit_session"
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "true").lower() in {"true", "1"}
DUMMY_HASH = hash_password(secrets.token_urlsafe())
ShortText = Annotated[str, StringConstraints(min_length=1, max_length=256)]


class Credentials(BaseModel):
    username: ShortText
    password: ShortText


class PasswordChange(BaseModel):
    old_password: ShortText
    new_password: Annotated[str, StringConstraints(min_length=12, max_length=256)]


def token(request):
    return token_digest(request.cookies.get(COOKIE, ""))


def authenticated(request: Request):
    with Session() as db:
        account = db.execute(
            select(accounts).join(sessions, sessions.c.account_id == accounts.c.id)
            .where(accounts.c.id == 1, sessions.c.token == token(request), sessions.c.expires > datetime.now(UTC))
        ).mappings().one_or_none()
        if account is None:
            raise HTTPException(401, "Войдите в Mark it")
        return account


def login_attempt():
    # This single-user service applies a shared limit across all sources.
    window = int(time.time()) // 300
    with Session.begin() as db:
        db.execute(select(accounts.c.id).where(accounts.c.id == 1).with_for_update()).first()
        row = db.execute(select(rate_limits).where(rate_limits.c.key == "login")).mappings().first()
        if row is None:
            db.execute(insert(rate_limits).values(key="login", window=window, count=1))
        else:
            count = row["count"] + 1 if row["window"] == window else 1
            if count > 12:
                raise HTTPException(429, "Слишком много попыток входа", headers={"Retry-After": "300"})
            db.execute(update(rate_limits).where(rate_limits.c.key == "login").values(window=window, count=count))


@router.post("/login")
def login(body: Credentials, response: Response):
    login_attempt()
    with Session.begin() as db:
        account = db.execute(select(accounts).where(
            accounts.c.id == 1, accounts.c.username == body.username,
        ).with_for_update()).mappings().first()
        if not verify_password(body.password, DUMMY_HASH if account is None else account["password"]) or account is None:
            raise HTTPException(401, "Неверный логин или пароль")
        value = secrets.token_urlsafe(32)
        now = datetime.now(UTC)
        db.execute(delete(sessions).where(sessions.c.expires <= now))
        db.execute(insert(sessions).values(token=token_digest(value), account_id=account["id"], expires=now + timedelta(days=30)))
    response.set_cookie(COOKIE, value, max_age=30 * 86400, httponly=True, secure=COOKIE_SECURE, samesite="strict", path="/")
    return {"username": account["username"]}


@router.post("/logout")
def logout(request: Request, response: Response):
    with Session.begin() as db:
        db.execute(delete(sessions).where(sessions.c.token == token(request)))
    response.delete_cookie(COOKIE, secure=COOKIE_SECURE, httponly=True, samesite="strict")
    return {"ok": True}


@router.post("/revoke")
def revoke(request: Request, account=Depends(authenticated)):
    with Session.begin() as db:
        db.execute(delete(sessions).where(sessions.c.account_id == account["id"], sessions.c.token != token(request)))
    return {"ok": True}


@router.post("/password")
def change_password(request: Request, body: PasswordChange, account=Depends(authenticated)):
    login_attempt()
    with Session.begin() as db:
        current = db.scalar(select(accounts.c.password).where(accounts.c.id == account["id"]).with_for_update())
        if not verify_password(body.old_password, current):
            raise HTTPException(400, "Неверный текущий пароль")
        db.execute(update(accounts).where(accounts.c.id == account["id"]).values(password=hash_password(body.new_password)))
        db.execute(delete(sessions).where(sessions.c.account_id == account["id"], sessions.c.token != token(request)))
    return {"ok": True}

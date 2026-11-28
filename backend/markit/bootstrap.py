import argparse
import getpass

from sqlalchemy import insert, select

from .db import Session, accounts
from .security import hash_password


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("username")
    args = parser.parse_args()
    if not 1 <= len(args.username) <= 100:
        parser.error("Имя должно содержать от 1 до 100 символов")
    password = getpass.getpass("Пароль: ")
    if not 12 <= len(password) <= 256 or password != getpass.getpass("Повторите пароль: "):
        parser.error("Пароли должны совпадать. Допустимо от 12 до 256 символов.")
    with Session.begin() as db:
        if db.scalar(select(accounts.c.id)) is not None:
            parser.error("Учётная запись уже существует")
        db.execute(insert(accounts).values(id=1, username=args.username, password=hash_password(password), settings={}))


if __name__ == "__main__":
    main()

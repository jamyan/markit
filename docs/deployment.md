# Запуск и сопровождение Mark it

## Локальный запуск

Понадобятся запущенный Linux-движок Docker и Docker Compose. Скопируйте `.env.example` в `.env`. Сгенерируйте случайный пароль PostgreSQL и запишите его в `POSTGRES_PASSWORD`. Шестнадцатеричный пароль можно подставить в URL подключения без экранирования.

```sh
python -c "import secrets; print(secrets.token_hex(32))"
docker compose -f compose.yaml -f compose.local.yaml config --quiet
docker compose -f compose.yaml -f compose.local.yaml up -d --build
docker compose exec backend python -m markit.bootstrap admin
docker compose ps -a
```

Введите пароль приложения при запросе и войдите в [Mark it](http://localhost:8080) с логином `admin`. При изменении `MARKIT_LOCAL_PORT` укажите соответствующий `APP_ORIGIN`. Локальная конфигурация открывает порт только на loopback.

Если сборка не может установить зависимости с PyPI, значение `MARKIT_PIP_INDEX_URL` позволяет указать доступное доверенное зеркало. Не указывайте в этой переменной логин или пароль.

При сбое запуска проверьте `docker compose logs --tail=100 migrate backend notification-worker backup`. Миграции выполняет одноразовый контейнер `migrate`. Его выход с кодом 0 ожидаем.

## Первое развёртывание на VPS

Установите Docker Engine и Compose v2 по инструкции для своего дистрибутива. На Linux с systemd запустите Docker командой `sudo systemctl enable --now docker`. Основные сервисы используют политику `restart: unless-stopped`. [Установка Docker Engine](https://docs.docker.com/engine/install/)

Создайте DNS-запись A для вашего домена, например `markit.example.org`, на публичный адрес прокси. Для примеров IPv4 используйте `203.0.113.10`. Запись AAAA нужна при настроенном IPv6. Откройте порты 80 и 443 для внешнего прокси и ограничьте доступ к его панели управления. Приложению достаточно обычных HTTP-запросов через прокси.

Выделите отдельный каталог приложения. До запуска проверьте состояние Docker, место на диске, существующие проекты и сеть Nginx Proxy Manager.

Для переноса достаточно исходников `backend/`, `frontend/`, `ops/`, файлов Compose и `.env.example`. Локальные зависимости, тестовые данные и каталоги `.markit-check/`, `.deps/`, `node_modules/` и `dist/` исключите из копирования.

```sh
docker version
docker compose version
docker ps -a --format '{{.Names}}  {{.Ports}}'
docker network ls
df -h
```

Compose использует проект `markit` и формирует имена контейнеров на его основе. При конфликте согласуйте свободное имя проекта и уникальный алиас `NPM_FRONTEND_ALIAS` в сети Nginx Proxy Manager.

Создайте `.env` с правами `0600`. Сохраните новый пароль PostgreSQL, задайте `APP_ORIGIN=https://markit.example.org` без завершающей косой черты, `COOKIE_SECURE=true` и `NPM_NETWORK` с именем существующей сети прокси. Укажите уникальное значение `MARKIT_VERSION` для собираемой версии.

```sh
umask 077
cp .env.example .env
# Заполните .env перед следующей командой.
docker compose -f compose.yaml -f compose.npm.yaml config --quiet
docker compose -f compose.yaml -f compose.npm.yaml up -d --build
docker compose exec backend python -m markit.bootstrap admin
docker compose ps -a
```

В Nginx Proxy Manager создайте Proxy Host с доменом Mark it, схемой `http`, адресом из `NPM_FRONTEND_ALIAS` и портом `8080`. Выпустите сертификат для домена и включите Force SSL. API и ресурсы PWA обслуживаются через тот же домен. Производственная конфигурация Compose подключает к прокси-сети только frontend и обходится без публикации портов Docker на хосте. [Сетевое подключение в Nginx Proxy Manager](https://nginxproxymanager.com/advanced-config/#best-practice-use-a-docker-network)

Если импорт JSON превышает лимит тела запроса Nginx Proxy Manager, установите для Proxy Host директиву `client_max_body_size 20m;` в поле Advanced. Внутренний nginx принимает тела запросов до 20 МиБ.

Приложение использует внешний адрес из `APP_ORIGIN` и режим cookie из `COOKIE_SECURE`. Nginx сохраняет внешний Host, перезаписывает клиентские forwarded-заголовки и ограничивает частоту запросов к API.

Проверьте ответ `/api/health` по HTTPS, вход в пустое приложение, установку PWA, журнал worker и наличие резервной копии. Web Push проверьте на компьютере и Android, в том числе после закрытия страницы.

## Обновление для офлайн-режима

Сохраните резервную копию PostgreSQL и используйте тот же домен. Очередь каждого устройства привязана к адресу приложения и идентификатору рабочей области в базе. Выполните штатное обновление через Docker Compose. Сервис `migrate` применит миграцию `0002` до запуска API. После запуска проверьте вход и синхронизацию тестовой задачи. На устройствах с открытыми вкладками старой версии закройте их и повторно откройте приложение с доступом к серверу.

Для отката приложения сохраните базу на миграции `0002`. Таблицы идентификаторов и квитанций нужны устройствам, на которых могли остаться неподтверждённые изменения. При откате приложения на версию без офлайн-редактирования такие изменения сохранятся на устройстве до возврата совместимой версии.

## Web Push

Сгенерируйте пару VAPID-ключей локально. Вывод содержит приватный ключ. Перенесите обе строки в закрытый `.env` и добавьте `VAPID_SUBJECT=mailto:ваш-адрес@example.org`.

```sh
node ops/generate-vapid.mjs
```

После изменения ключей примените конфигурацию командой `docker compose -f compose.yaml -f compose.npm.yaml up -d`. Включите уведомления в приложении и разрешите их в браузере. При смене пары ключей понадобится повторная подписка на каждом устройстве.

## Конфигурация Compose

| Переменная | Назначение | Обязательность | Пример | По умолчанию |
| --- | --- | --- | --- | --- |
| `POSTGRES_PASSWORD` | Пароль PostgreSQL для URL подключения | Да | 64 случайных hex-символа | — |
| `POSTGRES_DB` | Имя базы | Нет | `markit` | `markit` |
| `APP_ORIGIN` | Адрес приложения | Да | `https://markit.example.org` | — |
| `COOKIE_SECURE` | Передавать cookie только по HTTPS | Нет | `true` | `true` |
| `MARKIT_LOCAL_PORT` | Локальный порт | Нет | `8080` | `8080` |
| `NPM_NETWORK` | Общая сеть с прокси | Для запуска с NPM | `proxy-example` | — |
| `NPM_FRONTEND_ALIAS` | Имя frontend в сети прокси | Нет | `markit-frontend` | `markit-frontend` |
| `MARKIT_VERSION` | Тег образов | Нет | `v1` | `local` |
| `MARKIT_PIP_INDEX_URL` | Индекс пакетов Python при сборке | Нет | `https://pypi.org/simple` | `https://pypi.org/simple` |
| `VAPID_PUBLIC_KEY` | Публичный ключ уведомлений | Для Web Push | Генерируется скриптом | Пусто |
| `VAPID_PRIVATE_KEY` | Приватный ключ уведомлений | Для Web Push | Генерируется скриптом | Пусто |
| `VAPID_SUBJECT` | Контакт оператора | Для Web Push | `mailto:operator@example.org` | Пусто |
| `BACKUP_INTERVAL_SECONDS` | Интервал копирования в секундах | Нет | `86400` | `86400` |
| `BACKUP_RETENTION_DAYS` | Срок хранения копий в днях | Нет | `14` | `14` |

Compose формирует `DATABASE_URL` из параметров PostgreSQL. При отдельном запуске backend её можно задать напрямую.

Для остановки используйте `docker compose stop`, для перезапуска API — `docker compose restart backend`. Для применения изменений в `.env` запустите `up -d` с исходным набором Compose-файлов. При ошибке 502 проверьте сеть прокси, алиас и порт 8080. Если запросы записи возвращают 403, сравните origin в браузере с `APP_ORIGIN`.

## Резервное копирование

Контейнер `backup` создаёт копию PostgreSQL сразу после запуска и далее с интервалом `BACKUP_INTERVAL_SECONDS` в секундах. Копии в формате `pg_dump -Fc` хранятся в отдельном томе. Старые копии удаляются после успешной записи новой согласно `BACKUP_RETENTION_DAYS`.

```sh
docker compose exec -T backup backup-now.sh
docker compose exec -T backup ls -lh /backups
docker compose cp backup:/backups/ИМЯ_АРХИВА.dump ./ИМЯ_АРХИВА.dump
```

Храните проверенную копию архива за пределами VPS. Версию исходного кода и зашифрованную копию `.env` храните с ограниченным доступом. Архив PostgreSQL содержит данные приложения и хеш пароля.

## Восстановление

Используйте архив Mark it из доверенного источника. Если его ещё нет в томе `backups`, передайте его через stdin. Это сохранит права контейнера на файл.

```sh
docker compose exec -T backup sh -ec 'umask 077; set -C; cat > "/backups/$1"' sh markit-ИМЯ.dump < markit-ИМЯ.dump
docker compose exec -T backup restore-archive.sh markit-ИМЯ.dump markit_restore_check
```

Скрипт проверяет оглавление, создаёт новую базу и выполняет восстановление в одной транзакции. Имя должно начинаться с `markit_restore_` и быть свободным. Проверьте версию миграций, данные и работу приложения на восстановленной базе. Для тренировочного восстановления можно запустить Compose как отдельный проект с собственным томом, портом и `APP_ORIGIN`. [Восстановление PostgreSQL](https://www.postgresql.org/docs/17/app-pgrestore.html)

При переключении рабочей установки будет простой. Остановите `frontend`, `backend` и `notification-worker`, затем создайте свежую копию рабочей базы и остановите `backup`. Укажите проверенную восстановленную базу в `POSTGRES_DB` и выполните `up -d` с тем же набором Compose-файлов, что при первом развёртывании. Проверьте миграцию, вход и основные сценарии. Для возврата укажите прежнее значение `POSTGRES_DB` и повторите `up -d`.

## Обновление и откат

Сохраните значения `MARKIT_VERSION` и `POSTGRES_DB`, исходный код и `.env`. Соберите новые образы с новым уникальным `MARKIT_VERSION`. Перед применением миграций остановите frontend, backend и worker. Создайте и проверьте ручную копию. Запустите `up -d` с тем же набором Compose-файлов и проверьте состояние сервисов.

Для отката к версии с несовместимой схемой сначала остановите записывающие сервисы и сохраните копию текущей базы с новыми данными. Восстановите предрелизную копию в новую базу. Верните исходный код и `MARKIT_VERSION` прошлой версии, задайте восстановленную базу через `POSTGRES_DB` и выполните `up -d --no-build`. Изменения после предрелизной копии останутся в прежней базе. На время отката приложение будет недоступно.

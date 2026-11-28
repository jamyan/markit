#!/bin/sh
set -eu

interval=${BACKUP_INTERVAL_SECONDS:-86400}
case "$interval" in
    ''|0*|*[!0-9]*) echo "BACKUP_INTERVAL_SECONDS must be a positive integer" >&2; exit 2 ;;
esac

child=
stop() {
    if [ -n "$child" ]; then
        kill "$child" 2>/dev/null || true
        wait "$child" || true
    fi
    exit 0
}
trap stop TERM INT

while true; do
    backup-now.sh &
    child=$!
    if wait "$child"; then
        delay=$interval
    else
        echo "Backup failed, retrying in 60 seconds" >&2
        delay=60
    fi
    sleep "$delay" &
    child=$!
    wait "$child"
done

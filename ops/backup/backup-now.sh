#!/bin/sh
set -eu
umask 077

retention=${BACKUP_RETENTION_DAYS:-14}
case "$retention" in
    ''|0*|*[!0-9]*) echo "BACKUP_RETENTION_DAYS must be a positive integer" >&2; exit 2 ;;
esac

date_utc=$(date -u +%Y%m%dT%H%M%SZ)
tmp=$(mktemp "/backups/.markit-$date_utc.XXXXXX")
trap 'rm -f "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
suffix=${tmp##*.}
file="/backups/markit-$date_utc-$suffix.dump"

pg_dump --format=custom --no-password --lock-wait-timeout=30s --file="$tmp"
pg_restore --list "$tmp" >/dev/null
# A hard link publishes the completed archive atomically and refuses overwrite.
ln "$tmp" "$file"
find /backups -maxdepth 1 -type f -name 'markit-*.dump' -mtime "+$((retention - 1))" -delete
touch /tmp/last-backup
printf '%s\n' "$file"

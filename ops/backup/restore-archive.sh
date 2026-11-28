#!/bin/sh
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
    echo "Usage: restore-archive.sh BACKUP_FILENAME [markit_restore_SUFFIX]" >&2
    exit 2
fi
name=$1
case "$name" in
    */*|*\\*) echo "Pass a filename from /backups" >&2; exit 2 ;;
    markit-*.dump) ;;
    *) echo "Invalid backup filename" >&2; exit 2 ;;
esac

database=${2:-markit_restore_$(date -u +%Y%m%d%H%M%S)_$$}
case "$database" in
    *[!a-z0-9_]*) echo "Invalid restore database name" >&2; exit 2 ;;
    markit_restore_?*) ;;
    *) echo "Restore database name must start with markit_restore_" >&2; exit 2 ;;
esac
if [ "${#database}" -gt 63 ] || [ "$database" = "${PGDATABASE:-markit}" ]; then
    echo "Restore requires a distinct database name up to 63 characters long" >&2
    exit 2
fi

file="/backups/$name"
pg_restore --list "$file" >/dev/null
createdb --no-password --maintenance-db=postgres --template=template0 "$database"
pg_restore --exit-on-error --single-transaction --no-owner --no-acl --no-password \
    --dbname="$database" "$file"
psql --no-psqlrc --no-password --set=ON_ERROR_STOP=1 --dbname="$database" \
    --command="SELECT version_num FROM alembic_version;"
printf 'Restored archive to %s\n' "$database"

#!/bin/sh
set -eu
umask 077
directory=/var/backups/autovinted
mkdir -p "$directory"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
temporary="$directory/autovinted-$stamp.dump.tmp"
final="$directory/autovinted-$stamp.dump"
trap 'rm -f "$temporary"' EXIT
pg_dump -Fc -d autovinted -f "$temporary"
pg_restore -l "$temporary" >/dev/null
mv "$temporary" "$final"
find "$directory" -maxdepth 1 -type f -name 'autovinted-*.dump' -mtime +14 -delete
echo "Verified AutoVinted backup: $final"

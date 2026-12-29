#!/bin/bash
# Apply only the reviewed refusal-cleanup exception; no service/package publish.
set -euo pipefail
umask 077
source_sql=${1:?migration path required}
expected=${2:?SHA-256 required}
deployment=${3:?UTC deployment id required}
[[ $(id -u) == 0 && $source_sql == /var/tmp/autovinted-unregistered-cleanup-*.sql && -f $source_sql ]]
[[ $expected =~ ^[0-9a-fA-F]{64}$ && $deployment =~ ^[0-9]{8}T[0-9]{6}Z$ ]]
actual=$(sha256sum "$source_sql" | cut -d' ' -f1)
[[ ${actual,,} == ${expected,,} ]]
systemctl is-active --quiet autovinted-online.service
backup=/var/backups/autovinted/unregistered-cleanup-$deployment
[[ ! -e $backup ]]
install -d -m 0700 "$backup"
runuser -u postgres -- pg_dump -Fc -d autovinted > "$backup/business.dump"
pg_restore -l "$backup/business.dump" >/dev/null
runuser -u postgres -- psql -X -At -d autovinted -c "SELECT pg_get_functiondef('desktop_guard_account_route()'::regprocedure)" > "$backup/route-guard-before.sql"
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 --single-transaction -d autovinted -f "$source_sql"
verified=$(runuser -u postgres -- psql -X -At -d autovinted -c "SELECT POSITION('unregistered_cleanup' IN pg_get_functiondef('desktop_guard_account_route()'::regprocedure))>0")
[[ $verified == t ]]
systemctl is-active --quiet autovinted-online.service
printf 'MIGRATION_VERIFIED %s\n' "$backup"

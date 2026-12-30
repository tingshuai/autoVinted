#!/bin/bash
# Back up and rehearse the additive registration retry migration before applying it.
set -euo pipefail
umask 077
migration=${1:?migration SQL required}
expected=${2:?SHA-256 required}
stamp=${3:?UTC timestamp required}
[[ $migration == /var/tmp/autovinted-registration-retry-*.sql && -f $migration ]]
[[ $expected =~ ^[0-9a-fA-F]{64}$ && $stamp =~ ^[0-9]{8}T[0-9]{6}Z$ ]]
[[ $(id -u) == 0 ]]
[[ $(sha256sum "$migration" | cut -d' ' -f1) == "${expected,,}" ]]
systemctl is-active --quiet autovinted-online.service
backup=/var/backups/autovinted/registration-retry-$stamp
scratch=autovinted_retry_${stamp,,}
[[ ! -e $backup ]]
install -d -m 0700 "$backup"
runuser -u postgres -- pg_dump -Fc -d autovinted > "$backup/business.dump"
pg_restore -l "$backup/business.dump" >/dev/null
fingerprint() {
  runuser -u postgres -- psql -X -At -d "$1" <<'SQL'
SELECT 'accounts',count(*),md5(COALESCE(string_agg(row_to_json(a)::text,'|' ORDER BY a.id),'')) FROM email_accounts a;
SELECT 'imports',count(*),md5(COALESCE(string_agg(row_to_json(i)::text,'|' ORDER BY i.id),'')) FROM email_imports i;
SELECT 'network_windows',count(*),md5(COALESCE(string_agg((to_jsonb(n)-'window_observation')::text,'|' ORDER BY n.country_code,n.account_id),'')) FROM desktop_network_windows n;
SQL
}
fingerprint autovinted > "$backup/business-before.txt"
scratch_created=0
cleanup() {
  if [[ $scratch_created == 1 ]]; then runuser -u postgres -- dropdb --if-exists "$scratch"; fi
}
trap cleanup EXIT
runuser -u postgres -- createdb "$scratch"
scratch_created=1
runuser -u postgres -- pg_restore --no-owner --no-acl -d "$scratch" < "$backup/business.dump" >/dev/null
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -1 -d "$scratch" -f "$migration" >/dev/null
fingerprint "$scratch" > "$backup/restored-after.txt"
cmp "$backup/business-before.txt" "$backup/restored-after.txt"
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -1 -d autovinted -f "$migration" >/dev/null
fingerprint autovinted > "$backup/business-after.txt"
cmp "$backup/business-before.txt" "$backup/business-after.txt"
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d autovinted -At <<'SQL' | grep -qx 't|t|t'
SELECT to_regclass('desktop_registration_attempt_history') IS NOT NULL,
       has_table_privilege('autovinted_api_business','desktop_registration_attempt_history','SELECT') AND
       has_table_privilege('autovinted_api_business','desktop_registration_attempt_history','INSERT'),
       position('safe_route_reselection' in pg_get_functiondef('desktop_guard_account_route()'::regprocedure))>0;
SQL
cp "$migration" "$backup/migration.sql"
printf 'REGISTRATION_RETRY_SCHEMA_VERIFIED %s\n' "$backup"

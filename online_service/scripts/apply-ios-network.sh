#!/bin/bash
# Additive schema deployment only. Never replaces service code or publishes a client.
set -euo pipefail
umask 077
migration=${1:?migration SQL required}
expected=${2:?SHA-256 required}
stamp=${3:?deployment timestamp required}
[[ $migration == /var/tmp/autovinted-ios-network-*.sql && -f $migration ]]
[[ $expected =~ ^[0-9a-fA-F]{64}$ && $stamp =~ ^[0-9]{8}T[0-9]{6}Z$ ]]
[[ $(id -u) == 0 ]]
actual=$(sha256sum "$migration" | cut -d' ' -f1)
[[ ${actual,,} == ${expected,,} ]]
backup=/var/backups/autovinted/ios-network-$stamp
scratch=autovinted_ios_network_$stamp
scratch=${scratch,,}
[[ ! -e $backup ]]
systemctl is-active --quiet autovinted-online.service
# The explicitly owned network acceptance jobs may be active; unrelated work
# prevents changing the guards underneath a currently executing task.
active=$(runuser -u postgres -- psql -X -At -d autovinted -c "SELECT
  (SELECT count(*) FROM desktop_network_windows) +
  (SELECT count(*) FROM desktop_ios_jobs WHERE status='running' AND owner_device_id<>'ios-network-live-acceptance');")
[[ $active == 0 ]] || { echo 'Unrelated network work is active' >&2; exit 1; }
install -d -m 0700 "$backup"
runuser -u postgres -- pg_dump -Fc -d autovinted > "$backup/business.dump"
pg_restore -l "$backup/business.dump" >/dev/null
fingerprint() {
  runuser -u postgres -- psql -X -At -d "$1" -c "SELECT count(*),md5(COALESCE(string_agg(row_to_json(a)::text,'|' ORDER BY a.id),'')) FROM email_accounts a; SELECT count(*),md5(COALESCE(string_agg(row_to_json(i)::text,'|' ORDER BY i.id),'')) FROM email_imports i;"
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
printf 'RESTORE_AND_MIGRATION_VERIFIED\n'
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -1 -d autovinted -f "$migration" >/dev/null
fingerprint autovinted > "$backup/business-after.txt"
cmp "$backup/business-before.txt" "$backup/business-after.txt"
cp "$migration" "$backup/migration.sql"
curl --silent --show-error --fail https://43.139.54.101/api/v1/health
printf '\nIOS_NETWORK_SCHEMA_VERIFIED %s\n' "$backup"

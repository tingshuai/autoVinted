#!/bin/bash
# Additive migration with a verified backup and restored staging run.
set -euo pipefail
umask 077
migration=${1:?migration SQL required}
expected=${2:?SHA-256 required}
stamp=${3:?UTC timestamp required}
[[ $migration == /var/tmp/autovinted-pair-selection-*.sql && -f $migration ]]
[[ $expected =~ ^[0-9a-fA-F]{64}$ && $stamp =~ ^[0-9]{8}T[0-9]{6}Z$ ]]
[[ $(id -u) == 0 ]]
actual=$(sha256sum "$migration" | cut -d' ' -f1)
[[ ${actual,,} == ${expected,,} ]]
systemctl is-active --quiet autovinted-online.service
backup=/var/backups/autovinted/pair-selection-$stamp
scratch=autovinted_pair_selection_${stamp,,}
[[ ! -e $backup ]]
install -d -m 0700 "$backup"
runuser -u postgres -- pg_dump -Fc -d autovinted > "$backup/business.dump"
pg_restore -l "$backup/business.dump" >/dev/null
fingerprint() {
  runuser -u postgres -- psql -X -At -d "$1" <<'SQL'
SELECT 'accounts',count(*),md5(COALESCE(string_agg(row_to_json(a)::text,'|' ORDER BY a.id),'')) FROM email_accounts a;
SELECT 'imports',count(*),md5(COALESCE(string_agg(row_to_json(i)::text,'|' ORDER BY i.id),'')) FROM email_imports i;
SELECT 'config',count(*),md5(COALESCE(string_agg(country_code || ':' || COALESCE((
  SELECT jsonb_agg(pair.value - 'id' ORDER BY pair.ordinality)::text
  FROM jsonb_array_elements(c.network_pairs) WITH ORDINALITY pair(value,ordinality)
),'[]'),'|' ORDER BY country_code),'')) FROM country_config c;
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
printf 'RESTORE_AND_MIGRATION_VERIFIED\n'
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -1 -d autovinted -f "$migration" >/dev/null
fingerprint autovinted > "$backup/business-after.txt"
cmp "$backup/business-before.txt" "$backup/business-after.txt"
cp "$migration" "$backup/migration.sql"
printf 'PAIR_SELECTION_SCHEMA_VERIFIED %s\n' "$backup"

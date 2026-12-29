#!/bin/bash
# Run as root on the established VPS. Receives an already reviewed source archive.
# No credential contents or credential-bearing commands are printed.
set -euo pipefail
umask 077
archive=${1:?source archive required}
expected_digest=${2:?SHA-256 required}
deployment_id=${3:?deployment identifier required}
[[ $archive == /var/tmp/autovinted-xinlan-*.tgz && -f $archive ]]
[[ $expected_digest =~ ^[0-9a-fA-F]{64}$ ]]
[[ $deployment_id =~ ^[0-9]{8}T[0-9]{6}Z$ ]]
[[ $(id -u) == 0 ]]
service=autovinted-online.service
directory=/opt/autovinted-online
environment=/etc/autovinted/online-service.env
backup=/var/backups/autovinted/shared-xinlan-$deployment_id
[[ -d $directory/src && -f $environment && ! -e $backup ]]
actual_digest=$(sha256sum "$archive" | cut -d' ' -f1)
[[ ${actual_digest,,} == ${expected_digest,,} ]]
# Refuse archives with absolute paths or traversal components before extraction.
if tar -tzf "$archive" | awk 'BEGIN { bad=0 } /^\// || /(^|\/)\.\.(\/|$)/ { bad=1 } END { exit !bad }'; then
  echo 'Unsafe source archive' >&2
  exit 1
fi
systemctl is-active --quiet "$service"
active=$(runuser -u postgres -- psql -X -At -d autovinted -c "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL AND state <> 'idle';")
[[ $active == 0 ]] || { echo 'Active database transaction prevents deployment' >&2; exit 1; }
install -d -m 0700 "$backup"
runuser -u postgres -- pg_dump -Fc -d autovinted > "$backup/business.dump"
pg_restore -l "$backup/business.dump" >/dev/null
tar -C "$directory" --exclude=./node_modules --exclude=./online_service -czf "$backup/service-code.tgz" .
cp -a "$environment" "$backup/online-service.env"
chmod 0600 "$backup/online-service.env" "$backup/business.dump" "$backup/service-code.tgz"
printf 'BACKUP_READY %s\n' "$backup"

restore_needed=0
rollback() {
  result=$?
  trap - EXIT
  if [[ $result != 0 && $restore_needed == 1 ]]; then
    systemctl stop "$service" || true
    cp -a "$environment" "$backup/failed-deployment.env" || true
    tar -C "$directory" -xzf "$backup/service-code.tgz"
    cp -a "$backup/online-service.env" "$environment"
    chmod 0600 "$environment"
    systemctl start "$service"
    printf 'ROLLBACK_RESTORED %s\n' "$backup" >&2
  fi
  exit "$result"
}
trap rollback EXIT
active=$(runuser -u postgres -- psql -X -At -d autovinted -c "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL AND state <> 'idle';")
[[ $active == 0 ]] || { echo 'Active database transaction prevents restart' >&2; exit 1; }
systemctl stop "$service"
restore_needed=1
tar -C "$directory" -xzf "$archive"
for source in "$directory"/src/*.mjs; do node --check "$source"; done
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d autovinted -f "$directory/migrations/008_shared_xinlan.sql" >/dev/null
node --input-type=module - "$environment" <<'NODE'
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const env=Object.fromEntries(fs.readFileSync(process.argv[2],'utf8').split(/\r?\n/)
  .map(line=>/^([A-Z_]+)=(.*)$/.exec(line)).filter(Boolean).map(match=>[match[1],match[2].replace(/^['"]|['"]$/g,'')]));
const auth=decodeURIComponent(new URL(env.ONLINE_AUTH_DATABASE_URL).username);
const business=decodeURIComponent(new URL(env.ONLINE_BUSINESS_DATABASE_URL).username);
if(![auth,business].every(role=>/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(role)) || auth===business) throw new Error('Invalid isolated role configuration');
const names='online_auth_xinlan_profiles,online_auth_xinlan_tasks';
const sql=`REVOKE ALL ON TABLE ${names} FROM PUBLIC,"${business}"; GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE ${names} TO "${auth}";`;
execFileSync('runuser',['-u','postgres','--','psql','-X','-v','ON_ERROR_STOP=1','-d','autovinted','-c',sql],{stdio:['ignore','pipe','pipe']});
const verification=`SELECT has_table_privilege('${business}','online_auth_xinlan_profiles','SELECT') OR has_table_privilege('${business}','online_auth_xinlan_tasks','SELECT');`;
const leaked=execFileSync('runuser',['-u','postgres','--','psql','-X','-At','-d','autovinted','-c',verification],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
if(leaked!=='f') throw new Error('Xinlan role isolation failed');
process.stdout.write('ROLE_ISOLATION_VERIFIED\n');
NODE
node "$directory/scripts/create-xinlan-key.mjs" "$environment"
chmod 0600 "$environment"
systemctl start "$service"
for attempt in {1..10}; do
  if systemctl is-active --quiet "$service" && curl --silent --fail http://127.0.0.1:17875/api/v1/health >/dev/null; then break; fi
  sleep 1
done
systemctl is-active --quiet "$service"
curl --silent --show-error --fail https://43.139.54.101/api/v1/health
printf '\n'
status=$(curl --silent --show-error -o /dev/null -w '%{http_code}' https://43.139.54.101/api/v1/xinlan/profiles)
[[ $status == 401 ]]
cp -a "$environment" "$backup/deployed-online-service.env"
chmod 0600 "$backup/deployed-online-service.env"
printf 'DEPLOYMENT_VERIFIED %s\n' "$deployment_id"
restore_needed=0

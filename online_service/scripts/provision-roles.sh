#!/bin/sh
set -eu

# Run as root on the VPS after restoring the business database.
database_name=${1:-autovinted}
environment_file=${2:-/etc/autovinted/online-service.env}
if [ -e "$environment_file" ]; then
  echo 'Service credentials already exist; refusing to replace them' >&2
  exit 1
fi

auth_password=$(openssl rand -hex 32)
business_password=$(openssl rand -hex 32)
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d "$database_name" >/dev/null <<SQL
CREATE ROLE autovinted_api_auth LOGIN PASSWORD '$auth_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 8;
CREATE ROLE autovinted_api_business LOGIN PASSWORD '$business_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT 18;
SQL

install -d -m 0700 "$(dirname "$environment_file")"
umask 077
cat > "$environment_file" <<EOF
ONLINE_AUTH_DATABASE_URL=postgresql://autovinted_api_auth:$auth_password@127.0.0.1:5432/$database_name
ONLINE_BUSINESS_DATABASE_URL=postgresql://autovinted_api_business:$business_password@127.0.0.1:5432/$database_name
ONLINE_SERVICE_PORT=17875
EOF
chmod 0600 "$environment_file"
echo "Created restricted roles and service environment for $database_name"

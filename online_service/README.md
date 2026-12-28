# AutoVinted online data service

The service is a narrow, authenticated SQL transport for the single-operator desktop release. PostgreSQL remains private on the server. The public installer contains only the HTTPS endpoint, never database credentials. The service binds to `127.0.0.1:17875` and requires a reverse proxy that sets `X-Forwarded-Proto: https` for every credential-bearing request. Do not proxy these routes over HTTP.

## Endpoints

- `GET /api/v1/health` → `{status:"ok"}`. Checks both database roles.
- `POST /api/v1/sessions` with `{username,password}` → `{token,expiresAt}`. Token expires in 15 minutes.
- `POST /api/v1/sessions/refresh` with `Authorization: Bearer token` → rotated `{token,expiresAt}`.
- `DELETE /api/v1/sessions/current` revokes the token and releases user SQL connections.
- `POST /api/v1/sql/connections` → `{connectionId}`. Each connection pins one PostgreSQL client for transaction and advisory-lock semantics.
- `DELETE /api/v1/sql/connections/:id` releases it and closes the PostgreSQL socket, rolling back any open transaction.
- `POST /api/v1/sql/query` with `{sql,values,connectionId?}` → `{rows,rowCount}`. PostgreSQL extended protocol enforces one statement per request. Query text must begin with SELECT, INSERT, UPDATE, DELETE, WITH or a transaction control command. BYTEA values and results use `{__autovintedType:"bytea",base64:"..."}`. PostgreSQL dates in result rows use `{__autovintedType:"date",value:"ISO timestamp"}`. PostgreSQL errors return `{error,code}`.

The business PostgreSQL role must have DML and sequence privileges only on the existing desktop business tables. It must have no privilege on `online_auth_*`, no DDL, no superuser, no role creation, no database creation and no BYPASSRLS. The auth role has DML only on `online_auth_*` and no business table privileges. Migration and user creation use a third, separately protected role. Service startup refuses unsafe role overlap or a missing `email_accounts` table. Set `statement_timeout` and connection limits at the database role level as well as in the service configuration.

This transport is for one authorized operator sharing a single business database. It does not provide separate tenants. The desktop records a persistent device ID, limits bound BitBrowser windows and automatic appeals to their owning device, and keeps network-pair occupancy global. A second device can read the shared data and work on unbound accounts; bound windows remain on their original device.

## Server setup

The bit/iOS branch requires [account routes](migrations/006_account_routes.sql) followed by [iOS job and network-pair guards](migrations/007_ios_jobs.sql), applied with the migration role in order. Review historical route counts and keep ambiguous rows marked `review` until ownership can be verified. Reapply restricted business-role DML grants for `desktop_ios_jobs` and `desktop_ios_import_exclusions`. The desktop checks all route and job guards after login. The GB `ios_fixed_pair_key` must identify the already saved and verified network pair; do not put a refresh URL or SOCKS5 credential in source or release notes. These migrations were applied to the production business database on 2026-12-28 after a verified custom-format backup and scratch-restore preflight.

Before enabling the first Windows self-update feed, apply [the pending queue migration](migrations/005_update_pending_queue.sql) to the business database and reapply the business table grants below. The client saves each device's pending account IDs by country, verifies them before restarting, then restores them after login. A queue checkpoint failure is shown in the old client and postpones installation.

Set `ONLINE_MIGRATION_DATABASE_URL` only for `npm run migrate` and `npm run create-user -- USERNAME /protected/password-file`. Keep the password file mode 0600 and delete it after creating the user. The running service requires `ONLINE_AUTH_DATABASE_URL` and `ONLINE_BUSINESS_DATABASE_URL` with distinct restricted roles. Set `ONLINE_SERVICE_PORT` if 17875 is unavailable. Install dependencies with a package cache outside the system drive on Windows.

Create the two runtime roles as database administrator, migrate the auth schema, then apply [`scripts/grant-roles.example.sql`](scripts/grant-roles.example.sql) after reviewing the role names. Reapply grants after business-schema migrations. The migration role URL is never present in the service environment. The service will fail startup if runtime roles are privileged, share the same identity, can create objects in `public`, or can read each other's data.

Before releasing a desktop build with one IP refresh row per configured pair, apply [`migrations/003_network_refresh_results.sql`](migrations/003_network_refresh_results.sql) to the business database and reapply the business role grants. This table stores the latest result for each country and pair.

The reverse proxy must terminate valid public TLS, overwrite `X-Forwarded-Proto` with `https`, restrict request bodies to at most 16 MiB, and expose only `/api/v1/`. PostgreSQL must listen on loopback or a private network and reject public connections.

## Current deployment

- VPS `company-vps` runs PostgreSQL 17 on loopback, this service as `autovinted-online.service` on `127.0.0.1:17875`, and Nginx with public `https://43.139.54.101/api/v1/`. HTTP website and download requests on port 80 redirect to HTTPS port 443 with 301; HTTP `/api/` redirects with method-preserving 308. The HTTP-01 challenge path stays available for certificate renewal. HTTPS port 80 is not served. Nginx uses a Let's Encrypt IP certificate renewed by `autovinted-certbot-renew.timer` and reloaded by the certificate deploy hook.
- Restricted runtime database URLs are in `/etc/autovinted/online-service.env` (root only). The `operator` login password is stored separately in a protected local file; it is never bundled with the installer.
- `autovinted-backup.timer` runs [`deploy/backup.sh`](deploy/backup.sh) daily at 03:30 UTC, checks the custom-format dump with `pg_restore -l`, and retains 14 days in `/var/backups/autovinted`.
- The migrated original local database dump remains in `D:/CodexData/CodexDownloads/autovinted-online-migration/`. Device ownership was assigned only for the verified loopback source installation, via [`migrations/002_claim_migrated_local_device.sql`](migrations/002_claim_migrated_local_device.sql).

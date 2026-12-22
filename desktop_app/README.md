# AutoVinted

Windows desktop app built with Electron, TypeScript, React and Vite. The renderer uses Vite HMR; queue work runs in a separate Node worker process. The preload exposes only TXT parsing, queue start/stop, worker restart, window close and event subscription.

The renderer UI uses Mantine Core with a shared light theme. The account table scrolls inside the dashboard while the surrounding controls stay fixed to the window.

The navigation includes system status and email accounts. Email TXT/CSV imports are parsed in Electron's main process and archived in the local Docker PostgreSQL database (`127.0.0.1:54329`, database `autovinted`). The database container is `autovinted-postgres`; its persistent data directory is `D:\CodexData\CodexDownloads\autovinted-postgres`.

The AutoVinted mark is a custom clothing hanger with a small automation sparkle, drawn in lime and soft white over a deep green field.

## Run

```powershell
cd desktop_app
$env:npm_config_cache = 'D:\CodexData\CodexDownloads\npm-cache'
$env:ELECTRON_CACHE = 'D:\CodexData\CodexDownloads\electron-cache'
npm ci
npm run dev
```

`npm run build` emits the production renderer and Electron files. `npm test` runs the deterministic mock tests. `npm run test:acceptance` runs the acceptance plan and verifies each independent run and its ordered steps through `db.client.Recorder`. If the default loopback Recorder service is unavailable, the acceptance scripts start a temporary local service backed by `D:\CodexData\CodexDownloads\vinted-test-db\vinted-tests.sqlite3` and stop that service when the run ends. Set `VINTED_TEST_DB_URL` to use a different reachable Recorder service.

## Local configuration

The Local API defaults to `http://127.0.0.1:54345`; set `BITBROWSER_API_URL` to override it. `BITBROWSER_TIMEOUT_MS` controls API, refresh and browser timeouts. Configure the mail helper with `XINLAN_API_URL` and `XINLAN_API_KEY`. The current adapter sends `{ "email": "account@example" }` with bearer authorization and expects a response containing the same `email` plus a unique 4–8 digit `code` or `body`. The response email must exactly match the row currently bound to the browser window. No secret values belong in source control or Recorder metadata.

Before running a queue, import the three-column TXT and enter a separate HTTPS refresh URL for every row. A failed row can be retried independently. Stopping the queue prevents new work from starting; it does not cancel an in-progress refresh or browser launch. Browser close is a separate recorded action.

## Scope and integration status

The worker refreshes each entered URL and requires a success response before creating or opening that row's BitBrowser profile. It opens the Vinted public homepage through Playwright `connectOverCDP`, checks the page title and keeps the CDP handle tied to that window ID. It does not submit account credentials or attempt sign-up. If the public page exposes a login entry, the row stops for operator direction. The user-provided login rules and authorized credentials are required before implementing a live account login.

The documented BitBrowser baseline profile is used only by acceptance tests. Those tests read its details, open it, inspect the public homepage, close it and verify that no live PID remains. They do not change or delete the profile. The app creates new windows with the documented Vinted/Windows 10/Chrome 156 fingerprint fields.

The Xinlan adapter and account/window binding are covered by mocks. No Xinlan endpoint/key was present during acceptance, so real email retrieval and code entry into a login page are not claimed. If a configured run reaches exactly one visible verification input with a supported semantic selector, the worker fetches the exact row mailbox's unique code and fills that field in its bound CDP page without submitting the form.

## Test database

Acceptance uses `db.client.Recorder` and the service in `db/local_service.py`. When the Mac loopback service is not reachable from Windows, point the recorder at a local service with `VINTED_TEST_DB_URL`; acceptance runs and build artifacts stay under `D:\CodexData\CodexDownloads` where applicable.

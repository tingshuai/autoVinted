# AutoVinted

Windows desktop app built with Electron, TypeScript, React and Vite. The renderer uses Vite HMR; queue work runs in a separate Node worker process. The preload exposes only TXT parsing, queue start/stop, worker restart, window close and event subscription.

The renderer UI uses Mantine Core with a shared light theme. The account table scrolls inside the dashboard while the surrounding controls stay fixed to the window.

The navigation includes system status and email accounts. Email TXT/CSV imports are parsed in Electron's main process and archived in the local Docker PostgreSQL database (`127.0.0.1:54329`, database `autovinted`). The database container is `autovinted-postgres`; its persistent data directory is `D:\CodexData\CodexDownloads\autovinted-postgres`.

The VT-bit artwork is in `public/VT-bit`. The dark navigation rail uses the transparent logo. The Windows window, taskbar, executable and installer use the multi-size ICO. The tray icon follows queue and worker status. The renderer links to the supplied favicon and web manifest.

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

The country selector below the logo sets the scope for configuration, email resources and workflow operations. Email imports save the country code selected when the upload begins. The account list displays the country name from each account’s saved country, including older imports. The business database is shared across countries. See the [country isolation specification](../docs/desktop/country-isolation.md) for migration and acceptance details.

The Local API defaults to `http://127.0.0.1:54345`; set `BITBROWSER_API_URL` to override it. `BITBROWSER_TIMEOUT_MS` controls API, refresh and browser timeouts. Configure the mail helper with `XINLAN_API_URL` and `XINLAN_API_KEY`. The current adapter sends `{ "email": "account@example" }` with bearer authorization and expects a response containing the same `email` plus a unique 4–8 digit `code` or `body`. The response email must exactly match the row currently bound to the browser window. No secret values belong in source control or Recorder metadata.

Import accounts from the email accounts page. Configure the authorized HTTPS refresh link in System Configuration as a shared default, or set an account-specific override. The app loads the refresh page in a hidden Electron window when a task requests a rotation. The workbench displays the verified status, previous and new addresses, elapsed time and cooldown when the service supplies them. A failed row can be retried independently. Stopping the queue prevents new work from starting; it does not cancel an in-progress refresh or browser launch. Browser close is a separate recorded action.

## Scope and integration status

The worker refreshes each account's configured URL (falling back to the shared system URL) and requires a success response before creating or opening that row's BitBrowser profile. The workbench queue selects enabled accounts eligible to start registration, bounded by the selected concurrency. The email account table also offers a single-account `启动` action. Stage 1 ends after opening that account's Vinted public homepage and recording its window binding. It does not submit account credentials or attempt sign-up. If the public page exposes a login entry, the row stops for operator direction. Start the 注册 stage with the separate 邮箱注册 action for the bound account. The workflow records its result and writes the shop name, shop status and remarks back to the account.

The account-window workflow uses the BitBrowser baseline profile to request fingerprint candidates for new windows. Importing an email file creates or reuses a BitBrowser group named `[country code] original filename`. New and existing account windows use the group attached to their source file, the country’s Vinted website as a custom platform, and disabled multi-open. See the [desktop workflow](../docs/desktop/bitbrowser-vinted-workflow.md).

The Xinlan adapter and account/window binding are covered by mocks. No Xinlan endpoint/key was present during acceptance, so real email retrieval and code entry into a login page are not claimed. If a configured run reaches exactly one visible verification input with a supported semantic selector, the worker fetches the exact row mailbox's unique code and fills that field in its bound CDP page without submitting the form.

Each stage-one account launch now writes an independent `BitBrowser account window startup and binding` run to the local Recorder database. Ordered steps record the BitBrowser API check, authorized IP refresh, profile creation/read-back, CDP open, sequence read-back, account-row binding write, and Vinted homepage check. The main process acknowledges the database binding write to the worker; the run cannot report binding success before the account row and window IDs have been persisted. Failures retain the failed step and error summary.

## Test database

Acceptance uses `db.client.Recorder` and the service in `db/local_service.py`. When the Mac loopback service is not reachable from Windows, point the recorder at a local service with `VINTED_TEST_DB_URL`; acceptance runs and build artifacts stay under `D:\CodexData\CodexDownloads` where applicable.

The GB appeal stage is available for blocked email accounts. It uses the official notice link and stores a matching support receipt as `已申诉`. Registration without a ban and verified reinstatement use `正常`.

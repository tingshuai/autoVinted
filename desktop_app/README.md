# AutoVinted

Windows desktop app built with Electron, TypeScript, React and Vite. The renderer uses Vite HMR; queue work runs in a separate Node worker process. The preload exposes only TXT parsing, queue start/stop, worker restart, window close and event subscription.

The renderer UI uses Mantine Core with a shared light theme. The account table scrolls inside the dashboard while the surrounding controls stay fixed to the window. The imported-file dropdown marks the current selection with bold dark-green text and a light-green full-row background, without a leading checkmark. Selection remains visible when another option is hovered or keyboard-focused; option text is at least 13px.

The navigation includes system status and email accounts. Email TXT/CSV imports are parsed in Electron's main process and archived in the local Docker PostgreSQL database (`127.0.0.1:54329`, database `autovinted`). The database container is `autovinted-postgres`; its persistent data directory is `D:\CodexData\CodexDownloads\autovinted-postgres`.

On file import, the app creates or reuses the original filename as a BHMailer group. It assigns mailboxes already present in BHMailer, reads the destination membership back, and records the confirmed filename in PostgreSQL. The 导入心蓝 column is read-only. A mailbox absent from BHMailer stays 未导入; this build does not transfer mailbox login settings. The Windows helper uses the local pywinauto environment in D:/CodexData/CodexDownloads/desktop-automation/venv. AUTOVINTED_XINLAN_PYTHON and AUTOVINTED_XINLAN_EXE can select a different interpreter or installed client. When the client is closed, the helper uses the configured executable, then the last verified client, then the workstation installation. The native UI requires an interactive Windows session and access to the client window.

The PostgreSQL port defaults to 54329. Set VINTED_DESKTOP_DB_PORT to use another loopback port. On this workstation Windows reserved 54329, so the project uses 45432 through the autovinted-postgres-loopback container to reach the existing database.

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

The worker refreshes each account's configured URL (falling back to the shared system URL) and requires a success response before creating or opening that row's BitBrowser profile. The workbench queue selects enabled accounts eligible to start registration, bounded by the selected concurrency. The email account table’s single-account `启动` action prepares and opens the selected account’s window, then registers in the same session. Confirmed registration without an immediate ban or pending verification is saved as `正常`. On GB, a confirmed ban is saved before the official appeal begins. A verified support receipt advances the status to `已申诉`. Preparation failure or an unconfirmed registration result ends the workflow. The workbench queue does window preparation. The table also exposes individual registration and appeal actions.

The account-window workflow uses the BitBrowser baseline profile to request fingerprint candidates for new windows. Importing an email file creates or reuses a BitBrowser group named `[country code] original filename`. New and existing account windows use the group attached to their source file, the country’s Vinted website as a custom platform, and disabled multi-open. See the [desktop workflow](../docs/desktop/bitbrowser-vinted-workflow.md).

Registration records 待验证邮箱 when the platform requests email verification. The desktop worker no longer opens Outlook or reads the mailbox in the browser. Xinlan code retrieval is pending. The current required rule allows provider collection once registration is confirmed, no ban is found, and the same account’s `/wallet/setup` is accessible with a clear provider disclosure; email, phone and identity verification are not prerequisites. Save the verified account status first and retain it when storing `payment_method` (支付方式). Registration and Open now share this collection path for every confirmed non-banned account state. Collection failure records the reason without discarding account status or a saved provider; a detected ban takes priority. Balance activation and personal-data entry are outside this collection step. Pending-verification accounts cannot launch or register again; use 打开 for inspection.

New registrations generate an independent password under the current form rules. A candidate is persisted only as recovery data before submission; accepted submission (including verification or ban) writes it to 店铺密码. Historical unknown passwords are never replaced with invented values.

Each stage-one account launch now writes an independent `BitBrowser account window startup and binding` run to the local Recorder database. Ordered steps record the BitBrowser API check, authorized IP refresh, profile creation/read-back, CDP open, sequence read-back, account-row binding write, and Vinted homepage check. The main process acknowledges the database binding write to the worker; the run cannot report binding success before the account row and window IDs have been persisted. Failures retain the failed step and error summary.

## Test database

The email account table includes 封禁间隔 (`ban_interval`). A new submission persists `registration_submitted_at` before its single submit click. Confirmed bans are saved first, then the original moderation message timestamp is collected from its message body in the bound country session. The interval excludes appeal receipts and conversation-list updates. If the notice is unavailable, the first detection is explicitly labelled as an estimate; missing historical submission times remain unknown. Recovery reuses the saved submission time, and later status changes retain this timing history. The existing registration observation remains unchanged. Independent persisted checks run at 1, 5, 30 and 60 minutes from submission, deferred while foreground work is active. Background-confirmed bans update status and timing without submitting an appeal. Failed checks retry; absence of a ban does not promote an account to normal. The desktop app must be running; overdue checks resume after restart. See [ban detection and timing](../docs/desktop/ban-timing.md).

Acceptance uses `db.client.Recorder` and the service in `db/local_service.py`. When the Mac loopback service is not reachable from Windows, point the recorder at a local service with `VINTED_TEST_DB_URL`; acceptance runs and build artifacts stay under `D:\CodexData\CodexDownloads` where applicable.

The GB appeal stage is available for blocked email accounts. It uses the official notice link and stores a matching support receipt as `已申诉`. Registration without a ban and verified reinstatement use `正常`.

Account row actions show loading until their operation finishes; launch, registration and appeal retain loading until the queue reaches its terminal event. CDP reconnects verify the existing profile endpoint before requesting another browser open. Appeal recovery accepts a matching outgoing body and explicit acknowledgement in the original moderation thread. See [action acceptance](../docs/desktop/action-launch-acceptance.md).

The account table’s 打开 action checks the protected account settings and matches the saved email. Signed-out sessions use the account’s saved store password for email login, without resubmitting registration or substituting the mailbox password. An avatar alone cannot confirm a normal account; unconfirmed email is saved as 待验证邮箱. Once email is verified, a missing or unverified phone number (including an add-phone prompt) is saved as 待验证手机号; pending identity verification is saved as 待验证身份ID. Multiple pending items follow email, phone, then identity priority; these states do not enter new-registration queues. `python scripts/open-login-acceptance.py` covers login fixtures, registration regressions and the explicitly selected live account (`VINTED_LIVE_ACCOUNT_ID=47`, window 2251).

Registration eligibility is shared by the renderer, launch queue and registration IPC. The persistent `registration_confirmed` fact survives status changes. Startup backfills confirmed legacy accounts without changing passwords or submission times. Ambiguous submissions, historical credentials without confirmation, and unknown future statuses require inspection through 打开; only clearly unregistered accounts without submission evidence can register.

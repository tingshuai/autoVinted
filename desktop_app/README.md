# AutoVinted

源码启动时主窗口标题为 **AutoVinted Local**，打包版为 **AutoVinted**。开发模式（所有未打包的源码启动）默认使用当前用户系统凭据中已保存的账号密码自动连接线上服务，成功后直接进入工作台，无需点击登录。尚未保存凭据时，勾选「记住账号密码」登录一次即可；取消勾选仍会立即清除凭据并保留该选择。每次启动只自动尝试一次，读取凭据或连接失败时显示原因并恢复手动登录，不反复重试，也不更改已保存的凭据。

恢复开发模式的手动登录：运行 `npm run dev:login`，或在启动前设置环境变量 `AUTOVINTED_DEV_AUTO_LOGIN=0`。移除该变量即可恢复自动连接。打包版始终使用原登录页，不受该开关影响；线上 API 的认证和业务数据存储方式保持不变。

`AutoVinted-bit-ios` 分支的 iOS 启动自动为多手机分配当前国家空闲的刷新链接/SOCKS5，配置 Shadowrocket 并核实实际手机出口。账号、手机、代理和刷新入口与 bit 共用占用保护；代理实际断开且保留期结束才释放。详见 [iOS 网络实现和实测记录](../docs/desktop/ios-network-implementation.md)，其中未通过或尚未覆盖的真机项仍需验收；本分支不合并主分支。

## 统一注册启动

本分支以 [统一注册启动](../docs/desktop/unified-registration-start.md) 为准：先选择账号，再用「比特启动」或「iOS 启动」指定本次路线。空队列不自动收集；单行和队列共用任务入口，取消独立邮箱注册按钮。明确失败可以跨设备重试，旧窗口独立清理，旧网络占用不直接释放。已注册和提交结果不明的账号不能重新注册。旧版入口说明仅作为历史记录。

上线前须先应用业务迁移 `014_registration_tasks.sql` 并更新执行客户端；源码正式运行仍只使用官方 HTTPS 业务库。隔离验收启动时自动初始化该迁移。

## 最新直接发布

Windows v0.1.17 已执行发布操作，见 [发布记录](../docs/desktop/release-0.1.17.md)。遵循用户最新规则，发布不运行任何检查或验收。生成产物时使用 `tsc -p tsconfig.electron.json --noCheck`、`vite build` 及 electron-builder 的 `--config.afterPack=scripts/bundle-windows-resources.cjs`；不用下方历史验收流程作为发布条件。

## Windows 源码桌面端交付

在本目录运行 `npm run deliver:desktop`，构建完成后正常关闭本工作区旧窗口，启动 AutoVinted Local，核对主进程、Worker 和新窗口实际执行的 JS、解析的 CSS。成功回执保存在 `D:\CodexData\CodexDownloads\vinted-test-evidence\production-restart.json`。继续从实际功能入口核对本次业务变更。热更新开发模式仍按运行中的页面核实。

项目已移除 `UserPromptSubmit` 和 `Stop` 自动交付检查钩子，不再由这两个钩子阻止对话结束。相关检查脚本保留，`npm run deliver:desktop` 仍用于需要构建、重启和核对生效回执的桌面源码交付。

## Windows 应用内更新

当前个人使用的 Windows 安装包不要求代码签名，保留现有 appId。首次启用更新器的版本需要从官网覆盖安装一次。随后由 Electron 主进程从安装包内的 HTTPS 地址检查稳定版清单，并在用户点击「更新」后下载；当前任务、导入与证据写入收尾后才进行覆盖安装。重启后按实际运行版本核对更新结果。

在已准备隔离 Python 的 Windows 发布环境按顺序运行：

```powershell
npm run build
.\node_modules\.bin\electron-builder.cmd --win nsis --x64 --publish never
npm run stage:update -- <builder输出目录> <全新暂存目录>
```

暂存命令核对安装包大小和 SHA-512，将官网固定文件和客户端版本化安装包、blockmap、latest.yml 生成到同一个 downloads 目录。按发布验收规则切换官网时，把两部分置于同一次发布，保留旧版安装程序的版本化附件以供已经开始的下载使用。正式清单通过 `https://43.139.54.101/downloads/updates/latest.yml` 提供并禁用缓存。隔离验收使用打包时声明的独立 HTTPS 更新目录。

Source launches (including `npm run dev`) automatically authenticate with saved system credentials by default; `AUTOVINTED_DEV_AUTO_LOGIN=0` restores manual login. Packaged desktop builds always require manual login. Both use the HTTPS data service at `https://43.139.54.101/api/v1`. Business data is stored in the server's private PostgreSQL database and read back through the same service. The installer contains the public endpoint only, never database credentials. If the service is unavailable, business operations fail visibly rather than saving into a local fallback. Local Docker PostgreSQL is used for explicitly selected test databases. Previously released builds using HTTPS port 80 must be replaced with a validated build using port 443.

Email import follows: validate the TXT file and its rows → deduplicate within the selected country → save the source file, batch and business accounts to the online database → read them back through the application. This is a complete import even if every BHMailer client is offline. Import does not connect to BHMailer, create or verify BHMailer groups, register accounts or receive mail. AutoVinted source batches and business groups remain; BitBrowser groups are resolved only when a window is actually needed.

邮箱账号列表默认显示当前国家的「全部」账号。「本机」按首次新增该邮箱的导入批次与当前桌面端设备标识筛选，顶部计数及来源文件随之切换。重复导入沿用原批次。来源未知的历史批次显示在「全部」。工作台按账号 ID 定位时尽量保留当前范围，仅当目标属于其他设备或来源未知且当前为「本机」时切到「全部」。

The [historical acceptance record](../docs/desktop/xinlan-integration-assessment.md) retains the previous local-sync and BHMailer-group evidence. Those historical checks are not current import requirements. See [shared BHMailer semantics and acceptance](../docs/desktop/xinlan-shared-service.md) for the current design and outstanding live tests.

The Windows x64 installer includes isolated Python 3.13.11, pywinauto 0.6.9 and their pinned dependencies, including the Microsoft MFC and Visual C++ runtime DLLs required by `win32ui`. Prepare the shared runtime in `desktop_app/runtime/python` with `scripts/prepare-windows-python.ps1` and the matching x64 DLLs (`-VcRedistDirectory`). Run `npm run build` and `npm run verify:python` on Windows with a responding Apple USB interface provided by Apple Devices or iTunes. Packaging compares the verified runtime digest before and after copying it to `resources/python`. Both modes use the embedded interpreter exclusively. Live settings receipts are saved under the application's user-data directory. `xinlan-settings-check.mjs` reads saved settings for diagnostics.

iOS detection and connection setup validate the actual usbmux `ListDevices` response. The Microsoft Store Apple Devices app can provide this interface without the legacy `Apple Mobile Device Service` name. A missing service name never blocks USB enumeration; a valid empty list means the host is ready but no phone is enumerated. After the Store app first replaces legacy Apple support components, reconnect and unlock an already attached phone if needed. See [Apple Devices compatibility release](../docs/desktop/release-0.1.15.md) for real-device and installer evidence.

Windows desktop app built with Electron, TypeScript, React and Vite. The renderer uses Vite HMR; each account runs in its own Node worker process, including accounts within a workbench queue. The preload exposes only TXT parsing, queue start/stop, worker restart, window close and event subscription.

The renderer UI uses Mantine Core with a shared light theme. The account table scrolls inside the dashboard while the surrounding controls stay fixed to the window. The imported-file dropdown marks the current selection with bold dark-green text and a light-green full-row background, without a leading checkmark. Selection remains visible when another option is hovered or keyboard-focused; option text is at least 13px.

The navigation includes system status and email accounts. Email TXT/CSV imports are parsed in Electron's main process and archived in the active business database.

Before a verification request, the online service chooses an enabled, available shared BHMailer profile and reads its complete account inventory. Existing mailboxes are reused; only a conclusively missing mailbox is added using its authorized business-account credentials and verified by another complete inventory read. A mailbox has no permanent BHMailer binding or imported flag. The same profile receives mail for the current task; the next task may choose another. No BHMailer groups are created, changed or verified.

AutoVinted locates BHMailer and BitBrowser from running processes, Windows installation records and shortcuts. Use 「本机客户端」 to select a program when discovery is ambiguous; selections stay local. On a Windows computer already signed in to BHMailer, click 「连接并共享心蓝」 to read the existing authorization and detect the usable region. The authenticated HTTPS service stores the shared authorization securely and returns only non-secret profile status. Other computers do not need BHMailer or its API Key. Manage enabled profiles in the application; 「重新连接心蓝」 replaces the authorization on the original shared profile. Client changes in authorization ID/API Key remain subject to live testing.

Source launches use the online service when `VINTED_DESKTOP_DATABASE` is unset or names the business database `autovinted`. To run an isolated database test, set it to the name of the dedicated fixture database. Only these tests use `VINTED_DESKTOP_DB_PORT`. The old local business database is retained as a historical archive. Recorder evidence and device settings stay on the current Windows device.

Source and packaged launches automatically start a loopback Recorder and store evidence in `recorder/evidence.sqlite3` under the application's user data directory. The packaged app uses its bundled Python. Source launches use the configured desktop Python runtime, then `PYTHON`, then Python on PATH. Set `VINTED_TEST_DB_URL` explicitly when a source-run test needs to connect to a separately managed Recorder.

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

The Local API uses `BITBROWSER_API_URL` when set; otherwise it reads the installed BitBrowser client's published loopback address from `%APPDATA%/BitBrowser/config.json`, falling back to `http://127.0.0.1:54345`. This workstation uses port 45445 because Windows currently reserves the range containing 54345. `BITBROWSER_TIMEOUT_MS` controls API, refresh and browser timeouts.

Keep at least one enabled shared BHMailer client signed in with its HTTP API plugin enabled on any connected Windows computer. The server distinguishes user-enabled state, authorization validity and actual client availability; `getApiInfo` success alone is insufficient. Each application reads the same server status instead of independently probing the paid API. Missing mail for one mailbox is not an offline result for the whole profile. Keep authorization and mailbox credentials out of source control, logs, screenshots, reports and Recorder metadata.

Import accounts from the email accounts page. Configure the authorized HTTPS refresh link in System Configuration as a shared default, or set an account-specific override. The app loads the refresh page in a hidden Electron window when a task requests a rotation. The workbench displays the verified status, previous and new addresses, elapsed time and cooldown when the service supplies them. A failed row can be retried independently. Stopping the queue prevents new work from starting; it does not cancel an in-progress refresh or browser launch. Browser close is a separate recorded action.

## Scope and integration status

The worker refreshes each account's configured URL (falling back to the shared system URL) and requires a success response before creating or opening that row's BitBrowser profile. The workbench queue selects enabled accounts eligible to start registration, bounded by the selected concurrency. The email account table’s single-account `启动` action prepares and opens the selected account’s window, then registers in the same session. Confirmed registration without an immediate ban or pending verification is saved as `正常`. On GB, a confirmed ban is saved before the official appeal begins. A verified support receipt advances the status to `已申诉`. Preparation failure or an unconfirmed registration result ends the workflow. The workbench queue does window preparation. The table also exposes individual registration and appeal actions.

The account-window workflow uses the BitBrowser baseline profile to request fingerprint candidates for new windows. When an account actually needs a window, the application creates or reuses a BitBrowser group named `[country code] original filename`. New and existing account windows use the group attached to their source file, the country’s Vinted website as a custom platform, and disabled multi-open. See the [desktop workflow](../docs/desktop/bitbrowser-vinted-workflow.md).

Registration first prepares the mailbox through the online service, then requests a code in the bound window and uses the selected shared BHMailer HTTP API through that service to fetch the current account’s Vinted mailbox code and submit it on `/users/verification/email`. Outlook browser login is not used. When the API is unavailable or no unique fresh code is found, the account stays 待验证邮箱 with a recorded reason and registration is not resubmitted. Wallet access starts after the registration POST receives and finishes its response, regardless of which page the account then shows. A click or dispatched request alone is insufficient. A provider is stored only when account ownership is verified and `/wallet/setup` clearly renders its provider disclosure. If the initial visit precedes session establishment, collection retries after status review; a ban is persisted and its original notice captured before that retry. Unknown pages retain evidence and are checked through protected settings rather than treated as success. Open can backfill confirmed banned and appealed accounts while preserving their appeal state. Collection failure records the actual reason and does not invent a provider. Balance activation and personal-data entry are outside this collection step. Pending-verification accounts cannot launch or register again; use 打开 for inspection.

The wallet collector recognizes both “is managed by” and “is being managed by” as current-provider disclosures. Future migration terms do not establish the current provider. If 打开 confirms the bound email in account settings and finds a missing provider, it checks the wallet before continuing pending email verification.

New registrations generate an independent password under the current form rules. A candidate is persisted only as recovery data before submission; accepted submission (including verification or ban) writes it to 店铺密码. Historical unknown passwords are never replaced with invented values.

Each stage-one account launch now writes an independent `BitBrowser account window startup and binding` run to the local Recorder database. Ordered steps record the BitBrowser API check, authorized IP refresh, profile creation/read-back, CDP open, sequence read-back, account-row binding write, and Vinted homepage check. The main process acknowledges the database binding write to the worker; the run cannot report binding success before the account row and window IDs have been persisted. Failures retain the failed step and error summary.

## Test database

The email account table includes 封禁间隔 (`ban_interval`). A new submission persists `registration_submitted_at` before its single submit click. Confirmed bans are saved first, then the original moderation message timestamp is collected from its message body in the bound country session. The interval excludes appeal receipts and conversation-list updates. If the notice is unavailable, the first detection is explicitly labelled as an estimate; missing historical submission times remain unknown. Recovery reuses the saved submission time, and later status changes retain this timing history. The existing registration observation remains unchanged. Independent persisted checks run at 1, 5, 30 and 60 minutes from submission, deferred only while the same account or bound window is active. Reviews inspect the inbox and protected account settings: ban evidence wins; otherwise email, phone and identity pending states are classified in that order. “Normal” requires the bound email to match and no email, phone or identity pending prompt. An empty inbox alone is not proof of a normal account. Reviews never submit a verification code. Every confirmed ban from launch, standalone registration, Open and background checks inspects appeal history and schedules an appeal if none is confirmed. A later detection can resume a previously failed job; existing submission attempts only recover their receipt. Jobs wait only for their own account/window and resume after restart. Each account has an independent Worker; another account can operate concurrently. Existing attempts only recover their matching receipt; the same decision is never resubmitted. Unsupported countries retain the ban and a reason. Network or page failures retry without changing the saved status. The desktop app must be running; overdue checks resume after restart. See [ban detection and timing](../docs/desktop/ban-timing.md).

Acceptance uses `db.client.Recorder` and the service in `db/local_service.py`. When the Mac loopback service is not reachable from Windows, point the recorder at a local service with `VINTED_TEST_DB_URL`; acceptance runs and build artifacts stay under `D:\CodexData\CodexDownloads` where applicable.

The GB appeal stage is available for blocked email accounts. It uses the official notice link and stores a matching support receipt as `已申诉`. Registration without a ban and verified reinstatement use `正常`.

Account row actions show loading until their operation finishes; launch, registration and appeal retain loading until their own account task reaches its terminal event. CDP reconnects verify the existing profile endpoint before requesting another browser open. Appeal recovery accepts a matching outgoing body and explicit acknowledgement in the original moderation thread. See [action acceptance](../docs/desktop/action-launch-acceptance.md).

The account table’s 打开 action checks the protected account settings and matches the saved email. When the bound window is signed out, AutoVinted opens the official sign-in dialog, switches to email login, verifies the saved store email and password in the form, and submits once. It reports an unconfirmed login as an error and preserves the previous account status. After login, unconfirmed email is saved as 待验证邮箱. Once email is verified, a missing or unverified phone number (including an add-phone prompt) is saved as 待验证手机号. Pending identity verification is saved as 待验证身份ID. Multiple pending items follow email, phone, then identity priority. `python scripts/open-login-acceptance.py` covers login fixtures, registration regressions and the explicitly selected live account (`VINTED_LIVE_ACCOUNT_ID=47`, window 2251).

Registration eligibility is shared by the renderer, launch queue and registration IPC. The persistent `registration_confirmed` fact survives status changes. Startup backfills confirmed legacy accounts without changing passwords or submission times. Ambiguous submissions, historical credentials without confirmation, and unknown future statuses require inspection through 打开; only clearly unregistered accounts without submission evidence can register.

After submission, registration also accepts a late privacy popup during the existing observation window. If protected account settings confirm the bound email is registered but still unverified, the same browser requests a numeric code through the verified resend flow and continues with BHMailer; it never resubmits registration. Code input detection ignores the header search field and rejects ambiguous forms before mailbox access. The server controls mailbox polling with bounded attempts and increasing intervals to allow for delayed delivery. All reads use the original verification request time, and asynchronous polling keeps the original `getResult` job ID. Repeated desktop requests resume the same server task rather than issuing another site request. Mail timestamps are interpreted using the originating BHMailer client timezone when no absolute timestamp is returned. API failure or budget exhaustion retains 待验证邮箱. The purchased MS mailbox helper is a separate client plugin and must be enabled for automatic initial Microsoft OAuth handling; API quota and helper quota are recorded separately.

The settings recovery path now uses the numeric verification page and its visible “Didn't receive our email?” → “Resend verification code” controls. The settings “Confirm email” button sends a link email and does not prove numeric-code delivery. The resend form must contain the bound email; it is submitted once, and its actual `email_code?view=enterCode` return route is accepted. BHMailer returns the mailbox, sender, recipient, receipt time, subject and body together. Numeric extraction checks ownership, official sender, freshness and a unique six-digit verification phrase, including the actual HTML-to-text format where the digits directly precede “This”. Independent receipt tests do not submit the code. See the latest [live acceptance](../docs/desktop/xinlan-integration-assessment.md).

Full verification binds the receipt to the current registration/resend timestamp and reads protected settings after a single code submission. A redirect alone never confirms completion. A later Open check may restore a missing store password only from a complete, accepted submission record; explicit rejected submissions and existing store passwords are excluded. An “email already registered” form response preserves the registration fact without accepting the newly generated password.

Registration observes service challenges passively within the existing observation period. A late consent popup may be handled again before submission only when the same button proves no pointer/click dispatch and no same-site POST occurred; any uncertainty stops resubmission. Homepage skeletons use the protected-account check rather than treating an avatar as proof.

Recorder runs include the loaded module hashes, outcome evidence, error observations and screenshot references. Distinct live scenarios keep a complete page screenshot; repeated scenarios reuse it. Fixture screenshots remain separate. The user-provided browser password-save prompt does not interfere with DOM automation and is left alone unless it actually blocks an operation. The authorized first-batch acceptance and its current limitations are tracked in the local `batch-email-validation-progress.md` report. `scripts/export-batch-email-scenarios.py` exports the scenario catalog, ordered runs and screenshot gallery for later AI route analysis; observed cases and unverified suggestions must remain distinguishable.

See [first-ban automatic appeals](../docs/desktop/first-ban-appeal.md) for the current rule, button lock diagnosis and acceptance evidence.

完整分组验收必须从实际账号列表「启动」执行；分阶段调用不能替代完整流程验收。手动账号列表「启动」和「打开」完成后保留窗口；工作台队列及其他自动流程成功、失败或提前结束时保存结果和证据后关闭绑定窗口，不删除配置和账号。同一完整流程阶段间不关闭。

用户补充：由 AI 自动执行的测试即使点击账号列表「启动」，也在实际终态保存证据后关闭窗口；人工点击保留的产品规则不变。自动测试先核验产品保留行为，再自行关闭且核对进程消失。

See [account task isolation](../docs/desktop/account-task-isolation.md) for independent Workers, account/window locks and scoped completion events.

# 本地测试数据库

## 当前阶段

当前先在 Mac 本机运行 SQLite 数据服务，文件位于 `~/CodexData/vinted-test-db/vinted-tests.sqlite3`，HTTP 仅监听 `127.0.0.1:8765`。服务代码和结构定义在 `db/local_service.py` 与 `db/schema.sql`。后续可将同一实体模型迁移至线上 PostgreSQL 等服务，并增加经过授权的同步机制。

## 数据模型

`schema_migrations` 记录数据库结构版本；健康检查会返回当前版本，便于后续 Mac/Windows 客户端和线上库进行兼容迁移。

- `environments`：Windows/macOS 主机、操作系统、驱动及版本信息。
- `devices`：iOS/Android 设备、型号、系统版本及经哈希处理的设备指纹。
- `test_runs`：一次独立任务运行、应用/任务版本、执行环境、目标设备和最终结果；多个任务分别建 run，不把它们合并成一个流程运行。
- `test_steps`：每个动作的顺序、耗时、状态、错误类型和结构化证据。
- `artifacts`：截图、日志片段等本地证据的路径、哈希、脱敏标志及关联步骤。
- `secret_refs`：外部系统钥匙串或未来密钥管理服务中的凭据引用，不保存秘密正文。

字段采用可空扩展属性及 JSON 元数据，覆盖多设备、多操作系统和多驱动。本项目测试授权允许临时测试账号的密码和验证码写入本机 Recorder，并允许诊断截图保留原始内容。跨机器同步和外发仍需单独授权；Cookie、令牌、OTP 秘钥、恢复码及完整授权 URL继续作为独立秘密处理。数据库/API 对这些非本次授权范围的字段保持拒绝。

## 本地服务接口

- `GET /health`：返回服务和表结构状态。
- `POST /environments`、`/devices`、`/runs`、`/steps`、`/artifacts`、`/secret-refs`：分别创建相应记录，JSON 字段可直接传对象或数组。服务拒绝 Cookie、令牌、OTP 秘钥等未授权秘密字段，并只允许 schema 中定义的列。
- `GET /runs?flow_name=…&status=…&limit=…&offset=…`、`GET /runs/{id}`、`GET /steps?run_id=…`：查询运行和步骤；`limit` 每页最多 500 条，`offset` 用于分页读取完整历史。
- `GET /metrics`：汇总各流程通过/失败/阻塞次数、失败代码分布和步骤平均耗时，便于发现重复故障及耗时热点。
- `PATCH /runs/{id}`、`PATCH /steps/{id}`：更新状态与结束时间、耗时、结果/错误摘要和结构化证据；接受本项目授权的测试账号密码和验证码字段，仍拒绝未授权秘密字段。

`db/client.py` 提供 `Recorder`，可让后续 iOS/Android/Windows 自动化流程自动登记运行和步骤，并计算步骤耗时；以 context manager 包住每个可诊断动作，异常时记录异常类型和详细原因并将步骤标失败。授权的测试账号密码和验证码不会被自动脱敏；Cookie、令牌、恢复码、OTP 秘钥及授权 URL 仍作单独秘密处理。
长周期优化流程应使用 `/runs` 分页读取历史，不要固定只看最新一页；用 `Recorder.record_evidence(step_id, evidence)` 保存后置条件和路线选择证据。
默认连接本机服务。线上服务打通后可通过参数或 `VINTED_TEST_DB_URL` 指定服务地址；客户端强制非本机服务使用 HTTPS。

```python
from db.client import Recorder

with Recorder("Google sign-in", device_id="test-phone-01", app_name="Vinted") as run:
    with run.step("Open login options"):
        open_login_options()
```

`with` 正常退出自动记为 `passed`，异常退出自动记为 `failed` 并继续抛出原异常；每个 `step` 自动记状态和耗时。业务需要显式标注 `blocked` 等结果时可在退出前调用 `run.finish(...)`。项目规则要求每次测试/能力验证都这样建立运行记录，并核实写入结果。

## 流程可还原性要求

- 步骤记录必须覆盖所有影响结果的操作、选择和分支，使读者能从数据库还原实际执行路径；仅有“登录失败”“需要验证”等摘要不足以说明流程。
- 登录/注册测试至少分步记录：选择“登录”或“注册”、选择的认证方式、关键页面/选项、提交后的页面结果，以及最终成功或阻塞原因。若页面没有提供某选项，也记录未出现/不可用，避免事后无法区分。
- 用清晰的步骤名和结构化证据描述选择与结果。例如 `run.step("Choose sign-in (not sign-up)")`，后续分别记录打开 Google OAuth、账号标识被接受、密码提交结果、额外验证选项和最终状态。
- 证据可记录页面状态、选项名称、错误类别、诊断信息以及本项目测试授权覆盖的密码和验证码。诊断截图按用户授权保留原始画面，不遮蔽或隐藏测试信息。Cookie、令牌、OTP 秘钥、完整授权 URL仍不属于此授权范围。
- 运行结束后按 `GET /runs/{id}` 和 `GET /steps?run_id=...` 核对运行及逐步记录完整、顺序正确且与实际流程一致。

对于不方便改代码的既有命令，可用 `db/run_command.py` 包装；它会记录流程、退出码、运行状态和耗时，测试输出仍转发到终端但不会存进数据库。它适用于能访问数据库服务的同一台机器；Windows 若无法访问 Mac 的回环地址，应先把 SQLite 同步包导入 Windows 本地库，或待安全的线上服务启用后通过 HTTPS 连接。

```sh
python3 db/run_command.py --flow "Android smoke test" --device-id android-lab-01 --app ExampleApp -- python3 tests/smoke.py
```

服务绑定回环地址，不向局域网开放。数据存于用户级 CodexData 目录；SQLite 单文件便于备份与未来迁移。服务以用户 LaunchAgent `com.vinted.testdb` 常驻，并在登录时启动、异常退出时重启。部署副本和日志均位于 `~/CodexData/vinted-test-db/`，项目内 `db/` 是可审阅的源版本。

数据库目录权限为 `0700`，数据库、备份和日志文件权限为 `0600`，仅当前 macOS 用户可读取；服务进程使用 `umask 077` 创建文件。

另有 `com.vinted.testdb-backup` 用户 LaunchAgent 每天 03:15 运行 SQLite 一致性备份，保留最近 30 天；备份位于 `~/CodexData/vinted-test-db/backups/`，并在完成时执行 `PRAGMA integrity_check`。

## 运行

```sh
curl http://127.0.0.1:8765/health
launchctl print gui/$(id -u)/com.vinted.testdb
python3 db/install_local_service.py  # deploy updated source and reload both LaunchAgents
```

SQLite 和 HTTP 服务使用 macOS/Python 标准库，无需额外安装数据库软件。LaunchAgent 从 CodexData 中的部署副本启动，因为 macOS 隐私权限阻止 LaunchAgent 直接读取 Documents 下的项目工作区。

## 离线迁移准备

`db/sync_bundle.py` 可把脱敏记录导出为带版本号和 SHA-256 校验的 JSON 包，再按外键依赖顺序幂等导入另一份同 schema 的 SQLite 数据库。未标记为脱敏的 artifact 不会进入同步包。此工具为后续 Windows/线上数据库接通做迁移准备，不会自行联网或上传数据；真正同步前仍需确定线上端点、认证和授权。

`db/schema_postgresql.sql` 是未来线上 PostgreSQL 的兼容目标结构草案，保留与 SQLite 相同的表名和 ID，并将扩展 JSON 字段映射为 JSONB。尚未连接或验证任何线上 PostgreSQL 实例；启用前需按实际服务提供商及认证方式执行迁移并验证数据导入。

```sh
python3 db/sync_bundle.py export ~/CodexData/vinted-test-db/vinted-tests.sqlite3 ~/CodexData/vinted-test-db/latest-sync.json
python3 db/sync_bundle.py import /path/to/target.sqlite3 ~/CodexData/vinted-test-db/latest-sync.json
```

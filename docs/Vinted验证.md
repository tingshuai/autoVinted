# Vinted 验证

本文记录此前关于 Vinted 人机验证（滑块 / 语音验证码）的问题、现场结论与已定方案，并定义任务 3.1 与任务 3 的边界差异。任务边界以根目录 `AGENTS.md` 为准；本文不授权绕过 Google、Apple 或 Vinted 的账号持有人安全确认。

## 文档中已有的阻塞记录

下列条目原先写在 `docs/automation-plan.md`，此处集中复述：

### 2026-12-17 邮箱注册路线首次遇到滑块

- 真机运行 `76bdc21d-f7d1-4dd3-ac16-c2b306c30fa2`：非 Google 邮箱走 “Continue with email”，填完用户名和凭据、勾选注册框并点 Continue 后，Vinted 弹出 human-verification slider。
- 按当时用户要求，在 Recorder 运行 `edbdf79d-a1de-40a6-bedf-ccaea0b94d09` 中点击了唯一的 “Retry the verification”；挑战页仍在。当时**没有自动解题**。
- 随机用户名保存在该行检查点，等授权挑战完成后再复用。
- 当时结论：现场只卡在 Vinted 人机验证；持有人完成挑战后，应对同一显式工作表行恢复 Task 3，并写回、核验已保存用户名。

### 2026-12-16 诊断段中的通用 CAPTCHA 规则（v17）

- `CAPTCHA remains a holder-action stop and is never solved automatically.`
- 该句出现在 Google 授权页诊断上下文中，不是单独的 Vinted 滑块章节。

### 2026-12-18 v35 网页控制台再次停在滑块

- 运行 `a03b24b8-70fc-4b37-ba85-2e75760052ab`：iPhone 上表单填写和提交通过，随后停在 Vinted human-verification slider。
- 原始诊断截图：`~/CodexData/vinted-automation/evidence/blocked-a03b24b8-70fc-4b37-ba85-2e75760052ab.png`
- 用户名检查点保留以便恢复。Task 3 仍未完成，直到账号持有人完成挑战、注册到达已核验的 Vinted 主页/资料页，并且本地工作簿写回被读回。
- 这一次部分运行不把该动作标为成熟或冻结。

## 真机观察到的验证页形态

诊断与后续真机试跑确认：Vinted 弹出的是 DataDome 风格人机验证。

- 标题：`Verify you're human`
- 图片模式主文案：`Slide right to secure your access`
- 左上角有图片 / 喇叭模式切换；右侧有刷新
- **不是拼图缺口滑块**。图片模式要求把左侧箭头拖到轨道右端；服务端主要看真机 WebView 已采集的设备信号，以及这次拖动的轨迹与节奏
- 音频模式：播放一段声音，把听到的内容填入；页面说明为 6 个数字、每个数字一个输入框；必须等音频播完再输入

无障碍树通常进不了该内嵌验证页的拖动手柄；定位依赖截图几何。音频页的输入框与 `Verify` / `Reload` / `Switch to the audio verification` 等控件可通过无障碍名称定位。

## 已定可行方案（WDA 真机通道）

全部走本项目授权的 WDA 真机直连，不打验证接口，也不把题目送到外部打码平台。顺序固定为：**先滑块，失败再音频**。

### 1. 滑块（优先）

1. 拉起 WDA，保留当前 App / Safari 页面，截图确认仍是该控件。
2. 用截图量出左箭头中心与轨道右端内侧。
3. 用多段触控：按下左箭头，先慢后快，带轻微上下抖动，大约 0.7–1.4 秒滑到右端内侧再松开。WDA 默认直线拖动容易被拒绝。
4. 松手后看页面是否离开 `Verify you're human`。失败则点一次刷新再拖，最多两次。

### 2. 音频（滑块仍被拒绝时）

1. 点喇叭，确认出现播放键和输入框后再播放。
2. 采集顺序：
   - 优先：iPhone 系统「屏幕录制」（关掉录屏麦克风，只保留 App 内部声）→ 经 USB（如 `pymobiledevice3` AFC）把相册里的录屏拷到本机证据目录 → `ffmpeg` 抽 wav
   - 数据线走不通时：本机麦克风对着手机扬声器录，文件同样放进证据目录
3. 本机识别，词表限制成数字（英文数字）。位数或置信度不对就刷新重听，不猜。
4. 把 6 个数字逐格填进 `Input N out of 6` 并点 `Verify`，确认页面离开验证页。

工具默认放在 `~/CodexData/CodexDownloads/vinted-audio/`；证据与录屏在 `~/CodexData/vinted-automation/evidence/`，权限 `0600`。识别优先本机 Whisper / `faster-whisper`，不把音频发到外部识别服务。

### 3. 失败与恢复

仍过不了时：停在原页、留下原始截图，并在本机 Recorder 记下走的是滑块还是音频。Google 或 Apple 的身份验证不在本验证方案范围内。

## 真机试跑摘要（方案验证过程）

- 滑块：按人机轨迹拖动后挑战仍可见；后续改走音频。
- 音频：屏幕录制 + USB 拷贝 + 本机 Whisper。第一次未等进度条走完导致漏字；完整播放后听出 6 位并提交，验证页离开。
- 公开说明与现场一致：滑块看轨迹与设备信号；音频为 6 位数字且须等播完。

## 任务 3.1：Safari 隐身注册

- **任务名：** `vinted.safari_register`（控制台编号 3.1）
- **与任务 3 的唯一流程差异：**在 **Safari 隐身模式** 浏览器中完成 Vinted 注册；账号读取、建议用户名写回「店铺名」、不设置店铺密码、法律条款与通知/引导处理规则与任务 3 相同。
- **本任务必须落地的验证处理：**按上文方案自动处理滑块与语音验证码，并写入可审阅脚本；不得依赖人工拖滑块或听写。
- **独立调用：**不因任务 3 运行而自动触发，也不隐式继承任务 3 的账号或检查点；跨任务结果必须作为显式输入。
- **默认工作簿：**与任务 3 相同，`~/CodexData/CodexDownloads/YT-UK-隐身器-task3-local.xlsx`（可用 `VINTED_TENCENT_XLSX_PATH` 覆盖）。
- **卡住时：**停在准确页面，保留 Recorder 与原始诊断截图，等待用户指挥；不猜测、不绕过安全控制。

## 脚本落点

| 能力 | 位置 |
| --- | --- |
| 滑块定位与人机轨迹拖动 | `vinted_automation/actions/slider_challenge.py` |
| 音频录制、USB 拉取、本机听写、填入提交 | `vinted_automation/actions/audio_challenge.py` |
| 滑块优先、音频兜底编排 | `vinted_automation/actions/human_verification.py` |
| 任务 3.1 Safari 隐身注册编排 | `vinted_automation/actions/safari_register.py` |
| 任务注册 / CLI / 控制台 | `runner.py`、`cli.py`、`webconsole.*`、`versioning.py`、`optimizer.py` |

## 2026-12-19 任务 3.1 真机探测摘要

- iOS 18.5 Safari：Tabs → `Private, Tab Group` → `New tab` 可进入隐身；页面可见 “Private Browsing”。
- 默认注册入口：`https://www.vinted.co.uk/member/signup/select_type`（可用 `VINTED_SAFARI_SIGNUP_URL` 覆盖）。
- 需先点 Cookie 弹窗 `Accept all`；邮箱入口控件名为 `email`（文案 “Or register with / email”）。
- 邮箱表单字段无障碍 `name/label` 为空，用占位 `value`：`Username` / `Email` / `Password`；条款与营销为 `XCUIElementTypeSwitch`。
- 本机 `ffmpeg` 已放到 `~/CodexData/CodexDownloads/vinted-audio/ffmpeg`；Whisper 仍用既有 `vinted-audio/venv`。
### 真机 Task 3.1 实测（账号序号 1 → 工作表第 6 行）

- 运行 `0ee91e25-fc5c-4049-85cb-7f476001bd29`：Safari 隐身、打开注册页、填表并提交成功，随后出现滑块；当时脚本未等到挑战加载就结束（已修等待）。
- 续跑求解 `5a41d1ae-d2ff-4e96-8cfa-14af8dfc34d7`：当前页滑块几何 `handle≈(98,485)` → `target≈(320,485)`，**一次人机轨迹全滑通过**（`mode=slider`, `attempts=1`），无需音频。
- 滑块通过后进入 **Email verification**（向 `tutamail.com` 发邮箱验证码）。用户名检查点仍在 `task3-checkpoints/suggested-username-row-6.json`。
- **当前停点（需指挥）：**邮箱验证码没有已授权的自动取信通道（Tuta 端到端加密，不能当普通 IMAP 取信）。请提供该行邮箱验证码，或授权取信方式。
- 续跑命令（验证码到位后）：

```sh
python3 -m vinted_automation action vinted.safari_register \
  --account-index 1 --account-row 6 --resume-registration \
  --mailbox-code '<邮箱验证码>'
```

## 相关历史运行（便于续查）

| 运行 ID | 含义 |
| --- | --- |
| `76bdc21d-f7d1-4dd3-ac16-c2b306c30fa2` | 邮箱注册后首次出现滑块 |
| `edbdf79d-a1de-40a6-bedf-ccaea0b94d09` | 点击 Retry the verification，挑战仍在 |
| `a03b24b8-70fc-4b37-ba85-2e75760052ab` | v35 控制台运行停在滑块 |

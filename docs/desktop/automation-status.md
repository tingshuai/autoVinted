# pywinauto 顶端提示

按用户最新要求，已用小提示替换原大状态条。主屏幕顶端居中显示固定文案 **pywinauto 正在操控电脑**，无边框、置顶，不显示步骤和按钮。文字 10 pt，标准 DPI 下约 13.3 px。

窗口设为 layered、transparent、no-activate，鼠标点击可穿透且不抢焦点；仍会在截图中占用顶部一小块区域，不能称为视觉上完全无遮挡。无需修改 Codex 自身界面。

开始整轮操控时显示。提示不再跟随单次脚本退出：步骤间等待、网络等待、重试、子脚本退出或异常均保持同一窗口。由会话守护进程持有提示；明确结束整轮任务并交还鼠标时才关闭。任务所属 Codex 进程退出后停止接收新步骤，等待在途步骤退出再关闭。步骤继续记录到 Recorder；用户界面无暂停和停止按钮。

源码为 `desktop_app/scripts/automation_status.py`，运行副本已同步至 `D:/CodexData/CodexDownloads/desktop-automation/automation_status.py`。运行按次启动，已通过新进程实际加载验证，无需重启业务应用。

## 验收

`python desktop_app/scripts/automation-status-acceptance.py` 实际启动窗口，验证文案、尺寸（高度不超过40px）、顶部居中坐标、点击穿透及不激活的窗口样式，验证正常和异常时自动关闭。Recorder `03288871-53fd-4cc8-94d3-181b0cb46b82` 三步均通过。

现有管理员操控入口只读 inspect 验证通过：`e917557d-fc2e-4c64-ae73-b8284bd66b28`，新提示随运行自动显示和关闭；未收信、未购买、未实施 API 接入。

复盘：沿用上轮 PID 的首次只读检查失败，已保留记录 `02397681-d244-43d3-a992-5d7f51c84b04`；重新查询当前 PID 10828 后通过。后续每次调用先刷新 PID，不沿用上轮值。无需为本次显示调整重跑无关业务测试。

## 整轮会话（当前版本）

`automation_session.py` 管理提示会话，`run_control.py` 为原入口的可审阅源码，运行副本均在外部 desktop-automation 目录。原 `run-control.py <mode> <PID>` 自动创建/复用当前会话；worker 只加入会话，退出不销毁提示。

- 首次操作前自动 begin-session；也可显式调用 `run-control.py begin-session`。
- 步骤间等待、分析和重试期间不调用 end-session，不凭单步脚本返回宣告鼠标已释放。
- 整轮任务终止或明确交还用户操作时，代理调用 `run-control.py end-session`，核实成功后再告知用户可以使用鼠标。
- end-session 请求先禁止后续输入；在途调用未返回或 worker 未退出时保持提示并报告等待，不提前隐藏。worker 缺失会话时拒绝输入。

验收 `python desktop_app/scripts/automation-session-acceptance.py`：两个独立 worker 共用同一 UI，步骤之间等待后保持显示；子进程非正常退出后仍显示；显式结束后关闭且后续 worker 被拒绝。Recorder `8628429f-d07b-4a7e-950e-87b4674cd9c8` 三步全部通过，数据库结果已读回 session-acceptance.json。

实际心蓝只读 inspect 运行 `f65aed72-b4d3-4779-bfea-da2611f735a4` 通过，使用已部署新会话版本；本次未操作邮箱或购买。前版提示短暂显示是因为跟随单步脚本生命周期，不能表示代理整轮操控已结束，本次改为独立任务会话以消除这个歧义。

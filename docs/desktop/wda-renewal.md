# WDA 手动续签

## 下次续签

1. 公司 Mac 上双击桌面的 **续签到期设备.command**。首次登记、增强源码更新、签名包缺失或距离描述文件到期不足 48 小时时，入口为对应团队生成受管包。终端显示每个团队的实际到期时间，时区为 UTC。
2. 在 Finder 中按 **Shift–Command–G** 打开 `~/CodexData/wda-renewal/distribution`。Windows 能访问已授权的只读共享时直接选择共享目录。使用离线分发时，先将清单列出的 IPA 完整复制到 Windows 的固定目录，再复制同批 `catalog.json`。多台 Windows 可使用同一批文件。
3. 将 iPhone 用 USB 接到使用它的 Windows，解锁并信任电脑。在含此功能的 AutoVinted 桌面客户端中打开 **工作台 → iOS 设备 → 更新本机到期设备**。首次选择含 `catalog.json` 的目录，之后应用记住该位置。手机换到新电脑时，在新电脑上选择一次目录。
4. 看每台设备卡片的 USB 确认结果、构建标识和有效期。正在执行任务或等待代理收尾的设备会跳过，空闲后再次点击即可。缺少信任、通道异常、团队不匹配或 USB 回读失败时，按设备提示处理。安装命令超时或电脑重启后，再次点击会先核实手机现状。

## 设备和开发者账号

Mac 本机台账 `~/CodexData/wda-renewal/devices.json` 是 UDID 和签名团队的对应表。新增手机时，先在目标 Apple 团队登记实际 UDID，再把它加到该团队的 `devices` 数组。新增团队时，在签名 Mac 的 Xcode 登录对应账号，添加独立的 Team ID、Bundle ID 和设备列表。账号登录信息和签名私钥留在 Mac。

Mac 以已签 Runner 中的 Apple 描述文件核实团队、应用标识、设备覆盖和有效期。若 Xcode 沿用了原来的描述文件，续签窗口内会提示「仍待续签」；在 Xcode 处理该团队的账号认证或更新签名资料后，再点同一个入口。没有延长的日期保留原值。

## 维护入口

Mac 桌面入口绑定已部署的固定脚本版本。每次从锁定 SHA-512 的 Appium WDA 16.17.7 源码生成一份独立工程，应用仓库中的增强代码，再由 Xcode 构建。分发目录按构建标识保存 IPA，清单在新包完成后整体替换。更新增强功能时，维护人员在同名任务分支更新源码和 Mac 部署的固定提交。

Windows 从本机 usbmux 枚举手机，按 UDID 匹配团队，读取暂存 IPA 的 SHA-256、包内描述文件和增强标识。首次纳管历史 WDA 时可安装首份受管包。后续按真实有效期处理，USB 回读校验本次随机数、增强接口版本和构建标识。设备已纳管时，业务使用 WDA 前也核对登记的构建。

## 本次部署

公司 Mac 的桌面入口使用提交 `8bf43ad` 的签名工具，首次受管包构建标识为 `20261231T034017567029Z-2d36ffdf`，构建 Recorder 为 `22273307-038a-4280-b6e2-2416c66053ce`。团队 `FG3WQSHC46` 的描述文件实际覆盖 `00008030-001965100EA3802E` 和 `00008101-000A4D4C116A001E`，到期时间为北京时间 2027-01-06 16:54:50。本次打包沿用了该描述文件。历史 iOS 18.5 设备 `00008030-00192D4402D9802E` 需要单独登记。

MS-mini 的本地签名包目录为 `D:\CodexData\CodexDownloads\wda-first-stage-windows\distribution`，已在源码客户端预设。Windows 收到的 IPA 共 6,203,023 字节，SHA-256 为 `382961e8da62974ecfab1e3690ee95b53558d350ef7ad33092406e10541d8a4f`。离线包核实结果在同级目录的 `package-evidence.json`。后续离线分发仍需把 Mac 新生成的包和清单复制到此目录。

签名源码位于 [wda-renew](../../desktop_app/scripts/wda-renew/renew.py)。Windows 安装入口位于 [update_wda.py](../../desktop_app/ios_automation/update_wda.py)。

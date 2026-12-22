# AutoVinted · VT bit 应用资源

## Windows 与 Electron

将解压后的 VT-bit 目录放在项目根目录。推荐 windows/VT-bit.ico 用于 EXE、窗口、桌面快捷方式与安装程序。内含 16、20、24、32、40、48、64、96、128、256 像素。小于 40 像素使用 VT 加圆点。要在所有尺寸保留 bit 字样，可改用 windows/full-bit.ico。小字号可读性有限。

如使用 electron-builder + NSIS，可将以下字段合并到已有 build 配置。保留项目中已有的 extraResources 条目。侧栏适合非一键安装界面，使用自定义安装向导时请先核对版面。

```json
{
  "win": { "icon": "VT-bit/windows/VT-bit.ico" },
  "nsis": {
    "installerIcon": "VT-bit/windows/VT-bit.ico",
    "uninstallerIcon": "VT-bit/windows/VT-bit.ico",
    "installerHeaderIcon": "VT-bit/windows/VT-bit.ico",
    "installerSidebar": "VT-bit/windows/sidebar.bmp",
    "installerHeader": "VT-bit/windows/header.bmp"
  },
  "extraResources": [
    { "from": "VT-bit", "to": "VT-bit", "filter": ["windows/VT-bit.ico", "tray/*.ico"] }
  ]
}
```

Electron 主进程示例，放在 app 就绪后执行。将 tray 保存为模块级变量。状态变化时同步更新图标和提示文字。

```ts
import { app, BrowserWindow, Tray } from 'electron'
import { join } from 'node:path'

let tray: Tray
function createUI() {
  const root = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'VT-bit')
  const win = new BrowserWindow({ icon: join(root, 'windows', 'VT-bit.ico') })
  tray = new Tray(join(root, 'tray', 'idle.ico'))
  tray.setToolTip('AutoVinted · 就绪')
  tray.on('click', () => win.show())
  return win
}
```

## 选择资源

| 场景 | 文件 |
| --- | --- |
| 原始确认稿 | brand/original.png |
| 启动画面、头像、方形标志 | brand/square.svg 或 PNG |
| 圆角应用图标 | windows/app.svg 或 png/ 下对应像素尺寸 |
| 深色侧栏、浅色登录页、关于窗口 | ui/on-dark.svg、ui/on-light.svg，透明底，另有 PNG |
| 单色样式 | ui/mono-dark、ui/mono-white 为深浅双色高对比版本 |
| 托盘 | tray/ 下 idle 就绪、running 运行、paused 暂停、error 异常、offline 离线。可选 ICO 或按像素选择 PNG |
| 网站、PWA | web/ 整组复制到网站同一目录，引用 favicon.ico、apple-touch-icon.png 和 site.webmanifest |

用状态名称和工具提示辅助颜色区分。托盘状态需由程序切换。浅色页面请使用 on-light，避免白色主体与背景混合。

矢量稿按原图轮廓重绘，字形均已转为路径。标准色为深绿 #013C34、暖白 #FFFAF3、青柠 #B9F542。原图的细微纹理和边缘以原始 PNG 为准。

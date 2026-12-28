# AutoVinted-iOS 品牌资源

![VT iOS 品牌预览](preview.png)

| 用途 | 文件 |
| --- | --- |
| 方形标志 | `brand/square.svg`、`brand/square.png` |
| 1254 像素参考图 | `brand/original.png`，由当前 iOS 矢量标志渲染 |
| Windows 应用、安装包及卸载图标 | `windows/VT-ios.ico`，各尺寸均使用青柠底、深绿 VT 和 iOS 角标 |
| 各尺寸都保留 iOS 字样的图标 | `windows/full-ios.ico` |
| 安装向导 | `windows/header.bmp`（150 × 57）和 `windows/sidebar.bmp`（164 × 314） |
| 圆角图标 | `windows/app.svg`、`windows/app.png`、`png/` |
| 深色、浅色和单色界面 | `ui/` |
| 就绪、运行、暂停、错误和离线托盘图标 | `tray/` |
| 网页、收藏图标和站点清单 | `web/` |

安装向导从 `desktop_app/package.json` 读取横幅与侧栏。横幅和侧栏均使用 iOS 应用图标。图标底色为青柠 `#B9F542`，VT 字形和角标底色为深绿 `#013C34`。托盘图标使用相同配色，以圆点显示状态。

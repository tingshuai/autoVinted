import { BrowserWindow, screen } from 'electron';
const releaseDurationMs = 3500;
let currentNotice;
const noticePage = `<!doctype html>
<html lang="zh-CN" data-phase="busy">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <style>
    :root {
      --surface: #fff4f1;
      --border: #e5b5ad;
      --heading: #552521;
      --detail: #74413b;
      --accent: #a3332b;
      --icon-surface: #f9ded8;
      --spinner-track: #e3a49a;
    }
    [data-phase="released"] {
      --surface: #eff9f2;
      --border: #aaceb6;
      --heading: #1d432d;
      --detail: #365e46;
      --accent: #236341;
      --icon-surface: #d8efdf;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; height: 100vh; display: grid; place-items: center; overflow: hidden;
      font: 14px "Segoe UI", "Microsoft YaHei UI", sans-serif; color: var(--heading);
    }
    .notice {
      width: calc(100vw - 32px); display: flex; align-items: center; gap: 16px;
      padding: 17px 20px; min-height: 98px; border-radius: 18px;
      background: var(--surface); border: 1px solid var(--border); box-shadow: 0 7px 16px #21191946;
    }
    .icon {
      display: grid; place-items: center; flex: 0 0 46px; height: 46px; border-radius: 15px;
      background: var(--icon-surface); color: var(--accent); font-size: 23px; font-weight: 700;
    }
    .spinner {
      width: 20px; height: 20px; border: 2px solid var(--spinner-track); border-top-color: var(--accent);
      border-radius: 50%; animation: spin 1s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
    .context { margin: 0 0 2px; color: var(--detail); font-size: 13px; line-height: 1.4; }
    h1 { margin: 0; font-size: 19px; line-height: 1.35; font-weight: 680; }
    .detail { margin: 4px 0 0; color: var(--detail); font-size: 14px; line-height: 1.4; }
    [data-phase="busy"] .released, [data-phase="released"] .busy { display: none; }
  </style>
</head>
<body>
  <section class="notice" role="status" aria-live="polite">
    <div class="icon" aria-hidden="true"><span class="spinner busy"></span><span class="released">✓</span></div>
    <div>
      <p class="context">AutoVinted · 邮箱导入</p>
      <h1 class="busy">请暂时不要使用鼠标和键盘。</h1>
      <p class="detail busy">心蓝正在准备，请稍候</p>
      <h1 class="released">可以继续操作电脑了</h1>
      <p class="detail released">心蓝界面操作已结束。</p>
    </div>
  </section>
</body>
</html>`;
export async function beginXinlanInputNotice() {
    currentNotice?.destroy();
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const { x, y, width: screenWidth, height: screenHeight } = display.bounds;
    const width = 436, height = 138;
    const notice = new BrowserWindow({
        x: Math.round(x + (screenWidth - width) / 2),
        y: Math.round(y + (screenHeight - height) / 2),
        width, height,
        title: 'AutoVinted 心蓝操作提示',
        show: false, transparent: true, frame: false, hasShadow: false,
        focusable: false, skipTaskbar: true, resizable: false, movable: false, fullscreenable: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    currentNotice = notice;
    notice.on('closed', () => { if (currentNotice === notice)
        currentNotice = undefined; });
    notice.setIgnoreMouseEvents(true);
    notice.setAlwaysOnTop(true, 'screen-saver');
    try {
        await notice.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(noticePage)}`);
        notice.showInactive();
    }
    catch (error) {
        if (!notice.isDestroyed())
            notice.destroy();
        throw error;
    }
    return () => {
        if (notice.isDestroyed())
            return;
        const timer = setTimeout(() => { if (!notice.isDestroyed())
            notice.destroy(); }, releaseDurationMs);
        notice.once('closed', () => clearTimeout(timer));
        void notice.webContents.executeJavaScript("document.documentElement.dataset.phase = 'released'").catch(() => {
            if (!notice.isDestroyed())
                notice.destroy();
        });
    };
}

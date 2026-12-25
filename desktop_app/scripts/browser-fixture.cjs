// Browser fixtures must not launch the production main process or its database scheduler.
const {app,BrowserWindow}=require('electron');
app.whenReady().then(()=>{
  const window=new BrowserWindow({show:true});
  void window.loadURL('about:blank');
});
app.on('window-all-closed',()=>app.quit());

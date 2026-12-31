// 시험용 화면. 앱과 같은 버전의 Electron 으로 보이지 않는 창을 띄운다(Dock·포커스에 나타나지 않음). 시험용 데몬 주소만 연다.
const { app, BrowserWindow, session } = require("electron");
const [url, port, userData] = process.argv.slice(-3);
app.commandLine.appendSwitch("remote-debugging-port", port);
for (const flag of ["disable-renderer-backgrounding", "disable-background-timer-throttling", "disable-backgrounding-occluded-windows"]) app.commandLine.appendSwitch(flag);
app.setPath("userData", userData);
app.dock?.hide();
app.whenReady().then(async () => {
  // 바깥 주소로 나가지 않게 막는다.
  const local = (_details, done) => done({ cancel: /^(https?|wss?):/.test(_details.url) && !/^\w+:\/\/(127\.0\.0\.1|localhost)[:/]/.test(_details.url) });
  session.defaultSession.webRequest.onBeforeRequest(local);
  session.fromPartition("persist:paseo-browser").webRequest.onBeforeRequest(local);
  const win = new BrowserWindow({ show: false, width: 1470, height: 868, webPreferences: { webviewTag: true, backgroundThrottling: false } });
  await win.loadURL(url);
});
app.on("window-all-closed", () => app.quit());

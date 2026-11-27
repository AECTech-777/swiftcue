// Another app capturing the screen, like a meeting's screen share or OBS.
// Run with Electron: electron screen-probe.cjs <x> <y> <width> <height>
// Prints JSON: the share of pixels in that rectangle that match SwiftCue's background colours.
// Used to check that content protection really keeps SwiftCue out of other apps' captures.
const { app, BrowserWindow, desktopCapturer, session } = require("electron");
const path = require("node:path");

const [x, y, width, height] = process.argv.slice(-4).map(Number);

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(true));
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } });
  await win.loadFile(path.join(__dirname, "screen-probe.html"));
  const source = (await desktopCapturer.getSources({ types: ["screen"] }))[0];
  const result = await win.webContents.executeJavaScript(`(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: ${JSON.stringify(source.id)}, maxWidth: 7680, maxHeight: 4320 } } });
    const video = document.createElement("video");
    video.muted = true;
    video.srcObject = stream;
    await video.play();
    for (let i = 0; i < 50 && (!video.videoWidth || video.readyState < 2); i++) await new Promise((r) => setTimeout(r, 40));
    await new Promise((r) => setTimeout(r, 300));
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0);
    stream.getTracks().forEach((t) => t.stop());
    const data = ctx.getImageData(${x}, ${y}, ${width}, ${height}).data;
    // SwiftCue's dark background (#0c0d10) and bar colour (#0f1014).
    const near = (r, g, b) => [[12, 13, 16], [15, 16, 20]].some(([R, G, B]) => Math.abs(r - R) <= 5 && Math.abs(g - G) <= 5 && Math.abs(b - B) <= 5);
    let hits = 0, n = 0;
    for (let i = 0; i < data.length; i += 4 * 7) { n++; if (near(data[i], data[i + 1], data[i + 2])) hits++; }
    return { swiftcue: hits / n, frame: [canvas.width, canvas.height] };
  })()`);
  process.stdout.write(`PROBE ${JSON.stringify(result)}\n`);
  app.quit();
});

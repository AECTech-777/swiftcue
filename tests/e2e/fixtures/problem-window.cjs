// A coding problem on screen, like a browser tab in a technical interview.
// Run with Electron: electron problem-window.cjs
// Shows an always-on-top window with a problem statement in the top-left of the screen,
// so the screen solver has real text to read. Prints READY once it is painted.
const { app, BrowserWindow } = require("electron");

const html = `<!doctype html><html><body style="margin:0;background:#fff;color:#000;font:28px/1.45 Consolas, 'Courier New', monospace;padding:32px">
<h1 style="font:bold 34px Arial, sans-serif;margin:0 0 18px">1. Two Sum</h1>
<p style="margin:0 0 16px">Given an array of integers nums and an integer target, return the indices of the two numbers that add up to target.</p>
<p style="margin:0 0 16px">Example: nums = [2, 7, 11, 15], target = 9. Output: [0, 1]</p>
<pre style="margin:0;font:inherit">def two_sum(nums, target):
    pass</pre>
</body></html>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    x: 0,
    y: 0,
    width: 1000,
    height: 560,
    frame: false,
    focusable: false,
    alwaysOnTop: true,
    backgroundColor: "#ffffff",
    webPreferences: { contextIsolation: true },
  });
  win.setAlwaysOnTop(true, "floating");
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
  setTimeout(() => process.stdout.write("READY\n"), 500);
});

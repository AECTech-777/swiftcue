// Renders build/icon.svg to build/icon.png (512 px) and build/icon.ico (16 to 256 px).
// Run with Electron, from apps/desktop:  npx electron scripts/make-icon.cjs
// The outputs are committed; run this again only when the SVG changes.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const build = path.join(__dirname, "..", "build");
const svg = fs.readFileSync(path.join(build, "icon.svg"), "utf8");
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

async function render(win, size) {
  await win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = "data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}";
    await img.decode();
    const c = document.createElement("canvas");
    c.width = c.height = ${size};
    const x = c.getContext("2d");
    x.imageSmoothingQuality = "high";
    x.drawImage(img, 0, 0, ${size}, ${size});
    window.__png = c.toDataURL("image/png");
  })()`);
  const url = await win.webContents.executeJavaScript("window.__png");
  return Buffer.from(url.split(",")[1], "base64");
}

/** An .ico whose entries are PNGs (supported since Windows Vista). */
function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + 16 * images.length;
  for (const { size, png } of images) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL("about:blank");
  fs.writeFileSync(path.join(build, "icon.png"), await render(win, 512));
  const images = [];
  for (const size of ICO_SIZES) images.push({ size, png: await render(win, size) });
  fs.writeFileSync(path.join(build, "icon.ico"), ico(images));
  console.log(`icon.png (512) and icon.ico (${ICO_SIZES.join(", ")})`);
  app.quit();
});

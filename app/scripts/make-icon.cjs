// Draws the app icon (a black rhombus with rounded corners and a Scientifica italic T) into build/:
// icon.png (512 px) plus the sizes Linux desktops use. Run: npx electron scripts/make-icon.cjs "$PWD/build"
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const out = process.argv[process.argv.length - 1];
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 300, height: 300, show: false });
  await w.loadFile(require('path').join(__dirname, 'icon.html'));
  const urls = await w.webContents.executeJavaScript(`(async () => {
    await document.fonts.load('italic 22px S');
    const res = {};
    for (const size of [16, 32, 48, 64, 128, 256, 512]) {
      const c = document.createElement('canvas'); c.width = size; c.height = size; const g = c.getContext('2d');
      const m = Math.max(1, Math.round(size * 0.05)), cx = size / 2, cy = size / 2, r = size / 2 - m;
      const pts = [[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]];
      const rad = Math.max(1.5, size * 0.07);
      // rhombus with rounded corners: start mid-edge, round each corner with arcTo
      g.beginPath();
      g.moveTo((pts[3][0] + pts[0][0]) / 2, (pts[3][1] + pts[0][1]) / 2);
      for (let i = 0; i < 4; i++) { const p = pts[i], q = pts[(i + 1) % 4]; g.arcTo(p[0], p[1], q[0], q[1], rad); }
      g.closePath();
      g.fillStyle = '#111111'; g.fill();
      const fsz = Math.max(11, 11 * Math.round((size * 0.5) / 11));
      g.font = 'italic ' + fsz + 'px S'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#fafafa'; g.fillText('T', Math.round(cx), Math.round(cy + size * 0.02));
      res[size] = c.toDataURL('image/png');
    }
    return res;
  })()`);
  fs.mkdirSync(out + '/icons', { recursive: true });
  for (const [size, url] of Object.entries(urls)) {
    const buf = Buffer.from(url.split(',')[1], 'base64');
    fs.writeFileSync(`${out}/icons/${size}x${size}.png`, buf);
    if (size === '512') fs.writeFileSync(`${out}/icon.png`, buf);
  }
  console.log('icons:', Object.keys(urls).join(' '));
  app.quit();
});

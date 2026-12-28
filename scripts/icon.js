// Draws the Termix icon and writes assets/icon.png and assets/icon.ico. Run: npx electron scripts/icon.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
<rect x="8" y="8" width="240" height="240" rx="52" fill="#1f201c"/>
<rect x="40" y="52" width="82" height="152" rx="14" fill="#3478f6"/>
<rect x="134" y="52" width="82" height="70" rx="14" fill="#3a3c35"/>
<rect x="134" y="134" width="82" height="70" rx="14" fill="#3a3c35"/>
<path d="M62 104l26 24-26 24" fill="none" stroke="#fff" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 300, height: 300 });
  await win.loadURL('data:text/html,<body></body>');
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const urls = await win.webContents.executeJavaScript(`new Promise((done) => {
    const img = new Image();
    img.onload = () => done(${JSON.stringify(sizes)}.map((s) => {
      const c = document.createElement('canvas'); c.width = c.height = s;
      c.getContext('2d').drawImage(img, 0, 0, s, s);
      return c.toDataURL('image/png');
    }));
    img.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}';
  })`);
  const pngs = urls.map((u) => Buffer.from(u.split(',')[1], 'base64'));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((s, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(s % 256, at);
    header.writeUInt8(s % 256, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(pngs[i].length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += pngs[i].length;
  });
  const out = path.join(__dirname, '..', 'assets');
  fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([header, ...pngs]));
  fs.writeFileSync(path.join(out, 'icon.png'), pngs.at(-1));
  app.quit();
});

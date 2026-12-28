import * as esbuild from 'esbuild';
import fs from 'node:fs';

fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync('dist', { recursive: true });

const node = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron', 'node-pty'], logLevel: 'warning', loader: { '.ps1': 'text' } };
await Promise.all([
  esbuild.build({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js' }),
  esbuild.build({ ...node, entryPoints: ['src/main/ptyhost.ts'], outfile: 'dist/ptyhost.js' }),
  esbuild.build({ ...node, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.js' }),
  esbuild.build({ ...node, entryPoints: ['src/cli/termix.ts'], outfile: 'dist/cli.js' }),
  esbuild.build({ ...node, entryPoints: ['src/renderer/layout.ts'], outfile: 'dist/layout.js' }),
  esbuild.build({ ...node, entryPoints: ['src/renderer/views/canvasModel.ts'], outfile: 'dist/canvasModel.js' }),
  esbuild.build({
    entryPoints: ['src/renderer/main.tsx'], outfile: 'dist/renderer.js', bundle: true, platform: 'browser',
    format: 'iife', jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning',
  }),
  esbuild.build({ entryPoints: ['node_modules/@xterm/xterm/css/xterm.css'], outfile: 'dist/renderer.css', logLevel: 'warning' }),
]);
fs.copyFileSync('src/renderer/index.html', 'dist/index.html');
fs.copyFileSync('src/renderer/styles.css', 'dist/styles.css');
// Inter is served from the app itself: the content security policy allows no remote fonts.
const fonts = ['inter-latin-wght-normal.woff2', 'inter-latin-ext-wght-normal.woff2'];
for (const f of fonts) fs.copyFileSync(`node_modules/@fontsource-variable/inter/files/${f}`, `dist/${f}`);
if (fs.existsSync('assets/icon.png')) fs.copyFileSync('assets/icon.png', 'dist/icon.png');
console.log('built dist/');

// The Tauri build serves the same renderer plus a bridge shim.
if (process.argv.includes('--tauri')) {
  fs.rmSync('dist-ui', { recursive: true, force: true });
  fs.mkdirSync('dist-ui');
  for (const f of ['renderer.js', 'renderer.css', 'styles.css', 'icon.png', ...fonts]) {
    if (fs.existsSync(`dist/${f}`)) fs.copyFileSync(`dist/${f}`, `dist-ui/${f}`);
  }
  await esbuild.build({ entryPoints: ['src/renderer/bridge-tauri.ts'], outfile: 'dist-ui/bridge.js', bundle: true, format: 'iife', logLevel: 'warning' });
  const html = fs.readFileSync('dist/index.html', 'utf8')
    .replace("worker-src blob:", "worker-src blob:; connect-src ipc: http://ipc.localhost")
    .replace('<script src="renderer.js">', '<script src="bridge.js"></script>\n  <script src="renderer.js">');
  fs.writeFileSync('dist-ui/index.html', html);
  console.log('built dist-ui/');
}

import * as esbuild from 'esbuild';
import fs from 'node:fs';

fs.rmSync('dist', { recursive: true, force: true });
fs.mkdirSync('dist', { recursive: true });

const node = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron', 'node-pty'], logLevel: 'warning' };
await Promise.all([
  esbuild.build({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'dist/main.js' }),
  esbuild.build({ ...node, entryPoints: ['src/main/ptyhost.ts'], outfile: 'dist/ptyhost.js' }),
  esbuild.build({ ...node, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.js' }),
  esbuild.build({ ...node, entryPoints: ['src/cli/termix.ts'], outfile: 'dist/cli.js' }),
  esbuild.build({ ...node, entryPoints: ['src/renderer/layout.ts'], outfile: 'dist/layout.js' }),
  esbuild.build({
    entryPoints: ['src/renderer/main.tsx'], outfile: 'dist/renderer.js', bundle: true, platform: 'browser',
    format: 'iife', jsx: 'automatic', minify: true, define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning',
  }),
  esbuild.build({ entryPoints: ['node_modules/@xterm/xterm/css/xterm.css'], outfile: 'dist/renderer.css', logLevel: 'warning' }),
]);
fs.copyFileSync('src/renderer/index.html', 'dist/index.html');
fs.copyFileSync('src/renderer/styles.css', 'dist/styles.css');
if (fs.existsSync('assets/icon.png')) fs.copyFileSync('assets/icon.png', 'dist/icon.png');
fs.copyFileSync('node_modules/@vscode/codicons/dist/codicon.css', 'dist/codicon.css');
fs.copyFileSync('node_modules/@vscode/codicons/dist/codicon.ttf', 'dist/codicon.ttf');
fs.copyFileSync('assets/seti/seti.woff', 'dist/seti.woff');
console.log('built dist/');

// VS Code's own icons: Codicons for the interface, Seti for file types.
import seti from '../../../assets/seti/vs-seti-icon-theme.json';

const alias: Record<string, string> = {
  sidebar: 'layout-sidebar-left', plus: 'add', back: 'arrow-left', forward: 'arrow-right', reload: 'refresh',
  splitRight: 'split-horizontal', splitDown: 'split-vertical', up: 'chevron-up', down: 'chevron-down', pin: 'pinned', zoom: 'screen-full',
};

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return <i className={`codicon codicon-${alias[name] ?? name}`} style={{ fontSize: size }} aria-hidden="true" />;
}

type Theme = { file: string; fileExtensions: Record<string, string>; fileNames: Record<string, string>; languageIds: Record<string, string>; iconDefinitions: Record<string, { fontCharacter?: string; fontColor?: string }> };
const theme = seti as unknown as Theme;
const languages: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascriptreact', ts: 'typescript', tsx: 'typescriptreact', json: 'json', md: 'markdown',
  py: 'python', html: 'html', css: 'css', scss: 'scss', rs: 'rust', go: 'go', java: 'java', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp', rb: 'ruby', php: 'php',
  yml: 'yaml', yaml: 'yaml', xml: 'xml', sh: 'shellscript', ps1: 'powershell', bat: 'bat', cmd: 'bat', sql: 'sql', ini: 'ini',
};

export function FileIcon({ name }: { name: string }) {
  const lower = name.toLowerCase();
  const parts = lower.split('.');
  const byExt = parts.slice(1).map((_, i) => theme.fileExtensions[parts.slice(i + 1).join('.')]).find(Boolean);
  const id = theme.fileNames[lower] ?? byExt ?? theme.languageIds[languages[parts.at(-1)!]] ?? theme.file;
  const def = theme.iconDefinitions[id];
  const code = parseInt((def.fontCharacter ?? '').replace('\\', ''), 16);
  return <span className="seti" style={{ color: def.fontColor }} aria-hidden="true">{Number.isNaN(code) ? '' : String.fromCharCode(code)}</span>;
}

// One icon family (Lucide) with a bold, rounded stroke: a touch lighter on small icons so their detail stays open.
import {
  ArrowLeft, ArrowLeftRight, ArrowRight, Bell, Boxes, ChevronDown, ChevronRight, ChevronUp, Circle, CircleCheck, CircleX,
  CircleHelp, Code, Ellipsis, ExternalLink, File, FileCode, FileImage, FileJson, FileText, Files, Folder, GitBranch, Globe,
  History, LayoutDashboard, MessageSquare, LoaderCircle, Maximize, PanelLeft, Pin, Play, Plus, Redo2, RefreshCw, Search, Settings,
  Archive, CheckCheck, CornerUpRight, MailOpen, Pause, RotateCcw, Sparkles, SquareSplitHorizontal, SquareSplitVertical, SquareTerminal, Star, TriangleAlert, Undo2, Activity, WandSparkles, Workflow, X,
  HardDrive, Layers, MemoryStick, MonitorCog, Bot, Brain, Check, Copy, Cpu, FlaskConical, Keyboard, Link, Minus, Network, Palette, Plug, Shield, SlidersHorizontal, Trash2, User, Wrench,
  FolderPlus, type LucideIcon,
} from 'lucide-react';
import { siClaude, siGooglegemini } from 'simple-icons';

const icons: Record<string, LucideIcon> = {
  sidebar: PanelLeft, comment: MessageSquare, bell: Bell, plus: Plus, add: Plus, back: ArrowLeft, forward: ArrowRight, reload: RefreshCw, close: X,
  splitRight: SquareSplitHorizontal, splitDown: SquareSplitVertical, up: ChevronUp, down: ChevronDown, pin: Pin, zoom: Maximize,
  'chevron-down': ChevronDown, 'chevron-right': ChevronRight, terminal: SquareTerminal, 'terminal-powershell': SquareTerminal,
  'new-folder': FolderPlus, refresh: RefreshCw, 'arrow-right': ArrowRight, file: File, 'git-branch': GitBranch, globe: Globe, code: Code, 'link-external': ExternalLink, ellipsis: Ellipsis, folder: Folder, 'arrow-both': ArrowLeftRight,
  discard: Undo2, redo: Redo2, history: History, play: Play, search: Search, sparkle: Sparkles, wand: WandSparkles,
  'star-full': Star, 'star-empty': Star, 'type-hierarchy': Workflow, dashboard: LayoutDashboard, pulse: Activity,
  files: Files, 'settings-gear': Settings, help: CircleHelp, 'group-by-ref-type': Boxes, 'source-control': GitBranch,
  'pass-filled': CircleCheck, error: CircleX, sync: LoaderCircle, warning: TriangleAlert, 'circle-outline': Circle,
  archive: Archive, 'check-all': CheckCheck, open: CornerUpRight, unread: MailOpen, pause: Pause, restore: RotateCcw,
  disk: HardDrive, layers: Layers, server: MemoryStick, gpu: MonitorCog, bot: Bot, brain: Brain, check: Check, copy: Copy, cpu: Cpu, beaker: FlaskConical, keyboard: Keyboard, link: Link, minus: Minus,
  organization: Network, palette: Palette, plug: Plug, shield: Shield, sliders: SlidersHorizontal, trash: Trash2, user: User, wrench: Wrench,
};

const stroke = (size: number) => (size <= 16 ? 1.82 : 1.86);

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  // Claude is always shown with its own mark, never a stand-in. Muted grey everywhere (--claude).
  if (name === 'claude') return <svg className="icon icon-claude" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={siClaude.path} /></svg>;
  const Glyph = icons[name] ?? Circle;
  return <Glyph className={`icon icon-${name}`} size={size} strokeWidth={stroke(size)} absoluteStrokeWidth fill={name === 'star-full' ? 'currentColor' : 'none'} aria-hidden="true" />;
}

const kinds: [RegExp, LucideIcon, string?][] = [
  [/\.(tsx?|mts|cts)$/, FileCode, '#519aba'], [/\.(jsx?|mjs|cjs)$/, FileCode, '#cbcb41'], [/\.json$/, FileJson, '#cbcb41'],
  [/\.(rs|py|go|java|c|h|cpp|cs|rb|php|sh|ps1|bat|cmd|sql)$/, FileCode, '#e37933'], [/\.(html?|xml|s?css)$/, FileCode, '#a074c4'],
  [/\.(png|jpe?g|gif|webp|bmp|ico|svg)$/, FileImage, '#8dc149'], [/\.(md|txt|log|ya?ml|toml|ini)$/, FileText, '#6d8086'],
];

export function FileIcon({ name }: { name: string }) {
  const [, Glyph, color] = kinds.find(([re]) => re.test(name.toLowerCase())) ?? [null, File, undefined];
  return <Glyph className="icon" size={15} strokeWidth={stroke(15)} absoluteStrokeWidth color={color ?? 'currentColor'} aria-hidden="true" />;
}

/** A model provider's own mark, in one color and one size. Nothing is drawn where there is no official mark to use. */
export function ProviderLogo({ cli, size = 14 }: { cli: string; size?: number }) {
  const mark = cli === 'claude' ? siClaude : cli === 'gemini' ? siGooglegemini : undefined;
  if (!mark) return null;
  return <svg className="icon icon-provider" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" role="img" aria-label={mark.title}><path d={mark.path} /></svg>;
}

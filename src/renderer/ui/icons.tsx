// One icon family (Lucide) with a single bold, rounded stroke at every size.
import {
  ArrowLeft, ArrowLeftRight, ArrowRight, Bell, Boxes, ChevronDown, ChevronRight, ChevronUp, Circle, CircleCheck, CircleX,
  CircleHelp, Code, Ellipsis, ExternalLink, File, FileCode, FileImage, FileJson, FileText, Files, Folder, GitBranch, Globe,
  History, Inbox, LayoutDashboard, LoaderCircle, Maximize, PanelLeft, Pin, Play, Plus, Redo2, RefreshCw, Search, Settings,
  Sparkles, SquareSplitHorizontal, SquareSplitVertical, SquareTerminal, Star, TriangleAlert, Undo2, Activity, WandSparkles, Workflow, X,
  type LucideIcon,
} from 'lucide-react';

const icons: Record<string, LucideIcon> = {
  sidebar: PanelLeft, bell: Bell, plus: Plus, add: Plus, back: ArrowLeft, forward: ArrowRight, reload: RefreshCw, close: X,
  splitRight: SquareSplitHorizontal, splitDown: SquareSplitVertical, up: ChevronUp, down: ChevronDown, pin: Pin, zoom: Maximize,
  'chevron-down': ChevronDown, 'chevron-right': ChevronRight, terminal: SquareTerminal, 'terminal-powershell': SquareTerminal,
  globe: Globe, code: Code, 'link-external': ExternalLink, ellipsis: Ellipsis, folder: Folder, 'arrow-both': ArrowLeftRight,
  discard: Undo2, redo: Redo2, history: History, play: Play, search: Search, sparkle: Sparkles, wand: WandSparkles,
  'star-full': Star, 'star-empty': Star, 'type-hierarchy': Workflow, dashboard: LayoutDashboard, inbox: Inbox, pulse: Activity,
  files: Files, 'settings-gear': Settings, help: CircleHelp, 'group-by-ref-type': Boxes, 'source-control': GitBranch,
  'pass-filled': CircleCheck, error: CircleX, sync: LoaderCircle, warning: TriangleAlert, 'circle-outline': Circle,
};

export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const Glyph = icons[name] ?? Circle;
  return <Glyph className={`icon icon-${name}`} size={size} strokeWidth={1.9} absoluteStrokeWidth fill={name === 'star-full' ? 'currentColor' : 'none'} aria-hidden="true" />;
}

const kinds: [RegExp, LucideIcon, string?][] = [
  [/\.(tsx?|mts|cts)$/, FileCode, '#519aba'], [/\.(jsx?|mjs|cjs)$/, FileCode, '#cbcb41'], [/\.json$/, FileJson, '#cbcb41'],
  [/\.(rs|py|go|java|c|h|cpp|cs|rb|php|sh|ps1|bat|cmd|sql)$/, FileCode, '#e37933'], [/\.(html?|xml|s?css)$/, FileCode, '#a074c4'],
  [/\.(png|jpe?g|gif|webp|bmp|ico|svg)$/, FileImage, '#8dc149'], [/\.(md|txt|log|ya?ml|toml|ini)$/, FileText, '#6d8086'],
];

export function FileIcon({ name }: { name: string }) {
  const [, Glyph, color] = kinds.find(([re]) => re.test(name.toLowerCase())) ?? [null, File, undefined];
  return <Glyph className="icon" size={15} strokeWidth={1.9} absoluteStrokeWidth color={color ?? 'currentColor'} aria-hidden="true" />;
}

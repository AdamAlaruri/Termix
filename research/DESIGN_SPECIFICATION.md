# Design specification

Measured from the 2x (retina) screenshots in `cmux/screenshots/`, so values are pixels ÷ 2 = CSS px. Colours were sampled with ffmpeg; macOS screenshots use Display P3, so hex values are close, not exact. Sizes without a sample are estimates (±2px).

## Window
| Item | Value |
|---|---|
| Reference size | 1728 × 1084 |
| Title bar height | 32 |
| Sidebar width | 200 default, user resizable (screens show up to ~355) |
| Window controls | macOS lights top-left → Windows caption buttons top-right (title bar overlay) |

Top-left of the sidebar holds: sidebar toggle, bell (with badge), plus, back, forward. The content title bar holds a blue folder icon and the focused title, 13px semibold.

## Colour (dark)
| Token | Value | Source |
|---|---|---|
| Terminal / title bar | `#272823` | sampled |
| Sidebar | `#222120` | sampled |
| Tab strip | `#1e1e1e` | sampled |
| Divider | `#000000`, 1px | sampled |
| Title bar hairline | `#2e2f2a` | sampled |
| Selected workspace / active tab line | `#3478f6` | sampled |
| Notification ring / badge | `#3f8ff7` | sampled |
| Menu / palette background | `#1f1f1e`, border `#3a3a37` | sampled / estimate |
| Palette selected row | `#222b38` | sampled |
| Text primary / secondary / muted | `#e8e8e6` / `#a3a39e` / `#73736e` | estimate |

## Colour (light, from `site-hero-light.png`)
Background `#ffffff`, sidebar `#fbfbfb`, border `#e4e4e4`, selected row grey `#ececec` or accent blue, text `#1f1f1f`, secondary `#6b6b6b`.

## Typography
| Use | macOS | Windows |
|---|---|---|
| UI | SF Pro | Segoe UI Variable Text, Segoe UI |
| Workspace title | 13 semibold | 13 / 600 |
| Notification text | 11, 2 lines | 11.5 |
| Branch and path | 10.5 mono | 10.5 Cascadia Mono |
| Tab label | 11.5 medium | 11.5 / 500 |
| Terminal | ~12, line 14 (Menlo / JetBrains Mono) | 13 Cascadia Mono, Consolas; configurable |

## Sidebar row
Margin 0 6px; padding 8px 8px; radius 6; gap between rows 3. Title single line with ellipsis. Unread badge: 15px blue circle, 9.5px bold, left of title. Selected: blue fill, white text, secondary text at 80% white. Hover: 5% white fill and a close ×. Workspace colour: 3px bar on the row's left edge (`changelog-tab-colors.png`).

## Pane tab bar
Height 30. Tab: min 110, max 220, padding 0 10, 14px terminal icon, label, × on hover or active. Active tab: terminal background with 2px blue line on top (grey `#6a6a66` in unfocused panes); 1px separators. Right side: four 14px line icons (new terminal, browser, split right, split down), 22px hit area, muted, brighter on hover.

## Notification ring
2px `#3f8ff7` border inset in the pane body with a soft inner glow; flashes twice on arrival.

## Menus
Radius 10, 1px border, shadow `0 10px 30px rgba(0,0,0,.45)`, items 26px high, 13px text, shortcuts right-aligned and muted, separators 1px with 10px side margin, submenu chevron (`changelog-tab-context-menu.png`).

## Command palette
Width 560, near the top, radius 12; 30px input with `>` prefix; 26px rows; shortcut chips with 6% white fill.

## Motion
Almost none. 100ms hover fades, 120ms menu fade, ring flash 2 × 450ms. No layout animation: terminals resize at once.

## Icons
1.5px stroke line icons drawn for Termix (inline SVG). No CMUX assets.

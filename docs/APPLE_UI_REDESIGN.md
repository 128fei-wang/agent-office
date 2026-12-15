# Apple-style navigation and layout (1.65)

Status: planned, implemented in 1.65; extended to the coordinator thread in 1.71.2. This document records the reference study and the rules the rebuild follows. It is not a claim that the product is an Apple app; it is a macOS-native feel for a local, zero-build web app.

## Reference study

| Reference | What we take | What we reject |
|---|---|---|
| Apple HIG · Sidebars | Leading sidebar for top-level areas; two-level hierarchy; SF-style icons; hide/show sidebar; collapse when the window narrows | Critical actions at the sidebar bottom |
| Apple HIG · Toolbars | At most three functional groups; one prominent trailing action; monochrome outline icons; items sit over the column they act on | Custom painted toolbar backgrounds; symbol + text button pairs |
| Finder | Source list with section labels, selection fill, list/detail split, inspector on the right | Dense file-manager chrome on every screen |
| Notes | Three-pane reading flow: list → content → context; calm typography; generous line height | Paper texture |
| Music | Clear sidebar sections; large content headers; album-style cards | Rainbow gradients everywhere |
| System Settings | Grouped inset forms, rounded rows, switches, one accent color | Nested cards with competing borders |
| Mail | Collapsible sidebar, toolbar search, unread badges | Fake window traffic lights inside a real window |
| Puppertino / Glisse / vitrea-ui / locust-glass (open source) | “Glass is chrome, never content”; translucent sidebar/toolbar; opaque content; 8pt spacing; 10–16px radii; system accent | Heavy glassmorphism on text/content |

## Rules for Agent Office

1. **Chrome and content are separate layers.** Sidebar, toolbar and inspector may be translucent; the office canvas, chat thread, terminal and forms stay opaque.
2. **Navigation is a source list, not an icon dock.** Group rows under quiet 11px labels. Row height 34px, 7px radius, selection uses the system accent with a soft fill.
3. **One prominent action per screen.** Main window: 「＋ 开始」. Workbench: send. Other actions are neutral or live in the ⋯ menu.
4. **Toolbar grouping.** Left = window title/sidebar toggle; center = current context; right = actions, at most three groups.
5. **Typography.** SF Pro / system stack for UI; SF Mono for code and terminal. UI 13px body, 11px labels, 15–17px titles. Letter spacing 0 except tiny uppercase labels.
6. **Color.** Neutral window surfaces, system blue accent (`#0A84FF` dark / `#007AFF` light), semantic green/red/amber. Remove neon glows from chrome; keep the pixel office’s own colors inside its canvas.
7. **Shape and spacing.** 8pt grid. Chrome radii 10–12px, cards 12–14px, controls 7–9px. 1px separators at 8–12% opacity.
8. **Motion.** 120–180ms ease-out for selection and hover; no looping glow or gradient text in chrome. Respect `prefers-reduced-motion`.
9. **Light and dark.** Both themes use the same structure. Day is not “paper”; it is macOS light gray with white content.
10. **Responsive.** ≥1180px: full sidebar + list + content + inspector. 980–1180px: icon sidebar or narrower columns. <980px: sidebar becomes a horizontal source strip and panels stack.
11. **Empty states.** A blank app must explain the next action with one primary button, not a dead dropdown.

## Main window target

```
┌──────────────────────────────────────────────────────────────┐
│ toolbar: [sidebar] Agent Office · scenario   stats   ＋开始 ⋯ │
├──────────────┬──────────────┬──────────────────┬─────────────┤
│ sidebar      │ team list    │ office canvas    │ inspector   │
│ 浏览          │ 本地/热桌     │ pixel office      │ sprint/audit│
│  工作台       │ agent rows   │ live feed         │ task rows   │
│  星环         │              │ composer          │             │
│ 管理          │              │                  │             │
│  工作/人脉…   │              │                  │             │
└──────────────┴──────────────┴──────────────────┴─────────────┘
```

## Workbench target

```
┌──────────────────────────────────────────────────────────────┐
│ tabbar: brand · tabs · status · segmented view · inspector ⋯ │
├──────────────┬───────────────────────────┬───────────────────┤
│ source list  │ conversation + composer   │ inspector          │
│ search       │                           │ files / terminal   │
│ 我的团队      │                           │                   │
│ 编排          │                           │                   │
│ 项目/群聊     │                           │                   │
└──────────────┴───────────────────────────┴───────────────────┘
```

## Delivery scope

- New `apple-ui.css` loaded after existing styles on `index.html` and `workbench.html`.
- Main navigation restructured into labeled source-list sections; sidebar can be hidden and restored.
- Topbar regrouped; secondary actions move into a native-feeling ⋯ menu.
- Workbench chrome, sidebar rows, tabs, inspector, empty state, composer and modals retuned.
- Existing pixel office, chat, terminal, orchestration and data flows unchanged.
- Verification: static checks, 356 Python tests, 45 browser pages, 3-round clean worktree, screenshots at 1440 and 1024 wide in both themes.
- 1.71.2: the task board (`work.html`) follows the same shell and adds the coordinator thread above the dynamic task board; the Orca coordinator-driven model is documented in `docs/UI_DIRECTION.md` and `docs/ORCHESTRATION.md`.

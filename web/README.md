# Agent Office Workspace (React + TypeScript + Vite + pnpm + Zustand)

规范入口 `work.html` 的下一代主工作区。迁移期间保留旧 `work.html`/`src/session.js` 作为兼容回退；新应用稳定并通过 golden 测试后接管入口（不删除旧文件）。

## 命令（Node 24 + pnpm 12）

```bash
export PATH="$HOME/.local/node-v24.22.3-darwin-arm64/bin:$PATH"
pnpm install
pnpm dev        # http://127.0.0.1:5174（dev 自动注入本机 browser-session token）
pnpm typecheck  # tsc --noEmit
pnpm test       # vitest run
pnpm lint       # eslint .
pnpm build      # tsc --noEmit && vite build → dist/
pnpm test:e2e   # 浏览器集成冒烟（playwright-core + 本机 Chromium）
```

## 目录与所有权（并行开发约定）

| 路径                                                                                                                    | 所有权                      | 说明                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------- | ----------------------------------------------------------------- |
| `src/App.tsx`, `src/main.tsx`, `src/styles/*`, `src/api/*`, `src/store/*`, `src/utils/*`, `src/components/contracts.ts` | 脚手架/集成                 | 并行任务不要直接修改；需要接口变更先提出                          |
| `src/components/shell/*`, `src/components/sidebar/*`                                                                    | feature/workspace-shell     | 布局壳、顶栏、状态栏、运行侧栏、移动抽屉、新运行入口触发          |
| `src/components/stream/*`, `src/components/gates/*`, `src/components/threads/*`                                         | feature/workspace-stream    | 会话流、工具块、Gate 卡片、子线程时间线                           |
| `src/components/composer/*`, `src/components/newrun/*`                                                                  | feature/workspace-composer  | Composer（队列/Steer/路由/权限）与新建运行弹窗                    |
| `src/components/inspector/*`, `src/components/review/*`, `src/components/remote/*`, `tests/e2e/*`                       | feature/workspace-inspector | 文件树/预览、Changes/Diff/审阅评论、Push 确认、远程主机、E2E 冒烟 |

- 每个组件只编辑自己的目录；测试放在所属目录的 `*.test.tsx`。
- 共享数据来自 `useWorkspaceStore`（`src/store/workspaceStore.ts`）与 `api`（`src/api/client.ts`）；props 契约在 `src/components/contracts.ts`。
- 视觉用 `src/styles/tokens.css` 的 CSS 变量，不硬编码新颜色/字号；所有用户可见文案用中文，组件可访问（aria/role/label）。
- 禁止新增 `window.fetch` 包装、禁止向组件注入全局脚本；所有状态在 React/Zustand 中。

## API / 鉴权

- Bridge 默认 `http://127.0.0.1:8787`（可用 `localStorage['agent-office.bridge-url']` 覆盖）；允许 Origin 端口 5173/5174。
- 浏览器会话 token：serve.py 注入 `window.AGENT_OFFICE_SESSION`；Vite dev 从 `~/.agent-office/browser-session.token` 读取并注入（仅本地 dev）。
- 主要端点见 `src/api/client.ts`；错误以 `ApiError` 抛出（含 `code`/`status`）。

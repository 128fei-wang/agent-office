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

## 本地集成与真实 bridge E2E

新 React 工作区目前作为**试验入口**挂在 `/workspace/`，不会替换旧入口。`/`、`/index.html`、`/work.html` 等旧页面仍按原行为由 `serve.py` 提供；待功能 parity 完成后再切换默认入口。

### 构建与访问

```bash
cd web
pnpm build
cd ..
python3 serve.py 5173
```

打开 `http://127.0.0.1:5173/workspace/`（访问 `/workspace` 会跳转到 `/workspace/`）。`serve.py` 从 `web/dist/index.html` 提供构建产物，只公开 `web/dist/assets/` 与 `web/dist` 顶层的安全静态文件；未构建时会返回中文提示页，提示先运行 `pnpm build`。构建目录 `web/dist` 不提交。

### 环境变量

| 变量                      | 用途                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `BRIDGE_STATE_DIR`        | bridge 与 `serve.py` 共用的状态目录；`serve.py` 从 `<目录>/browser-session.token` 读取并注入 `window.AGENT_OFFICE_SESSION`。测试只使用临时目录，不触碰真实 `~/.agent-office`。 |
| `AGENT_OFFICE_BRIDGE_URL` | 注入 `localStorage['agent-office.bridge-url']` 的 bridge 地址，例如 `http://127.0.0.1:8790`；与 bridge 实际监听地址一致即可。                                                  |
| `CHROME_BIN`              | 可选，指定 Playwright E2E 使用的 Chromium/chrome-headless-shell 可执行文件；未设置时脚本会探测 `$HOME/.local/lib/chrome-headless-shell-*` 与系统 Chromium/Chrome。             |
| `AO_SKIP_WEB_BUILD=1`     | 可选，真实 bridge E2E 复用已有的 `web/dist`，跳过重复的 `pnpm build`。                                                                                                         |

### 一键检查

```bash
bash scripts/check-web.sh
```

脚本在 `web/` 下依次执行 `typecheck`、`test`、`lint`、`build`；检测到可用浏览器后继续运行 mock E2E 与真实 bridge E2E。没有 Node/pnpm 或没有浏览器时会打印明确的 `SKIP` 项与本轮所做/未做的摘要，不会把未运行的检查伪装成通过；命令本身失败则返回非 0。

### 浏览器 E2E

```bash
# web/ 下：原有 mock bridge E2E（桌面 1440 + 移动 390）
pnpm test:e2e

# web/ 下：真实 bridge 可写 E2E
node tests/e2e/real-bridge.mjs
```

真实 bridge E2E 只在临时目录创建 git 仓库与 `BRIDGE_STATE_DIR`，使用随机 bridge 端口、临时 `PATH` 中的假 `claude`/`codex` 与空的临时 providers 文件，不调用外部模型、不读取或输出真实密钥。它实际启动 `python3 bridge.py` 与 `serve.py`，在 Chromium 中验证：

- `/workspace/` 注入 session token、bridge URL 与版本号，页面加载真实运行数据；
- 通过 UI 新建运行，真实 `POST /orchestration/runs` 返回 201，左侧与顶栏出现该运行；
- 假 Worker 通过真实 bridge 发起 approval gate，UI `GateCard` 读取并批准，bridge 状态变为 `resolved`；
- Inspector 读取真实 code run 的 worktree 文件和 turn diff；
- UI 通过真实 `POST /messages` 发送用户消息，消息进入真实持久化队列并在会话流可见；
- 刷新页面后运行、已解决 Gate、消息、文件与 diff 仍在。

截图由脚本输出到系统临时目录并打印绝对路径，不写入仓库。真实 bridge E2E 启动的静态入口必须使用 `5173` 或 `5174` 端口，因为现有 `bridge.py` 的浏览器 Origin 白名单只允许这两个端口；两个端口都被占用时脚本会明确报错退出。若找不到 Chromium/chrome-headless-shell，脚本会打印 `SKIP` 原因并以 0 退出。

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

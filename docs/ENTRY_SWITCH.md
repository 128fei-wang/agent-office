# 默认入口切换到 React 工作台

## 入口路由

`serve.py` 按以下规则提供页面：

| 访问路径 | 行为 |
| --- | --- |
| `/` | `web/dist/index.html` 存在时返回新 React 工作台；不存在时回退到旧 `index.html` |
| `/index.html` | 保留旧 `index.html`（兼容旧 `dev-*.html` 自检页、书签与回退入口） |
| `/classic/` | 返回旧 `index.html`，作为显式回退入口 |
| `/classic` | 302 跳转到 `/classic/` |
| `/work.html` | 继续返回旧会话工作台 |
| `/workbench.html`、`/starring.html`、`/board.html`、`/session.html`、`/team.html` | 保持旧页面入口和原注入行为 |
| `/workspace/` | 保留为构建产物的兼容/调试入口；未构建时仍返回带 `pnpm build` 提示的 503 |

新 React 工作台和旧回退入口都会注入 `window.AGENT_OFFICE_SESSION`、`window.AGENT_OFFICE_VERSION`，并把 `AGENT_OFFICE_BRIDGE_URL` 写入 `localStorage['agent-office.bridge-url']`，同时返回 `Cache-Control: no-store`。默认入口和旧页面不注入 `dev-*.html` 的 fetch 包装；只有显式启用 `AGENT_OFFICE_DEV=1` 的本地开发自检页使用该包装。

`/`、`/index.html`、`/classic/` 均支持 GET/HEAD 与 query string 透传；HEAD 返回与 GET 相同的 `Content-Type` 和 `Content-Length`，但不发送响应体。旧 `dev-*.html` 自检页和基本功能检查仍直接加载 `index.html`，因此 `/index.html` 保持旧应用；新默认入口为根路径 `/`（`start.sh` 与 AgentOffice.app 都打开 `/`）。

## 资源解析

Vite 使用 `base: './'` 构建，`web/dist/index.html` 中的引用形如 `./assets/index-xxx.js` 和 `./assets/index-xxx.css`。页面 URL 是 `/` 或 `/index.html` 时，相对路径会落到根目录 `/assets/...`，而旧页面把 `/assets/brand/`、`/assets/logos/` 等作为公开静态资源。

`serve.py` 在提供默认 React 入口时只改写 HTML 中 `src`、`href` 属性的 `./assets/...`，将其指向已有的受控路径 `/workspace/assets/...`。例如：

```html
<script type="module" src="/workspace/assets/index-xxx.js"></script>
<link rel="stylesheet" href="/workspace/assets/index-xxx.css">
```

这样构建产物的 CSS、JS 和 JS 内部按模块相对路径加载的 chunk 都从 `web/dist/assets` 读取，旧根目录 `/assets/` 下的品牌和图片资源不受影响。这里不使用 `<base href="/workspace/">`，以免改变页面内锚点或其它相对链接的解析位置。

`/workspace/assets/...` 继续使用现有的 `web/dist` 文件解析和类型处理逻辑；`/assets/...` 继续只服务仓库根目录的旧公开资源目录。

## 构建与部署

1. 构建 React 工作台：

   ```bash
   cd web
   pnpm build
   cd ..
   ```

   构建产物位于 `web/dist/`，默认入口需要 `web/dist/index.html` 以及对应的 `web/dist/assets/*`。

2. 同步到部署副本：

   ```bash
   scripts/sync-local.sh
   ```

   `scripts/sync-local.sh` 的 rsync 配置未排除 `web/dist`，会在构建后一并同步。部署前必须先完成构建，避免同步到缺失或不完整的产物。

3. 重启 `serve.py` 后生效。`serve.py` 默认端口为 `5173`，启动入口仍是 `http://127.0.0.1:5173/`。

如果 `web/dist/index.html` 不存在，默认入口会自动回退返回旧 `index.html`，不会返回 503 或空白页；此时 `/workspace/` 仍按兼容行为返回未构建提示。`web/dist` 不需要提交到版本库。

## 回退方案

- 临时使用旧首页：打开 `http://127.0.0.1:5173/classic/`。
- 直接使用旧会话工作台：打开 `http://127.0.0.1:5173/work.html` 或 `/workbench.html`。
- 让默认入口整体回退：删除或移走 `web/dist/index.html`，`/` 和 `/index.html` 会自动回到旧 `index.html`。
- 如需长期切回旧默认，可恢复 `serve.py` 中 `/` 与 `/index.html` 的入口映射。不要删除或改名旧入口文件。

## 安全边界

- `/classic` 只做跳转；`/classic/` 只返回旧 `index.html`。其它 `/classic/...` 路径，包括路径穿越、编码穿越、编码斜杠、反斜杠、点号段和 `.env` 等均返回 404，不映射到静态目录。
- `/workspace/` 继续拒绝空段、`.`、`..`、点文件、编码穿越、反斜杠、null 字节和符号链接逃逸；`web/src`、`node_modules`、`tests`、`scripts`、`.git` 等顶层目录不可公开访问。
- `web/dist/index.html` 只有在解析后仍位于 `web/dist` 内才会被读取；如果被替换为指向仓库外或敏感文件的符号链接，会被拒绝。
- 根目录 `/assets/`、`/src/`、`/vendor/` 的旧公开规则保持不变；新构建资源隔离在 `/workspace/assets/`，不会覆盖旧品牌资源。
- 直接请求 `/web/dist/index.html`、`/web/src/...`、桥接脚本、测试、脚本、文档或密钥文件继续返回 404。`/health` 等 API 由 bridge 提供，不由 `serve.py` 提供。
- `AGENT_OFFICE_DEV=1` 只用于本地自检；生产服务不应启用。

## 测试

```bash
python3 -m unittest tests.test_serve_web tests.test_serve -v
bash scripts/check.sh
```

`tests/test_serve_web.py` 覆盖默认入口注入与资源请求、无构建回退、HEAD、`/classic/` 回退、旧 `/assets/brand/` 隔离、路径穿越与符号链接逃逸、敏感路径 404，以及 `/workspace/` 兼容行为。

## 限制

- 默认入口依赖一次完整的 `cd web && pnpm build`。只同步 `index.html` 或只保留部分 `assets` 会导致前端资源请求失败。
- 默认入口的资源改写依赖 Vite 当前 `base: './'` 产生的 `./assets/...` 引用；如果后续改变构建资源目录或 URL 形式，需要同步更新 `serve.py` 的改写规则和测试。
- 默认入口只接管 `/` 与 `/index.html`，不为任意前端 history 路径提供 SPA fallback；查询参数（例如 `?run=...`）会保留给 React 应用读取。

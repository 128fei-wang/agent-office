## Agent Office v2.22.0

**看见 AI 团队，把事做完。** 本地优先的多 Agent 编排工作台。

### 本次更新（自 v2.21.1 → v2.22.0）

**Observatory · 星穹观测台** ——「星辰记录过去，而我推倒重演。」每一次运行都是一颗星：已完成的沉入星图，进行中的沿轨发光，需要你决策时星体停在你面前。

- **设计系统（Apple 两层材质）**：重写 `tokens.css`（保留全部旧 token 名）：圆角 9/13/20/28/pill、双层柔影、Liquid Glass `--ao-glass-*`（仅功能层）、星象 `--ao-gold`/`--ao-gradient-accent`、墨黑主 CTA `--ao-ink/--ao-on-ink`、编辑衬线 `--ao-font-display`、弹簧缓动 `--ao-ease-spring`；瓷白画布（浅）/ 深空墨色 + 克制极光 + 静态星点（深）；选区、细滚动条、focus ring、reduced-motion。
- **Shell**：`BrandMark` 四芒北极星徽标替换「AO」方块；56px 单行玻璃指挥顶栏（工具收为圆形图标钮、⌘K 搜索胶囊、墨黑「新建运行」）；Apple 分段玻璃导航；玻璃侧栏 + 两行星体列表；半透明状态栏。
- **主会话 + Composer**：编辑式大标题头部、quiet 工具栏；审批决策卡从橙框改为实底「任务控制卡」（琥珀星线、风险胶囊、代码块、强调允许 / 文字拒绝）；空气感对话与可折叠工具卡；浮层玻璃 Composer；空态品牌诗。
- **工作树 / 面板**：玻璃工作树 sheet + 画廊卡片（状态星线、hover 上浮、分段筛选、搜索 pill）；Spotlight 玻璃命令面板（⌘K 键帽、分组、星标选中、品牌页脚）；新建运行步骤卡与渐变星标；共享 Modal（模糊遮罩、28px 圆角、浮影、sheet 入场）；交付卡统一。
- **全部浮层与视图**：AI 同事、Needs You、邮箱、外部 Agent、主机、多仓、Issues、健康、Inspector；时间线、工作流、生态中心、历史、Live、归档、审阅、Stream、Gates、Threads、Queue、Retry、Goals、Checkpoints 统一实底卡片 / 玻璃功能层 / 编辑式标题 / 星点空态语言；仅视觉与信息层级重构，业务逻辑、接口、`data-testid`、可访问名与文案语义零改动。
- **验证**：`python3 -m unittest discover -s tests` 1261 项 OK；`bash scripts/check-web.sh` 全绿（131 测试文件 / 1661 项 Vitest、lint 0 error / 0 warning、mock E2E + 20 套真实 bridge E2E）；`release-gate` 3/3 PASS；部署版真机走查 + 全量回归 `final_sweep.sh` 全绿（13 界面 0 未命名 / 0 溢出）；浅/深/390px 截图见 `docs/evidence/workbench/v2.22.0/`。

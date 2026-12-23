# v2.12.0 · 命令面板可搜到全部运行（突破 50 条上限截断）（任务单）

> 来源：部署走查 `deep_probe2.cjs` 发现——本机 80 条运行时 ⌘K 搜旧运行 `T200-5` 无结果：`buildCommandItems` 先按 `MAX_COMMAND_ITEMS(50) - actionItems.length` 截断运行，再交给 `filterCommandItems` 过滤，导致排在容量之外的旧运行永远搜不到。
> 分支 `feature/v2.12-palette-full-search`（基线 `dev` v2.11.0）。单任务 T2120-1（commandpalette 目录），白名单不与其它任务重叠。

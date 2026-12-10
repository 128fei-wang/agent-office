# S1–S9 交付门禁

门禁由开发/测试执行，验收完成后才交付；用户不需要先跑测试再反馈。

一条命令执行全部门禁：

```bash
ROUNDS=3 bash scripts/release-gate.sh
```

## 门禁定义与证据

| 门禁 | 要求 | 这次执行方式 | 结果 |
|---|---|---|---|
| S1 边界 | 范围、非目标、文件清单明确 | `scripts/check.sh`；audit 的 8 项逐条修复 | PASS |
| S2 最小可用 | 普通用户能走通核心路径 | `scripts/basic-functional-check.sh`：工作台、真实群聊、我的团队、群设置、团队确认页 | 3/3 PASS |
| S3 架构/数据契约 | 状态、锁、持久化、API 契约一致 | Agent/群聊/people 写入 bridge；保存原子化；会话成员快照同步 | PASS |
| S4 测试评估 | 单元 + 集成 + 真实 bridge E2E + 浏览器 | 304 Python、143 Workbench、73 E2E、42 页面 | PASS |
| S5 安装部署 | 安装副本能启动并通过基本路径 | `sync-local.sh` 到临时目录，再跑 basic check | PASS |
| S6 迭代回归 | 连续多轮全量不回归 | `ROUNDS=3 JOBS=2` 全量 3 轮 | 3/3 PASS |
| S7 安全边界 | 匿名读取拒绝、无密钥入库 | 匿名 `/people` 等 401；tracked source 密钥扫描 | PASS |
| S8 健康/可观测 | 健康检查、版本、bootId、日志 | `/health` 临时 bridge + 安装版；日志路径输出 | PASS |
| S9 交付验收 | 功能流程和真实页面验收 | basic functional + 真实浏览器页面 + 手动流程文档 | PASS |

## 交付前必须满足

1. `ROUNDS=3 bash scripts/release-gate.sh` 最后一行是 `RELEASE GATE: PASS`。
2. 安装版 `/health` 的 `version` 与 `VERSION` 一致。
3. 工作区没有未跟踪的临时/备份文件。
4. 真实 `~/.agent-office` 的任务、上传和密钥在测试中未被修改。
5. 失败时先修，不把“页面能打开”当作“功能可用”。

## 本次结果

- 版本：`1.60.0`
- 全量：304 Python / 42 浏览器页 / 3 轮
- 基本功能：`BASIC FUNCTIONAL CHECK: PASS`
- 安装版：`1.60.0`，15 个任务、17 个 Agent，basic check PASS
- 证据日志：`/tmp/release-gate-final.log`；安装版 basic check 输出见 `~/agent-office` 运行记录

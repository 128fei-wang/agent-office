> **定位说明：这是一个独立的示例交付物，不是 Agent Office 的内置功能。**
> Agent Office 是聚合多个 Agent 协作完成任务的平台；本目录仅保留一份示例产物，便于对照“任务交付应该长什么样”。它不在 Agent Office 导航、命令面板或 bridge 中注册。

# Shop Ops · 电商运营系统

这是一个**能启动、能录入、能审批、能复盘**的本地电商运营系统，不是又一份方案文档。

它对应你最后一轮任务「电商运营：选品到首周复盘」，并吸收了前几轮缺失的改价审批、审计、回写和对账能力。

## 启动

```bash
python3 examples/ecommerce-ops/server.py --open
# 或
./shop-ops/start.sh
```

打开 <http://127.0.0.1:8790>。

- 零第三方依赖：Python 3.9+ 标准库 + SQLite；
- 数据默认保存在 `shop-ops/data/shop.db`，重启不丢；
- 仅绑定 `127.0.0.1`，不联网；
- 没有外部图片、字体、CDN。

## 现在能用什么

| 页面 | 能力 |
|---|---|
| 运营总览 | 首周 GMV、CVR、自然流量占比、告警、任务清单、趋势图 |
| 选品 | 新增/编辑 SKU，毛利/需求/竞争/合规评分，入选/观察/淘汰 |
| 商品与详情页 | 编辑价格、成本、库存、卖点、5 屏详情结构；右侧实时预览；复制详情 JSON |
| 内容种草 | 新建小红书/短视频草稿，草稿 → 可发布 → 已发布，渠道筛选 |
| 投放计划 | 新建计划；总预算 > 0 自动生成老板审批；驳回自动转 0 预算自然流量 |
| 首周复盘 | 按天录入曝光/点击/订单/GMV/广告费，自动算 CTR/CVR/AOV/自然流量占比；导出 CSV |
| 改价与审计 | 改价审批、老板批准/驳回、回写队列重试、SHA-256 审计链校验、对账差异只读查看 |

## 针对你这次问题的修复

1. **预算驳回不再停掉整个任务**：`bridge.py` 里 rejected spend/login/authorization 现在只阻塞相关任务，其他任务继续；本系统也把被驳回的投放计划自动转成 `自然流量兜底`，预算归零，内容/搜索/老客继续。
2. **交付的是系统而不是文档**：本目录有页面、API、SQLite 数据库、种子数据、启动脚本和测试；打开就能改数据。
3. **改价审批不会假完成**：审批通过才改价，写入审计链和回写队列；驳回不改价。

## 种子数据

首次启动会写入 4 个 SKU（内存条、家居收纳、显示器挂灯、手机支架）、3 条内容、2 个投放计划、7 天复盘数据、1 个待审批改价、1 个失败回写、3 条对账差异，以及一个**已被驳回的 2000 元预算**——用来复现你遇到的场景。

想从空库重来：

```bash
rm -f shop-ops/data/shop.db shop-ops/data/shop.db-wal shop-ops/data/shop.db-shm
python3 shop-ops/server.py
```

## API（同源，本地）

- `GET /api/state`
- `POST /api/products` / `POST /api/products/<id>`
- `POST /api/content` / `POST /api/content/<id>`
- `POST /api/campaigns`
- `POST /api/price-requests`
- `POST /api/approvals/<id>/resolve`
- `POST /api/queue/<id>/retry`
- `POST /api/metrics`
- `GET /api/audit/verify`
- `GET /api/export/review.csv`

## 测试

```bash
python3 -m unittest tests.test_shop_ops -v
```

测试使用临时数据库，不碰 `shop-ops/data/shop.db`。

## 边界

- 本地单用户系统，没有真实平台账号、支付、登录或多租户；
- 对账是只读差异查看，不代替平台账单；
- 真实平台 API 适配需要另行授权和配置，当前默认 mock/手工数据；
- 不把“有页面”冒充生产级电商中台，但这次交付至少是完整可操作的本地运营系统。

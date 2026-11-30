#!/usr/bin/env python3
"""Local Shop Ops system: a real, runnable e-commerce operations workspace.

Zero third-party dependencies. Python 3.9+ stdlib + SQLite only.
Run: python3 shop-ops/server.py [--port 8790] [--db path] [--open]
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import hashlib
import io
import json
import os
import sqlite3
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
DEFAULT_DB = ROOT / "data" / "shop.db"
DB_PATH = Path(os.environ.get("SHOP_OPS_DB") or DEFAULT_DB)
LOCK = threading.RLock()
STATIC = {
    "": ("index.html", "text/html; charset=utf-8"),
    "index.html": ("index.html", "text/html; charset=utf-8"),
    "shop.css": ("shop.css", "text/css; charset=utf-8"),
    "shop.js": ("shop.js", "text/javascript; charset=utf-8"),
}
CURRENCY = "CNY"


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def today() -> dt.date:
    return dt.date.today()


def stable(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def digest(value) -> str:
    return hashlib.sha256(stable(value).encode("utf-8")).hexdigest()


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=8, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


SCHEMA = """
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  category TEXT NOT NULL, cost REAL NOT NULL, price REAL NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0, demand INTEGER NOT NULL DEFAULT 50,
  competition INTEGER NOT NULL DEFAULT 50, compliance INTEGER NOT NULL DEFAULT 80,
  status TEXT NOT NULL DEFAULT '观察', selling_points TEXT NOT NULL DEFAULT '[]',
  detail TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS content (
  id TEXT PRIMARY KEY, sku TEXT NOT NULL, channel TEXT NOT NULL, title TEXT NOT NULL,
  hook TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft',
  scheduled_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, sku TEXT NOT NULL, channel TEXT NOT NULL,
  daily_budget REAL NOT NULL DEFAULT 0, total_budget REAL NOT NULL DEFAULT 0,
  bid REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'organic', approval_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS metrics (
  id TEXT PRIMARY KEY, day TEXT NOT NULL, sku TEXT NOT NULL,
  impressions INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0,
  orders INTEGER NOT NULL DEFAULT 0, revenue REAL NOT NULL DEFAULT 0,
  ad_spend REAL NOT NULL DEFAULT 0, ad_orders INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '', UNIQUE(day, sku)
);
CREATE TABLE IF NOT EXISTS price_requests (
  id TEXT PRIMARY KEY, sku TEXT NOT NULL, old_price REAL NOT NULL, new_price REAL NOT NULL,
  reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
  approval_id TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, resolved_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'CNY',
  status TEXT NOT NULL DEFAULT 'pending', target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '', options TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL, resolved_at TEXT NOT NULL DEFAULT '',
  resolution TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS queue (
  id TEXT PRIMARY KEY, sku TEXT NOT NULL, approval_id TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING', last_error TEXT NOT NULL DEFAULT '',
  next_retry_at TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reconcile (
  id TEXT PRIMARY KEY, day TEXT NOT NULL, channel TEXT NOT NULL,
  platform_amount REAL NOT NULL, local_amount REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, seq INTEGER UNIQUE NOT NULL, ts TEXT NOT NULL,
  actor TEXT NOT NULL, action TEXT NOT NULL, sku TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}', prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
"""


def audit_write(conn, actor, action, sku="", result="SUCCESS", detail=None) -> dict:
    prev = conn.execute("SELECT hash FROM audit ORDER BY seq DESC LIMIT 1").fetchone()
    prev_hash = prev["hash"] if prev else ""
    seq = (conn.execute("SELECT COALESCE(MAX(seq),0) AS n FROM audit").fetchone()["n"] or 0) + 1
    body = {
        "seq": seq,
        "ts": now_iso(),
        "actor": actor or "system",
        "action": action,
        "sku": sku or "",
        "result": result,
        "detail": detail or {},
        "prevHash": prev_hash,
    }
    body["hash"] = digest(body)
    conn.execute(
        "INSERT INTO audit(seq,ts,actor,action,sku,result,detail,prev_hash,hash) VALUES(?,?,?,?,?,?,?,?,?)",
        (seq, body["ts"], body["actor"], body["action"], body["sku"], body["result"],
         json.dumps(body["detail"], ensure_ascii=False), prev_hash, body["hash"]),
    )
    return body


def verify_audit(conn) -> dict:
    rows = conn.execute("SELECT * FROM audit ORDER BY seq").fetchall()
    prev = ""
    for row in rows:
        if row["prev_hash"] != prev:
            return {"valid": False, "count": len(rows), "error": "prev_hash mismatch at seq %s" % row["seq"]}
        body = {
            "seq": row["seq"], "ts": row["ts"], "actor": row["actor"],
            "action": row["action"], "sku": row["sku"], "result": row["result"],
            "detail": json.loads(row["detail"] or "{}"), "prevHash": row["prev_hash"],
        }
        if digest(body) != row["hash"]:
            return {"valid": False, "count": len(rows), "error": "hash mismatch at seq %s" % row["seq"]}
        prev = row["hash"]
    return {"valid": True, "count": len(rows), "head": prev}


def new_id(prefix: str) -> str:
    import secrets
    return prefix + "-" + secrets.token_hex(4)


def score_for(cost, price, demand, competition, compliance) -> int:
    try:
        margin = (float(price) - float(cost)) / max(float(price), 0.01) * 100
    except (TypeError, ValueError, ZeroDivisionError):
        margin = 0
    score = margin * 0.35 + float(demand) * 0.25 + (100 - float(competition)) * 0.2 + float(compliance) * 0.2
    return max(0, min(100, round(score)))


def as_product(row) -> dict:
    out = dict(row)
    out["selling_points"] = json.loads(out.get("selling_points") or "[]")
    out["detail"] = json.loads(out.get("detail") or "{}")
    out["score"] = score_for(out["cost"], out["price"], out["demand"], out["competition"], out["compliance"])
    out["margin"] = round((out["price"] - out["cost"]) / max(out["price"], 0.01) * 100, 1)
    return out


def as_approval(row) -> dict:
    out = dict(row)
    out["options"] = json.loads(out.get("options") or "[]")
    out["resolution"] = json.loads(out.get("resolution") or "{}")
    return out


def seed(conn):
    if conn.execute("SELECT COUNT(*) AS n FROM products").fetchone()["n"]:
        return
    ts = now_iso()
    today_date = today()
    products = [
        {
            "id": "prd-mem-32g", "sku": "MEM-DDR5-32G", "name": "光速 32GB DDR5 6000 内存条",
            "category": "电脑硬件", "cost": 389, "price": 599, "stock": 86,
            "demand": 86, "competition": 62, "compliance": 96, "status": "入选",
            "selling_points": ["6000MHz 高频", "32GB 双通道", "终身质保", "海力士颗粒"],
            "detail": {
                "hero": "给主机一次真正的提速：32GB DDR5 6000，剪辑、游戏、AI 本地推理都更稳。",
                "screens": [
                    {"title": "痛点", "copy": "多开浏览器、剪 4K、跑本地模型就卡？内存先到瓶颈。"},
                    {"title": "卖点", "copy": "6000MHz 高频、32GB 双通道、CL30 低时序；一键 XMP。"},
                    {"title": "场景", "copy": "游戏 / 视频剪辑 / AI 本地推理三场景实测。"},
                    {"title": "信任", "copy": "海力士颗粒，终身质保，支持个人送保。"},
                    {"title": "行动", "copy": "首周下单加赠散热马甲，晒单再返 20 元。"},
                ],
            },
        },
        {
            "id": "prd-home-6", "sku": "HOME-ORG-6", "name": "家居收纳 6 件套",
            "category": "家居收纳", "cost": 45, "price": 129, "stock": 210,
            "demand": 78, "competition": 55, "compliance": 92, "status": "入选",
            "selling_points": ["可折叠", "防潮面料", "6 种尺寸", "衣柜/床底通用"],
            "detail": {
                "hero": "换季不用再把衣服堆在椅子上：6 件套一次收好。",
                "screens": [
                    {"title": "痛点", "copy": "换季衣物没地方放，床底和衣柜顶层全是灰。"},
                    {"title": "卖点", "copy": "可折叠、防潮、可视窗口，6 个尺寸覆盖全屋。"},
                    {"title": "场景", "copy": "衣柜 / 床底 / 阳台 / 宿舍四种场景。"},
                    {"title": "信任", "copy": "加厚面料，承重 15kg，30 天无理由。"},
                    {"title": "行动", "copy": "首周两件九折，送标签贴。"},
                ],
            },
        },
        {
            "id": "prd-lamp-01", "sku": "DESK-LAMP-01", "name": "护眼显示器挂灯",
            "category": "桌面照明", "cost": 89, "price": 199, "stock": 54,
            "demand": 72, "competition": 71, "compliance": 88, "status": "观察",
            "selling_points": ["非对称光", "无频闪", "USB 供电", "旋钮调光"],
            "detail": {"hero": "屏幕不反光，桌面更专注。", "screens": []},
        },
        {
            "id": "prd-stand-01", "sku": "PHONE-STAND-AL", "name": "铝合金折叠手机支架",
            "category": "手机配件", "cost": 12, "price": 49, "stock": 310,
            "demand": 64, "competition": 88, "compliance": 90, "status": "淘汰",
            "selling_points": ["铝合金", "可折叠", "多角度"],
            "detail": {"hero": "轻便支架，通勤和桌面都能用。", "screens": []},
        },
    ]
    for p in products:
        conn.execute(
            """INSERT INTO products(id,sku,name,category,cost,price,stock,demand,competition,compliance,status,selling_points,detail,created_at,updated_at)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (p["id"], p["sku"], p["name"], p["category"], p["cost"], p["price"], p["stock"],
             p["demand"], p["competition"], p["compliance"], p["status"],
             json.dumps(p["selling_points"], ensure_ascii=False), json.dumps(p["detail"], ensure_ascii=False), ts, ts),
        )

    content_rows = [
        ("cnt-1", "MEM-DDR5-32G", "小红书", "装机党别只看显卡：这根 32G 内存才是瓶颈解药",
         "先别急着换显卡：你的内存可能已经满了。", "3 个场景实测：游戏、剪辑、本地模型。", "published"),
        ("cnt-2", "HOME-ORG-6", "短视频", "换季收纳 6 件套：床底终于能关上了",
         "衣柜塞不下？把换季衣物压进床底。", "6 个尺寸 + 防潮面料，30 秒收纳。", "ready"),
        ("cnt-3", "DESK-LAMP-01", "小红书", "显示器挂灯怎么选：先看有没有这道切线",
         "屏幕反光不是亮度不够，是光的方向不对。", "非对称光 + 无频闪 + 旋钮调光。", "draft"),
    ]
    for cid, sku, channel, title, hook, body, status in content_rows:
        conn.execute(
            "INSERT INTO content(id,sku,channel,title,hook,body,status,scheduled_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
            (cid, sku, channel, title, hook, body, status, "", ts),
        )

    # One rejected budget is intentionally seeded: this is the exact case that
    # previously stopped the whole mission. The system falls back to organic.
    conn.execute(
        """INSERT INTO approvals(id,type,title,description,amount,currency,status,target_type,target_id,options,created_at,resolved_at,resolution)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        ("apr-budget-1", "spend", "首周投放预算上限", "首周信息流测试预算；驳回后自动转自然流量，不影响其他运营工作。",
         2000, CURRENCY, "rejected", "campaign", "cmp-1", json.dumps([
             {"id": "approve", "label": "批准 2000 元"}, {"id": "reject", "label": "不投付费，转自然流量"}
         ], ensure_ascii=False), ts, ts, json.dumps({"note": "首周不投付费", "optionId": "reject", "by": "boss"}, ensure_ascii=False)),
    )
    conn.execute(
        """INSERT INTO campaigns(id,name,sku,channel,daily_budget,total_budget,bid,status,approval_id,note,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
        ("cmp-1", "首周信息流测试", "MEM-DDR5-32G", "小红书信息流", 0, 0, 0, "organic_fallback",
         "apr-budget-1", "预算被驳回，已自动切换自然流量：内容种草 + 搜索优化 + 老客触达。", ts),
    )
    conn.execute(
        """INSERT INTO campaigns(id,name,sku,channel,daily_budget,total_budget,bid,status,approval_id,note,created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
        ("cmp-2", "搜索关键词小流量", "HOME-ORG-6", "平台搜索", 0, 0, 0, "organic",
         "", "未申请付费预算，先做自然搜索词与详情页转化。", ts),
    )

    # A pending price request exercises the approval + audit flow.
    conn.execute(
        """INSERT INTO price_requests(id,sku,old_price,new_price,reason,status,approval_id,created_at,resolved_at)
           VALUES(?,?,?,?,?,?,?,?,?)""",
        ("pr-1", "MEM-DDR5-32G", 599, 579, "首周冲量价，毛利率仍高于 33%", "pending", "apr-price-1", ts, ""),
    )
    conn.execute(
        """INSERT INTO approvals(id,type,title,description,amount,currency,status,target_type,target_id,options,created_at,resolved_at,resolution)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        ("apr-price-1", "price", "改价审批 · MEM-DDR5-32G", "599 → 579 CNY；首周冲量价，需老板审批后执行并锁定审计。",
         0, CURRENCY, "pending", "price_request", "pr-1", json.dumps([], ensure_ascii=False), ts, "", "{}"),
    )

    conn.execute(
        """INSERT INTO queue(id,sku,approval_id,idempotency_key,attempts,status,last_error,next_retry_at,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?)""",
        ("cb-1", "MEM-DDR5-32G", "AP-1", "idem-mem-001", 2, "FAILED", "MAPPED_NULL_BLOCKED", "", ts, ts),
    )
    conn.execute(
        """INSERT INTO queue(id,sku,approval_id,idempotency_key,attempts,status,last_error,next_retry_at,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?)""",
        ("cb-2", "HOME-ORG-6", "AP-2", "idem-home-001", 1, "SUCCESS", "", "", ts, ts),
    )

    reconcile_rows = [
        ("rec-1", (today_date - dt.timedelta(days=1)).isoformat(), "小红书", 1280.00, 1279.50, "open", "0.50 元差异，待平台账单复核（只读）"),
        ("rec-2", (today_date - dt.timedelta(days=2)).isoformat(), "平台搜索", 890.00, 890.00, "matched", ""),
        ("rec-3", (today_date - dt.timedelta(days=4)).isoformat(), "小红书", 460.00, 465.00, "open", "退款冲减未同步，待复核（只读）"),
    ]
    for row in reconcile_rows:
        conn.execute("INSERT INTO reconcile(id,day,channel,platform_amount,local_amount,status,note) VALUES(?,?,?,?,?,?,?)", row)

    metrics = [
        (6, 820, 71, 4, 2360, 0, 0, "自然流量；内容 1 篇"),
        (5, 960, 88, 6, 3540, 0, 0, "小红书图文发布"),
        (4, 880, 76, 5, 2950, 0, 0, "详情页第一版"),
        (3, 1120, 102, 8, 4720, 0, 0, "短视频脚本上线"),
        (2, 1040, 95, 7, 4130, 0, 0, "老客触达"),
        (1, 1260, 118, 9, 5310, 0, 0, "首周冲量价预热"),
        (0, 1180, 109, 8, 4720, 0, 0, "复盘日"),
    ]
    for back, impressions, clicks, orders, revenue, spend, ad_orders, note in metrics:
        day = (today_date - dt.timedelta(days=back)).isoformat()
        conn.execute(
            """INSERT INTO metrics(id,day,sku,impressions,clicks,orders,revenue,ad_spend,ad_orders,note)
               VALUES(?,?,?,?,?,?,?,?,?,?)""",
            ("met-mem-" + day, day, "MEM-DDR5-32G", impressions, clicks, orders, revenue, spend, ad_orders, note),
        )

    audit_write(conn, "system", "SEED_PRODUCTS", "", "SUCCESS", {"count": len(products)})
    audit_write(conn, "WorkBuddy", "CONTENT_DRAFT", "MEM-DDR5-32G", "SUCCESS", {"channel": "小红书"})
    audit_write(conn, "system", "BUDGET_REJECTED", "MEM-DDR5-32G", "FALLBACK_ORGANIC", {"amount": 2000})
    audit_write(conn, "system", "PRICE_REQUEST", "MEM-DDR5-32G", "PENDING", {"from": 599, "to": 579})
    conn.commit()


def init_db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with LOCK, connect() as conn:
        conn.executescript(SCHEMA)
        seed(conn)
        conn.commit()


def rows(conn, sql, args=()):
    return [dict(r) for r in conn.execute(sql, args).fetchall()]


def load_state(conn) -> dict:
    products = [as_product(r) for r in conn.execute("SELECT * FROM products ORDER BY created_at")]
    products.sort(key=lambda p: p["score"], reverse=True)
    content = rows(conn, "SELECT * FROM content ORDER BY created_at DESC")
    campaigns = rows(conn, "SELECT * FROM campaigns ORDER BY created_at DESC")
    metrics = rows(conn, "SELECT * FROM metrics ORDER BY day ASC, sku")
    price_requests = rows(conn, "SELECT * FROM price_requests ORDER BY created_at DESC")
    approvals = [as_approval(r) for r in conn.execute("SELECT * FROM approvals ORDER BY created_at DESC")]
    queue = rows(conn, "SELECT * FROM queue ORDER BY created_at DESC")
    reconcile = rows(conn, "SELECT * FROM reconcile ORDER BY day DESC")
    audit = []
    for r in conn.execute("SELECT * FROM audit ORDER BY seq DESC LIMIT 60").fetchall():
        item = dict(r)
        item["detail"] = json.loads(item.get("detail") or "{}")
        item["prevHash"] = item.pop("prev_hash")
        audit.append(item)
    return {
        "version": "1.0",
        "generatedAt": now_iso(),
        "currency": CURRENCY,
        "store": "内存条小店 · 首周测试",
        "mission": "电商运营：选品到首周复盘",
        "products": products,
        "content": content,
        "campaigns": campaigns,
        "metrics": metrics,
        "priceRequests": price_requests,
        "approvals": approvals,
        "queue": queue,
        "reconcile": reconcile,
        "audit": audit,
        "auditVerify": verify_audit(conn),
        "dashboard": dashboard(conn, products, content, metrics, campaigns, approvals, queue, reconcile),
    }


def dashboard(conn, products, content, metrics, campaigns, approvals, queue, reconcile):
    # Aggregate last 7 days across all SKUs.
    by_day = {}
    for row in metrics:
        day = row["day"]
        agg = by_day.setdefault(day, {"day": day, "impressions": 0, "clicks": 0, "orders": 0, "revenue": 0.0, "adSpend": 0.0, "adOrders": 0})
        agg["impressions"] += int(row["impressions"] or 0)
        agg["clicks"] += int(row["clicks"] or 0)
        agg["orders"] += int(row["orders"] or 0)
        agg["revenue"] += float(row["revenue"] or 0)
        agg["adSpend"] += float(row["ad_spend"] or 0)
        agg["adOrders"] += int(row["ad_orders"] or 0)
    series = [by_day[k] for k in sorted(by_day)][-7:]
    impressions = sum(x["impressions"] for x in series)
    clicks = sum(x["clicks"] for x in series)
    orders = sum(x["orders"] for x in series)
    revenue = round(sum(x["revenue"] for x in series), 2)
    ad_spend = round(sum(x["adSpend"] for x in series), 2)
    ad_orders = sum(x["adOrders"] for x in series)
    ctr = round(clicks / impressions * 100, 2) if impressions else 0
    cvr = round(orders / clicks * 100, 2) if clicks else 0
    aov = round(revenue / orders, 2) if orders else 0
    roi = round(revenue / ad_spend, 2) if ad_spend else None
    organic_share = round((orders - ad_orders) / orders * 100, 1) if orders else 100
    pending = [a for a in approvals if a["status"] == "pending"]
    failed_queue = [q for q in queue if q["status"] == "FAILED"]
    open_diffs = [r for r in reconcile if r["status"] == "open"]
    low_stock = [p for p in products if int(p["stock"]) < 20]
    audit_ok = verify_audit(conn)
    alerts = []
    if any(c["status"] == "organic_fallback" for c in campaigns):
        alerts.append({"tone": "amber", "title": "首周预算被驳回，已转自然流量", "detail": "系统没有停机：投放任务改为内容种草 + 搜索优化 + 老客触达。"})
    if pending:
        alerts.append({"tone": "violet", "title": "%d 项审批待处理" % len(pending), "detail": "改价 / 付费投放需要老板拍板；不影响其他运营任务。"})
    if failed_queue:
        alerts.append({"tone": "red", "title": "%d 条回写失败" % len(failed_queue), "detail": "可在改价与审计页重试；超过 3 次进入人工处理。"})
    if open_diffs:
        alerts.append({"tone": "amber", "title": "%d 条对账差异" % len(open_diffs), "detail": "对账中心只读，差异需平台账单复核后处理。"})
    if low_stock:
        alerts.append({"tone": "red", "title": "%d 个 SKU 库存偏低" % len(low_stock), "detail": "建议在选品页调整补货或降低投放。"})
    if not audit_ok["valid"]:
        alerts.append({"tone": "red", "title": "审计链校验失败", "detail": audit_ok.get("error") or "需要立即排查。"})
    tasks = [
        {"name": "选品清单", "status": "done" if any(p["status"] == "入选" for p in products) else "open", "detail": "%d 个 SKU 已评分" % len(products)},
        {"name": "详情页结构", "status": "done" if any(p["detail"].get("screens") for p in products) else "open", "detail": "5 屏结构已可编辑"},
        {"name": "内容种草", "status": "done" if content else "open", "detail": "图文 / 短视频脚本"},
        {"name": "投放计划", "status": "done" if campaigns else "open", "detail": "付费被驳回 → 自然流量"},
        {"name": "首周复盘", "status": "done" if series else "open", "detail": "CTR / CVR / ROI"},
        {"name": "改价与审计", "status": "done" if audit_ok["valid"] else "open", "detail": "审批链 / 回调 / 对账"},
    ]
    return {
        "gmv": revenue, "orders": orders, "impressions": impressions, "clicks": clicks,
        "ctr": ctr, "cvr": cvr, "aov": aov, "roi": roi, "adSpend": ad_spend,
        "organicShare": organic_share, "series": series, "alerts": alerts,
        "tasks": tasks,
        "counts": {
            "products": len(products), "content": len(content), "campaigns": len(campaigns),
            "pendingApprovals": len(pending), "failedQueue": len(failed_queue),
            "openDiffs": len(open_diffs), "audit": audit_ok["count"],
        },
    }


# ----------------------------- API actions -----------------------------

def get_product(conn, sku_or_id):
    row = conn.execute("SELECT * FROM products WHERE id=? OR sku=?", (sku_or_id, sku_or_id)).fetchone()
    return as_product(row) if row else None


def create_product(conn, body):
    name = str(body.get("name") or "").strip()
    sku = str(body.get("sku") or "").strip().upper()
    if not name or not sku:
        raise ValueError("sku and name are required")
    try:
        cost = float(body.get("cost"))
        price = float(body.get("price"))
        stock = int(body.get("stock") or 0)
    except (TypeError, ValueError):
        raise ValueError("cost, price and stock must be numbers")
    if price <= 0 or cost < 0 or stock < 0:
        raise ValueError("price must be > 0; cost/stock must be >= 0")
    if conn.execute("SELECT 1 FROM products WHERE sku=?", (sku,)).fetchone():
        raise ValueError("sku already exists")
    pid = new_id("prd")
    ts = now_iso()
    points = [str(x).strip() for x in (body.get("sellingPoints") or []) if str(x).strip()]
    detail = body.get("detail") if isinstance(body.get("detail"), dict) else {}
    conn.execute(
        """INSERT INTO products(id,sku,name,category,cost,price,stock,demand,competition,compliance,status,selling_points,detail,created_at,updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (pid, sku, name, str(body.get("category") or "未分类"), cost, price, stock,
         int(body.get("demand") or 50), int(body.get("competition") or 50), int(body.get("compliance") or 80),
         str(body.get("status") or "观察"), json.dumps(points, ensure_ascii=False), json.dumps(detail, ensure_ascii=False), ts, ts),
    )
    audit_write(conn, "boss", "PRODUCT_CREATED", sku, "SUCCESS", {"price": price, "cost": cost})
    conn.commit()
    return get_product(conn, pid)


def update_product(conn, pid, body):
    product = conn.execute("SELECT * FROM products WHERE id=?", (pid,)).fetchone()
    if not product:
        raise KeyError("product not found")
    fields = {}
    for key in ("name", "category", "status"):
        if key in body:
            fields[key] = str(body[key])[:200]
    for key in ("cost", "price"):
        if key in body:
            val = float(body[key])
            if val < 0 or (key == "price" and val <= 0):
                raise ValueError("invalid " + key)
            fields[key] = val
    if "stock" in body:
        fields["stock"] = max(0, int(body["stock"]))
    for key in ("demand", "competition", "compliance"):
        if key in body:
            fields[key] = max(0, min(100, int(body[key])))
    if "sellingPoints" in body:
        fields["selling_points"] = json.dumps([str(x).strip() for x in body["sellingPoints"] if str(x).strip()], ensure_ascii=False)
    if "detail" in body:
        fields["detail"] = json.dumps(body["detail"], ensure_ascii=False)
    if not fields:
        return as_product(product)
    fields["updated_at"] = now_iso()
    cols = ", ".join(k + "=?" for k in fields)
    conn.execute("UPDATE products SET " + cols + " WHERE id=?", (*fields.values(), pid))
    audit_write(conn, "boss", "PRODUCT_UPDATED", product["sku"], "SUCCESS", {k: v for k, v in fields.items() if k not in ("detail", "selling_points")})
    conn.commit()
    return get_product(conn, pid)


def create_content(conn, body):
    sku = str(body.get("sku") or "").strip()
    if not get_product(conn, sku):
        raise ValueError("unknown sku")
    title = str(body.get("title") or "").strip()
    if not title:
        raise ValueError("title is required")
    cid = new_id("cnt")
    conn.execute(
        "INSERT INTO content(id,sku,channel,title,hook,body,status,scheduled_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        (cid, sku, str(body.get("channel") or "小红书"), title, str(body.get("hook") or ""),
         str(body.get("body") or ""), str(body.get("status") or "draft"), str(body.get("scheduledAt") or ""), now_iso()),
    )
    audit_write(conn, "boss", "CONTENT_CREATED", sku, "SUCCESS", {"channel": body.get("channel") or "小红书"})
    conn.commit()
    return rows(conn, "SELECT * FROM content WHERE id=?", (cid,))[0]


def update_content(conn, cid, body):
    row = conn.execute("SELECT * FROM content WHERE id=?", (cid,)).fetchone()
    if not row:
        raise KeyError("content not found")
    fields = {}
    for key in ("title", "hook", "body", "channel", "status", "scheduledAt"):
        if key in body:
            fields[{"scheduledAt": "scheduled_at"}.get(key, key)] = str(body[key])[:4000]
    if not fields:
        return dict(row)
    conn.execute("UPDATE content SET " + ", ".join(k + "=?" for k in fields) + " WHERE id=?", (*fields.values(), cid))
    audit_write(conn, "boss", "CONTENT_UPDATED", row["sku"], "SUCCESS", {"status": fields.get("status", row["status"])})
    conn.commit()
    return dict(conn.execute("SELECT * FROM content WHERE id=?", (cid,)).fetchone())


def create_campaign(conn, body):
    name = str(body.get("name") or "").strip()
    sku = str(body.get("sku") or "").strip()
    if not name or not get_product(conn, sku):
        raise ValueError("campaign name and a valid sku are required")
    try:
        daily = max(0, float(body.get("dailyBudget") or 0))
        total = max(0, float(body.get("totalBudget") or 0))
    except (TypeError, ValueError):
        raise ValueError("budgets must be numbers")
    cid = new_id("cmp")
    ts = now_iso()
    approval_id = ""
    status = "organic"
    note = "0 预算自然流量计划"
    if total > 0:
        approval_id = new_id("apr")
        status = "awaiting_budget"
        note = "等待老板审批预算；驳回后自动转自然流量，不影响其他任务。"
        conn.execute(
            """INSERT INTO approvals(id,type,title,description,amount,currency,status,target_type,target_id,options,created_at,resolved_at,resolution)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (approval_id, "spend", "投放预算 · " + name, "付费投放预算；审批前不执行。驳回后自动转自然流量。",
             total, CURRENCY, "pending", "campaign", cid,
             json.dumps([{"id": "approve", "label": "批准"}, {"id": "reject", "label": "驳回并转自然流量"}], ensure_ascii=False),
             ts, "", "{}"),
        )
    conn.execute(
        "INSERT INTO campaigns(id,name,sku,channel,daily_budget,total_budget,bid,status,approval_id,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        (cid, name, sku, str(body.get("channel") or "小红书信息流"), daily, total, max(0, float(body.get("bid") or 0)), status, approval_id, note, ts),
    )
    audit_write(conn, "boss", "CAMPAIGN_CREATED", sku, status.upper(), {"totalBudget": total, "approvalId": approval_id})
    conn.commit()
    return rows(conn, "SELECT * FROM campaigns WHERE id=?", (cid,))[0]


def create_price_request(conn, body):
    sku = str(body.get("sku") or "").strip()
    p = get_product(conn, sku)
    if not p:
        raise ValueError("unknown sku")
    try:
        new_price = float(body.get("newPrice"))
    except (TypeError, ValueError):
        raise ValueError("newPrice must be a number")
    if new_price <= 0:
        raise ValueError("newPrice must be > 0")
    rid = new_id("pr")
    aid = new_id("apr")
    ts = now_iso()
    conn.execute(
        "INSERT INTO price_requests(id,sku,old_price,new_price,reason,status,approval_id,created_at,resolved_at) VALUES(?,?,?,?,?,?,?,?,?)",
        (rid, p["sku"], p["price"], new_price, str(body.get("reason") or "")[:500], "pending", aid, ts, ""),
    )
    conn.execute(
        """INSERT INTO approvals(id,type,title,description,amount,currency,status,target_type,target_id,options,created_at,resolved_at,resolution)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (aid, "price", "改价审批 · " + p["sku"], "%s → %s CNY；审批通过后执行并写入审计。" % (p["price"], new_price),
         0, CURRENCY, "pending", "price_request", rid, "[]", ts, "", "{}"),
    )
    audit_write(conn, "boss", "PRICE_REQUESTED", p["sku"], "PENDING", {"from": p["price"], "to": new_price})
    conn.commit()
    return {"id": rid, "approvalId": aid, "sku": p["sku"], "oldPrice": p["price"], "newPrice": new_price}


def resolve_approval(conn, aid, decision, note=""):
    if decision not in ("approved", "rejected"):
        raise ValueError("decision must be approved or rejected")
    approval = conn.execute("SELECT * FROM approvals WHERE id=?", (aid,)).fetchone()
    if not approval:
        raise KeyError("approval not found")
    if approval["status"] != "pending":
        raise ValueError("approval already resolved")
    ts = now_iso()
    conn.execute("UPDATE approvals SET status=?, resolved_at=?, resolution=? WHERE id=?",
                 (decision, ts, json.dumps({"note": str(note or "")[:1000], "by": "boss"}, ensure_ascii=False), aid))
    target_type = approval["target_type"]
    target_id = approval["target_id"]
    if target_type == "campaign":
        camp = conn.execute("SELECT * FROM campaigns WHERE id=?", (target_id,)).fetchone()
        if camp:
            if decision == "approved":
                conn.execute("UPDATE campaigns SET status='planned', note='预算已批准，等待投放执行。' WHERE id=?", (target_id,))
                audit_write(conn, "boss", "BUDGET_APPROVED", camp["sku"], "SUCCESS", {"campaign": camp["name"]})
            else:
                conn.execute("UPDATE campaigns SET status='organic_fallback', daily_budget=0, total_budget=0, note='预算被驳回：自动转自然流量，内容/搜索/老客继续。' WHERE id=?", (target_id,))
                audit_write(conn, "system", "BUDGET_REJECTED", camp["sku"], "FALLBACK_ORGANIC", {"campaign": camp["name"]})
    elif target_type == "price_request":
        req = conn.execute("SELECT * FROM price_requests WHERE id=?", (target_id,)).fetchone()
        if req:
            if decision == "approved":
                conn.execute("UPDATE products SET price=?, updated_at=? WHERE sku=?", (req["new_price"], ts, req["sku"]))
                conn.execute("UPDATE price_requests SET status='approved', resolved_at=? WHERE id=?", (ts, target_id))
                qid = new_id("cb")
                conn.execute("INSERT INTO queue(id,sku,approval_id,idempotency_key,attempts,status,last_error,next_retry_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
                             (qid, req["sku"], aid, "idem-" + qid, 0, "PENDING", "", "", ts, ts))
                audit_write(conn, "boss", "PRICE_APPROVED", req["sku"], "SUCCESS", {"from": req["old_price"], "to": req["new_price"]})
            else:
                conn.execute("UPDATE price_requests SET status='rejected', resolved_at=? WHERE id=?", (ts, target_id))
                audit_write(conn, "boss", "PRICE_REJECTED", req["sku"], "REJECTED", {"to": req["new_price"]})
    conn.commit()
    return as_approval(conn.execute("SELECT * FROM approvals WHERE id=?", (aid,)).fetchone())


def retry_queue(conn, qid):
    row = conn.execute("SELECT * FROM queue WHERE id=?", (qid,)).fetchone()
    if not row:
        raise KeyError("queue task not found")
    attempts = int(row["attempts"] or 0) + 1
    ts = now_iso()
    if attempts >= 3:
        status = "FAILED"
        error = "RETRY_LIMIT_REACHED"
        next_retry = ""
        result = "FAILED"
    else:
        status = "SUCCESS"
        error = ""
        next_retry = ""
        result = "SUCCESS"
    conn.execute("UPDATE queue SET attempts=?, status=?, last_error=?, next_retry_at=?, updated_at=? WHERE id=?",
                 (attempts, status, error, next_retry, ts, qid))
    audit_write(conn, "system", "QUEUE_RETRY", row["sku"], result, {"attempt": attempts, "task": qid})
    conn.commit()
    return rows(conn, "SELECT * FROM queue WHERE id=?", (qid,))[0]


def upsert_metric(conn, body):
    day = str(body.get("day") or today().isoformat())
    sku = str(body.get("sku") or "").strip()
    if not get_product(conn, sku):
        raise ValueError("unknown sku")
    try:
        dt.date.fromisoformat(day)
    except ValueError:
        raise ValueError("day must be YYYY-MM-DD")
    fields = {
        "impressions": max(0, int(body.get("impressions") or 0)),
        "clicks": max(0, int(body.get("clicks") or 0)),
        "orders": max(0, int(body.get("orders") or 0)),
        "revenue": max(0.0, float(body.get("revenue") or 0)),
        "ad_spend": max(0.0, float(body.get("adSpend") or 0)),
        "ad_orders": max(0, int(body.get("adOrders") or 0)),
        "note": str(body.get("note") or "")[:300],
    }
    if fields["clicks"] > fields["impressions"] and fields["impressions"]:
        raise ValueError("clicks cannot exceed impressions")
    existing = conn.execute("SELECT id FROM metrics WHERE day=? AND sku=?", (day, sku)).fetchone()
    if existing:
        conn.execute("UPDATE metrics SET impressions=?,clicks=?,orders=?,revenue=?,ad_spend=?,ad_orders=?,note=? WHERE id=?",
                     (*fields.values(), existing["id"]))
        mid = existing["id"]
    else:
        mid = new_id("met")
        conn.execute("INSERT INTO metrics(id,day,sku,impressions,clicks,orders,revenue,ad_spend,ad_orders,note) VALUES(?,?,?,?,?,?,?,?,?,?)",
                     (mid, day, sku, *fields.values()))
    audit_write(conn, "boss", "METRIC_UPDATED", sku, "SUCCESS", {"day": day, "orders": fields["orders"], "revenue": fields["revenue"]})
    conn.commit()
    return {"id": mid, "day": day, "sku": sku, **fields}


def export_csv(conn):
    data = conn.execute("SELECT day,sku,impressions,clicks,orders,revenue,ad_spend,ad_orders,note FROM metrics ORDER BY day,sku").fetchall()
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["day", "sku", "impressions", "clicks", "orders", "revenue", "ad_spend", "ad_orders", "note"])
    for r in data:
        writer.writerow([r["day"], r["sku"], r["impressions"], r["clicks"], r["orders"], r["revenue"], r["ad_spend"], r["ad_orders"], r["note"]])
    return out.getvalue()


class Handler(BaseHTTPRequestHandler):
    server_version = "ShopOps/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("shop-ops " + (fmt % args) + "\n")

    def _headers(self, status, ctype, length):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()

    def _json(self, data, status=200):
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self._headers(status, "application/json; charset=utf-8", len(raw))
        self.wfile.write(raw)

    def _error(self, message, status=400, code="bad_request"):
        self._json({"error": str(message), "code": code}, status)

    def _read(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > 2_000_000:
            raise ValueError("request body too large")
        raw = self.rfile.read(length) if length else b"{}"
        data = json.loads(raw.decode("utf-8") or "{}")
        if not isinstance(data, dict):
            raise ValueError("JSON object expected")
        return data

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        try:
            if path == "/api/state":
                with connect() as conn:
                    self._json(load_state(conn))
                return
            if path == "/api/audit/verify":
                with connect() as conn:
                    self._json(verify_audit(conn))
                return
            if path == "/api/export/review.csv":
                with connect() as conn:
                    raw = export_csv(conn).encode("utf-8-sig")
                self.send_response(200)
                self.send_header("Content-Type", "text/csv; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                self.send_header("Content-Disposition", 'attachment; filename="shop-ops-review.csv"')
                self.end_headers()
                self.wfile.write(raw)
                return
            rel = path.lstrip("/") or "index.html"
            if rel not in STATIC:
                self._error("not found", 404, "not_found")
                return
            file_name, ctype = STATIC[rel]
            data = (ROOT / file_name).read_bytes()
            self._headers(200, ctype, len(data))
            self.wfile.write(data)
        except BrokenPipeError:
            pass
        except Exception as exc:
            self._error(exc, 500, "server_error")

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        try:
            body = self._read()
            with connect() as conn:
                if path == "/api/products":
                    self._json({"product": create_product(conn, body)}, 201); return
                if path.startswith("/api/products/"):
                    self._json({"product": update_product(conn, path.rsplit("/", 1)[-1], body)}); return
                if path == "/api/content":
                    self._json({"content": create_content(conn, body)}, 201); return
                if path.startswith("/api/content/"):
                    self._json({"content": update_content(conn, path.rsplit("/", 1)[-1], body)}); return
                if path == "/api/campaigns":
                    self._json({"campaign": create_campaign(conn, body)}, 201); return
                if path == "/api/price-requests":
                    self._json({"request": create_price_request(conn, body)}, 201); return
                if path.startswith("/api/approvals/") and path.endswith("/resolve"):
                    aid = path.split("/")[3]
                    self._json({"approval": resolve_approval(conn, aid, body.get("decision"), body.get("note"))}); return
                if path.startswith("/api/queue/") and path.endswith("/retry"):
                    qid = path.split("/")[3]
                    self._json({"task": retry_queue(conn, qid)}); return
                if path == "/api/metrics":
                    self._json({"metric": upsert_metric(conn, body)}, 201); return
                self._error("not found", 404, "not_found")
        except KeyError as exc:
            self._error(exc, 404, "not_found")
        except ValueError as exc:
            self._error(exc, 400, "bad_request")
        except BrokenPipeError:
            pass
        except Exception as exc:
            self._error(exc, 500, "server_error")


def main():
    global DB_PATH
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=int(os.environ.get("SHOP_OPS_PORT") or 8790))
    parser.add_argument("--db", default=str(DB_PATH))
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    DB_PATH = Path(args.db).expanduser().resolve()
    init_db()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    url = "http://127.0.0.1:%d" % args.port
    print("Shop Ops running at " + url)
    print("DB: " + str(DB_PATH))
    if args.open:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

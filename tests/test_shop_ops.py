#!/usr/bin/env python3
"""End-to-end tests for the standalone Shop Ops system (temp DB, no user data)."""
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "shop-ops" / "server.py"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class ShopOpsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="shop-ops-test-")
        cls.port = free_port()
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.proc = subprocess.Popen(
            [sys.executable, "-I", str(SERVER), "--port", str(cls.port),
             "--db", str(Path(cls.tmp.name) / "shop.db")],
            cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        deadline = time.time() + 15
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(cls.base + "/api/state", timeout=1):
                    return
            except (urllib.error.URLError, OSError):
                time.sleep(0.1)
        cls.proc.terminate()
        raise RuntimeError("Shop Ops did not start")

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        try:
            cls.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            cls.proc.kill()
        cls.tmp.cleanup()

    def request(self, method, path, body=None):
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        req = urllib.request.Request(self.base + path, data=raw, method=method,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=8) as res:
                return res.status, json.load(res)
        except urllib.error.HTTPError as exc:
            return exc.code, json.load(exc)

    def state(self):
        return self.request("GET", "/api/state")[1]

    def test_page_and_seed_are_runnable(self):
        with urllib.request.urlopen(self.base + "/", timeout=5) as res:
            html = res.read().decode("utf-8")
        self.assertIn("SHOP OPS", html)
        self.assertIn("shop.js", html)
        self.assertNotRegex(html, r'(?:src|href)="https?://')
        data = self.state()
        self.assertGreaterEqual(len(data["products"]), 4)
        self.assertTrue(data["auditVerify"]["valid"])
        fallback = [c for c in data["campaigns"] if c["status"] == "organic_fallback"]
        self.assertTrue(fallback)
        self.assertEqual(fallback[0]["total_budget"], 0)

    def test_product_create_and_edit(self):
        status, data = self.request("POST", "/api/products", {
            "sku": "TEST-SKU-1", "name": "测试商品", "category": "测试",
            "cost": 20, "price": 50, "stock": 10, "demand": 60,
            "competition": 40, "compliance": 90, "sellingPoints": ["卖点 A"],
        })
        self.assertEqual(status, 201, data)
        product = data["product"]
        self.assertEqual(product["sku"], "TEST-SKU-1")
        self.assertGreater(product["score"], 0)
        status, data = self.request("POST", "/api/products/" + product["id"], {"status": "观察", "stock": 3})
        self.assertEqual(status, 200, data)
        self.assertEqual(data["product"]["status"], "观察")
        self.assertEqual(data["product"]["stock"], 3)

    def test_rejected_budget_continues_as_organic(self):
        status, data = self.request("POST", "/api/campaigns", {
            "name": "预算驳回测试", "sku": "MEM-DDR5-32G", "channel": "测试",
            "dailyBudget": 100, "totalBudget": 500, "bid": 1,
        })
        self.assertEqual(status, 201, data)
        campaign = data["campaign"]
        self.assertEqual(campaign["status"], "awaiting_budget")
        approval_id = campaign["approval_id"]
        self.assertTrue(approval_id)
        status, data = self.request("POST", "/api/approvals/%s/resolve" % approval_id,
                                   {"decision": "rejected", "note": "不投付费"})
        self.assertEqual(status, 200, data)
        state = self.state()
        saved = next(c for c in state["campaigns"] if c["id"] == campaign["id"])
        self.assertEqual(saved["status"], "organic_fallback")
        self.assertEqual(saved["total_budget"], 0)
        self.assertTrue(state["auditVerify"]["valid"])

    def test_price_approval_changes_price_and_queues_callback(self):
        before = self.state()
        pending = next(a for a in before["approvals"] if a["type"] == "price" and a["status"] == "pending")
        status, data = self.request("POST", "/api/approvals/%s/resolve" % pending["id"],
                                   {"decision": "approved", "note": "批准"})
        self.assertEqual(status, 200, data)
        after = self.state()
        price = next(p["price"] for p in after["products"] if p["sku"] == "MEM-DDR5-32G")
        self.assertEqual(price, 579.0)
        self.assertTrue(any(q["approval_id"] == pending["id"] for q in after["queue"]))
        self.assertTrue(after["auditVerify"]["valid"])

    def test_metrics_upsert_and_export(self):
        status, data = self.request("POST", "/api/metrics", {
            "day": "2026-11-30", "sku": "MEM-DDR5-32G", "impressions": 1000,
            "clicks": 100, "orders": 10, "revenue": 5000,
            "adSpend": 0, "adOrders": 0, "note": "test",
        })
        self.assertEqual(status, 201, data)
        state = self.state()
        self.assertGreaterEqual(state["dashboard"]["orders"], 10)
        with urllib.request.urlopen(self.base + "/api/export/review.csv", timeout=5) as res:
            text = res.read().decode("utf-8-sig")
        self.assertIn("MEM-DDR5-32G", text)
        self.assertIn("revenue", text)

    def test_queue_retry_is_audited(self):
        state = self.state()
        task = next(q for q in state["queue"] if q["status"] != "SUCCESS")
        status, data = self.request("POST", "/api/queue/%s/retry" % task["id"], {})
        self.assertEqual(status, 200, data)
        self.assertIn(data["task"]["status"], ("SUCCESS", "FAILED"))
        self.assertTrue(self.state()["auditVerify"]["valid"])


    def test_bridge_probe_recognizes_shop_ops(self):
        import bridge
        self.assertTrue(bridge._shop_ops_ping(self.port))
        self.assertFalse(bridge._shop_ops_ping(free_port()))

    def test_launcher_is_wired_into_agent_office(self):
        index = (ROOT / "index.html").read_text("utf-8")
        launcher = (ROOT / "src" / "shop-ops.js").read_text("utf-8")
        shell = (ROOT / "src" / "shell.js").read_text("utf-8")
        bridge = (ROOT / "bridge.py").read_text("utf-8")
        self.assertIn("data-shop-ops", index)
        self.assertIn("src/shop-ops.js", index)
        self.assertIn('data-feature-action="shop-ops"', index)
        self.assertIn("/shop-ops/start", launcher)
        self.assertIn('action === "shop-ops"', shell)
        self.assertIn("def start_shop_ops", bridge)
        self.assertIn('if path == "/shop-ops/start"', bridge)


if __name__ == "__main__":
    unittest.main()

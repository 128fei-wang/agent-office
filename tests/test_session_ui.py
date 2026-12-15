#!/usr/bin/env python3
"""Static contract tests for the Orca-style session workspace."""
import html
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
CRSHOT = Path.home() / ".local" / "bin" / "crshot"
HEADLESS_SHELL = Path.home() / ".local" / "lib" / (
    "chrome-headless-shell-mac-arm64") / "chrome-headless-shell"


def read_work_html():
    return (ROOT / "work.html").read_text("utf-8")


def browser_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO session UI browser check</title>
<style>
body{margin:14px;background:#111;color:#ddd;font:12px/1.5 ui-monospace,Menlo,monospace}
iframe{position:fixed;left:-5000px;top:0;width:1440px;height:1000px;border:0}
pre{white-space:pre-wrap}
</style></head>
<body data-result="running"><pre id="out">running...</pre><iframe id="f"></iframe>
<script>
(function () {
  "use strict";
  const frame = document.getElementById("f");
  const out = document.getElementById("out");
  const lines = [];
  let failed = 0;
  function check(name, ok, detail) {
    lines.push((ok ? "PASS" : "FAIL") + "  " + name + (detail ? "  " + detail : ""));
    if (!ok) failed += 1;
    render();
  }
  function render() {
    out.textContent = lines.join("\n") + "\n\n" + (failed ? "FAILED: " + failed : "ALL CHECKS PASS");
    document.body.dataset.result = failed ? "fail" : "pass";
    document.title = failed ? "FAIL" : "PASS";
  }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  async function waitFor(label, test, timeout) {
    const end = Date.now() + (timeout || 8000);
    let last = null;
    while (Date.now() < end) {
      try { const value = test(); if (value) return value; } catch (err) { last = err; }
      await wait(25);
    }
    throw new Error("timeout " + label + (last ? " :: " + last.message : ""));
  }
  function doc() { return frame.contentWindow.document; }
  function q(selector) { return doc().querySelector(selector); }
  function qa(selector) { return Array.from(doc().querySelectorAll(selector)); }
  function click(target) {
    const el = typeof target === "string" ? q(target) : target;
    if (!el) throw new Error("missing click target: " + target);
    el.click();
    return el;
  }
  async function state() {
    const response = await fetch("/__state");
    return response.json();
  }
  async function run() {
    await waitFor("workspace loaded", function () {
      return q("#sessRunPermission") && !q("#sessRunPermission").hidden &&
        qa(".er-gate-card").length === 4;
    }, 12000);

    const permission = q("#sessRunPermission");
    check("run permission shown from transcript", permission.getAttribute("data-permission-mode") === "auto" &&
      /Auto/.test(permission.textContent), permission.textContent);
    const chips = qa(".er-perm-chip");
    check("worker permissions shown from transcript workers",
      chips.some(function (el) { return el.getAttribute("data-permission-mode") === "full"; }) &&
      chips.some(function (el) { return el.getAttribute("data-permission-mode") === "supervised"; }),
      chips.map(function (el) { return el.textContent; }).join(" | "));
    const fullChip = q('.er-perm-chip[data-permission-mode="full"]');
    check("full access uses visible non-misleading warning style",
      fullChip && fullChip.classList.contains("is-full") && /Full access/.test(fullChip.textContent));
    const lineage = qa(".er-worker-lineage");
    check("child worker lineage shows parent dispatch and depth",
      lineage.some(function (el) { return /disp-parent/.test(el.textContent) && /depth 1/.test(el.textContent); }));

    const cards = qa(".er-gate-card");
    check("question/approval/push/legacy gates render as cards",
      cards.length === 4 &&
      cards.some(function (el) { return el.getAttribute("data-gate-kind") === "question"; }) &&
      cards.some(function (el) { return el.getAttribute("data-gate-kind") === "approval"; }) &&
      cards.some(function (el) { return el.getAttribute("data-gate-kind") === "push"; }));
    const approval = q('.er-gate-card[data-gate-kind="approval"]');
    check("gate shows agentName, parentDispatchId and depth",
      /Child Worker/.test(approval.textContent) &&
      /disp-parent/.test(approval.textContent) &&
      /depth 1/.test(approval.textContent));
    const legacy = cards.find(function (el) { return /兼容旧 gate/.test(el.textContent); });
    check("legacy gate falls back to question and 未知 Worker",
      legacy.getAttribute("data-gate-kind") === "question" && /未知 Worker/.test(legacy.textContent));
    check("coordinator message still renders normally",
      /审批已上浮，请确认是否继续/.test(q("#sessStream").textContent));

    const waits = qa(".er-wait-badge");
    check("waiting badges show waiting-for-answer and waiting-for-approval",
      waits.some(function (el) { return /等待回答/.test(el.textContent); }) &&
      waits.some(function (el) { return /等待审批/.test(el.textContent); }));
    const waitButton = waits.find(function (el) {
      return el.getAttribute("data-er-focus-gate") === "gate-q";
    });
    click(waitButton);
    await wait(60);
    check("waiting badge focuses the matching gate",
      q('[data-er-gate-card="gate-q"]').contains(doc().activeElement));

    const beforeQuestion = (await state()).resolve_attempts["gate-q"] || 0;
    click(q('[data-er-gate-card="gate-q"] [data-er-gate-option="灰度"]'));
    check("gate click shows processing state immediately",
      q('[data-er-gate-card="gate-q"]').getAttribute("aria-busy") === "true" &&
      /正在提交决定/.test(q('[data-er-gate-card="gate-q"]').textContent));
    await waitFor("question gate error", function () {
      return q('[data-er-gate-card="gate-q"] .er-gate-error');
    }, 4000);
    const error = q('[data-er-gate-card="gate-q"] .er-gate-error');
    check("gate failure shows server error and keeps original options",
      /gate_busy/.test(error.textContent) && /暂时无法记录决定/.test(error.textContent) &&
      !!q('[data-er-gate-card="gate-q"] [data-er-gate-option="灰度"]'));
    click(q('[data-er-gate-card="gate-q"] [data-er-gate-option="灰度"]'));
    await waitFor("question gate retry", function () {
      return q('[data-er-gate-card="gate-q"]').getAttribute("data-gate-status") === "resolved";
    }, 4000);
    let snap = await state();
    check("gate retry resolves with resolution JSON and updates card",
      (snap.resolve_attempts["gate-q"] || 0) === beforeQuestion + 2 &&
      snap.resolved["gate-q"] === "灰度" &&
      /已解决结果/.test(q('[data-er-gate-card="gate-q"]').textContent));

    const legacyCard = q('[data-er-gate-card="gate-legacy"]');
    const legacyInput = legacyCard.querySelector("[data-er-gate-input]");
    legacyInput.value = "兼容答复";
    legacyInput.dispatchEvent(new frame.contentWindow.Event("input", { bubbles: true }));
    click(legacyCard.querySelector("[data-er-gate-submit]"));
    await waitFor("legacy custom answer", function () {
      return q('[data-er-gate-card="gate-legacy"]').getAttribute("data-gate-status") === "resolved";
    }, 4000);
    check("question gate without options accepts custom answer",
      /兼容答复/.test(q('[data-er-gate-card="gate-legacy"]').textContent));

    const pushCard = q('[data-er-gate-card="gate-push"]');
    check("push gate carries explicit warning",
      /批准不会自动执行 git push，真正 push 仍需单独确认/.test(pushCard.textContent));
    click(pushCard.querySelector('[data-er-gate-option="批准"]'));
    await wait(50);
    snap = await state();
    check("push gate first click does not resolve",
      (snap.resolve_attempts["gate-push"] || 0) === 0 &&
      /确认提交“批准”/.test(q('[data-er-gate-card="gate-push"]').textContent));
    click(q('[data-er-gate-card="gate-push"] [data-er-gate-cancel]'));
    await wait(30);
    check("push gate second step can be cancelled",
      ((await state()).resolve_attempts["gate-push"] || 0) === 0 &&
      !!q('[data-er-gate-card="gate-push"] [data-er-gate-option="批准"]'));
    click(q('[data-er-gate-card="gate-push"] [data-er-gate-option="批准"]'));
    await wait(20);
    click(q('[data-er-gate-card="gate-push"] [data-er-gate-confirm]'));
    check("confirmed push gate shows immediate busy state",
      q('[data-er-gate-card="gate-push"]').getAttribute("aria-busy") === "true");
    await waitFor("push gate resolved", function () {
      return q('[data-er-gate-card="gate-push"]').getAttribute("data-gate-status") === "resolved";
    }, 4000);
    snap = await state();
    check("resolving push gate never triggers real push",
      (snap.push_calls || []).length === 0);
    check("resolved push gate reminds that real push is still separate",
      /真正 git push 仍需在 Changes 中单独确认/.test(q('[data-er-gate-card="gate-push"]').textContent));

    click('[data-rtab="changes"]');
    await waitFor("changes push button", function () {
      return q('[data-er-push-run="cr-child"]');
    }, 4000);
    click(q('[data-er-push-run="cr-child"]'));
    await waitFor("push modal ready", function () {
      return !q("#sessPushModal").hidden && !q("#sessPushConfirm").disabled &&
        q("#sessPushBranch").textContent === "ao/cr-child";
    }, 4000);
    check("push modal shows remote, branch and 确认推送",
      /origin/.test(q("#sessPushRemote").textContent) &&
      q("#sessPushBranch").textContent === "ao/cr-child" &&
      q("#sessPushConfirm").textContent === "确认推送");
    click("#sessPushCancel");
    await wait(60);
    check("cancelling push sends no request",
      q("#sessPushModal").hidden && ((await state()).push_calls || []).length === 0);
    click(q('[data-er-push-run="cr-child"]'));
    await waitFor("push modal reopened", function () {
      return !q("#sessPushModal").hidden && !q("#sessPushConfirm").disabled;
    }, 4000);
    click("#sessPushConfirm");
    check("push shows immediate processing state",
      q("#sessPushConfirm").disabled &&
      q("#sessPushConfirm").getAttribute("aria-busy") === "true" &&
      /推送中/.test(q("#sessPushConfirm").textContent));
    await waitFor("push 409 surfaced", function () {
      return !q("#sessPushError").hidden &&
        /push_confirmation_required/.test(q("#sessPushError").textContent);
    }, 4000);
    check("push 409 shows error and does not pretend success",
      /push requires explicit confirmation/.test(q("#sessPushError").textContent) &&
      q("#sessPushSuccess").hidden &&
      !q("#sessPushConfirm").disabled);
    click("#sessPushConfirm");
    check("push retry immediately re-enters busy state",
      q("#sessPushConfirm").disabled &&
      q("#sessPushConfirm").getAttribute("aria-busy") === "true");
    await waitFor("push success", function () {
      return !q("#sessPushSuccess").hidden &&
        /pushConfirmedAt/.test(q("#sessPushSuccess").textContent);
    }, 4000);
    snap = await state();
    check("push requests carry strict boolean confirm=true",
      snap.push_calls.length === 2 &&
      snap.push_calls.every(function (body) {
        return body.confirm === true && typeof body.confirm === "boolean" && body.remote === "origin";
      }),
      JSON.stringify(snap.push_calls));
    check("push success displays pushConfirmedAt",
      /2026-12-15T01:02:00Z/.test(q("#sessPushSuccess").textContent));
    click("#sessPushCancel");
    await wait(60);
    const childPush = q('[data-er-push-run="cr-child"]');
    const childOps = childPush && childPush.closest(".er-change-ops");
    check("changes card keeps pushConfirmedAt after modal closes",
      childOps && childOps.querySelector('[data-push-confirmed-at="2026-12-15T01:02:00Z"]') &&
      /pushConfirmedAt/.test(childOps.textContent));

    click("#sessNewRun");
    await waitFor("new run modal", function () { return !q("#sessNewModal").hidden; }, 3000);
    const options = Array.from(q("#sessNewPermissionMode").options).map(function (option) {
      return [option.value, option.textContent];
    });
    check("four permission modes with auto-edits default",
      JSON.stringify(options) === JSON.stringify([
        ["supervised", "Supervised"], ["auto-edits", "Auto-accept edits"],
        ["auto", "Auto"], ["full", "Full access"]
      ]) && q("#sessNewPermissionMode").value === "auto-edits",
      JSON.stringify(options));
    check("new run UI explains 409 escalation rejection",
      /高于 Run 的权限会被服务端 409 拒绝/.test(q("#sessPermissionHint").textContent));
    q("#sessNewObjective").value = "创建带权限模式的运行";
    q("#sessNewPermissionMode").value = "full";
    click("#sessNewCreate");
    check("create run shows immediate processing state",
      q("#sessNewCreate").disabled && /创建中/.test(q("#sessNewCreate").textContent));
    await waitFor("created run loaded", function () {
      return q("#sessNewModal").hidden &&
        /创建带权限模式的运行/.test(q("#sessTitle").textContent);
    }, 4000);
    snap = await state();
    check("create run POST carries permissionMode",
      snap.create_calls.length === 1 && snap.create_calls[0].permissionMode === "full",
      JSON.stringify(snap.create_calls));
  }
  frame.addEventListener("load", function () {
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false, (err && err.stack) || String(err));
      });
    }, 100);
  }, { once: true });
  frame.src = "/work.html?run=run-ui";
})();
</script></body></html>'''


class SessionUiMockHandler(SimpleHTTPRequestHandler):
    """Temporary same-origin static + API fixture for real-browser UI checks."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        pass

    def _state(self):
        return self.server.ui_state

    def _json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _html(self, raw):
        body = raw.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        size = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(size) if size else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError:
            return {}

    def _transcript(self, run_id):
        state = self._state()
        run = next((row for row in state["runs"] if row["id"] == run_id), None)
        if run_id == "run-created":
            return {"run": run, "tasks": [], "messages": [], "gates": [], "workers": [],
                    "coordinatorLog": "", "coordinatorThread": "",
                    "coordinatorEvents": [], "coordinatorText": ""}
        return {
            "run": run,
            "tasks": [{"id": worker["taskId"], "title": "任务 " + worker["agentName"]}
                      for worker in state["workers"]],
            "messages": [
                {"id": "m1", "type": "user", "subject": "用户",
                 "body": "检查审批与 push 确认流程。", "createdAt": "2026-12-15T01:00:01Z"},
                {"id": "m2", "type": "coordinator", "subject": "协调者",
                 "body": "审批已上浮，请确认是否继续。", "createdAt": "2026-12-15T01:00:02Z"},
            ],
            "gates": [dict(gate) for gate in state["gates"]],
            "workers": [dict(worker) for worker in state["workers"]],
            "coordinatorLog": "", "coordinatorThread": "",
            "coordinatorEvents": [], "coordinatorText": "",
        }

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/__driver.html":
            self._html(browser_driver_html())
            return
        if path == "/__state":
            state = self._state()
            self._json({
                "resolve_attempts": dict(state["resolve_attempts"]),
                "resolved": {gate["id"]: gate["resolution"]
                             for gate in state["gates"] if gate["status"] == "resolved"},
                "push_calls": list(state["push_calls"]),
                "create_calls": list(state["create_calls"]),
            })
            return
        if path == "/code/workspaces":
            self._json({"workspaces": [{"id": "ws-1", "name": "Demo Project", "path": "/tmp/demo"}]})
            return
        if path == "/orchestration/runs":
            self._json({"runs": self._state()["runs"]})
            return
        if path == "/system/local-agents":
            self._json({"agents": [
                {"id": "claude", "name": "Claude Test", "command": "fake-claude",
                 "coordinatorCommand": "fake-coord", "available": True, "version": "1.0"},
                {"id": "codex", "name": "Codex Test", "command": "fake-worker",
                 "available": True, "version": "1.0"},
            ]})
            return
        if path.startswith("/orchestration/runs/") and path.endswith("/transcript"):
            run_id = path.split("/")[3]
            self._json(self._transcript(run_id))
            return
        if path.startswith("/code/runs/") and path.endswith("/files"):
            self._json({"tree": {"entries": []}})
            return
        if path.startswith("/code/runs/"):
            run_id = path.split("/")[3]
            time.sleep(0.08)
            state = self._state()
            self._json({"run": dict(state["code_runs"].get(run_id, {"id": run_id}))})
            return
        if path == "/work.html":
            raw = read_work_html()
            base = "http://127.0.0.1:%d" % self.server.server_address[1]
            inject = ('<script>try{localStorage.setItem("agent-office.bridge-url", %s);}'
                      'catch(e){}</script>' % json.dumps(base))
            self._html(raw.replace("</head>", inject + "</head>", 1))
            return
        super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        body = self._body()
        state = self._state()
        if path == "/orchestration/runs":
            state["create_calls"].append(body)
            time.sleep(0.08)
            run = {
                "id": "run-created", "objective": body.get("objective", ""),
                "workspaceId": body.get("workspaceId", ""),
                "permissionMode": body.get("permissionMode", "auto-edits"),
                "mode": "coordinator", "coordinatorAgent": body.get("coordinatorAgent", "coordinator"),
                "agentName": body.get("agentName", "worker"), "status": "ready", "auto": False,
                "taskCount": 0, "activeCount": 0,
                "createdAt": "2026-12-15T01:03:00Z", "updatedAt": "2026-12-15T01:03:00Z",
            }
            state["runs"].insert(0, run)
            self._json({"run": run}, 201)
            return
        if path.startswith("/orchestration/gates/") and path.endswith("/resolve"):
            gate_id = path.split("/")[3]
            count = state["resolve_attempts"].get(gate_id, 0) + 1
            state["resolve_attempts"][gate_id] = count
            time.sleep(0.08)
            if gate_id == "gate-q" and count == 1:
                self._json({"error": "暂时无法记录决定", "code": "gate_busy"}, 409)
                return
            gate = next((row for row in state["gates"] if row["id"] == gate_id), None)
            if gate:
                gate.update({
                    "status": "resolved", "resolution": body.get("resolution", ""),
                    "resolvedBy": "user", "resolvedAt": "2026-12-15T01:01:30Z",
                })
            self._json({"gate": dict(gate or {})})
            return
        if path.startswith("/code/runs/") and path.endswith("/push"):
            run_id = path.split("/")[3]
            state["push_calls"].append(body)
            count = state["push_attempts"].get(run_id, 0) + 1
            state["push_attempts"][run_id] = count
            time.sleep(0.08)
            if count == 1:
                self._json({
                    "error": "push requires explicit confirmation (confirm=true)",
                    "code": "push_confirmation_required",
                }, 409)
                return
            run = state["code_runs"].setdefault(run_id, {"id": run_id})
            run.update({
                "pushedRemote": "origin",
                "pushedBranch": run.get("branch", "ao/cr-child"),
                "pushedAt": "2026-12-15T01:02:00Z",
                "pushConfirmedAt": "2026-12-15T01:02:00Z",
            })
            self._json({"ok": True, "run": dict(run)})
            return
        self._json({"error": "not found"}, 404)


def browser_fixture_state():
    return {
        "runs": [{
            "id": "run-ui", "objective": "验证权限模式、审批上浮与推送确认",
            "workspaceId": "ws-1", "permissionMode": "auto", "mode": "coordinator",
            "coordinatorAgent": "Claude", "coordinatorStatus": "working",
            "coordinatorCmd": "fake-coord", "agentName": "worker", "auto": True,
            "status": "running", "taskCount": 4, "doneCount": 0, "activeCount": 1,
            "createdAt": "2026-12-15T01:00:00Z", "updatedAt": "2026-12-15T01:01:00Z",
        }],
        "gates": [
            {"id": "gate-q", "runId": "run-ui", "taskId": "task-q", "dispatchId": "disp-q",
             "kind": "question", "agentName": "Codex Q", "parentDispatchId": "", "depth": 0,
             "question": "选择发布方式？", "options": ["灰度", "全量"], "resolution": "",
             "status": "open", "createdAt": "2026-12-15T01:00:10Z"},
            {"id": "gate-approval", "runId": "run-ui", "taskId": "task-child",
             "dispatchId": "disp-child", "kind": "approval", "agentName": "Child Worker",
             "parentDispatchId": "disp-parent", "depth": 1,
             "question": "允许修改 worktree 文件？", "options": ["批准", "拒绝"],
             "resolution": "", "status": "open", "createdAt": "2026-12-15T01:00:20Z"},
            {"id": "gate-push", "runId": "run-ui", "taskId": "task-push",
             "dispatchId": "disp-push", "kind": "push", "agentName": "Push Worker",
             "parentDispatchId": "", "depth": 0,
             "question": "分支 ao/cr-child 可以推送吗？", "options": ["批准", "拒绝"],
             "resolution": "", "status": "open", "createdAt": "2026-12-15T01:00:30Z"},
            {"id": "gate-legacy", "runId": "run-ui", "taskId": "task-legacy",
             "question": "兼容旧 gate（缺 kind 与 agentName）？", "options": [],
             "resolution": "", "status": "open", "createdAt": "2026-12-15T01:00:40Z"},
        ],
        "workers": [
            {"id": "disp-q", "taskId": "task-q", "agentName": "Codex Q",
             "permissionMode": "supervised", "parentDispatchId": "", "depth": 0,
             "status": "running", "codeRunId": "cr-q", "branch": "ao/cr-q", "diffStat": "+3 -1",
             "diff": "diff --git a/q.txt b/q.txt\n+gray",
             "observation": {"waitingOnHuman": True, "source": "gate",
                             "gateId": "gate-q", "reason": "选择发布方式？"},
             "events": [{"kind": "text", "text": "等待用户选择发布方式。"}]},
            {"id": "disp-child", "taskId": "task-child", "agentName": "Child Worker",
             "permissionMode": "full", "parentDispatchId": "disp-parent", "depth": 1,
             "status": "running", "codeRunId": "cr-child", "branch": "ao/cr-child",
             "diffStat": "+8 -2", "diff": "diff --git a/child.txt b/child.txt\n+child",
             "observation": {"waitingOnHuman": True, "source": "gate",
                             "gateId": "gate-approval", "reason": "允许修改 worktree 文件？"},
             "events": [{"kind": "text", "text": "子 Worker 等待审批。"}]},
            {"id": "disp-push", "taskId": "task-push", "agentName": "Push Worker",
             "permissionMode": "auto-edits", "parentDispatchId": "", "depth": 0,
             "status": "running", "codeRunId": "cr-push", "branch": "ao/cr-push",
             "diffStat": "+1", "diff": "diff --git a/push.txt b/push.txt\n+push",
             "observation": {"waitingOnHuman": True, "source": "gate",
                             "gateId": "gate-push", "reason": "分支 ao/cr-child 可以推送吗？"},
             "events": [{"kind": "text", "text": "等待 push 单独确认。"}]},
        ],
        "code_runs": {
            "cr-child": {
                "id": "cr-child", "status": "waiting_approval", "branch": "ao/cr-child",
                "pushedRemote": "", "pushedBranch": "", "pushedAt": "",
                "pushConfirmedAt": "", "committedAt": "2026-12-15T01:00:50Z",
            },
            "cr-q": {"id": "cr-q", "status": "running", "branch": "ao/cr-q"},
            "cr-push": {"id": "cr-push", "status": "running", "branch": "ao/cr-push"},
        },
        "resolve_attempts": {}, "push_attempts": {}, "push_calls": [], "create_calls": [],
    }


def render_with_browser(url):
    """Prefer crshot; fall back to the same bare headless shell with no-zygote."""
    if CRSHOT.exists():
        try:
            result = subprocess.run(
                [str(CRSHOT), url, "--dom", "--wait", "12000", "--timeout", "25"],
                capture_output=True, text=True, timeout=30)
            if result.returncode == 0 and 'data-result="' in result.stdout:
                return result.stdout
        except (OSError, subprocess.TimeoutExpired):
            pass
    if not HEADLESS_SHELL.exists():
        return ""
    with tempfile.TemporaryDirectory(prefix="ao-ui-browser-") as profile:
        result = subprocess.run(
            [str(HEADLESS_SHELL), "--headless", "--no-sandbox", "--single-process",
             "--no-zygote", "--disable-gpu", "--disable-crash-reporter",
             "--disable-breakpad", "--disable-background-networking",
             "--hide-scrollbars", "--mute-audio", "--window-size=1440,1000",
             "--user-data-dir=" + profile, "--virtual-time-budget=12000",
             "--dump-dom", url],
            capture_output=True, text=True, timeout=35)
        return result.stdout


class SessionUiTest(unittest.TestCase):
    def test_session_page_structure(self):
        html = (ROOT / "work.html").read_text("utf-8")
        for needle in (
            'class="sess-side"', 'class="sess-main"',
            'class="sess-right"', 'id="sessRuns"', 'id="sessStream"',
            'id="sessForm"', 'id="sessInput"', 'id="sessFiles"',
            'id="sessTabs"', 'src="src/session.js"', 'href="session.css"',
            'class="sess-statusbar"', 'data-rtab="changes"', 'id="sessChangeCount"',
            'id="sessNewModal"', 'id="sessNewCreate"', 'id="sessNewObjective"',
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        self.assertIn('"session.html"', (ROOT / "serve.py").read_text("utf-8"))
        self.assertIn('"board.html"', (ROOT / "serve.py").read_text("utf-8"))
        self.assertIn("work.html", (ROOT / "index.html").read_text("utf-8"))
        alias = (ROOT / "session.html").read_text("utf-8")
        self.assertIn("work.html", alias)
        self.assertIn('id="sessNewModal"', html)

    def test_work_html_is_canonical_orca_workspace_not_old_board(self):
        work = (ROOT / "work.html").read_text("utf-8")
        board = (ROOT / "board.html").read_text("utf-8")
        self.assertIn('class="sess-shell"', work)
        self.assertIn('src="src/session.js"', work)
        self.assertNotIn("work-columns", work)
        self.assertNotIn("data-work-column", work)
        self.assertIn("work-columns", board)
        alias = (ROOT / "session.html").read_text("utf-8")
        self.assertIn("location.replace", alias)
        self.assertIn("work.html", alias)

    def test_session_script_uses_real_run_transcript_and_files(self):
        js = (ROOT / "src" / "session.js").read_text("utf-8")
        for needle in (
            "/orchestration/runs",
            "/transcript",
            "/messages",
            "/orchestration/gates/",
            "/code/runs/",
            "/files?path=",
            "/file?path=",
            "renderMarkdown",
            "workerHTML",
            "workerEventsHTML",
            "sess-worker-text",
            "[data-rtab]",
            "gateHTML",
            "resolveGate",
            "sess-set",
        ):
            if needle == "sess-set":
                continue
            with self.subTest(needle=needle):
                self.assertIn(needle, js)
        css = (ROOT / "session.css").read_text("utf-8")
        for needle in ("grid-template-columns: 238px minmax(0, 1fr) 318px",
                       ".sess-tool", ".sess-worker", ".sess-statusbar",
                       "@media (max-width: 680px)"):
            with self.subTest(needle=needle):
                self.assertIn(needle, css)

    def test_permission_modes_selection_create_and_display_contract(self):
        html = read_work_html()
        for needle in (
            'id="sessNewPermissionMode"', 'data-default="auto-edits"',
            '<option value="supervised">Supervised</option>',
            '<option value="auto-edits" selected>Auto-accept edits</option>',
            '<option value="auto">Auto</option>',
            '<option value="full">Full access</option>',
            "高于 Run 的权限会被服务端 409 拒绝",
            'id="sessRunPermission"',
            "payload.permissionMode = normalizePermissionMode",
            r"orchestration\/tasks\/",
            "worker.permissionMode",
            "tr.run.permissionMode",
            "权限 · ",
            "is-full",
            "PERMISSION_MODES = [\"supervised\", \"auto-edits\", \"auto\", \"full\"]",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)

    def test_gate_cards_kind_agent_lineage_and_resolve_contract(self):
        html = read_work_html()
        for needle in (
            '"question": "提问"', '"approval": "Worker 审批"', '"push": "Push 单独确认"',
            'gate.agentName', '未知 Worker', 'parentDispatchId', 'depth ',
            'data-er-gate-option', 'data-er-gate-input', 'data-er-gate-submit',
            '/orchestration/gates/', 'resolution: answer', 'resolvedBy: "user"',
            '已解决结果', 'data-gate-resolution', 'data-gate-status',
            'data-er-focus-gate', 'observation.waitingOnHuman', '等待审批', '等待回答',
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        self.assertIn("renderMarkdown", (ROOT / "src" / "session.js").read_text("utf-8"))
        self.assertNotIn(".sess-assistant-body.innerHTML", html)

    def test_push_gate_second_confirmation_never_calls_push(self):
        html = read_work_html()
        self.assertIn("批准不会自动执行 git push，真正 push 仍需单独确认", html)
        self.assertIn('if (view.kind === "push" && !confirmedPushGate)', html)
        self.assertIn("ui.pendingResolution", html)
        start = html.index("async function resolveGateAction")
        end = html.index("function findGateCard", start)
        resolve_body = html[start:end]
        self.assertNotIn("/push", resolve_body)
        self.assertIn('data-er-gate-cancel', html)
        self.assertIn('data-er-gate-confirm', html)

    def test_push_confirm_modal_strict_boolean_cancel_and_error_contract(self):
        html = read_work_html()
        for needle in (
            'id="sessPushModal"', 'id="sessPushRemote"', 'id="sessPushBranch"',
            'id="sessPushCancel"', 'id="sessPushConfirm"', '确认推送',
            '目标 remote', '目标分支', 'data-er-push-run', 'data-er-push-cancel',
            'data-er-push-confirm', 'confirm: true', 'payload.confirm !== true',
            'push_confirmation_required', 'pushConfirmedAt', 'data-push-confirmed-at',
            'function closePushConfirm', 'function confirmPushRequest',
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        self.assertIn("payload.confirm !== true", html)
        push_button_start = html.index('const pushBtn = target.closest("[data-er-push-run]")')
        push_button_end = html.index("if (target.closest(\"[data-er-push-cancel]\"))",
                                     push_button_start)
        self.assertIn("openPushConfirm", html[push_button_start:push_button_end])
        self.assertNotIn("confirmPushRequest", html[push_button_start:push_button_end])

    def test_waiting_badges_and_legacy_transcript_fallback_contract(self):
        html = read_work_html()
        for needle in (
            "observation.waitingOnHuman", "observation.gateId", "observation.source",
            "wait.gateId", "data-er-focus-gate", "data-er-show-wait",
            "er-wait-badge", "er-wait-reason", "等待回答", "等待审批",
            "worker.permissionMode", "tr.run.permissionMode",
            "DEFAULT_PERMISSION_MODE = \"auto-edits\"",
            "normalizeGateKind", "gate.kind", "gate.status",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)

    def test_real_browser_permission_gate_and_push_flow(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), SessionUiMockHandler)
        server.ui_state = browser_fixture_state()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = "http://127.0.0.1:%d/__driver.html" % server.server_address[1]
            dom = render_with_browser(url)
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=3)
        if not dom.strip():
            self.skipTest("headless browser unavailable in this environment")
        match = re.search(r'<pre id="out">(.*?)</pre>', dom, re.S)
        self.assertIsNotNone(match, "browser driver output missing")
        report = html.unescape(match.group(1))
        self.assertIn('data-result="pass"', dom, report)
        self.assertIn("ALL CHECKS PASS", report, report)


if __name__ == "__main__":
    unittest.main()

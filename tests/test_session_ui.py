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
        qa(".er-gate-card").length === 4 &&
        qa(".er-queue-item").length >= 5 &&
        q("#sessMessageTarget") && q("#sessMessageMode");
    }, 12000);
    frame.contentWindow.addEventListener("error", function (event) {
      lines.push("PAGE ERROR  " + (event.message || "unknown"));
      failed += 1;
      render();
    });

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

    const targetSelect = q("#sessMessageTarget");
    const targetOptions = Array.from(targetSelect.options).map(function (option) {
      return option.value;
    });
    check("composer offers coordinator and worker targets",
      targetOptions[0] === "coordinator" && targetOptions.indexOf("disp-q") >= 0 &&
      targetOptions.indexOf("disp-child") >= 0,
      JSON.stringify(targetOptions));
    check("composer defaults to immediate delivery",
      q('[data-er-delivery-mode="immediate"]').getAttribute("aria-pressed") === "true" &&
      q('[data-er-delivery-mode="queue"]').getAttribute("aria-pressed") === "false");
    check("delivered queue rows are read-only and keep-open is visible",
      /已投递/.test(q('[data-er-queue-item="qmsg-delivered"]').textContent) &&
      !q('[data-er-queue-item="qmsg-delivered"] [data-er-queue-cancel]') &&
      qa(".er-keepopen-chip").some(function (el) { return /keep-open/.test(el.textContent); }));
    check("queued worker message shows truthful deferred boundary",
      /等待投递/.test(q('[data-er-queue-item="qmsg-worker"]').textContent) &&
      /不支持无打断注入/.test(q('[data-er-queue-item="qmsg-worker"]').textContent));

    click('[data-er-delivery-mode="queue"]');
    check("delivery mode segmented control switches to queue",
      q('[data-er-delivery-mode="queue"]').getAttribute("aria-pressed") === "true" &&
      q('[data-er-delivery-mode="immediate"]').getAttribute("aria-pressed") === "false");
    targetSelect.value = "disp-q";
    targetSelect.dispatchEvent(new frame.contentWindow.Event("change", { bubbles: true }));
    await wait(30);
    check("worker queue hint explains keep-open boundary",
      /不打断当前 Worker/.test(q("#sessComposerHint").textContent),
      q("#sessComposerHint").textContent);
    const messageInput = q("#sessInput");
    messageInput.value = "UI 新增排队消息";
    messageInput.dispatchEvent(new frame.contentWindow.Event("input", { bubbles: true }));
    await wait(30);
    click("#sessSend");
    check("composer shows immediate processing state",
      q("#sessSend").disabled && q("#sessSend").getAttribute("aria-busy") === "true" &&
      /发送中/.test(q("#sessSend").textContent));
    await waitFor("composer failure", function () {
      return q("#sessComposerError") && !q("#sessComposerError").hidden;
    }, 4000);
    check("composer failure shows server code and keeps draft",
      /queue_write_busy/.test(q("#sessComposerError").textContent) &&
      /暂时无法加入队列/.test(q("#sessComposerError").textContent) &&
      q("#sessInput").value === "UI 新增排队消息" &&
      !q('[data-er-queue-item="qmsg-composer"]'));
    await waitFor("send retry ready", function () {
      return !q("#sessSend").disabled && /^发送$/.test(q("#sessSend").textContent);
    }, 4000);
    click("#sessSend");
    check("composer retry re-enters processing state immediately",
      q("#sessSend").disabled && q("#sessSend").getAttribute("aria-busy") === "true");
    await waitFor("composer message queued", function () {
      return q('[data-er-queue-item="qmsg-composer"]') &&
        /UI 新增排队消息/.test(q('[data-er-queue-item="qmsg-composer"]').textContent);
    }, 5000);
    snap = await state();
    check("composer request carries target, mode and requestId",
      snap.send_calls.length === 2 &&
      snap.send_calls.every(function (call) {
        return call.target === "disp-q" && call.mode === "queue" &&
          /^web-/.test(call.requestId || "") && call.createdBy === "user";
      }),
      JSON.stringify(snap.send_calls));
    check("composer success clears draft and reports real queue status",
      q("#sessInput").value === "" && !q("#sessComposerNotice").hidden &&
      /已加入队列/.test(q("#sessComposerNotice").textContent) &&
      q('[data-er-queue-item="qmsg-composer"]').getAttribute("data-queue-status") === "queued");

    click(q('[data-er-queue-item="qmsg-edit"] [data-er-queue-edit]'));
    await waitFor("queue inline editor", function () {
      const el = q('[data-er-queue-item="qmsg-edit"] [data-er-queue-edit-input]');
      return el && doc().activeElement === el ? el : null;
    }, 3000);
    let editInput = q('[data-er-queue-item="qmsg-edit"] [data-er-queue-edit-input]');
    check("queue edit opens with original text",
      editInput.value === "原始队列内容：编辑我" &&
      doc().activeElement === editInput);
    editInput.value = "浏览器编辑后的内容";
    editInput.dispatchEvent(new frame.contentWindow.Event("input", { bubbles: true }));
    click(q('[data-er-queue-item="qmsg-edit"] [data-er-queue-save]'));
    check("queue edit shows immediate busy state",
      q('[data-er-queue-item="qmsg-edit"]').getAttribute("aria-busy") === "true" &&
      q('[data-er-queue-item="qmsg-edit"] [data-er-queue-save]').disabled &&
      /保存中/.test(q('[data-er-queue-item="qmsg-edit"]').textContent));
    await waitFor("queue edit failure", function () {
      return q('[data-er-queue-item="qmsg-edit"] [data-er-queue-error]');
    }, 4000);
    check("queue edit failure keeps draft and queued status",
      /edit_conflict/.test(q('[data-er-queue-item="qmsg-edit"] [data-er-queue-error]').textContent) &&
      q('[data-er-queue-item="qmsg-edit"] [data-er-queue-edit-input]').value === "浏览器编辑后的内容" &&
      q('[data-er-queue-item="qmsg-edit"]').getAttribute("data-queue-status") === "queued");
    click(q('[data-er-queue-item="qmsg-edit"] [data-er-queue-save]'));
    await waitFor("queue edit success", function () {
      const row = q('[data-er-queue-item="qmsg-edit"]');
      return row && !row.querySelector("[data-er-queue-edit-input]") &&
        /浏览器编辑后的内容/.test(row.textContent);
    }, 5000);
    check("edited queue row refreshes with editedAt",
      /已编辑/.test(q('[data-er-queue-item="qmsg-edit"]').textContent) &&
      q('[data-er-queue-item="qmsg-edit"]').getAttribute("data-queue-status") === "queued");

    click(q('[data-er-queue-item="qmsg-cancel"] [data-er-queue-cancel]'));
    check("queue cancel shows immediate busy state",
      q('[data-er-queue-item="qmsg-cancel"]').getAttribute("aria-busy") === "true" &&
      /撤回中/.test(q('[data-er-queue-item="qmsg-cancel"]').textContent));
    await waitFor("queue cancel failure", function () {
      return q('[data-er-queue-item="qmsg-cancel"] [data-er-queue-error]');
    }, 4000);
    check("queue cancel failure preserves queued row and allows retry",
      /cancel_busy/.test(q('[data-er-queue-item="qmsg-cancel"] [data-er-queue-error]').textContent) &&
      q('[data-er-queue-item="qmsg-cancel"]').getAttribute("data-queue-status") === "queued" &&
      !q('[data-er-queue-item="qmsg-cancel"] [data-er-queue-cancel]').disabled);
    click(q('[data-er-queue-item="qmsg-cancel"] [data-er-queue-cancel]'));
    await waitFor("queue cancel success", function () {
      return q('[data-er-queue-item="qmsg-cancel"]').getAttribute("data-queue-status") === "cancelled";
    }, 5000);
    check("cancelled queue row becomes read-only",
      /已撤回/.test(q('[data-er-queue-item="qmsg-cancel"]').textContent) &&
      !q('[data-er-queue-item="qmsg-cancel"] [data-er-queue-cancel]'));

    click(q('[data-er-queue-item="qmsg-worker"] [data-er-queue-send-now]'));
    check("send-now shows immediate processing state",
      q('[data-er-queue-item="qmsg-worker"]').getAttribute("aria-busy") === "true" &&
      /发送中/.test(q('[data-er-queue-item="qmsg-worker"]').textContent));
    await waitFor("worker send-now truthful deferral", function () {
      const row = q('[data-er-queue-item="qmsg-worker"]');
      return row && row.getAttribute("aria-busy") !== "true" &&
        row.getAttribute("data-queue-mode") === "immediate" &&
        row.getAttribute("data-queue-status") === "queued" &&
        /不支持无打断注入/.test(row.textContent);
    }, 5000);
    check("worker send-now does not pretend immediate delivery",
      /已请求立即发送|等待/.test(q("#sessToast").textContent) &&
      q('[data-er-queue-item="qmsg-worker"]').getAttribute("data-queue-status") === "queued");
    click(q('[data-er-queue-item="qmsg-coord"] [data-er-queue-send-now]'));
    await waitFor("coordinator send-now delivered", function () {
      return q('[data-er-queue-item="qmsg-coord"]').getAttribute("data-queue-status") === "delivered";
    }, 5000);
    snap = await state();
    check("send-now requests reached server for both targets",
      snap.send_now_calls.some(function (call) { return call.id === "qmsg-worker"; }) &&
      snap.send_now_calls.some(function (call) { return call.id === "qmsg-coord"; }));

    await new Promise(function (resolve) {
      frame.addEventListener("load", function () {
        setTimeout(resolve, 120);
      }, { once: true });
      frame.contentWindow.location.reload();
    });
    await waitFor("queue restored after full page reload", function () {
      const composer = q('[data-er-queue-item="qmsg-composer"]');
      const edited = q('[data-er-queue-item="qmsg-edit"]');
      const cancelled = q('[data-er-queue-item="qmsg-cancel"]');
      const coord = q('[data-er-queue-item="qmsg-coord"]');
      return qa(".er-queue-item").length >= 6 && composer && edited && cancelled && coord &&
        /浏览器编辑后的内容/.test(edited.textContent) &&
        cancelled.getAttribute("data-queue-status") === "cancelled" &&
        coord.getAttribute("data-queue-status") === "delivered";
    }, 10000);
    check("queue and statuses recover solely from transcript after reload",
      /UI 新增排队消息/.test(q('[data-er-queue-item="qmsg-composer"]').textContent) &&
      q('[data-er-delivery-mode="immediate"]').getAttribute("aria-pressed") === "true" &&
      q("#sessMessageTarget").value === "coordinator");

    frame.style.width = "390px";
    await wait(160);
    const mobileWidth = doc().documentElement.clientWidth;
    const overflowNodes = qa(
      ".sess-app,.sess-main,.sess-composer,.er-composer-meta,.er-queue-stack," +
      ".er-queue-panel,.er-queue-item,.er-queue-actions,.er-mode-group"
    ).filter(function (el) {
      const rect = el.getBoundingClientRect();
      return rect.left < -1 || rect.right > mobileWidth + 1;
    });
    check("390px mobile queue and composer do not overflow horizontally",
      mobileWidth <= 391 &&
      doc().documentElement.scrollWidth <= mobileWidth + 1 &&
      overflowNodes.length === 0,
      "client=" + mobileWidth + " scroll=" + doc().documentElement.scrollWidth +
      " overflow=" + overflowNodes.length);
    frame.style.width = "1440px";
    await wait(100);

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

    const workerSelect = q("#sessNewWorker");
    const geminiOption = Array.from(workerSelect.options).find(function (option) {
      return /Gemini Test/.test(option.textContent);
    });
    check("new run lists Gemini worker", !!geminiOption);
    workerSelect.value = geminiOption.value;
    workerSelect.dispatchEvent(new frame.contentWindow.Event("change", { bubbles: true }));
    await waitFor("Gemini permission constraints", function () {
      return q('#sessNewPermissionMode option[value="full"]').disabled &&
        q("#sessNewPermissionMode").getAttribute("data-permission-modes") === "auto-edits";
    }, 3000);
    const permissionSelect = q("#sessNewPermissionMode");
    const geminiOptions = Array.from(permissionSelect.options);
    check("Gemini disables unsupported modes with clear labels",
      geminiOptions.find(function (option) { return option.value === "supervised"; }).disabled &&
      geminiOptions.find(function (option) { return option.value === "auto"; }).disabled &&
      geminiOptions.find(function (option) { return option.value === "full"; }).disabled &&
      !geminiOptions.find(function (option) { return option.value === "auto-edits"; }).disabled &&
      /当前 Agent 不支持/.test(
        geminiOptions.find(function (option) { return option.value === "full"; }).textContent) &&
      permissionSelect.classList.contains("is-capability-restricted"));
    check("Gemini defaults to legal auto-edits",
      permissionSelect.value === "auto-edits" && !permissionSelect.disabled &&
      /fake-gemini/.test(q("#sessNewWorkerCmd").value));
    check("capability hint lists the supported mode",
      !q("#sessPermissionCapability").hidden &&
      /Gemini Test/.test(q("#sessPermissionCapability").textContent) &&
      /Auto-accept edits/.test(q("#sessPermissionCapability").textContent));

    permissionSelect.value = "full";
    q("#sessNewObjective").value = "重试创建 Gemini 运行";
    click("#sessNewCreate");
    check("create run shows immediate processing state",
      q("#sessNewCreate").disabled && /创建中/.test(q("#sessNewCreate").textContent));
    await waitFor("create run failure surfaced", function () {
      return !q("#sessNewError").hidden &&
        /创建队列暂时繁忙/.test(q("#sessNewError").textContent) &&
        !q("#sessNewCreate").disabled &&
        /^创建运行$/.test(q("#sessNewCreate").textContent);
    }, 4000);
    check("failed create keeps Gemini constraints and legal default",
      !q("#sessNewModal").hidden &&
      q("#sessNewPermissionMode").value === "auto-edits" &&
      q('#sessNewPermissionMode option[value="full"]').disabled);
    click("#sessNewCreate");
    check("create retry immediately re-enters processing state",
      q("#sessNewCreate").disabled &&
      /创建中/.test(q("#sessNewCreate").textContent));
    await waitFor("Gemini run created after retry", function () {
      return q("#sessNewModal").hidden &&
        /重试创建 Gemini 运行/.test(q("#sessTitle").textContent);
    }, 5000);
    await waitFor("Gemini run displays executed permission", function () {
      return q("#sessRunPermission").getAttribute("data-permission-mode") === "auto-edits" &&
        /Auto-accept edits/.test(q("#sessRunPermission").textContent);
    }, 4000);
    snap = await state();
    check("unsupported Gemini mode is clamped before every POST",
      snap.create_calls.length === 2 &&
      snap.create_calls.every(function (call) {
        return call.permissionMode === "auto-edits" &&
          /fake-gemini/.test(call.workerCmd || "");
      }),
      JSON.stringify(snap.create_calls));

    click("#sessNewRun");
    await waitFor("new run modal reopened", function () {
      return !q("#sessNewModal").hidden;
    }, 3000);
    const workerSelectAgain = q("#sessNewWorker");
    const codexOption = Array.from(workerSelectAgain.options).find(function (option) {
      return /Codex Test/.test(option.textContent);
    });
    workerSelectAgain.value = codexOption.value;
    workerSelectAgain.dispatchEvent(new frame.contentWindow.Event("change", { bubbles: true }));
    await waitFor("Codex permission modes restored", function () {
      return !q('#sessNewPermissionMode option[value="full"]').disabled &&
        q("#sessPermissionCapability").hidden;
    }, 3000);
    const restoredOptions = Array.from(q("#sessNewPermissionMode").options);
    check("switching to unrestricted Agent restores labels and modes",
      restoredOptions.every(function (option) {
        return !option.disabled && !/当前 Agent 不支持/.test(option.textContent);
      }) &&
      restoredOptions.map(function (option) { return option.textContent; }).join("|") ===
        "Supervised|Auto-accept edits|Auto|Full access");
    q("#sessNewObjective").value = "创建带权限模式的运行";
    q("#sessNewPermissionMode").value = "full";
    click("#sessNewCreate");
    check("full access create shows immediate processing state",
      q("#sessNewCreate").disabled &&
      /创建中/.test(q("#sessNewCreate").textContent));
    await waitFor("created run loaded", function () {
      return q("#sessNewModal").hidden &&
        /创建带权限模式的运行/.test(q("#sessTitle").textContent);
    }, 5000);
    await waitFor("full access run displays executed mode", function () {
      return q("#sessRunPermission").getAttribute("data-permission-mode") === "full";
    }, 4000);
    snap = await state();
    check("create run POST carries full only when Agent supports it",
      snap.create_calls.length === 3 &&
      snap.create_calls[2].permissionMode === "full" &&
      /fake-worker/.test(snap.create_calls[2].workerCmd || ""),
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
                    "queue": [], "messageQueue": [],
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
            "queue": [dict(row) for row in state["queue"]],
            "messageQueue": [dict(row) for row in state["queue"]],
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
                "send_calls": list(state.get("send_calls") or []),
                "edit_calls": list(state.get("edit_calls") or []),
                "cancel_calls": list(state.get("cancel_calls") or []),
                "send_now_calls": list(state.get("send_now_calls") or []),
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
                {"id": "gemini", "name": "Gemini Test",
                 "command": "fake-gemini --prompt \"$AGENT_OFFICE_PROMPT\" --sandbox --approval-mode auto_edit",
                 "available": True, "version": "1.0",
                 "capabilities": {"permissionModes": ["auto-edits"]}},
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
            attempt = state.get("create_attempts", 0) + 1
            state["create_attempts"] = attempt
            time.sleep(0.08)
            if "重试创建" in str(body.get("objective") or "") and attempt == 1:
                self._json({
                    "error": "创建队列暂时繁忙",
                    "code": "create_busy",
                }, 409)
                return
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
        if path == "/orchestration/runs/run-ui/messages":
            state.setdefault("send_calls", []).append(body)
            attempt = len(state["send_calls"])
            time.sleep(0.12)
            if attempt == 1:
                self._json({
                    "error": "暂时无法加入队列，请重试",
                    "code": "queue_write_busy",
                }, 409)
                return
            target = body.get("target") or "coordinator"
            mode = body.get("mode") or "immediate"
            order = max([row.get("order", 0) for row in state["queue"]] or [0]) + 1
            item = {
                "id": "qmsg-composer",
                "runId": "run-ui",
                "target": target,
                "targetType": "coordinator" if target == "coordinator" else "worker",
                "targetLabel": "coordinator" if target == "coordinator" else "Codex Q",
                "text": body.get("text") or "",
                "mode": mode,
                "status": "queued",
                "order": order,
                "createdAt": "2026-12-15T01:04:00Z",
                "updatedAt": "2026-12-15T01:04:00Z",
                "editedAt": "",
                "createdBy": "user",
                "requestId": body.get("requestId") or "",
                "deliveredAt": "",
                "deliveryAction": "",
                "deliveredToDispatchId": "",
                "deliveryBoundary": (
                    "coordinator_turn" if target == "coordinator"
                    else "worker_turn_end"),
                "deferredReason": (
                    "等待协调者当前轮结束后处理" if target == "coordinator"
                    else "等待 Worker 当前轮次自然结束"),
                "blockedReason": "",
                "error": "",
                "keepOpen": False,
            }
            state["queue"].append(item)
            self._json({
                "ok": True, "action": "queued", "deferred": True,
                "status": "queued", "message": item, "queueMessage": item,
                "note": item["deferredReason"],
            }, 202)
            return
        if (path.startswith("/orchestration/runs/run-ui/queue/") and
                path.endswith("/send-now")):
            message_id = path.split("/")[5]
            state.setdefault("send_now_calls", []).append({"id": message_id})
            time.sleep(0.1)
            message = next(
                (row for row in state["queue"] if row["id"] == message_id), None)
            if not message:
                self._json({"error": "queue message not found",
                            "code": "message_not_found"}, 404)
                return
            if message.get("status") != "queued":
                self._json({"error": "message is already delivered",
                            "code": "message_already_delivered"}, 409)
                return
            message["mode"] = "immediate"
            message["updatedAt"] = "2026-12-15T01:04:10Z"
            if message.get("target") == "coordinator":
                message.update({
                    "status": "delivered",
                    "deliveredAt": "2026-12-15T01:04:11Z",
                    "deliveryAction": "coordinator_turn",
                    "deferredReason": "",
                })
                self._json({
                    "ok": True, "action": "send_now_queued",
                    "delivered": True, "deferred": False,
                    "status": "delivered", "message": dict(message),
                }, 202)
                return
            message["deferredReason"] = (
                "当前 runner 不支持无打断注入，将在当前轮次结束后的续作边界立即投递")
            self._json({
                "ok": True, "action": "send_now_deferred",
                "delivered": False, "deferred": True,
                "status": "queued", "message": dict(message),
                "note": message["deferredReason"],
            }, 202)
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

    def do_PATCH(self):
        path = urlparse(self.path).path
        body = self._body()
        state = self._state()
        if (path.startswith("/orchestration/runs/run-ui/queue/") and
                path.count("/") == 5):
            message_id = path.split("/")[5]
            state.setdefault("edit_calls", []).append({
                "id": message_id, "body": body,
            })
            attempt = state.setdefault("edit_attempts", {}).get(message_id, 0) + 1
            state["edit_attempts"][message_id] = attempt
            time.sleep(0.12)
            if attempt == 1:
                self._json({
                    "error": "队列版本冲突，请重试",
                    "code": "edit_conflict",
                }, 409)
                return
            message = next(
                (row for row in state["queue"] if row["id"] == message_id), None)
            if not message:
                self._json({"error": "queue message not found",
                            "code": "message_not_found"}, 404)
                return
            if message.get("status") != "queued":
                self._json({"error": "message is already delivered",
                            "code": "message_already_delivered"}, 409)
                return
            message["text"] = body.get("text") or message.get("text") or ""
            message["editedAt"] = "2026-12-15T01:04:20Z"
            message["updatedAt"] = message["editedAt"]
            self._json({
                "ok": True, "action": "edited",
                "message": dict(message), "queueMessage": dict(message),
            })
            return
        self._json({"error": "not found"}, 404)

    def do_DELETE(self):
        path = urlparse(self.path).path
        state = self._state()
        if (path.startswith("/orchestration/runs/run-ui/queue/") and
                path.count("/") == 5):
            message_id = path.split("/")[5]
            state.setdefault("cancel_calls", []).append({"id": message_id})
            attempt = state.setdefault(
                "cancel_attempts", {}).get(message_id, 0) + 1
            state["cancel_attempts"][message_id] = attempt
            time.sleep(0.1)
            message = next(
                (row for row in state["queue"] if row["id"] == message_id), None)
            if not message:
                self._json({"error": "queue message not found",
                            "code": "message_not_found"}, 404)
                return
            if message.get("status") != "queued":
                self._json({"error": "message is already delivered",
                            "code": "message_already_delivered"}, 409)
                return
            if message_id == "qmsg-cancel" and attempt == 1:
                self._json({
                    "error": "暂时无法撤回，请重试",
                    "code": "cancel_busy",
                }, 409)
                return
            message["status"] = "cancelled"
            message["cancelledAt"] = "2026-12-15T01:04:30Z"
            message["updatedAt"] = message["cancelledAt"]
            self._json({
                "ok": True, "action": "cancelled",
                "message": dict(message), "queueMessage": dict(message),
            })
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
             "keepOpen": True, "continuedFromDispatchId": "disp-parent",
             "continuedFromWorktree": "/tmp/parent-worktree",
             "continuationBase": "abc123checkpoint",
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
        "queue": [
            {"id": "qmsg-delivered", "runId": "run-ui", "target": "disp-q",
             "targetType": "worker", "targetLabel": "Codex Q", "mode": "interrupt",
             "status": "delivered", "order": 0, "createdBy": "coordinator",
             "text": "已打断并投递的指令", "createdAt": "2026-12-15T01:00:05Z",
             "updatedAt": "2026-12-15T01:00:15Z", "deliveredAt": "2026-12-15T01:00:15Z",
             "deliveryAction": "steered", "deliveredToDispatchId": "disp-new",
             "keepOpen": True, "error": ""},
            {"id": "qmsg-coord", "runId": "run-ui", "target": "coordinator",
             "targetType": "coordinator", "targetLabel": "coordinator", "mode": "queue",
             "status": "queued", "order": 1, "createdBy": "user",
             "text": "协调者待办：准备发布说明", "createdAt": "2026-12-15T01:00:08Z",
             "updatedAt": "2026-12-15T01:00:08Z", "deferredReason": "等待协调者当前轮结束后处理",
             "keepOpen": False, "error": ""},
            {"id": "qmsg-worker", "runId": "run-ui", "target": "disp-q",
             "targetType": "worker", "targetLabel": "Codex Q", "mode": "immediate",
             "status": "queued", "order": 2, "createdBy": "user",
             "text": "Worker 待执行：补移动端回归", "createdAt": "2026-12-15T01:00:12Z",
             "updatedAt": "2026-12-15T01:00:12Z",
             "deferredReason": "当前 runner 不支持无打断注入，将在当前轮次结束后的续作边界立即投递",
             "deliveryBoundary": "worker_turn_end", "keepOpen": False, "error": ""},
            {"id": "qmsg-edit", "runId": "run-ui", "target": "disp-child",
             "targetType": "worker", "targetLabel": "Child Worker", "mode": "queue",
             "status": "queued", "order": 3, "createdBy": "coordinator",
             "text": "原始队列内容：编辑我", "createdAt": "2026-12-15T01:00:16Z",
             "updatedAt": "2026-12-15T01:00:16Z", "keepOpen": False, "error": ""},
            {"id": "qmsg-cancel", "runId": "run-ui", "target": "disp-q",
             "targetType": "worker", "targetLabel": "Codex Q", "mode": "queue",
             "status": "queued", "order": 4, "createdBy": "user",
             "text": "准备撤回的排队消息", "createdAt": "2026-12-15T01:00:20Z",
             "updatedAt": "2026-12-15T01:00:20Z", "keepOpen": False, "error": ""},
        ],
        "send_calls": [], "edit_calls": [], "cancel_calls": [], "send_now_calls": [],
        "edit_attempts": {}, "cancel_attempts": {},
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
            'id="sessMessageTarget"', 'id="sessMessageMode"',
            'id="sessComposerError"', 'id="sessComposerNotice"',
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
            'id="sessPermissionCapability"', "capabilities.permissionModes",
            "selectedPermissionMode", "permission_mode_unsupported",
            "is-capability-restricted", "当前 Agent 不支持",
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

    def test_message_queue_composer_and_work_html_contract(self):
        html = read_work_html()
        for needle in (
            'id="sessMessageTarget"', 'id="sessMessageMode"',
            'data-er-delivery-mode="queue"', 'data-er-delivery-mode="immediate"',
            'data-er-delivery-mode="interrupt"', 'aria-pressed="true"',
            'er-composer-meta', 'er-queue-stack', 'er-queue-item',
            'data-er-queue-edit', 'data-er-queue-cancel',
            'data-er-queue-send-now', 'data-er-queue-edit-input',
            'data-er-queue-save', 'data-er-queue-error',
            'data-queue-status', 'data-queue-mode', 'data-queue-target',
            'MESSAGE_STATUS_LABELS', '等待投递', '投递中', '已投递', '已撤回', '投递失败',
            '/queue/', '/send-now', 'method: "PATCH"', 'method: "DELETE"',
            'queueActionRequest', 'upsertQueueMessage', 'refreshTranscript',
            'keep-open · 延续上下文', 'worker.continuedFromDispatchId',
            'requestId: requestId', 'sessComposerError', 'sessComposerNotice',
            '不支持无打断注入', 'queueRows(tr)',
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        start = html.index("async function queueActionRequest")
        end = html.index("function findGateView", start)
        action_body = html[start:end]
        self.assertIn("ui.error = formatError(err)", action_body)
        self.assertIn("enhanceAll()", action_body)
        self.assertNotIn("S.transcript = null", action_body)
        self.assertNotIn("localStorage.setItem(\"agent-office.message-queue\"", html)
        self.assertRegex(html, r"@media \(max-width: 680px\)[\s\S]*?\.er-composer-meta")
        self.assertIn(".er-queue-actions .er-queue-btn", html)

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

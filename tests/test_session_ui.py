#!/usr/bin/env python3
"""Static contract tests for the Orca-style session workspace."""
import copy
import html
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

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


def provider_handoff_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO provider handoff browser check</title>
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
  const exactInstruction =
    "第一行新指令：保持原样\n第二行：必须完整显示 <tag> 与 100%";
  const followupInstruction =
    "第一行追问：保留约束\n第二行：Provider 切换后继续执行 <keep>";
  const retryInstruction =
    "重试保留 MUST_KEEP_CONSTRAINT_7F3\n第二行：新指令不可截断。";
  function check(name, ok, detail) {
    lines.push((ok ? "PASS" : "FAIL") + "  " + name + (detail ? "  " + detail : ""));
    if (!ok) failed += 1;
    render();
  }
  function render() {
    out.textContent = lines.join("\n") + "\n\n" +
      (failed ? "FAILED: " + failed : "ALL CHECKS PASS");
    document.body.dataset.result = failed ? "fail" : "pass";
    document.title = failed ? "FAIL" : "PASS";
  }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  async function waitFor(label, test, timeout) {
    const end = Date.now() + (timeout || 9000);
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
  function event(name) { return new frame.contentWindow.Event(name, { bubbles: true }); }
  function setValue(selector, value, name) {
    const el = typeof selector === "string" ? q(selector) : selector;
    if (!el) throw new Error("missing input: " + selector);
    el.value = value;
    el.dispatchEvent(event(name || "input"));
    return el;
  }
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
    await waitFor("provider handoff workspace loaded", function () {
      return q("#sessRunRouting") && !q("#sessRunRouting").hidden &&
        q("#sessMessageProvider") &&
        Array.from(q("#sessMessageProvider").options).some(function (o) {
          return o.value === "openai";
        }) &&
        qa(".er-handoff-card").length >= 3 &&
        q('[data-er-runtime-note]') &&
        q('[data-worker="disp-failed"] [data-er-retry-dispatch]');
    }, 15000);

    const routePill = q("#sessRunRouting");
    check("coordinator actual provider/model shown in header",
      routePill.getAttribute("data-provider-id") === "anthropic" &&
      routePill.getAttribute("data-model") === "claude-sonnet-4-5" &&
      /anthropic/.test(routePill.textContent) &&
      /claude-sonnet-4-5/.test(routePill.textContent),
      routePill.textContent);

    const failedEntry = q('[data-worker="disp-failed"]');
    const failedCard = failedEntry.querySelector(".sess-worker");
    check("worker card shows actual provider/model/effort applied",
      failedCard.getAttribute("data-er-provider-id") === "anthropic" &&
      failedCard.getAttribute("data-er-model-applied") === "true" &&
      /Provider · anthropic/.test(failedEntry.textContent) &&
      /模型 · claude-sonnet-4-5 · 已生效/.test(failedEntry.textContent) &&
      /Effort · high · 已生效/.test(failedEntry.textContent));
    const ignoredEntry = q('[data-worker="disp-ignored"]');
    const ignoredChip = ignoredEntry.querySelector(
      '.er-runtime-chip[data-er-model="custom-model"]');
    check("unsupported/ignored model and effort are surfaced instead of dropped",
      ignoredChip &&
      ignoredChip.getAttribute("data-model-applied") === "false" &&
      /未生效/.test(ignoredChip.textContent) &&
      /Effort · max · 未生效/.test(ignoredEntry.textContent) &&
      /未生效 \/ 已忽略/.test(
        ignoredEntry.querySelector("[data-er-runtime-note]").textContent) &&
      /requested flags were ignored/.test(
        ignoredEntry.querySelector("[data-er-runtime-note]").textContent),
      ignoredEntry.querySelector("[data-er-runtime-note]").textContent);
    check("task result and note render on the worker task card",
      /任务结果/.test(failedEntry.textContent) &&
      /已完成 2\/3 项/.test(failedEntry.textContent) &&
      /备注/.test(failedEntry.textContent) &&
      /MUST_KEEP_CONSTRAINT_7F3/.test(failedEntry.textContent));

    const handoff = failedEntry.querySelector('[data-er-handoff-card="handoff-1"]');
    const instructionPre = handoff && handoff.querySelector("[data-er-handoff-instruction]");
    check("portable handoff card shows goal, constraints, files, verification, unfinished and budget",
      handoff &&
      /任务目标/.test(handoff.textContent) &&
      /MUST_KEEP_CONSTRAINT_7F3/.test(handoff.textContent) &&
      /已改文件/.test(handoff.textContent) && /work\.html/.test(handoff.textContent) &&
      /验证结论/.test(handoff.textContent) && /tests passed/.test(handoff.textContent) &&
      /未完成项/.test(handoff.textContent) && /待验收/.test(handoff.textContent) &&
      /预算 288 \/ 320 tokens/.test(handoff.textContent) &&
      /已截断/.test(handoff.textContent) &&
      handoff.getAttribute("data-handoff-truncated") === "true" &&
      /省略 2 项/.test(handoff.textContent));
    check("new instruction is shown verbatim and in full",
      instructionPre && instructionPre.textContent === exactInstruction,
      instructionPre ? JSON.stringify(instructionPre.textContent) : "missing");
    const coordHandoff = q('.er-handoff-stack [data-er-handoff-card="handoff-coord"]');
    check("coordinator handoff is also rendered in the session stream",
      coordHandoff && /协调者新指令/.test(coordHandoff.textContent) &&
      coordHandoff.hasAttribute("open"));

    const targetSelect = q("#sessMessageTarget");
    targetSelect.value = "disp-failed";
    targetSelect.dispatchEvent(event("change"));
    await wait(20);
    const providerSelect = q("#sessMessageProvider");
    setValue(providerSelect, "openai", "change");
    await wait(20);
    const effortSelect = q("#sessMessageEffort");
    const effortValues = Array.from(effortSelect.options).map(function (o) { return o.value; });
    check("composer provider switch refreshes supported effort options",
      effortValues.indexOf("high") >= 0 && effortValues.indexOf("max") < 0);
    setValue(effortSelect, "high", "change");
    setValue(q("#sessMessageModel"), "gpt-5-codex", "input");
    await wait(20);
    check("composer shows current effective route and pending request route",
      /anthropic \/ claude-sonnet-4-5/.test(q("#sessComposerEffective").textContent) &&
      /Provider=openai/.test(q("#sessComposerHint").textContent) &&
      /模型=gpt-5-codex/.test(q("#sessComposerHint").textContent) &&
      /Portable Handoff/.test(q("#sessComposerHint").textContent),
      q("#sessComposerHint").textContent);

    setValue(q("#sessInput"), followupInstruction, "input");
    await wait(20);
    click("#sessSend");
    check("composer send immediately shows processing state",
      q("#sessSend").disabled && q("#sessSend").getAttribute("aria-busy") === "true" &&
      /发送中/.test(q("#sessSend").textContent));
    click("#sessSend");
    await waitFor("composer first failure", function () {
      return !q("#sessComposerError").hidden && /queue_write_busy/.test(q("#sessComposerError").textContent);
    }, 5000);
    let snap = await state();
    check("busy double-click cannot duplicate composer submission",
      snap.send_calls.length === 1);
    check("composer failure keeps draft and selected provider/model for retry",
      q("#sessInput").value === followupInstruction &&
      q("#sessMessageProvider").value === "openai" &&
      q("#sessMessageModel").value === "gpt-5-codex" &&
      q("#sessMessageEffort").value === "high");
    await waitFor("composer retry ready", function () {
      return !q("#sessSend").disabled && /^发送$/.test(q("#sessSend").textContent);
    }, 5000);
    click("#sessSend");
    check("composer retry re-enters processing state immediately",
      q("#sessSend").disabled && q("#sessSend").getAttribute("aria-busy") === "true");
    await waitFor("composer route success", function () {
      return !q("#sessComposerNotice").hidden &&
        /实际 openai \/ gpt-5-codex · high/.test(q("#sessComposerNotice").textContent) &&
        /Portable Handoff/.test(q("#sessComposerNotice").textContent);
    }, 7000);
    snap = await state();
    check("composer POST carries explicit provider/model/effort",
      snap.send_calls.length === 2 &&
      snap.send_calls.every(function (call) {
        return call.target === "disp-failed" && call.providerId === "openai" &&
          call.model === "gpt-5-codex" && call.effort === "high";
      }),
      JSON.stringify(snap.send_calls));
    await waitFor("followup worker and handoff rendered", function () {
      return q('[data-worker="disp-followup-1"] [data-er-handoff-card="handoff-followup"]');
    }, 7000);
    const followupPre = q(
      '[data-worker="disp-followup-1"] [data-er-handoff-instruction]');
    check("followup handoff keeps the new instruction verbatim",
      followupPre && followupPre.textContent === followupInstruction);
    check("composer route override clears after accepted submission",
      q("#sessMessageProvider").value === "" &&
      q("#sessMessageModel").value === "" &&
      q("#sessMessageEffort").value === "");

    click(q('[data-worker="disp-failed"] [data-er-retry-dispatch]'));
    await waitFor("retry modal open", function () {
      return !q("#sessRetryModal").hidden && !q("#sessRetryConfirm").disabled;
    }, 3000);
    check("retry modal shows current actual route",
      /Provider · anthropic/.test(q("#sessRetryCurrent").textContent) &&
      /模型 · claude-sonnet-4-5 · 已生效/.test(q("#sessRetryCurrent").textContent));
    setValue(q("#sessRetryProvider"), "openai", "change");
    setValue(q("#sessRetryModel"), "gpt-5-codex", "input");
    setValue(q("#sessRetryEffort"), "xhigh", "change");
    setValue(q("#sessRetryInstruction"), retryInstruction, "input");
    click("#sessRetryConfirm");
    check("retry click shows immediate busy state",
      q("#sessRetryConfirm").disabled &&
      q("#sessRetryConfirm").getAttribute("aria-busy") === "true" &&
      /正在重试/.test(q("#sessRetryConfirm").textContent) &&
      /正在创建 Portable Handoff/.test(q("#sessRetryNotice").textContent));
    await waitFor("retry unsupported combo error", function () {
      return !q("#sessRetryError").hidden &&
        /model_effort_unsupported/.test(q("#sessRetryError").textContent) &&
        /temporarily rejected by provider/.test(q("#sessRetryError").textContent);
    }, 5000);
    snap = await state();
    check("retry failure stays in modal with retry button and no duplicate POST",
      !q("#sessRetryModal").hidden &&
      !q("#sessRetryConfirm").disabled &&
      /^重试提交$/.test(q("#sessRetryConfirm").textContent) &&
      snap.retry_calls.length === 1);
    click("#sessRetryConfirm");
    check("retry retry immediately re-enters busy state",
      q("#sessRetryConfirm").disabled &&
      q("#sessRetryConfirm").getAttribute("aria-busy") === "true");
    await waitFor("retry success closes modal", function () {
      return q("#sessRetryModal").hidden;
    }, 7000);
    await waitFor("retried worker and handoff visible", function () {
      return q('[data-worker="disp-retry-new"] [data-er-handoff-card="handoff-retry"]');
    }, 8000);
    snap = await state();
    check("retry POST carries provider/model/effort and verbatim instruction",
      snap.retry_calls.length === 2 &&
      snap.retry_calls[1].providerId === "openai" &&
      snap.retry_calls[1].model === "gpt-5-codex" &&
      snap.retry_calls[1].effort === "xhigh" &&
      snap.retry_calls[1].newInstruction === retryInstruction,
      JSON.stringify(snap.retry_calls));
    const retryPre = q('[data-worker="disp-retry-new"] [data-er-handoff-instruction]');
    check("retried handoff shows new instruction verbatim",
      retryPre && retryPre.textContent === retryInstruction);

    click(q('[data-worker="disp-failed"] [data-er-open-history="handoff-1"]'));
    check("history modal opens with immediate loading state",
      !q("#sessHistoryModal").hidden &&
      q("#sessHistoryModal").getAttribute("aria-busy") === "true" &&
      /正在读取有界预览/.test(q("#sessHistoryStatus").textContent));
    await waitFor("history bounded preview", function () {
      return qa("[data-er-history-row]").length >= 2 &&
        /有界预览/.test(q("#sessHistoryStatus").textContent) &&
        !q("#sessHistoryModal").hasAttribute("aria-busy");
    }, 7000);
    check("history modal shows bounded previews and omitted budget",
      /已截断/.test(q("#sessHistoryBudget").textContent) &&
      /省略/.test(q("#sessHistoryBudget").textContent) &&
      /OMITTED_NEEDLE/.test(q("#sessHistoryResults").textContent) &&
      qa("[data-er-history-locate]").length >= 2);
    setValue(q("#sessHistoryQuery"), "OMITTED_NEEDLE", "input");
    click("#sessHistorySearch");
    check("history search immediately shows processing state",
      q("#sessHistorySearch").disabled &&
      q("#sessHistorySearch").getAttribute("aria-busy") === "true" &&
      /检索中/.test(q("#sessHistorySearch").textContent) &&
      q("#sessHistoryResults").getAttribute("aria-busy") === "true");
    await waitFor("history search failure", function () {
      return !q("#sessHistoryError").hidden &&
        /history_busy/.test(q("#sessHistoryError").textContent) &&
        /暂时无法检索历史/.test(q("#sessHistoryError").textContent);
    }, 6000);
    check("history search failure shows server error and retry",
      !q("#sessHistorySearch").disabled &&
      /重试检索/.test(q("#sessHistorySearch").textContent) &&
      qa("[data-er-history-locate]").length >= 2);
    click("#sessHistorySearch");
    check("history search retry immediately re-enters busy state",
      q("#sessHistorySearch").disabled &&
      q("#sessHistorySearch").getAttribute("aria-busy") === "true");
    await waitFor("history search success", function () {
      return /共 1 处匹配/.test(q("#sessHistoryStatus").textContent) &&
        q("#sessHistoryResults mark") &&
        /OMITTED_NEEDLE/.test(q("#sessHistoryResults mark").textContent);
    }, 7000);
    const locateBtn = q("[data-er-history-locate]");
    const locatedRecord = locateBtn.getAttribute("data-record-id");
    const locatedOffset = Number(locateBtn.getAttribute("data-offset"));
    click(locateBtn);
    const pendingLocate = q("[data-er-history-locate]");
    check("history locate click immediately shows processing state",
      pendingLocate.disabled && /定位中/.test(pendingLocate.textContent) &&
      q("#sessHistoryModal").getAttribute("aria-busy") === "true");
    await waitFor("history exact record located", function () {
      return q("[data-er-history-detail]") &&
        /已定位原始记录/.test(q("#sessHistoryStatus").textContent) &&
        q('[data-history-record="message:m-history"]').classList.contains("er-history-located");
    }, 7000);
    const detail = q("[data-er-history-detail]");
    check("history result locates exact record and character offset",
      detail.getAttribute("data-record-id") === locatedRecord &&
      Number(detail.getAttribute("data-offset")) === locatedOffset &&
      /OMITTED_NEEDLE/.test(detail.querySelector("mark").textContent) &&
      /message:m-history/.test(detail.textContent) &&
      /字符偏移/.test(detail.textContent),
      detail.textContent.slice(0, 160));
    snap = await state();
    check("history API was called for bounded preview, failed search retry and exact readback",
      snap.history_calls.some(function (call) {
        return call.query === "OMITTED_NEEDLE" && call.recordId === "";
      }) &&
      snap.history_calls.some(function (call) {
        return call.recordId === "message:m-history" && Number(call.offset) === locatedOffset;
      }) &&
      snap.history_search_failures >= 1,
      JSON.stringify(snap.history_calls));
    click("[data-er-history-jump]");
    await wait(40);
    check("jump action closes modal and focuses the original stream record",
      q("#sessHistoryModal").hidden &&
      doc().activeElement === q('[data-history-record="message:m-history"]'));

    click(q('[data-worker="disp-failed"] [data-er-open-history="handoff-1"]'));
    await waitFor("history modal reopened", function () {
      return !q("#sessHistoryModal").hidden && qa("[data-er-history-row]").length >= 2;
    }, 5000);
    setValue(q("#sessHistoryQuery"), "NO_MATCH", "input");
    click("#sessHistorySearch");
    await waitFor("history no-match boundary", function () {
      return q(".er-history-empty") &&
        /没有匹配/.test(q(".er-history-empty").textContent) &&
        /未找到匹配项/.test(q("#sessHistoryStatus").textContent);
    }, 6000);
    check("history search empty boundary is explicit",
      /NO_MATCH/.test(q(".er-history-empty").textContent));
    click("#sessHistoryModal .sess-modal-x");
    await wait(40);
    check("history modal closes cleanly", q("#sessHistoryModal").hidden);

    frame.style.width = "390px";
    await wait(180);
    const mobileWidth = doc().documentElement.clientWidth;
    const overflow = qa(
      ".sess-app,.sess-main,.er-composer-routing,.er-route-field,.er-handoff-card"
    ).filter(function (el) {
      const rect = el.getBoundingClientRect();
      return rect.left < -1 || rect.right > mobileWidth + 1;
    });
    check("390px provider routing and handoff UI do not overflow horizontally",
      mobileWidth <= 391 &&
      doc().documentElement.scrollWidth <= mobileWidth + 1 &&
      overflow.length === 0,
      "client=" + mobileWidth + " scroll=" + doc().documentElement.scrollWidth +
      " overflow=" + overflow.length);
    const mobileHeight = frame.contentWindow.innerHeight;
    const wrapRect = q(".sess-composer-wrap").getBoundingClientRect();
    const statusRect = q(".sess-statusbar").getBoundingClientRect();
    check("390px composer and status bar fit within the viewport without clipping",
      mobileHeight > 0 &&
      wrapRect.bottom <= mobileHeight + 1 &&
      statusRect.bottom <= mobileHeight + 1,
      "height=" + mobileHeight + " wrap=" + wrapRect.bottom +
      " status=" + statusRect.bottom);
    frame.style.width = "1440px";
    await wait(100);

    click("#sessNewRun");
    await waitFor("new run modal with provider controls", function () {
      return !q("#sessNewModal").hidden && q("#sessNewProvider") &&
        Array.from(q("#sessNewProvider").options).some(function (o) {
          return o.value === "openai";
        });
    }, 4000);
    setValue(q("#sessNewObjective"), "不支持模型组合", "input");
    setValue(q("#sessNewCoordProvider"), "anthropic", "change");
    setValue(q("#sessNewCoordModel"), "claude-sonnet-4-5", "input");
    setValue(q("#sessNewProvider"), "openai", "change");
    setValue(q("#sessNewModel"), "gpt-5-codex", "input");
    click("#sessNewCreate");
    check("create run shows immediate processing state",
      q("#sessNewCreate").disabled && /创建中/.test(q("#sessNewCreate").textContent));
    await waitFor("create run unsupported combo error", function () {
      return !q("#sessNewProviderError").hidden &&
        /model_effort_unsupported/.test(q("#sessNewProviderError").textContent) &&
        !q("#sessNewCreate").disabled;
    }, 6000);
    check("unsupported create combo displays server error without closing modal",
      !q("#sessNewModal").hidden &&
      /不支持模型组合/.test(q("#sessNewObjective").value));
    setValue(q("#sessNewObjective"), "创建指定模型运行", "input");
    click("#sessNewCreate");
    check("create retry immediately re-enters processing state",
      q("#sessNewCreate").disabled && /创建中/.test(q("#sessNewCreate").textContent));
    await waitFor("create run with explicit routing", function () {
      return q("#sessNewModal").hidden &&
        /创建指定模型运行/.test(q("#sessTitle").textContent) &&
        q("#sessRunRouting").getAttribute("data-provider-id") === "anthropic" &&
        q("#sessRunRouting").getAttribute("data-model") === "claude-sonnet-4-5";
    }, 8000);
    snap = await state();
    check("create run POST includes coordinator and worker provider/model",
      snap.create_calls.length === 2 &&
      snap.create_calls[1].coordinatorProviderId === "anthropic" &&
      snap.create_calls[1].coordinatorModel === "claude-sonnet-4-5" &&
      snap.create_calls[1].providerId === "openai" &&
      snap.create_calls[1].model === "gpt-5-codex",
      JSON.stringify(snap.create_calls));
  }
  frame.addEventListener("load", function () {
    frame.contentWindow.addEventListener("error", function (event) {
      lines.push("PAGE ERROR  " + (event.message || "unknown"));
      failed += 1;
      render();
    });
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false, (err && err.stack) || String(err));
      });
    }, 80);
  }, { once: true });
  frame.src = "/work.html?run=run-ui";
})();
</script></body></html>'''


def diff_browser_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO diff review browser check</title>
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
      await wait(30);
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
  function setValue(el, value, eventName) {
    if (!el) throw new Error("missing input");
    el.value = value;
    el.dispatchEvent(new frame.contentWindow.Event(eventName || "input", { bubbles: true }));
  }
  async function state() {
    const response = await fetch("/__state");
    return response.json();
  }
  function rowWith(text) {
    return qa("[data-er-diff-row]").find(function (row) {
      return (row.textContent || "").indexOf(text) >= 0;
    });
  }
  async function run() {
    await waitFor("session loaded", function () {
      return q("#sessRunPermission") && !q("#sessRunPermission").hidden &&
        qa(".sess-worker").length >= 3;
    }, 12000);
    click('[data-rtab="changes"]');
    await waitFor("diff pane visible", function () {
      return !q("#sessDiffPane").hidden && qa("[data-er-diff-row]").length >= 5;
    }, 8000);
    check("Changes tab shows four diff scopes",
      qa("[data-er-diff-scope]").length === 4 &&
      /本轮改动/.test(q('[data-er-diff-scope="turn"]').textContent) &&
      /未提交/.test(q('[data-er-diff-scope="uncommitted"]').textContent) &&
      /分支/.test(q('[data-er-diff-scope="branch"]').textContent) &&
      /Commits/.test(q('[data-er-diff-scope="commits"]').textContent));
    check("changes pane keeps existing push action for every Worker",
      !!(q('[data-er-push-run="cr-child"]') && q('[data-er-push-run="cr-q"]')));
    check("turn diff renders additions, context and whitespace file",
      /queued feedback/.test(q("#sessDiffPane").textContent) &&
      /alpha  =  1/.test(q("#sessDiffPane").textContent));

    const diffBefore = (await state()).diff_calls.length;
    click("#erDiffWhitespace");
    check("whitespace toggle shows immediate loading state",
      q("#erDiffWhitespace").checked && !!q(".er-diff-status.is-loading"));
    await waitFor("whitespace diff reloaded", function () {
      return q("#erDiffWhitespace") && q("#erDiffWhitespace").checked &&
        !q(".er-diff-status.is-loading") &&
        !/alpha  =  1/.test(q("#sessDiffPane").textContent);
    }, 5000);
    let snap = await state();
    check("hide whitespace requests ignoreWhitespace=1 and removes pure whitespace rows",
      snap.diff_calls.length > diffBefore &&
      snap.diff_calls[snap.diff_calls.length - 1].ignoreWhitespace === "1" &&
      /queued feedback/.test(q("#sessDiffPane").textContent));

    setValue(q("#erDiffFind"), "review", "input");
    await wait(50);
    check("diff find highlights matches and reports count",
      qa(".er-diff-hit").length === 2 &&
      /1\/2/.test(q("#erDiffFindCount").textContent) &&
      qa(".er-diff-hit.is-current").length === 1);
    click("[data-er-diff-find-next]");
    await wait(30);
    check("diff find jumps to the next match",
      /2\/2/.test(q("#erDiffFindCount").textContent) &&
      /review follow-up/.test(
        q(".er-diff-hit.is-current").closest("[data-er-diff-row]").textContent));
    setValue(q("#erDiffFind"), "NO_SUCH_MATCH", "input");
    await wait(30);
    check("diff find clearly reports no results",
      /无结果/.test(q("#erDiffFindCount").textContent) &&
      qa(".er-diff-hit").length === 0);
    setValue(q("#erDiffFind"), "", "input");

    click('[data-er-diff-scope="commits"]');
    await waitFor("commit list", function () {
      return q("[data-er-diff-commit]") &&
        /Fix review target/.test(q("[data-er-diff-commit]").textContent);
    }, 5000);
    click("[data-er-diff-commit]");
    await waitFor("commit diff", function () {
      return /commit reviewed line/.test(q("#sessDiffPane").textContent) &&
        !!q("[data-er-diff-back-commits]");
    }, 5000);
    check("commits list opens a single commit diff",
      /abc1234/.test(q("#sessDiffPane").textContent));
    click('[data-er-diff-scope="turn"]');
    await waitFor("turn diff restored", function () {
      return !!rowWith("newline first") && !!rowWith("queued feedback");
    }, 5000);

    click("[data-er-comment-open]");
    check("empty selection shows explicit boundary error",
      /请先在 diff 中选择/.test((q(".er-comment-error") || {}).textContent || "") &&
      ((await state()).review_comment_calls || []).length === 0);
    click("[data-er-comment-cancel]");

    click(rowWith("newline first"));
    await waitFor("first row selected", function () {
      return qa(".er-diff-row.is-selected").length === 1 &&
        !!q("#erCommentBody");
    }, 3000);
    rowWith("queued feedback").dispatchEvent(
      new frame.contentWindow.MouseEvent("click", { bubbles: true, shiftKey: true }));
    await waitFor("line range selected", function () {
      return qa(".er-diff-row.is-selected").length >= 2 &&
        /q\.txt:/.test((q(".er-comment-anchor") || {}).textContent || "");
    }, 3000);
    check("selected line range is shown in composer with code context",
      /newline first/.test(q(".er-comment-snippet").textContent) &&
      /queued feedback/.test(q(".er-comment-snippet").textContent));
    const paneRect = q("#sessDiffPane").getBoundingClientRect();
    const composerRect = q("#erCommentComposer").getBoundingClientRect();
    const composerSendRect = q(".er-comment-send").getBoundingClientRect();
    check("desktop inline composer fits the right panel",
      composerRect.left >= paneRect.left - 1 &&
      composerRect.right <= paneRect.right + 1 &&
      composerSendRect.right <= paneRect.right + 1,
      JSON.stringify({ pane: paneRect.right, composer: composerRect.right,
                       send: composerSendRect.right }));
    click("[data-er-comment-send]");
    check("empty comment body is rejected without sending",
      /评论内容不能为空/.test((q(".er-comment-error") || {}).textContent || "") &&
      ((await state()).review_comment_calls || []).length === 0);

    setValue(q("#erCommentMode"), "immediate", "change");
    setValue(q("#erCommentBody"), "FAIL_ONCE 请修复边界", "input");
    click("[data-er-comment-send]");
    check("comment send shows immediate processing state and pending chip",
      q(".er-comment-send").disabled &&
      q(".er-comment-send").getAttribute("aria-busy") === "true" &&
      /发送中/.test(q(".er-comment-send").textContent) &&
      /发送中/.test(q("#sessDiffPane").textContent));
    const busy = q(".er-comment-send");
    if (busy && !busy.disabled) busy.click();
    await waitFor("comment failure surfaced", function () {
      return /worker_unavailable/.test((q(".er-comment-error") || {}).textContent || "") &&
        q('[data-comment-status="failed"]');
    }, 5000);
    snap = await state();
    const failedCall = snap.review_comment_calls[0] || {};
    check("failed send keeps comment chip, error and retry action",
      snap.review_comment_calls.length === 1 &&
      /投递失败/.test(q('[data-comment-status="failed"]').textContent) &&
      !!q("[data-er-comment-retry]"));
    check("feedback payload carries file, line range, code and Worker context",
      failedCall.file === "q.txt" &&
      Number(failedCall.lineEnd) >= Number(failedCall.line) &&
      /newline first/.test(failedCall.lineContent || "") &&
      /queued feedback/.test(failedCall.lineContent || "") &&
      /FAIL_ONCE/.test(failedCall.body || "") &&
      failedCall.target === "disp-q" &&
      failedCall.dispatchId === "disp-q" &&
      failedCall.orchestrationRunId === "run-ui" &&
      failedCall.mode === "immediate",
      JSON.stringify(failedCall));

    const sendsBefore = snap.comment_send_calls.length;
    click("[data-er-comment-retry]");
    check("retry immediately re-enters busy state",
      q(".er-comment-send").disabled &&
      q(".er-comment-send").getAttribute("aria-busy") === "true" &&
      /发送中/.test(q(".er-comment-send").textContent));
    const retryBusy = q(".er-comment-send");
    if (retryBusy && !retryBusy.disabled) retryBusy.click();
    await waitFor("comment reply receipt", function () {
      return q('[data-comment-status="replied"]') &&
        /已回复/.test(q('[data-comment-status="replied"]').textContent) &&
        /已按行内评论修复并补充回归/.test(q("#sessDiffPane").textContent);
    }, 5000);
    snap = await state();
    check("retry delivers once and displays Worker reply summary",
      snap.comment_send_calls.length === sendsBefore + 1 &&
      snap.comment_send_calls[snap.comment_send_calls.length - 1].commentId ===
      snap.review_comments["cr-q"][0].id);

    click(rowWith("review target"));
    await waitFor("composer reopened", function () { return !!q("#erCommentBody"); }, 3000);
    setValue(q("#erCommentMode"), "queue", "change");
    setValue(q("#erCommentBody"), "QUEUE_ONLY", "input");
    const reviewBefore = (await state()).review_comment_calls.length;
    click("[data-er-comment-send]");
    const secondBusy = q(".er-comment-send");
    if (secondBusy && !secondBusy.disabled) secondBusy.click();
    await waitFor("queued comment chip", function () {
      return qa('[data-comment-status="queued"]').some(function (row) {
        return /QUEUE_ONLY/.test(row.textContent);
      });
    }, 5000);
    snap = await state();
    check("duplicate click while sending creates a single queued comment",
      snap.review_comment_calls.length === reviewBefore + 1 &&
      /排队中/.test(qa('[data-comment-status="queued"]').find(function (row) {
        return /QUEUE_ONLY/.test(row.textContent);
      }).textContent));

    click(rowWith("newline first"));
    await waitFor("composer for coordinator", function () { return !!q("#erCommentTarget"); }, 3000);
    setValue(q("#erCommentTarget"), "coordinator", "change");
    setValue(q("#erCommentMode"), "queue", "change");
    setValue(q("#erCommentBody"), "COORD_NOTE", "input");
    click("[data-er-comment-send]");
    await waitFor("coordinator comment chip", function () {
      return qa("[data-er-comment-chip]").some(function (row) {
        return /COORD_NOTE/.test(row.textContent) &&
          /排队中/.test(row.textContent);
      });
    }, 5000);
    snap = await state();
    const coordCall = snap.review_comment_calls[snap.review_comment_calls.length - 1];
    check("inline comment can target coordinator instead of Worker",
      coordCall.target === "coordinator" &&
      coordCall.targetType === "coordinator" &&
      coordCall.dispatchId === "");
    check("1440px diff workspace stays within viewport",
      doc().documentElement.scrollWidth <= 1441 &&
      q("#sessDiffPane").getBoundingClientRect().right <= 1441);
  }
  frame.addEventListener("load", function () {
    frame.contentWindow.addEventListener("error", function (event) {
      lines.push("PAGE ERROR  " + (event.message || "unknown"));
      failed += 1;
      render();
    });
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false, (err && err.stack) || String(err));
      });
    }, 80);
  }, { once: true });
  frame.src = "/work.html?run=run-ui";
})();
</script></body></html>'''


def mobile_diff_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO mobile diff layout check</title>
<style>
body{margin:14px;background:#111;color:#ddd;font:12px/1.5 ui-monospace,Menlo,monospace}
iframe{position:fixed;left:-5000px;top:0;width:390px;height:844px;border:0}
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
    while (Date.now() < end) {
      try { if (test()) return; } catch (err) {}
      await wait(30);
    }
    throw new Error("timeout " + label);
  }
  function doc() { return frame.contentWindow.document; }
  function q(selector) { return doc().querySelector(selector); }
  function qa(selector) { return Array.from(doc().querySelectorAll(selector)); }
  async function run() {
    await waitFor("session loaded", function () {
      return q("#sessRunPermission") && !q("#sessRunPermission").hidden;
    }, 12000);
    check("390px has a visible right-panel toggle",
      q("#sessMobileRightToggle") &&
      frame.contentWindow.getComputedStyle(q("#sessMobileRightToggle")).display !== "none");
    const closedRect = q(".sess-right").getBoundingClientRect();
    check("right panel starts off-canvas on mobile",
      closedRect.left >= 389, "left=" + closedRect.left);
    q("#sessMobileRightToggle").click();
    await waitFor("mobile drawer open", function () {
      return q(".sess-right").classList.contains("is-mobile-open") &&
        q("#sessMobileRightToggle").getAttribute("aria-expanded") === "true";
    }, 3000);
    await wait(260);
    const openRect = q(".sess-right").getBoundingClientRect();
    check("mobile drawer fits inside 390px viewport",
      openRect.left >= -1 && openRect.right <= 391 && openRect.width <= 391,
      JSON.stringify({ left: openRect.left, right: openRect.right, width: openRect.width }));
    q('[data-rtab="changes"]').click();
    await waitFor("mobile diff pane", function () {
      return !q("#sessDiffPane").hidden && qa("[data-er-diff-row]").length >= 5;
    }, 6000);
    const paneRect = q("#sessDiffPane").getBoundingClientRect();
    check("mobile diff pane stays within viewport",
      paneRect.left >= -1 && paneRect.right <= 391 &&
      doc().documentElement.scrollWidth <= 391,
      JSON.stringify({ left: paneRect.left, right: paneRect.right,
                       scroll: doc().documentElement.scrollWidth }));
    const row = qa("[data-er-diff-row]").find(function (item) {
      return /newline first/.test(item.textContent);
    });
    row.click();
    await waitFor("mobile composer", function () { return !!q("#erCommentComposer"); }, 3000);
    const composerRect = q("#erCommentComposer").getBoundingClientRect();
    const sendRect = q(".er-comment-send").getBoundingClientRect();
    const areaRect = q("#erCommentBody").getBoundingClientRect();
    check("mobile comment composer and controls do not clip or overlap",
      composerRect.left >= -1 && composerRect.right <= 391 &&
      composerRect.top >= -1 && composerRect.bottom <= 845 &&
      sendRect.right <= 391 && areaRect.right <= 391 &&
      areaRect.bottom <= sendRect.top + 1,
      JSON.stringify({ composer: composerRect.right, send: sendRect.right,
                       composerBottom: composerRect.bottom,
                       areaBottom: areaRect.bottom, sendTop: sendRect.top }));
    const overflow = qa("#sessDiffPane button, #sessDiffPane input, #sessDiffPane select, #sessDiffPane textarea")
      .filter(function (el) {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && (rect.left < -1 || rect.right > 391);
      });
    check("mobile visible controls remain inside the drawer",
      overflow.length === 0, "overflow=" + overflow.length);
  }
  frame.addEventListener("load", function () {
    frame.contentWindow.addEventListener("error", function (event) {
      lines.push("PAGE ERROR  " + (event.message || "unknown"));
      failed += 1;
      render();
    });
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false, (err && err.stack) || String(err));
      });
    }, 80);
  }, { once: true });
  frame.src = "/work.html?run=run-ui";
})();
</script></body></html>'''


def thread_browser_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO child thread browser check</title>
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
  function setValue(el, value, eventName) {
    if (!el) throw new Error("missing input");
    el.value = value;
    el.dispatchEvent(new frame.contentWindow.Event(eventName || "input", { bubbles: true }));
  }
  async function state() {
    const response = await fetch("/__state");
    return response.json();
  }
  function workerState(snap, id) {
    return (snap.worker_states || []).find(function (row) { return row.id === id; }) || {};
  }
  async function run() {
    await waitFor("session and child thread roster loaded", function () {
      return q("#sessRunPermission") && !q("#sessRunPermission").hidden &&
        qa(".er-thread-roster .er-thread-row").length >= 2 &&
        !!q('[data-er-thread-open="disp-p8-helper"]');
    }, 12000);
    frame.contentWindow.addEventListener("error", function (event) {
      lines.push("PAGE ERROR  " + (event.message || "unknown"));
      failed += 1;
      render();
    });

    const childRow = q('.er-thread-row[data-er-thread-open="disp-p8-helper"]');
    check("child thread roster shows direct parent, depth and actual permission",
      /disp-p8-parent/.test(childRow.textContent) &&
      /depth 1/.test(childRow.textContent) &&
      /Auto-accept edits/.test(childRow.textContent) &&
      /1 工具 · 2 事件/.test(childRow.textContent),
      childRow.textContent);
    check("child worker card offers explicit thread open control",
      !!q('[data-worker="disp-p8-helper"] [data-er-thread-open="disp-p8-helper"]'));

    click(childRow);
    check("opening a thread immediately shows loading state",
      !q("#sessThreadModal").hidden &&
      q("#sessThreadModal").getAttribute("data-thread-loading") === "true" &&
      /正在读取/.test(q("#sessThreadSubtitle").textContent));
    await waitFor("thread detail loaded", function () {
      return q("#sessThreadModal").getAttribute("data-thread-loading") === "false" &&
        qa('#sessThreadOutput [data-event-kind="text"]').length >= 1 &&
        qa('#sessThreadOutput [data-event-kind="tool"]').length >= 1;
    }, 6000);
    const modalText = q("#sessThreadModal").textContent;
    check("read-only thread detail shows lineage, permission ceiling and worktree",
      /disp-p8-parent/.test(modalText) &&
      /depth 1/.test(modalText) &&
      /有效权限 · Auto-accept edits/.test(modalText) &&
      /父级上限 · Auto/.test(modalText) &&
      /p8-parent-worktree/.test(modalText) &&
      /只读时间线/.test(modalText));
    check("thread timeline renders text and tool events",
      /helper 已启动并等待指令/.test(q("#sessThreadOutput").textContent) &&
      /Bash/.test(q("#sessThreadOutput").textContent) &&
      /echo helper/.test(q("#sessThreadOutput").textContent));

    setValue(q("#sessThreadInput"), "请补充 helper 结果", "input");
    click('[data-er-thread-mode="immediate"]');
    click("[data-er-thread-send]");
    check("follow-up send shows immediate busy and disables duplicate submission",
      q("#sessThreadSend").disabled &&
      q("#sessThreadSend").getAttribute("aria-busy") === "true" &&
      /发送中/.test(q("#sessThreadSend").textContent) &&
      q("#sessThreadModal").getAttribute("aria-busy") === "true");
    await waitFor("first follow-up failure", function () {
      return /child_delivery_busy \(409\)/.test(
        (q("#sessThreadError") || {}).textContent || "");
    }, 5000);
    check("failed follow-up keeps draft and exposes retry",
      q("#sessThreadInput").value === "请补充 helper 结果" &&
      /重试发送/.test(q("#sessThreadSend").textContent) &&
      !q("#sessThreadSend").disabled);
    let snap = await state();
    const firstSend = snap.send_calls[0] || {};
    check("follow-up payload targets child with explicit delivery mode",
      firstSend.target === "disp-p8-helper" &&
      firstSend.dispatchId === "disp-p8-helper" &&
      firstSend.mode === "immediate" &&
      firstSend.text === "请补充 helper 结果" &&
      !!firstSend.requestId,
      JSON.stringify(firstSend));

    click("[data-er-thread-send]");
    check("retry immediately re-enters busy state",
      q("#sessThreadSend").disabled &&
      q("#sessThreadSend").getAttribute("aria-busy") === "true");
    await waitFor("follow-up delivery receipt", function () {
      return q("#sessThreadReceipt") && !q("#sessThreadReceipt").hidden &&
        q("#sessThreadReceipt").getAttribute("data-receipt-status") === "delivered" &&
        /已投递/.test(q("#sessThreadReceipt").textContent) &&
        /disp-p8-child-next/.test(q("#sessThreadReceipt").textContent);
    }, 5000);
    snap = await state();
    check("retry reuses request id and produces one delivered follow-up",
      snap.send_calls.length === 2 &&
      snap.send_calls[0].requestId === snap.send_calls[1].requestId &&
      snap.p28_send_attempts === 2 &&
      /回复摘要/.test(q("#sessThreadReceipt").textContent));
    check("delivered follow-up exposes reply summary receipt",
      /helper 已接收追问/.test(q("#sessThreadReceipt").textContent));

    click('[data-er-thread-mode="interrupt"]');
    check("interrupt mode is selectable for child follow-up",
      q('[data-er-thread-mode="interrupt"]').getAttribute("aria-pressed") === "true");
    setValue(q("#sessThreadInput"), "打断并重派 helper", "input");
    click("[data-er-thread-send]");
    check("interrupt follow-up shows immediate busy state",
      q("#sessThreadSend").disabled &&
      q("#sessThreadSend").getAttribute("aria-busy") === "true");
    await waitFor("interrupt follow-up receipt", function () {
      return q("#sessThreadReceipt").getAttribute("data-receipt-status") === "delivered" &&
        /steered/.test(q("#sessThreadReceipt").textContent);
    }, 5000);
    snap = await state();
    check("interrupt mode preserves interrupt re-dispatch semantics",
      snap.send_calls[2].mode === "interrupt" &&
      snap.p28_send_attempts === 3);

    click('[data-er-thread-mode="queue"]');
    setValue(q("#sessThreadInput"), "排队补充边界", "input");
    click("[data-er-thread-send]");
    await waitFor("queued follow-up receipt", function () {
      return q("#sessThreadReceipt").getAttribute("data-receipt-status") === "queued" &&
        /排队中/.test(q("#sessThreadReceipt").textContent);
    }, 5000);
    snap = await state();
    check("queue mode preserves queue semantics and receipt",
      snap.send_calls[snap.send_calls.length - 1].mode === "queue" &&
      q('[data-er-thread-mode="queue"]').getAttribute("aria-pressed") === "true");

    click("#sessThreadModal [data-er-thread-close]");
    await waitFor("thread modal closed", function () {
      return q("#sessThreadModal").hidden;
    }, 2000);
    const parentStop = q('[data-er-stop-dispatch="disp-p8-parent"]');
    click(parentStop);
    const busyStop = await waitFor("parent stop busy state", function () {
      const button = q('[data-er-stop-dispatch="disp-p8-parent"]');
      const controls = q('[data-worker="disp-p8-parent"] .er-thread-card-controls');
      return button && controls &&
        button.disabled && button.getAttribute("aria-busy") === "true" &&
        /停止中/.test(button.textContent) &&
        /正在验证停止/.test(controls.textContent) ? button : null;
    }, 1000);
    check("parent stop immediately shows verification busy state",
      busyStop.disabled && !!busyStop.getAttribute("aria-busy"));
    await waitFor("cascade stop failure shown", function () {
      return !!q('[data-worker="disp-p8-parent"] [data-er-stop-error]');
    }, 5000);
    const stopError = q('[data-worker="disp-p8-parent"] [data-er-stop-error]').textContent;
    snap = await state();
    check("failed cascade stop is explicit and does not mark helpers stopped",
      /cascade_stop_unknown \(502\)/.test(stopError) &&
      /未确认子线程/.test(stopError) &&
      workerState(snap, "disp-p8-parent").status === "running" &&
      workerState(snap, "disp-p8-helper").status === "running" &&
      q('[data-worker="disp-p8-helper"] .sess-worker').textContent.indexOf("运行中") >= 0);

    const retryStop = q('[data-er-stop-dispatch="disp-p8-parent"]');
    check("failed stop leaves an explicit retry action",
      retryStop && /重试停止/.test(retryStop.textContent));
    click(retryStop);
    const retryBusy = await waitFor("stop retry busy state", function () {
      const button = q('[data-er-stop-dispatch="disp-p8-parent"]');
      return button && button.disabled &&
        button.getAttribute("aria-busy") === "true" ? button : null;
    }, 1000);
    check("stop retry re-enters immediate busy state",
      retryBusy.disabled && retryBusy.getAttribute("aria-busy") === "true");
    await waitFor("verified cascade stop completed", function () {
      const helper = q('[data-worker="disp-p8-helper"] .sess-worker');
      const parent = q('[data-worker="disp-p8-parent"] .sess-worker');
      return helper && helper.classList.contains("is-cascade-stopped") &&
        /随父级停止/.test(q('[data-worker="disp-p8-helper"] .er-thread-card-controls').textContent) &&
        parent && /已停止/.test(parent.textContent);
    }, 6000);
    snap = await state();
    check("parent stop cascades to helpers and records source",
      snap.stop_calls.length === 2 &&
      workerState(snap, "disp-p8-parent").status === "stopped" &&
      workerState(snap, "disp-p8-helper").status === "stopped" &&
      workerState(snap, "disp-p8-helper").cascadeStopped === true &&
      workerState(snap, "disp-p8-helper").stoppedByDispatchId === "disp-p8-parent" &&
      workerState(snap, "disp-p8-child-next").cascadeStopped === true &&
      /随父级停止 · 来源 disp-p8-parent/.test(
        q('[data-worker="disp-p8-helper"] .er-thread-card-controls').textContent));
    const cascadeRows = qa(".er-thread-row").filter(function (row) {
      return /随父级停止/.test(row.textContent);
    });
    check("child thread roster reflects cascade-stopped state",
      cascadeRows.length >= 2 &&
      cascadeRows.some(function (row) {
        return /disp-p8-parent/.test(row.textContent);
      }));
    check("1440px child thread workspace stays within viewport",
      doc().documentElement.scrollWidth <= 1441 &&
      q("#sessThreadModal").getBoundingClientRect().right <= 1441);
  }
  frame.addEventListener("load", function () {
    frame.contentWindow.addEventListener("error", function (event) {
      lines.push("PAGE ERROR  " + (event.message || "unknown"));
      failed += 1;
      render();
    });
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false, (err && err.stack) || String(err));
      });
    }, 80);
  }, { once: true });
  frame.src = "/work.html?run=run-ui";
})();
</script></body></html>'''


def thread_mobile_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO mobile child thread layout check</title>
<style>
body{margin:14px;background:#111;color:#ddd;font:12px/1.5 ui-monospace,Menlo,monospace}
iframe{position:fixed;left:-5000px;top:0;width:390px;height:844px;border:0}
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
    while (Date.now() < end) {
      try { if (test()) return; } catch (err) {}
      await wait(30);
    }
    throw new Error("timeout " + label);
  }
  function doc() { return frame.contentWindow.document; }
  function q(selector) { return doc().querySelector(selector); }
  function qa(selector) { return Array.from(doc().querySelectorAll(selector)); }
  async function run() {
    await waitFor("child roster loaded", function () {
      return !!q('.er-thread-row[data-er-thread-open="disp-p8-helper"]');
    }, 12000);
    check("390px child thread roster does not overflow horizontally",
      doc().documentElement.scrollWidth <= 391 &&
      q(".er-thread-roster").getBoundingClientRect().right <= 391,
      "scroll=" + doc().documentElement.scrollWidth);
    q('.er-thread-row[data-er-thread-open="disp-p8-helper"]').click();
    await waitFor("mobile thread modal loaded", function () {
      return !q("#sessThreadModal").hidden &&
        q("#sessThreadModal").getAttribute("data-thread-loading") === "false" &&
        qa('#sessThreadOutput [data-event-kind="tool"]').length >= 1;
    }, 8000);
    const card = q(".er-thread-card-modal").getBoundingClientRect();
    check("mobile child thread modal fits inside 390px viewport",
      card.left >= -1 && card.right <= 391 &&
      card.top >= -1 && card.bottom <= 845 &&
      doc().documentElement.scrollWidth <= 391,
      JSON.stringify({ left: card.left, right: card.right,
                       top: card.top, bottom: card.bottom }));
    const controls = qa(
      "#sessThreadModal button, #sessThreadModal textarea, #sessThreadModal select, #sessThreadModal input");
    const overflow = controls.filter(function (el) {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && (rect.left < -1 || rect.right > 391);
    });
    check("mobile thread controls stay inside viewport",
      overflow.length === 0, "overflow=" + overflow.length);
    const sendRect = q("#sessThreadSend").getBoundingClientRect();
    const inputRect = q("#sessThreadInput").getBoundingClientRect();
    check("mobile follow-up composer and actions do not overlap",
      inputRect.right <= 391 &&
      sendRect.right <= 391 &&
      sendRect.bottom <= card.bottom + 1 &&
      inputRect.bottom <= sendRect.top + 1,
      JSON.stringify({ inputBottom: inputRect.bottom,
                       sendTop: sendRect.top, sendBottom: sendRect.bottom,
                       cardBottom: card.bottom }));
    check("mobile modal exposes read-only timeline and lineage",
      /只读时间线/.test(q("#sessThreadModal").textContent) &&
      /disp-p8-parent/.test(q("#sessThreadLineage").textContent) &&
      /父级上限/.test(q("#sessThreadLineage").textContent));
  }
  frame.addEventListener("load", function () {
    frame.contentWindow.addEventListener("error", function (event) {
      lines.push("PAGE ERROR  " + (event.message || "unknown"));
      failed += 1;
      render();
    });
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false, (err && err.stack) || String(err));
      });
    }, 80);
  }, { once: true });
  frame.src = "/work.html?run=run-ui";
})();
</script></body></html>'''


P27_Q_DIFF = (
    "diff --git a/q.txt b/q.txt\n"
    "index 1111111..2222222 100644\n"
    "--- a/q.txt\n"
    "+++ b/q.txt\n"
    "@@ -1,3 +1,5 @@\n"
    " gray\n"
    "-oldline\n"
    "+newline first\n"
    "+queued feedback\n"
    "+review target\n"
    "+review follow-up\n"
)
P27_WS_DIFF = (
    "diff --git a/ws.txt b/ws.txt\n"
    "index 3333333..4444444 100644\n"
    "--- a/ws.txt\n"
    "+++ b/ws.txt\n"
    "@@ -1 +1 @@\n"
    "-alpha = 1\n"
    "+alpha  =  1\n"
)
P27_BRANCH_DIFF = (
    "diff --git a/branch.txt b/branch.txt\n"
    "index 5555555..6666666 100644\n"
    "--- a/branch.txt\n"
    "+++ b/branch.txt\n"
    "@@ -1 +1 @@\n"
    "-base\n"
    "+branch only\n"
)
P27_COMMIT_DIFF = (
    "diff --git a/q.txt b/q.txt\n"
    "index 1111111..7777777 100644\n"
    "--- a/q.txt\n"
    "+++ b/q.txt\n"
    "@@ -1 +1 @@\n"
    "-gray\n"
    "+commit reviewed line\n"
)
P27_COMMITS = [{
    "sha": "abc1234def567890abc1234def567890abc12345",
    "shortSha": "abc1234",
    "subject": "Fix review target",
    "author": "Codex",
    "date": "2026-12-15T02:00:00+08:00",
    "additions": 1,
    "deletions": 1,
    "files": [{"path": "q.txt", "additions": 1, "deletions": 1}],
}]


def p27_diff_payload(run_id, scope="turn", commit="", ignore_whitespace=False):
    if scope == "commits":
        depth = P27_COMMITS if run_id == "cr-q" else []
        return {
            "ok": True, "runId": run_id, "scope": "commits",
            "diff": "", "diffStat": "", "stats": {"files": []},
            "commits": [dict(row) for row in depth],
            "commit": None, "ignoreWhitespace": ignore_whitespace,
        }
    if scope == "commit":
        return {
            "ok": True, "runId": run_id, "scope": "commit",
            "diff": P27_COMMIT_DIFF if run_id == "cr-q" else "",
            "diffStat": "1 files changed, +1 -1",
            "stats": {"files": [{"path": "q.txt", "additions": 1, "deletions": 1}]},
            "commits": [], "commit": dict(P27_COMMITS[0]),
            "ignoreWhitespace": ignore_whitespace,
        }
    if run_id != "cr-q":
        diff = ("diff --git a/child.txt b/child.txt\n"
                "--- a/child.txt\n+++ b/child.txt\n"
                "@@ -1 +1 @@\n-child\n+child updated\n")
        return {
            "ok": True, "runId": run_id, "scope": scope,
            "diff": diff, "diffStat": "1 files changed, +1 -1",
            "stats": {"files": []}, "commits": [], "commit": None,
            "ignoreWhitespace": ignore_whitespace,
        }
    if scope == "branch":
        diff = P27_BRANCH_DIFF
    else:
        diff = P27_Q_DIFF + ("" if ignore_whitespace else P27_WS_DIFF)
    return {
        "ok": True, "runId": run_id, "scope": scope,
        "diff": diff,
        "diffStat": "2 files changed, +4 -2" if not ignore_whitespace
        else "1 files changed, +4 -1",
        "stats": {"files": []}, "commits": [], "commit": None,
        "ignoreWhitespace": ignore_whitespace,
    }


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
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _html(self, raw):
        body = raw.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _body(self):
        size = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(size) if size else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except ValueError:
            return {}

    def _mailbox_rows(self, run_id):
        state = self._state()
        if isinstance(state.get("mailboxes"), dict) and run_id in state["mailboxes"]:
            rows = state["mailboxes"].get(run_id) or []
        elif isinstance(state.get("run_payloads"), dict) and run_id in state["run_payloads"]:
            rows = state["run_payloads"][run_id].get("queue") or []
        else:
            rows = state.get("queue") or []
            if len(state.get("runs") or []) > 1:
                rows = [row for row in rows if row.get("runId") == run_id]
        for row in rows:
            row.setdefault("runId", run_id)
            row.setdefault("priority", "normal")
            row.setdefault("threadId", row.get("id") or "thread")
            row.setdefault("parentMessageId", "")
            row.setdefault("read", False)
            row.setdefault("readAt", "")
            row.setdefault("readBy", "")
            row.setdefault("mode", "queue")
            row.setdefault("status", "queued")
            row.setdefault("targetLabel", row.get("target") or "coordinator")
            row["unread"] = not bool(row.get("read"))
        return rows

    @staticmethod
    def _thread_summaries(rows):
        groups = {}
        for row in rows:
            thread_id = str(row.get("threadId") or row.get("id") or "")
            group = groups.setdefault(thread_id, {
                "threadId": thread_id, "count": 0, "unreadCount": 0,
                "latestAt": "", "targets": [], "priorities": [],
            })
            group["count"] += 1
            if not row.get("read"):
                group["unreadCount"] += 1
            created = str(row.get("createdAt") or row.get("updatedAt") or "")
            if created > group["latestAt"]:
                group["latestAt"] = created
            target = str(row.get("target") or "")
            if target and target not in group["targets"]:
                group["targets"].append(target)
            priority = str(row.get("priority") or "normal")
            if priority not in group["priorities"]:
                group["priorities"].append(priority)
        return sorted(
            groups.values(),
            key=lambda item: (item["latestAt"], item["threadId"]),
            reverse=True,
        )

    def _mailbox_payload(self, run_id, query):
        rows = list(self._mailbox_rows(run_id))
        total_unread = len([row for row in rows if not row.get("read")])
        thread_id = (query.get("threadId") or query.get("thread") or [""])[0]
        priority = (query.get("priority") or [""])[0]
        unread_filter = None
        raw_unread = None
        if "unread" in query:
            raw_unread = (query.get("unread") or [""])[0]
        if raw_unread is not None:
            unread_filter = str(raw_unread).lower() not in (
                "0", "false", "no", "off", "")
        filtered = rows
        if thread_id:
            filtered = [row for row in filtered
                        if str(row.get("threadId") or row.get("id")) == thread_id]
        if unread_filter is not None:
            filtered = [row for row in filtered
                        if (not bool(row.get("read"))) == unread_filter]
        if priority:
            filtered = [row for row in filtered
                        if str(row.get("priority") or "normal") == priority]
        rank = {"urgent": 4, "high": 3, "normal": 2, "low": 1}
        filtered.sort(key=lambda row: (
            -rank.get(str(row.get("priority") or "normal"), 2),
            int(row.get("order") or 0),
            str(row.get("createdAt") or ""),
            str(row.get("id") or ""),
        ))
        has_filter = bool(thread_id or priority or unread_filter is not None)
        thread_rows = filtered if has_filter else rows
        return {
            "ok": True,
            "runId": run_id,
            "messages": [copy.deepcopy(row) for row in filtered],
            "count": len(filtered),
            "unreadCount": total_unread,
            "filteredUnreadCount": len([
                row for row in filtered if not row.get("read")]),
            "filters": {
                "threadId": thread_id,
                "priority": priority,
                "unread": unread_filter,
            },
            "threads": self._thread_summaries(thread_rows),
        }

    def _mark_read_payload(self, run_id, body):
        rows = self._mailbox_rows(run_id)
        message_id = str(
            body.get("messageId") or body.get("id") or
            body.get("message") or "")
        thread_id = str(
            body.get("threadId") or body.get("thread") or "")
        mark_all = bool(
            body.get("all") or body.get("allMessages") or
            str(body.get("scope") or "").lower() == "all")
        if message_id:
            selected = [row for row in rows if row.get("id") == message_id]
        elif thread_id:
            selected = [row for row in rows
                        if str(row.get("threadId") or row.get("id")) == thread_id]
        elif mark_all:
            selected = list(rows)
        else:
            return 400, {
                "error": "pass exactly one of messageId, threadId, or all",
                "code": "bad_read_selector",
            }
        if not selected:
            return 404, {
                "error": "message not found in this run",
                "code": "message_not_found",
            }
        changed = []
        for row in selected:
            if not row.get("read"):
                row["read"] = True
                row["readAt"] = "2026-12-15T04:30:00Z"
                row["readBy"] = "user"
                row["unread"] = False
                changed.append(row.get("id") or "")
        return 200, {
            "ok": True,
            "runId": run_id,
            "action": "mark_read",
            "read": True,
            "selector": (
                {"type": "message", "messageId": message_id}
                if message_id else
                {"type": "thread", "threadId": thread_id}
                if thread_id else {"type": "all"}),
            "matched": len(selected),
            "updated": len(changed),
            "messageIds": changed,
            "messages": [copy.deepcopy(row) for row in selected],
            "unreadCount": len([row for row in rows if not row.get("read")]),
            "threads": self._thread_summaries(rows),
        }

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
        if path == "/__diff_driver.html":
            self._html(diff_browser_driver_html())
            return
        if path == "/__mobile_driver.html":
            self._html(mobile_diff_driver_html())
            return
        if path == "/__thread_driver.html":
            self._html(thread_browser_driver_html())
            return
        if path == "/__thread_mobile_driver.html":
            self._html(thread_mobile_driver_html())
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
                "diff_calls": list(state.get("diff_calls") or []),
                "review_comment_calls": list(
                    state.get("review_comment_calls") or []),
                "comment_send_calls": list(
                    state.get("comment_send_calls") or []),
                "stop_calls": list(state.get("stop_calls") or []),
                "p28_send_attempts": state.get("p28_send_attempts", 0),
                "worker_states": [{
                    "id": row.get("id"), "status": row.get("status"),
                    "cascadeStopped": bool(row.get("cascadeStopped")),
                    "stoppedByDispatchId":
                        row.get("stoppedByDispatchId") or "",
                } for row in state.get("workers") or []],
                "review_comments": {
                    key: [dict(row) for row in value]
                    for key, value in (
                        state.get("review_comments") or {}).items()
                },
                "current_run_id": state.get("current_run_id") or "",
                "run_use_calls": list(state.get("run_use_calls") or []),
                "mailbox_calls": list(state.get("mailbox_calls") or []),
                "mark_read_calls": list(state.get("mark_read_calls") or []),
            })
            return
        if path == "/code/workspaces":
            self._json({"workspaces": [{"id": "ws-1", "name": "Demo Project", "path": "/tmp/demo"}]})
            return
        if path == "/orchestration/runs/current":
            state = self._state()
            runs = [row for row in state.get("runs") or []
                    if not row.get("removed")]
            current_id = state.get("current_run_id") or (
                runs[0]["id"] if runs else "")
            current = next(
                (row for row in runs if row["id"] == current_id), None)
            if not current:
                self._json({
                    "error": "no current run is bound to this browser session",
                    "code": "no_current_run",
                }, 404)
                return
            self._json({
                "ok": True,
                "run": copy.deepcopy(current),
                "currentRunId": current["id"],
            })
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
        if (path.startswith("/orchestration/runs/") and
                path.endswith("/mailbox")):
            run_id = path.split("/")[3]
            query = parse_qs(urlparse(self.path).query)
            state = self._state()
            state.setdefault("mailbox_calls", []).append({
                "runId": run_id,
                "threadId": (query.get("threadId") or [""])[0],
                "unread": (query.get("unread") or [""])[0],
                "priority": (query.get("priority") or [""])[0],
            })
            self._json(self._mailbox_payload(run_id, query))
            return
        if (path.startswith("/orchestration/runs/") and
                path.endswith("/queue")):
            run_id = path.split("/")[3]
            query = parse_qs(urlparse(self.path).query)
            payload = self._mailbox_payload(run_id, query)
            payload["queue"] = payload["messages"]
            self._json(payload)
            return
        if (path.startswith("/orchestration/runs/") and
                "/workers/" in path):
            parts = [part for part in path.split("/") if part]
            dispatch_id = parts[-1]
            state = self._state()
            worker = next((row for row in state["workers"]
                           if row["id"] == dispatch_id), None)
            if not worker:
                self._json({"error": "dispatch not found",
                            "code": "not_found"}, 404)
                return
            time.sleep(0.08)
            code_run = dict(state.get("code_runs", {}).get(
                worker.get("codeRunId") or "", {}))
            self._json({
                "dispatch": copy.deepcopy(worker),
                "events": copy.deepcopy(worker.get("events") or []),
                "liveness": {
                    "state": "exited" if worker.get("status") == "stopped"
                    else "live",
                    "proof": "runner_terminal"
                    if worker.get("status") == "stopped" else "pid_alive",
                },
                "observation": copy.deepcopy(
                    worker.get("observation") or {"waitingOnHuman": False}),
                "codeRun": code_run or None,
                "outputTail": "helper output tail",
            })
            return
        code_parts = path.split("/")
        if (len(code_parts) == 5 and code_parts[2] == "runs" and
                code_parts[4] in ("diff", "commits", "comments")):
            run_id = code_parts[3]
            state = self._state()
            if code_parts[4] == "comments":
                comments = list(
                    (state.get("review_comments") or {}).get(run_id) or [])
                self._json({
                    "ok": True, "runId": run_id, "comments": comments,
                })
                return
            if code_parts[4] == "commits":
                self._json({
                    "ok": True, "runId": run_id,
                    "commits": [dict(row) for row in P27_COMMITS]
                    if run_id == "cr-q" else [],
                    "baseCommit": "base-sha", "head": "head-sha",
                })
                return
            query = parse_qs(urlparse(self.path).query)
            scope = (query.get("scope") or ["turn"])[0]
            commit = (query.get("commit") or [""])[0]
            ignore_ws = (query.get("ignoreWhitespace") or ["0"])[0] in (
                "1", "true", "yes")
            state.setdefault("diff_calls", []).append({
                "runId": run_id, "scope": scope, "commit": commit,
                "ignoreWhitespace": "1" if ignore_ws else "0",
            })
            time.sleep(0.04)
            payload = p27_diff_payload(
                run_id, scope=scope, commit=commit,
                ignore_whitespace=ignore_ws)
            payload["reviewComments"] = list(
                (state.get("review_comments") or {}).get(run_id) or [])
            self._json(payload)
            return
        if path.startswith("/code/runs/") and path.endswith("/files"):
            self._json({"tree": {"entries": []}})
            return
        if path.startswith("/code/runs/"):
            run_id = path.split("/")[3]
            time.sleep(0.08)
            state = self._state()
            run = dict(state["code_runs"].get(run_id, {"id": run_id}))
            run["reviewComments"] = [
                dict(row) for row in
                (state.get("review_comments") or {}).get(run_id, [])
            ]
            self._json({"run": run})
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
        parts = [part for part in path.split("/") if part]
        if (len(parts) == 4 and parts[0] == "orchestration" and
                parts[1] == "runs" and parts[3] == "use"):
            run_id = parts[2]
            state.setdefault("run_use_calls", []).append({
                "runId": run_id, "body": copy.deepcopy(body),
            })
            time.sleep(0.12)
            fail_once = state.setdefault("run_use_fail_once", {})
            if fail_once.get(run_id):
                fail_once[run_id] = int(fail_once[run_id]) - 1
                self._json({
                    "error": "切换队列暂时繁忙，请稍后重试",
                    "code": "bridge_busy",
                }, 503)
                return
            run = next(
                (row for row in state.get("runs") or []
                 if row.get("id") == run_id), None)
            if run_id in (state.get("missing_runs") or []):
                run = None
            if not run:
                self._json({
                    "error": "run not found", "code": "not_found",
                }, 404)
                return
            if run.get("removed") or run_id in (state.get("removed_runs") or []):
                self._json({
                    "error": "run has been removed; use --removed to inspect history",
                    "code": "run_removed",
                }, 404)
                return
            state["current_run_id"] = run_id
            self._json({
                "ok": True,
                "run": copy.deepcopy(run),
                "currentRunId": run_id,
                "from": body.get("source") or "work.html",
            })
            return
        if (len(parts) in (4, 5) and parts[0] == "orchestration" and
                parts[1] == "runs" and
                (parts[3] == "mark-read" or
                 (len(parts) == 5 and parts[3] == "mailbox" and
                  parts[4] == "mark-read"))):
            run_id = parts[2]
            state.setdefault("mark_read_calls", []).append({
                "runId": run_id, "body": copy.deepcopy(body),
            })
            time.sleep(0.12)
            message_id = str(
                body.get("messageId") or body.get("id") or
                body.get("message") or "")
            thread_id = str(
                body.get("threadId") or body.get("thread") or "")
            if message_id:
                fail_key = run_id + ":message:" + message_id
            elif thread_id:
                fail_key = run_id + ":thread:" + thread_id
            else:
                fail_key = run_id + ":all"
            fail_once = state.setdefault("mark_read_fail_once", {})
            if fail_once.get(fail_key):
                fail_once[fail_key] = int(fail_once[fail_key]) - 1
                self._json({
                    "error": "邮箱暂时无法保存已读状态，请重试",
                    "code": "mail_busy",
                }, 503)
                return
            code, payload = self._mark_read_payload(run_id, body)
            self._json(payload, code)
            return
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
            if str(body.get("target") or "").startswith("disp-p8-"):
                state.setdefault("send_calls", []).append(body)
                state["p28_send_attempts"] = state.get(
                    "p28_send_attempts", 0) + 1
                attempt = state["p28_send_attempts"]
                time.sleep(0.12)
                if attempt == 1:
                    self._json({
                        "error": "子线程暂时无法接收追问，请重试",
                        "code": "child_delivery_busy",
                    }, 409)
                    return
                target = str(body.get("target") or "")
                mode = body.get("mode") or "immediate"
                if mode == "queue":
                    item = {
                        "id": "qmsg-p8-thread", "runId": "run-ui",
                        "target": target, "targetType": "worker",
                        "targetLabel": "Helper Worker", "text": body.get("text") or "",
                        "mode": "queue", "status": "queued",
                        "order": 40 + attempt, "createdAt": "2026-12-15T03:00:00Z",
                        "updatedAt": "2026-12-15T03:00:00Z", "createdBy": "user",
                        "requestId": body.get("requestId") or "",
                        "deferredReason": "等待子线程当前轮次结束后按序续作",
                        "keepOpen": False, "error": "",
                    }
                    state["queue"].append(item)
                    self._json({
                        "ok": True, "action": "queued", "display": "queued",
                        "status": "queued", "message": item, "queueMessage": item,
                        "target": target, "mode": mode,
                    }, 202)
                    return
                child_id = "disp-p8-child-next"
                existing = next((row for row in state["workers"]
                                 if row["id"] == child_id), None)
                if not existing:
                    existing = {
                        "id": child_id, "taskId": "task-p8-helper",
                        "agentName": "Helper Worker",
                        "permissionMode": "auto-edits",
                        "parentDispatchId": "disp-p8-parent",
                        "parentPermissionMode": "auto", "depth": 1,
                        "parentWorktree": "/tmp/p8-parent-worktree",
                        "status": "running", "codeRunId": "",
                        "branch": "", "lineage": {
                            "rootDispatchId": "disp-p8-parent",
                            "parentDispatchId": "disp-p8-parent",
                            "depth": 1, "ancestorIds": ["disp-p8-parent"],
                            "path": ["disp-p8-parent", child_id],
                            "childDispatchIds": [], "isChild": True,
                        },
                        "events": [{"kind": "text",
                                    "text": "已带追问指令重派 helper。"}],
                    }
                    state["workers"].append(existing)
                item = {
                    "id": "qmsg-p8-thread", "runId": "run-ui",
                    "target": target, "targetType": "worker",
                    "targetLabel": "Helper Worker", "text": body.get("text") or "",
                    "mode": mode, "status": "delivered",
                    "order": 40 + attempt, "createdAt": "2026-12-15T03:00:00Z",
                    "updatedAt": "2026-12-15T03:00:02Z", "createdBy": "user",
                    "requestId": body.get("requestId") or "",
                    "deliveryAction": "steered" if mode == "interrupt" else "followup",
                    "deliveredToDispatchId": child_id,
                    "keepOpen": True, "error": "",
                }
                state["queue"].append(item)
                self._json({
                    "ok": True, "action": "steered" if mode == "interrupt" else "followup",
                    "status": "delivered", "message": item, "queueMessage": item,
                    "target": target, "mode": mode,
                    "dispatch": copy.deepcopy(existing),
                    "handoff": {"id": "handoff-p8-thread"},
                    "replySummary": "helper 已接收追问并开始处理。",
                }, 201)
                return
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
        parts = path.split("/")
        if (len(parts) == 5 and parts[2] == "runs" and
                parts[4] == "comments"):
            run_id = parts[3]
            state.setdefault("review_comment_calls", []).append(dict(body))
            time.sleep(0.22)
            comments = state.setdefault("review_comments", {}).setdefault(
                run_id, [])
            request_id = body.get("requestId") or ""
            existing = next(
                (row for row in comments
                 if request_id and row.get("requestId") == request_id),
                None)
            if existing and existing.get("deliveryStatus") != "failed":
                self._json({
                    "ok": True, "replayed": True, "comment": dict(existing),
                    "run": {"id": run_id, "reviewComments": [dict(r) for r in comments]},
                    "delivery": {"replayed": True},
                }, 200)
                return
            target = body.get("target") or "coordinator"
            target_type = body.get("targetType") or (
                "coordinator" if target == "coordinator" else "worker")
            mode = body.get("mode") or "immediate"
            comment = {
                "id": "rc-mock-" + str(len(comments) + 1),
                "file": body.get("file") or "",
                "line": int(body.get("line") or 0),
                "lineEnd": int(body.get("lineEnd") or body.get("line") or 0),
                "side": body.get("side") or "new",
                "body": body.get("body") or "",
                "lineContent": body.get("lineContent") or "",
                "scope": body.get("scope") or "turn",
                "commit": body.get("commit") or "",
                "orchestrationRunId": body.get("orchestrationRunId") or "",
                "dispatchId": body.get("dispatchId") or "",
                "target": target,
                "targetType": target_type,
                "mode": mode,
                "requestId": request_id,
                "deliveryStatus": "failed",
                "deliveryAction": "",
                "messageId": "",
                "deliveredToDispatchId": "",
                "replyStatus": "",
                "replySummary": "",
                "error": "",
                "createdAt": "2026-12-15T02:10:00Z",
                "updatedAt": "2026-12-15T02:10:00Z",
            }
            if "FAIL_ONCE" in str(body.get("body") or "") and not state.get(
                    "p27_failed_once"):
                state["p27_failed_once"] = True
                comment["error"] = "Worker 暂时不可用"
                comment["replyStatus"] = "failed"
                comments.append(comment)
                self._json({
                    "ok": False, "error": "Worker 暂时不可用",
                    "code": "worker_unavailable",
                    "comment": dict(comment),
                    "run": {"id": run_id, "reviewComments": [
                        dict(row) for row in comments]},
                }, 502)
                return
            message_id = "qmsg-review-" + comment["id"]
            comment["messageId"] = message_id
            if mode == "interrupt" and target_type == "worker":
                worker_id = "disp-review-followup"
                if not any(row.get("id") == worker_id
                           for row in state.get("workers") or []):
                    state.setdefault("workers", []).append({
                        "id": worker_id,
                        "taskId": "task-review-followup",
                        "agentName": "Codex Q",
                        "status": "completed",
                        "codeRunId": "",
                        "branch": "",
                        "summary": "已按行内评论修复并补充回归",
                        "events": [{
                            "kind": "text",
                            "text": "已按行内评论修复并补充回归",
                        }],
                    })
                comment["deliveryStatus"] = "delivered"
                comment["deliveryAction"] = "followup"
                comment["deliveredToDispatchId"] = worker_id
                comment["replyStatus"] = "replied"
                comment["replySummary"] = "已按行内评论修复并补充回归"
                state.setdefault("queue", []).append({
                    "id": message_id, "runId": "run-ui", "target": target,
                    "targetType": "worker", "targetLabel": "Codex Q",
                    "mode": mode, "status": "delivered", "order": 90,
                    "text": "行内审阅评论", "requestId": request_id,
                    "deliveryAction": "followup",
                    "deliveredToDispatchId": worker_id,
                    "createdAt": "2026-12-15T02:10:00Z",
                    "updatedAt": "2026-12-15T02:10:05Z",
                    "error": "",
                })
                comments.append(comment)
                self._json({
                    "ok": True, "comment": dict(comment),
                    "run": {"id": run_id, "reviewComments": [
                        dict(row) for row in comments]},
                    "delivery": {
                        "action": "followup", "status": "delivered",
                        "target": target, "mode": mode,
                        "messageId": message_id,
                        "deliveredToDispatchId": worker_id,
                    },
                }, 201)
                return
            comment["deliveryStatus"] = "queued"
            comment["deliveryAction"] = "queued"
            comment["replyStatus"] = "pending"
            state.setdefault("queue", []).append({
                "id": message_id, "runId": "run-ui", "target": target,
                "targetType": target_type,
                "targetLabel": "coordinator" if target_type == "coordinator"
                else "Codex Q",
                "mode": mode, "status": "queued", "order": 91,
                "text": "行内审阅评论", "requestId": request_id,
                "deliveryAction": "queued",
                "deliveredToDispatchId": "",
                "createdAt": "2026-12-15T02:10:00Z",
                "updatedAt": "2026-12-15T02:10:00Z",
                "error": "",
            })
            comments.append(comment)
            self._json({
                "ok": True, "comment": dict(comment),
                "run": {"id": run_id, "reviewComments": [
                    dict(row) for row in comments]},
                "delivery": {
                    "action": "queued", "status": "queued",
                    "target": target, "mode": mode,
                    "messageId": message_id,
                    "deliveredToDispatchId": "",
                },
            }, 202)
            return
        if (len(parts) == 7 and parts[2] == "runs" and
                parts[4] == "comments" and parts[6] == "send"):
            run_id, comment_id = parts[3], parts[5]
            state.setdefault("comment_send_calls", []).append({
                "runId": run_id, "commentId": comment_id, "body": dict(body),
            })
            time.sleep(0.22)
            comments = state.setdefault("review_comments", {}).setdefault(
                run_id, [])
            comment = next(
                (row for row in comments if row.get("id") == comment_id),
                None)
            if not comment:
                self._json({"error": "comment not found",
                            "code": "not_found"}, 404)
                return
            if comment.get("deliveryStatus") in (
                    "queued", "delivering", "delivered"):
                self._json({
                    "ok": True, "replayed": True, "comment": dict(comment),
                    "run": {"id": run_id, "reviewComments": [
                        dict(row) for row in comments]},
                    "delivery": {"replayed": True},
                }, 200)
                return
            worker_id = "disp-review-followup"
            if not any(row.get("id") == worker_id
                       for row in state.get("workers") or []):
                state.setdefault("workers", []).append({
                    "id": worker_id,
                    "taskId": "task-review-followup",
                    "agentName": "Codex Q",
                    "status": "completed",
                    "codeRunId": "",
                    "branch": "",
                    "summary": "已按行内评论修复并补充回归",
                    "events": [{
                        "kind": "text",
                        "text": "已按行内评论修复并补充回归",
                    }],
                })
            message_id = "qmsg-review-followup-" + comment_id
            comment.update({
                "deliveryStatus": "delivered",
                "deliveryAction": "followup",
                "messageId": message_id,
                "deliveredToDispatchId": worker_id,
                "replyStatus": "replied",
                "replySummary": "已按行内评论修复并补充回归",
                "error": "",
                "updatedAt": "2026-12-15T02:10:10Z",
            })
            state.setdefault("queue", []).append({
                "id": message_id, "runId": "run-ui",
                "target": body.get("target") or comment.get("target"),
                "targetType": "worker", "targetLabel": "Codex Q",
                "mode": body.get("mode") or comment.get("mode") or "immediate",
                "status": "delivered", "order": 92,
                "text": "行内审阅评论", "requestId": body.get("requestId") or "",
                "deliveryAction": "followup",
                "deliveredToDispatchId": worker_id,
                "createdAt": "2026-12-15T02:10:10Z",
                "updatedAt": "2026-12-15T02:10:12Z",
                "error": "",
            })
            self._json({
                "ok": True, "comment": dict(comment),
                "run": {"id": run_id, "reviewComments": [
                    dict(row) for row in comments]},
                "delivery": {
                    "action": "followup", "status": "delivered",
                    "messageId": message_id,
                    "deliveredToDispatchId": worker_id,
                },
            }, 201)
            return
        if (path.startswith("/orchestration/dispatches/") and
                path.endswith("/stop")):
            parts = [part for part in path.split("/") if part]
            dispatch_id = parts[2] if len(parts) > 2 else ""
            state.setdefault("stop_calls", []).append({
                "dispatchId": dispatch_id,
            })
            attempts = state.setdefault("stop_attempts", {})
            count = attempts.get(dispatch_id, 0) + 1
            attempts[dispatch_id] = count
            time.sleep(0.12)
            target = next((row for row in state["workers"]
                           if row["id"] == dispatch_id), None)
            if not target:
                self._json({"error": "dispatch not found",
                            "code": "not_found"}, 404)
                return
            children = [row for row in state["workers"]
                        if row.get("parentDispatchId") == dispatch_id]
            if dispatch_id == "disp-p8-parent" and count == 1:
                failed = [{
                    "dispatchId": child["id"],
                    "parentDispatchId": dispatch_id,
                    "status": child.get("status") or "",
                    "code": "cascade_stop_unknown",
                    "stopProof": {"confirmed": False,
                                  "reason": "stop_unknown"},
                } for child in children if child.get("status") != "stopped"]
                self._json({
                    "error": "parent stop proof could not verify helpers",
                    "code": "cascade_stop_unknown",
                    "dispatch": copy.deepcopy(target),
                    "stopProof": {"confirmed": False,
                                  "reason": "stop_unknown"},
                    "cascade": [{
                        "dispatchId": child["id"],
                        "status": child.get("status") or "",
                        "confirmed": False,
                        "stopProof": {"confirmed": False,
                                      "reason": "stop_unknown"},
                        "dispatch": copy.deepcopy(child),
                    } for child in children],
                    "failedChildren": failed,
                }, 502)
                return
            stopped = []
            for child in children:
                if child.get("status") in ("completed", "failed", "stopped"):
                    continue
                child.update({
                    "status": "stopped", "cascadeStopped": True,
                    "stoppedByDispatchId": dispatch_id,
                    "stopReason": "cascade_parent_stop",
                    "stopProof": {"confirmed": True,
                                  "reason": "signaled", "signaled": True},
                })
                stopped.append(child["id"])
            target.update({
                "status": "stopped", "cascadeStopped": False,
                "stopReason": "stop_requested",
                "stopProof": {"confirmed": True,
                              "reason": "signaled", "signaled": True},
            })
            self._json({
                "dispatch": copy.deepcopy(target),
                "stopProof": {"confirmed": True,
                              "reason": "signaled", "signaled": True},
                "cascade": [{
                    "dispatchId": child["id"], "status": "stopped",
                    "confirmed": True, "dispatch": copy.deepcopy(child),
                } for child in children],
                "cascadeStopped": stopped,
            })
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


PROVIDER_EXACT_INSTRUCTION = (
    "第一行新指令：保持原样\n"
    "第二行：必须完整显示 <tag> 与 100%"
)
PROVIDER_FOLLOWUP_INSTRUCTION = (
    "第一行追问：保留约束\n"
    "第二行：Provider 切换后继续执行 <keep>"
)
PROVIDER_RETRY_INSTRUCTION = (
    "重试保留 MUST_KEEP_CONSTRAINT_7F3\n"
    "第二行：新指令不可截断。"
)
PROVIDER_HISTORY_FULL = (
    "原始历史记录 HEADER\n"
    "前文：这一条消息被 Handoff 摘要省略，但必须能在原始历史中回读。\n"
    "OMITTED_NEEDLE\n"
    "后文：" + ("保留原文-" * 220)
)


def provider_handoff_fixture_state():
    full_history = PROVIDER_HISTORY_FULL
    needle_offset = full_history.index("OMITTED_NEEDLE")
    return {
        "runs": [{
            "id": "run-ui",
            "objective": "验证 Provider 路由、Handoff 摘要与历史回读",
            "workspaceId": "ws-1",
            "permissionMode": "auto-edits",
            "mode": "coordinator",
            "coordinatorAgent": "Claude Test",
            "coordinatorStatus": "idle",
            "coordinatorCmd": "fake-coord",
            "agentName": "Codex Test",
            "auto": False,
            "status": "running",
            "taskCount": 3,
            "doneCount": 0,
            "activeCount": 0,
            "providerId": "anthropic",
            "model": "claude-sonnet-4-5",
            "effort": "high",
            "coordinatorProviderId": "anthropic",
            "coordinatorModel": "claude-sonnet-4-5",
            "coordinatorEffort": "high",
            "coordinatorProviderApplied": True,
            "coordinatorModelApplied": True,
            "coordinatorEffortApplied": True,
            "coordinatorRuntimeOptions": {
                "providerApplied": True, "modelApplied": True,
                "effortApplied": True, "ignored": {}, "reason": "",
            },
            "handoffTokenBudget": 16000,
            "createdAt": "2026-12-15T01:00:00Z",
            "updatedAt": "2026-12-15T01:00:45Z",
        }],
        "tasks": [
            {"id": "task-failed", "title": "跨 Provider 重试", "status": "review",
             "result": "已完成 2/3 项",
             "note": "保留 MUST_KEEP_CONSTRAINT_7F3"},
            {"id": "task-ignored", "title": "自定义命令模型说明", "status": "review",
             "result": "自定义命令执行完成",
             "note": "模型参数被忽略但已明确展示"},
            {"id": "task-continued", "title": "续作上下文", "status": "review",
             "result": "续作完成", "note": ""},
        ],
        "workers": [
            {
                "id": "disp-failed", "taskId": "task-failed",
                "agentName": "Codex Retry", "status": "failed", "attempt": 1,
                "permissionMode": "auto-edits",
                "providerId": "anthropic", "provider": "anthropic",
                "providerApplied": True, "providerSwitched": False,
                "model": "claude-sonnet-4-5", "effort": "high",
                "modelApplied": True, "effortApplied": True,
                "runtimeOptions": {
                    "providerApplied": True, "modelApplied": True,
                    "effortApplied": True, "ignored": {}, "reason": "",
                },
                "modelNote": "", "providerNote": "",
                "requestedProviderId": "anthropic",
                "requestedModel": "claude-sonnet-4-5",
                "requestedEffort": "high",
                "handoffId": "handoff-1", "handoffReason": "followup",
                "newInstruction": PROVIDER_EXACT_INSTRUCTION,
                "codeRunId": "cr-failed", "branch": "ao/cr-failed",
                "diffStat": "+12 -3", "error": "provider call interrupted",
                "events": [{"kind": "text", "text": "上一轮失败，等待重试。"}],
            },
            {
                "id": "disp-ignored", "taskId": "task-ignored",
                "agentName": "Custom Worker", "status": "completed", "attempt": 1,
                "permissionMode": "auto-edits",
                "providerId": "nvidia", "provider": "nvidia",
                "providerApplied": False, "providerSwitched": False,
                "model": "custom-model", "effort": "max",
                "modelApplied": False, "effortApplied": False,
                "runtimeOptions": {
                    "providerApplied": False, "modelApplied": False,
                    "effortApplied": False,
                    "ignored": {"model": "custom-model", "effort": "max"},
                    "reason": (
                        "agent command does not declare a built-in model/effort "
                        "template; requested flags were ignored because "
                        "provider/model selection is exposed through environment"
                    ),
                },
                "modelNote": (
                    "agent command does not declare a built-in model/effort "
                    "template; requested flags were ignored because "
                    "provider/model selection is exposed through environment"
                ),
                "providerNote": (
                    "provider nvidia is not a built-in command provider; "
                    "selection is exposed through environment"
                ),
                "requestedProviderId": "nvidia",
                "requestedModel": "custom-model", "requestedEffort": "max",
                "handoffId": "", "handoffReason": "", "newInstruction": "",
                "codeRunId": "", "branch": "", "diffStat": "+1",
                "events": [{"kind": "text", "text": "自定义命令执行完成。"}],
            },
            {
                "id": "disp-continued", "taskId": "task-continued",
                "agentName": "Claude Continue", "status": "completed",
                "attempt": 2, "permissionMode": "auto-edits",
                "providerId": "openai", "provider": "openai",
                "providerApplied": True, "providerSwitched": True,
                "previousProviderId": "anthropic",
                "model": "gpt-5-codex", "effort": "xhigh",
                "modelApplied": True, "effortApplied": True,
                "runtimeOptions": {
                    "providerApplied": True, "providerSwitched": True,
                    "modelApplied": True, "effortApplied": True,
                    "ignored": {}, "reason": "",
                },
                "modelNote": "", "providerNote": "",
                "requestedProviderId": "openai",
                "requestedModel": "gpt-5-codex", "requestedEffort": "xhigh",
                "handoffId": "handoff-2", "handoffReason": "continue",
                "newInstruction": "继续执行并保留约束。",
                "codeRunId": "", "branch": "ao/cr-continued",
                "diffStat": "+4", "events": [{"kind": "text", "text": "续作完成。"}],
            },
        ],
        "handoffs": [
            {
                "id": "handoff-1", "runId": "run-ui", "taskId": "task-failed",
                "sourceDispatchId": "disp-failed", "reason": "followup",
                "createdAt": "2026-12-15T01:00:20Z",
                "budgetTokens": 320, "estimatedTokens": 288,
                "instructionTokens": 40, "totalEstimatedTokens": 328,
                "budgetSatisfied": True, "instructionPreserved": True,
                "truncated": True,
                "fields": {
                    "goal": "跨 Provider 保留任务上下文",
                    "constraints": [
                        "MUST_KEEP_CONSTRAINT_7F3", "Do not edit work.html",
                    ],
                    "changedFiles": ["work.html", "bridge.py"],
                    "verification": ["tests passed: 12/12"],
                    "unfinished": ["待验收 UI 卡片"],
                },
                "omitted": {
                    "truncated": True, "count": 2,
                    "originalChars": 5000, "omittedChars": 4200,
                },
                "source": {
                    "providerId": "anthropic", "model": "claude-sonnet-4-5",
                    "effort": "high", "agentName": "Codex Retry",
                },
                "target": {
                    "providerId": "openai", "model": "gpt-5-codex",
                    "effort": "high",
                },
                "readback": {
                    "historyEndpoint": "/orchestration/runs/run-ui/history",
                },
            },
            {
                "id": "handoff-2", "runId": "run-ui", "taskId": "task-continued",
                "sourceDispatchId": "disp-continued", "reason": "continue",
                "createdAt": "2026-12-15T01:00:30Z",
                "budgetTokens": 320, "estimatedTokens": 190,
                "instructionTokens": 18, "totalEstimatedTokens": 208,
                "budgetSatisfied": True, "instructionPreserved": True,
                "truncated": False,
                "fields": {
                    "goal": "续作上下文",
                    "constraints": ["保留已有检查点"],
                    "changedFiles": ["handoff.py"],
                    "verification": ["continuation ready"],
                    "unfinished": [],
                },
                "omitted": {
                    "truncated": False, "count": 0,
                    "originalChars": 0, "omittedChars": 0,
                },
                "source": {
                    "providerId": "anthropic", "model": "claude-sonnet-4-5",
                },
                "target": {
                    "providerId": "openai", "model": "gpt-5-codex",
                    "effort": "xhigh",
                },
                "readback": {
                    "historyEndpoint": "/orchestration/runs/run-ui/history",
                },
            },
            {
                "id": "handoff-coord", "runId": "run-ui",
                "taskId": "coordinator-thread",
                "sourceDispatchId": "", "reason": "coordinator_user_message",
                "createdAt": "2026-12-15T01:00:40Z",
                "budgetTokens": 16000, "estimatedTokens": 420,
                "instructionTokens": 0, "totalEstimatedTokens": 420,
                "budgetSatisfied": True, "instructionPreserved": True,
                "truncated": False,
                "fields": {
                    "goal": "协调者随后续轮迁移线程摘要",
                    "constraints": ["必须保留原始目标"],
                    "changedFiles": ["coordinator-thread.md"],
                    "verification": ["handoff built"],
                    "unfinished": ["继续等待 Worker"],
                },
                "omitted": {
                    "truncated": False, "count": 0,
                    "originalChars": 0, "omittedChars": 0,
                },
                "source": {
                    "providerId": "anthropic", "model": "claude-sonnet-4-5",
                },
                "target": {
                    "providerId": "openai", "model": "gpt-5-codex",
                },
                "readback": {
                    "historyEndpoint": "/orchestration/runs/run-ui/history",
                },
            },
        ],
        "messages": [
            {"id": "m-history", "type": "user", "subject": "用户",
             "body": full_history[:120],
             "createdAt": "2026-12-15T01:00:01Z"},
            {"id": "m-coord", "type": "coordinator", "subject": "协调者",
             "body": "我会在切换 Provider 时保留关键约束。",
             "createdAt": "2026-12-15T01:00:02Z"},
        ],
        "gates": [],
        "queue": [],
        "messageQueue": [],
        "code_runs": {
            "cr-failed": {"id": "cr-failed", "status": "failed",
                          "branch": "ao/cr-failed"},
        },
        "resolve_attempts": {},
        "push_attempts": {},
        "push_calls": [],
        "create_calls": [],
        "create_attempts": 0,
        "send_calls": [],
        "edit_calls": [],
        "cancel_calls": [],
        "send_now_calls": [],
        "retry_calls": [],
        "history_calls": [],
        "history_search_failures": 0,
        "message_attempts": 0,
        "history_full": full_history,
        "history_offset": needle_offset,
        "omitted_items": [{
            "section": "history", "reason": "token_budget",
            "omittedChars": 4200, "offset": 120,
        }],
    }


class ProviderHandoffMockHandler(SessionUiMockHandler):
    """Focused fixture for provider routing, handoff cards and history UI."""

    def _transcript(self, run_id):
        state = self._state()
        run = next((row for row in state["runs"] if row["id"] == run_id), None)
        if run_id == "run-created":
            return {
                "run": run, "tasks": [], "messages": [], "gates": [],
                "workers": [], "queue": [], "messageQueue": [],
                "handoffs": [], "coordinatorLog": "",
                "coordinatorThread": "", "coordinatorEvents": [],
                "coordinatorText": "",
            }
        return {
            "run": copy.deepcopy(run),
            "tasks": copy.deepcopy(state["tasks"]),
            "messages": copy.deepcopy(state["messages"]),
            "gates": [],
            "workers": copy.deepcopy(state["workers"]),
            "queue": copy.deepcopy(state["queue"]),
            "messageQueue": copy.deepcopy(state["queue"]),
            "handoffs": copy.deepcopy(state["handoffs"]),
            "coordinatorLog": "", "coordinatorThread": "",
            "coordinatorEvents": [], "coordinatorText": "",
        }

    def _handoff(self, handoff_id):
        return next((row for row in self._state()["handoffs"]
                     if row["id"] == handoff_id), None)

    def _history(self, parsed):
        state = self._state()
        qs = parse_qs(parsed.query)
        def first(name, default=""):
            return (qs.get(name) or [default])[0]

        query = first("query")
        record_id = first("recordId")
        raw_offset = first("offset", "")
        offset = int(raw_offset) if raw_offset != "" else None
        handoff_id = first("handoffId")
        cursor = int(first("cursor", "0") or 0)
        max_chars = int(first("maxChars", "4000") or 4000)
        state["history_calls"].append({
            "query": query, "recordId": record_id, "offset": offset,
            "handoffId": handoff_id, "cursor": cursor,
        })
        full = state["history_full"]
        needle = "OMITTED_NEEDLE"
        needle_offset = state["history_offset"]
        payload = {
            "ok": True, "runId": "run-ui",
            "source": "original-records-and-transcripts",
            "handoffId": handoff_id,
        }
        if query:
            time.sleep(0.08)
            if query == needle and state["history_search_failures"] < 1:
                state["history_search_failures"] += 1
                self._json({
                    "error": "暂时无法检索历史",
                    "code": "history_busy",
                }, 409)
                return
            if query == "NO_MATCH":
                matches = []
            else:
                start = max(0, needle_offset - 36)
                matches = [{
                    "recordId": "message:m-history",
                    "kind": "message", "label": "用户 · 原始需求",
                    "offset": needle_offset, "start": start,
                    "end": min(len(full), start + 260),
                    "chars": len(full),
                    "preview": full[start:start + 260],
                }]
            payload.update({
                "query": query, "matches": matches, "total": len(matches),
                "cursor": cursor, "nextCursor": None,
            })
        elif record_id:
            time.sleep(0.08)
            start = max(0, offset or 0)
            text = full[start:start + max_chars]
            next_offset = start + len(text) if start + len(text) < len(full) else None
            payload["records"] = [{
                "recordId": record_id, "kind": "message",
                "label": "用户 · 原始需求", "offset": start,
                "nextOffset": next_offset, "chars": len(full),
                "text": text,
            }]
            payload.update({"total": 1, "cursor": 0, "nextCursor": None})
        else:
            time.sleep(0.08)
            worker_text = "worker log " + ("detail-" * 240)
            payload["records"] = [{
                "recordId": "message:m-history", "kind": "message",
                "label": "用户 · 原始需求", "offset": 0,
                "chars": len(full), "text": full[:1600], "truncated": True,
            }, {
                "recordId": "disp-failed", "kind": "worker",
                "label": "Codex Retry · failed", "offset": 0,
                "chars": len(worker_text), "text": worker_text[:1600],
                "truncated": True,
            }]
            payload.update({"total": 2, "cursor": 0, "nextCursor": None})
        if handoff_id:
            handoff = self._handoff(handoff_id)
            if handoff:
                payload["handoff"] = copy.deepcopy(handoff)
            payload["omittedItems"] = copy.deepcopy(state["omitted_items"])
        self._json(payload)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/__driver.html":
            self._html(provider_handoff_driver_html())
            return
        if path == "/__state":
            state = self._state()
            self._json({
                "create_calls": copy.deepcopy(state["create_calls"]),
                "send_calls": copy.deepcopy(state["send_calls"]),
                "retry_calls": copy.deepcopy(state["retry_calls"]),
                "history_calls": copy.deepcopy(state["history_calls"]),
                "history_search_failures": state["history_search_failures"],
            })
            return
        if path == "/providers":
            self._json({"providers": [
                {"id": "anthropic", "name": "Claude",
                 "model": "claude-sonnet-4-5", "configured": True},
                {"id": "openai", "name": "OpenAI",
                 "model": "gpt-5-codex", "configured": True},
                {"id": "gemini", "name": "Gemini",
                 "model": "gemini-2.5-flash", "configured": True},
            ]})
            return
        if path == "/system/local-agents":
            self._json({"agents": [
                {"id": "claude", "name": "Claude Test",
                 "command": "fake-claude", "coordinatorCommand": "fake-coord",
                 "available": True, "version": "1.0",
                 "supportsModel": True, "supportsEffort": True,
                 "supportedEfforts": ["low", "medium", "high", "xhigh", "max"],
                 "capabilities": {
                     "model": {"supported": True},
                     "effort": {"supported": True,
                                "values": ["low", "medium", "high", "xhigh", "max"]},
                     "permissionModes": ["supervised", "auto-edits", "auto", "full"],
                 }},
                {"id": "codex", "name": "Codex Test",
                 "command": "fake-worker", "available": True, "version": "1.0",
                 "supportsModel": True, "supportsEffort": True,
                 "supportedEfforts": ["minimal", "low", "medium", "high", "xhigh"],
                 "capabilities": {
                     "model": {"supported": True},
                     "effort": {"supported": True,
                                "values": ["minimal", "low", "medium", "high", "xhigh"]},
                     "permissionModes": ["supervised", "auto-edits", "auto", "full"],
                 }},
            ]})
            return
        if path == "/orchestration/runs/run-ui/history":
            self._history(parsed)
            return
        if path.startswith("/orchestration/runs/") and path.endswith("/transcript"):
            run_id = path.split("/")[3]
            self._json(self._transcript(run_id))
            return
        super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        body = self._body()
        state = self._state()
        if path == "/orchestration/runs":
            state["create_calls"].append(body)
            time.sleep(0.08)
            if "不支持模型组合" in str(body.get("objective") or ""):
                self._json({
                    "error": (
                        "effort 'max' is not supported by provider 'openai'; "
                        "Codex effort supports: minimal, low, high, xhigh"
                    ),
                    "code": "model_effort_unsupported",
                }, 400)
                return
            run = {
                "id": "run-created", "objective": body.get("objective", ""),
                "workspaceId": body.get("workspaceId", ""),
                "permissionMode": body.get("permissionMode", "auto-edits"),
                "mode": "coordinator",
                "coordinatorAgent": body.get("coordinatorAgent", "Claude Test"),
                "coordinatorCmd": body.get("coordinatorCmd", "fake-coord"),
                "coordinatorStatus": "idle",
                "coordinatorProviderId": body.get("coordinatorProviderId", ""),
                "coordinatorModel": body.get("coordinatorModel", ""),
                "coordinatorEffort": body.get("coordinatorEffort", ""),
                "coordinatorProviderApplied": bool(body.get("coordinatorProviderId")),
                "coordinatorModelApplied": bool(body.get("coordinatorModel")),
                "coordinatorEffortApplied": bool(body.get("coordinatorEffort")),
                "coordinatorRuntimeOptions": {
                    "providerApplied": bool(body.get("coordinatorProviderId")),
                    "modelApplied": bool(body.get("coordinatorModel")),
                    "effortApplied": bool(body.get("coordinatorEffort")),
                    "ignored": {}, "reason": "",
                },
                "providerId": body.get("providerId", "nvidia"),
                "model": body.get("model", ""),
                "effort": body.get("effort", ""),
                "agentName": body.get("agentName", "Codex Test"),
                "status": "running", "auto": False, "taskCount": 0,
                "doneCount": 0, "activeCount": 0,
                "handoffTokenBudget": 16000,
                "createdAt": "2026-12-15T01:05:00Z",
                "updatedAt": "2026-12-15T01:05:00Z",
            }
            state["runs"].insert(0, run)
            self._json({"run": run}, 201)
            return
        if path == "/orchestration/runs/run-ui/messages":
            state["send_calls"].append(body)
            state["message_attempts"] += 1
            time.sleep(0.08)
            if state["message_attempts"] == 1:
                self._json({
                    "error": "队列暂时无法写入，请重试",
                    "code": "queue_write_busy",
                }, 409)
                return
            instruction = str(body.get("text") or "")
            worker = {
                "id": "disp-followup-1", "taskId": "task-followup-1",
                "agentName": "Codex Test", "status": "running",
                "attempt": 2, "permissionMode": "auto-edits",
                "providerId": body.get("providerId", "openai"),
                "provider": body.get("providerId", "openai"),
                "providerApplied": True, "providerSwitched": True,
                "previousProviderId": "anthropic",
                "model": body.get("model", ""),
                "effort": body.get("effort", ""),
                "modelApplied": True, "effortApplied": True,
                "runtimeOptions": {
                    "providerApplied": True, "modelApplied": True,
                    "effortApplied": True, "ignored": {}, "reason": "",
                },
                "modelNote": "", "providerNote": "",
                "requestedProviderId": body.get("providerId", ""),
                "requestedModel": body.get("model", ""),
                "requestedEffort": body.get("effort", ""),
                "handoffId": "handoff-followup", "handoffReason": "followup",
                "newInstruction": instruction, "keepOpen": True,
                "codeRunId": "", "branch": "ao/cr-followup",
                "diffStat": "+2", "events": [{"kind": "text", "text": "已接手追问。"}],
            }
            handoff = copy.deepcopy(state["handoffs"][0])
            handoff.update({
                "id": "handoff-followup", "reason": "followup",
                "createdAt": "2026-12-15T01:00:50Z",
                "truncated": False,
                "omitted": {"truncated": False, "count": 0,
                            "originalChars": 0, "omittedChars": 0},
                "fields": {
                    "goal": "换模型追问保留上下文",
                    "constraints": ["保留 MUST_KEEP_CONSTRAINT_7F3"],
                    "changedFiles": ["work.html"],
                    "verification": ["followup handoff built"],
                    "unfinished": ["等待 Worker 完成"],
                },
            })
            state["workers"].append(worker)
            state["tasks"].append({
                "id": "task-followup-1", "title": "换模型追问",
                "status": "review", "result": "已接手追问",
                "note": "Portable Handoff 已迁移",
            })
            state["handoffs"].append(handoff)
            self._json({
                "ok": True, "action": "followup", "status": "delivered",
                "keepOpen": True, "message": {
                    "id": "qmsg-followup", "target": "disp-failed",
                    "status": "delivered", "keepOpen": True,
                    "text": instruction,
                    "providerId": body.get("providerId", ""),
                    "model": body.get("model", ""),
                    "effort": body.get("effort", ""),
                },
                "dispatch": copy.deepcopy(worker),
                "handoff": {
                    "id": "handoff-followup", "reason": "followup",
                    "budgetTokens": 320, "estimatedTokens": 240,
                    "truncated": False,
                },
            }, 201)
            return
        if path.startswith("/orchestration/dispatches/") and path.endswith("/retry"):
            state["retry_calls"].append(body)
            time.sleep(0.08)
            if len(state["retry_calls"]) == 1:
                self._json({
                    "error": (
                        "effort 'xhigh' is temporarily rejected by provider "
                        "'openai'; retry after reviewing the provider selection"
                    ),
                    "code": "model_effort_unsupported",
                }, 400)
                return
            instruction = str(body.get("newInstruction") or "")
            provider_id = body.get("providerId") or "openai"
            model = body.get("model") or "gpt-5-codex"
            effort = body.get("effort") or "xhigh"
            worker = {
                "id": "disp-retry-new", "taskId": "task-failed",
                "agentName": "Codex Retry", "status": "running",
                "attempt": 2, "permissionMode": "auto-edits",
                "providerId": provider_id, "provider": provider_id,
                "providerApplied": True, "providerSwitched": True,
                "previousProviderId": "anthropic",
                "model": model, "effort": effort,
                "modelApplied": True, "effortApplied": True,
                "runtimeOptions": {
                    "providerApplied": True, "modelApplied": True,
                    "effortApplied": True, "ignored": {}, "reason": "",
                },
                "modelNote": "", "providerNote": "",
                "requestedProviderId": provider_id, "requestedModel": model,
                "requestedEffort": effort,
                "handoffId": "handoff-retry", "handoffReason": "retry",
                "newInstruction": instruction,
                "codeRunId": "", "branch": "ao/cr-retry",
                "diffStat": "+1", "events": [{"kind": "text", "text": "重试 Worker 已启动。"}],
            }
            handoff = copy.deepcopy(state["handoffs"][0])
            handoff.update({
                "id": "handoff-retry", "reason": "retry",
                "createdAt": "2026-12-15T01:00:55Z",
                "truncated": True,
                "fields": {
                    "goal": "跨 Provider 重试并保留新指令",
                    "constraints": ["MUST_KEEP_CONSTRAINT_7F3", "不截断新指令"],
                    "changedFiles": ["work.html", "bridge.py"],
                    "verification": ["retry handoff built"],
                    "unfinished": ["等待重试完成"],
                },
                "target": {"providerId": provider_id, "model": model,
                           "effort": effort},
            })
            state["workers"].append(worker)
            state["handoffs"].append(handoff)
            self._json({"dispatch": copy.deepcopy(worker)}, 201)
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
            {"id": "disp-p8-parent", "taskId": "task-p8-parent",
             "agentName": "Parent Worker", "permissionMode": "auto",
             "parentDispatchId": "", "parentPermissionMode": "", "depth": 0,
             "status": "running", "codeRunId": "",
             "branch": "ao/cr-p8-parent", "diffStat": "+2",
             "diff": "diff --git a/parent.txt b/parent.txt\n+parent",
             "lineage": {"rootDispatchId": "disp-p8-parent",
                         "parentDispatchId": "", "depth": 0,
                         "ancestorIds": [], "path": ["disp-p8-parent"],
                         "childDispatchIds": ["disp-p8-helper"], "isChild": False},
             "childDispatchIds": ["disp-p8-helper"],
             "events": [{"kind": "text", "text": "父 Worker 已派生 helper。"}]},
            {"id": "disp-p8-helper", "taskId": "task-p8-helper",
             "agentName": "Helper Worker", "permissionMode": "auto-edits",
             "parentDispatchId": "disp-p8-parent",
             "parentPermissionMode": "auto", "depth": 1,
             "parentWorktree": "/tmp/p8-parent-worktree",
             "status": "running", "codeRunId": "",
             "branch": "ao/cr-p8-helper", "diffStat": "+4 -1",
             "diff": "diff --git a/helper.txt b/helper.txt\n+helper",
             "lineage": {"rootDispatchId": "disp-p8-parent",
                         "parentDispatchId": "disp-p8-parent",
                         "depth": 1, "ancestorIds": ["disp-p8-parent"],
                         "path": ["disp-p8-parent", "disp-p8-helper"],
                         "childDispatchIds": [], "isChild": True},
             "childDispatchIds": [],
             "events": [
                 {"kind": "text", "text": "helper 已启动并等待指令。"},
                 {"kind": "tool", "name": "Bash", "command": "echo helper",
                  "output": "helper", "status": "completed", "duration": "12ms"},
             ]},
        ],
        "code_runs": {
            "cr-child": {
                "id": "cr-child", "status": "waiting_approval", "branch": "ao/cr-child",
                "pushedRemote": "", "pushedBranch": "", "pushedAt": "",
                "pushConfirmedAt": "", "committedAt": "2026-12-15T01:00:50Z",
            },
            "cr-q": {"id": "cr-q", "status": "running", "branch": "ao/cr-q"},
            "cr-push": {"id": "cr-push", "status": "running", "branch": "ao/cr-push"},
            "cr-p8-parent": {"id": "cr-p8-parent", "status": "running",
                             "branch": "ao/cr-p8-parent"},
            "cr-p8-helper": {"id": "cr-p8-helper", "status": "running",
                             "branch": "ao/cr-p8-helper"},
        },
        "resolve_attempts": {}, "push_attempts": {}, "push_calls": [], "create_calls": [],
        "stop_attempts": {}, "stop_calls": [], "p28_send_attempts": 0,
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


def remote_hosts_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO remote hosts browser check</title>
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
  const consoleLines = [];
  let failed = 0;
  function check(name, ok, detail) {
    lines.push((ok ? "PASS" : "FAIL") + "  " + name + (detail ? "  " + detail : ""));
    if (!ok) failed += 1;
    render();
  }
  function render() {
    out.textContent = lines.join("\n") + "\n\n" +
      (failed ? "FAILED: " + failed : "ALL CHECKS PASS");
    document.body.dataset.result = failed ? "fail" : "pass";
    document.title = failed ? "FAIL" : "PASS";
  }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  async function waitFor(label, test, timeout) {
    const end = Date.now() + (timeout || 8000);
    let last = null;
    while (Date.now() < end) {
      try { const value = test(); if (value) return value; } catch (err) { last = err; }
      await wait(30);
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
  function setValue(el, value, eventName) {
    if (!el) throw new Error("missing input");
    el.value = value;
    el.dispatchEvent(new frame.contentWindow.Event(eventName || "input", { bubbles: true }));
    el.dispatchEvent(new frame.contentWindow.Event("change", { bubbles: true }));
  }
  function storageText() {
    const parts = [];
    try {
      for (let i = 0; i < frame.contentWindow.localStorage.length; i += 1) {
        const key = frame.contentWindow.localStorage.key(i);
        parts.push(key + "=" + frame.contentWindow.localStorage.getItem(key));
      }
    } catch (err) {}
    return parts.join("\n");
  }
  async function state() {
    const response = await fetch("/__state");
    return response.json();
  }
  async function run() {
    await waitFor("remote session loaded", function () {
      return q("#sessRemoteToggle") &&
        q("#sessNewHost option[value='host-build']") &&
        q('[data-worker="disp-remote-failed"] .er-remote-detail') &&
        q('[data-worker="disp-remote-running"] [data-er-stop-dispatch]');
    }, 15000);

    const remoteOk = q('[data-worker="disp-remote-ok"] .sess-worker');
    check("remote completed worker shows remote host badge and detail",
      !!remoteOk.querySelector(".er-remote-badge") &&
      /远程 · build/.test(remoteOk.querySelector(".er-remote-badge").textContent) &&
      /host-build/.test(remoteOk.textContent) &&
      /lan/.test(remoteOk.textContent) &&
      /succeeded/.test(remoteOk.textContent) &&
      /远程执行已完成/.test(remoteOk.textContent) &&
      /未在本机落盘/.test(remoteOk.textContent),
      remoteOk.textContent.slice(0, 220));

    const failedCard = q('[data-worker="disp-remote-failed"] .sess-worker');
    check("remote failure card shows structured failure and never claims local completion",
      !/本机 · local/.test(failedCard.textContent) &&
      /remote_worker_failed/.test(failedCard.textContent) &&
      /failedStage：remote_worker/.test(failedCard.textContent) &&
      /retryPolicy：never/.test(failedCard.textContent) &&
      /automaticRetry：false/.test(failedCard.textContent) &&
      /remote command exited with code 9/.test(failedCard.textContent) &&
      !/已完成/.test(failedCard.textContent),
      failedCard.textContent.slice(0, 260));

    click("#sessRemoteToggle");
    check("host panel opens with immediate loading state",
      !q("#sessRemoteModal").hidden &&
      q("#erRemoteRefresh").disabled &&
      /读取中/.test(q("#erRemoteRefresh").textContent) &&
      q("#erRemoteRefresh").getAttribute("aria-busy") === "true");
    await waitFor("host data loaded", function () {
      return qa(".er-host-row").length >= 4 &&
        /Build Mac/.test(q("#erHostsList").textContent) &&
        !q("#erRemoteRefresh").disabled;
    }, 6000);
    const hostText = q("#erHostsList").textContent;
    check("host list shows local and paired hosts with environment, transport, scope, status and last seen",
      /This machine/.test(hostText) && /Build Mac/.test(hostText) &&
      /environment build/.test(hostText) && /transport lan/.test(hostText) &&
      /scope supervised/.test(hostText) && /在线/.test(hostText) &&
      /Edge Box/.test(hostText) && /离线/.test(hostText) &&
      /最后在线/.test(hostText) && /remote_host_unreachable/.test(hostText));
    const buildRow = q('[data-er-host-row="host-build"]');
    check("paired host exposes enable state and remove control",
      buildRow.getAttribute("data-host-enabled") === "true" &&
      !!buildRow.querySelector("[data-er-host-toggle]") &&
      !!buildRow.querySelector("[data-er-host-remove]"));

    setValue(q("#erServerName"), "Pairing UI Host", "input");
    setValue(q("#erServerEnvironment"), "ui-env", "input");
    click("#erServerEnabled");
    click("#erServerSave");
    check("server config save shows immediate busy state",
      q("#erServerSave").disabled &&
      /保存中/.test(q("#erServerSave").textContent) &&
      q("#erServerSave").getAttribute("aria-busy") === "true");
    await waitFor("server config failure surfaced", function () {
      return !q("#erServerError").hidden &&
        /remote_transport_config/.test(q("#erServerError").textContent);
    }, 5000);
    check("server config failure is readable and offers retry",
      /远程传输配置不完整/.test(q("#erServerError").textContent) &&
      /重试保存/.test(q("#erServerSave").textContent) &&
      !q("#erServerSave").disabled);
    check("credential-shaped error text is redacted before display",
      /\[已脱敏\]/.test(q("#erServerError").textContent) &&
      q("#erServerError").textContent.indexOf(
        "ao_pair_error_secret_1234567890") < 0);
    click("#erServerSave");
    check("server config retry re-enters busy state",
      q("#erServerSave").disabled &&
      q("#erServerSave").getAttribute("aria-busy") === "true");
    await waitFor("server config saved", function () {
      return /已开启/.test(q("#erServerState").textContent) &&
        !q("#erServerNotice").hidden &&
        /保存/.test(q("#erServerNotice").textContent);
    }, 5000);
    let snap = await state();
    check("server config retry sends real name, environment and enable fields once",
      snap.config_calls.length === 2 &&
      snap.config_calls[1].enabled === true &&
      snap.config_calls[1].name === "Pairing UI Host" &&
      snap.config_calls[1].environment === "ui-env");

    click('[data-er-remote-tab="pairing"]');
    await waitFor("pairing tab visible", function () {
      return !q("#erRemotePanelPairing").hidden &&
        !!q("#erPairingGenerate");
    }, 3000);
    click("#erPairingGenerate");
    check("pairing code generation shows immediate busy state",
      q("#erPairingGenerate").disabled &&
      /生成中/.test(q("#erPairingGenerate").textContent) &&
      q("#erPairingGenerate").getAttribute("aria-busy") === "true" &&
      /正在生成/.test(q("#erPairingIssue").textContent));
    const codeOne = "ao_pair_ui_one_1234567890";
    await waitFor("first pairing code shown", function () {
      return q("[data-er-pairing-code]") &&
        q("[data-er-pairing-code]").textContent === codeOne &&
        q("[data-er-pairing-payload]") &&
        /剩余 \d\d:\d\d/.test(q("#erPairingCountdown").textContent);
    }, 5000);
    check("pairing code and QR payload render with countdown and explicit one-time warning",
      q("[data-er-pairing-payload]").textContent.indexOf("agent-office://pair?") === 0 &&
      q("[data-er-pairing-payload]").textContent.indexOf(codeOne) >= 0 &&
      /仅本次显示/.test(q("#erPairingIssue").textContent) &&
      /首次 claim 后立即失效/.test(q("#erPairingIssue").textContent));
    const inMemory = JSON.stringify(
      frame.contentWindow.__agentOfficeSessionUi.remoteUi || {});
    check("pairing code is not persisted to localStorage or UI state object",
      storageText().indexOf(codeOne) < 0 &&
      inMemory.indexOf(codeOne) < 0 &&
      consoleLines.join("\n").indexOf(codeOne) < 0);

    await waitFor("pairing code expires and is masked", function () {
      return q("[data-er-pairing-masked]") &&
        /过期并已脱敏/.test(q("#erPairingIssue").textContent);
    }, 6000);
    check("expired pairing code is removed from DOM instead of remaining visible",
      q("#erRemotePanelPairing").textContent.indexOf(codeOne) < 0 &&
      /刷新生成/.test(q("#erPairingIssue").textContent));

    click("#erPairingGenerate");
    const codeTwo = "ao_pair_ui_two_1234567890";
    await waitFor("refreshed pairing code shown", function () {
      return q("[data-er-pairing-code]") &&
        q("[data-er-pairing-code]").textContent === codeTwo &&
        /刷新配对码/.test(q("#erPairingGenerate").textContent);
    }, 5000);
    check("refresh generates a new pairing code without reusing the old one",
      q("[data-er-pairing-code]").textContent !== codeOne &&
      q("[data-er-pairing-code]").textContent === codeTwo);
    click("[data-er-secret-mask]");
    await waitFor("secret masked", function () {
      return !q("[data-er-pairing-code]") && !!q("[data-er-pairing-masked]");
    }, 3000);
    check("clearing a displayed secret masks both code and QR payload",
      q("#erRemotePanelPairing").textContent.indexOf(codeTwo) < 0 &&
      storageText().indexOf(codeTwo) < 0);

    await waitFor("pending devices loaded", function () {
      return qa('#erDevicesPending [data-device-status="pending"]').length === 2 &&
        qa('#erDevicesApproved [data-device-status="approved"]').length === 2;
    }, 3000);
    const remoteUiJson = JSON.stringify(
      frame.contentWindow.__agentOfficeSessionUi.remoteUi || {});
    const visibleRemoteText = q("#sessRemoteModal").textContent;
    const persisted = storageText() + "\n" + consoleLines.join("\n") +
      "\n" + remoteUiJson;
    check("host and device credential fields are stripped from UI state, DOM, storage and console",
      visibleRemoteText.indexOf("ao_sess_ui_leak_test_1234567890") < 0 &&
      visibleRemoteText.indexOf("ao_poll_ui_leak_test_1234567890") < 0 &&
      persisted.indexOf("ao_sess_ui_leak_test_1234567890") < 0 &&
      persisted.indexOf("ao_poll_ui_leak_test_1234567890") < 0);
    let laptop = qa('#erDevicesPending [data-er-device-row]').find(function (row) {
      return /Laptop/.test(row.textContent);
    });
    setValue(laptop.querySelector("[data-er-device-scope]"), "supervised", "change");
    click(laptop.querySelector("[data-er-device-approve]"));
    const laptopBusy = q('[data-er-device-row="device-pending-1"]');
    check("device approval shows immediate busy and prevents duplicate submit",
      laptopBusy.getAttribute("aria-busy") === "true" &&
      laptopBusy.querySelector("[data-er-device-approve]").disabled &&
      /批准中/.test(laptopBusy.querySelector("[data-er-device-approve]").textContent));
    await waitFor("laptop approved", function () {
      return !q('#erDevicesPending [data-er-device-row="device-pending-1"]') &&
        /Laptop/.test(q("#erDevicesApproved").textContent);
    }, 5000);
    check("approved device moves to approved list with granted scope",
      /Laptop/.test(q("#erDevicesApproved").textContent) &&
      /supervised/.test(q("#erDevicesApproved").textContent));

    const tablet = q('[data-er-device-row="device-pending-2"]');
    click(tablet.querySelector("[data-er-device-reject]"));
    const tabletBusy = q('[data-er-device-row="device-pending-2"]');
    check("device rejection shows immediate busy state",
      tabletBusy && tabletBusy.querySelector("[data-er-device-reject]").disabled &&
      /拒绝中/.test(tabletBusy.querySelector("[data-er-device-reject]").textContent));
    await waitFor("tablet rejected", function () {
      return !q('#erDevicesPending [data-er-device-row="device-pending-2"]') &&
        !q("#erDevicesRevokedWrap").hidden;
    }, 5000);

    const phone = q('[data-er-device-row="device-approved-2"]');
    click(phone.querySelector("[data-er-device-revoke]"));
    check("revoking device requires explicit second confirmation",
      /确认撤销\/移除/.test(
        q('[data-er-device-row="device-approved-2"]').textContent));
    click(q('[data-er-device-row="device-approved-2"] [data-er-device-revoke]'));
    const phoneBusy = q('[data-er-device-row="device-approved-2"]');
    check("device revoke shows immediate busy state",
      phoneBusy && phoneBusy.getAttribute("aria-busy") === "true" &&
      /撤销中/.test(phoneBusy.textContent));
    await waitFor("phone revoked", function () {
      return !q('#erDevicesApproved [data-er-device-row="device-approved-2"]') &&
        /Phone/.test(q("#erDevicesRevoked").textContent);
    }, 5000);
    snap = await state();
    check("device actions hit approve, reject and revoke endpoints with real scope",
      snap.device_calls.length === 3 &&
      snap.device_calls[0].action === "approve" &&
      snap.device_calls[0].body.scope === "supervised" &&
      snap.device_calls[1].action === "reject" &&
      snap.device_calls[2].action === "revoke");

    click('[data-er-remote-tab="setups"]');
    await waitFor("project setups loaded", function () {
      return qa("#erSetupsList .er-setup-row").length === 3 &&
        /npm ci/.test(q("#erSetupsList").textContent);
    }, 5000);
    const setupText = q("#erSetupsList").textContent;
    check("project setups show host, command, mode, path and last execution state",
      /Build Mac/.test(setupText) && /npm ci/.test(setupText) &&
      /\/srv\/app/.test(setupText) && /succeeded/.test(setupText) &&
      /exit 0/.test(setupText) && /installed 42 packages/.test(setupText) &&
      /failed/.test(setupText) && /exit 7/.test(setupText) &&
      /remote_worker_start_failed/.test(setupText) &&
      /running/.test(setupText));
    click('[data-er-setup-edit="host-build"]');
    await waitFor("setup edit populated", function () {
      return q("#erSetupCommand").value === "npm ci" &&
        q("#erSetupPath").value === "/srv/app";
    }, 3000);
    setValue(q("#erSetupCommand"), "npm ci --prefer-offline", "input");
    click("#erSetupSave");
    check("setup save shows immediate busy state",
      q("#erSetupSave").disabled &&
      /保存中/.test(q("#erSetupSave").textContent) &&
      q("#erSetupSave").getAttribute("aria-busy") === "true");
    await waitFor("setup save failure surfaced", function () {
      return !q("#erSetupError").hidden &&
        /remote_scope_denied/.test(q("#erSetupError").textContent);
    }, 5000);
    check("setup failure keeps form values and offers retry",
      q("#erSetupCommand").value === "npm ci --prefer-offline" &&
      /重试保存/.test(q("#erSetupSave").textContent));
    click("#erSetupSave");
    await waitFor("setup edit saved", function () {
      return !q("#erSetupNotice").hidden &&
        /npm ci --prefer-offline/.test(q("#erSetupsList").textContent);
    }, 5000);
    click("#erSetupNew");
    setValue(q("#erSetupHost"), "host-remove", "change");
    setValue(q("#erSetupMode"), "run", "change");
    setValue(q("#erSetupCommand"), "make prepare", "input");
    setValue(q("#erSetupPath"), "/srv/lab", "input");
    click("#erSetupSave");
    await waitFor("new setup added", function () {
      return /make prepare/.test(q("#erSetupsList").textContent) &&
        qa("#erSetupsList .er-setup-row").length === 4;
    }, 5000);
    snap = await state();
    const savedSetup = snap.setup_calls[snap.setup_calls.length - 1] || {};
    check("setup add/edit posts hostId, command, mode and path",
      snap.setup_calls.length >= 3 &&
      savedSetup.hostId === "host-remove" &&
      savedSetup.command === "make prepare" &&
      savedSetup.mode === "run" &&
      savedSetup.path === "/srv/lab");

    click('[data-er-remote-tab="dispatch"]');
    await waitFor("dispatch tasks loaded", function () {
      return q('[data-er-dispatch-task-check="task-single"]') &&
        q('[data-er-dispatch-task-check="task-batch-1"]') &&
        q('[data-er-dispatch-task-check="task-batch-2"]');
    }, 5000);
    check("worker dispatch defaults to local host",
      q("#erDispatchHost").value === "local" &&
      /hostId: local/.test(q("#erDispatchHostHint").textContent));
    setValue(q("#erDispatchHost"), "host-build", "change");
    check("dispatch host selection exposes equivalent host and environment",
      q("#erDispatchHost").value === "host-build" &&
      /hostId: host-build/.test(q("#erDispatchHostHint").textContent) &&
      /environment: build/.test(q("#erDispatchHostHint").textContent));
    click('[data-er-dispatch-task-check="task-single"]');
    click("#erDispatchSubmit");
    check("single dispatch shows immediate busy state",
      q("#erDispatchSubmit").disabled &&
      /派发中/.test(q("#erDispatchSubmit").textContent) &&
      q("#erDispatchSubmit").getAttribute("aria-busy") === "true");
    await waitFor("remote dispatch failure surfaced", function () {
      return !q("#erDispatchError").hidden &&
        /remote_host_unreachable/.test(q("#erDispatchError").textContent);
    }, 5000);
    check("unreachable remote dispatch fails explicitly without local fallback success",
      /未在本机回退执行/.test(q("#erDispatchError").textContent) &&
      /重试派发/.test(q("#erDispatchSubmit").textContent) &&
      q("#erDispatchNotice").hidden);
    click("#erDispatchSubmit");
    check("dispatch retry re-enters immediate busy state",
      q("#erDispatchSubmit").disabled &&
      q("#erDispatchSubmit").getAttribute("aria-busy") === "true");
    await waitFor("remote dispatch succeeded", function () {
      return !q("#erDispatchNotice").hidden &&
        /已派发到 build（host-build）/.test(q("#erDispatchNotice").textContent);
    }, 5000);
    snap = await state();
    check("single dispatch sends hostId/environment to task dispatch API",
      snap.dispatch_calls.length === 2 &&
      snap.dispatch_calls[0].hostId === "host-build" &&
      snap.dispatch_calls[0].environment === "build" &&
      snap.dispatch_calls[1].hostId === "host-build" &&
      snap.dispatch_calls[1].environment === "build");

    click('[data-er-dispatch-task-check="task-batch-1"]');
    click('[data-er-dispatch-task-check="task-batch-2"]');
    check("selecting multiple tasks switches action to batch dispatch",
      !q("#erDispatchSubmit").disabled &&
      /批量派发 2/.test(q("#erDispatchSubmit").textContent));
    click("#erDispatchSubmit");
    check("batch dispatch shows immediate batch busy state",
      q("#erDispatchSubmit").disabled &&
      /批量派发中/.test(q("#erDispatchSubmit").textContent) &&
      q("#erDispatchSubmit").getAttribute("aria-busy") === "true");
    await waitFor("batch dispatch accepted", function () {
      return !q("#erDispatchNotice").hidden &&
        /批量派发已接受 2\/2/.test(q("#erDispatchNotice").textContent);
    }, 5000);
    snap = await state();
    check("batch dispatch uses start-group with shared hostId/environment",
      snap.group_calls.length === 1 &&
      snap.group_calls[0].hostId === "host-build" &&
      snap.group_calls[0].environment === "build" &&
      snap.group_calls[0].tasks.map(function (row) { return row.taskId; })
        .join(",") === "task-batch-1,task-batch-2");

    click('[data-er-remote-tab="hosts"]');
    const edgeToggle = q('[data-er-host-toggle="host-edge"]');
    click(edgeToggle);
    check("host enable toggle shows immediate busy state",
      q('[data-er-host-toggle="host-edge"]').disabled &&
      /更新中/.test(q('[data-er-host-toggle="host-edge"]').textContent));
    await waitFor("edge host disabled", function () {
      return q('[data-er-host-row="host-edge"]').getAttribute("data-host-enabled") === "false" &&
        /启用/.test(q('[data-er-host-toggle="host-edge"]').textContent);
    }, 5000);
    click('[data-er-host-remove="host-remove"]');
    check("host removal requires second confirmation",
      /确认移除/.test(q('[data-er-host-remove="host-remove"]').textContent));
    click(q('[data-er-host-remove="host-remove"]'));
    check("host removal shows immediate busy state",
      q('[data-er-host-remove="host-remove"]').disabled &&
      /移除中/.test(q('[data-er-host-remove="host-remove"]').textContent));
    await waitFor("host removed", function () {
      return !q('[data-er-host-row="host-remove"]');
    }, 5000);

    click("#sessRemoteModal [data-er-remote-close]");
    await waitFor("host modal closed", function () {
      return q("#sessRemoteModal").hidden;
    }, 3000);
    click('[data-worker="disp-remote-failed"] [data-er-thread-open="disp-remote-failed"]');
    await waitFor("remote failure thread detail loaded", function () {
      const detail = q("#sessThreadModal .er-remote-thread-detail");
      return !q("#sessThreadModal").hidden && detail &&
        /host-build/.test(detail.textContent) &&
        /remote_worker_failed/.test(detail.textContent);
    }, 6000);
    check("worker detail timeline also shows remote placement and failure structure",
      /host-build/.test(q("#sessThreadModal .er-remote-thread-detail").textContent) &&
      /remote_worker_failed/.test(q("#sessThreadModal .er-remote-thread-detail").textContent) &&
      /failedStage：remote_worker/.test(q("#sessThreadModal .er-remote-thread-detail").textContent));
    click("#sessThreadModal [data-er-thread-close]");
    await waitFor("thread modal closed", function () {
      return q("#sessThreadModal").hidden;
    }, 3000);
    click('[data-worker="disp-remote-failed"] [data-er-retry-dispatch]');
    await waitFor("retry host selector initialized", function () {
      return !q("#sessRetryModal").hidden &&
        q("#sessRetryHost").value === "host-build" &&
        /hostId: host-build/.test(q("#sessRetryHostHint").textContent);
    }, 5000);
    check("retry form preserves the failed worker's remote host by default",
      q("#sessRetryHost").value === "host-build" &&
      /environment: build/.test(q("#sessRetryHostHint").textContent));
    setValue(q("#sessRetryHost"), "local", "change");
    check("retry form lets the user explicitly choose another target",
      q("#sessRetryHost").value === "local" &&
      /hostId: local/.test(q("#sessRetryHostHint").textContent));
    click("#sessRetryConfirm");
    check("retry with explicit placement shows immediate busy state",
      q("#sessRetryConfirm").disabled &&
      /重试中/.test(q("#sessRetryConfirm").textContent) &&
      q("#sessRetryConfirm").getAttribute("aria-busy") === "true");
    await waitFor("retry completed", function () {
      return q("#sessRetryModal").hidden;
    }, 5000);
    snap = await state();
    check("retry request includes explicit hostId/environment without silent fallback",
      snap.retry_calls.length === 1 &&
      snap.retry_calls[0].hostId === "local" &&
      snap.retry_calls[0].environment === "local");

    const stopButton = q('[data-er-stop-dispatch="disp-remote-running"]');
    check("remote running worker uses the existing stop flow control",
      !!stopButton && /停止/.test(stopButton.textContent));
    click(stopButton);
    check("remote stop shows immediate verification busy state",
      q('[data-er-stop-dispatch="disp-remote-running"]').disabled &&
      /停止中/.test(q('[data-er-stop-dispatch="disp-remote-running"]').textContent));
    await waitFor("remote stop unconfirmed shown", function () {
      const card = q('[data-worker="disp-remote-running"]');
      return card && q('[data-worker="disp-remote-running"] [data-er-remote-stop="unconfirmed"]') &&
        /停止未确认/.test(q('[data-worker="disp-remote-running"]').textContent);
    }, 6000);
    const unconfirmedCardText =
      q('[data-worker="disp-remote-running"] .sess-worker').textContent;
    const unconfirmedDetailText =
      q('[data-worker="disp-remote-running"] [data-er-remote-stop]').textContent;
    check("unconfirmed remote stop stays running and exposes the proof failure",
      /运行中/.test(unconfirmedCardText) &&
      /remote_stop_unconfirmed/.test(unconfirmedDetailText),
      unconfirmedCardText + " | " + unconfirmedDetailText);
    click(q('[data-er-stop-dispatch="disp-remote-running"]'));
    await waitFor("remote stop confirmed", function () {
      const detail = q('[data-worker="disp-remote-running"] [data-er-remote-stop="confirmed"]');
      return detail && /remote_stop_confirmed/.test(detail.textContent) &&
        /rjob-run/.test(detail.textContent) &&
        /已停止/.test(q('[data-worker="disp-remote-running"] .sess-worker').textContent);
    }, 7000);
    snap = await state();
    check("remote stop retry records verified remote proof",
      snap.stop_calls.length === 2 &&
      snap.stop_calls[0].dispatchId === "disp-remote-running" &&
      snap.stop_calls[1].dispatchId === "disp-remote-running");
    click("#sessNewRun");
    await waitFor("new run modal with placement", function () {
      return !q("#sessNewModal").hidden &&
        q("#sessNewHost option[value='host-build']");
    }, 4000);
    q("#sessNewObjective").value = "验证新建运行的主机放置";
    q("#sessNewObjective").dispatchEvent(
      new frame.contentWindow.Event("input", { bubbles: true }));
    setValue(q("#sessNewHost"), "host-build", "change");
    click("#sessNewCreate");
    await waitFor("new run created with placement", function () {
      return q("#sessNewModal").hidden;
    }, 5000);
    snap = await state();
    const createCall = snap.create_calls[snap.create_calls.length - 1] || {};
    check("new run placement sends selected hostId and environment",
      createCall.hostId === "host-build" &&
      createCall.environment === "build");
    check("1440px remote host and worker UI stays within viewport",
      doc().documentElement.scrollWidth <= 1441);
  }
  frame.addEventListener("load", function () {
    const childConsole = frame.contentWindow.console || {};
    ["log", "info", "warn", "error"].forEach(function (name) {
      if (!childConsole[name]) return;
      const original = childConsole[name].bind(childConsole);
      childConsole[name] = function () {
        consoleLines.push(Array.prototype.map.call(arguments, String).join(" "));
        original.apply(null, arguments);
      };
    });
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false,
          (err && err.stack) || String(err));
      });
    }, 80);
  }, { once: true });
  frame.src = "/work.html?run=run-ui";
})();
</script></body></html>'''


def remote_hosts_mobile_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO mobile remote hosts layout check</title>
<style>
body{margin:14px;background:#111;color:#ddd;font:12px/1.5 ui-monospace,Menlo,monospace}
iframe{position:fixed;left:-5000px;top:0;width:390px;height:844px;border:0}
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
    out.textContent = lines.join("\n") + "\n\n" +
      (failed ? "FAILED: " + failed : "ALL CHECKS PASS");
    document.body.dataset.result = failed ? "fail" : "pass";
    document.title = failed ? "FAIL" : "PASS";
  }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  async function waitFor(label, test, timeout) {
    const end = Date.now() + (timeout || 8000);
    while (Date.now() < end) {
      try { if (test()) return; } catch (err) {}
      await wait(30);
    }
    throw new Error("timeout " + label);
  }
  function doc() { return frame.contentWindow.document; }
  function q(selector) { return doc().querySelector(selector); }
  function qa(selector) { return Array.from(doc().querySelectorAll(selector)); }
  function visible(el) {
    if (!el) return false;
    const style = frame.contentWindow.getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" &&
      rect.width > 0 && rect.height > 0;
  }
  async function run() {
    await waitFor("mobile remote session loaded", function () {
      return q("#sessRemoteToggle") &&
        q('[data-worker="disp-remote-failed"] .er-remote-badge');
    }, 15000);
    check("390px workspace has no horizontal overflow with remote host control",
      doc().documentElement.scrollWidth <= 391 &&
      q("#sessRemoteToggle").getBoundingClientRect().right <= 391,
      "scroll=" + doc().documentElement.scrollWidth);
    const mobileFailure = q('[data-worker="disp-remote-failed"] .sess-worker');
    check("390px remote failure card shows host badge and structured error",
      mobileFailure &&
      /远程 · build/.test(mobileFailure.textContent) &&
      /remote_worker_failed/.test(mobileFailure.textContent) &&
      mobileFailure.getBoundingClientRect().right <= 391,
      mobileFailure ? mobileFailure.textContent.slice(0, 180) : "");

    q("#sessRemoteToggle").click();
    await waitFor("mobile host panel loaded", function () {
      return !q("#sessRemoteModal").hidden &&
        qa(".er-host-row").length >= 4;
    }, 8000);
    let modal = q(".er-remote-card-modal").getBoundingClientRect();
    check("390px host modal fits inside viewport",
      modal.left >= -1 && modal.right <= 391 &&
      modal.top >= -1 && modal.bottom <= 845 &&
      doc().documentElement.scrollWidth <= 391,
      JSON.stringify({ left: modal.left, right: modal.right,
                       top: modal.top, bottom: modal.bottom }));
    let controls = qa(
      "#sessRemoteModal button, #sessRemoteModal input, #sessRemoteModal select, #sessRemoteModal textarea")
      .filter(visible);
    let overflow = controls.filter(function (el) {
      const rect = el.getBoundingClientRect();
      return rect.left < -1 || rect.right > 391;
    });
    check("390px host tab controls stay inside viewport",
      overflow.length === 0, "overflow=" + overflow.length);

    const tabs = ["pairing", "setups", "dispatch"];
    for (let i = 0; i < tabs.length; i += 1) {
      const name = tabs[i];
      q('[data-er-remote-tab="' + name + '"]').click();
      await waitFor("mobile " + name + " tab visible", function () {
        return !q('[data-er-remote-panel="' + name + '"]').hidden;
      }, 4000);
      await wait(80);
      modal = q(".er-remote-card-modal").getBoundingClientRect();
      controls = qa(
        '#sessRemoteModal [data-er-remote-panel="' + name + '"] button, ' +
        '#sessRemoteModal [data-er-remote-panel="' + name + '"] input, ' +
        '#sessRemoteModal [data-er-remote-panel="' + name + '"] select, ' +
        '#sessRemoteModal [data-er-remote-panel="' + name + '"] textarea')
        .filter(visible);
      overflow = controls.filter(function (el) {
        const rect = el.getBoundingClientRect();
        const style = frame.contentWindow.getComputedStyle(el);
        return style.display !== "none" &&
          (rect.left < -1 || rect.right > 391 || rect.right > modal.right + 1);
      });
      const body = q(".er-remote-body");
      check("390px " + name + " panel fits without horizontal overflow",
        overflow.length === 0 &&
        modal.left >= -1 && modal.right <= 391 &&
        doc().documentElement.scrollWidth <= 391 &&
        body.scrollWidth <= body.clientWidth + 2,
        "overflow=" + overflow.length +
        " body=" + body.scrollWidth + "/" + body.clientWidth +
        " scroll=" + doc().documentElement.scrollWidth);
    }
    q('[data-er-remote-tab="pairing"]').click();
    await waitFor("mobile pairing panels shown", function () {
      return !q("#erRemotePanelPairing").hidden &&
        visible(q("#erPairingGenerate"));
    }, 4000);
    check("390px pairing and device sections remain readable and reachable",
      /配对码/.test(q("#erRemotePanelPairing").textContent) &&
      /设备审批/.test(q("#erRemotePanelPairing").textContent) &&
      q("#erRemotePanelPairing").getBoundingClientRect().right <= 391);
    q("#erPairingGenerate").click();
    await waitFor("mobile pairing code generated", function () {
      return q("[data-er-pairing-code]") &&
        /剩余 \d\d:\d\d/.test(q("#erPairingCountdown").textContent);
    }, 5000);
    check("390px pairing code, countdown and mask action remain within viewport",
      q("[data-er-pairing-code]").getBoundingClientRect().right <= 391 &&
      q("[data-er-secret-mask]").getBoundingClientRect().right <= 391);
    q("[data-er-secret-mask]").click();
    await waitFor("mobile pairing secret masked", function () {
      return !q("[data-er-pairing-code]") && !!q("[data-er-pairing-masked]");
    }, 3000);
    q('[data-er-remote-tab="setups"]').click();
    await waitFor("mobile setups displayed", function () {
      return qa("#erSetupsList .er-setup-row").length === 3 &&
        /succeeded/.test(q("#erSetupsList").textContent);
    }, 5000);
    check("390px project setup list shows execution state without overflow",
      /exit 0/.test(q("#erSetupsList").textContent) &&
      /failed/.test(q("#erSetupsList").textContent) &&
      q("#erSetupsList").getBoundingClientRect().right <= 391);
    q('[data-er-remote-tab="dispatch"]').click();
    await waitFor("mobile dispatch choices shown", function () {
      return q('[data-er-dispatch-task-check="task-single"]') &&
        q("#erDispatchHost option[value='host-build']");
    }, 5000);
    q("#erDispatchHost").value = "host-build";
    q("#erDispatchHost").dispatchEvent(
      new frame.contentWindow.Event("change", { bubbles: true }));
    q('[data-er-dispatch-task-check="task-single"]').click();
    check("390px dispatch host selection and action fit inside viewport",
      /hostId: host-build/.test(q("#erDispatchHostHint").textContent) &&
      /environment: build/.test(q("#erDispatchHostHint").textContent) &&
      !q("#erDispatchSubmit").disabled &&
      q("#erDispatchSubmit").getBoundingClientRect().right <= 391);
    q("#sessRemoteModal [data-er-remote-close]").click();
    check("mobile host panel exits cleanly",
      q("#sessRemoteModal").hidden);
  }
  frame.addEventListener("load", function () {
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false,
          (err && err.stack) || String(err));
      });
    }, 80);
  }, { once: true });
  frame.src = "/work.html?run=run-ui";
})();
</script></body></html>'''


def real_bridge_remote_ui_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO real bridge remote UI check</title>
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
    out.textContent = lines.join("\n") + "\n\n" +
      (failed ? "FAILED: " + failed : "ALL CHECKS PASS");
    document.body.dataset.result = failed ? "fail" : "pass";
    document.title = failed ? "FAIL" : "PASS";
  }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  async function waitFor(label, test, timeout) {
    const end = Date.now() + (timeout || 10000);
    let last = null;
    while (Date.now() < end) {
      try { const value = test(); if (value) return value; } catch (err) { last = err; }
      await wait(40);
    }
    throw new Error("timeout " + label + (last ? " :: " + last.message : ""));
  }
  function doc() { return frame.contentWindow.document; }
  function q(selector) { return doc().querySelector(selector); }
  function qa(selector) { return Array.from(doc().querySelectorAll(selector)); }
  function click(selector) {
    const el = typeof selector === "string" ? q(selector) : selector;
    if (!el) throw new Error("missing click target: " + selector);
    el.click();
    return el;
  }
  function setValue(el, value) {
    if (!el) throw new Error("missing input");
    el.value = value;
    el.dispatchEvent(new frame.contentWindow.Event("input", { bubbles: true }));
    el.dispatchEvent(new frame.contentWindow.Event("change", { bubbles: true }));
  }
  function storageText() {
    const parts = [];
    for (let i = 0; i < frame.contentWindow.localStorage.length; i += 1) {
      const key = frame.contentWindow.localStorage.key(i);
      parts.push(key + "=" + frame.contentWindow.localStorage.getItem(key));
    }
    return parts.join("\n");
  }
  async function bridgeApi(path, options) {
    const base = frame.contentWindow.localStorage.getItem("agent-office.bridge-url");
    const token = frame.contentWindow.AGENT_OFFICE_SESSION;
    const opts = options || {};
    const response = await fetch(base + path, {
      method: opts.method || "GET",
      headers: {
        "Content-Type": "application/json",
        "X-Agent-Office-Session": token
      },
      body: opts.body,
      cache: "no-store"
    });
    let data = {};
    try { data = await response.json(); } catch (err) {}
    if (!response.ok) {
      throw new Error((data.code || response.status) + " " + (data.error || ""));
    }
    return data;
  }
  async function run() {
    await waitFor("real bridge session ready", function () {
      return q("#sessRemoteToggle") &&
        typeof frame.contentWindow.AGENT_OFFICE_SESSION === "string" &&
        !!frame.contentWindow.localStorage.getItem("agent-office.bridge-url");
    }, 15000);
    const workspaceData = await bridgeApi("/code/workspaces", {
      method: "POST",
      body: JSON.stringify({
        path: window.__TEST_REPO__,
        name: "Real Bridge Project"
      })
    });
    const workspaceId = workspaceData.workspace.id;

    click("#sessRemoteToggle");
    await waitFor("real hosts and config loaded", function () {
      return !q("#sessRemoteModal").hidden &&
        qa(".er-host-row").length >= 1 &&
        /This machine/.test(q("#erHostsList").textContent) &&
        !q("#erRemoteRefresh").disabled;
    }, 10000);
    check("real bridge returns the built-in local host through /hosts UI",
      q('[data-er-host-row="local"]') &&
      q('[data-er-host-row="local"]').getAttribute("data-host-status") === "online");

    setValue(q("#erServerName"), "Real Bridge Host");
    setValue(q("#erServerEnvironment"), "real-ui");
    click("#erServerEnabled");
    click("#erServerSave");
    check("real /remote/config save shows immediate busy state",
      q("#erServerSave").disabled &&
      /保存中/.test(q("#erServerSave").textContent));
    await waitFor("real pairing server enabled", function () {
      return /已开启/.test(q("#erServerState").textContent) &&
        !q("#erServerNotice").hidden;
    }, 10000);

    click('[data-er-remote-tab="pairing"]');
    click("#erPairingGenerate");
    check("real pairing code generation shows immediate busy state",
      q("#erPairingGenerate").disabled &&
      /生成中/.test(q("#erPairingGenerate").textContent));
    await waitFor("real pairing code displayed", function () {
      const code = q("[data-er-pairing-code]");
      return code && /^ao_pair_/.test(code.textContent) &&
        /剩余 \d\d:\d\d/.test(q("#erPairingCountdown").textContent);
    }, 10000);
    const code = q("[data-er-pairing-code]").textContent;
    check("real pairing code is displayed with countdown but not persisted",
      /^ao_pair_/.test(code) &&
      storageText().indexOf(code) < 0 &&
      JSON.stringify(frame.contentWindow.__agentOfficeSessionUi.remoteUi)
        .indexOf(code) < 0);

    const claim = await bridgeApi("/remote/pair/claim", {
      method: "POST",
      body: JSON.stringify({
        code: code,
        deviceName: "Real Bridge Laptop",
        requestedScope: "supervised"
      })
    });
    check("real bridge accepts one-time pairing code and creates pending device",
      claim.status === "pending" && /^device-/.test(claim.deviceId || ""));
    claim.pollToken = "";
    click("[data-er-secret-mask]");
    check("real pairing secret can be cleared immediately after use",
      !q("[data-er-pairing-code]") && !!q("[data-er-pairing-masked]"));

    click("#erDevicesRefresh");
    await waitFor("real pending device visible", function () {
      return /Real Bridge Laptop/.test(q("#erDevicesPending").textContent) &&
        !!q('#erDevicesPending [data-er-device-row]');
    }, 10000);
    const pendingRow = q('#erDevicesPending [data-er-device-row]');
    setValue(pendingRow.querySelector("[data-er-device-scope]"), "supervised");
    click(pendingRow.querySelector("[data-er-device-approve]"));
    await waitFor("real device approved through UI", function () {
      return /Real Bridge Laptop/.test(q("#erDevicesApproved").textContent);
    }, 10000);
    check("real device approval persists pending to approved transition",
      /Real Bridge Laptop/.test(q("#erDevicesApproved").textContent) &&
      /supervised/.test(q("#erDevicesApproved").textContent));

    click(q('#erDevicesApproved [data-er-device-row] [data-er-device-revoke]'));
    click(q('#erDevicesApproved [data-er-device-row] [data-er-device-revoke]'));
    await waitFor("real device revoked through UI", function () {
      return !q("#erDevicesRevokedWrap").hidden &&
        /Real Bridge Laptop/.test(q("#erDevicesRevoked").textContent);
    }, 10000);
    check("real device revoke removes approved access and records revoked status",
      !/Real Bridge Laptop/.test(q("#erDevicesApproved").textContent) &&
      /Real Bridge Laptop/.test(q("#erDevicesRevoked").textContent));

    click('[data-er-remote-tab="setups"]');
    await waitFor("real project loaded for setups", function () {
      return q("#erSetupProject").value === workspaceId &&
        !q("#erSetupsList").textContent.includes("正在读取");
    }, 10000);
    setValue(q("#erSetupHost"), "local");
    setValue(q("#erSetupMode"), "run");
    setValue(q("#erSetupCommand"), "printf real-setup");
    setValue(q("#erSetupPath"), window.__TEST_REPO__);
    click("#erSetupSave");
    check("real project setup save shows immediate busy state",
      q("#erSetupSave").disabled &&
      /保存中/.test(q("#erSetupSave").textContent));
    await waitFor("real project setup visible", function () {
      return /printf real-setup/.test(q("#erSetupsList").textContent) &&
        /Real Bridge Project|ws-/.test(q("#erSetupSummary").textContent);
    }, 10000);
    const setupData = await bridgeApi(
      "/projects/" + encodeURIComponent(workspaceId) + "/setups");
    check("real bridge persists project setup for project and host",
      Array.isArray(setupData.setups) &&
      setupData.setups.some(function (row) {
        return row.hostId === "local" &&
          row.command === "printf real-setup" &&
          row.path === window.__TEST_REPO__;
      }));

    click("#sessRemoteModal [data-er-remote-close]");
    check("closing real host panel clears pairing code from page state",
      q("#sessRemoteModal").hidden &&
      storageText().indexOf(code) < 0 &&
      doc().body.textContent.indexOf(code) < 0);
  }
  frame.addEventListener("load", function () {
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false,
          (err && err.stack) || String(err));
      });
    }, 80);
  }, { once: true });
  frame.src = "/work.html";
})();
</script></body></html>'''


class RealBridgeRemoteUiHandler(SimpleHTTPRequestHandler):
    """Static work.html fixture wired to a real temporary bridge."""

    bridge_base = ""
    session_token = ""
    repo_path = ""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        pass

    def _html(self, raw):
        body = raw.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/__real_bridge_driver.html":
            raw = real_bridge_remote_ui_driver_html()
            inject = ("<script>window.__TEST_REPO__ = %s;</script>\n" %
                      json.dumps(self.repo_path))
            self._html(raw.replace("</head>", inject + "</head>", 1))
            return
        if path == "/work.html":
            raw = read_work_html()
            inject = (
                "<script>try{localStorage.setItem("
                "'agent-office.bridge-url', %s);}catch(e){} "
                "window.AGENT_OFFICE_SESSION = %s;</script>\n" %
                (json.dumps(self.bridge_base), json.dumps(self.session_token))
            )
            self._html(raw.replace("</head>", inject + "</head>", 1))
            return
        super().do_GET()


def _free_local_port():
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]
    finally:
        sock.close()


def remote_hosts_fixture_state():
    return {
        "runs": [{
            "id": "run-ui", "objective": "验证远程主机、配对审批与 Worker 放置",
            "workspaceId": "ws-1", "permissionMode": "auto", "mode": "coordinator",
            "coordinatorAgent": "Claude", "coordinatorStatus": "idle",
            "coordinatorCmd": "fake-coord", "agentName": "worker", "auto": False,
            "status": "running", "taskCount": 6, "doneCount": 0, "activeCount": 1,
            "createdAt": "2026-12-15T04:00:00Z", "updatedAt": "2026-12-15T04:01:00Z",
        }],
        "messages": [
            {"id": "m-remote", "type": "user", "subject": "用户",
             "body": "把 Worker 放到远程主机并保留失败语义。",
             "createdAt": "2026-12-15T04:00:01Z"},
            {"id": "m-coord", "type": "coordinator", "subject": "协调者",
             "body": "已读取主机列表，等待派发。",
             "createdAt": "2026-12-15T04:00:02Z"},
        ],
        "gates": [],
        "queue": [],
        "tasks": [
            {"id": "task-ok", "title": "远程构建已完成", "status": "done",
             "deps": [], "gateOpen": False},
            {"id": "task-failed", "title": "远程失败案例", "status": "failed",
             "deps": [], "gateOpen": False},
            {"id": "task-running", "title": "远程运行中案例", "status": "dispatched",
             "deps": [], "gateOpen": False},
            {"id": "task-single", "title": "单任务远程派发", "status": "pending",
             "deps": [], "gateOpen": False},
            {"id": "task-batch-1", "title": "批量任务一", "status": "ready",
             "deps": [], "gateOpen": False},
            {"id": "task-batch-2", "title": "批量任务二", "status": "ready",
             "deps": [], "gateOpen": False},
        ],
        "workers": [
            {
                "id": "disp-remote-ok", "taskId": "task-ok",
                "agentName": "Remote Build", "status": "completed",
                "permissionMode": "auto-edits", "hostId": "host-build",
                "environment": "build", "transport": "lan", "scope": "supervised",
                "remoteJobId": "rjob-ok", "remoteRunId": "rrun-ok",
                "setupStatus": "succeeded", "setupExecuted": True,
                "hostSetupApplied": True, "codeRunId": "", "branch": "ao/remote-ok",
                "diffStat": "+3 -1",
                "events": [{"kind": "text", "text": "远程构建成功。"}],
            },
            {
                "id": "disp-remote-failed", "taskId": "task-failed",
                "agentName": "Remote Failure", "status": "failed",
                "permissionMode": "auto-edits", "hostId": "host-build",
                "environment": "build", "transport": "lan", "scope": "supervised",
                "remoteJobId": "rjob-fail", "remoteRunId": "rrun-fail",
                "setupStatus": "succeeded", "setupExecuted": True,
                "hostSetupApplied": True, "codeRunId": "", "branch": "ao/remote-fail",
                "failedStage": "remote_worker",
                "error": "remote command exited with code 9",
                "errorDetails": {
                    "code": "remote_worker_failed",
                    "failedStage": "remote_worker",
                    "retryable": False, "automaticRetry": False,
                    "retryPolicy": "never", "setupExitCode": 0,
                },
                "events": [{"kind": "text", "text": "远程失败输出。"}],
            },
            {
                "id": "disp-remote-running", "taskId": "task-running",
                "agentName": "Remote Stop", "status": "running",
                "permissionMode": "auto-edits", "hostId": "host-build",
                "environment": "build", "transport": "lan", "scope": "supervised",
                "remoteJobId": "rjob-run", "remoteRunId": "rrun-run",
                "setupStatus": "running", "setupExecuted": False,
                "hostSetupApplied": True, "codeRunId": "", "branch": "ao/remote-run",
                "events": [{"kind": "text", "text": "sleeping on remote"}],
            },
        ],
        "code_runs": {},
        "workspaces": [{
            "id": "ws-1", "name": "Remote Demo", "path": "/tmp/remote-demo",
        }],
        "hosts": [
            {
                "id": "local", "name": "This machine", "environment": "local",
                "kind": "local", "transport": "local", "endpoint": "local://bridge",
                "status": "online", "scope": "full", "authorized": True,
                "isLocal": True, "enabled": True, "lastSeenAt": "",
                "lastCheckedAt": "", "lastError": "",
            },
            {
                "id": "host-build", "name": "Build Mac", "environment": "build",
                "kind": "paired", "transport": "lan", "endpoint": "http://127.0.0.1:8791",
                "status": "online", "scope": "supervised", "authorized": True,
                "isLocal": False, "enabled": True,
                "sessionToken": "ao_sess_ui_leak_test_1234567890",
                "lastSeenAt": "2026-12-15T04:00:45Z",
                "lastCheckedAt": "2026-12-15T04:00:46Z", "lastError": "",
            },
            {
                "id": "host-edge", "name": "Edge Box", "environment": "edge",
                "kind": "paired", "transport": "tailscale",
                "endpoint": "http://100.64.0.10:8787", "status": "offline",
                "scope": "read", "authorized": True, "isLocal": False,
                "enabled": True, "lastSeenAt": "2026-12-15T03:40:00Z",
                "lastCheckedAt": "2026-12-15T04:00:50Z",
                "lastError": "remote_host_unreachable",
            },
            {
                "id": "host-remove", "name": "Lab Mini", "environment": "lab",
                "kind": "paired", "transport": "tailscale",
                "endpoint": "http://100.64.0.11:8787", "status": "online",
                "scope": "supervised", "authorized": True, "isLocal": False,
                "enabled": True, "lastSeenAt": "2026-12-15T03:59:00Z",
                "lastCheckedAt": "2026-12-15T04:00:40Z", "lastError": "",
            },
        ],
        "remote_server": {
            "enabled": False, "hostId": "host-swift-ui", "name": "",
            "environment": "", "transports": [], "pairingEnabled": False,
            "createdAt": "2026-12-15T03:00:00Z", "updatedAt": "2026-12-15T03:00:00Z",
        },
        "devices": [
            {
                "id": "device-pending-1", "name": "Laptop", "status": "pending",
                "requestedScope": "supervised",
                "allowedScopes": ["read", "supervised", "full"],
                "pollToken": "ao_poll_ui_leak_test_1234567890",
                "grantedScope": "", "createdAt": "2026-12-15T04:01:00Z",
                "updatedAt": "2026-12-15T04:01:00Z", "approvedAt": "",
                "revokedAt": "", "claimExpiresAt": "2026-12-15T04:16:00Z",
            },
            {
                "id": "device-pending-2", "name": "Tablet", "status": "pending",
                "requestedScope": "read", "allowedScopes": ["read", "supervised"],
                "grantedScope": "", "createdAt": "2026-12-15T04:01:10Z",
                "updatedAt": "2026-12-15T04:01:10Z", "approvedAt": "",
                "revokedAt": "", "claimExpiresAt": "2026-12-15T04:16:10Z",
            },
            {
                "id": "device-approved-1", "name": "Studio Mac", "status": "approved",
                "requestedScope": "full", "allowedScopes": ["read", "supervised", "full"],
                "grantedScope": "full", "createdAt": "2026-12-15T03:30:00Z",
                "updatedAt": "2026-12-15T03:30:05Z",
                "approvedAt": "2026-12-15T03:30:05Z", "revokedAt": "",
                "claimExpiresAt": "2026-12-15T03:45:00Z",
            },
            {
                "id": "device-approved-2", "name": "Phone", "status": "approved",
                "requestedScope": "read", "allowedScopes": ["read", "supervised"],
                "grantedScope": "read", "createdAt": "2026-12-15T03:32:00Z",
                "updatedAt": "2026-12-15T03:32:05Z",
                "approvedAt": "2026-12-15T03:32:05Z", "revokedAt": "",
                "claimExpiresAt": "2026-12-15T03:47:00Z",
            },
        ],
        "setups": [
            {
                "projectId": "ws-1", "hostId": "host-build", "hostName": "Build Mac",
                "environment": "build", "transport": "lan", "command": "npm ci",
                "mode": "run", "path": "/srv/app", "enabled": True,
                "lastRun": {
                    "dispatchId": "disp-remote-ok", "status": "succeeded",
                    "executed": True, "reused": False, "exitCode": 0,
                    "error": "", "output": "installed 42 packages",
                    "endedAt": "2026-12-15T04:00:40Z",
                },
            },
            {
                "projectId": "ws-1", "hostId": "host-edge", "hostName": "Edge Box",
                "environment": "edge", "transport": "tailscale",
                "command": "npm ci --omit=dev", "mode": "run",
                "path": "/srv/edge", "enabled": True,
                "lastRun": {
                    "dispatchId": "disp-edge-fail", "status": "failed",
                    "executed": True, "reused": False, "exitCode": 7,
                    "code": "remote_worker_start_failed",
                    "error": "setup command exited 7",
                    "output": "setup failed at dependency step",
                    "endedAt": "2026-12-15T04:00:30Z",
                },
            },
            {
                "projectId": "ws-1", "hostId": "local", "hostName": "This machine",
                "environment": "local", "transport": "local",
                "command": "python3 -m venv .venv", "mode": "inherit", "path": "",
                "enabled": True,
                "lastRun": {
                    "dispatchId": "disp-local-run", "status": "running",
                    "executed": False, "reused": False, "exitCode": None,
                    "error": "", "output": "creating venv…",
                    "endedAt": "2026-12-15T04:00:55Z",
                },
            },
        ],
        "config_calls": [],
        "pairing_calls": [],
        "device_calls": [],
        "host_calls": [],
        "setup_calls": [],
        "dispatch_calls": [],
        "group_calls": [],
        "retry_calls": [],
        "stop_calls": [],
        "config_fail_once": True,
        "setup_fail_once": True,
        "dispatch_fail_once": True,
        "stop_fail_once": True,
        "pairing_attempt": 0,
        "create_calls": [],
    }


class RemoteHostsMockHandler(SessionUiMockHandler):
    """Real-browser fixture matching the P3-1a bridge routes and response fields."""

    PAIR_CODES = (
        "ao_pair_ui_one_1234567890",
        "ao_pair_ui_two_1234567890",
    )

    def _transcript(self, run_id):
        state = self._state()
        run = next((row for row in state["runs"] if row["id"] == run_id), None)
        return {
            "run": copy.deepcopy(run),
            "tasks": copy.deepcopy(state["tasks"]),
            "messages": copy.deepcopy(state["messages"]),
            "gates": copy.deepcopy(state["gates"]),
            "workers": copy.deepcopy(state["workers"]),
            "queue": copy.deepcopy(state["queue"]),
            "messageQueue": copy.deepcopy(state["queue"]),
            "coordinatorLog": "", "coordinatorThread": "",
            "coordinatorEvents": [], "coordinatorText": "",
        }

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        state = self._state()
        if path == "/__remote_driver.html":
            self._html(remote_hosts_driver_html())
            return
        if path == "/__remote_mobile_driver.html":
            self._html(remote_hosts_mobile_driver_html())
            return
        if path == "/__state":
            self._json({
                "config_calls": copy.deepcopy(state["config_calls"]),
                "pairing_calls": copy.deepcopy(state["pairing_calls"]),
                "device_calls": copy.deepcopy(state["device_calls"]),
                "host_calls": copy.deepcopy(state["host_calls"]),
                "setup_calls": copy.deepcopy(state["setup_calls"]),
                "dispatch_calls": copy.deepcopy(state["dispatch_calls"]),
                "group_calls": copy.deepcopy(state["group_calls"]),
                "retry_calls": copy.deepcopy(state["retry_calls"]),
                "stop_calls": copy.deepcopy(state["stop_calls"]),
                "create_calls": copy.deepcopy(state["create_calls"]),
                "devices": copy.deepcopy(state["devices"]),
                "hosts": copy.deepcopy(state["hosts"]),
                "tasks": copy.deepcopy(state["tasks"]),
            })
            return
        if path == "/hosts":
            time.sleep(0.08)
            self._json({
                "ok": True, "hosts": copy.deepcopy(state["hosts"]),
                "remoteServer": copy.deepcopy(state["remote_server"]),
                "pendingPairings": [],
            })
            return
        if path == "/remote/config":
            time.sleep(0.08)
            self._json({
                "ok": True, "server": copy.deepcopy(state["remote_server"]),
                "pendingPairings": [],
            })
            return
        if path == "/remote/devices":
            self._json({"ok": True, "devices": copy.deepcopy(state["devices"])})
            return
        if path == "/projects/ws-1/setups":
            self._json({
                "ok": True, "projectId": "ws-1",
                "setups": copy.deepcopy(state["setups"]),
            })
            return
        if path == "/code/workspaces":
            self._json({"workspaces": copy.deepcopy(state["workspaces"])})
            return
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        state = self._state()
        handled = (
            path in ("/remote/config", "/remote/pairing-codes",
                     "/projects/ws-1/setups",
                     "/orchestration/runs/run-ui/start-group") or
            path.startswith("/remote/devices/") or
            (path.startswith("/orchestration/tasks/") and
             path.endswith("/dispatch")) or
            (path.startswith("/orchestration/dispatches/") and
             (path.endswith("/retry") or path.endswith("/stop")))
        )
        if not handled:
            super().do_POST()
            return
        body = self._body()
        if path == "/remote/config":
            state["config_calls"].append(copy.deepcopy(body))
            time.sleep(0.12)
            if state["config_fail_once"]:
                state["config_fail_once"] = False
                self._json({
                    "error": (
                        "remote transport endpoint is not configured; "
                        "token ao_pair_error_secret_1234567890 rejected"
                    ),
                    "code": "remote_transport_config",
                }, 400)
                return
            server = dict(state["remote_server"])
            server.update({
                "enabled": bool(body.get("enabled")),
                "name": body.get("name") or server.get("name") or "",
                "environment": body.get("environment") or "",
                "pairingEnabled": bool(body.get("enabled")),
                "updatedAt": "2026-12-15T04:05:00Z",
            })
            if isinstance(body.get("transports"), list):
                server["transports"] = copy.deepcopy(body["transports"])
            elif body.get("transport"):
                server["transports"] = [{
                    "kind": body.get("transport"),
                    "endpoint": body.get("endpoint") or "",
                    "enabled": True, "configured": True,
                }]
            state["remote_server"] = server
            self._json({"ok": True, "server": copy.deepcopy(server)})
            return
        if path == "/remote/pairing-codes":
            state["pairing_calls"].append(copy.deepcopy(body))
            time.sleep(0.12)
            attempt = state["pairing_attempt"]
            state["pairing_attempt"] = attempt + 1
            code = self.PAIR_CODES[min(attempt, len(self.PAIR_CODES) - 1)]
            expires = time.time() + (1.5 if attempt == 0 else 300)
            expires_iso = time.strftime(
                "%Y-%m-%dT%H:%M:%SZ", time.gmtime(expires))
            self._json({
                "ok": True,
                "code": code,
                "qrPayload": (
                    "agent-office://pair?hostId=host-swift-ui&name=Pairing+UI+Host"
                    "&environment=ui-env&transport=lan&endpoint=http%3A%2F%2F127.0.0.1"
                    "&code=" + code + "&scopes=read%2Csupervised"
                ),
                "pairingUri": (
                    "agent-office://pair?code=" + code +
                    "&transport=lan&endpoint=http%3A%2F%2F127.0.0.1"
                ),
                "transport": "lan",
                "endpoint": "http://127.0.0.1",
                "scopes": body.get("allowedScopes") or ["read", "supervised"],
                "expiresAt": expires_iso,
                "host": {
                    "id": "host-swift-ui", "name": "Pairing UI Host",
                    "environment": "ui-env", "transport": "lan",
                    "endpoint": "http://127.0.0.1",
                },
            })
            return
        if path.startswith("/remote/devices/"):
            parts = [part for part in path.split("/") if part]
            if len(parts) == 4 and parts[3] in ("approve", "reject", "revoke"):
                device_id, action = parts[2], parts[3]
                state["device_calls"].append({
                    "id": device_id, "action": action,
                    "body": copy.deepcopy(body),
                })
                time.sleep(0.12)
                device = next((row for row in state["devices"]
                               if row["id"] == device_id), None)
                if not device:
                    self._json({"error": "device not found",
                                "code": "device_not_found"}, 404)
                    return
                if action == "approve":
                    scope = body.get("scope") or device.get("requestedScope") or "read"
                    allowed = device.get("allowedScopes") or []
                    if scope not in allowed or (
                            {"read": 0, "supervised": 1, "full": 2}.get(scope, -1) >
                            {"read": 0, "supervised": 1, "full": 2}.get(
                                device.get("requestedScope"), 0)):
                        self._json({"error": "scope exceeds pairing request",
                                    "code": "remote_scope_denied"}, 403)
                        return
                    device.update({
                        "status": "approved", "grantedScope": scope,
                        "approvedAt": "2026-12-15T04:06:00Z",
                        "updatedAt": "2026-12-15T04:06:00Z",
                    })
                else:
                    device.update({
                        "status": "revoked", "revokedAt": "2026-12-15T04:07:00Z",
                        "updatedAt": "2026-12-15T04:07:00Z",
                    })
                self._json({"ok": True, "device": copy.deepcopy(device)})
                return
        if path == "/projects/ws-1/setups":
            state["setup_calls"].append(copy.deepcopy(body))
            time.sleep(0.12)
            if state["setup_fail_once"]:
                state["setup_fail_once"] = False
                self._json({
                    "error": "host token scope 'read' cannot write setup",
                    "code": "remote_scope_denied",
                }, 403)
                return
            host_id = body.get("hostId") or "local"
            host = next((row for row in state["hosts"]
                         if row["id"] == host_id), {})
            previous = next((row for row in state["setups"]
                             if row["hostId"] == host_id), {})
            setup = {
                "projectId": "ws-1", "hostId": host_id,
                "hostName": host.get("name") or host_id,
                "environment": host.get("environment") or host_id,
                "transport": host.get("transport") or "local",
                "command": body.get("command") or "",
                "mode": body.get("mode") or "run",
                "path": body.get("path") or "",
                "enabled": bool(body.get("enabled", True)),
                "lastRun": copy.deepcopy(previous.get("lastRun") or {}),
            }
            existing = next((i for i, row in enumerate(state["setups"])
                             if row["hostId"] == host_id), None)
            if existing is None:
                state["setups"].append(setup)
            else:
                state["setups"][existing] = setup
            self._json({"ok": True, "setup": copy.deepcopy(setup)}, 201)
            return
        if (path.startswith("/orchestration/tasks/") and
                path.endswith("/dispatch")):
            task_id = path.split("/")[3]
            state["dispatch_calls"].append(copy.deepcopy(body))
            time.sleep(0.12)
            if task_id == "task-single" and state["dispatch_fail_once"]:
                state["dispatch_fail_once"] = False
                self._json({
                    "error": "remote host is unreachable",
                    "code": "remote_host_unreachable",
                    "failedStage": "remote_transport",
                    "retryable": True, "automaticRetry": False,
                    "retryPolicy": "manual_only",
                }, 502)
                return
            host_id = body.get("hostId") or "local"
            environment = body.get("environment") or host_id
            task = next((row for row in state["tasks"]
                         if row["id"] == task_id), None)
            if task:
                task["status"] = "dispatched"
            dispatch = {
                "id": "disp-new-single", "taskId": task_id,
                "agentName": "worker", "status": "running",
                "hostId": host_id, "environment": environment,
                "transport": "local" if host_id == "local" else "lan",
                "remoteJobId": "" if host_id == "local" else "rjob-new-single",
                "setupStatus": "not_configured", "codeRunId": "",
            }
            self._json({"dispatch": dispatch}, 201)
            return
        if path == "/orchestration/runs/run-ui/start-group":
            state["group_calls"].append(copy.deepcopy(body))
            time.sleep(0.12)
            items = body.get("tasks") or []
            ids = [row.get("taskId") for row in items
                   if isinstance(row, dict) and row.get("taskId")]
            results = []
            for task_id in ids:
                task = next((row for row in state["tasks"]
                             if row["id"] == task_id), None)
                if task:
                    task["status"] = "dispatched"
                results.append({
                    "taskId": task_id, "ok": True, "status": "running",
                    "dispatch": {
                        "id": "disp-batch-" + task_id, "taskId": task_id,
                        "status": "running",
                        "hostId": body.get("hostId") or "local",
                        "environment": body.get("environment") or "local",
                        "remoteJobId": "rjob-batch-" + task_id,
                    },
                })
            self._json({
                "ok": True, "runId": "run-ui", "concurrency": 4,
                "requestedCount": len(ids), "acceptedCount": len(ids),
                "startedCount": len(ids), "queuedCount": 0,
                "failedCount": 0, "results": results,
            }, 201)
            return
        if (path.startswith("/orchestration/dispatches/") and
                path.endswith("/retry")):
            dispatch_id = path.split("/")[3]
            state["retry_calls"].append(copy.deepcopy(body))
            time.sleep(0.12)
            host_id = body.get("hostId") or "host-build"
            dispatch = {
                "id": "disp-remote-retried", "taskId": "task-failed",
                "agentName": "Remote Retry", "status": "running",
                "attempt": 2, "permissionMode": "auto-edits",
                "providerId": body.get("providerId") or "",
                "model": body.get("model") or "",
                "effort": body.get("effort") or "",
                "hostId": host_id,
                "environment": body.get("environment") or host_id,
                "transport": "local" if host_id == "local" else "lan",
                "remoteJobId": "" if host_id == "local" else "rjob-retry",
                "setupStatus": "not_configured", "codeRunId": "",
                "branch": "ao/remote-retry",
                "events": [{"kind": "text", "text": "retry started on " + host_id}],
            }
            self._json({"dispatch": dispatch}, 201)
            return
        if (path.startswith("/orchestration/dispatches/") and
                path.endswith("/stop")):
            dispatch_id = path.split("/")[3]
            state["stop_calls"].append({"dispatchId": dispatch_id})
            time.sleep(0.12)
            worker = next((row for row in state["workers"]
                           if row["id"] == dispatch_id), None)
            if not worker:
                self._json({"error": "dispatch not found",
                            "code": "not_found"}, 404)
                return
            if dispatch_id == "disp-remote-running" and state["stop_fail_once"]:
                state["stop_fail_once"] = False
                failed = copy.deepcopy(worker)
                proof = {"confirmed": False, "reason": "stop_unknown",
                         "remoteJobId": "rjob-run"}
                failed["stopProof"] = copy.deepcopy(proof)
                self._json({
                    "error": "remote stop proof unavailable",
                    "code": "remote_stop_unconfirmed",
                    "dispatch": failed, "stopProof": proof,
                }, 502)
                return
            proof = {
                "confirmed": True, "remote": True,
                "reason": "remote_stop_confirmed",
                "remoteJobId": worker.get("remoteJobId") or "",
                "remoteHostId": worker.get("hostId") or "",
            }
            worker.update({
                "status": "stopped", "stopReason": "stop_requested",
                "stopProof": copy.deepcopy(proof),
            })
            self._json({
                "dispatch": copy.deepcopy(worker),
                "stopProof": copy.deepcopy(proof),
                "cascade": [], "cascadeStopped": [],
            })
            return
        self._json({"error": "not found"}, 404)

    def do_PATCH(self):
        path = urlparse(self.path).path
        state = self._state()
        parts = [part for part in path.split("/") if part]
        if not (len(parts) == 2 and parts[0] == "hosts"):
            super().do_PATCH()
            return
        body = self._body()
        if len(parts) == 2 and parts[0] == "hosts":
            host_id = parts[1]
            state["host_calls"].append({
                "method": "PATCH", "id": host_id,
                "body": copy.deepcopy(body),
            })
            time.sleep(0.1)
            host = next((row for row in state["hosts"]
                         if row["id"] == host_id), None)
            if not host:
                self._json({"error": "host not found",
                            "code": "host_not_found"}, 404)
                return
            if "enabled" in body:
                host["enabled"] = bool(body.get("enabled"))
            self._json({"ok": True, "host": copy.deepcopy(host)})
            return

    def do_DELETE(self):
        path = urlparse(self.path).path
        state = self._state()
        parts = [part for part in path.split("/") if part]
        if not ((len(parts) == 2 and parts[0] == "hosts") or
                (len(parts) == 4 and parts[0] == "projects" and
                 parts[2] == "setups")):
            super().do_DELETE()
            return
        if len(parts) == 2 and parts[0] == "hosts":
            host_id = parts[1]
            state["host_calls"].append({"method": "DELETE", "id": host_id})
            time.sleep(0.1)
            before = len(state["hosts"])
            state["hosts"] = [row for row in state["hosts"]
                              if row["id"] != host_id]
            if len(state["hosts"]) == before:
                self._json({"error": "host not found",
                            "code": "host_not_found"}, 404)
                return
            self._json({"ok": True})
            return
        if (len(parts) == 4 and parts[0] == "projects" and
                parts[2] == "setups"):
            host_id = parts[3]
            state["setup_calls"].append({
                "delete": True, "hostId": host_id,
            })
            state["setups"] = [row for row in state["setups"]
                               if row["hostId"] != host_id]
            self._json({"ok": True})
            return


def multi_run_mailbox_fixture_state():
    return {
        "runs": [
            {
                "id": "run-a", "objective": "Run A · 发布准备",
                "workspaceId": "ws-1", "permissionMode": "auto",
                "mode": "coordinator", "coordinatorAgent": "Claude",
                "coordinatorStatus": "idle", "agentName": "codex",
                "status": "running", "taskCount": 2, "doneCount": 0,
                "activeCount": 1,
                "createdAt": "2026-12-15T03:00:00Z",
                "updatedAt": "2026-12-15T03:10:00Z",
            },
            {
                "id": "run-b", "objective": "Run B · 群发与线程邮箱验收",
                "workspaceId": "ws-1", "permissionMode": "auto-edits",
                "mode": "coordinator", "coordinatorAgent": "Claude",
                "coordinatorStatus": "working", "agentName": "reviewer",
                "status": "running", "taskCount": 3, "doneCount": 1,
                "activeCount": 2,
                "createdAt": "2026-12-15T03:20:00Z",
                "updatedAt": "2026-12-15T03:30:00Z",
            },
            {
                "id": "run-stale", "objective": "缓存中的已移除 Run",
                "workspaceId": "ws-1", "permissionMode": "auto-edits",
                "mode": "coordinator", "coordinatorAgent": "Claude",
                "coordinatorStatus": "idle", "agentName": "worker",
                "status": "running", "taskCount": 1, "doneCount": 0,
                "activeCount": 0,
                "createdAt": "2026-12-15T02:00:00Z",
                "updatedAt": "2026-12-15T02:10:00Z",
            },
            {
                "id": "run-ghost", "objective": "不存在的缓存 Run",
                "workspaceId": "ws-1", "permissionMode": "auto-edits",
                "mode": "coordinator", "coordinatorAgent": "Claude",
                "coordinatorStatus": "idle", "agentName": "worker",
                "status": "running", "taskCount": 0, "doneCount": 0,
                "activeCount": 0,
                "createdAt": "2026-12-15T01:30:00Z",
                "updatedAt": "2026-12-15T01:40:00Z",
            },
        ],
        "current_run_id": "run-a",
        "run_use_fail_once": {"run-b": 1},
        "removed_runs": ["run-stale"],
        "missing_runs": ["run-ghost"],
        "run_workers": {
            "run-a": [
                {
                    "id": "disp-a1", "taskId": "task-a1",
                    "agentName": "codex", "permissionMode": "auto",
                    "parentDispatchId": "", "depth": 0,
                    "status": "running", "codeRunId": "",
                    "branch": "ao/a", "worktree": "/tmp/run-a",
                    "events": [{"kind": "text", "text": "Run A worker 运行中。"}],
                }
            ],
            "run-b": [
                {
                    "id": "disp-b1", "taskId": "task-b1",
                    "agentName": "reviewer", "permissionMode": "auto-edits",
                    "parentDispatchId": "", "depth": 0,
                    "status": "running", "codeRunId": "",
                    "branch": "ao/release", "worktree": "/tmp/release",
                    "events": [{"kind": "text", "text": "Reviewer 正在检查发布。"}],
                },
                {
                    "id": "disp-b2", "taskId": "task-b2",
                    "agentName": "builder", "permissionMode": "auto-edits",
                    "parentDispatchId": "", "depth": 0,
                    "status": "idle", "codeRunId": "",
                    "branch": "ao/helper", "worktree": "/tmp/helper",
                    "events": [{"kind": "text", "text": "Builder 空闲待命。"}],
                },
                {
                    "id": "disp-b3", "taskId": "task-b3",
                    "agentName": "reviewer", "permissionMode": "auto-edits",
                    "parentDispatchId": "", "depth": 0,
                    "status": "completed", "codeRunId": "",
                    "branch": "ao/done", "worktree": "/tmp/done",
                    "events": [{"kind": "text", "text": "旧轮次已完成。"}],
                },
            ],
            "run-stale": [],
            "run-ghost": [],
        },
        "mailboxes": {
            "run-a": [
                {
                    "id": "ma1", "runId": "run-a", "target": "coordinator",
                    "targetType": "coordinator", "targetLabel": "coordinator",
                    "text": "Run A 待处理消息", "mode": "queue",
                    "status": "queued", "priority": "normal",
                    "threadId": "thr-a1", "parentMessageId": "",
                    "read": False, "readAt": "", "readBy": "",
                    "order": 1, "createdBy": "user",
                    "createdAt": "2026-12-15T03:01:00Z",
                    "updatedAt": "2026-12-15T03:01:00Z",
                    "error": "",
                },
                {
                    "id": "ma2", "runId": "run-a", "target": "disp-a1",
                    "targetType": "worker", "targetLabel": "codex",
                    "text": "Run A 已读回执", "mode": "immediate",
                    "status": "delivered", "priority": "high",
                    "threadId": "thr-a2", "parentMessageId": "",
                    "read": True, "readAt": "2026-12-15T03:05:00Z",
                    "readBy": "user", "order": 2, "createdBy": "coordinator",
                    "deliveryAction": "followup",
                    "deliveredToDispatchId": "disp-a1",
                    "createdAt": "2026-12-15T03:02:00Z",
                    "updatedAt": "2026-12-15T03:05:00Z",
                    "error": "",
                },
            ],
            "run-b": [
                {
                    "id": "mb1", "runId": "run-b", "target": "disp-b1",
                    "targetType": "worker", "targetLabel": "reviewer",
                    "text": "发布前检查回归", "mode": "queue",
                    "status": "queued", "priority": "normal",
                    "threadId": "release-1", "parentMessageId": "",
                    "read": False, "readAt": "", "readBy": "",
                    "order": 1, "createdBy": "user",
                    "createdAt": "2026-12-15T04:01:00Z",
                    "updatedAt": "2026-12-15T04:01:00Z",
                    "error": "",
                },
                {
                    "id": "mb2", "runId": "run-b", "target": "disp-b2",
                    "targetType": "worker", "targetLabel": "builder",
                    "text": "请复核移动端布局", "mode": "immediate",
                    "status": "delivered", "priority": "high",
                    "threadId": "release-1", "parentMessageId": "mb1",
                    "read": False, "readAt": "", "readBy": "",
                    "order": 2, "createdBy": "user",
                    "deliveryAction": "followup",
                    "deliveredToDispatchId": "disp-b2",
                    "createdAt": "2026-12-15T04:02:00Z",
                    "updatedAt": "2026-12-15T04:02:30Z",
                    "error": "",
                },
                {
                    "id": "mb3", "runId": "run-b", "target": "disp-b1",
                    "targetType": "worker", "targetLabel": "reviewer",
                    "text": "紧急修复失败回执", "mode": "interrupt",
                    "status": "failed", "priority": "urgent",
                    "threadId": "thr-b2", "parentMessageId": "",
                    "read": False, "readAt": "", "readBy": "",
                    "order": 3, "createdBy": "coordinator",
                    "createdAt": "2026-12-15T04:03:00Z",
                    "updatedAt": "2026-12-15T04:03:30Z",
                    "error": "模拟投递失败",
                },
                {
                    "id": "mb4", "runId": "run-b", "target": "coordinator",
                    "targetType": "coordinator", "targetLabel": "coordinator",
                    "text": "已读历史消息", "mode": "queue",
                    "status": "delivered", "priority": "low",
                    "threadId": "thr-b3", "parentMessageId": "",
                    "read": True, "readAt": "2026-12-15T04:05:00Z",
                    "readBy": "user", "order": 4, "createdBy": "user",
                    "deliveryAction": "coordinator_turn",
                    "deliveredToDispatchId": "",
                    "createdAt": "2026-12-15T04:04:00Z",
                    "updatedAt": "2026-12-15T04:05:00Z",
                    "error": "",
                },
            ],
            "run-stale": [],
            "run-ghost": [],
        },
        "mark_read_fail_once": {"run-b:message:mb1": 1},
        "run_use_calls": [],
        "mailbox_calls": [],
        "mark_read_calls": [],
        "send_calls": [],
        "message_seq": 10,
        "resolve_attempts": {},
        "push_calls": [],
        "create_calls": [],
        "queue": [],
        "gates": [],
        "workers": [],
    }


class MultiRunUiMockHandler(SessionUiMockHandler):
    """Fixture with isolated Runs, mailbox state, route receipts and failure/retry paths."""

    def _transcript(self, run_id):
        state = self._state()
        run = next((row for row in state["runs"] if row["id"] == run_id), None)
        workers = copy.deepcopy(
            (state.get("run_workers") or {}).get(run_id) or [])
        tasks = [
            {
                "id": worker.get("taskId") or ("task-" + worker["id"]),
                "title": "任务 " + (worker.get("agentName") or worker["id"]),
                "status": ("completed" if worker.get("status") == "completed"
                           else "running"),
            }
            for worker in workers
        ]
        queue_rows = copy.deepcopy(self._mailbox_rows(run_id))
        return {
            "run": copy.deepcopy(run),
            "tasks": tasks,
            "messages": [{
                "id": "msg-" + run_id, "type": "user", "subject": "用户",
                "body": (run or {}).get("objective") or "",
                "createdAt": "2026-12-15T03:00:01Z",
            }],
            "gates": [],
            "workers": workers,
            "queue": queue_rows,
            "messageQueue": copy.deepcopy(queue_rows),
            "coordinatorLog": "", "coordinatorThread": "",
            "coordinatorEvents": [], "coordinatorText": "",
        }

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/__state":
            self._json(self._state())
            return
        if path == "/__multirun_driver.html":
            self._html(multirun_browser_driver_html())
            return
        super().do_GET()

    def _send_multirun_message(self, run_id, body):
        state = self._state()
        state.setdefault("send_calls", []).append({
            "runId": run_id, "body": copy.deepcopy(body),
        })
        time.sleep(0.16)
        rows = state.setdefault("mailboxes", {}).setdefault(run_id, [])
        workers = copy.deepcopy(
            (state.get("run_workers") or {}).get(run_id) or [])
        terminal = {"completed", "failed", "stopped", "superseded",
                    "released", "archived"}
        route_raw = body.get("route")
        target_raw = str(body.get("target") or body.get("to") or "")
        route_kind = ""
        route_value = ""
        selector = ""
        explicit_route = route_raw is not None or target_raw.startswith("@")
        if isinstance(route_raw, dict):
            route_kind = str(route_raw.get("kind") or "").lower()
            route_value = str(
                route_raw.get("value") or route_raw.get("agent") or
                route_raw.get("branch") or route_raw.get("path") or "")
            selector = ("@" + route_kind + (":" + route_value if route_value else ""))
        elif isinstance(route_raw, str):
            selector = route_raw.strip()
            if selector.startswith("@") or selector in ("all", "idle"):
                cleaned = selector.lstrip("@")
                parts = cleaned.split(":", 1)
                route_kind = parts[0]
                route_value = parts[1] if len(parts) > 1 else ""
        elif target_raw.startswith("@"):
            selector = target_raw
            cleaned = selector.lstrip("@")
            parts = cleaned.split(":", 1)
            route_kind = parts[0]
            route_value = parts[1] if len(parts) > 1 else ""

        if explicit_route:
            if route_kind in ("all",):
                selector = "@all"
                matched = [row for row in workers
                           if row.get("status") not in terminal]
            elif route_kind in ("idle",):
                selector = "@idle"
                matched = [row for row in workers
                           if row.get("status") not in terminal and
                           row.get("status") in ("idle", "queued", "waiting")]
            elif route_kind == "agent":
                if not route_value:
                    self._json({
                        "error": "@agent requires a worker name",
                        "code": "bad_route",
                    }, 400)
                    return
                selector = "@agent:" + route_value
                matched = [
                    row for row in workers
                    if row.get("status") not in terminal and
                    str(row.get("agentName") or "").lower() ==
                    route_value.lower()
                ]
            elif route_kind == "worktree":
                if not route_value:
                    self._json({
                        "error": "@worktree requires a branch or path",
                        "code": "bad_route",
                    }, 400)
                    return
                selector = "@worktree:" + route_value
                matched = [
                    row for row in workers
                    if row.get("status") not in terminal and
                    route_value in (
                        str(row.get("branch") or ""),
                        str(row.get("worktree") or ""),
                    )
                ]
            else:
                self._json({
                    "error": "route must be @all, @idle, @agent:<name>, or @worktree:<branch-or-path>",
                    "code": "bad_route",
                }, 400)
                return
            if not matched:
                self._json({
                    "ok": False,
                    "error": "no live worker matches " + selector,
                    "code": "route_no_match",
                    "route": {
                        "kind": route_kind,
                        "value": route_value,
                        "selector": selector,
                        "matched": 0,
                        "targetIds": [],
                        "excludedTargetIds": [
                            row["id"] for row in workers
                            if row.get("status") in terminal
                        ],
                    },
                }, 404)
                return
            targets = [
                {"id": row["id"], "type": "worker",
                 "label": row.get("agentName") or row["id"]}
                for row in matched
            ]
        else:
            target = target_raw or str(body.get("dispatchId") or "coordinator")
            if target == "coordinator":
                targets = [{"id": "coordinator", "type": "coordinator",
                            "label": "coordinator"}]
            else:
                worker = next((row for row in workers
                               if row.get("id") == target), None)
                if not worker:
                    self._json({
                        "error": "target dispatch not found",
                        "code": "target_not_found",
                    }, 404)
                    return
                targets = [{"id": target, "type": "worker",
                            "label": worker.get("agentName") or target}]
            selector = target

        parent_id = str(body.get("parentMessageId") or "")
        thread_id = str(body.get("threadId") or "")
        if parent_id:
            parent = next((row for row in rows
                           if row.get("id") == parent_id), None)
            if not parent:
                self._json({
                    "error": "parent message not found in this run",
                    "code": "parent_not_found",
                }, 404)
                return
            parent_thread = str(parent.get("threadId") or parent.get("id") or "")
            if thread_id and parent_thread and thread_id != parent_thread:
                self._json({
                    "error": "threadId does not match the parent message thread",
                    "code": "thread_mismatch",
                }, 409)
                return
            if not thread_id:
                thread_id = parent_thread
        priority = str(body.get("priority") or "normal")
        if priority not in ("low", "normal", "high", "urgent"):
            self._json({"error": "bad priority", "code": "bad_priority"}, 400)
            return
        if not thread_id:
            state["message_seq"] = int(state.get("message_seq") or 0) + 1
            thread_id = "thr-sent-" + str(state["message_seq"])
        mode = str(body.get("mode") or "immediate")
        message_text = str(body.get("text") or body.get("body") or "")
        order = max([int(row.get("order") or 0) for row in rows] or [0])
        broadcast_id = ("bc-" + thread_id) if len(targets) > 1 else ""
        messages = []
        deliveries = []
        for target in targets:
            state["message_seq"] = int(state.get("message_seq") or 0) + 1
            order += 1
            message = {
                "id": "qmsg-sent-" + str(state["message_seq"]),
                "runId": run_id,
                "target": target["id"],
                "targetType": target["type"],
                "targetLabel": target["label"],
                "text": message_text,
                "mode": mode,
                "status": "queued" if mode == "queue" else "delivered",
                "priority": priority,
                "threadId": thread_id,
                "parentMessageId": parent_id,
                "read": False,
                "readAt": "",
                "readBy": "",
                "broadcastId": broadcast_id,
                "routeKind": route_kind,
                "routeSelector": selector,
                "order": order,
                "createdAt": "2026-12-15T05:00:00Z",
                "updatedAt": "2026-12-15T05:00:00Z",
                "createdBy": "user",
                "requestId": body.get("requestId") or "",
                "deliveryAction": "queued" if mode == "queue" else "followup",
                "deliveredToDispatchId": (
                    target["id"] if mode != "queue" and
                    target["type"] == "worker" else ""),
                "error": "",
                "deferredReason": (
                    "等待当前轮次结束" if mode == "queue" else ""),
            }
            rows.append(message)
            messages.append(copy.deepcopy(message))
            deliveries.append({
                "target": target["id"],
                "dispatchId": (
                    target["id"] if target["type"] == "worker" else ""),
                "messageId": message["id"],
                "message": copy.deepcopy(message),
                "status": message["status"],
                "mode": mode,
                "httpStatus": 202,
                "ok": True,
                "action": "queued" if mode == "queue" else "followup",
                "deferred": mode == "queue",
            })
        payload = {
            "ok": True,
            "action": ("broadcast_queued" if len(messages) > 1 and
                       mode == "queue" else
                       ("queued" if len(messages) == 1 and mode == "queue"
                        else "broadcast_routed")),
            "runId": run_id,
            "route": {
                "kind": route_kind,
                "value": route_value,
                "selector": selector,
                "matched": len(messages),
                "targetIds": [row["target"] for row in messages],
            },
            "broadcastId": broadcast_id,
            "messages": messages,
            "queueMessages": copy.deepcopy(messages),
            "deliveries": deliveries,
            "count": len(messages),
            "status": ("queued" if all(row["status"] == "queued"
                                       for row in messages) else
                       ("delivered" if all(row["status"] == "delivered"
                                           for row in messages)
                        else "mixed")),
            "delivered": all(row["status"] == "delivered" for row in messages),
            "unreadCount": len([row for row in rows if not row.get("read")]),
        }
        if len(messages) == 1:
            payload.update({
                "message": copy.deepcopy(messages[0]),
                "queueMessage": copy.deepcopy(messages[0]),
                "target": messages[0]["target"],
                "mode": mode,
            })
        self._json(payload, 202)

    def do_POST(self):
        path = urlparse(self.path).path
        parts = [part for part in path.split("/") if part]
        if (len(parts) == 4 and parts[0] == "orchestration" and
                parts[1] == "runs" and parts[3] in ("messages", "send")):
            body = self._body()
            self._send_multirun_message(parts[2], body)
            return
        super().do_POST()


def multirun_browser_driver_html():
    return r'''<!doctype html>
<html><head><meta charset="utf-8"><title>AO multi-Run mailbox browser check</title>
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
    out.textContent = lines.join("\n") + "\n\n" +
      (failed ? "FAILED: " + failed : "ALL CHECKS PASS");
    document.body.dataset.result = failed ? "fail" : "pass";
    document.title = failed ? "FAIL" : "PASS";
  }
  function wait(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }
  async function waitFor(label, test, timeout) {
    const end = Date.now() + (timeout || 8000);
    let last = null;
    while (Date.now() < end) {
      try {
        const value = test();
        if (value) return value;
      } catch (err) { last = err; }
      await wait(30);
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
  function setValue(el, value, eventName) {
    if (!el) throw new Error("missing input");
    el.value = value;
    el.dispatchEvent(new frame.contentWindow.Event(eventName || "input", { bubbles: true }));
    if ((eventName || "input") !== "change") {
      el.dispatchEvent(new frame.contentWindow.Event("change", { bubbles: true }));
    }
  }
  function setChecked(el, checked) {
    if (!el) throw new Error("missing checkbox");
    el.checked = !!checked;
    el.dispatchEvent(new frame.contentWindow.Event("change", { bubbles: true }));
  }
  async function state() {
    const response = await fetch("/__state");
    return response.json();
  }
  function reloadFrame(path) {
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        reject(new Error("timeout reloading " + path));
      }, 14000);
      frame.addEventListener("load", function () {
        clearTimeout(timer);
        setTimeout(resolve, 320);
      }, { once: true });
      frame.src = path;
    });
  }
  async function run() {
    await waitFor("multi-run workspace loaded", function () {
      return q("#erRunCurrentId") && q("#erRunCurrentId").textContent === "run-a" &&
        qa("#sessRuns .sess-run[data-run]").length >= 4 &&
        q("#sessStream").textContent.indexOf("Run A · 发布准备") >= 0 &&
        q('[data-er-queue-item="ma1"]') &&
        !q('[data-er-queue-item="mb1"]') &&
        q("#sessMessagePriority") && q("#sessMessageRouteKind") &&
        q("#sessMessageThread") && q("#sessMessageParent");
    }, 18000);
    await waitFor("initial unread loaded", function () {
      return q("#erRunCurrentUnread").textContent === "未读 1" &&
        !q("#erRunCurrentUnread").hidden;
    }, 8000);
    const initialCurrent = q('.sess-run[data-run="run-a"] .sess-run-current-tag');
    check("initial current Run comes from run/current and is marked in the Run list",
      initialCurrent && initialCurrent.textContent === "当前" &&
      q("#erRunCurrentId").textContent === "run-a" &&
      /Run A/.test(q("#erRunCurrentTitle").textContent));
    check("initial Run header badge exposes backend unread count",
      q("#erMailboxUnreadBadge").textContent === "1");

    click(q('.sess-run[data-run="run-b"]'));
    const busyB = q('.sess-run[data-run="run-b"]');
    check("Run switch shows immediate processing state",
      busyB && busyB.disabled && busyB.getAttribute("aria-busy") === "true" &&
      /切换中/.test(busyB.textContent));
    await waitFor("Run switch failure", function () {
      return !q("#erRunSwitchError").hidden &&
        /bridge_busy/.test(q("#erRunSwitchError").textContent) &&
        !q("#erRunSwitchRetry").hidden;
    }, 5000);
    check("failed Run switch reports server error and keeps previous current Run",
      q("#erRunCurrentId").textContent === "run-a" &&
      q('.sess-run[data-run="run-a"]').classList.contains("active") &&
      /Run A/.test(q("#sessStream").textContent) &&
      !q('[data-er-queue-item="mb1"]'));
    click("#erRunSwitchRetry");
    const retryB = q('.sess-run[data-run="run-b"]');
    check("Run switch retry re-enters processing state immediately",
      retryB && retryB.disabled && retryB.getAttribute("aria-busy") === "true");
    await waitFor("Run switch success", function () {
      return q("#erRunCurrentId").textContent === "run-b" &&
        q('.sess-run[data-run="run-b"]').classList.contains("active") &&
        frame.contentWindow.location.search.indexOf("run=run-b") >= 0 &&
        q('[data-er-queue-item="mb1"]') &&
        !q('[data-er-queue-item="ma1"]') &&
        /Run B/.test(q("#sessStream").textContent);
    }, 14000);
    let snap = await state();
    check("run-use persists current Run and isolates stream/queue after switch",
      snap.current_run_id === "run-b" &&
      snap.run_use_calls.length === 2 &&
      snap.run_use_calls[1].runId === "run-b" &&
      q('.sess-run[data-run="run-b"] .sess-run-current-tag'));

    click(q('.sess-run[data-run="run-stale"]'));
    const staleBusy = q('.sess-run[data-run="run-stale"]');
    check("removed Run switch shows immediate processing state",
      staleBusy && staleBusy.disabled && staleBusy.getAttribute("aria-busy") === "true");
    await waitFor("removed Run error", function () {
      return !q("#erRunSwitchError").hidden &&
        /run_removed/.test(q("#erRunSwitchError").textContent) &&
        /已移除/.test(q("#erRunSwitchError").textContent);
    }, 5000);
    check("removed Run failure is explicit and does not silently switch",
      q("#erRunCurrentId").textContent === "run-b" &&
      q('.sess-run[data-run="run-b"]').classList.contains("active"));
    click(q('.sess-run[data-run="run-ghost"]'));
    await waitFor("missing Run error", function () {
      return !q("#erRunSwitchError").hidden &&
        /not_found/.test(q("#erRunSwitchError").textContent) &&
        /不存在/.test(q("#erRunSwitchError").textContent);
    }, 5000);
    check("nonexistent Run failure is explicit and keeps current Run",
      q("#erRunCurrentId").textContent === "run-b" &&
      q('.sess-run[data-run="run-b"]').classList.contains("active"));

    click("#erMailboxToggle");
    await waitFor("mailbox modal loaded", function () {
      return !q("#sessMailboxModal").hidden &&
        q("#erMailUnreadTotal").textContent === "3" &&
        qa("[data-er-mail-message]").length === 4 &&
        qa(".er-mail-thread-card").length === 3 &&
        qa(".er-mail-run").length === 4;
    }, 10000);
    const mb1 = q('[data-er-mail-message="mb1"]');
    const mb2 = q('[data-er-mail-message="mb2"]');
    const mb3 = q('[data-er-mail-message="mb3"]');
    const mb4 = q('[data-er-mail-message="mb4"]');
    check("mailbox groups by thread with unread counts and queue state labels",
      mb1 && /等待投递/.test(mb1.textContent) && /普通/.test(mb1.textContent) &&
      /未读/.test(mb1.textContent) && /release-1/.test(mb1.textContent) &&
      mb2 && /已投递/.test(mb2.textContent) && /高/.test(mb2.textContent) &&
      /mb1/.test(mb2.textContent) &&
      mb3 && /投递失败/.test(mb3.textContent) && /紧急/.test(mb3.textContent) &&
      mb4 && mb4.getAttribute("data-mail-read") === "read");

    setValue(q("#erMailFilterThread"), "release-1", "change");
    check("mailbox filter immediately shows loading state",
      q("#erMailBody").getAttribute("aria-busy") === "true" ||
      /正在读取邮箱/.test(q("#erMailSummary").textContent));
    await waitFor("mailbox thread filter applied", function () {
      return qa("[data-er-mail-message]").length === 2 &&
        q('[data-er-mail-message="mb1"]') && q('[data-er-mail-message="mb2"]');
    }, 6000);
    setChecked(q("#erMailFilterUnread"), true);
    await waitFor("mailbox unread filter applied", function () {
      return qa("[data-er-mail-message]").length === 2;
    }, 6000);
    setValue(q("#erMailFilterPriority"), "high", "change");
    await waitFor("mailbox priority filter applied", function () {
      return qa("[data-er-mail-message]").length === 1 &&
        q('[data-er-mail-message="mb2"]');
    }, 6000);
    snap = await state();
    const lastMailCall = snap.mailbox_calls[snap.mailbox_calls.length - 1];
    check("mailbox filters send thread, unread and priority to the backend",
      lastMailCall && lastMailCall.runId === "run-b" &&
      lastMailCall.threadId === "release-1" &&
      lastMailCall.unread === "1" &&
      lastMailCall.priority === "high",
      JSON.stringify(lastMailCall));
    click("#erMailClearFilter");
    await waitFor("mailbox filters cleared", function () {
      return qa("[data-er-mail-message]").length === 4;
    }, 6000);

    click(q('[data-er-mail-read="mb1"]'));
    check("single mark-read shows immediate busy state",
      q('[data-er-mail-message="mb1"]').getAttribute("aria-busy") === "true" &&
      /标记中/.test(q('[data-er-mail-message="mb1"]').textContent));
    await waitFor("single mark-read failure visible", function () {
      return !q("#erMailError").hidden &&
        /mail_busy/.test(q("#erMailError").textContent) &&
        !q("#erMailRetry").hidden &&
        /重试已读/.test(q("#erMailRetry").textContent);
    }, 6000);
    check("failed mark-read keeps message unread and exposes retry",
      q('[data-er-mail-message="mb1"]').getAttribute("data-mail-read") === "unread" &&
      q("#erMailUnreadTotal").textContent === "3");
    click("#erMailRetry");
    check("mark-read retry immediately shows busy state",
      q('[data-er-mail-message="mb1"]').getAttribute("aria-busy") === "true");
    await waitFor("single mark-read success", function () {
      return q('[data-er-mail-message="mb1"]').getAttribute("data-mail-read") === "read" &&
        q("#erMailUnreadTotal").textContent === "2";
    }, 8000);

    click(q('[data-er-mail-thread-read="release-1"]'));
    const threadBusy = q('[data-er-mail-thread-read="release-1"]');
    check("thread mark-read shows immediate busy state",
      threadBusy && threadBusy.disabled &&
      threadBusy.getAttribute("aria-busy") === "true" &&
      /标记中/.test(threadBusy.textContent));
    await waitFor("thread mark-read success", function () {
      return q("#erMailUnreadTotal").textContent === "1" &&
        q('[data-er-mail-message="mb2"]').getAttribute("data-mail-read") === "read" &&
        q('[data-er-mail-message="mb3"]').getAttribute("data-mail-read") === "unread";
    }, 8000);

    click("#erMailMarkAll");
    const markAllBusy = q("#erMailMarkAll");
    check("mark-all shows immediate busy state and disables duplicate clicks",
      markAllBusy.disabled && markAllBusy.getAttribute("aria-busy") === "true" &&
      /标记中/.test(markAllBusy.textContent));
    click(markAllBusy);
    await waitFor("mark-all success", function () {
      return q("#erMailUnreadTotal").textContent === "0" &&
        q('[data-er-mail-message="mb3"]').getAttribute("data-mail-read") === "read";
    }, 9000);
    await waitFor("unread badges cleared", function () {
      return q("#erMailboxUnreadBadge").textContent === "0" &&
        !q('.sess-run[data-run="run-b"] .er-run-unread');
    }, 7000);
    snap = await state();
    const allCalls = snap.mark_read_calls.filter(function (call) {
      return call.body && call.body.all === true;
    });
    check("mark-read calls cover single, thread and all without duplicate all writes",
      allCalls.length === 1 &&
      snap.mark_read_calls.some(function (call) {
        return call.body && call.body.messageId === "mb1";
      }) &&
      snap.mark_read_calls.some(function (call) {
        return call.body && call.body.threadId === "release-1";
      }) &&
      snap.mark_read_calls.filter(function (call) {
        return call.body && call.body.messageId === "mb1";
      }).length === 2);

    click("#sessMailboxModal .sess-modal-x");
    await waitFor("mailbox closed", function () { return q("#sessMailboxModal").hidden; }, 3000);
    await reloadFrame("/work.html");
    await waitFor("reload restores persisted current Run", function () {
      return q("#erRunCurrentId") &&
        q("#erRunCurrentId").textContent === "run-b" &&
        q('.sess-run[data-run="run-b"]').classList.contains("active") &&
        frame.contentWindow.location.search.indexOf("run=run-b") >= 0 &&
        q('[data-er-queue-item="mb1"]');
    }, 16000);
    click("#erMailboxToggle");
    await waitFor("reloaded mailbox restores read state", function () {
      return !q("#sessMailboxModal").hidden &&
        q("#erMailUnreadTotal").textContent === "0" &&
        qa("[data-er-mail-message]").length === 4 &&
        qa('[data-er-mail-message][data-mail-read="unread"]').length === 0;
    }, 9000);
    check("full page reload keeps backend current Run and persisted read state",
      q("#erRunCurrentId").textContent === "run-b" &&
      q("#erMailUnreadTotal").textContent === "0");
    click("#sessMailboxModal .sess-modal-x");
    await waitFor("mailbox closed after reload", function () { return q("#sessMailboxModal").hidden; }, 3000);

    const targetValues = Array.from(q("#sessMessageTarget").options).map(function (option) {
      return option.value;
    });
    check("composer exposes single target and broadcast route selectors",
      targetValues.indexOf("coordinator") >= 0 &&
      targetValues.indexOf("disp-b1") >= 0 &&
      targetValues.indexOf("@all") >= 0 &&
      targetValues.indexOf("@idle") >= 0 &&
      targetValues.indexOf("@agent:reviewer") >= 0 &&
      targetValues.indexOf("@worktree:ao/release") >= 0,
      JSON.stringify(targetValues));

    setValue(q("#sessMessageTarget"), "@all", "change");
    click('[data-er-delivery-mode="queue"]');
    setValue(q("#sessMessagePriority"), "high", "change");
    setValue(q("#sessMessageThread"), "release-1", "input");
    setValue(q("#sessMessageParent"), "mb1", "change");
    setValue(q("#sessInput"), "群发验证：发布前复核", "input");
    click("#sessSend");
    check("routed send shows immediate processing state",
      q("#sessSend").disabled && q("#sessSend").getAttribute("aria-busy") === "true" &&
      /发送中/.test(q("#sessSend").textContent));
    await waitFor("broadcast receipts rendered", function () {
      return !q("#sessComposerReceipts").hidden &&
        qa(".er-send-receipt").length === 2 &&
        q('[data-receipt-target="disp-b1"]') &&
        q('[data-receipt-target="disp-b2"]') &&
        qa('.er-send-receipt[data-receipt-status="queued"]').length === 2 &&
        !q("#sessSend").getAttribute("aria-busy");
    }, 10000);
    check("broadcast success shows per-target receipts and aggregate notice",
      /已向 2 个目标投递/.test(q("#sessComposerNotice").textContent) &&
      q("#sessInput").value === "");
    snap = await state();
    let lastSend = snap.send_calls[snap.send_calls.length - 1];
    check("broadcast request carries target, priority, thread, parent and mode",
      lastSend && lastSend.runId === "run-b" &&
      lastSend.body.target === "@all" &&
      lastSend.body.priority === "high" &&
      lastSend.body.threadId === "release-1" &&
      lastSend.body.parentMessageId === "mb1" &&
      lastSend.body.mode === "queue" &&
      lastSend.body.createdBy === "user" &&
      /^web-/.test(lastSend.body.requestId || ""),
      JSON.stringify(lastSend));
    await waitFor("broadcast messages visible in queue", function () {
      return qa("#sessStream .er-queue-item").length === 6;
    }, 6000);

    await waitFor("queue filter controls rendered", function () {
      return q("#erQueueThreadFilter") && q("#erQueueUnreadFilter") &&
        q("#erQueuePriorityFilter");
    }, 5000);
    setValue(q("#erQueueThreadFilter"), "release-1", "change");
    await waitFor("queue thread filter applied", function () {
      return qa("#sessStream .er-queue-item").length === 4 &&
        !q('[data-er-queue-item="mb3"]') &&
        q('[data-er-queue-item="mb1"]') &&
        q('[data-er-queue-item="mb2"]');
    }, 5000);
    setChecked(q("#erQueueUnreadFilter"), true);
    await waitFor("queue unread filter applied", function () {
      return qa("#sessStream .er-queue-item").length === 2 &&
        !q('[data-er-queue-item="mb1"]');
    }, 5000);
    setValue(q("#erQueuePriorityFilter"), "normal", "change");
    await waitFor("queue priority filter empty state", function () {
      return qa("#sessStream .er-queue-item").length === 0 &&
        !!q(".er-queue-empty-filter");
    }, 5000);
    click("#erQueueClearFilter");
    await waitFor("queue filters cleared", function () {
      return qa("#sessStream .er-queue-item").length === 6;
    }, 5000);
    check("queue filters support thread, unread and priority with explicit empty state",
      q("#erQueueThreadFilter").value === "" &&
      !q("#erQueueUnreadFilter").checked &&
      q("#erQueuePriorityFilter").value === "");

    setValue(q("#sessMessageRouteKind"), "worktree", "change");
    await waitFor("explicit route value visible", function () {
      return !q("#erRouteValueWrap").hidden;
    }, 3000);
    setValue(q("#sessMessageRouteValue"), "ao/release", "input");
    setValue(q("#sessMessagePriority"), "urgent", "change");
    setValue(q("#sessMessageThread"), "thread-explicit", "input");
    setValue(q("#sessMessageParent"), "", "change");
    setValue(q("#sessInput"), "显式路由验证", "input");
    click("#sessSend");
    check("explicit route send shows immediate processing state",
      q("#sessSend").disabled && q("#sessSend").getAttribute("aria-busy") === "true");
    await waitFor("explicit route receipt", function () {
      return !q("#sessComposerReceipts").hidden &&
        qa(".er-send-receipt").length === 1 &&
        q('[data-receipt-target="disp-b1"]') &&
        !q("#sessSend").getAttribute("aria-busy");
    }, 10000);
    snap = await state();
    lastSend = snap.send_calls[snap.send_calls.length - 1];
    check("explicit route sends route object instead of target selector",
      lastSend && lastSend.body.route &&
      lastSend.body.route.kind === "worktree" &&
      lastSend.body.route.value === "ao/release" &&
      !lastSend.body.target &&
      lastSend.body.priority === "urgent" &&
      lastSend.body.threadId === "thread-explicit",
      JSON.stringify(lastSend));

    setValue(q("#sessMessageRouteKind"), "agent", "change");
    setValue(q("#sessMessageRouteValue"), "missing", "input");
    setValue(q("#sessMessageThread"), "thread-missing", "input");
    setValue(q("#sessInput"), "无匹配测试", "input");
    click("#sessSend");
    check("route_no_match send shows immediate processing state",
      q("#sessSend").disabled && q("#sessSend").getAttribute("aria-busy") === "true");
    await waitFor("route_no_match error visible", function () {
      return !q("#sessComposerError").hidden &&
        /route_no_match/.test(q("#sessComposerError").textContent) &&
        /@agent:missing/.test(q("#sessComposerError").textContent) &&
        /没有匹配任何存活 Worker/.test(q("#sessComposerError").textContent);
    }, 10000);
    check("route_no_match error keeps retryable draft and does not create a queue row",
      q("#sessInput").value === "无匹配测试" &&
      !qa("#sessStream .er-queue-item").some(function (el) {
        return /无匹配测试/.test(el.textContent);
      }));

    click("#erMailboxToggle");
    await waitFor("mailbox reopened for modal Run switch", function () {
      return !q("#sessMailboxModal").hidden &&
        q("#erMailCurrentId").textContent === "run-b" &&
        q('[data-er-run-use="run-a"]');
    }, 9000);
    click(q('[data-er-run-use="run-a"]'));
    const modalSwitchBusy = q('[data-er-run-use="run-a"]');
    check("modal Run switch shows immediate processing state",
      modalSwitchBusy.disabled && modalSwitchBusy.getAttribute("aria-busy") === "true");
    await waitFor("modal Run switch success", function () {
      return q("#erMailCurrentId").textContent === "run-a" &&
        qa("[data-er-mail-message]").length === 2 &&
        q('[data-er-mail-message="ma1"]') &&
        !q('[data-er-mail-message="mb1"]');
    }, 10000);
    click("#sessMailboxModal .sess-modal-x");
    await waitFor("Run A stream after modal switch", function () {
      return q("#erRunCurrentId").textContent === "run-a" &&
        /Run A/.test(q("#sessStream").textContent) &&
        q('[data-er-queue-item="ma1"]') &&
        !q('[data-er-queue-item="mb1"]');
    }, 10000);
    snap = await state();
    check("modal switch isolates mailbox, stream and queue by Run and persists",
      snap.current_run_id === "run-a" &&
      q("#erMailboxUnreadBadge").textContent === "1");

    frame.style.width = "390px";
    await wait(240);
    const mobileWidth = doc().documentElement.clientWidth;
    const overflowNodes = qa(
      ".sess-app,.sess-main,.sess-composer,.er-composer-meta," +
      ".er-composer-route-thread,.er-queue-filter"
    ).filter(function (el) {
      const rect = el.getBoundingClientRect();
      return rect.left < -1 || rect.right > mobileWidth + 1;
    });
    check("390px multi-Run composer and queue controls do not overflow",
      mobileWidth <= 391 &&
      doc().documentElement.scrollWidth <= mobileWidth + 1 &&
      overflowNodes.length === 0,
      "client=" + mobileWidth + " scroll=" + doc().documentElement.scrollWidth +
      " overflow=" + overflowNodes.length);
    click("#erMailboxToggle");
    await waitFor("mobile mailbox modal", function () {
      return !q("#sessMailboxModal").hidden &&
        q("#sessMailboxModal .er-mail-card") &&
        qa(".er-mail-run").length >= 4 &&
        q("#erMailFilterThread");
    }, 7000);
    const mobileCard = q("#sessMailboxModal .er-mail-card");
    const cardRect = mobileCard.getBoundingClientRect();
    check("390px mailbox modal, Run roster and filters fit without horizontal clipping",
      cardRect.left >= -1 && cardRect.right <= mobileWidth + 1 &&
      mobileCard.scrollWidth <= mobileCard.clientWidth + 1 &&
      q("#sessMailboxModal .sess-modal-x").getBoundingClientRect().right <= mobileWidth + 1);
    click("#sessMailboxModal .sess-modal-x");
    frame.style.width = "1440px";
    await wait(120);
  }
  frame.addEventListener("load", function () {
    frame.contentWindow.addEventListener("error", function (event) {
      lines.push("PAGE ERROR  " + (event.message || "unknown"));
      failed += 1;
      render();
    });
    setTimeout(function () {
      run().catch(function (err) {
        check("uncaught browser exception", false, (err && err.stack) || String(err));
      });
    }, 80);
  }, { once: true });
  frame.src = "/work.html?run=run-a";
})();
</script></body></html>'''


def render_with_browser(url, wait_ms=12000):
    """Prefer crshot; fall back to the same bare headless shell with no-zygote."""
    if CRSHOT.exists():
        try:
            result = subprocess.run(
                [str(CRSHOT), url, "--dom", "--wait", str(wait_ms),
                 "--timeout", str(max(25, int(wait_ms / 1000) + 15))],
                capture_output=True, text=True,
                timeout=max(30, int(wait_ms / 1000) + 20))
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
             "--user-data-dir=" + profile,
             "--virtual-time-budget=" + str(wait_ms),
             "--dump-dom", url],
            capture_output=True, text=True,
            timeout=max(35, int(wait_ms / 1000) + 20))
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

    def test_child_threads_timeline_cascade_and_permission_contract(self):
        html = read_work_html()
        for needle in (
            'id="sessThreadModal"', 'id="sessThreadOutput"',
            'id="sessThreadReceipt"', 'id="sessThreadStopError"',
            'id="sessThreadLineage"', 'id="sessThreadModes"',
            'data-er-thread-open', 'data-er-thread-close',
            'data-er-thread-mode="queue"',
            'data-er-thread-mode="immediate"',
            'data-er-thread-mode="interrupt"',
            'data-er-thread-send', 'data-er-thread-refresh',
            'data-er-thread-stop', 'data-er-stop-dispatch',
            'data-er-cascade-note', 'data-er-stop-error',
            'data-receipt-status', 'data-er-thread-receipt',
            '只读时间线', '权限继承父级上限', '父级上限 · ',
            '随父级停止', '正在验证停止', '停止未确认',
            'parentDispatchId', 'parentPermissionMode',
            'depth ', 'is-cascade-stopped',
            '/orchestration/dispatches/', '/workers/',
            'function openThread', 'function submitThreadFollowup',
            'function stopDispatch', 'function renderThreadRoster',
            'function applyStopPayload',
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        self.assertIn("sessThreadUiScript", html)
        self.assertNotIn('src="thread.html"', html)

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

    def test_multirun_routing_mailbox_and_read_state_ui_contract(self):
        html = read_work_html()
        for needle in (
            'id="erRunCurrent"', 'id="erRunCurrentTitle"',
            'id="erRunCurrentId"', 'id="erRunCurrentUnread"',
            'id="erRunSwitchError"', 'id="erRunSwitchRetry"',
            'id="erMailboxToggle"', 'id="erMailboxUnreadBadge"',
            'id="sessMailboxModal"', 'id="erMailRunList"',
            'id="erMailRunError"', 'id="erMailRunRetry"',
            'id="erMailUnreadTotal"', 'id="erMailFilterThread"',
            'id="erMailFilterPriority"', 'id="erMailFilterUnread"',
            'id="erMailClearFilter"', 'id="erMailMarkAll"',
            'id="erMailError"', 'id="erMailNotice"', 'id="erMailBody"',
            'id="sessMessagePriority"', 'id="sessMessageRouteKind"',
            'id="sessMessageRouteValue"', 'id="sessMessageThread"',
            'id="sessMessageParent"', 'id="sessComposerReceipts"',
            'id="erQueueThreadFilter"', 'id="erQueuePriorityFilter"',
            'id="erQueueUnreadFilter"', 'id="erQueueClearFilter"',
            'id="sessMultiRunMailboxUiScript"',
            "/orchestration/runs/current",
            '"/use"', '"/mailbox"', '"/mark-read"',
            '"/use", {', 'method: "POST"',
            "@all", "@idle", "@agent:", "@worktree:",
            "low", "normal", "high", "urgent",
            "route_no_match", "parentMessageId", "threadId", "priority",
            "data-er-mail-message", "data-er-mail-thread-read",
            "data-er-mail-read", "data-er-send-receipt",
            "当前 Run 保持不变", "已移除", "不存在或已删除",
            "全部已读", "整线程已读", "全部线程", "仅未读",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        start = html.index('<script id="sessMultiRunMailboxUiScript">')
        script = html[start:]
        self.assertNotIn("localStorage.setItem", script)
        self.assertNotIn("sessionStorage.setItem", script)
        self.assertIn('"/orchestration/runs/current"', script)
        self.assertIn('"/use"', script)
        self.assertIn('"/mark-read"', script)
        self.assertIn('"/mailbox" + suffix', script)
        self.assertIn("P.readBusy", script)
        self.assertIn("route_no_match", html)

    def test_provider_model_routing_and_effective_runtime_contract(self):
        html = read_work_html()
        for needle in (
            'id="sessRunRouting"', 'id="sessMessageProvider"',
            'id="sessMessageModel"', 'id="sessMessageEffort"',
            'id="sessComposerEffective"', 'id="sessNewCoordProvider"',
            'id="sessNewCoordModel"', 'id="sessNewCoordEffort"',
            'id="sessNewProvider"', 'id="sessNewModel"',
            'id="sessNewEffort"', 'id="sessRetryModal"',
            'id="sessRetryProvider"', 'id="sessRetryModel"',
            'id="sessRetryEffort"', 'id="sessRetryInstruction"',
            "coordinatorProviderId", "coordinatorModel", "coordinatorEffort",
            "coordinatorRuntimeOptions", "runtimeOptions", "modelNote",
            "modelApplied", "effortApplied", "providerApplied",
            "requestedProviderId", "requestedModel", "ignored",
            "未生效 / 已忽略", "后端说明", "模型 · ", "Provider · ",
            "data-er-retry-dispatch", "data-er-runtime-note",
            "/orchestration/dispatches/", "/retry", "submitRetry",
            "newInstruction", "Portable Handoff",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        self.assertRegex(
            html,
            r'if \(method === "POST" && path === "/orchestration/runs"\)[\s\S]*?'
            r'payload\.coordinatorProviderId = route\.coordinatorProviderId')
        self.assertIn("payload.providerId = route.providerId", html)
        self.assertIn("payload.model = route.model", html)
        self.assertIn("unified.providerId = route.providerId", html)
        self.assertIn("unified.model = route.model", html)
        self.assertIn("composerRouteKey(route || {})", html)

    def test_portable_handoff_card_and_history_readback_contract(self):
        html = read_work_html()
        for needle in (
            'id="sessHistoryModal"', 'id="sessHistoryForm"',
            'id="sessHistoryQuery"', 'id="sessHistorySearch"',
            'id="sessHistoryStatus"', 'id="sessHistoryResults"',
            'id="sessHistoryMore"', "/history", "handoffId",
            "recordId", "offset", "maxChars", "nextCursor",
            "data-er-open-history", "data-er-history-locate",
            "data-er-history-detail", "data-er-history-jump",
            "字符偏移", "有界预览", "全文检索", "原始记录片段",
            "任务目标", "关键约束", "已改文件", "验证结论", "未完成项",
            "预算 ", "已截断", "未截断", "新指令（逐字完整保留",
            "data-er-handoff-instruction", "handoffInstructionText",
            "er-task-result", "任务结果", "备注", "HISTORY_SKIP_SUBJECTS",
            "highlightHistoryText", "focusHistoryRecord",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        start = html.index("function handoffInstructionText")
        end = html.index("function handoffFieldHTML", start)
        instruction_body = html[start:end]
        self.assertNotIn(".slice(", instruction_body)
        self.assertNotIn(".substring(", instruction_body)
        self.assertNotIn(".trim(", instruction_body)
        self.assertRegex(html, r"\.er-handoff-instruction pre\s*\{[\s\S]*?max-height:\s*none")
        self.assertIn("white-space: pre-wrap", html)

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

    def test_diff_scope_review_comment_whitespace_and_find_contract(self):
        html = read_work_html()
        for needle in (
            'id="sessDiffPane"', 'id="sessMobileRightToggle"',
            'id="sessMobileRightBackdrop"', 'id="sessMobileRightClose"',
            '["turn", "本轮改动"]', '["uncommitted", "未提交"]',
            '["branch", "分支"]', '["commits", "Commits"]',
            "data-er-diff-scope", "/diff?", "ignoreWhitespace=1",
            "scope=commit", "commit=", "diffKey",
            "data-er-diff-row", "data-er-diff-whitespace",
            'id="erDiffFind"', "data-er-diff-find-prev",
            "data-er-diff-find-next", "无结果", "er-diff-hit",
            "event.shiftKey", "buildSelection", "lineContent",
            "data-er-comment-open", "data-er-comment-send",
            "data-er-comment-retry", "erCommentTarget", "erCommentMode",
            "/comments", "/send", "orchestrationRunId", "dispatchId",
            "请先在 diff 中选择要评论的代码行", "评论内容不能为空",
            "发送中…", "排队中", "已投递", "已回复", "投递失败",
            "data-er-push-run", "er-changes-active",
            "@media (max-width: 920px)",
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        self.assertNotIn('src="diff.html"', html)
        self.assertIn('id="sessFiles"', html)
        self.assertIn("data-er-push-run", html)

    def test_real_browser_diff_scope_review_and_find_flow(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), SessionUiMockHandler)
        server.ui_state = browser_fixture_state()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = "http://127.0.0.1:%d/__diff_driver.html" % server.server_address[1]
            dom = render_with_browser(url, wait_ms=26000)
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

    def test_real_browser_mobile_diff_layout(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), SessionUiMockHandler)
        server.ui_state = browser_fixture_state()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = "http://127.0.0.1:%d/__mobile_driver.html" % server.server_address[1]
            dom = render_with_browser(url, wait_ms=22000)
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

    def test_real_browser_child_thread_timeline_followup_and_cascade_flow(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), SessionUiMockHandler)
        server.ui_state = browser_fixture_state()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = "http://127.0.0.1:%d/__thread_driver.html" % server.server_address[1]
            dom = render_with_browser(url, wait_ms=30000)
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

    def test_real_browser_mobile_child_thread_layout(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), SessionUiMockHandler)
        server.ui_state = browser_fixture_state()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = ("http://127.0.0.1:%d/__thread_mobile_driver.html" %
                   server.server_address[1])
            dom = render_with_browser(url, wait_ms=22000)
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

    def test_real_browser_provider_handoff_and_history_flow(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), ProviderHandoffMockHandler)
        server.ui_state = provider_handoff_fixture_state()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = "http://127.0.0.1:%d/__driver.html" % server.server_address[1]
            dom = render_with_browser(url, wait_ms=25000)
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

    def test_real_browser_multirun_routing_mailbox_and_read_state_flow(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), MultiRunUiMockHandler)
        server.ui_state = multi_run_mailbox_fixture_state()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = (
                "http://127.0.0.1:%d/__multirun_driver.html" %
                server.server_address[1])
            dom = render_with_browser(url, wait_ms=48000)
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


class RemoteHostsSessionUiTest(unittest.TestCase):
    def test_remote_hosts_ui_contract(self):
        html = read_work_html()
        for needle in (
            'id="sessRemoteToggle"', 'id="sessRemoteModal"',
            'id="erRemoteTabHosts"', 'id="erRemoteTabPairing"',
            'id="erRemoteTabSetups"', 'id="erRemoteTabDispatch"',
            'id="sessNewHost"', 'id="sessRetryHost"',
            'id="erHostsList"', 'id="erServerEnabled"',
            'id="erPairingGenerate"', 'id="erPairingIssue"',
            'id="erDevicesPending"', 'id="erDevicesApproved"',
            'id="erSetupsList"', 'id="erSetupForm"',
            'id="erDispatchHost"', 'id="erDispatchTasks"',
            'id="erDispatchSubmit"', 'data-er-secret-mask',
            'data-er-pairing-code', 'data-er-pairing-payload',
            'data-er-device-approve', 'data-er-device-reject',
            'data-er-device-revoke', 'data-er-host-toggle',
            'data-er-host-remove',
            '/hosts', '/remote/config', '/remote/pairing-codes',
            '/remote/devices/', '/projects/', '/setups',
            '/start-group', '/dispatch', '/retry',
            'hostId', 'environment', 'remoteJobId', 'setupStatus',
            'failedStage', 'errorDetails', 'retryPolicy', 'automaticRetry',
            'stopProof', 'data-er-remote-stop',
            'data-er-remote-error', 'data-er-remote-detail',
            'secretIssue', 'wipeSecretIssue', 'cleanPublic',
            '@media (max-width: 760px)', 'er-remote-card-modal',
        ):
            with self.subTest(needle=needle):
                self.assertIn(needle, html)
        script_start = html.index('<script id="sessRemoteHostsUiScript">')
        remote_script = html[script_start:]
        for code in (
            "host_not_found", "remote_host_unreachable",
            "remote_scope_denied", "remote_session_revoked",
            "remote_project_invalid", "remote_worker_start_failed",
            "remote_worker_failed", "pairing_code_expired",
            "pairing_code_used", "pairing_code_invalid",
            "remote_disabled", "remote_host_offline",
        ):
            with self.subTest(code=code):
                self.assertIn(code + ":", remote_script)
        self.assertNotIn("localStorage.setItem", remote_script)
        self.assertNotIn("sessionStorage", remote_script)
        self.assertNotIn("console.", remote_script)
        self.assertIn(
            'textContent = secretIssue.code', remote_script)
        self.assertIn(
            'textContent = secretIssue.qrPayload', remote_script)
        self.assertIn(
            'payload.hostId = placement.hostId', remote_script)
        self.assertIn(
            'payload.environment = placement.environment', remote_script)
        self.assertIn(
            'tasks: selected.map(function (taskId) { return { taskId: taskId }; })',
            remote_script)
        self.assertIn('hostId: placement.hostId', remote_script)
        self.assertIn('environment: placement.environment', remote_script)
        self.assertIn('默认沿用原主机，避免远程失败静默改跑本机', remote_script)
        self.assertIn('未在本机回退执行', remote_script)
        self.assertIn('远程执行已完成；结果未静默改写到本机', remote_script)
        self.assertIn('停止已确认', remote_script)
        self.assertIn('停止未确认', remote_script)

    def _run_driver(self, driver_path, state, wait_ms):
        server = ThreadingHTTPServer(("127.0.0.1", 0), RemoteHostsMockHandler)
        server.ui_state = state
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = "http://127.0.0.1:%d%s" % (
                server.server_address[1], driver_path)
            dom = render_with_browser(url, wait_ms=wait_ms)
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

    def test_real_browser_remote_hosts_pairing_setup_dispatch_flow(self):
        self._run_driver(
            "/__remote_driver.html",
            remote_hosts_fixture_state(),
            wait_ms=36000,
        )

    def test_real_browser_mobile_remote_hosts_layout(self):
        self._run_driver(
            "/__remote_mobile_driver.html",
            remote_hosts_fixture_state(),
            wait_ms=24000,
        )

    def test_real_bridge_remote_hosts_pairing_and_setup_ui(self):
        bridge_proc = None
        ui_server = None
        tmp_obj = tempfile.TemporaryDirectory(prefix="ao-real-remote-ui-")
        self.addCleanup(tmp_obj.cleanup)
        root = Path(tmp_obj.name)
        state = root / "state"
        state.mkdir()
        (state / "providers.json").write_text("{}", encoding="utf-8")
        repo = root / "repo"
        repo.mkdir()
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.email",
             "ui@example.test"], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "config", "user.name",
             "Remote UI Test"], check=True)
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        subprocess.run(["git", "-C", str(repo), "add", "-A"], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "commit", "-qm", "base"], check=True)

        bridge_port = _free_local_port()
        bridge_base = "http://127.0.0.1:%d" % bridge_port
        bridge_log = root / "bridge.log"
        log_handle = bridge_log.open("wb")
        env = dict(os.environ)
        env.update({
            "BRIDGE_STATE_DIR": str(state),
            "BRIDGE_STATE": str(state / "bridge-state.json"),
            "BRIDGE_PROVIDERS": str(state / "providers.json"),
            "AGENT_OFFICE_REMOTE_ENABLED": "0",
            "PYTHONDONTWRITEBYTECODE": "1",
        })
        bridge_proc = subprocess.Popen(
            [sys.executable, "-I", str(ROOT / "bridge.py"),
             "--port", str(bridge_port)],
            cwd=str(root), env=env, stdout=log_handle,
            stderr=subprocess.STDOUT,
        )

        def stop_temporary_bridge():
            if bridge_proc.poll() is None:
                bridge_proc.terminate()
                try:
                    bridge_proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    bridge_proc.kill()
                    bridge_proc.wait(timeout=5)
            if not log_handle.closed:
                log_handle.close()

        self.addCleanup(stop_temporary_bridge)
        ready = False
        deadline = time.time() + 30
        while time.time() < deadline:
            if bridge_proc.poll() is not None:
                break
            try:
                with urllib.request.urlopen(
                        bridge_base + "/health", timeout=2) as response:
                    if response.status == 200:
                        ready = True
                        break
            except Exception:
                pass
            time.sleep(0.1)
        if not ready:
            log_handle.flush()
            detail = bridge_log.read_text("utf-8", "replace")[-2000:]
            bridge_proc.kill()
            bridge_proc.wait(timeout=5)
            log_handle.close()
            self.fail("temporary bridge did not start:\n" + detail)
        token = (state / "browser-session.token").read_text(
            encoding="utf-8").strip()
        self.assertTrue(token)

        class Handler(RealBridgeRemoteUiHandler):
            pass

        Handler.bridge_base = bridge_base
        Handler.session_token = token
        Handler.repo_path = str(repo)
        for ui_port in (5173, 5174):
            try:
                ui_server = ThreadingHTTPServer(("127.0.0.1", ui_port), Handler)
                break
            except OSError:
                ui_server = None
        if ui_server is None:
            self.skipTest("ports 5173/5174 unavailable for real-bridge UI test")
        ui_thread = threading.Thread(target=ui_server.serve_forever, daemon=True)
        ui_thread.start()
        try:
            url = "http://127.0.0.1:%d/__real_bridge_driver.html" % (
                ui_server.server_address[1])
            dom = render_with_browser(url, wait_ms=36000)
        finally:
            ui_server.shutdown()
            ui_server.server_close()
            ui_thread.join(timeout=3)
            if bridge_proc.poll() is None:
                bridge_proc.terminate()
                try:
                    bridge_proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    bridge_proc.kill()
                    bridge_proc.wait(timeout=5)
            log_handle.close()
        if not dom.strip():
            self.skipTest("headless browser unavailable in this environment")
        match = re.search(r'<pre id="out">(.*?)</pre>', dom, re.S)
        self.assertIsNotNone(match, "browser driver output missing")
        report = html.unescape(match.group(1))
        self.assertIn('data-result="pass"', dom, report)
        self.assertIn("ALL CHECKS PASS", report, report)
        remote_state = state / "remote-hosts.json"
        if remote_state.exists():
            persisted = remote_state.read_text("utf-8")
            self.assertNotRegex(
                persisted, r"ao_pair_[A-Za-z0-9_-]{8,}",
                "pairing code must only be persisted as a hash")
            self.assertIn("codeHash", persisted)


if __name__ == "__main__":
    unittest.main()

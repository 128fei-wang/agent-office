(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const SELFTEST = params.get("selftest") === "1";
  const RECENTS_KEY = "agent-office.workbench-recents.v1";
  const STATUS_LABEL = {
    starting: "启动中",
    queued: "排队中",
    running: "执行中",
    waiting_approval: "等待审核",
    committed: "已提交",
    done: "已完成",
    failed: "失败",
    stopped: "已停止"
  };
  const STATUS_CLASS = {
    starting: "running",
    queued: "running",
    running: "running",
    waiting_approval: "review",
    committed: "done",
    done: "done",
    failed: "failed",
    stopped: "failed"
  };

  const state = {
    workspaces: [],
    runs: [],
    agents: [],
    provider: { available: false, id: "", name: "" },
    selectedId: params.get("run") || "",
    detail: null,
    view: "chat",
    loading: false,
    detailTimer: null,
    listTimer: null,
    busy: false,
    picked: false,
    online: false,
    selftestRuns: []
  };

  const $ = function (id) { return document.getElementById(id); };
  const shell = $("wbShell");

  function tr(zh, en) {
    return document.documentElement.lang === "en" ? en : zh;
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function bridge() {
    let stored = "";
    try { stored = localStorage.getItem("agent-office.bridge-url") || ""; } catch (err) {}
    return String(stored || "http://127.0.0.1:8787").replace(/\/+$/, "");
  }

  function headers(extra) {
    const out = Object.assign({ "Content-Type": "application/json" }, extra || {});
    if (window.AGENT_OFFICE_SESSION) out["X-Agent-Office-Session"] = window.AGENT_OFFICE_SESSION;
    return out;
  }

  async function api(path, options, timeout) {
    if (SELFTEST) return selftestApi(path, options);
    const controller = new AbortController();
    const timer = window.setTimeout(function () { controller.abort(); }, timeout || 15000);
    try {
      const res = await fetch(bridge() + path, Object.assign({
        cache: "no-store", signal: controller.signal, headers: headers()
      }, options || {}));
      let data = {};
      try { data = await res.json(); } catch (err) {}
      if (!res.ok) {
        const error = new Error(data.error || ("HTTP " + res.status));
        error.code = data.code || "";
        error.status = res.status;
        throw error;
      }
      return data;
    } catch (err) {
      if (err && err.name === "AbortError") {
        const e = new Error("timeout");
        e.code = "timeout";
        throw e;
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function fixtureRun(overrides) {
    const now = new Date().toISOString();
    return Object.assign({
      id: "cr-demo-01",
      workspaceId: "ws-demo",
      status: "waiting_approval",
      prompt: "Reject PO boxes for express shipping",
      branch: "ao/cr-demo-01",
      worktree: "/tmp/checkout-flow/.agent-office/worktrees/cr-demo-01",
      agentCmd: "claude -p \"$AGENT_OFFICE_PROMPT\" --restricted",
      executor: "cli",
      createdAt: now,
      startedAt: now,
      endedAt: now,
      checkpointCommit: "f4c2b1a",
      diff: "diff --git a/src/checkout/validators.ts b/src/checkout/validators.ts\n" +
        "index 83f2a11..b06c311 100644\n" +
        "--- a/src/checkout/validators.ts\n" +
        "+++ b/src/checkout/validators.ts\n" +
        "@@ -61,6 +61,9 @@ export function validateAddress(input: Address) {\n" +
        "   }\n" +
        "+  if (input.shipping === \"express\" && PO_BOX.test(input.street)) {\n" +
        "+    throw new Error(\"Express shipping can't go to a PO box\");\n" +
        "+  }\n" +
        " }\n",
      logTail: "Read(src/checkout/shipping.ts)\nRead 48 lines\n\n" +
        "Update(src/checkout/validators.ts)\n+ .refine((a) => a.shipping !== \"express\" || !PO_BOX.test(a.street))\n\n" +
        "Bash(pnpm test)\n29 passed (1.4s)\n\n" +
        "Express shipping now rejects PO boxes, and 29 address tests pass.",
      testOutput: "✓ checkout rejects PO boxes\n✓ checkout accepts street addresses\n\n29 passed (1.4s)",
      exitCode: 0,
      failReason: "",
      reviewReason: "",
      mergeCommit: "",
      changedFiles: ["src/checkout/validators.ts"]
    }, overrides || {});
  }

  const FIXTURE = {
    workspaces: [{ id: "ws-demo", name: "checkout-flow", path: "/tmp/checkout-flow", base: "" }],
    agents: [
      { id: "claude", name: "Claude Code", version: "2.1.326", available: true, command: "claude -p \"$AGENT_OFFICE_PROMPT\"" },
      { id: "codex", name: "Codex CLI", version: "0.167.1", available: true, command: "codex exec --sandbox workspace-write \"$AGENT_OFFICE_PROMPT\"" }
    ],
    provider: { available: true, provider: "nvidia", name: "NVIDIA NIM" }
  };

  async function selftestApi(path, options) {
    const method = (options && options.method) || "GET";
    if (path === "/code/workspaces" && method === "GET") return { workspaces: FIXTURE.workspaces };
    if (path === "/code/workspaces" && method === "POST") {
      const body = JSON.parse((options && options.body) || "{}");
      return { workspace: { id: "ws-new", name: body.name || "repo", path: body.path } };
    }
    if (path.indexOf("/code/runs?workspaceId=") === 0) {
      return { runs: state.selftestRuns.length ? state.selftestRuns : [fixtureRun()] };
    }
    if (path.indexOf("/code/runs/") === 0 && method === "GET") {
      const id = path.split("/")[3];
      return { run: state.selftestRuns.find(function (r) { return r.id === id; }) || fixtureRun({ id: id }) };
    }
    if (path === "/system/local-agents") return { agents: FIXTURE.agents };
    if (path === "/system/pick-folder") {
      return { ok: true, cancelled: false, path: "/tmp/checkout-flow" };
    }
    if (path === "/missions/overview") return { ai: { available: true, provider: "nvidia" } };
    if (path === "/providers") return { providers: [{ id: "nvidia", name: "NVIDIA NIM", configured: true, default: true }] };
    if (path === "/code/runs" && method === "POST") {
      const body = JSON.parse((options && options.body) || "{}");
      window.__wbStartPayload = body;
      const run = fixtureRun({ id: "cr-demo-new", status: "running", prompt: body.prompt, agentCmd: body.agentCmd || "" });
      state.selftestRuns = [run].concat(state.selftestRuns);
      return { run: run };
    }
    if (path.indexOf("/code/runs/") === 0 && path.endsWith("/continue") && method === "POST") {
      const id = path.split("/")[3];
      const body = JSON.parse((options && options.body) || "{}");
      window.__wbContinuePayload = { id: id, body: body };
      const parent = state.selftestRuns.find(function (r) { return r.id === id; }) || fixtureRun();
      const child = fixtureRun({
        id: "cr-demo-child", status: "running",
        prompt: parent.prompt + "\n\n反馈：" + (body.feedback || ""),
        createdAt: new Date().toISOString()
      });
      state.selftestRuns = [child].concat(state.selftestRuns);
      return { run: child, parentId: id };
    }
    if (path.indexOf("/code/runs/") === 0 && path.endsWith("/stop") && method === "POST") {
      return { ok: true };
    }
    if (path.indexOf("/code/runs/") === 0 && path.endsWith("/commit") && method === "POST") {
      return { ok: true };
    }
    throw new Error("selftest: unknown endpoint " + path);
  }

  function workspaceFor(run) {
    return state.workspaces.find(function (ws) { return ws.id === (run && run.workspaceId); }) || null;
  }

  function workspaceName(run) {
    const ws = workspaceFor(run);
    return (ws && ws.name) || "workspace";
  }

  function runTitle(run) {
    const text = String((run && run.prompt) || "").replace(/\s+/g, " ").trim();
    return text ? text.slice(0, 70) : "未命名会话";
  }

  function statusLabel(run) {
    return STATUS_LABEL[(run && run.status) || ""] || (run && run.status) || "未知";
  }

  function statusClass(run) {
    return STATUS_CLASS[(run && run.status) || ""] || "";
  }

  function duration(run) {
    if (!run) return "";
    const started = Date.parse(run.startedAt || run.createdAt || "");
    const ended = Date.parse(run.endedAt || "");
    if (!started || !ended) return "";
    const sec = Math.max(0, Math.round((ended - started) / 1000));
    return sec < 60 ? sec + "s" : Math.floor(sec / 60) + "m " + (sec % 60) + "s";
  }

  function cleanLog(text) {
    return String(text || "")
      .replace(/\u001b\[[0-9;]*m/g, "")
      .split("\n")
      .filter(function (line) {
        const trimmed = line.trim();
        if (!trimmed) return false;
        if (/^\[claude-code:/.test(trimmed)) return false;
        if (/^>\s*$/.test(trimmed)) return false;
        return true;
      })
      .join("\n")
      .trim();
  }

  function ago(value) {
    const then = Date.parse(value || "");
    if (!then) return "";
    const sec = Math.max(0, Math.round((Date.now() - then) / 1000));
    if (sec < 60) return sec + "s";
    if (sec < 3600) return Math.floor(sec / 60) + "m";
    if (sec < 86400) return Math.floor(sec / 3600) + "h";
    return Math.floor(sec / 86400) + "d";
  }

  function renderSessions() {
    const box = $("wbSessions");
    if (!box) return;
    const runs = state.runs.slice().sort(function (a, b) {
      return Date.parse(b.createdAt || "") - Date.parse(a.createdAt || "");
    });
    $("wbCount").textContent = String(runs.length);
    if (!runs.length) {
      box.innerHTML = '<div class="wb-session"><em>还没有会话。点「新会话」开始。</em></div>';
      return;
    }
    box.innerHTML = runs.map(function (run) {
      return '<button type="button" class="wb-session' +
        (run.id === state.selectedId ? " active" : "") + '" data-wb-run="' + esc(run.id) + '">' +
        '<span class="wb-session-top"><i class="wb-session-dot ' + statusClass(run) + '"></i>' +
        '<b>' + esc(runTitle(run)) + '</b></span>' +
        '<em>' + esc(workspaceName(run)) + ' · ' + esc(statusLabel(run)) +
        (ago(run.createdAt) ? ' · ' + esc(ago(run.createdAt)) : "") + '</em>' +
        '<span class="wb-session-tags"><span>' + esc(run.branch || "worktree") + '</span>' +
        '<span>' + esc((run.executor === "native" ? "model" : "agent")) + '</span></span>' +
        '</button>';
    }).join("");
  }

  function setView(view) {
    state.view = view;
    document.querySelectorAll("[data-wb-tab]").forEach(function (button) {
      button.classList.toggle("active", button.getAttribute("data-wb-tab") === view);
    });
    ["chat", "terminal", "changes", "tests"].forEach(function (key) {
      const el = $("wb" + key.charAt(0).toUpperCase() + key.slice(1));
      if (el) el.hidden = key !== view;
    });
    if (view === "terminal") {
      const body = $("wbTerminalBody");
      if (body) body.scrollTop = body.scrollHeight;
    }
  }

  function renderHeader() {
    const run = state.detail;
    const empty = $("wbEmpty");
    const chat = $("wbChat");
    if (!run) {
      if (empty) empty.hidden = false;
      if (chat) chat.hidden = true;
      ["wbTerminal", "wbChanges", "wbTests"].forEach(function (id) { const el = $(id); if (el) el.hidden = true; });
      $("wbKicker").textContent = "NO SESSION";
      $("wbTitle").textContent = "工作台";
      $("wbMeta").textContent = "选择一个会话，或新建一个。";
      $("wbActions").querySelectorAll("#wbStopBtn,#wbCommitBtn").forEach(function (b) { b.hidden = true; });
      $("wbFootStatus").textContent = "BRIDGE " + (state.online ? "ONLINE" : "OFFLINE");
      $("wbFootPath").textContent = "";
      return;
    }
    if (empty) empty.hidden = true;
    const ws = workspaceFor(run);
    $("wbKicker").textContent = (workspaceName(run) + " / " + (run.branch || "worktree")).toUpperCase();
    $("wbTitle").textContent = runTitle(run);
    $("wbMeta").textContent = [
      statusLabel(run),
      duration(run) ? "Worked for " + duration(run) : "",
      run.executor === "native" ? "model" : "local agent",
      ws && ws.path ? ws.path : ""
    ].filter(Boolean).join(" · ");
    $("wbStopBtn").hidden = !(run.status === "running" || run.status === "starting" || run.status === "queued");
    $("wbCommitBtn").hidden = !(run.status === "waiting_approval" && run.diff);
    setView(state.view === "chat" && !run ? "chat" : state.view);
  }

  function chatHTML(run) {
    const output = cleanLog(run.agentOutput || run.logTail || "");
    const summary = (run.claim && run.claim.summary) || "";
    const bodyText = summary || output || (run.status === "running" ? "Agent 正在工作…" : "还没有输出。");
    const workClass = statusClass(run);
    const work = '<div class="wb-work-row ' + workClass + '"><i></i><b>' +
      esc(statusLabel(run)) + '</b><span>' +
      (duration(run) ? 'Worked for ' + esc(duration(run)) : '') +
      (run.diff ? ' · diff ready' : '') + '</span></div>';
    const assistantBody = bodyText.length > 4500 ? bodyText.slice(-4500) : bodyText;
    return '<div class="wb-thread-inner">' +
      '<div class="wb-msg user"><div class="wb-msg-body">' + esc(run.prompt || "") + '</div></div>' +
      '<div class="wb-msg assistant"><div class="wb-msg-body">' + work +
      '<div class="wb-msg-head"><b>' + esc(agentName(run)) + '</b><time>' +
      esc(ago(run.createdAt)) + '</time></div>' +
      '<div>' + esc(assistantBody) + '</div>' +
      (run.status === "running" ? '<div class="wb-typing">Agent 正在执行，切换到 Terminal 看实时日志。</div>' : '') +
      '</div></div></div>';
  }

  function agentName(run) {
    if (!run) return "Agent";
    if (run.executor === "native") return "Model · " + (state.provider.name || state.provider.id || "provider");
    if (/codex/i.test(run.agentCmd || "")) return "Codex";
    if (/claude/i.test(run.agentCmd || "")) return "Claude Code";
    return "Local agent";
  }

  function renderChat() {
    const thread = $("wbThread");
    if (!thread) return;
    if (!state.detail) { thread.innerHTML = ""; return; }
    thread.innerHTML = chatHTML(state.detail);
    thread.scrollTop = thread.scrollHeight;
    const canContinue = ["waiting_approval", "done", "committed", "failed", "stopped"].indexOf(state.detail.status) >= 0;
    const draft = $("wbDraft");
    const send = $("wbSendBtn");
    const hint = $("wbComposerHint");
    if (send) send.disabled = !canContinue || state.busy;
    if (draft) draft.disabled = !canContinue || state.busy;
    if (hint) hint.textContent = canContinue ?
      (state.detail.checkpointCommit ? "从当前检查点继续，会新建一个 run" : "发送反馈，继续这个会话") :
      "运行中；结束后可继续";
  }

  function diffHTML(diff) {
    if (!diff) return "没有改动。";
    return String(diff).split("\n").map(function (line) {
      let cls = "";
      if (line.indexOf("+++") === 0 || line.indexOf("---") === 0 || line.indexOf("diff --git") === 0) cls = "meta";
      else if (line.charAt(0) === "+") cls = "add";
      else if (line.charAt(0) === "-") cls = "del";
      else if (line.indexOf("@@") === 0) cls = "meta";
      return cls ? '<span class="' + cls + '">' + esc(line) + "</span>" : esc(line);
    }).join("\n");
  }

  function renderViews() {
    const run = state.detail;
    if (!run) return;
    $("wbTerminalBody").textContent = cleanLog(run.agentOutput || run.logTail || "") || "No output yet.";
    $("wbTerminalLabel").textContent = agentName(run).toUpperCase() + " · LOG";
    $("wbTerminalStatus").textContent = statusLabel(run) + (run.exitCode != null ? " · exit " + run.exitCode : "");
    const files = (String(run.diff || "").match(/^diff --git /gm) || []).length;
    $("wbChangeCount").textContent = files ? String(files) : "";
    $("wbChangesLabel").textContent = files ? files + " file" + (files === 1 ? "" : "s") : "no changes";
    $("wbChangesBody").innerHTML = diffHTML(run.diff);
    $("wbTestsLabel").textContent = run.testOutput ? (run.exitCode === 0 ? "passed" : "output") : "not run";
    $("wbTestsBody").textContent = run.testOutput || "没有配置测试命令，或测试尚未运行。";
    $("wbFootPath").textContent = run.worktree || "";
    $("wbFootStatus").textContent = "BRIDGE " + (state.online ? "ONLINE" : "OFFLINE") + " · " + statusLabel(run);
  }

  function renderAll() {
    renderSessions();
    renderHeader();
    if (state.detail) {
      renderChat();
      renderViews();
      if (state.view === "chat") setView("chat");
    }
  }

  function toast(text) {
    const el = $("wbToast");
    if (!el) return;
    el.textContent = text;
    el.classList.add("show");
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(function () { el.classList.remove("show"); }, 2600);
  }

  async function loadDetail() {
    if (!state.selectedId) { state.detail = null; renderAll(); return; }
    try {
      const data = await api("/code/runs/" + encodeURIComponent(state.selectedId));
      state.detail = data.run || null;
      state.online = true;
    } catch (err) {
      state.detail = null;
      state.online = false;
    }
    renderAll();
  }

  async function loadLocalAgents() {
    if (state.agents.length) return state.agents;
    try {
      const data = await api("/system/local-agents", null, 9000);
      state.agents = (data.agents || []).filter(function (a) { return a.available && a.command; });
    } catch (err) {
      state.agents = [];
    }
    return state.agents;
  }

  async function loadProvider() {
    try {
      const results = await Promise.all([
        api("/missions/overview", null, 6000),
        api("/providers", null, 6000).catch(function () { return { providers: [] }; })
      ]);
      const ai = (results[0] || {}).ai || {};
      const providers = (results[1] || {}).providers || [];
      const provider = providers.find(function (p) { return p.id === ai.provider; }) || null;
      state.provider = {
        available: !!ai.available && !!ai.provider,
        id: ai.provider || "",
        name: (provider && provider.name) || ai.provider || ""
      };
    } catch (err) {
      state.provider = { available: false, id: "", name: "" };
    }
    return state.provider;
  }

  async function loadAll(select) {
    state.loading = true;
    state.online = false;
    try {
      const data = await api("/code/workspaces");
      state.workspaces = data.workspaces || [];
      state.online = true;
      const lists = await Promise.all(state.workspaces.slice(0, 12).map(function (ws) {
        return api("/code/runs?workspaceId=" + encodeURIComponent(ws.id)).then(function (res) {
          return (res.runs || []).map(function (run) { return Object.assign({}, run, { workspaceId: ws.id }); });
        }).catch(function () { return []; });
      }));
      state.runs = lists.reduce(function (all, rows) { return all.concat(rows); }, []);
      if (state.runs.length && !state.runs.some(function (r) { return r.id === state.selectedId; })) {
        state.selectedId = state.runs[0].id;
      }
      if (select) state.selectedId = select;
      renderSessions();
      await loadDetail();
      if (!state.detail && state.selectedId) renderAll();
    } catch (err) {
      state.online = false;
      state.workspaces = [];
      state.runs = [];
      renderSessions();
      renderAll();
    } finally {
      state.loading = false;
      renderSessions();
    }
  }

  function startPolling() {
    stopPolling();
    state.detailTimer = window.setInterval(function () {
      if (!state.selectedId) return;
      loadDetail();
    }, 1600);
    state.listTimer = window.setInterval(function () { loadAll(); }, 10000);
  }

  function stopPolling() {
    if (state.detailTimer) window.clearInterval(state.detailTimer);
    if (state.listTimer) window.clearInterval(state.listTimer);
    state.detailTimer = null;
    state.listTimer = null;
  }

  async function selectRun(id) {
    state.selectedId = id;
    try { history.replaceState(null, "", "?run=" + encodeURIComponent(id)); } catch (err) {}
    renderSessions();
    await loadDetail();
    setView(state.view || "chat");
  }

  async function sendFeedback() {
    const draft = $("wbDraft");
    const text = String((draft && draft.value) || "").trim();
    if (!text || !state.detail || state.busy) return;
    const runId = state.detail.id;
    state.busy = true;
    renderChat();
    try {
      const data = await api("/code/runs/" + encodeURIComponent(runId) + "/continue", {
        method: "POST",
        body: JSON.stringify({ feedback: text })
      }, 30000);
      if (draft) draft.value = "";
      const child = data.run || {};
      toast("已从检查点继续 · " + (child.id || "新 run"));
      state.busy = false;
      await loadAll(child.id || "");
      startPolling();
    } catch (err) {
      state.busy = false;
      toast("继续失败 · " + (err.message || err));
      renderChat();
    }
  }

  async function stopRun() {
    if (!state.detail) return;
    try {
      await api("/code/runs/" + encodeURIComponent(state.detail.id) + "/stop", { method: "POST" }, 20000);
      toast("已停止");
      loadAll();
    } catch (err) { toast("停止失败 · " + (err.message || err)); }
  }

  async function commitRun() {
    if (!state.detail) return;
    try {
      const data = await api("/code/runs/" + encodeURIComponent(state.detail.id) + "/commit", { method: "POST" }, 40000);
      toast("已提交 · " + ((data.mergeCommit || "").slice(0, 8) || "done"));
      loadAll();
    } catch (err) { toast("提交失败 · " + (err.message || err)); }
  }

  function readRecents() {
    try {
      const rows = JSON.parse(localStorage.getItem(RECENTS_KEY) || "[]");
      return Array.isArray(rows) ? rows.filter(function (x) { return typeof x === "string" && x; }).slice(0, 5) : [];
    } catch (err) { return []; }
  }

  function remember(path) {
    const rows = readRecents().filter(function (x) { return x !== path; });
    rows.unshift(path);
    try { localStorage.setItem(RECENTS_KEY, JSON.stringify(rows.slice(0, 5))); } catch (err) {}
    renderRecents();
  }

  function renderRecents() {
    const box = $("wbRecents");
    if (!box) return;
    const rows = readRecents();
    box.hidden = !rows.length;
    box.innerHTML = rows.map(function (path) {
      const name = String(path).replace(/\/+$/, "").split("/").filter(Boolean).pop() || path;
      return '<button type="button" class="wb-recent" data-wb-recent="' + esc(path) +
        '" title="' + esc(path) + '">' + esc(name) + "</button>";
    }).join("");
  }

  async function openNew() {
    if (state.busy) return;
    const modal = $("wbModal");
    const prompt = $("wbNewPrompt");
    const path = $("wbNewPath");
    const error = $("wbModalError");
    if (error) error.hidden = true;
    if (prompt) prompt.value = "";
    if (path) path.value = "";
    modal.hidden = false;
    renderRecents();
    await Promise.all([loadLocalAgents(), loadProvider()]);
    const select = $("wbNewAgent");
    const agents = state.agents;
    if (select) {
      const options = agents.map(function (a) {
        return '<option value="' + esc(a.id) + '">' + esc(a.name) + (a.version ? " · " + esc(a.version) : "") + "</option>";
      });
      if (state.provider.available) {
        options.push('<option value="__model__">模型 · ' + esc(state.provider.name || state.provider.id) + "</option>");
      }
      select.innerHTML = options.join("") || '<option value="">没有可用执行者</option>';
      $("wbAgentWrap").hidden = !options.length;
    }
    window.setTimeout(function () { if (prompt) prompt.focus(); }, 50);
  }

  function closeNew() {
    const modal = $("wbModal");
    if (modal) modal.hidden = true;
  }

  async function pickFolder() {
    if (state.picked) return;
    state.picked = true;
    const button = $("wbPickBtn");
    if (button) { button.disabled = true; button.textContent = "选择中…"; }
    try {
      const result = await api("/system/pick-folder", { method: "POST", body: "{}" }, 185000);
      if (result && result.path) {
        $("wbNewPath").value = result.path;
        remember(result.path);
      }
    } catch (err) {
      showModalError("无法打开系统选择器，请手动粘贴文件夹路径。");
    } finally {
      state.picked = false;
      if (button) { button.disabled = false; button.textContent = "选择…"; }
    }
  }

  function showModalError(text) {
    const el = $("wbModalError");
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
  }

  async function startSession() {
    if (state.busy) return;
    const prompt = String(($("wbNewPrompt") || {}).value || "").trim();
    const path = String(($("wbNewPath") || {}).value || "").trim();
    const agentId = ($("wbNewAgent") || {}).value || "";
    if (prompt.length < 4) { showModalError("先写清楚要让 Agent 做什么。"); return; }
    if (!path) { showModalError("请选择项目文件夹。"); return; }
    const agent = state.agents.find(function (a) { return a.id === agentId; }) || null;
    const useModel = agentId === "__model__" || (!agent && state.provider.available);
    if (!agent && !useModel) { showModalError("没有可用执行者。先接入本机 Agent 或模型。"); return; }
    state.busy = true;
    const start = $("wbStartBtn");
    if (start) { start.disabled = true; start.textContent = "启动中…"; }
    showModalError("");
    try {
      let workspace = state.workspaces.find(function (ws) { return ws.path === path; });
      if (!workspace) {
        const created = await api("/code/workspaces", {
          method: "POST",
          body: JSON.stringify({ path: path, name: path.replace(/\/+$/, "").split("/").pop() || "project" })
        }, 20000);
        workspace = created.workspace || {};
      }
      const body = {
        workspaceId: workspace.id,
        prompt: prompt,
        executor: agent ? "cli" : "native",
        permission: "review",
        testCommand: ""
      };
      if (agent) body.agentCmd = agent.command;
      else body.providerId = state.provider.id;
      const result = await api("/code/runs", { method: "POST", body: JSON.stringify(body) }, 30000);
      remember(path);
      closeNew();
      await loadAll((result.run || {}).id || "");
      startPolling();
      toast("会话已开始 · " + ((result.run || {}).id || "queued"));
    } catch (err) {
      showModalError(err.message || String(err));
    } finally {
      state.busy = false;
      if (start) { start.disabled = false; start.textContent = "开始"; }
    }
  }

  function bind() {
    document.addEventListener("click", function (event) {
      const run = event.target.closest("[data-wb-run]");
      if (run) {
        selectRun(run.getAttribute("data-wb-run"));
        shell.classList.remove("side-open");
        return;
      }
      if (event.target.closest("#wbMenuBtn")) { shell.classList.toggle("side-open"); return; }
      const tab = event.target.closest("[data-wb-tab]");
      if (tab) {
        if (!state.detail) { toast("先新建或选择一个会话"); return; }
        setView(tab.getAttribute("data-wb-tab"));
        return;
      }
      if (event.target.closest("[data-wb-close]")) { closeNew(); return; }
      const recent = event.target.closest("[data-wb-recent]");
      if (recent) { $("wbNewPath").value = recent.getAttribute("data-wb-recent") || ""; return; }
      if (event.target.closest("#wbNewBtn") || event.target.closest("#wbTabNewBtn") ||
          event.target.closest("#wbEmptyNewBtn")) { openNew(); return; }
      if (event.target.closest("#wbPickBtn")) { pickFolder(); return; }
      if (event.target.closest("#wbStartBtn")) { startSession(); return; }
      if (event.target.closest("#wbSendBtn")) { sendFeedback(); return; }
      if (event.target.closest("#wbStopBtn")) { stopRun(); return; }
      if (event.target.closest("#wbCommitBtn")) { commitRun(); return; }
      if (event.target.closest("#wbRefreshBtn")) { loadAll(); return; }
      if (event.target.closest("#wbOpenOfficeBtn")) { location.href = "index.html"; return; }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !$("wbModal").hidden) { closeNew(); return; }
      if (event.key === "n" && !event.metaKey && !event.ctrlKey && !/INPUT|TEXTAREA|SELECT/.test((event.target.tagName || ""))) {
        event.preventDefault();
        openNew();
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing &&
          event.target && event.target.id === "wbNewPrompt") {
        event.preventDefault();
        startSession();
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing &&
          event.target && event.target.id === "wbDraft") {
        event.preventDefault();
        sendFeedback();
      }
    });
    const draft = $("wbDraft");
    if (draft) {
      draft.addEventListener("input", function () {
        draft.style.height = "auto";
        draft.style.height = Math.min(150, Math.max(58, draft.scrollHeight)) + "px";
      });
    }
    const select = $("wbNewAgent");
    if (select) select.addEventListener("change", function () {});
  }

  async function boot() {
    bind();
    if (SELFTEST) {
      state.selftestRuns = [fixtureRun()];
    }
    await loadAll(state.selectedId || "");
    if (state.runs.length && state.selectedId) await loadDetail();
    startPolling();
    setView("chat");
  }

  window.AgentOfficeWorkbench = {
    state: state,
    reload: function () { return loadAll(); },
    select: selectRun,
    setView: setView,
    openNew: openNew
  };

  boot();
})();

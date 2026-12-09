(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const SELFTEST = params.get("selftest") === "1";
  const RECENTS_KEY = "agent-office.workbench-recents.v1";
  const SPLIT_KEY = "agent-office.workbench-split.v1";
  const SPLIT_RATIO_KEY = "agent-office.workbench-split-ratio.v1";
  const SPLIT_MIN_WIDTH = 1000;
  const PTY_WAIT = Math.max(0, Math.min(20,
    Number(params.get("ptywait") || 8) || 0));

  function storedSplit() {
    try { return localStorage.getItem(SPLIT_KEY) === "1"; } catch (err) { return false; }
  }

  function clampRatio(value) {
    const ratio = Number(value);
    if (!isFinite(ratio)) return 0.52;
    return Math.max(0.28, Math.min(0.72, ratio));
  }

  function storedSplitRatio() {
    try { return clampRatio(localStorage.getItem(SPLIT_RATIO_KEY) || 0.52); }
    catch (err) { return 0.52; }
  }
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
    split: storedSplit(),
    splitRatio: storedSplitRatio(),
    pty: {
      term: null, fit: null, observer: null, starting: false, inited: false,
      runId: "", tabs: [], activeId: "", nextLabel: 1,
      cursor: 0, started: false, alive: false, generation: 0, loopGen: 0,
      exitCode: null, failedRun: "", output: "", note: ""
    },
    loading: false,
    detailTimer: null,
    listTimer: null,
    busy: false,
    picked: false,
    online: false,
    selftestRuns: [],
    selftestTerminals: []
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
    if (path.indexOf("/code/runs/") === 0 && path.indexOf("/terminal") >= 0) {
      if (!state.selftestTerminals) state.selftestTerminals = [];
      const terms = state.selftestTerminals;
      const describe = function (term) {
        return { id: term.id, runId: term.runId, cwd: "/tmp/checkout-flow",
                 shell: "zsh", cols: term.cols, rows: term.rows,
                 alive: term.alive, createdAt: term.createdAt };
      };
      if (method === "POST") {
        const body = JSON.parse((options && options.body) || "{}");
        if (body.op === "list") {
          return { ok: true, terminals: terms.map(describe) };
        }
        if (body.op === "start") {
          window.__wbTerminalStart = body;
          const index = terms.length + 1;
          const term = {
            id: "term-demo-" + index, runId: path.split("/")[3],
            cols: body.cols || 100, rows: body.rows || 30, alive: true,
            createdAt: new Date().toISOString(),
            text: index === 1 ?
              "\u001b[32m29 passed\u001b[0m (1.4s)\r\n$ " :
              "SECOND_SHELL_READY\r\n$ "
          };
          terms.push(term);
          return { ok: true, terminal: describe(term),
                   terminals: terms.map(describe) };
        }
        if (body.op === "input") {
          window.__wbTerminalInput = (window.__wbTerminalInput || "") + (body.data || "");
          window.__wbTerminalLastInput = { id: body.terminalId, data: body.data || "" };
          return { ok: true };
        }
        if (body.op === "resize") {
          window.__wbTerminalResize = body;
          return { ok: true, cols: body.cols, rows: body.rows };
        }
        if (body.op === "stop") {
          window.__wbTerminalStopped = body.terminalId;
          const index = terms.findIndex(function (term) {
            return term.id === body.terminalId;
          });
          if (index >= 0) terms.splice(index, 1);
          return { ok: true, alive: false, terminals: terms.map(describe) };
        }
      }
      const query = new URLSearchParams((path.split("?")[1] || ""));
      const terminalId = query.get("terminalId") || "";
      const cursor = Math.max(0, Number(query.get("cursor") || 0) || 0);
      const term = terms.find(function (row) { return row.id === terminalId; }) ||
        terms[terms.length - 1];
      if (!term) throw new Error("selftest: terminal not found");
      const text = term.text || "";
      const chunk = cursor < text.length ? text.slice(cursor) : "";
      return { terminal: {
        id: term.id, cursor: cursor + chunk.length, data: chunk ? btoa(chunk) : "",
        reset: cursor === 0 && text.length > 0, alive: term.alive, exitCode: null,
        cols: term.cols, rows: term.rows, shell: "zsh"
      } };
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

  function viewEl(key) {
    return $("wb" + key.charAt(0).toUpperCase() + key.slice(1));
  }

  function splitActive() {
    return !!state.split && !!state.detail && window.innerWidth > SPLIT_MIN_WIDTH;
  }

  function rightView() {
    return state.view === "chat" ? "terminal" : state.view;
  }

  function terminalVisible() {
    const el = $("wbTerminal");
    return !!el && !el.hidden;
  }

  function persistSplit() {
    try {
      localStorage.setItem(SPLIT_KEY, state.split ? "1" : "0");
    } catch (err) {}
  }

  function persistSplitRatio() {
    try {
      localStorage.setItem(SPLIT_RATIO_KEY, String(state.splitRatio));
    } catch (err) {}
  }

  function applySplitRatio() {
    const views = $("wbViews");
    if (!views) return;
    views.style.gridTemplateColumns = splitActive() ?
      (state.splitRatio * 100).toFixed(2) + "% 6px minmax(0, 1fr)" : "";
    const handle = $("wbSplitHandle");
    if (handle) {
      handle.hidden = !splitActive();
      handle.setAttribute("aria-valuenow", String(Math.round(state.splitRatio * 100)));
    }
  }

  function updateTabs() {
    const active = splitActive() ? rightView() : state.view;
    document.querySelectorAll("[data-wb-tab]").forEach(function (button) {
      button.classList.toggle("active", button.getAttribute("data-wb-tab") === active);
    });
    const split = $("wbSplitBtn");
    if (split) {
      split.setAttribute("aria-pressed", splitActive() ? "true" : "false");
      split.title = splitActive() ? "取消分屏" : "分屏：Chat + 当前视图";
    }
  }

  function layoutViews() {
    const views = $("wbViews");
    const empty = $("wbEmpty");
    if (!views) return;
    const run = state.detail;
    ["chat", "terminal", "changes", "tests"].forEach(function (key) {
      const el = viewEl(key);
      if (el) el.hidden = true;
    });
    views.hidden = !run;
    views.classList.toggle("split", splitActive());
    applySplitRatio();
    if (!run) {
      if (empty) empty.hidden = false;
      updateTabs();
      return;
    }
    if (empty) empty.hidden = true;
    if (splitActive()) {
      const chat = viewEl("chat");
      const right = viewEl(rightView());
      if (chat) chat.hidden = false;
      if (right) right.hidden = false;
    } else {
      const active = viewEl(state.view);
      if (active) active.hidden = false;
    }
    updateTabs();
    if (terminalVisible()) mountPty();
  }

  function setView(view) {
    state.view = view;
    layoutViews();
    if (view === "terminal" || splitActive()) {
      window.requestAnimationFrame(fitPty);
    }
    if (view === "terminal" && $("wbTerminalBody")) {
      $("wbTerminalBody").scrollTop = $("wbTerminalBody").scrollHeight;
    }
  }

  function toggleSplit() {
    if (window.innerWidth <= SPLIT_MIN_WIDTH) {
      toast("窗口太窄；分屏需要 1000px 以上");
      return;
    }
    if (!state.detail) {
      toast("先新建或选择一个会话");
      return;
    }
    state.split = !state.split;
    if (state.split && state.view === "chat") state.view = "terminal";
    persistSplit();
    layoutViews();
    if (state.split) {
      window.requestAnimationFrame(function () {
        fitPty();
        mountPty();
      });
    }
  }

  function setupSplitHandle() {
    const handle = $("wbSplitHandle");
    const views = $("wbViews");
    if (!handle || !views) return;
    let dragging = false;
    function ratioFromEvent(event) {
      const rect = views.getBoundingClientRect();
      if (!rect.width) return state.splitRatio;
      return clampRatio((event.clientX - rect.left) / rect.width);
    }
    handle.addEventListener("pointerdown", function (event) {
      if (!splitActive()) return;
      event.preventDefault();
      dragging = true;
      try { handle.setPointerCapture(event.pointerId); } catch (err) {}
      document.body.classList.add("wb-resizing");
    });
    handle.addEventListener("pointermove", function (event) {
      if (!dragging) return;
      event.preventDefault();
      state.splitRatio = ratioFromEvent(event);
      applySplitRatio();
    });
    function finish(event) {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove("wb-resizing");
      try { handle.releasePointerCapture(event.pointerId); } catch (err) {}
      persistSplitRatio();
      fitPty();
    }
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("dblclick", function () {
      if (!splitActive()) return;
      state.splitRatio = 0.52;
      applySplitRatio();
      persistSplitRatio();
      fitPty();
    });
    handle.addEventListener("keydown", function (event) {
      if (!splitActive()) return;
      let delta = 0;
      if (event.key === "ArrowLeft") delta = -0.02;
      else if (event.key === "ArrowRight") delta = 0.02;
      else return;
      event.preventDefault();
      state.splitRatio = clampRatio(state.splitRatio + delta);
      applySplitRatio();
      persistSplitRatio();
      fitPty();
    });
  }

  function ptySupported() {
    return !!(window.Terminal && window.FitAddon && window.FitAddon.FitAddon);
  }

  function ptyActive(run) {
    return !!(run && state.pty.started && state.pty.runId === run.id);
  }

  function b64bytes(value) {
    const raw = window.atob(String(value || ""));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  function activeTab() {
    return state.pty.tabs.find(function (tab) {
      return tab.id === state.pty.activeId;
    }) || null;
  }

  function makeTab(desc, label) {
    return {
      id: String((desc && desc.id) || ""),
      label: "Shell " + label,
      alive: !desc || desc.alive !== false,
      exitCode: desc && desc.exitCode != null ? desc.exitCode : null,
      cursor: 0,
      output: "",
      attached: false
    };
  }

  function renderTermTabs() {
    const list = $("wbTermTabList");
    if (!list) return;
    list.innerHTML = state.pty.tabs.map(function (tab) {
      const active = tab.id === state.pty.activeId;
      return '<div class="wb-term-tab' +
        (active ? " active" : "") + (tab.alive ? "" : " exited") +
        '" data-wb-term="' + esc(tab.id) + '" role="tab" tabindex="0" aria-selected="' +
        (active ? "true" : "false") + '">' +
        '<i></i><span>' + esc(tab.label) + '</span>' +
        '<button type="button" class="wb-term-x" data-wb-term-close="' +
        esc(tab.id) + '" aria-label="关闭终端">×</button></div>';
    }).join("");
    const add = $("wbTermNewBtn");
    if (add) add.disabled = state.pty.tabs.length >= 4 || state.pty.starting;
  }

  function updateTermHeader() {
    if (!state.detail) return;
    const tab = activeTab();
    $("wbTerminalLabel").textContent = agentName(state.detail).toUpperCase() +
      (tab ? " · " + tab.label.toUpperCase() : " · LOG");
  }

  function ensureTerm() {
    if (state.pty.term || !ptySupported()) return state.pty.term;
    const term = new window.Terminal({
      cursorBlink: true,
      fontFamily: uiMonospace(),
      fontSize: 12,
      lineHeight: 1.35,
      scrollback: 5000,
      theme: {
        background: "#070a0b",
        foreground: "#c3ccce",
        cursor: "#b9e6d8",
        cursorAccent: "#070a0b",
        selectionBackground: "rgba(185, 230, 216, 0.18)",
        black: "#151a1c", red: "#e08d8d", green: "#8fd9c4",
        yellow: "#e5b86b", blue: "#9fc9e8", magenta: "#c7a8e0",
        cyan: "#8fd6d0", white: "#d6d9db",
        brightBlack: "#657073", brightRed: "#f0a8a8", brightGreen: "#a8ead6",
        brightYellow: "#f0cd8a", brightBlue: "#b7dbf2", brightMagenta: "#d9c0ef",
        brightCyan: "#a8e6e0", brightWhite: "#f2f4f4"
      }
    });
    const fit = new window.FitAddon.FitAddon();
    term.loadAddon(fit);
    term.open($("wbXterm"));
    term.onData(sendPtyInput);
    term.onResize(function (size) {
      if (!state.pty.started || !state.pty.runId || !state.pty.activeId) return;
      api("/code/runs/" + encodeURIComponent(state.pty.runId) + "/terminal", {
        method: "POST",
        body: JSON.stringify({ op: "resize", cols: size.cols, rows: size.rows,
                               terminalId: state.pty.activeId })
      }, 8000).catch(function () {});
    });
    state.pty.term = term;
    state.pty.fit = fit;
    if (window.ResizeObserver) {
      state.pty.observer = new window.ResizeObserver(function () { fitPty(); });
      state.pty.observer.observe($("wbPty"));
    }
    return term;
  }

  function uiMonospace() {
    return '"SF Mono", Menlo, Consolas, "Liberation Mono", monospace';
  }

  function fitPty() {
    if (!state.pty.fit || !terminalVisible()) return;
    try { state.pty.fit.fit(); } catch (err) {}
  }

  function setPtyStatus() {
    const el = $("wbTerminalStatus");
    if (!el) return;
    const tab = activeTab();
    if (!state.pty.started || !tab) { el.textContent = "no terminal"; return; }
    el.textContent = "pty · " + (tab.alive ? "live" :
      "exited" + (tab.exitCode != null ? " " + tab.exitCode : ""));
  }

  function showPtyFallback(text) {
    state.pty.note = text || "log only";
    $("wbPty").hidden = true;
    $("wbTerminalBody").hidden = false;
    if (state.detail) {
      $("wbTerminalLabel").textContent = agentName(state.detail).toUpperCase() + " · LOG";
    }
    $("wbTerminalStatus").textContent = state.pty.note;
  }

  function detachPty() {
    state.pty.generation += 1;
    state.pty.runId = "";
    state.pty.tabs = [];
    state.pty.activeId = "";
    state.pty.nextLabel = 1;
    state.pty.inited = false;
    state.pty.cursor = 0;
    state.pty.started = false;
    state.pty.alive = false;
    state.pty.exitCode = null;
    state.pty.failedRun = "";
    state.pty.output = "";
    state.pty.note = "";
    if (state.pty.term) {
      try { state.pty.term.reset(); } catch (err) {}
    }
    renderTermTabs();
    const pty = $("wbPty");
    const body = $("wbTerminalBody");
    if (pty) pty.hidden = true;
    if (body) body.hidden = false;
    if (state.detail) {
      $("wbTerminalLabel").textContent = agentName(state.detail).toUpperCase() + " · LOG";
      $("wbTerminalStatus").textContent = "";
    }
  }

  function sendPtyInput(data) {
    if (!state.pty.started || !state.pty.alive || !state.pty.runId ||
        !state.pty.activeId || !data) return;
    api("/code/runs/" + encodeURIComponent(state.pty.runId) + "/terminal", {
      method: "POST",
      body: JSON.stringify({ op: "input", data: data,
                             terminalId: state.pty.activeId })
    }, 8000).catch(function (err) {
      if (err && (err.code === "terminal_exited" ||
                  err.code === "terminal_not_started" ||
                  err.code === "terminal_not_found")) {
        const tab = activeTab();
        if (tab) tab.alive = false;
        state.pty.alive = false;
        renderTermTabs();
        setPtyStatus();
      }
    });
  }

  function readPtyLoop(runId, terminalId, generation) {
    if (!state.pty.term || state.pty.loopGen === generation) return;
    state.pty.loopGen = generation;
    const term = state.pty.term;
    (async function loop() {
      let first = true;
      try {
        while (state.pty.runId === runId &&
               state.pty.activeId === terminalId &&
               state.pty.generation === generation &&
               terminalVisible() && (first || state.pty.alive)) {
          first = false;
          let data;
          try {
            data = await api("/code/runs/" + encodeURIComponent(runId) +
              "/terminal?terminalId=" + encodeURIComponent(terminalId) +
              "&cursor=" + state.pty.cursor + "&wait=" + PTY_WAIT, null, 20000);
          } catch (err) {
            if (state.pty.generation !== generation) break;
            if (err && (err.code === "terminal_not_started" ||
                        err.code === "terminal_exited" ||
                        err.code === "terminal_not_found")) {
              const tab = activeTab();
              if (tab) tab.alive = false;
              state.pty.alive = false;
              break;
            }
            await new Promise(function (resolve) { setTimeout(resolve, 450); });
            continue;
          }
          if (state.pty.generation !== generation) break;
          const payload = data.terminal || {};
          if (payload.reset) {
            try { term.reset(); } catch (err) {}
          }
          if (payload.data) {
            const bytes = b64bytes(payload.data);
            term.write(bytes);
            try {
              const text = new TextDecoder("utf-8").decode(bytes);
              const tab = activeTab();
              if (tab) tab.output = (tab.output + text).slice(-4000);
              state.pty.output = (state.pty.output + text).slice(-4000);
            } catch (err) {}
          }
          const tab = activeTab();
          if (tab) {
            tab.cursor = payload.cursor || 0;
            tab.alive = !!payload.alive;
            tab.exitCode = payload.exitCode;
          }
          state.pty.cursor = payload.cursor || 0;
          state.pty.alive = !!payload.alive;
          state.pty.exitCode = payload.exitCode;
          if (state.detail && state.pty.runId === state.detail.id) setPtyStatus();
          if (!payload.alive) {
            renderTermTabs();
            break;
          }
          if (!payload.data) {
            await new Promise(function (resolve) { setTimeout(resolve, 140); });
          }
        }
      } finally {
        if (state.pty.loopGen === generation) state.pty.loopGen = 0;
      }
      if (state.pty.generation === generation) setPtyStatus();
    })();
  }

  function attachTerminal(tab) {
    if (!tab || !state.pty.term) return;
    state.pty.generation += 1;
    const generation = state.pty.generation;
    tab.cursor = 0;
    tab.output = "";
    tab.attached = true;
    state.pty.activeId = tab.id;
    state.pty.started = true;
    state.pty.cursor = 0;
    state.pty.output = "";
    state.pty.alive = !!tab.alive;
    state.pty.exitCode = tab.exitCode;
    state.pty.note = "";
    $("wbPty").hidden = false;
    $("wbTerminalBody").hidden = true;
    try { state.pty.term.reset(); } catch (err) {}
    updateTermHeader();
    renderTermTabs();
    setPtyStatus();
    fitPty();
    readPtyLoop(state.pty.runId, tab.id, generation);
  }

  async function addTerminal() {
    const run = state.detail;
    if (!run || state.pty.starting || !state.pty.term) return;
    if (state.pty.tabs.length >= 4) {
      toast("每个会话最多 4 个终端");
      return;
    }
    state.pty.starting = true;
    renderTermTabs();
    try {
      fitPty();
      const data = await api("/code/runs/" + encodeURIComponent(run.id) + "/terminal", {
        method: "POST",
        body: JSON.stringify({ op: "start", cols: state.pty.term.cols || 100,
                               rows: state.pty.term.rows || 30 })
      }, 15000);
      if (state.pty.runId !== run.id) return;
      const tab = makeTab(data.terminal || {}, state.pty.nextLabel);
      state.pty.nextLabel += 1;
      state.pty.tabs.push(tab);
      state.pty.inited = true;
      state.pty.note = "";
      attachTerminal(tab);
    } catch (err) {
      state.pty.failedRun = run.id;
      showPtyFallback(err && err.code === "terminal_unsupported" ?
        "本机不支持交互终端 · 显示日志" : "终端启动失败 · " + (err.message || err));
    } finally {
      state.pty.starting = false;
      renderTermTabs();
    }
  }

  async function switchTerminal(terminalId) {
    if (terminalId === state.pty.activeId) return;
    const tab = state.pty.tabs.find(function (row) { return row.id === terminalId; });
    if (tab) attachTerminal(tab);
  }

  async function closeTerminal(terminalId) {
    const run = state.detail;
    if (!run) return;
    try {
      await api("/code/runs/" + encodeURIComponent(run.id) + "/terminal", {
        method: "POST",
        body: JSON.stringify({ op: "stop", terminalId: terminalId })
      }, 10000);
    } catch (err) {}
    state.pty.tabs = state.pty.tabs.filter(function (tab) {
      return tab.id !== terminalId;
    });
    if (state.pty.activeId !== terminalId) {
      renderTermTabs();
      return;
    }
    state.pty.generation += 1;
    const next = state.pty.tabs.find(function (tab) { return tab.alive; }) ||
      state.pty.tabs[0] || null;
    if (next) {
      attachTerminal(next);
      return;
    }
    state.pty.activeId = "";
    state.pty.started = false;
    state.pty.alive = false;
    state.pty.cursor = 0;
    state.pty.output = "";
    if (state.pty.term) {
      try { state.pty.term.reset(); } catch (err) {}
    }
    renderTermTabs();
    updateTermHeader();
    showPtyFallback("没有终端 · 点 ＋ 新建");
  }

  async function mountPty() {
    const run = state.detail;
    if (!run || !terminalVisible()) return;
    if (!ptySupported()) {
      state.pty.failedRun = run.id;
      showPtyFallback("本机浏览器不支持 xterm · 显示日志");
      return;
    }
    if (state.pty.failedRun === run.id) return;
    if (state.pty.runId !== run.id && state.pty.starting) return;
    $("wbPty").hidden = false;
    $("wbTerminalBody").hidden = true;
    const term = ensureTerm();
    if (!term) {
      showPtyFallback("xterm unavailable · log only");
      return;
    }
    if (state.pty.runId !== run.id) {
      state.pty.starting = true;
      state.pty.generation += 1;
      state.pty.runId = run.id;
      state.pty.tabs = [];
      state.pty.activeId = "";
      state.pty.nextLabel = 1;
      state.pty.inited = false;
      state.pty.started = false;
      state.pty.alive = false;
      state.pty.cursor = 0;
      state.pty.output = "";
      state.pty.note = "";
      state.pty.exitCode = null;
      try { term.reset(); } catch (err) {}
      renderTermTabs();
      try {
        const data = await api("/code/runs/" + encodeURIComponent(run.id) +
          "/terminal", {
            method: "POST",
            body: JSON.stringify({ op: "list" })
          }, 15000);
        if (state.pty.runId !== run.id) return;
        state.pty.tabs = (data.terminals || []).map(function (row, index) {
          return makeTab(row, index + 1);
        });
        state.pty.nextLabel = state.pty.tabs.length + 1;
        state.pty.inited = true;
        if (!state.pty.tabs.length) {
          state.pty.starting = false;
          await addTerminal();
          return;
        }
        attachTerminal(state.pty.tabs.find(function (tab) {
          return tab.alive;
        }) || state.pty.tabs[0]);
      } catch (err) {
        state.pty.failedRun = run.id;
        showPtyFallback(err && err.code === "terminal_unsupported" ?
          "本机不支持交互终端 · 显示日志" :
          "终端启动失败 · " + (err.message || err));
      } finally {
        state.pty.starting = false;
        renderTermTabs();
      }
      return;
    }
    if (!state.pty.inited) return;
    const tab = activeTab();
    if (!tab) {
      if (state.pty.tabs.length) attachTerminal(state.pty.tabs[0]);
      return;
    }
    if (!tab.attached) {
      attachTerminal(tab);
      return;
    }
    fitPty();
    if (tab.alive && state.pty.loopGen !== state.pty.generation) {
      readPtyLoop(run.id, tab.id, state.pty.generation);
    } else {
      setPtyStatus();
    }
  }

  function renderHeader() {
    const run = state.detail;
    if (!run) {
      detachPty();
      layoutViews();
      $("wbKicker").textContent = "NO SESSION";
      $("wbTitle").textContent = "工作台";
      $("wbMeta").textContent = "选择一个会话，或新建一个。";
      $("wbActions").querySelectorAll("#wbStopBtn,#wbCommitBtn").forEach(function (b) { b.hidden = true; });
      $("wbFootStatus").textContent = "BRIDGE " + (state.online ? "ONLINE" : "OFFLINE");
      $("wbFootPath").textContent = "";
      return;
    }
    if (state.pty.runId && state.pty.runId !== run.id) detachPty();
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
    layoutViews();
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
    const pty = ptyActive(run);
    $("wbTerminalBody").textContent = cleanLog(run.agentOutput || run.logTail || "") || "No output yet.";
    $("wbTerminalBody").hidden = pty;
    $("wbPty").hidden = !pty;
    const tab = activeTab();
    $("wbTerminalLabel").textContent = agentName(run).toUpperCase() +
      (pty ? " · " + (tab ? tab.label.toUpperCase() : "PTY") : " · LOG");
    if (pty) {
      setPtyStatus();
    } else {
      $("wbTerminalStatus").textContent = state.pty.note ||
        (statusLabel(run) + (run.exitCode != null ? " · exit " + run.exitCode : ""));
    }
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
      layoutViews();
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
    if (state.selectedId !== id) detachPty();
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
    setupSplitHandle();
    document.addEventListener("click", function (event) {
      const run = event.target.closest("[data-wb-run]");
      if (run) {
        selectRun(run.getAttribute("data-wb-run"));
        shell.classList.remove("side-open");
        return;
      }
      if (event.target.closest("#wbMenuBtn")) { shell.classList.toggle("side-open"); return; }
      if (event.target.closest("#wbSplitBtn")) { toggleSplit(); return; }
      const termClose = event.target.closest("[data-wb-term-close]");
      if (termClose) {
        event.preventDefault();
        event.stopPropagation();
        closeTerminal(termClose.getAttribute("data-wb-term-close"));
        return;
      }
      const termTab = event.target.closest("[data-wb-term]");
      if (termTab) {
        switchTerminal(termTab.getAttribute("data-wb-term"));
        return;
      }
      if (event.target.closest("#wbTermNewBtn")) { addTerminal(); return; }
      const tab = event.target.closest("[data-wb-tab]");
      if (tab) {
        if (!state.detail) { toast("先新建或选择一个会话"); return; }
        const view = tab.getAttribute("data-wb-tab");
        if (view === "chat" && splitActive()) {
          state.split = false;
          persistSplit();
        }
        setView(view);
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
      const termTab = event.target && event.target.closest ?
        event.target.closest("[data-wb-term]") : null;
      if (termTab && (event.key === "Enter" || event.key === " ") &&
          !event.target.closest("[data-wb-term-close]")) {
        event.preventDefault();
        switchTerminal(termTab.getAttribute("data-wb-term"));
        return;
      }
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
    let resizeTimer = null;
    window.addEventListener("resize", function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(function () {
        layoutViews();
        fitPty();
      }, 120);
    });
  }

  async function boot() {
    bind();
    if (SELFTEST) {
      state.selftestRuns = [fixtureRun()];
      state.split = false;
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
    toggleSplit: toggleSplit,
    layout: layoutViews,
    typeTerminal: sendPtyInput,
    openNew: openNew
  };

  boot();
})();

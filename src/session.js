/* Agent Office session workspace — Orca-style three-pane live run view. */
(function () {
  "use strict";

  const $ = function (id) { return document.getElementById(id); };
  const params = new URLSearchParams(window.location.search);
  const STATUS_LABEL = {
    running: "运行中", ready: "待命", paused: "已暂停", done: "已完成",
    failed: "失败", queued: "排队中", starting: "启动中", dispatched: "已派发",
    review: "待验收", completed: "已完成", stopped: "已停止",
    pending: "待办", blocked: "已阻塞", racing: "对比中"
  };
  const COORD_LABEL = {
    working: "工作中…", waking: "唤醒中…", idle: "待命", paused: "已暂停", done: "已完成"
  };

  const state = {
    runs: [],
    workspaces: [],
    agents: [],
    creating: false,
    selectedId: params.get("run") || "",
    transcript: null,
    loading: false,
    busy: "",
    lastSignature: "",
    streamKey: "",
    files: {
      workerId: "",
      cache: {},
      expanded: {},
      preview: null,
      workerIndex: 0,
      tab: "files"
    },
    pollTimer: null,
    loadedOnce: false
  };

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function stored(name, fallback) {
    try {
      const value = localStorage.getItem(name);
      return value == null ? fallback : value;
    } catch (err) { return fallback; }
  }

  function bridge() {
    return String(stored("agent-office.bridge-url", "") ||
      "http://127.0.0.1:8787").replace(/\/+$/, "");
  }

  function headers(extra) {
    const out = Object.assign({ "Content-Type": "application/json" }, extra || {});
    if (window.AGENT_OFFICE_SESSION) out["X-Agent-Office-Session"] = window.AGENT_OFFICE_SESSION;
    return out;
  }

  async function api(path, options, timeout) {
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

  function toast(text, bad) {
    const el = $("sessToast");
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(function () { el.hidden = true; }, bad ? 4200 : 2200);
  }

  function ago(iso) {
    const t = Date.parse(iso || "");
    if (!t) return "";
    const sec = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (sec < 60) return "刚刚";
    if (sec < 3600) return Math.floor(sec / 60) + " 分钟前";
    if (sec < 86400) return Math.floor(sec / 3600) + " 小时前";
    return Math.floor(sec / 86400) + " 天前";
  }

  function clock(iso) {
    const d = iso ? new Date(iso) : new Date();
    if (isNaN(d.getTime())) return "";
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  function runTitle(run) {
    const text = String((run && run.objective) || "未命名运行").replace(/\s+/g, " ").trim();
    return text.length > 90 ? text.slice(0, 90) + "…" : text;
  }

  function runIsActive(run) {
    return !!run && run.status === "running" && (
      run.coordinatorStatus === "working" || run.coordinatorStatus === "waking" ||
      Number(run.activeCount || 0) > 0);
  }

  function runStatusKey(run) {
    if (!run) return "failed";
    if (run.status === "done") return "done";
    if (run.status === "paused") return "review";
    if (run.status === "running") return runIsActive(run) ? "running" : "idle";
    if (run.status === "failed") return "failed";
    return "review";
  }

  function runStatusLabel(run) {
    if (!run) return "—";
    if (run.status === "done") return "已完成";
    if (run.status === "paused") return "已暂停";
    if (run.status === "running") return runIsActive(run) ? "运行中" : "待命";
    return STATUS_LABEL[run.status] || run.status || "—";
  }

  function workspaceName(id) {
    const ws = state.workspaces.find(function (row) { return row.id === id; });
    if (!ws) return "";
    return ws.name || String(ws.path || "").split("/").pop() || ws.id;
  }

  function selectedRun() {
    return state.runs.find(function (row) { return row.id === state.selectedId; }) || null;
  }

  /* ------------------------------------------------------------- markdown */
  function inlineMd(text) {
    let value = esc(text);
    value = value.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    value = value.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    value = value.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    return value;
  }

  function renderMarkdown(raw) {
    const lines = String(raw || "").replace(/\r/g, "").split("\n");
    const out = [];
    let para = [];
    let fence = false;
    let code = [];
    function flush() {
      if (!para.length) return;
      out.push("<p>" + para.map(inlineMd).join("<br>") + "</p>");
      para = [];
    }
    lines.forEach(function (line) {
      if (fence) {
        if (/^```/.test(line)) {
          out.push("<pre><code>" + code.map(esc).join("\n") + "</code></pre>");
          code = []; fence = false;
        } else code.push(line);
        return;
      }
      if (/^```/.test(line)) { flush(); fence = true; return; }
      if (!line.trim()) { flush(); return; }
      const ul = line.match(/^\s*[-*]\s+(.*)$/);
      if (ul) { flush(); out.push("<p>• " + inlineMd(ul[1]) + "</p>"); return; }
      para.push(line);
    });
    if (fence && code.length) out.push("<pre><code>" + code.map(esc).join("\n") + "</code></pre>");
    flush();
    return out.join("");
  }

  /* -------------------------------------------------------------- sidebar */
  function renderRuns() {
    const box = $("sessRuns");
    if (!box) return;
    const needle = String(($("sessSearch") && $("sessSearch").value) || "").trim().toLowerCase();
    const runs = state.runs.filter(function (run) {
      if (!needle) return true;
      return [runTitle(run), workspaceName(run.workspaceId), run.status, run.agentName, run.coordinatorAgent]
        .join(" ").toLowerCase().indexOf(needle) >= 0;
    });
    if (!runs.length) {
      box.innerHTML = '<div class="sess-empty-small">' +
        (state.runs.length ? "没有匹配的会话。" : "还没有运行。点「＋」新建一个运行。") + "</div>";
      return;
    }
    const groups = [];
    const byWorkspace = {};
    runs.forEach(function (run) {
      const key = run.workspaceId || "__none__";
      if (!byWorkspace[key]) {
        byWorkspace[key] = { id: key, name: workspaceName(key) || "未分组", runs: [] };
        groups.push(byWorkspace[key]);
      }
      byWorkspace[key].runs.push(run);
    });
    box.innerHTML = groups.map(function (group) {
      const rows = group.runs.slice().sort(function (a, b) {
        return Date.parse(b.updatedAt || b.createdAt || "") - Date.parse(a.updatedAt || a.createdAt || "");
      }).map(function (run) {
        const cls = runStatusKey(run);
        const active = run.id === state.selectedId;
        return '<button type="button" class="sess-run' + (active ? " active" : "") +
          '" data-run="' + esc(run.id) + '" title="' + esc(runTitle(run)) + '">' +
          '<span class="sess-run-top"><i class="' + cls + '"></i><b>' + esc(runTitle(run)) + '</b></span>' +
          '<span class="sess-run-em">' + esc(runStatusLabel(run)) +
          (run.taskCount != null ? " · " + esc(run.taskCount) + " 任务" : "") +
          (ago(run.updatedAt || run.createdAt) ? " · " + esc(ago(run.updatedAt || run.createdAt)) : "") +
          '</span></button>';
      }).join("");
      return '<div class="sess-group-label"><i></i>' + esc(group.name) + '</div>' + rows;
    }).join("");
  }

  /* --------------------------------------------------------------- stream */
  function messageToolName(msg) {
    const subject = String(msg.subject || "");
    if (msg.type === "question" || /question/i.test(subject)) return { name: "提问", cls: "question" };
    if (msg.type === "answer" || /gate resolved/i.test(subject)) return { name: "答复", cls: "done" };
    if (msg.type === "tool" || /^tool/i.test(subject)) return { name: "工具", cls: "done" };
    if (msg.type === "failure" || /failed|broken/i.test(subject)) return { name: "失败", cls: "failed" };
    if (msg.type === "worker_done") return { name: "Worker 汇报", cls: "done" };
    if (msg.type === "completion" || /accepted|completed/i.test(subject)) return { name: "完成", cls: "done" };
    return { name: "事件", cls: "" };
  }

  function toolHTML(name, preview, body, cls, time) {
    return '<details class="sess-tool ' + esc(cls || "") + '">' +
      '<summary><span class="bullet"></span><span class="tname">' + esc(name) + '</span>' +
      '<span class="tpreview">' + esc(preview || "") + '</span>' +
      '<span class="tsum-status">' + esc(time || "") + '</span></summary>' +
      (body ? '<div class="sess-tool-body">' + esc(body) + '</div>' : "") +
      '</details>';
  }

  function gateHTML(gate) {
    const options = (gate.options || []).map(function (option) {
      return '<button type="button" class="sess-gate-opt" data-gate-answer="' + esc(option) + '">' +
        esc(option) + '</button>';
    }).join("");
    return '<div class="sess-gate" data-gate-id="' + esc(gate.id) + '">' +
      '<div class="sess-gate-q"><b>需要你决定</b><span>' + esc(gate.question || "") + '</span></div>' +
      (options ? '<div class="sess-gate-options">' + options + '</div>' : "") +
      '<div class="sess-gate-custom">' +
        '<input type="text" data-gate-input autocomplete="off" placeholder="输入回答…" aria-label="回答这个问题" />' +
        '<button type="button" data-gate-send>回复</button>' +
      '</div></div>';
  }

  function workerEventsHTML(worker) {
    const events = worker.events || [];
    if (events.length) {
      return '<div class="sess-worker-body">' + events.map(function (ev) {
        if (ev.kind === "tool") {
          return toolHTML(ev.name || "工具", ev.command || "", ev.output || "",
            "done", ev.duration || "");
        }
        if (ev.kind === "text") {
          return '<div class="sess-worker-text">' + renderMarkdown(ev.text || "") + '</div>';
        }
        return "";
      }).join("") + '</div>';
    }
    const log = String(worker.log || "").trim();
    if (log) {
      return '<div class="sess-worker-body"><pre class="sess-worker-log">' +
        esc(log.slice(-14000)) + '</pre></div>';
    }
    return '<div class="sess-worker-empty">' +
      (worker.status === "completed" ? "这个 Worker 没有产生文本输出。" : "Worker 正在执行，等待输出…") +
      '</div>';
  }

  function workerHTML(worker, task) {
    const cls = worker.status === "completed" ? "done" :
      (worker.status === "failed" ? "failed" : "running");
    const title = task ? task.title : (worker.taskId || "任务");
    const testsTail = String(worker.tests || "").trim().split("\n").slice(-1)[0] || "";
    const chips = [];
    chips.push('<span class="sess-chip ' + cls + '">' + esc(STATUS_LABEL[worker.status] || worker.status || "") + '</span>');
    if (worker.attempt > 1) chips.push('<span class="sess-chip">第 ' + esc(worker.attempt) + ' 次尝试</span>');
    if (worker.diffStat) chips.push('<span class="sess-chip done">' + esc(worker.diffStat) + '</span>');
    if (worker.circuitBroken) chips.push('<span class="sess-chip failed">已熔断</span>');
    if (worker.failedStage) chips.push('<span class="sess-chip failed">' + esc(worker.failedStage) + '</span>');
    if (testsTail) chips.push('<span class="sess-chip done">' + esc(testsTail.slice(0, 60)) + '</span>');
    if (worker.error) chips.push('<span class="sess-chip failed">' + esc(worker.error.slice(0, 80)) + '</span>');
    return '<div class="sess-worker">' +
      '<div class="sess-worker-head"><i class="' + cls + '"></i>' +
      '<b>Worker · ' + esc(worker.agentName || "worker") + '</b>' +
      '<span class="branch">' + esc(title.length > 38 ? title.slice(0, 38) + "…" : title) + '</span>' +
      '<span class="stat">' + esc(worker.branch || "") + '</span></div>' +
      workerEventsHTML(worker) +
      '<div class="sess-worker-meta">' + chips.join("") + '</div>' +
      '</div>';
  }

  function streamHTML() {
    const tr = state.transcript;
    const run = (tr && tr.run) || selectedRun();
    if (!run) return "";
    const tasks = (tr && tr.tasks) || [];
    const messages = (tr && tr.messages) || [];
    const gates = (tr && tr.gates) || [];
    const workers = (tr && tr.workers) || [];
    const taskById = {};
    tasks.forEach(function (task) { taskById[task.id] = task; });
    const openGates = gates.filter(function (g) { return g.status === "open"; });
    const parts = [];

    parts.push('<div class="sess-entry sess-user-entry"><span class="chev">›</span>' +
      '<div class="txt">' + esc(run.objective || "未命名运行") + '</div></div>');

    openGates.forEach(function (gate) { parts.push('<div class="sess-entry">' + gateHTML(gate) + '</div>'); });

    const skipSubjects = {
      "Run created": 1, "Task added": 1, "Dispatch queued": 1,
      "Worker started": 1, "Task accepted": 1, "Gate opened": 1,
      "Worker question": 1, "Gate resolved": 1
    };
    messages.forEach(function (msg) {
      if (!msg || skipSubjects[msg.subject]) return;
      if (msg.type === "user") {
        parts.push('<div class="sess-entry sess-user-entry"><span class="chev">›</span>' +
          '<div class="txt">' + esc(msg.body || "") + '</div>' +
          '<span class="time">' + esc(clock(msg.createdAt)) + '</span></div>');
        return;
      }
      if (msg.type === "coordinator") {
        if (msg.subject === "Task accepted") return;
        parts.push('<div class="sess-entry">' +
          '<div class="sess-entry-head"><span class="mark">✳</span><b>' +
          esc(run.coordinatorAgent || "协调者") + ' · 协调者</b><span class="time">' +
          esc(clock(msg.createdAt)) + '</span></div>' +
          '<div class="sess-assistant-body">' + renderMarkdown(msg.body || "") + '</div></div>');
        return;
      }
      const info = messageToolName(msg);
      const body = String(msg.body || "");
      const preview = (msg.subject || "") + (body ? " · " + body.replace(/\s+/g, " ").slice(0, 120) : "");
      parts.push('<div class="sess-entry">' +
        toolHTML(info.name, preview, body.length > 120 ? body : "", info.cls, clock(msg.createdAt)) +
        '</div>');
    });

    workers.forEach(function (worker) {
      parts.push('<div class="sess-entry" data-worker="' + esc(worker.id) + '">' +
        workerHTML(worker, taskById[worker.taskId]) + '</div>');
    });

    const coordLog = String((tr && tr.coordinatorLog) || "").trim();
    const coordThread = String((tr && tr.coordinatorThread) || "").trim();
    const coordEvents = (tr && tr.coordinatorEvents) || [];
    const coordTail = (coordLog || coordThread).slice(-6000);
    if (coordEvents.length) {
      const body = coordEvents.map(function (ev) {
        if (ev.kind === "tool") {
          const cls = ev.status === "failed" ? "failed" :
            (ev.status === "running" ? "running" : "done");
          return toolHTML(ev.name || "工具", ev.command || "", ev.output || "",
            cls, ev.duration || "");
        }
        if (ev.kind === "text") {
          return '<div class="sess-worker-text">' + renderMarkdown(ev.text || "") + '</div>';
        }
        return "";
      }).join("");
      if (body.trim()) {
        parts.push('<div class="sess-entry sess-coord-run">' +
          '<div class="sess-entry-head"><span class="mark">✳</span><b>' +
          esc(run.coordinatorAgent || "协调者") + ' · 执行过程</b>' +
          '<span class="time">' + esc(COORD_LABEL[run.coordinatorStatus] || "") + '</span></div>' +
          '<div class="sess-worker-body sess-coord-body">' + body + '</div></div>');
      }
    } else if (coordTail) {
      parts.push('<div class="sess-entry">' +
        '<details class="sess-tool ' + (run.coordinatorStatus === "working" ? "" : "done") + '"' +
        (run.coordinatorStatus === "working" ? " open" : "") + '>' +
        '<summary><span class="bullet"></span><span class="tname">协调者运行日志</span>' +
        '<span class="tpreview">' + esc(run.coordinatorAgent || "coordinator") +
        ' · ' + esc((run.coordinatorTurns || 0) + " 轮") + '</span>' +
        '<span class="tsum-status">' + esc(COORD_LABEL[run.coordinatorStatus] || "") + '</span></summary>' +
        '<div class="sess-tool-body">' + esc(coordTail) + '</div></details></div>');
    }
    if (run.coordinatorError) {
      parts.push('<div class="sess-entry">' +
        toolHTML("协调者错误", run.coordinatorError, "", "failed", "") + '</div>');
    }
    if (run.status === "running" &&
        (run.coordinatorStatus === "working" || run.coordinatorStatus === "waking")) {
      parts.push('<div class="sess-entry sess-thinking"><span class="mark">✳</span>' +
        '<span>协调者正在' + (run.coordinatorStatus === "waking" ? "唤醒" : "思考") +
        '…</span></div>');
    }
    return '<div class="sess-stream-inner">' + parts.join("") + '</div>';
  }

  function renderHeader() {
    const run = (state.transcript && state.transcript.run) || selectedRun();
    const tabs = $("sessTabs");
    const title = $("sessTitle");
    const sub = $("sessSubtitle");
    const pill = $("sessRunStatus");
    const toggle = $("sessToggleRun");
    const send = $("sessSend");
    const input = $("sessInput");
    if (!run) {
      if (tabs) tabs.innerHTML = '<span class="sess-tab"><i></i><b>会话</b></span>';
      if (title) title.textContent = "选择一个会话";
      if (sub) sub.textContent = "";
      if (pill) pill.hidden = true;
      if (toggle) toggle.hidden = true;
      if (input) { input.disabled = true; input.placeholder = "先创建一个运行"; }
      if (send) send.disabled = true;
      $("sessCoordAgent").textContent = "协调者";
      $("sessCoordStatus").textContent = "待命";
      $("sessWorkerAgent").textContent = "—";
      $("sessMeta").textContent = "本地 bridge";
      return;
    }
    const cls = runStatusKey(run);
    if (tabs) {
      tabs.innerHTML = '<span class="sess-tab ' + esc(cls) + '"><i></i><b>' +
        esc(runTitle(run)) + '</b></span>';
    }
    if (title) title.textContent = runTitle(run);
    if (sub) {
      const bits = [];
      if (workspaceName(run.workspaceId)) bits.push(workspaceName(run.workspaceId));
      if (run.coordinatorAgent) bits.push("协调者 " + run.coordinatorAgent);
      if (run.agentName) bits.push("Worker " + run.agentName);
      bits.push((run.taskCount || 0) + " 个任务");
      sub.textContent = bits.join(" · ");
    }
    if (pill) {
      pill.hidden = false;
      pill.className = "sess-pill " + cls;
      pill.textContent = runStatusLabel(run);
    }
    if (toggle) {
      toggle.hidden = false;
      toggle.textContent = run.auto ? "暂停调度" : "开始调度";
    }
    if (input) {
      input.disabled = false;
      input.placeholder = "给协调者发消息… 继续、改变方向或提问";
    }
    if (send) send.disabled = !String(input.value || "").trim();
    $("sessCoordAgent").textContent = run.coordinatorAgent || "协调者";
    $("sessCoordStatus").textContent = run.status === "done" ? "已完成" :
      (run.status === "paused" ? "已暂停" : (COORD_LABEL[run.coordinatorStatus] || "待命"));
    const dot = $("sessCoordDot");
    dot.className = "sess-dot " + (run.status === "done" ? "done" :
      (run.status === "running" ? (run.coordinatorStatus === "working" ? "working" :
        (run.coordinatorStatus === "waking" ? "waking" : "")) : ""));
    $("sessWorkerAgent").textContent = run.agentName || "—";
    $("sessMeta").textContent = "本地 bridge · " + (run.coordinatorCmd ? "Claude Code 协调者" : "board");
    const wb = $("sessOpenWorkbench");
    if (wb) {
      const firstWorker = ((state.transcript && state.transcript.workers) || []).find(function (w) {
        return w.codeRunId;
      });
      wb.href = firstWorker ? "workbench.html?run=" + encodeURIComponent(firstWorker.codeRunId) : "workbench.html";
    }
  }

  function renderStream(force) {
    const box = $("sessStream");
    if (!box) return;
    const run = (state.transcript && state.transcript.run) || selectedRun();
    if (!run) {
      box.innerHTML = '<div class="sess-empty"><div class="sess-empty-mark" aria-hidden="true">✳</div>' +
        '<h2>还没有运行</h2><p>写下一个目标，协调者会动态拆任务、派 Worker 执行，工具调用和输出会实时出现在这里。</p>' +
        '<div class="sess-empty-actions"><button type="button" class="sess-primary" id="sessEmptyNew">新建运行</button>' +
        '<a class="sess-ghost" href="workbench.html">打开 Workbench</a></div></div>';
      const emptyBtn = $("sessEmptyNew");
      if (emptyBtn) emptyBtn.addEventListener("click", openNewRun);
      return;
    }
    const active = document.activeElement;
    if (!force && active && box.contains(active) &&
        (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
      return;
    }
    const tr = state.transcript || {};
    const signature = JSON.stringify({
      run: tr.run && [tr.run.status, tr.run.coordinatorStatus, tr.run.coordinatorTurns,
        tr.run.coordinatorError, tr.run.updatedAt, (tr.run.coordinatorQueue || 0)],
      tasks: (tr.tasks || []).map(function (t) { return [t.id, t.status, t.gateOpen]; }),
      messages: (tr.messages || []).length,
      gates: (tr.gates || []).map(function (g) { return [g.id, g.status, g.resolution]; }),
      workers: (tr.workers || []).map(function (w) {
        return [w.id, w.status, (w.log || "").length, (w.events || []).length,
          w.diffStat, w.error];
      }),
      log: (tr.coordinatorLog || "").length,
      thread: (tr.coordinatorThread || "").length,
      coordEvents: (tr.coordinatorEvents || []).length,
      coordText: ((tr.coordinatorText || "").length)
    });
    if (!force && signature === state.streamKey) return;
    state.streamKey = signature;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    box.innerHTML = streamHTML();
    if (force || nearBottom) box.scrollTop = box.scrollHeight;
  }

  function renderAll(forceStream) {
    renderRuns();
    renderHeader();
    renderStream(!!forceStream);
    renderFiles();
  }

  /* --------------------------------------------------------------- files */
  function fileWorkers() {
    return ((state.transcript && state.transcript.workers) || []).filter(function (w) {
      return !!w.codeRunId;
    });
  }

  function activeFileWorker() {
    const workers = fileWorkers();
    if (!workers.length) return null;
    const idx = Math.abs(state.files.workerIndex || 0) % workers.length;
    return workers[idx];
  }

  function ensureFileWorker() {
    const worker = activeFileWorker();
    if (!worker) {
      state.files.workerId = "";
      return null;
    }
    if (state.files.workerId !== worker.codeRunId) {
      state.files.workerId = worker.codeRunId;
      state.files.cache = {};
      state.files.expanded = {};
      state.files.preview = null;
      loadDir("");
    }
    return worker;
  }

  function formatSize(size) {
    const value = Number(size || 0);
    if (value < 1024) return value + " B";
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + "K";
    return (value / 1024 / 1024).toFixed(1) + "M";
  }

  async function loadDir(path, force) {
    const worker = activeFileWorker();
    if (!worker) return;
    const runId = worker.codeRunId;
    const existing = state.files.cache[path];
    if (!force && existing && (existing.loading || existing.entries)) return;
    state.files.cache[path] = { loading: true, entries: [] };
    renderFiles();
    try {
      const data = await api("/code/runs/" + encodeURIComponent(runId) +
        "/files?path=" + encodeURIComponent(path), null, 15000);
      if (state.files.workerId !== runId) return;
      const tree = data.tree || {};
      state.files.cache[path] = { entries: tree.entries || [], truncated: !!tree.truncated, loading: false };
    } catch (err) {
      if (state.files.workerId !== runId) return;
      state.files.cache[path] = { error: err.message || String(err), entries: [] };
    }
    renderFiles();
  }

  async function openFile(path) {
    const worker = activeFileWorker();
    if (!worker) return;
    const runId = worker.codeRunId;
    state.files.preview = { path: path, name: String(path).split("/").pop(),
      loading: true, content: "", size: 0, binary: false };
    renderFiles();
    try {
      const data = await api("/code/runs/" + encodeURIComponent(runId) +
        "/file?path=" + encodeURIComponent(path), null, 15000);
      if (state.files.workerId !== runId) return;
      state.files.preview = Object.assign({ loading: false }, data.file || {});
    } catch (err) {
      state.files.preview = { path: path, name: String(path).split("/").pop(),
        loading: false, content: "无法读取文件：" + (err.message || err), size: 0, binary: false, readError: true };
    }
    renderFiles();
  }

  function treeHTML(path, depth) {
    const cache = state.files.cache[path];
    if (!cache) return "";
    if (cache.loading) {
      return '<div class="sess-tree-empty" style="padding-left:' + (10 + depth * 12) + 'px">加载中…</div>';
    }
    if (cache.error) {
      return '<div class="sess-tree-empty" style="padding-left:' + (10 + depth * 12) + 'px">' +
        esc(cache.error) + '</div>';
    }
    const entries = cache.entries || [];
    if (!entries.length) {
      return '<div class="sess-tree-empty" style="padding-left:' + (10 + depth * 12) + 'px">空目录</div>';
    }
    return entries.map(function (entry) {
      const isDir = entry.type === "dir";
      const open = !!state.files.expanded[entry.path];
      return '<button type="button" class="sess-tree-row ' + (isDir ? "dir" : "file") + '" ' +
        (isDir ? 'data-dir="' + esc(entry.path) + '"' : 'data-file="' + esc(entry.path) + '"') +
        ' style="padding-left:' + (5 + depth * 12) + 'px">' +
        '<span class="chev">' + (isDir ? (open ? "▾" : "▸") : "") + '</span>' +
        '<span class="ico">' + (isDir ? "▸" : "·") + '</span>' +
        '<span class="nm">' + esc(entry.name) + '</span>' +
        (entry.gitStatus ? '<span class="git">' + esc(entry.gitStatus) + '</span>' : '') +
        (!isDir ? '<span class="sz">' + esc(formatSize(entry.size)) + '</span>' : '') +
        '</button>' + (isDir && open ? treeHTML(entry.path, depth + 1) : "");
    }).join("");
  }

  function renderFiles() {
    const tree = $("sessFiles");
    const preview = $("sessFilePreview");
    const pathEl = $("sessFilesPath");
    const toggle = $("sessFilesToggle");
    const workerLabel = $("sessFilesWorkerLabel");
    if (!tree || !preview) return;
    const workers = fileWorkers();
    const changeCount = $("sessChangeCount");
    if (changeCount) changeCount.textContent = workers.length ? String(workers.length) : "";
    document.querySelectorAll("[data-rtab]").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-rtab") === state.files.tab);
    });
    if (toggle) toggle.hidden = workers.length < 2 || state.files.tab !== "files";
    const worker = activeFileWorker();
    if (state.files.tab === "changes") {
      tree.hidden = false;
      preview.hidden = true;
      if (pathEl) pathEl.textContent = "Changes";
      if (workerLabel) workerLabel.textContent = "未合入改动";
      if (!workers.length) {
        tree.innerHTML = '<div class="sess-tree-empty">还没有 Worker 改动。Worker 启动后会在这里显示 diff。</div>';
        return;
      }
      tree.innerHTML = workers.map(function (w) {
        const diff = String(w.diff || "").trim();
        return '<div class="sess-change"><div class="sess-change-head"><b>' +
          esc(w.agentName || "Worker") + '</b><span>' + esc(w.status || "") +
          (w.diffStat ? " · " + esc(w.diffStat) : "") + '</span></div>' +
          '<pre>' + esc(diff || "（这个 Worker 还没有 diff；完成后会显示改动内容。）") + '</pre></div>';
      }).join("");
      return;
    }
    if (!worker) {
      if (pathEl) pathEl.textContent = "~";
      tree.hidden = false;
      preview.hidden = true;
      tree.innerHTML = '<div class="sess-tree-empty">Worker 启动后，这里会显示它的 worktree 文件树。</div>';
      if (workerLabel) workerLabel.textContent = "worktree 文件";
      return;
    }
    if (pathEl) {
      pathEl.textContent = workers.length > 1 ? "worker " + (state.files.workerIndex + 1) + "/" + workers.length : "worktree";
    }
    if (workerLabel) workerLabel.textContent = (worker.agentName || "worker") + " · " + (worker.branch || "worktree");
    if (state.files.preview) {
      const p = state.files.preview;
      tree.hidden = true;
      preview.hidden = false;
      $("sessFilePreviewName").textContent = p.name || "file";
      $("sessFilePreviewMeta").textContent = p.loading ? "读取中…" :
        (p.readError ? "读取失败" : (p.binary ? "二进制文件" : formatSize(p.size)));
      $("sessFilePreviewBody").textContent = p.loading ? "读取中…" :
        (p.binary ? "这个文件不是文本，无法预览。" : (p.content || ""));
      return;
    }
    preview.hidden = true;
    tree.hidden = false;
    tree.innerHTML = treeHTML("", 0) || '<div class="sess-tree-empty">正在读取 worktree…</div>';
  }

  /* ----------------------------------------------------------- new run */
  function openNewRun() {
    const modal = $("sessNewModal");
    if (!modal) return;
    const error = $("sessNewError");
    if (error) error.hidden = true;
    renderNewRunOptions();
    modal.hidden = false;
    window.setTimeout(function () {
      const ta = $("sessNewObjective");
      if (ta) ta.focus();
    }, 0);
  }

  function closeNewRun() {
    const modal = $("sessNewModal");
    if (modal) modal.hidden = true;
    state.creating = false;
  }

  function availableAgents() {
    return (state.agents || []).filter(function (agent) {
      return agent.available !== false && agent.command;
    });
  }

  function renderNewRunOptions(selectedWorkspace) {
    const wsSelect = $("sessNewWorkspace");
    if (wsSelect) {
      const current = selectedWorkspace || wsSelect.value || "";
      wsSelect.innerHTML = state.workspaces.length ? state.workspaces.map(function (ws) {
        return '<option value="' + esc(ws.id) + '">' +
          esc(ws.name || String(ws.path || "").split("/").pop() || ws.id) + '</option>';
      }).join("") : '<option value="">还没有代码工作区</option>';
      if (current && state.workspaces.some(function (w) { return w.id === current; })) {
        wsSelect.value = current;
      }
    }
    const agents = availableAgents();
    const coord = $("sessNewCoordinator");
    if (coord) {
      coord.innerHTML = agents.length ? agents.map(function (agent, i) {
        return '<option value="' + i + '">' +
          esc((agent.name || agent.id) + (agent.version ? " " + agent.version : "")) +
          '</option>';
      }).join("") : '<option value="">没有可用的本机 Agent</option>';
      if (agents.length) {
        const ci = agents.findIndex(function (a) {
          return a.id === "claude" || /claude/i.test(a.name || "");
        });
        coord.value = String(ci >= 0 ? ci : 0);
      }
    }
    const worker = $("sessNewWorker");
    if (worker) {
      worker.innerHTML = agents.length ? agents.map(function (agent, i) {
        return '<option value="' + i + '">' +
          esc((agent.name || agent.id) + (agent.version ? " " + agent.version : "")) +
          '</option>';
      }).join("") : '<option value="">没有可用的本机 Agent</option>';
      if (agents.length) {
        const wi = agents.findIndex(function (a) {
          return a.id === "codex" || /codex/i.test(a.name || "");
        });
        worker.value = String(wi >= 0 ? wi : 0);
        useNewWorkerAgent();
      }
    }
  }

  function useNewWorkerAgent() {
    const sel = $("sessNewWorker");
    const cmd = $("sessNewWorkerCmd");
    if (!sel || !cmd) return;
    const agents = availableAgents();
    const agent = agents[Number(sel.value)];
    if (agent) cmd.value = agent.command || "";
  }

  async function pickNewWorkspace() {
    const button = $("sessNewPick");
    const error = $("sessNewError");
    if (!button || button.disabled) return;
    button.disabled = true;
    button.textContent = "选择中…";
    if (error) error.hidden = true;
    try {
      const picked = await api("/system/pick-folder", { method: "POST", body: "{}" }, 185000);
      if (!picked || !picked.path) return;
      const path = String(picked.path).replace(/\/+$/, "");
      let ws = state.workspaces.find(function (w) { return w.path === path; });
      if (!ws) {
        const created = await api("/code/workspaces", {
          method: "POST",
          body: JSON.stringify({ path: path, name: path.split("/").pop() || "project" })
        }, 20000);
        ws = created.workspace;
      }
      const data = await api("/code/workspaces", null, 9000);
      state.workspaces = data.workspaces || [];
      renderNewRunOptions(ws && ws.id);
    } catch (err) {
      if (error) {
        error.textContent = "选择项目失败 · " + (err.message || String(err));
        error.hidden = false;
      }
    } finally {
      button.disabled = false;
      button.textContent = "选择…";
    }
  }

  async function createRun() {
    if (state.creating) return;
    const objective = String(($("sessNewObjective") || {}).value || "").trim();
    const workspaceId = String(($("sessNewWorkspace") || {}).value || "");
    const workerCmd = String(($("sessNewWorkerCmd") || {}).value || "").trim();
    const error = $("sessNewError");
    function fail(msg) {
      if (error) { error.textContent = msg; error.hidden = false; }
    }
    if (!objective) return fail("先写这次运行要完成的目标。");
    if (!workspaceId) return fail("选择一个代码工作区（还没有就点「选择…」）。");
    const agents = availableAgents();
    const coordAgent = agents[Number(($("sessNewCoordinator") || {}).value)];
    const workerAgent = agents[Number(($("sessNewWorker") || {}).value)];
    if (!coordAgent) return fail("没有可用的本机协调者 Agent。");
    if (!workerCmd) return fail("填写 Worker 命令。");
    state.creating = true;
    const button = $("sessNewCreate");
    if (button) { button.disabled = true; button.textContent = "创建中…"; }
    if (error) error.hidden = true;
    try {
      const paths = String(($("sessNewPaths") || {}).value || "").split(/[,，]/).map(function (x) {
        return x.trim();
      }).filter(Boolean);
      const data = await api("/orchestration/runs", {
        method: "POST",
        body: JSON.stringify({
          objective: objective,
          workspaceId: workspaceId,
          mode: "coordinator",
          coordinatorCmd: coordAgent.coordinatorCommand || coordAgent.command,
          coordinatorAgent: coordAgent.name || coordAgent.id,
          workerCmd: workerCmd,
          agentCmd: workerCmd,
          agentName: (workerAgent && (workerAgent.name || workerAgent.id)) || "worker",
          concurrency: Number(($("sessNewConcurrency") || {}).value || 2),
          testCommand: String(($("sessNewTest") || {}).value || ""),
          allowedPaths: paths,
        })
      }, 20000);
      const run = data.run;
      closeNewRun();
      if ($("sessNewObjective")) $("sessNewObjective").value = "";
      if ($("sessNewTest")) $("sessNewTest").value = "";
      if ($("sessNewPaths")) $("sessNewPaths").value = "";
      state.runs = [run].concat(state.runs.filter(function (row) { return row.id !== run.id; }));
      state.selectedId = run.id;
      state.transcript = null;
      state.files = { workerId: "", cache: {}, expanded: {}, preview: null, workerIndex: 0, tab: "files" };
      updateUrl();
      toast("运行已创建，协调者已开始工作");
      await loadAll(true);
    } catch (err) {
      fail("创建失败 · " + (err.message || String(err)));
    } finally {
      state.creating = false;
      if (button) { button.disabled = false; button.textContent = "创建运行"; }
    }
  }

  /* -------------------------------------------------------------- actions */
  async function loadTranscript(force) {
    const id = state.selectedId;
    if (!id) {
      state.transcript = null;
      renderAll(true);
      return;
    }
    try {
      const data = await api("/orchestration/runs/" + encodeURIComponent(id) + "/transcript", null, 15000);
      if (state.selectedId !== id) return;
      state.transcript = data;
      ensureFileWorker();
      renderAll(!!force);
    } catch (err) {
      if (state.selectedId !== id) return;
      if (!state.transcript || !state.transcript.run || state.transcript.run.id !== id) {
        state.transcript = null;
        const empty = $("sessStream");
        if (empty) {
          empty.innerHTML = '<div class="sess-empty"><div class="sess-empty-mark">✳</div>' +
            '<h2>读取会话失败</h2><p>' + esc(err.message || String(err)) + '</p>' +
            '<div class="sess-empty-actions"><button type="button" class="sess-ghost" id="sessRetryBtn">重试</button></div></div>';
          const retry = $("sessRetryBtn");
          if (retry) retry.addEventListener("click", function () { loadAll(true); });
        }
      }
    }
  }

  async function loadRuns(quiet) {
    try {
      const data = await api("/orchestration/runs", null, 9000);
      state.runs = data.runs || [];
      if (!state.selectedId || !state.runs.some(function (run) { return run.id === state.selectedId; })) {
        state.selectedId = state.runs.length ? state.runs[0].id : "";
        state.transcript = null;
        state.files.workerIndex = 0;
        state.files.workerId = "";
        state.files.cache = {};
        state.files.preview = null;
        if (state.selectedId) updateUrl();
      }
      renderRuns();
      renderHeader();
    } catch (err) {
      if (!quiet) {
        const box = $("sessRuns");
        if (box) box.innerHTML = '<div class="sess-empty-small">Bridge 连接失败：' + esc(err.message || String(err)) + '</div>';
      }
    }
  }

  async function loadAll(force) {
    state.loading = true;
    try {
      const results = await Promise.allSettled([
        api("/code/workspaces", null, 9000),
        api("/orchestration/runs", null, 9000),
        api("/system/local-agents", null, 9000)
      ]);
      if (results[0].status === "fulfilled") state.workspaces = results[0].value.workspaces || [];
      if (results[1].status === "fulfilled") state.runs = results[1].value.runs || [];
      if (results[2].status === "fulfilled") state.agents = results[2].value.agents || [];
      if (!state.selectedId || !state.runs.some(function (run) { return run.id === state.selectedId; })) {
        state.selectedId = state.runs.length ? state.runs[0].id : "";
        state.transcript = null;
      }
      if (state.selectedId) updateUrl();
      renderRuns();
      await loadTranscript(!!force);
      if (!state.transcript) renderAll(true);
    } finally {
      state.loading = false;
      state.loadedOnce = true;
    }
  }

  function updateUrl() {
    try {
      if (!state.selectedId) return;
      const url = new URL(window.location.href);
      url.searchParams.set("run", state.selectedId);
      history.replaceState(null, "", url.pathname + "?" + url.searchParams.toString());
    } catch (err) {}
  }

  function selectRun(id) {
    if (!id || state.selectedId === id) return;
    state.selectedId = id;
    state.transcript = null;
    state.streamKey = "";
    state.lastSignature = "";
    state.files.workerId = "";
    state.files.workerIndex = 0;
    state.files.cache = {};
    state.files.expanded = {};
    state.files.preview = null;
    updateUrl();
    renderAll(true);
    loadTranscript(true);
  }

  async function sendMessage(event) {
    if (event) event.preventDefault();
    const run = (state.transcript && state.transcript.run) || selectedRun();
    if (!run || state.busy) return;
    const input = $("sessInput");
    const text = String(input.value || "").trim();
    if (!text) return;
    state.busy = "send";
    const button = $("sessSend");
    if (button) button.disabled = true;
    try {
      await api("/orchestration/runs/" + encodeURIComponent(run.id) + "/messages", {
        method: "POST",
        body: JSON.stringify({ type: "user", subject: "用户", body: text })
      }, 20000);
      input.value = "";
      autoSize();
      await loadRuns(true);
      await loadTranscript(true);
    } catch (err) {
      toast("发送失败 · " + (err.message || String(err)), true);
    } finally {
      state.busy = "";
      renderHeader();
    }
  }

  async function toggleRun() {
    const run = (state.transcript && state.transcript.run) || selectedRun();
    if (!run || state.busy) return;
    const action = run.auto ? "pause" : "start";
    state.busy = "toggle";
    const button = $("sessToggleRun");
    if (button) button.disabled = true;
    try {
      await api("/orchestration/runs/" + encodeURIComponent(run.id) + "/" + action, {
        method: "POST", body: "{}"
      }, 15000);
      await loadRuns(true);
      await loadTranscript(true);
      toast(action === "start" ? "已开始调度" : "已暂停调度");
    } catch (err) {
      toast("切换失败 · " + (err.message || String(err)), true);
    } finally {
      state.busy = "";
      if (button) button.disabled = false;
    }
  }

  async function resolveGate(card, resolution) {
    const gateId = card && card.getAttribute("data-gate-id");
    const answer = String(resolution || "").trim();
    if (!gateId || !answer || state.busy) return;
    state.busy = "gate";
    try {
      await api("/orchestration/gates/" + encodeURIComponent(gateId) + "/resolve", {
        method: "POST", body: JSON.stringify({ resolution: answer })
      }, 20000);
      toast("已回复，Worker 会继续执行");
      await loadRuns(true);
      await loadTranscript(true);
    } catch (err) {
      toast("回复失败 · " + (err.message || String(err)), true);
    } finally {
      state.busy = "";
    }
  }

  function autoSize() {
    const input = $("sessInput");
    if (!input) return;
    input.style.height = "auto";
    input.style.height = Math.min(130, Math.max(22, input.scrollHeight)) + "px";
    const send = $("sessSend");
    if (send) send.disabled = !String(input.value || "").trim() || !!state.busy;
  }

  function bind() {
    document.addEventListener("click", function (event) {
      const target = event.target;
      if (!target || !target.closest) return;
      const runBtn = target.closest("[data-run]");
      if (runBtn) { selectRun(runBtn.getAttribute("data-run")); return; }
      const rtab = target.closest("[data-rtab]");
      if (rtab) {
        state.files.tab = rtab.getAttribute("data-rtab") || "files";
        renderFiles();
        return;
      }
      const gateCard = target.closest("[data-gate-id]");
      if (gateCard) {
        const opt = target.closest("[data-gate-answer]");
        if (opt) { resolveGate(gateCard, opt.getAttribute("data-gate-answer")); return; }
        if (target.closest("[data-gate-send]")) {
          const input = gateCard.querySelector("[data-gate-input]");
          resolveGate(gateCard, input ? input.value : "");
        }
        return;
      }
      const dir = target.closest("[data-dir]");
      if (dir) {
        const path = dir.getAttribute("data-dir");
        state.files.expanded[path] = !state.files.expanded[path];
        if (state.files.expanded[path]) loadDir(path);
        renderFiles();
        return;
      }
      const file = target.closest("[data-file]");
      if (file) { openFile(file.getAttribute("data-file")); return; }
    });

    const newRun = $("sessNewRun");
    if (newRun) newRun.addEventListener("click", openNewRun);
    const pickBtn = $("sessNewPick");
    if (pickBtn) pickBtn.addEventListener("click", pickNewWorkspace);
    const workerSel = $("sessNewWorker");
    if (workerSel) workerSel.addEventListener("change", useNewWorkerAgent);
    const createBtn = $("sessNewCreate");
    if (createBtn) createBtn.addEventListener("click", createRun);
    document.addEventListener("click", function (event) {
      if (event.target && event.target.closest && event.target.closest("[data-sess-modal-close]")) {
        closeNewRun();
      }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && $("sessNewModal") && !$("sessNewModal").hidden) closeNewRun();
    });
    const search = $("sessSearch");
    if (search) search.addEventListener("input", renderRuns);
    const form = $("sessForm");
    if (form) form.addEventListener("submit", sendMessage);
    const input = $("sessInput");
    if (input) {
      input.addEventListener("input", autoSize);
      input.addEventListener("keydown", function (event) {
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          sendMessage();
        }
      });
    }
    const toggle = $("sessToggleRun");
    if (toggle) toggle.addEventListener("click", toggleRun);
    const refresh = $("sessRefresh");
    if (refresh) refresh.addEventListener("click", function () { loadAll(true); });
    const fileRefresh = $("sessFileRefresh");
    if (fileRefresh) fileRefresh.addEventListener("click", function () {
      const cache = state.files.cache;
      Object.keys(cache).forEach(function (key) { delete cache[key]; });
      loadDir("");
    });
    const fileBack = $("sessFileBack");
    if (fileBack) fileBack.addEventListener("click", function () {
      state.files.preview = null;
      renderFiles();
    });
    const fileToggle = $("sessFilesToggle");
    if (fileToggle) fileToggle.addEventListener("click", function () {
      const workers = fileWorkers();
      if (workers.length < 2) return;
      state.files.workerIndex = (state.files.workerIndex + 1) % workers.length;
      state.files.workerId = "";
      state.files.cache = {};
      state.files.expanded = {};
      state.files.preview = null;
      ensureFileWorker();
      renderFiles();
    });
  }

  function startPolling() {
    if (state.pollTimer) window.clearInterval(state.pollTimer);
    state.pollTimer = window.setInterval(async function () {
      if (document.hidden || state.busy || state.loading) return;
      const active = document.activeElement;
      if (active && active.tagName === "TEXTAREA") return;
      try {
        const data = await api("/orchestration/runs", null, 9000);
        state.runs = data.runs || [];
        if (!state.selectedId || !state.runs.some(function (run) { return run.id === state.selectedId; })) {
          state.selectedId = state.runs.length ? state.runs[0].id : "";
          state.transcript = null;
          state.files.workerId = "";
          state.files.workerIndex = 0;
          state.files.cache = {};
          state.files.preview = null;
          updateUrl();
          renderRuns();
          await loadTranscript(true);
          return;
        }
        renderRuns();
        await loadTranscript(false);
        renderHeader();
      } catch (err) {}
    }, 1200);
  }

  const versionEl = $("sessVersion");
  if (versionEl && window.AGENT_OFFICE_VERSION) versionEl.textContent = "v" + window.AGENT_OFFICE_VERSION;

  bind();
  loadAll(true).finally(startPolling);
})();

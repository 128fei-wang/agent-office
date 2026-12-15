(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const SELFTEST = params.get("selftest") === "1";
  const UI_ACTION_DELAY = 180;
  const POLL_MS = 5000;

  const $ = function (id) { return document.getElementById(id); };
  const state = {
    workspaces: [],
    agents: [],
    runs: [],
    selectedRunId: params.get("run") || "",
    selectedTaskId: params.get("task") || "",
    selectedDispatchId: "",
    snapshot: null,
    loading: false,
    loadingSnapshot: false,
    loadError: "",
    busy: "",
    actionError: "",
    taskSaving: false,
    taskError: "",
    firstTaskOpen: false,
    creating: false,
    createError: "",
    pickingProject: false,
    sheetOpen: false,
    pollTimer: null,
    toastTimer: null
  };

  const STATUS_LABEL = {
    pending: "待办",
    ready: "待办",
    blocked: "阻塞",
    dispatched: "进行中",
    racing: "对比中",
    review: "待验收",
    done: "已完成",
    failed: "失败",
    queued: "排队",
    starting: "启动中",
    running: "执行中",
    completed: "已完成",
    stopped: "已停止",
    superseded: "已让位",
    readyRun: "就绪",
    paused: "已暂停"
  };

  const ACTIVE_DISPATCH = ["queued", "starting", "running"];
  const RETRY_DISPATCH = ["failed", "stopped"];

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function stored(name, fallback) {
    try {
      const value = localStorage.getItem(name);
      return value == null ? fallback : value;
    } catch (err) {
      return fallback;
    }
  }

  function bridge() {
    return String(stored("agent-office.bridge-url", "") ||
      "http://127.0.0.1:8787").replace(/\/+$/, "");
  }

  function headers(extra) {
    const out = Object.assign({ "Content-Type": "application/json" }, extra || {});
    if (window.AGENT_OFFICE_SESSION) {
      out["X-Agent-Office-Session"] = window.AGENT_OFFICE_SESSION;
    }
    return out;
  }

  async function api(path, options, timeout) {
    if (SELFTEST) return selftestApi(path, options || {});
    const controller = new AbortController();
    const timer = window.setTimeout(function () { controller.abort(); },
      timeout || 15000);
    try {
      const res = await fetch(bridge() + path, Object.assign({
        cache: "no-store",
        signal: controller.signal,
        headers: headers()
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
        const timeoutError = new Error("请求超时");
        timeoutError.code = "timeout";
        throw timeoutError;
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function errorText(err) {
    const text = String((err && err.message) || err || "未知错误");
    return text.replace(/^Error:\s*/i, "");
  }

  function ago(value) {
    if (!value) return "";
    const time = Date.parse(value);
    if (!isFinite(time)) return "";
    const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
    if (seconds < 60) return "刚刚";
    if (seconds < 3600) return Math.floor(seconds / 60) + " 分钟前";
    if (seconds < 86400) return Math.floor(seconds / 3600) + " 小时前";
    return Math.floor(seconds / 86400) + " 天前";
  }

  function runStatusLabel(run) {
    if (!run) return "";
    if (run.status === "ready") return "就绪";
    return STATUS_LABEL[run.status] || run.status || "—";
  }

  function shortId(id) {
    const text = String(id || "");
    if (!text) return "—";
    return text.length > 15 ? text.slice(0, 12) + "…" : text;
  }

  function initial(value) {
    const text = String(value || "W").trim();
    return text ? text.slice(0, 1).toUpperCase() : "W";
  }

  function taskStatusGroup(status) {
    if (status === "pending" || status === "ready" || status === "blocked") return "todo";
    if (status === "dispatched" || status === "racing" || status === "failed") return "active";
    if (status === "review") return "review";
    if (status === "done") return "done";
    return "todo";
  }

  function taskById(id) {
    return ((state.snapshot && state.snapshot.tasks) || []).find(function (task) {
      return task.id === id;
    }) || null;
  }

  function selectedTask() {
    return taskById(state.selectedTaskId);
  }

  function selectedDispatch(task) {
    const rows = (task && task.dispatches) || [];
    return rows.find(function (row) {
      return row.id === state.selectedDispatchId;
    }) || null;
  }

  function chooseDispatch(task) {
    const rows = (task && task.dispatches) || [];
    if (!rows.length) {
      state.selectedDispatchId = "";
      return;
    }
    const current = rows.find(function (row) {
      return row.id === state.selectedDispatchId;
    });
    if (current) return;
    const winner = rows.find(function (row) {
      return row.id === task.winnerDispatchId;
    });
    state.selectedDispatchId = (winner || rows[rows.length - 1]).id;
  }

  function ensureTaskSelection() {
    const tasks = (state.snapshot && state.snapshot.tasks) || [];
    let task = taskById(state.selectedTaskId);
    if (!task && tasks.length) {
      task = tasks.find(function (row) { return row.status === "review"; }) ||
        tasks.find(function (row) {
          return ["dispatched", "racing", "failed"].indexOf(row.status) >= 0;
        }) || tasks[0];
      state.selectedTaskId = task.id;
    }
    if (!task) state.selectedTaskId = "";
    chooseDispatch(task);
  }

  function updateUrl() {
    const query = new URLSearchParams();
    if (state.selectedRunId) query.set("run", state.selectedRunId);
    if (state.selectedTaskId) query.set("task", state.selectedTaskId);
    const next = query.toString() ? "?" + query.toString() : location.pathname;
    try { history.replaceState(null, "", next); } catch (err) {}
  }

  function showToast(message, isError) {
    const node = $("workToast");
    if (!node) return;
    node.textContent = message;
    node.classList.toggle("error", !!isError);
    node.hidden = false;
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () {
      node.hidden = true;
    }, 3200);
  }

  function busyLabel(kind, id, normal, busy) {
    return state.busy === kind + ":" + id ? busy : normal;
  }

  function actionDisabled(kind, id) {
    return state.busy === kind + ":" + id;
  }

  function actionButton(kind, id, label, busy, extraClass) {
    const isBusy = actionDisabled(kind, id);
    return '<button type="button" class="work-action ' + esc(extraClass || "") + '"' +
      ' data-work-action="' + esc(kind) + '" data-work-id="' + esc(id) + '"' +
      ' aria-busy="' + (isBusy ? "true" : "false") + '"' +
      (isBusy ? " disabled" : "") + ">" + esc(isBusy ? busy : label) + "</button>";
  }

  function emptyState(title, text, label, action) {
    const empty = $("workEmpty");
    const board = $("workBoard");
    if (!empty || !board) return;
    $("workEmptyTitle").textContent = title;
    $("workEmptyText").textContent = text;
    const button = $("workEmptyAction");
    button.textContent = label;
    button.disabled = action === "loading";
    button.setAttribute("aria-busy", action === "loading" ? "true" : "false");
    button.setAttribute("data-empty-action", action);
    const plan = $("workEmptyPlan");
    if (plan) plan.hidden = action !== "add";
    empty.hidden = false;
    board.hidden = true;
  }

  function renderTopbar() {
    const run = state.snapshot && state.snapshot.run;
    $("workObjective").textContent = run ? run.objective : "任务板";
    const status = $("workRunStatus");
    if (!run) {
      status.hidden = true;
      $("workRunMeta").textContent = state.loadError ? "Bridge 暂不可用" : "选择一个编排运行";
    } else {
      status.hidden = false;
      status.className = "work-status " + (run.status || "");
      status.textContent = runStatusLabel(run);
      const workspace = state.workspaces.find(function (row) {
        return row.id === run.workspaceId;
      });
      $("workRunMeta").textContent = [
        workspace ? workspace.name || workspace.path : run.workspaceId,
        run.agentName || "worker",
        (run.taskCount || 0) + " 个任务",
        run.reviewCount ? run.reviewCount + " 个待验收" : ""
      ].filter(Boolean).join(" · ");
    }

    const toggle = $("workToggleRun");
    const busy = run && state.busy === "run:" + run.id;
    toggle.disabled = !run || run.status === "done" || !!state.busy;
    toggle.setAttribute("aria-busy", busy ? "true" : "false");
    toggle.textContent = !run ? "开始调度" :
      busy ? (run.auto ? "暂停中…" : "启动中…") :
      run.status === "done" ? "已完成" :
      run.auto ? "暂停调度" : "开始调度";
    toggle.classList.toggle("work-primary", !!run && !run.auto && run.status !== "done");

    const workbench = $("workOpenWorkbench");
    const runDispatch = run && ((state.snapshot.dispatches || []).find(function (row) {
      return row.codeRunId;
    }));
    if (run && runDispatch) workbench.href = "workbench.html?run=" +
      encodeURIComponent(runDispatch.codeRunId);
    else workbench.href = "workbench.html";
  }

  function renderSidebar() {
    const box = $("workProjects");
    if (!box) return;
    if (state.loadError && !state.runs.length && !state.workspaces.length) {
      box.innerHTML = '<div class="work-side-empty">Bridge 连接失败。点右侧重试。</div>';
      return;
    }
    if (!state.runs.length && !state.workspaces.length && !state.loading) {
      box.innerHTML = '<div class="work-side-empty">还没有代码工作区。点「新建运行」选择一个项目。</div>';
      return;
    }

    const groups = [];
    state.workspaces.forEach(function (workspace) {
      groups.push({
        workspace: workspace,
        runs: state.runs.filter(function (run) {
          return run.workspaceId === workspace.id;
        })
      });
    });
    const known = new Set(state.workspaces.map(function (row) { return row.id; }));
    const orphanRuns = state.runs.filter(function (run) { return !known.has(run.workspaceId); });
    if (orphanRuns.length) {
      groups.push({ workspace: { id: "", name: "未分组运行", path: "" }, runs: orphanRuns });
    }
    if (!groups.length) {
      box.innerHTML = '<div class="work-side-empty">正在读取运行…</div>';
      return;
    }

    box.innerHTML = groups.map(function (group) {
      const workspace = group.workspace;
      const name = workspace.name || workspace.path || "工作区";
      return '<section class="work-project">' +
        '<div class="work-project-head" title="' + esc(name) + '">' +
          '<span class="work-project-mark">' + esc(initial(name)) + "</span>" +
          "<b>" + esc(name) + "</b><i>" + group.runs.length + "</i>" +
        "</div>" +
        '<div class="work-run-list">' + (group.runs.length ? group.runs.map(function (run) {
          return '<button type="button" class="work-run' +
            (run.id === state.selectedRunId ? " active" : "") +
            '" data-work-run="' + esc(run.id) + '" title="' + esc(run.objective) + '">' +
            '<span class="work-run-dot ' + esc(run.status || "") + '"></span>' +
            '<span class="work-run-icon">' + esc(initial(run.objective)) + "</span>" +
            '<span class="work-run-copy"><b>' + esc(run.objective) + "</b>" +
            "<em>" + esc(runStatusLabel(run)) + " · " + esc(run.doneCount || 0) +
            "/" + esc(run.taskCount || 0) + " 完成" +
            (ago(run.updatedAt || run.createdAt) ? " · " + esc(ago(run.updatedAt || run.createdAt)) : "") +
            "</em></span></button>";
        }).join("") : '<div class="work-side-empty">还没有运行。新建后会出现在这里。</div>') +
        "</div></section>";
    }).join("");
  }

  function taskDependencies(task) {
    const labels = (task.deps || []).map(function (depId) {
      const dep = taskById(depId);
      return dep ? dep.title : shortId(depId);
    });
    return labels.join("、");
  }

  function taskAgent(task) {
    const rows = task.dispatches || [];
    const latest = rows[rows.length - 1];
    return (latest && latest.agentName) ||
      ((state.snapshot && state.snapshot.run && state.snapshot.run.agentName) || "worker");
  }

  function renderTaskCard(task) {
    const deps = taskDependencies(task);
    const active = task.id === state.selectedTaskId;
    const statusClass = String(task.status || "").replace(/[^a-z_-]/gi, "");
    return '<button type="button" class="work-card ' + esc(statusClass) +
      (active ? " active" : "") + '" data-work-task="' + esc(task.id) + '">' +
      '<span class="work-card-top"><span class="work-card-title">' + esc(task.title) + "</span>" +
      '<span class="work-card-status ' + esc(statusClass) + '">' +
      esc(STATUS_LABEL[task.status] || task.status || "—") + "</span></span>" +
      '<span class="work-card-meta">' +
      (deps ? "<span><b>依赖</b> " + esc(deps) + "</span>" : "<span><b>依赖</b> 无</span>") +
      "<span><b>Agent</b> " + esc(taskAgent(task)) + "</span>" +
      "<span><b>派发</b> " + esc(task.dispatchCount != null ? task.dispatchCount :
        (task.dispatches || []).length) + " 次</span></span></button>";
  }

  function renderBoard() {
    const board = $("workBoard");
    const empty = $("workEmpty");
    if (!board || !empty) return;
    if (state.loading && !state.snapshot) {
      emptyState("正在连接编排", "从本地 Bridge 读取运行、任务和工作区。", "载入中…",
        "loading");
      return;
    }
    if (state.loadError && !state.snapshot) {
      emptyState("Bridge 暂不可用", state.loadError,
        "重试", "retry");
      return;
    }
    const run = state.snapshot && state.snapshot.run;
    if (!run) {
      emptyState("从一个运行开始", "写下一个目标，选好项目和 Worker；协调者会动态拆任务、派工、验收，结果都在这里。",
        "新建运行", "new");
      return;
    }
    const tasks = state.snapshot.tasks || [];
    if (!tasks.length && !state.firstTaskOpen && run.mode !== "coordinator") {
      emptyState("这个运行还没有任务", "先加一个可验收的小任务；依赖、派发和 diff 都会留在同一个工作区。",
        "加第一个任务", "add");
      return;
    }

    empty.hidden = true;
    board.hidden = false;
    $("workBoardLoading").hidden = !state.loadingSnapshot;
    const groups = { todo: [], active: [], review: [], done: [] };
    tasks.slice().sort(function (a, b) {
      return Number(a.order || 0) - Number(b.order || 0) ||
        Date.parse(a.createdAt || "") - Date.parse(b.createdAt || "");
    }).forEach(function (task) {
      groups[taskStatusGroup(task.status)].push(task);
    });
    const names = {
      todo: "workColTodo", active: "workColActive",
      review: "workColReview", done: "workColDone"
    };
    Object.keys(names).forEach(function (key) {
      $(names[key]).innerHTML = groups[key].length ? groups[key].map(renderTaskCard).join("") :
        '<div class="work-empty-note">' + (key === "active" ? "当前没有执行中的任务。" : "暂无任务。") + "</div>";
    });
    $("workCountTodo").textContent = groups.todo.length;
    $("workCountActive").textContent = groups.active.length;
    $("workCountReview").textContent = groups.review.length;
    $("workCountDone").textContent = groups.done.length;

    const addButton = $("workTaskAddBtn");
    addButton.disabled = state.taskSaving || !!state.busy;
    addButton.setAttribute("aria-busy", state.taskSaving ? "true" : "false");
    addButton.textContent = state.taskSaving ? "…" : "＋";
    const taskInput = $("workTaskInput");
    taskInput.disabled = state.taskSaving;
    const planButton = $("workPlanBtn");
    if (planButton) {
      planButton.hidden = !!run && (run.mode === "coordinator" ||
        (state.snapshot.tasks || []).length > 0);
    }
    $("workTaskError").hidden = !state.taskError;
    $("workTaskError").textContent = state.taskError;
    if (state.firstTaskOpen && !taskInput.value) {
      window.setTimeout(function () { taskInput.focus(); }, 0);
    }
  }

  function actionErrorHtml() {
    return state.actionError ? '<p class="work-action-error" role="alert">' +
      esc(state.actionError) + "</p>" : "";
  }

  function renderDispatchList(task) {
    const rows = task.dispatches || [];
    if (!rows.length) return '<p class="work-empty-note">还没有 dispatch。</p>';
    return '<div class="work-dispatch-list">' + rows.map(function (dispatch) {
      const active = dispatch.id === state.selectedDispatchId;
      const stateClass = String(dispatch.status || "").replace(/[^a-z_-]/gi, "");
      return '<button type="button" class="work-dispatch ' + (active ? "active " : "") +
        "state-" + esc(stateClass) + '" data-work-dispatch="' + esc(dispatch.id) + '">' +
        '<span class="work-dispatch-main"><b>' + esc(dispatch.agentName || "worker") + "</b>" +
        "<em>" + esc(dispatch.branch || dispatch.worktree || "等待 worktree") +
        " · diff " + esc(dispatch.diffStat || (dispatch.diff ? "已生成" : "—")) +
        " · 工具 " + esc(dispatch.toolCount != null ? dispatch.toolCount :
          (dispatch.toolCalls || []).length) + "</em></span>" +
        '<span class="work-dispatch-state ' + esc(stateClass) + '">' +
        esc(STATUS_LABEL[dispatch.status] || dispatch.status || "—") + "</span></button>";
    }).join("") + "</div>";
  }

  function renderTools(dispatch) {
    const rows = dispatch.toolCalls || [];
    if (!rows.length) return '<p class="work-empty-note">没有记录工具调用。</p>';
    return '<div class="work-tools">' + rows.slice().reverse().map(function (tool) {
      const args = tool.args && Object.keys(tool.args).length ?
        JSON.stringify(tool.args).slice(0, 220) : "";
      return '<div class="work-tool ' + (tool.allowed === false ? "blocked" : "") + '">' +
        "<i>" + (tool.allowed === false ? "×" : "✓") + "</i><span><b>" +
        esc(tool.tool || "tool") + "</b>" + (args ? " · " + esc(args) : "") +
        (tool.result ? " · " + esc(tool.result) : "") + "</span></div>";
    }).join("") + "</div>";
  }

  function renderSelectedDispatch(dispatch) {
    if (!dispatch) return '<p class="work-empty-note">选择一次 dispatch 查看 diff 和工具账本。</p>';
    const tools = dispatch.toolCalls || [];
    return '<div class="work-diff-stat">' +
      '<span class="work-stat">' + esc(dispatch.agentName || "worker") + "</span>" +
      '<span class="work-stat">diff ' + esc(dispatch.diffStat || (dispatch.diff ? "已生成" : "—")) + "</span>" +
      '<span class="work-stat">工具 ' + esc(dispatch.toolCount != null ?
        dispatch.toolCount : tools.length) + "</span>" +
      (dispatch.codeRunId ? '<a class="work-action" target="_blank" rel="noopener" href="workbench.html?run=' +
        encodeURIComponent(dispatch.codeRunId) + '">打开会话</a>' : "") +
      "</div>" +
      '<details class="work-details"><summary><span>Diff</span><b>' +
      (dispatch.diff ? esc(String(dispatch.diff).split("\n").length) + " 行" : "暂无") +
      '</b></summary><pre class="work-code">' +
      esc(dispatch.diff || "这次 dispatch 还没有 diff。") + "</pre></details>" +
      '<details class="work-details"><summary><span>工具账本</span><b>' +
      esc(tools.length) + " 条</b></summary>" + renderTools(dispatch) + "</details>" +
      (dispatch.tests ? '<details class="work-details"><summary><span>测试输出</span><b>' +
        esc(String(dispatch.tests).split("\n").length) + " 行</b></summary>" +
        '<pre class="work-code">' + esc(dispatch.tests) + "</pre></details>" : "") +
      (dispatch.error ? '<p class="work-action-error">' + esc(dispatch.error) + "</p>" : "");
  }

  function renderInspector() {
    const empty = $("workInspectorEmpty");
    const body = $("workInspectorBody");
    const task = selectedTask();
    if (!task) {
      empty.hidden = false;
      body.hidden = true;
      return;
    }
    empty.hidden = true;
    body.hidden = false;
    chooseDispatch(task);
    const dispatch = selectedDispatch(task);
    const run = state.snapshot && state.snapshot.run;
    const actions = [];

    if (task.status === "pending" || task.status === "ready") {
      actions.push(actionButton("dispatch", task.id, "派发", "派发中…", ""));
    }
    if (run && run.raceCmd &&
        ["pending", "ready", "failed"].indexOf(task.status) >= 0) {
      actions.push(actionButton("race", task.id, "对比 2 个", "启动中…", ""));
    }
    if (dispatch && ACTIVE_DISPATCH.indexOf(dispatch.status) >= 0) {
      actions.push(actionButton("stop", dispatch.id, "停止", "停止中…", "danger"));
    }
    const retryDispatch = dispatch && RETRY_DISPATCH.indexOf(dispatch.status) >= 0 ?
      dispatch : (task.dispatches || []).slice().reverse().find(function (row) {
        return RETRY_DISPATCH.indexOf(row.status) >= 0;
      });
    if (retryDispatch) {
      actions.push(actionButton("retry", retryDispatch.id, "重试", "重试中…", ""));
    }
    if (task.status === "review") {
      actions.push(actionButton("accept", task.id, "验收", "验收中…",
        "work-action-primary"));
    }
    if (task.status === "done" && dispatch && dispatch.status === "completed" &&
        dispatch.codeRunId) {
      actions.push(actionButton("merge", dispatch.codeRunId, "合入项目", "合入中…", ""));
    }

    const deps = (task.deps || []).map(function (depId) {
      const dep = taskById(depId);
      return '<span class="work-dependency">' + esc(dep ? dep.title : depId) + "</span>";
    }).join("");
    body.innerHTML =
      '<header class="work-inspector-head">' +
        '<div class="work-inspector-kicker"><span>SELECTED TASK</span><code>' +
        esc(shortId(task.id)) + "</code></div>" +
        "<h2>" + esc(task.title) + "</h2>" +
        '<div class="work-inspector-meta">' +
          '<span class="work-chip status ' + esc(task.status || "") + '">' +
          esc(STATUS_LABEL[task.status] || task.status) + "</span>" +
          '<span class="work-chip">' + esc(taskAgent(task)) + "</span>" +
          '<span class="work-chip">派发 ' + esc(task.dispatchCount != null ?
            task.dispatchCount : (task.dispatches || []).length) + " 次</span>" +
          (task.gateOpen ? '<span class="work-chip status failed">等待决定</span>' : "") +
          (dispatch && ((dispatch.attempt || 1) > 1 || dispatch.failedStage) ?
            '<span class="work-chip">尝试 ' + esc(dispatch.attempt || 1) +
            (dispatch.failedStage ? ' · ' + esc(dispatch.failedStage) : "") + "</span>" : "") +
          (dispatch && dispatch.circuitBroken ?
            '<span class="work-chip status failed">已熔断</span>' : "") +
        "</div>" +
        (actions.length ? '<div class="work-inspector-actions">' +
          actions.join("") + "</div>" : "") +
        actionErrorHtml() +
      "</header>" +
      '<section class="work-section"><div class="work-section-title"><span>规格</span></div>' +
        '<pre class="work-spec">' + esc(task.spec || task.title) + "</pre></section>" +
      '<section class="work-section"><div class="work-section-title"><span>依赖</span><b>' +
        esc((task.deps || []).length) + ' 个</b></div>' +
        (deps ? '<div class="work-dependency-list">' + deps + "</div>" :
          '<p class="work-empty-note">没有前置依赖。</p>') + "</section>" +
      '<section class="work-section"><div class="work-section-title"><span>Dispatches</span><b>' +
        esc((task.dispatches || []).length) + " 次</b></div>" +
        renderDispatchList(task) + "</section>" +
      '<section class="work-section"><div class="work-section-title"><span>执行详情</span>' +
        (dispatch ? "<b>" + esc(STATUS_LABEL[dispatch.status] || dispatch.status) + "</b>" : "") +
        "</div>" + renderSelectedDispatch(dispatch) + "</section>";
  }

  function renderAll() {
    renderTopbar();
    renderSidebar();
    renderCoordinator();
    renderBoard();
    renderInspector();
  }

  function renderCoordinator() {
    const panel = $("workCoordPanel");
    if (!panel) return;
    const run = state.snapshot && state.snapshot.run;
    if (!run || run.mode !== "coordinator") {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    const status = $("workCoordStatus");
    const labels = { working: "工作中…", waking: "唤醒中…", idle: "待命" };
    status.textContent = run.status === "done" ? "已完成" :
      run.status === "paused" ? "已暂停" :
      (labels[run.coordinatorStatus] || "待命");
    const err = $("workCoordError");
    err.hidden = !run.coordinatorError;
    err.textContent = run.coordinatorError || "";
    const box = $("workCoordMsgs");
    const rows = (state.snapshot.messages || []).filter(function (msg) {
      return msg.type === "coordinator" || msg.type === "user";
    });
    if (!rows.length) {
      box.innerHTML = '<div class="work-coord-msg empty">' +
        (run.coordinatorStatus === "working" ? "协调者正在拆第一件事…" :
          "协调者待命中；发一句话或等 worker 回来。") + "</div>";
    } else {
      box.innerHTML = rows.slice(-30).map(function (msg) {
        const cls = msg.type === "user" ? "user" : "coordinator";
        return '<div class="work-coord-msg ' + cls + '">' + esc(msg.body || "") + "</div>";
      }).join("");
      box.scrollTop = box.scrollHeight;
    }
    renderCoordinatorGates();
  }

  function renderCoordinatorGates() {
    const gatesBox = $("workCoordGates");
    if (!gatesBox) return;
    const gates = ((state.snapshot && state.snapshot.gates) || []).filter(function (gate) {
      return gate.status === "open";
    });
    if (!gates.length) {
      gatesBox.hidden = true;
      gatesBox.innerHTML = "";
      return;
    }
    gatesBox.hidden = false;
    gatesBox.innerHTML = gates.map(function (gate) {
      const options = (gate.options || []).map(function (option) {
        return '<button type="button" class="work-gate-option" data-gate-answer="' +
          esc(option) + '">' + esc(option) + "</button>";
      }).join("");
      return '<div class="work-coord-gate" data-gate-id="' + esc(gate.id) + '">' +
        '<div class="work-gate-q"><b>需要决定</b><span>' + esc(gate.question || "") + "</span></div>" +
        (options ? '<div class="work-gate-options">' + options + "</div>" : "") +
        '<div class="work-gate-custom">' +
          '<input type="text" data-gate-input autocomplete="off" placeholder="输入回答…" aria-label="回答这个问题" />' +
          '<button type="button" data-gate-send>回复</button>' +
        "</div></div>";
    }).join("");
  }

  async function resolveGate(gateId, resolution) {
    const answer = String(resolution || "").trim();
    if (!answer || state.busy) return;
    const run = state.snapshot && state.snapshot.run;
    state.busy = "gate:" + gateId;
    try {
      await api("/orchestration/gates/" + encodeURIComponent(gateId) + "/resolve", {
        method: "POST",
        body: JSON.stringify({ resolution: answer })
      }, 20000);
      await loadSnapshot();
      if (run) await loadRuns({ quiet: true });
      showToast("已回复，Worker 会继续执行", false);
    } catch (err) {
      showToast(errorText(err), true);
    } finally {
      state.busy = "";
      renderAll();
    }
  }

  function handleGateClick(event) {
    const target = event.target;
    if (!target || !target.closest) return;
    const card = target.closest("[data-gate-id]");
    if (!card) return;
    const gateId = card.getAttribute("data-gate-id");
    const option = target.closest("[data-gate-answer]");
    if (option) {
      resolveGate(gateId, option.getAttribute("data-gate-answer"));
      return;
    }
    const send = target.closest("[data-gate-send]");
    if (send) {
      const input = card.querySelector("[data-gate-input]");
      resolveGate(gateId, input ? input.value : "");
    }
  }

  async function sendCoordinatorMessage(event) {
    if (event) event.preventDefault();
    const run = state.snapshot && state.snapshot.run;
    if (!run || run.mode !== "coordinator") return;
    const input = $("workCoordInput");
    const text = String(input.value || "").trim();
    if (!text || state.busy) return;
    state.busy = "coord:" + run.id;
    const button = $("workCoordSend");
    if (button) button.disabled = true;
    try {
      await api("/orchestration/runs/" + encodeURIComponent(run.id) + "/messages", {
        method: "POST",
        body: JSON.stringify({ type: "user", subject: "用户", body: text })
      }, 20000);
      input.value = "";
      await loadSnapshot();
      await loadRuns({ quiet: true });
    } catch (err) {
      showToast(errorText(err), true);
    } finally {
      state.busy = "";
      if (button) button.disabled = false;
      renderAll();
    }
  }

  async function loadSnapshot() {
    if (!state.selectedRunId) {
      state.snapshot = null;
      state.selectedTaskId = "";
      state.selectedDispatchId = "";
      renderAll();
      return;
    }
    const seq = ++loadSnapshot.seq;
    state.loadingSnapshot = true;
    renderBoard();
    try {
      const data = await api("/orchestration/runs/" +
        encodeURIComponent(state.selectedRunId) + "?diff=1", null, 12000);
      if (seq !== loadSnapshot.seq || data.run.id !== state.selectedRunId) return;
      state.snapshot = data;
      state.loadError = "";
      ensureTaskSelection();
      updateUrl();
    } catch (err) {
      if (seq !== loadSnapshot.seq) return;
      state.snapshot = null;
      state.loadError = errorText(err);
    } finally {
      if (seq === loadSnapshot.seq) {
        state.loadingSnapshot = false;
        renderAll();
      }
    }
  }
  loadSnapshot.seq = 0;

  async function loadRuns(options) {
    const opts = options || {};
    if (opts.quiet !== true) {
      state.loading = !state.snapshot;
      renderAll();
    }
    try {
      const data = await api("/orchestration/runs", null, 9000);
      state.runs = data.runs || [];
      state.loadError = "";
      if (!state.selectedRunId ||
          !state.runs.some(function (run) { return run.id === state.selectedRunId; })) {
        state.selectedRunId = state.runs.length ? state.runs[0].id : "";
        state.selectedTaskId = "";
        state.selectedDispatchId = "";
        state.snapshot = null;
      }
      if (state.selectedRunId) await loadSnapshot();
      else {
        state.snapshot = null;
        state.selectedTaskId = "";
        renderAll();
      }
    } catch (err) {
      state.loadError = errorText(err);
      state.runs = [];
      state.snapshot = null;
      renderAll();
    } finally {
      state.loading = false;
      renderAll();
    }
  }

  function setRunsFromCreate(run) {
    if (!run) return;
    state.runs = [run].concat(state.runs.filter(function (row) {
      return row.id !== run.id;
    }));
    state.selectedRunId = run.id;
    state.selectedTaskId = "";
    state.selectedDispatchId = "";
    state.snapshot = null;
  }

  async function selectRun(id) {
    if (!id || state.busy || state.creating) return;
    if (state.selectedRunId === id && state.snapshot) return;
    state.selectedRunId = id;
    state.selectedTaskId = "";
    state.selectedDispatchId = "";
    state.snapshot = null;
    state.firstTaskOpen = false;
    state.taskError = "";
    state.actionError = "";
    updateUrl();
    renderAll();
    await loadSnapshot();
  }

  function selectTask(id) {
    if (!id) return;
    state.selectedTaskId = id;
    state.selectedDispatchId = "";
    state.actionError = "";
    chooseDispatch(taskById(id));
    updateUrl();
    renderBoard();
    renderInspector();
  }

  function selectDispatch(id) {
    state.selectedDispatchId = id;
    renderInspector();
  }

  async function runBusyAction(kind, id, work) {
    const key = kind + ":" + id;
    if (state.busy) return;
    state.busy = key;
    state.actionError = "";
    renderAll();
    try {
      const message = await work();
      if (message) showToast(message, false);
    } catch (err) {
      state.actionError = errorText(err);
      showToast(state.actionError, true);
    } finally {
      state.busy = "";
      renderAll();
    }
  }

  async function dispatchTask(id) {
    await runBusyAction("dispatch", id, async function () {
      await api("/orchestration/tasks/" + encodeURIComponent(id) + "/dispatch", {
        method: "POST", body: "{}"
      }, 60000);
      await loadSnapshot();
      await loadRuns({ quiet: true });
      return "Worker 已启动";
    });
  }

  async function raceTask(id) {
    const run = state.snapshot && state.snapshot.run;
    if (!run || !run.raceCmd) {
      showToast("这个运行没有配置对比命令。", true);
      return;
    }
    await runBusyAction("race", id, async function () {
      await api("/orchestration/tasks/" + encodeURIComponent(id) + "/race", {
        method: "POST",
        body: JSON.stringify({
          workers: [
            { agentName: run.agentName || "worker", agentCmd: run.agentCmd || "" },
            { agentName: "对比 worker", agentCmd: run.raceCmd }
          ]
        })
      }, 120000);
      await loadSnapshot();
      await loadRuns({ quiet: true });
      return "两个 worker 已并行启动";
    });
  }

  async function stopDispatch(id) {
    await runBusyAction("stop", id, async function () {
      await api("/orchestration/dispatches/" + encodeURIComponent(id) + "/stop", {
        method: "POST", body: "{}"
      }, 30000);
      await loadSnapshot();
      await loadRuns({ quiet: true });
      return "Worker 已停止";
    });
  }

  async function retryDispatch(id) {
    await runBusyAction("retry", id, async function () {
      await api("/orchestration/dispatches/" + encodeURIComponent(id) + "/retry", {
        method: "POST", body: "{}"
      }, 60000);
      await loadSnapshot();
      await loadRuns({ quiet: true });
      return "已开始重试";
    });
  }

  async function acceptTask(id) {
    const task = taskById(id);
    const rows = (task && task.dispatches) || [];
    const selected = selectedDispatch(task);
    const completed = rows.filter(function (row) { return row.status === "completed"; });
    const dispatchId = selected && selected.status === "completed" ? selected.id :
      (completed.length ? completed[completed.length - 1].id : "");
    await runBusyAction("accept", id, async function () {
      await api("/orchestration/tasks/" + encodeURIComponent(id) + "/accept", {
        method: "POST",
        body: JSON.stringify({ dispatchId: dispatchId })
      }, 30000);
      await loadSnapshot();
      await loadRuns({ quiet: true });
      return "任务已验收，后续依赖可继续";
    });
  }

  async function mergeToBase(codeRunId) {
    await runBusyAction("merge", codeRunId, async function () {
      const data = await api("/code/runs/" + encodeURIComponent(codeRunId) +
        "/merge-to-base", { method: "POST", body: "{}" }, 30000);
      await loadSnapshot();
      await loadRuns({ quiet: true });
      return data.already ? "已合入项目" : "已合入项目分支";
    });
  }

  async function toggleRun() {
    const run = state.snapshot && state.snapshot.run;
    if (!run || state.busy) return;
    const action = run.auto ? "pause" : "start";
    await runBusyAction("run", run.id, async function () {
      await api("/orchestration/runs/" + encodeURIComponent(run.id) + "/" + action, {
        method: "POST", body: "{}"
      }, 12000);
      await loadSnapshot();
      await loadRuns({ quiet: true });
      return action === "start" ? "调度已开始" : "调度已暂停";
    });
  }

  async function planTasks() {
    if (!state.selectedRunId || state.busy) return;
    const button = $("workPlanBtn");
    if (button) { button.disabled = true; button.textContent = "拆解中…"; }
    try {
      const data = await api("/orchestration/runs/" +
        encodeURIComponent(state.selectedRunId) + "/plan", {
        method: "POST", body: "{}"
      }, 90000);
      await loadSnapshot();
      await loadRuns({ quiet: true });
      showToast("AI 拆出 " + ((data.tasks || []).length) + " 个任务", false);
    } catch (err) {
      state.taskError = "拆任务失败：" + errorText(err);
      renderBoard();
    } finally {
      if (button) { button.disabled = false; button.textContent = "AI 拆任务"; }
    }
  }

  async function addTask() {
    if (state.taskSaving || state.busy || !state.selectedRunId) return;
    const input = $("workTaskInput");
    const title = String(input.value || "").trim();
    if (!title) {
      state.taskError = "先写一个任务标题。";
      renderBoard();
      input.focus();
      return;
    }
    state.taskSaving = true;
    state.taskError = "";
    renderBoard();
    try {
      await api("/orchestration/runs/" + encodeURIComponent(state.selectedRunId) +
        "/tasks", {
        method: "POST",
        body: JSON.stringify({ title: title, spec: title, deps: [] })
      }, 12000);
      input.value = "";
      state.firstTaskOpen = false;
      await loadSnapshot();
      await loadRuns({ quiet: true });
      showToast("任务已添加", false);
    } catch (err) {
      state.taskError = errorText(err);
      showToast(state.taskError, true);
    } finally {
      state.taskSaving = false;
      renderBoard();
    }
  }

  function renderNewRunOptions(selectedWorkspaceId) {
    const workspaceSelect = $("workNewWorkspace");
    workspaceSelect.innerHTML = state.workspaces.length ? state.workspaces.map(function (workspace) {
      return '<option value="' + esc(workspace.id) + '">' +
        esc(workspace.name || workspace.path || workspace.id) + "</option>";
    }).join("") : '<option value="">还没有代码工作区</option>';
    if (selectedWorkspaceId) workspaceSelect.value = selectedWorkspaceId;
    else if (state.selectedRunId) {
      const run = state.runs.find(function (row) { return row.id === state.selectedRunId; });
      if (run && run.workspaceId) workspaceSelect.value = run.workspaceId;
    }

    const available = state.agents.filter(function (agent) {
      return agent.available !== false && agent.command;
    });
    const coordinatorSelect = $("workNewCoordinator");
    if (coordinatorSelect) {
      coordinatorSelect.innerHTML = available.length ? available.map(function (agent, index) {
        return '<option value="' + index + '">' +
          esc((agent.name || agent.id) + (agent.version ? " " + agent.version : "")) +
          "</option>";
      }).join("") : '<option value="">没有可用的本机 Agent</option>';
      if (available.length) {
        const claudeIndex = available.findIndex(function (agent) {
          return agent.id === "claude" || /claude/i.test(agent.name || "");
        });
        coordinatorSelect.value = String(claudeIndex >= 0 ? claudeIndex : 0);
      }
    }
    const agentSelect = $("workNewAgent");
    agentSelect.innerHTML = '<option value="__custom__">自定义命令</option>' +
      available.map(function (agent, index) {
        return '<option value="' + index + '">' +
          esc((agent.name || agent.id) + (agent.version ? " " + agent.version : "")) +
          "</option>";
      }).join("");
    if (available.length) {
      const codexIndex = available.findIndex(function (agent) {
        return agent.id === "codex" || /codex/i.test(agent.name || "");
      });
      agentSelect.value = String(codexIndex >= 0 ? codexIndex : 0);
      $("workNewAgentCmd").value = available[codexIndex >= 0 ? codexIndex : 0].command || "";
    }
  }

  function openNewRun(workspaceId) {
    if (state.creating) return;
    state.sheetOpen = true;
    state.createError = "";
    $("workNewError").hidden = true;
    $("workNewError").textContent = "";
    renderNewRunOptions(workspaceId || "");
    $("workNewSheet").hidden = false;
    window.setTimeout(function () { $("workNewObjective").focus(); }, 0);
  }

  function closeNewRun(force) {
    if (state.creating && !force) return;
    state.sheetOpen = false;
    $("workNewSheet").hidden = true;
  }

  function useSelectedAgent() {
    const select = $("workNewAgent");
    if (!select || select.value === "__custom__") return;
    const available = state.agents.filter(function (agent) {
      return agent.available !== false && agent.command;
    });
    const agent = available[Number(select.value)];
    if (agent) $("workNewAgentCmd").value = agent.command || "";
  }

  async function pickProject() {
    if (state.pickingProject) return;
    state.pickingProject = true;
    const button = $("workPickProject");
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "选择中…";
    $("workNewError").hidden = true;
    try {
      const picked = await api("/system/pick-folder", {
        method: "POST", body: "{}"
      }, 185000);
      if (!picked || !picked.path) return;
      const path = String(picked.path).replace(/\/+$/, "");
      let workspace = state.workspaces.find(function (row) { return row.path === path; });
      if (!workspace) {
        const created = await api("/code/workspaces", {
          method: "POST",
          body: JSON.stringify({
            path: path,
            name: path.split("/").pop() || "project"
          })
        }, 20000);
        workspace = created.workspace;
      }
      const list = await api("/code/workspaces", null, 9000);
      state.workspaces = list.workspaces || [];
      renderNewRunOptions(workspace && workspace.id);
      showToast("工作区已登记", false);
    } catch (err) {
      state.createError = errorText(err);
      $("workNewError").textContent = state.createError;
      $("workNewError").hidden = false;
    } finally {
      state.pickingProject = false;
      button.disabled = false;
      button.setAttribute("aria-busy", "false");
      button.textContent = "选择…";
    }
  }

  async function createRun(event) {
    event.preventDefault();
    if (state.creating) return;
    const objective = String($("workNewObjective").value || "").trim();
    const workspaceId = String($("workNewWorkspace").value || "");
    const agentCmd = String($("workNewAgentCmd").value || "").trim();
    const error = $("workNewError");
    if (!objective || !workspaceId || !agentCmd) {
      state.createError = !objective ? "先写这次运行要完成的目标。" :
        !workspaceId ? "选择一个代码工作区。" : "填写 Agent 执行命令。";
      error.textContent = state.createError;
      error.hidden = false;
      return;
    }
    const select = $("workNewAgent");
    const available = state.agents.filter(function (agent) {
      return agent.available !== false && agent.command;
    });
    const local = select.value === "__custom__" ? null : available[Number(select.value)];
    const coordSelect = $("workNewCoordinator");
    const coordinator = coordSelect ? available[Number(coordSelect.value)] : available[0];
    if (!coordinator || !coordinator.command) {
      state.createError = "没有可用的本机 Agent 作为协调者。";
      error.textContent = state.createError;
      error.hidden = false;
      return;
    }
    state.creating = true;
    state.createError = "";
    error.hidden = true;
    const button = $("workNewCreateBtn");
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "创建中…";
    try {
      const data = await api("/orchestration/runs", {
        method: "POST",
        body: JSON.stringify({
          objective: objective,
          workspaceId: workspaceId,
          mode: "coordinator",
          coordinatorCmd: coordinator.coordinatorCommand || coordinator.command,
          coordinatorAgent: coordinator.name || coordinator.id,
          workerCmd: agentCmd,
          agentCmd: agentCmd,
          agentName: local ? (local.name || local.id) : "custom",
          concurrency: Number($("workNewConcurrency").value || 2),
          testCommand: $("workNewTest").value || "",
          raceCmd: $("workNewRaceCmd").value || ""
        })
      }, 20000);
      setRunsFromCreate(data.run);
      closeNewRun(true);
      $("workNewObjective").value = "";
      $("workNewRaceCmd").value = "";
      $("workNewTest").value = "";
      await loadRuns();
      showToast("运行已创建，协调者已开始工作", false);
    } catch (err) {
      state.createError = errorText(err);
      error.textContent = state.createError;
      error.hidden = false;
    } finally {
      state.creating = false;
      button.disabled = false;
      button.setAttribute("aria-busy", "false");
      button.textContent = "创建运行";
    }
  }

  function onEmptyAction() {
    const action = $("workEmptyAction").getAttribute("data-empty-action");
    if (action === "new") {
      openNewRun();
    } else if (action === "add") {
      if (!state.selectedRunId) return;
      state.firstTaskOpen = true;
      state.taskError = "";
      renderBoard();
    } else if (action === "retry") {
      boot();
    }
  }

  function bind() {
    $("workNewRun").addEventListener("click", function () { openNewRun(); });
    $("workEmptyAction").addEventListener("click", onEmptyAction);
    if ($("workEmptyPlan")) $("workEmptyPlan").addEventListener("click", planTasks);
    $("workToggleRun").addEventListener("click", toggleRun);
    $("workTaskAddBtn").addEventListener("click", addTask);
    if ($("workCoordForm")) $("workCoordForm").addEventListener("submit", sendCoordinatorMessage);
    if ($("workCoordGates")) $("workCoordGates").addEventListener("click", handleGateClick);
    if ($("workPlanBtn")) $("workPlanBtn").addEventListener("click", planTasks);
    $("workTaskInput").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        addTask();
      }
    });
    $("workNewForm").addEventListener("submit", createRun);
    $("workNewAgent").addEventListener("change", useSelectedAgent);
    $("workPickProject").addEventListener("click", pickProject);

    document.addEventListener("click", function (event) {
      const task = event.target.closest("[data-work-task]");
      if (task) {
        selectTask(task.getAttribute("data-work-task"));
        return;
      }
      const run = event.target.closest("[data-work-run]");
      if (run) {
        selectRun(run.getAttribute("data-work-run"));
        return;
      }
      const dispatch = event.target.closest("[data-work-dispatch]");
      if (dispatch) {
        selectDispatch(dispatch.getAttribute("data-work-dispatch"));
        return;
      }
      const action = event.target.closest("[data-work-action]");
      if (action) {
        const kind = action.getAttribute("data-work-action");
        const id = action.getAttribute("data-work-id");
        if (kind === "dispatch") dispatchTask(id);
        else if (kind === "race") raceTask(id);
        else if (kind === "stop") stopDispatch(id);
        else if (kind === "retry") retryDispatch(id);
        else if (kind === "accept") acceptTask(id);
        else if (kind === "merge") mergeToBase(id);
        return;
      }
      if (event.target.closest("[data-work-sheet-close]")) closeNewRun(false);
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && state.sheetOpen) closeNewRun(false);
    });
  }

  async function loadSupportingData() {
    const results = await Promise.allSettled([
      api("/code/workspaces", null, 9000),
      api("/system/local-agents", null, 9000)
    ]);
    if (results[0].status === "fulfilled") {
      state.workspaces = results[0].value.workspaces || [];
    }
    if (results[1].status === "fulfilled") {
      state.agents = results[1].value.agents || [];
    }
  }

  async function boot() {
    if (state.loading) return;
    state.loading = true;
    state.loadError = "";
    renderAll();
    try {
      await loadSupportingData();
      await loadRuns();
    } finally {
      state.loading = false;
      renderAll();
    }
  }

  function startPolling() {
    window.clearInterval(state.pollTimer);
    state.pollTimer = window.setInterval(function () {
      if (document.hidden || state.busy || state.creating || state.taskSaving ||
          state.sheetOpen) return;
      const active = document.activeElement;
      if (active && (active.id === "workTaskInput" ||
          active.id === "workNewObjective" || active.id === "workNewAgentCmd")) return;
      loadRuns({ quiet: true });
    }, POLL_MS);
  }

  window.AgentOfficeWork = {
    state: state,
    boot: boot,
    reload: loadRuns,
    selectRun: selectRun,
    selectTask: selectTask,
    selectDispatch: selectDispatch,
    openNewRun: openNewRun,
    addTask: addTask,
    dispatchTask: dispatchTask,
    raceTask: raceTask,
    stopDispatch: stopDispatch,
    retryDispatch: retryDispatch,
    acceptTask: acceptTask,
    toggleRun: toggleRun
  };

  /* Deterministic browser fixtures. Normal pages always use the real bridge. */
  const selftestFlags = {
    failNext: {},
    delays: {}
  };
  let selftestSeq = 1;

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function wait(ms) {
    return new Promise(function (resolve) { window.setTimeout(resolve, ms); });
  }

  const selftestDb = {
    workspaces: [
      { id: "ws-main", name: "agent-office", path: "/tmp/agent-office", base: "" },
      { id: "ws-site", name: "landing-page", path: "/tmp/landing-page", base: "" }
    ],
    agents: [
      { id: "claude", name: "Claude Code", available: true,
        version: "2.0.1", command: "claude -p \"$AGENT_OFFICE_PROMPT\"" },
      { id: "codex", name: "Codex", available: true,
        version: "0.48.0", command: "codex exec \"$AGENT_OFFICE_PROMPT\"" }
    ],
    runs: [
      {
        id: "run-main", objective: "发布任务板 1.67，并完成真实浏览器验收",
        workspaceId: "ws-main", agentName: "Claude Code",
        agentCmd: "claude -p \"$AGENT_OFFICE_PROMPT\"",
        raceCmd: "codex exec \"$AGENT_OFFICE_PROMPT\"",
        status: "running", auto: true, concurrency: 2,
        taskCount: 7, doneCount: 1, reviewCount: 1, activeCount: 2,
        createdAt: "2026-12-14T01:00:00Z", updatedAt: "2026-12-14T02:00:00Z"
      },
      {
        id: "run-empty", objective: "把移动端审批收口",
        workspaceId: "ws-site", agentName: "Codex",
        agentCmd: "codex exec \"$AGENT_OFFICE_PROMPT\"",
        raceCmd: "", status: "paused", auto: false, concurrency: 1,
        taskCount: 0, doneCount: 0, reviewCount: 0, activeCount: 0,
        createdAt: "2026-12-14T01:10:00Z", updatedAt: "2026-12-14T01:20:00Z"
      }
    ],
    messages: [],
    gates: [],
    tasks: [
      {
        id: "otask-todo", runId: "run-main", title: "补齐移动端横向滚动回归",
        spec: "在 390px 视口下检查四列是否横向滚动，右栏是否落到看板下方；补真实 DOM 回归。",
        deps: [], status: "pending", dispatchIds: [], winnerDispatchId: "",
        gateOpen: false, order: 0, createdAt: "2026-12-14T01:01:00Z"
      },
      {
        id: "otask-blocked", runId: "run-main", title: "发布前核对截图与测试记录",
        spec: "验收前必须同时看到桌面和移动端截图，以及真实浏览器回归结果。",
        deps: ["otask-todo"], status: "blocked", dispatchIds: [], winnerDispatchId: "",
        gateOpen: true, order: 1, createdAt: "2026-12-14T01:02:00Z"
      },
      {
        id: "otask-active", runId: "run-main", title: "接入真实编排 API",
        spec: "读取 runs、snapshot、任务和 dispatch；派发、停止、重试都必须调用真实端点。",
        deps: [], status: "dispatched", dispatchIds: ["disp-active"],
        winnerDispatchId: "", gateOpen: false, order: 2,
        createdAt: "2026-12-14T01:03:00Z"
      },
      {
        id: "otask-failed", runId: "run-main", title: "补齐失败的红色可见状态",
        spec: "failed 不能从看板消失，必须保留在进行中并显示红色状态。",
        deps: [], status: "failed", dispatchIds: ["disp-failed"],
        winnerDispatchId: "", gateOpen: false, order: 3,
        createdAt: "2026-12-14T01:04:00Z"
      },
      {
        id: "otask-review", runId: "run-main", title: "实现任务详情工作区",
        spec: "展示 spec、dispatch、diff stat 与工具账本；验收调用真实 accept endpoint。",
        deps: ["otask-active"], status: "review", dispatchIds: ["disp-review"],
        winnerDispatchId: "", gateOpen: false, order: 4,
        createdAt: "2026-12-14T01:05:00Z"
      },
      {
        id: "otask-done", runId: "run-main", title: "锁定 220 / 380 桌面布局",
        spec: "左栏固定 220px，右栏固定 380px，中间看板自适应。",
        deps: [], status: "done", dispatchIds: ["disp-done"],
        winnerDispatchId: "disp-done", gateOpen: false, order: 5,
        createdAt: "2026-12-14T01:06:00Z"
      },
      {
        id: "otask-retry", runId: "run-main", title: "验证派发失败后可以重试",
        spec: "失败时按钮恢复可点；重试成功不能重复创建任务。",
        deps: [], status: "pending", dispatchIds: [], winnerDispatchId: "",
        gateOpen: false, order: 6, createdAt: "2026-12-14T01:07:00Z"
      }
    ],
    dispatches: [
      {
        id: "disp-active", runId: "run-main", taskId: "otask-active",
        agentName: "Claude Code", status: "running",
        codeRunId: "cr-active", branch: "ao/cr-active",
        diffStat: "3 files +84 -12", diff: "", tests: "",
        toolCount: 2, toolCalls: [
          { tool: "read", args: { path: "src/work.js" }, result: "loaded", allowed: true },
          { tool: "edit", args: { path: "src/work.js" }, result: "patched", allowed: true }
        ],
        startedAt: "2026-12-14T01:20:00Z"
      },
      {
        id: "disp-failed", runId: "run-main", taskId: "otask-failed",
        agentName: "Codex", status: "failed", codeRunId: "cr-failed",
        branch: "ao/cr-failed", diffStat: "1 file +9 -3",
        diff: "diff --git a/work.css b/work.css\n+ .work-card.failed { border-left: 3px solid red; }\n",
        tests: "", toolCount: 1,
        toolCalls: [{ tool: "shell", args: { command: "npm test" },
          result: "command not found", allowed: true }],
        error: "浏览器回归失败：failed 卡片被隐藏", startedAt: "2026-12-14T01:21:00Z"
      },
      {
        id: "disp-review", runId: "run-main", taskId: "otask-review",
        agentName: "Claude Code", status: "completed", codeRunId: "cr-review",
        branch: "ao/cr-review", diffStat: "4 files +218 -31",
        diff: "diff --git a/work.html b/work.html\n+<aside class=\"work-inspector\">\n" +
          "+  <section data-work-dispatch=\"disp-review\">\n" +
          "+    <pre>diff</pre>\n+  </section>\n+</aside>\n",
        tests: "PASS desktop 1440x1000\nPASS mobile 390x844\n",
        toolCount: 3, toolCalls: [
          { tool: "read", args: { path: "docs/UI_DIRECTION.md" }, result: "ok", allowed: true },
          { tool: "edit", args: { path: "src/work.js" }, result: "ok", allowed: true },
          { tool: "test", args: { suite: "dev-work-board" }, result: "PASS", allowed: true }
        ],
        summary: "任务板与详情工作区已实现",
        startedAt: "2026-12-14T01:22:00Z", endedAt: "2026-12-14T01:35:00Z"
      },
      {
        id: "disp-done", runId: "run-main", taskId: "otask-done",
        agentName: "Codex", status: "completed", codeRunId: "cr-done",
        branch: "ao/cr-done", diffStat: "1 file +18 -2",
        diff: "diff --git a/work.css b/work.css\n+grid-template-columns: 220px minmax(0,1fr) 380px;\n",
        tests: "PASS layout contract\n", toolCount: 1,
        toolCalls: [{ tool: "test", args: { suite: "layout" }, result: "PASS", allowed: true }],
        summary: "桌面布局已锁定",
        startedAt: "2026-12-14T01:10:00Z", endedAt: "2026-12-14T01:15:00Z"
      }
    ]
  };

  function selftestRun(run) {
    const tasks = selftestDb.tasks.filter(function (task) { return task.runId === run.id; });
    const dispatchRows = selftestDb.dispatches.filter(function (row) {
      return row.runId === run.id;
    });
    return Object.assign({}, run, {
      taskCount: tasks.length,
      doneCount: tasks.filter(function (task) { return task.status === "done"; }).length,
      reviewCount: tasks.filter(function (task) { return task.status === "review"; }).length,
      activeCount: dispatchRows.filter(function (row) {
        return ACTIVE_DISPATCH.indexOf(row.status) >= 0;
      }).length
    });
  }

  function selftestTask(task, includeDiff) {
    const rows = selftestDb.dispatches.filter(function (row) {
      return row.taskId === task.id;
    });
    return Object.assign({}, clone(task), {
      dispatchCount: rows.length,
      dispatches: rows.map(function (row) {
        return selftestDispatch(row, includeDiff);
      })
    });
  }

  function selftestDispatch(row, includeDiff) {
    const out = clone(row);
    out.toolCount = (out.toolCalls || []).length;
    if (includeDiff === false) {
      out.diff = "";
      out.tests = "";
    }
    return out;
  }

  function selftestSnapshot(runId, includeDiff) {
    const run = selftestDb.runs.find(function (row) { return row.id === runId; });
    if (!run) {
      const error = new Error("run not found");
      error.status = 404;
      throw error;
    }
    return {
      run: selftestRun(run),
      tasks: selftestDb.tasks.filter(function (task) {
        return task.runId === runId;
      }).map(function (task) { return selftestTask(task, includeDiff); }),
      dispatches: selftestDb.dispatches.filter(function (row) {
        return row.runId === runId;
      }).map(function (row) { return selftestDispatch(row, includeDiff); }),
      messages: selftestDb.messages.filter(function (msg) {
        return msg.runId === runId;
      }),
      gates: selftestDb.tasks.filter(function (task) {
        return task.runId === runId && task.gateOpen;
      }).map(function (task) {
        return { id: "gate-" + task.id, taskId: task.id, status: "open",
          question: "依赖结果尚未验收，是否仍要继续？", options: ["继续", "等待"] };
      }).concat(selftestDb.gates.filter(function (gate) {
        return gate.runId === runId;
      }))
    };
  }

  function selftestFail(kind) {
    if (!selftestFlags.failNext[kind]) return false;
    selftestFlags.failNext[kind] = false;
    return true;
  }

  async function selftestApi(path, options) {
    const method = String(options.method || "GET").toUpperCase();
    const body = options.body ? JSON.parse(options.body) : {};
    const key = method + " " + path;
    const delay = selftestFlags.delays[key] != null ?
      selftestFlags.delays[key] : (
        method === "POST" ? UI_ACTION_DELAY : 0
      );
    if (delay) await wait(delay);

    if (path === "/code/workspaces" && method === "GET") {
      return { workspaces: clone(selftestDb.workspaces) };
    }
    if (path === "/code/workspaces" && method === "POST") {
      const pathValue = String(body.path || "/tmp/project").replace(/\/+$/, "");
      let workspace = selftestDb.workspaces.find(function (row) {
        return row.path === pathValue;
      });
      if (!workspace) {
        workspace = {
          id: "ws-picked", name: body.name || pathValue.split("/").pop() || "project",
          path: pathValue, base: ""
        };
        selftestDb.workspaces.push(workspace);
      }
      return { workspace: clone(workspace) };
    }
    if (path === "/system/local-agents") {
      return { agents: clone(selftestDb.agents) };
    }
    if (path === "/system/pick-folder" && method === "POST") {
      if (selftestFail("pickProject")) throw new Error("模拟选择目录失败");
      return { supported: true, path: "/tmp/agent-office/" };
    }
    if (path === "/orchestration/runs" && method === "GET") {
      return { runs: clone(selftestDb.runs.map(selftestRun)) };
    }
    if (path === "/orchestration/runs" && method === "POST") {
      if (selftestFail("createRun")) throw new Error("模拟创建运行失败");
      if (!body.objective || !body.workspaceId || !body.agentCmd) {
        throw new Error("objective, workspaceId and agentCmd are required");
      }
      const isCoordinator = !!body.coordinatorCmd;
      const run = {
        id: "run-created-" + (++selftestSeq),
        objective: String(body.objective),
        workspaceId: String(body.workspaceId),
        mode: isCoordinator ? "coordinator" : "board",
        coordinatorCmd: String(body.coordinatorCmd || ""),
        coordinatorAgent: String(body.coordinatorAgent || ""),
        coordinatorStatus: isCoordinator ? "working" : "idle",
        coordinatorError: "", coordinatorTurns: isCoordinator ? 1 : 0,
        agentName: String(body.agentName || "worker"),
        agentCmd: String(body.agentCmd),
        raceCmd: String(body.raceCmd || ""),
        testCommand: String(body.testCommand || ""),
        status: isCoordinator ? "running" : "ready", auto: isCoordinator,
        concurrency: Number(body.concurrency || 2),
        taskCount: 0, doneCount: 0, reviewCount: 0, activeCount: 0,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
      };
      selftestDb.runs.unshift(run);
      return { run: clone(selftestRun(run)) };
    }
    let match = path.match(/^\/orchestration\/gates\/([^/?]+)\/resolve$/);
    if (match && method === "POST") {
      const gateId = decodeURIComponent(match[1]);
      const stored = selftestDb.gates.find(function (row) { return row.id === gateId; });
      if (stored) {
        stored.status = "resolved";
        stored.resolution = String(body.resolution || "");
        stored.resolvedAt = new Date().toISOString();
        return { gate: clone(stored) };
      }
      const taskId = gateId.replace(/^gate-/, "");
      const task = selftestDb.tasks.find(function (row) { return row.id === taskId; });
      if (!task) throw new Error("gate not found");
      task.gateOpen = false;
      return { gate: { id: gateId, taskId: task.id, status: "resolved",
        resolution: String(body.resolution || "") } };
    }
    match = path.match(/^\/orchestration\/runs\/([^/?]+)\/messages$/);
    if (match && method === "POST") {
      const runId = decodeURIComponent(match[1]);
      const run = selftestDb.runs.find(function (row) { return row.id === runId; });
      if (!run) throw new Error("run not found");
      if (selftestFail("sendMessage")) throw new Error("模拟发送消息失败");
      const message = {
        id: "omsg-created-" + (++selftestSeq), runId: runId,
        type: String(body.type || "note"), subject: String(body.subject || ""),
        body: String(body.body || ""), createdAt: new Date().toISOString()
      };
      selftestDb.messages.push(message);
      if (message.type === "user" && run.coordinatorStatus !== undefined) {
        run.coordinatorStatus = "waking";
      }
      return { message: clone(message) };
    }
    match = path.match(/^\/orchestration\/runs\/([^/?]+)\?diff=1$/);
    if (match && method === "GET") {
      return clone(selftestSnapshot(decodeURIComponent(match[1]), true));
    }
    match = path.match(/^\/orchestration\/runs\/([^/?]+)\/(start|pause)$/);
    if (match && method === "POST") {
      const run = selftestDb.runs.find(function (row) {
        return row.id === decodeURIComponent(match[1]);
      });
      if (!run) throw new Error("run not found");
      if (selftestFail("toggleRun")) throw new Error("模拟调度切换失败");
      run.auto = match[2] === "start";
      run.status = run.auto ? "running" : "paused";
      run.updatedAt = new Date().toISOString();
      return { run: clone(selftestRun(run)) };
    }
    match = path.match(/^\/orchestration\/runs\/([^/?]+)\/plan$/);
    if (match && method === "POST") {
      const runId = decodeURIComponent(match[1]);
      const run = selftestDb.runs.find(function (row) { return row.id === runId; });
      if (!run) throw new Error("run not found");
      const existing = selftestDb.tasks.filter(function (row) { return row.runId === runId; });
      if (existing.length) throw new Error("run already has tasks");
      if (selftestFail("plan")) throw new Error("模拟拆任务失败");
      const first = {
        id: "otask-plan-" + (++selftestSeq), runId: runId,
        title: "澄清目标与验收", spec: "写清范围、非目标和验收标准。",
        deps: [], status: "pending", dispatchIds: [], winnerDispatchId: "",
        gateOpen: false, order: 0, createdAt: new Date().toISOString()
      };
      const second = {
        id: "otask-plan-" + (++selftestSeq), runId: runId,
        title: "实现并验证", spec: "按验收实现，补回归并报告风险。",
        deps: [first.id], status: "pending", dispatchIds: [], winnerDispatchId: "",
        gateOpen: false, order: 1, createdAt: new Date().toISOString()
      };
      selftestDb.tasks.push(first, second);
      selftestFlags.failNext.plan = false;
      return { ok: true, provider: "selftest",
        tasks: [clone(selftestTask(first, false)), clone(selftestTask(second, false))] };
    }
    match = path.match(/^\/orchestration\/runs\/([^/?]+)\/tasks$/);
    if (match && method === "POST") {
      const runId = decodeURIComponent(match[1]);
      const run = selftestDb.runs.find(function (row) { return row.id === runId; });
      if (!run) throw new Error("run not found");
      if (selftestFail("addTask")) throw new Error("模拟添加任务失败");
      const task = {
        id: "otask-created-" + (++selftestSeq),
        runId: runId,
        title: String(body.title || ""),
        spec: String(body.spec || body.title || ""),
        deps: Array.isArray(body.deps) ? body.deps.slice() : [],
        status: "pending", dispatchIds: [], winnerDispatchId: "",
        gateOpen: false,
        order: selftestDb.tasks.filter(function (row) { return row.runId === runId; }).length,
        createdAt: new Date().toISOString()
      };
      selftestDb.tasks.push(task);
      run.updatedAt = new Date().toISOString();
      return { task: clone(selftestTask(task, false)) };
    }
    match = path.match(/^\/orchestration\/tasks\/([^/?]+)\/dispatch$/);
    if (match && method === "POST") {
      const task = selftestDb.tasks.find(function (row) {
        return row.id === decodeURIComponent(match[1]);
      });
      if (!task) throw new Error("task not found");
      if (selftestFail("dispatch")) throw new Error("模拟派发失败");
      const dispatch = {
        id: "disp-created-" + (++selftestSeq),
        runId: task.runId, taskId: task.id,
        agentName: "Claude Code", status: "running",
        codeRunId: "cr-created-" + selftestSeq,
        branch: "ao/cr-created-" + selftestSeq,
        diffStat: "0 files", diff: "", tests: "",
        toolCalls: [], startedAt: new Date().toISOString()
      };
      selftestDb.dispatches.push(dispatch);
      task.dispatchIds.push(dispatch.id);
      task.status = "dispatched";
      return { dispatch: clone(dispatch) };
    }
    match = path.match(/^\/orchestration\/tasks\/([^/?]+)\/race$/);
    if (match && method === "POST") {
      const task = selftestDb.tasks.find(function (row) {
        return row.id === decodeURIComponent(match[1]);
      });
      if (!task) throw new Error("task not found");
      if (selftestFail("race")) throw new Error("模拟对比启动失败");
      ["Claude Code", "Codex"].forEach(function (name, index) {
        const dispatch = {
          id: "disp-race-" + (++selftestSeq),
          runId: task.runId, taskId: task.id, agentName: name,
          status: "running", codeRunId: "cr-race-" + selftestSeq,
          branch: "ao/cr-race-" + selftestSeq, diffStat: "",
          diff: "", tests: "", toolCalls: [], race: true,
          startedAt: new Date().toISOString()
        };
        selftestDb.dispatches.push(dispatch);
        task.dispatchIds.push(dispatch.id);
      });
      task.status = "racing";
      return { task: clone(selftestTask(task, false)) };
    }
    match = path.match(/^\/orchestration\/tasks\/([^/?]+)\/accept$/);
    if (match && method === "POST") {
      const task = selftestDb.tasks.find(function (row) {
        return row.id === decodeURIComponent(match[1]);
      });
      if (!task) throw new Error("task not found");
      if (selftestFail("accept")) throw new Error("模拟验收失败");
      const completed = selftestDb.dispatches.filter(function (row) {
        return row.taskId === task.id && row.status === "completed";
      });
      if (!completed.length) throw new Error("task has no completed dispatch");
      const chosen = completed.find(function (row) {
        return row.id === body.dispatchId;
      }) || completed[completed.length - 1];
      task.status = "done";
      task.winnerDispatchId = chosen.id;
      task.updatedAt = new Date().toISOString();
      return { task: clone(selftestTask(task, false)) };
    }
    match = path.match(/^\/orchestration\/dispatches\/([^/?]+)\/stop$/);
    if (match && method === "POST") {
      const dispatch = selftestDb.dispatches.find(function (row) {
        return row.id === decodeURIComponent(match[1]);
      });
      if (!dispatch) throw new Error("dispatch not found");
      if (selftestFail("stop")) throw new Error("模拟停止失败");
      dispatch.status = "stopped";
      dispatch.endedAt = new Date().toISOString();
      const task = selftestDb.tasks.find(function (row) { return row.id === dispatch.taskId; });
      if (task) task.status = "ready";
      return { dispatch: clone(dispatch) };
    }
    match = path.match(/^\/orchestration\/dispatches\/([^/?]+)\/retry$/);
    if (match && method === "POST") {
      const old = selftestDb.dispatches.find(function (row) {
        return row.id === decodeURIComponent(match[1]);
      });
      if (!old) throw new Error("dispatch not found");
      if (selftestFail("retry")) throw new Error("模拟重试失败");
      const task = selftestDb.tasks.find(function (row) { return row.id === old.taskId; });
      if (!task) throw new Error("task not found");
      const dispatch = Object.assign({}, old, {
        id: "disp-retry-" + (++selftestSeq),
        status: "running",
        codeRunId: "cr-retry-" + selftestSeq,
        branch: "ao/cr-retry-" + selftestSeq,
        error: "", diff: "", tests: "", toolCalls: [],
        startedAt: new Date().toISOString(), endedAt: ""
      });
      selftestDb.dispatches.push(dispatch);
      task.dispatchIds.push(dispatch.id);
      task.status = "dispatched";
      return { dispatch: clone(dispatch) };
    }
    throw new Error("selftest: unknown endpoint " + path);
  }

  if (SELFTEST) {
    window.__workSelftest = selftestFlags;
    window.__workSelftestDb = selftestDb;
  }

  bind();
  boot();
  startPolling();
})();

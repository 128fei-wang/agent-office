(function () {
  "use strict";

  const AO = window.AgentOffice;
  const root = document.getElementById("quickstartRoot");
  if (!AO || !root) return;

  const SEEN_KEY = "agent-office.quickstart-seen.v1";
  const GUIDE_KEY = "agent-office.guide-seen.v1";
  const params = new URLSearchParams(location.search);
  const DEEP_LINKS = [
    "missions", "ai", "chat", "code", "features", "guide", "command",
    "trace", "task", "agent", "update", "external", "company", "hire"
  ];

  let mounted = false;
  let mode = "mission";
  let busy = false;
  let lastFocus = null;
  let status = {
    checked: false, online: false, ai: false, provider: "", providerName: "",
    localAgents: [], localAgentId: ""
  };

  function tr(zh, en) {
    return AO.lang === "en" ? en : zh;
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
    return String(stored || AO.BRIDGE_DEFAULT || "http://127.0.0.1:8787").replace(/\/+$/, "");
  }

  function sessionHeaders(extra) {
    const headers = Object.assign({ "Content-Type": "application/json" }, extra || {});
    if (window.AGENT_OFFICE_SESSION) {
      headers["X-Agent-Office-Session"] = window.AGENT_OFFICE_SESSION;
    }
    return headers;
  }

  async function api(path, options, timeout) {
    const controller = new AbortController();
    const timer = window.setTimeout(function () { controller.abort(); }, timeout || 15000);
    try {
      const res = await fetch(bridge() + path, Object.assign({
        cache: "no-store",
        signal: controller.signal,
        headers: sessionHeaders()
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
        const timeoutError = new Error("timeout");
        timeoutError.code = "timeout";
        throw timeoutError;
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function toast(text) {
    const app = window.AgentOfficeApp;
    const renderer = app && app.renderer;
    if (renderer && typeof renderer.toast === "function") renderer.toast(text);
  }

  function files() {
    return {
      start: root.querySelector("[data-qs-start]"),
      demo: root.querySelector("[data-qs-demo]"),
      goal: root.querySelector("#quickstartGoal"),
      path: root.querySelector("#quickstartPath"),
      code: root.querySelector("#quickstartCode"),
      status: root.querySelector("#quickstartStatus"),
      error: root.querySelector("#quickstartError"),
      examples: root.querySelector("#quickstartExamples"),
      agent: root.querySelector("#quickstartAgent"),
      agentWrap: root.querySelector("#quickstartAgentWrap"),
      recents: root.querySelector("#quickstartRecents"),
      pick: root.querySelector("[data-qs-pick]")
    };
  }

  function selectedAgent() {
    const agents = status.localAgents || [];
    if (!agents.length) return null;
    return agents.find(function (item) {
      return item.id === status.localAgentId;
    }) || agents[0];
  }

  function codeReady() {
    return !!(selectedAgent() || status.ai);
  }

  function startReady() {
    return mode === "code" ? codeReady() : !!status.ai;
  }

  function recentsKey() {
    return "agent-office.quickstart-recents.v1";
  }

  function readRecents() {
    try {
      const rows = JSON.parse(localStorage.getItem(recentsKey()) || "[]");
      return Array.isArray(rows) ? rows.filter(function (row) {
        return typeof row === "string" && row;
      }).slice(0, 5) : [];
    } catch (err) {
      return [];
    }
  }

  function rememberRecent(path) {
    const rows = readRecents().filter(function (row) { return row !== path; });
    rows.unshift(path);
    try { localStorage.setItem(recentsKey(), JSON.stringify(rows.slice(0, 5))); } catch (err) {}
    renderRecents();
  }

  function renderRecents() {
    const box = files().recents;
    if (!box) return;
    const rows = readRecents();
    box.hidden = !rows.length;
    box.innerHTML = rows.map(function (path) {
      const name = String(path).replace(/\/+$/, "").split("/").filter(Boolean).pop() || path;
      return '<button type="button" class="quickstart-recent" data-qs-recent="' +
        esc(path) + '" title="' + esc(path) + '">' + esc(name) + "</button>";
    }).join("");
  }

  function renderAgents() {
    const wrap = files().agentWrap;
    const select = files().agent;
    if (!wrap || !select) return;
    const agents = status.localAgents || [];
    wrap.hidden = !agents.length;
    if (!agents.length) {
      select.innerHTML = "";
      return;
    }
    select.innerHTML = agents.map(function (agent) {
      return '<option value="' + esc(agent.id) + '">' + esc(agent.name) +
        (agent.version ? " · " + esc(agent.version) : "") + "</option>";
    }).join("");
    select.value = (selectedAgent() || agents[0]).id;
  }

  function examples() {
    if (mode === "code") {
      return AO.lang === "en" ? [
        "Fix the mobile horizontal overflow and add a regression test",
        "Add rate limiting and tests to the login endpoint",
        "Find the slowest test in this repo and speed it up"
      ] : [
        "修复移动端横向溢出，并补一个回归测试",
        "给登录接口加限流，并补测试",
        "找出这个仓库最慢的测试并优化"
      ];
    }
    return AO.lang === "en" ? [
      "Research three competitors and give me one page of conclusions",
      "Write a product launch plan",
      "Turn this requirement into an executable task list"
    ] : [
      "调研三个竞品，给出一页结论",
      "写一份产品发布计划",
      "把这段需求拆成可执行任务"
    ];
  }

  function renderExamples() {
    const box = files().examples;
    if (!box) return;
    box.innerHTML = examples().map(function (text) {
      return '<button type="button" class="quickstart-example" data-qs-example="' +
        esc(text) + '">' + esc(text) + "</button>";
    }).join("");
  }

  function providerLabel() {
    return status.providerName || status.provider || "";
  }

  function renderStatus() {
    const el = files().status;
    if (!el) return;
    const agent = selectedAgent();
    let state = "checking";
    let text = tr("正在检查本机 AI…", "Checking local AI…");
    let action = "";
    if (status.checked) {
      if (!status.online) {
        state = "offline";
        text = tr("本机服务未启动 · 真实任务需要它", "Local service is offline · real tasks need it");
        action = tr("查看启动方法", "How to start");
      } else if (mode === "code" && agent) {
        state = "ready";
        text = tr(agent.name + " 已就绪 · 在隔离 worktree 中执行",
          agent.name + " ready · runs in an isolated worktree");
      } else if (status.ai) {
        state = "ready";
        text = tr(providerLabel() + " 已就绪 · 开始后自动执行",
          providerLabel() + " ready · runs automatically");
      } else if (agent) {
        state = "setup";
        text = tr("本机 " + agent.name + " 可在「改代码」里直接用；完成任务还需接入模型",
          agent.name + " is ready for Change code; finish tasks need a model");
        action = tr("接入模型", "Connect model");
      } else {
        state = "setup";
        text = tr("还没有可用模型或本机 Agent · 接入后就能开始",
          "No model or local agent yet · connect one to start");
        action = tr("花 1 分钟接入", "Connect in 1 minute");
      }
    }
    el.dataset.state = state;
    el.innerHTML = '<i class="quickstart-dot"></i><span>' + esc(text) + "</span>" +
      (action ? '<button type="button" class="quickstart-status-action" data-qs-ai>' +
        esc(action) + "</button>" : "");
    updateStartLabel();
  }

  function updateStartLabel() {
    const start = files().start;
    if (!start) return;
    const ready = startReady();
    start.textContent = busy ? tr("正在开始…", "Starting…") :
      (!status.checked ? tr("检查中…", "Checking…") :
        (ready ? tr("开始", "Start") : tr("接入 AI", "Connect AI")));
    start.disabled = !!busy || !status.checked;
    const demo = files().demo;
    if (demo) demo.disabled = !!busy;
    root.querySelectorAll("[data-qs-mode]").forEach(function (button) {
      button.disabled = !!busy;
    });
  }

  function showError(text) {
    const el = files().error;
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || "";
  }

  function applyLang() {
    const title = root.querySelector("[data-qs-title]");
    const sub = root.querySelector("[data-qs-sub]");
    const label = root.querySelector("[data-qs-label]");
    const goal = files().goal;
    const path = files().path;
    const demo = files().demo;
    const foot = root.querySelector("[data-qs-foot]");
    const codeHint = root.querySelector("[data-qs-code-hint]");
    const agentLabel = root.querySelector("[data-qs-agent-label]");
    const pick = root.querySelector("[data-qs-pick]");
    const closeButton = root.querySelector(".quickstart-close");
    if (closeButton) closeButton.setAttribute("aria-label", tr("关闭", "Close"));
    if (title) title.textContent = tr("今天想让 AI 完成什么？", "What should your AI team get done?");
    if (sub) sub.textContent = tr(
      "用一句话说清楚目标。团队会自动选人、拆任务、执行；需要你拍板时才会停下来。",
      "Describe the goal in one sentence. The team picks roles, splits the work and runs; it stops only when you need to decide."
    );
    root.querySelectorAll("[data-qs-mode]").forEach(function (button) {
      const key = button.getAttribute("data-qs-mode");
      button.textContent = key === "code" ? tr("改代码", "Change code") : tr("完成一件事", "Get something done");
    });
    if (label) label.textContent = mode === "code" ?
      tr("要改什么？", "What should change?") : tr("目标", "Goal");
    if (goal) goal.placeholder = mode === "code" ?
      tr("例如：修复登录页在移动端的横向溢出，并补一个回归测试",
        "e.g. Fix the login page overflow on mobile and add a regression test") :
      tr("例如：调研三个竞品，给出一页结论和下一步建议",
        "e.g. Research three competitors and give one page of conclusions and next steps");
    if (path) path.placeholder = tr("/Users/you/project", "/Users/you/project");
    if (demo) demo.textContent = tr("先看演示", "Watch the demo");
    if (foot) foot.textContent = tr("只在你拍板时打扰你。", "It only interrupts you for a decision.");
    if (agentLabel) agentLabel.textContent = tr("执行者", "Executor");
    if (pick) pick.textContent = tr("选择…", "Choose…");
    if (codeHint) codeHint.textContent = tr(
      "支持已有的 Git 仓库；会在独立 worktree 里修改，审批后才会提交。",
      "Use an existing Git repository. Changes happen in an isolated worktree and are committed only after review."
    );
    root.querySelectorAll("[data-qs-path-label]").forEach(function (el) {
      el.textContent = tr("项目文件夹", "Project folder");
    });
    renderExamples();
    renderAgents();
    renderRecents();
    renderStatus();
  }

  function setMode(next) {
    mode = next === "code" ? "code" : "mission";
    root.querySelectorAll("[data-qs-mode]").forEach(function (button) {
      button.classList.toggle("active", button.getAttribute("data-qs-mode") === mode);
      button.setAttribute("aria-selected", button.getAttribute("data-qs-mode") === mode ? "true" : "false");
    });
    const code = files().code;
    if (code) code.hidden = mode !== "code";
    showError("");
    applyLang();
    const goal = files().goal;
    if (goal) goal.focus();
  }

  async function checkStatus() {
    const previousAgent = status.localAgentId;
    status = {
      checked: false, online: false, ai: false, provider: "", providerName: "",
      localAgents: [], localAgentId: ""
    };
    renderStatus();
    try {
      const results = await Promise.all([
        api("/missions/overview", null, 6000),
        api("/providers", null, 6000),
        api("/system/local-agents", null, 8000).catch(function () { return { agents: [] }; })
      ]);
      const overview = results[0] || {};
      const providerPayload = results[1] || {};
      const localPayload = results[2] || {};
      const ai = overview.ai || {};
      const providers = providerPayload.providers || [];
      const localAgents = (localPayload.agents || []).filter(function (item) {
        return item && item.available && item.command;
      });
      let provider = providers.find(function (item) { return item.id === ai.provider; }) || null;
      if (!provider) {
        provider = providers.find(function (item) {
          return item.default && (item.configured || item.detected || item.localReady);
        }) || providers.find(function (item) {
          return item.configured || item.detected || item.localReady;
        }) || null;
      }
      const id = (provider && provider.id) || ai.provider || "";
      const selected = localAgents.find(function (item) {
        return item.id === previousAgent;
      }) || localAgents[0] || null;
      status = {
        checked: true,
        online: true,
        ai: !!ai.available && !!id,
        provider: id,
        providerName: (provider && provider.name) || id,
        localAgents: localAgents,
        localAgentId: selected ? selected.id : ""
      };
    } catch (err) {
      status = {
        checked: true, online: false, ai: false, provider: "", providerName: "",
        localAgents: [], localAgentId: ""
      };
    }
    renderAgents();
    renderStatus();
  }

  function friendlyError(err) {
    const message = String((err && err.message) || err || "");
    if (err && err.code === "forbidden") {
      return tr("页面会话已失效，请刷新后再试。", "The page session expired. Refresh and try again.");
    }
    if (err && (err.code === "no_agents" || err.code === "no_external_agents")) {
      return tr("当前没有可用的 Agent。先接入一个外部 Agent，或点“先看演示”。",
        "No agent is available. Connect an external agent or watch the demo.");
    }
    if (err && (err.code === "bad_description" || err.code === "bad_title")) {
      return tr("目标太短了，再具体一点：想完成什么、结果给谁用。",
        "The goal is too short. Say what to finish and who will use the result.");
    }
    if (/git|repository|repo/i.test(message)) {
      return tr("这个文件夹还不是 Git 仓库。请选一个已有仓库，或在终端运行 git init。",
        "This folder is not a Git repository. Choose an existing repo or run git init.");
    }
    if (/api key|missing key|not configured/i.test(message)) {
      return tr("模型还没有接好。点“接入 AI”完成后再开始。",
        "The model is not connected yet. Connect it first.");
    }
    if (/bridge|fetch|network|failed/i.test(message)) {
      return tr("本机服务没有响应。确认 Agent Office 的本机服务已启动后重试。",
        "The local service is not responding. Start it and try again.");
    }
    return message || tr("开始失败，请重试。", "Could not start. Try again.");
  }

  function openAI() {
    if (AO.aiSetup && typeof AO.aiSetup.open === "function") {
      AO.aiSetup.open();
      return;
    }
    if (AO.Onboarding && typeof AO.Onboarding.copyStart === "function") {
      AO.Onboarding.copyStart();
    }
  }

  function basename(path) {
    return String(path || "").replace(/\/+$/, "").split("/").filter(Boolean).pop() || "project";
  }

  async function startMission(goal) {
    const payload = {
      title: goal.replace(/\s+/g, " ").slice(0, 80),
      description: goal,
      acceptance: "目标完成，交付物可验证；关键风险有解决方案。",
      priority: "P1",
      autoRun: true,
      autoDiscuss: false,
      language: AO.lang === "en" ? "en" : "zh",
      providerId: status.provider,
      realOnly: !!(AO.DemoMode && !AO.DemoMode.enabled),
      memberIds: []
    };
    const result = await api("/missions", {
      method: "POST",
      headers: sessionHeaders({ "Idempotency-Key": "quickstart-" + Date.now().toString(36) }),
      body: JSON.stringify(payload)
    }, 30000);
    const mission = result.mission || {};
    hide({ seen: true, restore: false });
    toast(tr("任务已开始 · 团队正在执行", "Task started · the team is on it"));
    const app = window.AgentOfficeApp;
    const missions = app && app.renderer && app.renderer.missions;
    if (missions && mission.id) {
      try {
        await missions.open();
        await missions.selectMission(mission.id);
      } catch (err) {}
    }
    return mission;
  }

  async function startCode(goal, path) {
    const workspaceResult = await api("/code/workspaces", {
      method: "POST",
      body: JSON.stringify({ path: path, name: basename(path) })
    }, 20000);
    const workspace = workspaceResult.workspace || {};
    const agent = selectedAgent();
    const payload = {
      workspaceId: workspace.id,
      prompt: goal,
      executor: agent ? "cli" : "native",
      permission: "review",
      testCommand: ""
    };
    if (agent) payload.agentCmd = agent.command;
    else payload.providerId = status.provider;
    const runResult = await api("/code/runs", {
      method: "POST",
      body: JSON.stringify(payload)
    }, 30000);
    const run = runResult.run || {};
    rememberRecent(path);
    hide({ seen: true, restore: false });
    toast(tr("代码任务已开始 · 在独立 worktree 里执行", "Code task started · running in an isolated worktree"));
    if (params.get("workbench") !== "0" && run.id) {
      window.location.href = "workbench.html?run=" + encodeURIComponent(run.id);
      return run;
    }
    const app = window.AgentOfficeApp;
    const features = app && app.renderer && app.renderer.features;
    const code = features && features.code;
    if (code) {
      code.open();
      window.setTimeout(function () {
        try { code.openRun(run.id); } catch (err) {}
      }, 700);
    } else {
      toast(tr("运行已开始 · 打开星环大屏查看", "Run started · open Star Ring to watch"));
    }
    return run;
  }

  let picking = false;

  async function pickFolder() {
    if (busy || picking) return;
    const pathEl = files().path;
    const button = files().pick;
    picking = true;
    if (button) {
      button.disabled = true;
      button.textContent = tr("选择中…", "Choosing…");
    }
    showError("");
    try {
      const result = await api("/system/pick-folder", {
        method: "POST",
        body: "{}"
      }, 185000);
      if (result && result.path && pathEl) {
        pathEl.value = result.path;
        rememberRecent(result.path);
      }
    } catch (err) {
      if (err && err.code === "unsupported") {
        showError(tr("当前系统不支持原生选择，请手动粘贴项目文件夹路径。",
          "Native picking is unavailable here; paste the project folder path."));
      } else {
        showError(friendlyError(err));
      }
    } finally {
      picking = false;
      if (button) {
        button.disabled = false;
        button.textContent = tr("选择…", "Choose…");
      }
    }
  }

  async function start() {
    if (busy) return;
    showError("");
    const goalEl = files().goal;
    const pathEl = files().path;
    const goal = String(goalEl && goalEl.value || "").trim();
    const path = String(pathEl && pathEl.value || "").trim();
    if (goal.length < 8) {
      showError(tr("再多写一点，至少说清楚要完成什么。", "Add a little more detail about what to finish."));
      if (goalEl) goalEl.focus();
      return;
    }
    if (mode === "code" && !path) {
      showError(tr("请填写项目文件夹的完整路径。", "Enter the full path to the project folder."));
      if (pathEl) pathEl.focus();
      return;
    }
    if (!status.checked) {
      showError(tr("正在检查本机 AI，请稍等一秒。", "Checking local AI — one moment."));
      return;
    }
    if (!status.online) {
      openAI();
      return;
    }
    if (mode === "code" && !codeReady()) {
      openAI();
      return;
    }
    if (mode !== "code" && !status.ai) {
      openAI();
      return;
    }
    busy = true;
    updateStartLabel();
    try {
      if (mode === "code") await startCode(goal, path);
      else await startMission(goal);
    } catch (err) {
      showError(friendlyError(err));
    } finally {
      busy = false;
      updateStartLabel();
    }
  }

  function demo() {
    if (busy) return;
    hide({ seen: true });
    if (AO.DemoMode && typeof AO.DemoMode.setEnabled === "function") {
      AO.DemoMode.setEnabled(true, { silent: true });
    }
    const boss = document.getElementById("bossTaskInput");
    const goal = files().goal;
    if (boss && goal && String(goal.value || "").trim()) {
      boss.value = String(goal.value).trim().slice(0, 60);
      boss.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (boss) boss.focus();
    toast(tr("演示模式 · 在下方输入一句话派出第一个任务",
      "Demo mode · send your first task from the bar below"));
  }

  function cardFocusables() {
    const card = root.querySelector(".quickstart-card");
    if (!card) return [];
    return Array.from(card.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [href]'
    )).filter(function (el) { return el.offsetParent !== null; });
  }

  function onKeydown(event) {
    if (root.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      hide({ seen: true });
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      start();
      return;
    }
    if (event.key === "Tab") {
      const nodes = cardFocusables();
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  function onClick(event) {
    const close = event.target.closest("[data-qs-close]");
    if (close) {
      event.preventDefault();
      hide({ seen: true });
      return;
    }
    const tab = event.target.closest("[data-qs-mode]");
    if (tab) {
      setMode(tab.getAttribute("data-qs-mode"));
      return;
    }
    const example = event.target.closest("[data-qs-example]");
    if (example) {
      const goal = files().goal;
      if (goal) {
        goal.value = example.getAttribute("data-qs-example") || "";
        goal.focus();
      }
      return;
    }
    if (event.target.closest("[data-qs-pick]")) {
      pickFolder();
      return;
    }
    const recent = event.target.closest("[data-qs-recent]");
    if (recent) {
      const path = files().path;
      if (path) {
        path.value = recent.getAttribute("data-qs-recent") || "";
        path.focus();
      }
      return;
    }
    if (event.target.closest("[data-qs-start]")) {
      start();
      return;
    }
    if (event.target.closest("[data-qs-demo]")) {
      demo();
      return;
    }
    if (event.target.closest("[data-qs-ai]")) {
      openAI();
    }
  }

  function mount() {
    if (mounted) return;
    mounted = true;
    root.innerHTML =
      '<div class="quickstart-backdrop" data-qs-close></div>' +
      '<section class="quickstart-card" role="dialog" aria-modal="true" aria-labelledby="quickstartTitle">' +
        '<button type="button" class="quickstart-close" data-qs-close aria-label="关闭">×</button>' +
        '<div class="quickstart-brand"><img src="assets/brand/agent-office-mark.svg" alt="" width="26" height="26" />' +
          '<span>AGENT OFFICE</span><em>START</em></div>' +
        '<h2 id="quickstartTitle" data-qs-title></h2>' +
        '<p class="quickstart-sub" data-qs-sub></p>' +
        '<div class="quickstart-tabs" role="tablist">' +
          '<button type="button" role="tab" data-qs-mode="mission" aria-selected="true"></button>' +
          '<button type="button" role="tab" data-qs-mode="code" aria-selected="false"></button>' +
        '</div>' +
        '<label class="quickstart-field"><span data-qs-label></span>' +
          '<textarea id="quickstartGoal" rows="4" maxlength="4000"></textarea></label>' +
        '<div class="quickstart-examples" id="quickstartExamples"></div>' +
        '<div class="quickstart-code" id="quickstartCode" hidden>' +
          '<label class="quickstart-field"><span data-qs-path-label></span>' +
            '<div class="quickstart-path-row">' +
              '<input id="quickstartPath" type="text" autocomplete="off" spellcheck="false" />' +
              '<button type="button" class="quickstart-pick" data-qs-pick></button>' +
            '</div></label>' +
          '<div class="quickstart-recents" id="quickstartRecents" hidden></div>' +
          '<label class="quickstart-field quickstart-agent-field" id="quickstartAgentWrap" hidden>' +
            '<span data-qs-agent-label></span>' +
            '<select id="quickstartAgent"></select></label>' +
          '<p class="quickstart-hint" data-qs-code-hint></p>' +
        '</div>' +
        '<div class="quickstart-status" id="quickstartStatus" data-state="checking"></div>' +
        '<p class="quickstart-error" id="quickstartError" hidden></p>' +
        '<footer class="quickstart-actions">' +
          '<button type="button" class="quickstart-demo" data-qs-demo></button>' +
          '<button type="button" class="quickstart-start" data-qs-start></button>' +
        '</footer>' +
        '<p class="quickstart-foot" data-qs-foot></p>' +
      "</section>";
    root.addEventListener("click", onClick);
    root.addEventListener("keydown", onKeydown);
    root.addEventListener("change", function (event) {
      if (event.target && event.target.id === "quickstartAgent") {
        status.localAgentId = event.target.value;
        renderStatus();
      }
    });
    root.querySelectorAll("[data-qs-mode]").forEach(function (button) {
      button.classList.toggle("active", button.getAttribute("data-qs-mode") === mode);
    });
    applyLang();
    renderStatus();
  }

  function open() {
    mount();
    lastFocus = document.activeElement;
    root.hidden = false;
    root.setAttribute("aria-hidden", "false");
    document.body.classList.add("quickstart-open");
    const app = document.getElementById("app");
    if (app) app.inert = true;
    try { localStorage.setItem(GUIDE_KEY, "1"); } catch (err) {}
    showError("");
    applyLang();
    checkStatus();
    const goal = files().goal;
    if (goal) window.setTimeout(function () { goal.focus(); }, 60);
  }

  function hide(options) {
    const opts = options || {};
    root.hidden = true;
    root.setAttribute("aria-hidden", "true");
    document.body.classList.remove("quickstart-open");
    if (opts.seen !== false) {
      try { localStorage.setItem(SEEN_KEY, "1"); } catch (err) {}
    }
    const app = document.getElementById("app");
    if (app) app.inert = false;
    if (AO.syncAppInert) AO.syncAppInert();
    if (opts.restore !== false && lastFocus && lastFocus.isConnected) {
      try { lastFocus.focus({ preventScroll: true }); } catch (err) {}
    }
  }

  function shouldAutoOpen() {
    if (params.get("simple") === "1") return true;
    if (params.get("simple") === "0") return false;
    if (params.get("intro") === "0" || params.get("e2e") === "1" ||
        params.has("ticks") || params.get("noStream") === "1") return false;
    for (let i = 0; i < DEEP_LINKS.length; i += 1) {
      if (params.has(DEEP_LINKS[i])) return false;
    }
    try { return localStorage.getItem(SEEN_KEY) !== "1"; } catch (err) { return false; }
  }

  document.addEventListener("agent-office:lang", function () {
    if (mounted) applyLang();
  });
  document.addEventListener("agent-office:ai-ready", function () {
    if (!root.hidden) checkStatus();
  });

  const trigger = document.getElementById("quickStartBtn");
  if (trigger) {
    trigger.addEventListener("click", function () { open(); });
  }

  AO.QuickStart = {
    open: open,
    close: hide,
    refresh: checkStatus,
    mode: function () { return mode; }
  };

  if (shouldAutoOpen()) {
    window.setTimeout(open, 900);
  }
})();

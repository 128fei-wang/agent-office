(function () {
  "use strict";

  const AO = window.AgentOffice;
  const TAU = Math.PI * 2;
  const params = new URLSearchParams(location.search);
  const E2E = params.get("e2e") === "1";
  const STILL = params.get("still") === "1";
  const FORCE_DEMO = params.get("demo") === "1" || E2E;
  const FORCE_LIVE = params.get("live") === "1";
  const INITIAL_MISSION = params.get("mission") || "";
  const INITIAL_SELECT = params.get("select") || "";
  const REDUCED = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const canvas = document.getElementById("starCanvas");
  const ctx = canvas && canvas.getContext("2d");
  const $ = function (id) { return document.getElementById(id); };

  const COLORS = {
    teal: "#6fcbbd", amber: "#e6b86c", pink: "#b99aa6", purple: "#8aa9c9",
    green: "#7fd0bd", red: "#e07a7a", ice: "#e8f6ff", muted: "#7695a8", steel: "#8fb4c8"
  };
  const STATE_COLORS = {
    done: COLORS.teal, running: COLORS.green, review: COLORS.amber,
    blocked: COLORS.red, queued: "#61758a", standby: "#8ba0b5"
  };
  // One web geometry drives both the silk and its traffic, so the flow never
  // drifts off the strands when the density is tuned.
  const WEB = { spokes: 12, rings: 4 };
  const CSS_VARS = getComputedStyle(document.documentElement);
  const FONT_MONO = CSS_VARS.getPropertyValue("--mono").trim() || "monospace";
  const FONT_UI = CSS_VARS.getPropertyValue("--ui").trim() || "sans-serif";

  const S = {
    W: 0, H: 0, dpr: 1, cx: 0, cy: 0, R: 1, tilt: 0.46,
    model: null, mode: "demo", wantMode: FORCE_LIVE ? "live" : "auto",
    selectedAgent: "", selectedTask: "", selectedMission: "", agentLabel: false,
    selectedCode: "", selectedApproval: "", selectedArtifact: "",
    hover: null, paused: false, reduced: REDUCED, e2e: E2E,
    startedAt: performance.now(), lastFrame: 0, rot: 0, autoRot: 0.00034,
    camera: { yaw: 0, pitch: 0.5, zoom: 1, targetZoom: 1 },
    drag: null, dragged: false, pointer: { x: 0, y: 0 },
    parallax: { x: 0, y: 0 }, breath: 1, flowScale: 1,
    agentPos: {}, taskPos: {}, gatePos: {}, outerPos: {}, missionPos: {},
    codePos: {}, codeList: [], codeLinks: [],
    approvalPos: {}, approvalList: [], artifactPos: {}, artifactList: [],
    agentList: [], taskList: [], linkList: [], pulseList: [],
    stars: [], dust: [], shoots: [], coreParticles: [],
    crawlers: [], streamList: [], orbitFlow: [], flowCount: 0, flares: [], bokeh: [],
    deliverySpiders: [], deliveryBursts: [], deliveryRoutes: [], deliveryStats: { routes: 0, progress: 0 },
    octoArms: {},
    mist: [], glints: [], bloom: null, bloomCtx: null, bloomBlur: null,
    bloomBlurCtx: null, bloomWide: null, bloomWideCtx: null, canBlur: true,
    bg: null, bgCtx: null, raf: 0, hudAt: 0, tickerAt: 0, loadToken: 0,
    toastTimer: 0, tooltipEl: null, statusLine: "", frame: 0, acting: false,
    workspaceList: [], launchBusy: false,
    selectedApprovals: new Set(), bulkBusy: false
  };

  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, Number(n) || 0)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function rgba(hex, alpha) {
    const h = String(hex || "#55d6c2").replace("#", "");
    const full = h.length === 3 ? h.split("").map(function (c) { return c + c; }).join("") : h;
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return "rgba(85,214,194," + alpha + ")";
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + "," + alpha + ")";
  }
  // Identity colors stay in the HUD dots; the body of every octopus is pulled
  // toward instrument steel so six agents read as one crew, not six hues.
  function calmColor(hex, amount) {
    const h = String(hex || "#55d6c2").replace("#", "");
    const full = h.length === 3 ? h.split("").map(function (c) { return c + c; }).join("") : h;
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return COLORS.steel;
    const mix = amount == null ? 0.62 : amount;
    const r = Math.round(((n >> 16) & 255) * (1 - mix) + 143 * mix);
    const g = Math.round(((n >> 8) & 255) * (1 - mix) + 180 * mix);
    const b = Math.round((n & 255) * (1 - mix) + 200 * mix);
    return "#" + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  }
  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function short(value, n) {
    const s = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, Math.max(1, n - 1)) + "…" : s;
  }
  function fmtTokens(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return (n / 1000000).toFixed(2) + "M";
    if (n >= 1000) return (n / 1000).toFixed(1) + "k";
    return String(Math.round(n));
  }
  function fmtCost(n, currency) {
    n = Number(n) || 0;
    if (!n) return "—";
    const symbol = currency === "CNY" ? "¥" : "$";
    return symbol + n.toFixed(n < 0.01 ? 4 : 3);
  }
  function fmtClock(value) {
    const d = value ? new Date(value) : new Date();
    if (Number.isNaN(d.getTime())) return "--:--";
    return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  }
  function hash(str) {
    return (AO.StarRingModel && AO.StarRingModel.hash) ? AO.StarRingModel.hash(str) : String(str).length;
  }
  function rand(seed) {
    const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  }
  function stateColor(status) { return STATE_COLORS[status] || COLORS.muted; }

  function showToast(text) {
    const el = $("starToast");
    if (!el) return;
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2600);
  }

  function setLoader(done, text) {
    const el = $("starLoader");
    if (!el) return;
    if (text) el.querySelector("span").textContent = text;
    el.classList.toggle("done", !!done);
    // Headless still/E2E screenshots can capture the fade transition mid-way.
    // These modes are explicitly static, so remove the loader immediately.
    if (done && (STILL || E2E || S.reduced)) el.style.display = "none";
  }

  function bridgeBase() {
    const requested = params.get("bridge") || "";
    if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/.test(requested)) {
      return requested.replace(/\/+$/, "");
    }
    try {
      return String(localStorage.getItem("agent-office.bridge-url") || "http://127.0.0.1:8787").replace(/\/+$/, "");
    } catch (e) { return "http://127.0.0.1:8787"; }
  }

  async function json(path, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeoutMs || 4500);
    const headers = {};
    if (window.AGENT_OFFICE_SESSION) {
      headers["X-Agent-Office-Session"] = window.AGENT_OFFICE_SESSION;
    }
    try {
      const res = await fetch(bridgeBase() + path, {
        cache: "no-store", signal: controller.signal, headers: headers
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function postJson(path, body, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeoutMs || 12000);
    const headers = { "Content-Type": "application/json" };
    if (window.AGENT_OFFICE_SESSION) {
      headers["X-Agent-Office-Session"] = window.AGENT_OFFICE_SESSION;
    }
    try {
      const res = await fetch(bridgeBase() + path, {
        method: "POST", cache: "no-store", signal: controller.signal,
        headers: headers, body: JSON.stringify(body || {})
      });
      let data = {};
      try { data = await res.json(); } catch (e) {}
      if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadCodeRuns(missionId) {
    const workspaces = await json("/code/workspaces", 5000);
    S.workspaceList = workspaces.workspaces || [];
    const rows = [];
    await Promise.all((workspaces.workspaces || []).slice(0, 6).map(async function (workspace) {
      try {
        const data = await json("/code/runs?workspaceId=" +
          encodeURIComponent(workspace.id), 4000);
        (data.runs || []).forEach(function (run) {
          if (run.missionId === missionId ||
              (!run.missionId && ["starting", "queued", "running", "waiting_approval"].indexOf(run.status) >= 0)) {
            rows.push(run);
          }
        });
      } catch (e) {}
    }));
    const activeRank = { running: 0, waiting_approval: 1, starting: 2, queued: 3, failed: 4, done: 5 };
    rows.sort(function (a, b) {
      return (activeRank[a.status] == null ? 9 : activeRank[a.status]) -
        (activeRank[b.status] == null ? 9 : activeRank[b.status]) ||
        String(b.startedAt || b.createdAt || "").localeCompare(String(a.startedAt || a.createdAt || ""));
    });
    return Promise.all(rows.slice(0, 6).map(async function (run) {
      try {
        const data = await json("/code/runs/" + encodeURIComponent(run.id), 4000);
        return data.run || run;
      } catch (e) { return run; }
    }));
  }

  async function loadLive(missionId) {
    const overview = await json("/missions/overview", 5000);
    const missions = overview.missions || [];
    if (!missions.length) throw new Error("no missions");
    let chosen = missionId ? missions.find(function (m) { return m.id === missionId; }) : null;
    if (!chosen) chosen = AO.StarRingModel.pickMission(missions);
    if (!chosen) throw new Error("no mission");
    let detail = null;
    try {
      const res = await json("/missions/" + encodeURIComponent(chosen.id), 5000);
      detail = res && res.mission ? res : { mission: res };
    } catch (e) { detail = null; }
    let codeRuns = [];
    try { codeRuns = await loadCodeRuns(chosen.id); } catch (e) { codeRuns = []; }
    return AO.StarRingModel.normalizeLive(overview, detail, {
      missionId: chosen.id, codeRuns: codeRuns
    });
  }

  function applyModel(model, options) {
    options = options || {};
    const previousAgent = S.selectedAgent;
    const previousTask = S.selectedTask;
    S.model = model;
    S.mode = model.mode;
    S.selectedMission = model.mission.id;
    if (!S.selectedAgent || !model.agents.some(function (a) { return a.id === S.selectedAgent; })) {
      S.selectedAgent = (model.agents.find(function (a) {
        return ["running", "review", "blocked"].indexOf(a.status) >= 0;
      }) || model.agents[0] || {}).id || "";
      // Auto-focus fills SYNAPSE DETAIL, but does not stamp a label across the
      // ring. The label appears once the viewer actually picks an agent.
      S.agentLabel = false;
    }
    if (previousTask && !model.tasks.some(function (t) { return t.id === previousTask; })) S.selectedTask = "";
    if (S.selectedCode && !(model.codeRuns || []).some(function (r) { return r.id === S.selectedCode; })) S.selectedCode = "";
    if (S.selectedApproval && !(model.approvals || []).some(function (a) { return a.id === S.selectedApproval; })) S.selectedApproval = "";
    if (S.selectedArtifact && !(model.artifacts || []).some(function (a) { return a.id === S.selectedArtifact; })) S.selectedArtifact = "";
    if (options.keepSelection && previousAgent) S.selectedAgent = previousAgent;
    buildScene();
    renderHud();
    updateSource();
    setLoader(true);
    const loader = $("starLoader");
    if (loader) loader.classList.add("done");
  }

  function updateSource() {
    const el = $("starSource");
    if (!el) return;
    const live = S.mode === "live";
    el.dataset.mode = live ? "live" : "demo";
    el.querySelector("b").textContent = live ? "LIVE ORBIT" : "DEMO ORBIT";
    const sync = $("starSync");
    if (sync) sync.textContent = live ? "SYNC " + fmtClock() : "SYNC DEMO";
    const btn = $("starDemoBtn");
    if (btn) {
      btn.title = live ? "切换到演示轨道" : "接入实时任务轨道";
      btn.setAttribute("aria-label", live ? "切换到演示轨道" : "接入实时任务轨道");
      btn.textContent = live ? "◌" : "◉";
    }
    const launch = $("starLaunchBtn");
    if (launch) {
      launch.disabled = !live;
      launch.title = live ? "启动一个新的 code run" : "LIVE ORBIT required";
    }
  }

  function renderGateQueue() {
    const m = S.model;
    if (!m) return;
    const approvals = (m.approvals || []).filter(function (approval) {
      return approval.status === "review";
    });
    const gatesEl = $("opsGates");
    if (gatesEl) gatesEl.textContent = String(approvals.length).padStart(2, "0");
    const demo = S.mode !== "live";
    const bulkable = approvals.filter(function (approval) { return approval.type !== "decision"; });
    const pendingIds = new Set(approvals.map(function (approval) { return approval.id; }));
    S.selectedApprovals.forEach(function (id) {
      if (!pendingIds.has(id)) S.selectedApprovals.delete(id);
    });
    const gateQueue = $("starGateQueue");
    if (gateQueue) {
      gateQueue.innerHTML = approvals.length ? approvals.slice(0, 6).map(function (approval) {
        const meta = [
          String(approval.type || "gate").toUpperCase(),
          approval.amount ? approval.currency + " " + approval.amount : approval.taskTitle
        ].filter(Boolean).join(" · ");
        const canPick = approval.type !== "decision";
        const checked = S.selectedApprovals.has(approval.id);
        return '<div class="star-gate-queue-row" data-star-approval="' + esc(approval.id) +
          '" role="button" tabindex="0" title="' + esc(approval.title + " · " + meta) + '">' +
          '<span class="star-gate-pick">' + (canPick ?
            '<input type="checkbox" data-star-approval-select="' + esc(approval.id) + '"' +
            (checked ? " checked" : "") + (demo ? " disabled" : "") + ' aria-label="选择审批" />' : "") +
          '</span><i></i><span class="star-gate-queue-copy"><b>' + esc(short(approval.title, 26)) +
          '</b><em>' + esc(short(meta, 34)) + '</em></span><strong>' +
          (canPick ? "WAIT" : "DECIDE") + '</strong></div>';
      }).join("") : '<div class="star-gate-empty">NO PENDING GATE</div>';
    }
    const bulkBar = $("starBulkBar");
    if (bulkBar) {
      if (bulkable.length > 1) {
        const selected = bulkable.filter(function (approval) {
          return S.selectedApprovals.has(approval.id);
        }).length;
        bulkBar.hidden = false;
        bulkBar.innerHTML = '<label class="star-bulk-all"><input type="checkbox" id="starBulkAll"' +
          (selected === bulkable.length ? " checked" : "") + (demo ? " disabled" : "") +
          ' /> ALL</label><span class="star-bulk-count">' + selected + ' SELECTED</span>' +
          '<button type="button" class="star-action-btn" data-star-bulk="approved"' +
          (selected && !demo ? "" : " disabled") + '>APPROVE</button>' +
          '<button type="button" class="star-action-btn danger" data-star-bulk="rejected"' +
          (selected && !demo ? "" : " disabled") + '>REJECT</button>' +
          (approvals.some(function (approval) { return approval.type === "decision"; }) ?
            '<em>DECISION 审批需单独处理</em>' : "") +
          (demo ? '<em>DEMO ORBIT · 只读演示</em>' : "");
        const all = $("starBulkAll");
        if (all) all.indeterminate = selected > 0 && selected < bulkable.length;
      } else {
        bulkBar.hidden = true;
        bulkBar.innerHTML = "";
      }
    }
  }

  function renderHud() {
    const m = S.model;
    if (!m) return;
    const stats = m.stats || {};
    const mission = m.mission || {};
    const set = function (id, value) { const el = $(id); if (el) el.textContent = value; };
    set("starMissionId", String(mission.id || "—").replace(/^msn-/, "MSN ").toUpperCase());
    set("starMissionTitle", mission.title || "UNTITLED MISSION");
    const courierCount = (S.deliverySpiders || []).length;
    const codeRuns = m.codeRuns || [];
    const approvals = (m.approvals || []).filter(function (a) { return a.status === "review"; });
    set("starMissionSub", (m.mode === "live" ? "实时任务轨道" : "演示任务轨道") +
      " · " + (mission.description ? short(mission.description, 32) : "章鱼 Agent · 蜘蛛快递 · 神经网络") +
      " · CODE " + codeRuns.length + " · REVIEW " + approvals.length + " · 蛛丝快递 " + courierCount + " 条");
    set("kpiAgents", String(stats.agents || 0).padStart(2, "0"));
    set("kpiAgentsSub", (stats.activeAgents || 0) + " ACTIVE");
    set("kpiTasks", String(stats.tasks || 0).padStart(2, "0"));
    set("kpiTasksSub", (stats.done || 0) + " DELIVERED");
    set("kpiLinks", String(stats.links || 0).padStart(2, "0"));
    set("kpiLinksSub", String(S.flowCount || stats.links || 0) + " PKT FLOW");
    set("kpiProgress", (stats.completion || 0) + "%");
    set("kpiProgressSub", (stats.review || 0) + " REVIEW · " + (stats.blocked || 0) + " BLOCKED");
    set("starTokens", "TOKENS " + fmtTokens(stats.tokens || 0));
    set("starCost", "COST " + fmtCost(stats.cost || 0, stats.currency || "USD"));
    const bar = $("starProgressBar");
    if (bar) bar.style.width = clamp(stats.completion || 0, 0, 100) + "%";
    const mobileKpis = $("starMobileKpis");
    if (mobileKpis) {
      mobileKpis.innerHTML = '<span><b>' + String(stats.agents || 0).padStart(2, "0") + '</b> CREW</span>' +
        '<span><b>' + String(stats.tasks || 0).padStart(2, "0") + '</b> TASKS</span>' +
        '<span><b>' + (stats.completion || 0) + '%</b> ORBIT</span>' +
        '<span><b>' + codeRuns.length + '</b> CODE</span>' +
        '<span><b>' + approvals.length + '</b> REVIEW</span>';
    }
    set("opsCode", String(codeRuns.length).padStart(2, "0"));
    set("opsReview", String(codeRuns.filter(function (r) {
      return r.status === "review";
    }).length + approvals.length).padStart(2, "0"));
    set("opsComments", String(codeRuns.reduce(function (n, r) {
      return n + (r.comments || 0);
    }, 0)).padStart(2, "0"));
    set("opsCargo", String((m.cargo && m.cargo.files) || stats.cargoFiles || 0));
    renderGateQueue();
    const opsNote = $("starOpsNote");
    if (opsNote) {
      const cargo = m.cargo || {};
      opsNote.innerHTML = "CODE <b>" + codeRuns.length + "</b> · SHIPPED <b>" +
        codeRuns.filter(function (r) { return r.status === "done"; }).length + "</b> · CHECKPOINT <b>" +
        codeRuns.filter(function (r) { return r.checkpoint; }).length + "</b> · CARGO <b>" +
        (cargo.files || (m.artifacts || []).length) + "</b> · VERIFY <b>" +
        (cargo.passed || 0) + "</b>/<b>" + (cargo.failed || 0) + "</b>";
    }
    const codeList = $("starCodeList");
    if (codeList) {
      const liveCode = codeRuns.filter(function (run) { return run.status !== "done"; });
      if (!liveCode.length) {
        codeList.innerHTML = '<div class="star-code-empty">NO ACTIVE DOCK // 工程舱待命</div>';
      } else {
        codeList.innerHTML = liveCode.map(function (run) {
          return '<button type="button" class="star-code-row' +
            (run.id === S.selectedCode ? " active" : "") + '" data-star-code="' + esc(run.id) +
            '" style="--c:' + esc(run.color) + '"><i></i><span class="star-code-copy"><b>' +
            esc(short(run.branch, 20)) + '</b><span>' + esc(short(run.taskTitle || run.agentName || "code ops", 22)) +
            ' · ' + run.diffFiles + 'F · ' + (run.comments || 0) + 'C' +
            (run.checkpoint ? ' · ◇' : '') + '</span></span><span class="star-code-state">' +
            esc(run.statusLabel) + '</span></button>';
        }).join("");
      }
    }

    const list = $("starMissionList");
    if (list) {
      list.innerHTML = (m.missions || []).map(function (row) {
        const active = row.id === S.selectedMission || (m.mode === "demo" && S.selectedMission === mission.id && row.id === mission.id);
        return '<button type="button" class="star-orbit-row' + (active ? " active" : "") + '" data-mission-id="' + esc(row.id) + '">' +
          '<i style="color:' + esc(row.color || stateColor(row.status)) + '"></i>' +
          '<span class="star-orbit-name"><b>' + esc(short(row.title, 24)) + '</b><span>' + esc(row.id === mission.id ? "CURRENT ORBIT" : (row.statusLabel || row.status || "ORBIT")) + '</span></span>' +
          '<span class="star-orbit-pct">' + Math.round(row.progress || 0) + '%</span>' +
          '<span class="star-orbit-bar" style="color:' + esc(row.color || stateColor(row.status)) + '"><i style="width:' + clamp(row.progress || 0, 0, 100) + '%"></i></span>' +
          '</button>';
      }).join("");
    }

    const gateMini = $("starGateMini");
    if (gateMini) {
      gateMini.innerHTML = (m.gates || []).map(function (g) {
        const status = g.status || "queued";
        return '<span class="star-gate-mini-item ' + esc(status) + '" title="' +
          esc(g.label + " · " + String(status).toUpperCase()) + '"><i></i>' +
          esc(String(g.label || "").slice(0, 4)) + '</span>';
      }).join("");
    }

    const arms = $("anatomyArms");
    if (arms) arms.textContent = String((m.agents || []).length * 8);
    const silk = $("anatomySilk");
    if (silk) silk.textContent = String((S.deliverySpiders || []).length || (m.links || []).filter(function (l) { return l.kind === "task" || l.kind === "dependency"; }).length);
    const neural = $("anatomyNeural");
    if (neural) neural.textContent = String((m.links || []).filter(function (l) { return l.kind === "neural"; }).length);
    const note = document.querySelector(".star-anatomy-note");
    if (note && S.deliveryStats) {
      note.innerHTML = "八爪章鱼是 Agent；蜘蛛背着交付物沿蛛丝爬向下一个 Agent。当前 <b>" +
        (S.deliveryStats.routes || 0) + "</b> 条快递路线 · 体型 <b>" +
        Number(S.deliveryStats.growth || 0).toFixed(1) + "×</b> · 速度 <b>" +
        (Number(S.deliveryStats.speed || 0.07) / 0.07).toFixed(1) + "×</b>";
    }

    const crew = $("starCrewList");
    if (crew) {
      crew.innerHTML = (m.agents || []).map(function (a) {
        const selected = a.id === S.selectedAgent;
        return '<button type="button" class="star-crew-row' + (selected ? " selected" : "") + '" data-star-agent="' + esc(a.id) + '" style="--c:' + esc(a.color) + '">' +
          '<span class="star-crew-avatar">' + esc(a.initials) + '</span>' +
          '<span class="star-crew-copy"><b>' + esc(a.name) + '</b><span>' + esc(a.roleLabel) + ' · ' + esc(a.source || "local") + '</span></span>' +
          '<span class="star-crew-state"><b>' + esc(a.statusLabel || String(a.status).toUpperCase()) + '</b><i><em style="width:' + clamp(a.progress || 0, 0, 100) + '%"></em></i></span>' +
          '</button>';
      }).join("");
    }

    renderSelected();
    const feed = $("starFeed");
    if (feed) {
      if (!(m.events || []).length) {
        feed.innerHTML = '<div class="star-feed-row"><span class="star-feed-time">--:--</span><span class="star-feed-copy"><b>NO SIGNAL YET</b><span>轨道已同步，等待第一条作业信号</span></span></div>';
      } else {
        feed.innerHTML = (m.events || []).slice(0, 6).map(function (e) {
          return '<div class="star-feed-row"><span class="star-feed-time">' + esc(fmtClock(e.at)) + '</span>' +
            '<span class="star-feed-copy"><b>' + esc(short(e.title, 44)) + '</b><span><em>' + esc(e.actorName || "CORE") + '</em> · ' + esc(short(e.detail || "", 36)) + '</span></span></div>';
        }).join("");
      }
    }
    if (m.events && m.events.length) updateTicker(m.events[0]);
    const now = new Date();
    set("starClock", now.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }));
    updateSource();
  }

  function codeActions(run) {
    const live = S.mode === "live";
    const disabled = live ? "" : ' disabled title="LIVE ORBIT required"';
    const parts = [];
    if (run.status === "running" || run.status === "queued") {
      parts.push('<button type="button" class="star-action-btn danger" data-star-action="stop" ' +
        'data-star-action-id="' + esc(run.id) + '"' + disabled + '>STOP RUN</button>');
    }
    if (run.status === "review" || run.status === "blocked") {
      parts.push('<input class="star-action-input" id="starActionFeedback" type="text" maxlength="240" ' +
        'placeholder="反馈（可选；留空沿用原任务）"' + (live ? "" : " disabled") + ' />');
      parts.push('<button type="button" class="star-action-btn" data-star-action="continue" ' +
        'data-star-action-id="' + esc(run.id) + '"' + disabled + '>CONTINUE</button>');
    }
    if (run.status === "review") {
      parts.push('<button type="button" class="star-action-btn" data-star-action="commit" ' +
        'data-star-action-id="' + esc(run.id) + '"' + disabled + '>APPROVE &amp; COMMIT</button>');
    }
    if (run.status === "done" && run.committedAt && !run.pushedAt) {
      parts.push('<button type="button" class="star-action-btn" data-star-action="push" ' +
        'data-star-action-id="' + esc(run.id) + '"' + disabled + '>PUSH BRANCH</button>');
    }
    if (run.status === "done" && run.pushedAt && !run.prUrl) {
      parts.push('<button type="button" class="star-action-btn" data-star-action="pr" ' +
        'data-star-action-id="' + esc(run.id) + '"' + disabled + '>OPEN PR</button>');
    }
    if (run.prUrl && /^https:\/\//.test(run.prUrl)) {
      parts.push('<a class="star-action-link" href="' + esc(run.prUrl) +
        '" target="_blank" rel="noopener">OPEN PR ↗</a>');
    }
    if (!parts.length) return "";
    return '<div class="star-actions">' + parts.join("") +
      (live ? "" : '<div class="star-action-note">DEMO ORBIT · 只读演示；LIVE 后可直接停止 / 继续 / 合并</div>') +
      '</div>';
  }

  function approvalActions(approval) {
    if (approval.status !== "review") return "";
    const live = S.mode === "live";
    const options = approval.type === "decision" && (approval.optionItems || []).length ?
      '<select class="star-action-select" id="starApprovalOption" aria-label="审批选项"' +
      (live ? "" : " disabled") + '>' +
      approval.optionItems.map(function (option) {
        return '<option value="' + esc(option.id) + '">' + esc(short(option.label, 42)) + '</option>';
      }).join("") + '</select>' : "";
    return '<div class="star-actions">' + options +
      '<input class="star-action-input" id="starActionNote" type="text" maxlength="160" ' +
      'placeholder="备注（可选）"' + (live ? "" : " disabled") + ' />' +
      '<button type="button" class="star-action-btn" data-star-action="approve" data-star-action-id="' +
      esc(approval.id) + '"' + (live ? "" : ' disabled title="LIVE ORBIT required"') +
      '>APPROVE</button>' +
      '<button type="button" class="star-action-btn danger" data-star-action="reject" data-star-action-id="' +
      esc(approval.id) + '"' + (live ? "" : ' disabled title="LIVE ORBIT required"') +
      '>REJECT</button>' +
      (live ? "" : '<div class="star-action-note">DEMO ORBIT · 只读演示；LIVE 后可直接审批</div>') +
      '</div>';
  }

  function renderSelected() {
    const el = $("starSelected");
    if (!el) return;
    const m = S.model;
    if (!m) return;
    const codeRun = (m.codeRuns || []).find(function (r) { return r.id === S.selectedCode; });
    if (codeRun) {
      el.innerHTML = '<div class="star-selected-head">' +
        '<div class="star-selected-orb" style="--c:' + esc(codeRun.color) + '">&lt;/&gt;</div>' +
        '<div><h3>' + esc(short(codeRun.branch || codeRun.title, 34)) + '</h3><p>CODE ' +
        esc(codeRun.statusLabel) + ' · ' + esc(codeRun.taskTitle || codeRun.agentName || "UNLINKED") +
        '</p></div></div>' +
        '<div class="star-selected-meta"><span>FILES <b>' + codeRun.diffFiles +
        '</b></span><span>DIFF <b class="star-add">+' + codeRun.add + '</b> / <b class="star-del">-' +
        codeRun.del + '</b></span><span>COMMENTS <b>' + codeRun.comments + '</b></span><span>CHECKPOINT <b>' +
        (codeRun.checkpoint ? "YES" : "—") + '</b></span></div>' +
        '<div class="star-selected-tasks">' +
        (codeRun.testCommand ? '<div class="star-selected-task"><i style="background:' +
          esc(codeRun.testStatus === "failed" ? COLORS.red : COLORS.green) + '"></i>TEST ' +
          esc(codeRun.testStatus.toUpperCase()) + ' · ' + esc(short(codeRun.testCommand, 34)) + '</div>' : "") +
        (codeRun.commentList || []).slice(0, 3).map(function (comment) {
          return '<div class="star-selected-comment"><b>' + esc(comment.file) + ':' + comment.line +
            '</b><span>' + esc(short(comment.body, 78)) + '</span></div>';
        }).join("") +
        (codeRun.committedAt ? '<div class="star-selected-task"><i style="background:' +
          (codeRun.prUrl || codeRun.pushedAt ? COLORS.green : COLORS.amber) + '"></i>' +
          (codeRun.prUrl ? 'PR OPEN · ' + esc(short(codeRun.prUrl, 34)) :
            codeRun.pushedAt ? 'PUSHED · ' + esc(short(codeRun.pushedBranch || "origin", 22)) + ' · PR READY' :
              'COMMITTED · ' + esc(short(codeRun.mergeCommit || "merge", 12)) + ' · NOT PUSHED') + '</div>' : "") +
        (codeRun.failReason || codeRun.reviewReason ? '<div class="star-selected-task"><i style="background:' +
          COLORS.amber + '"></i>' + esc(short(codeRun.failReason || codeRun.reviewReason, 80)) + '</div>' : "") +
        '</div>' + codeActions(codeRun);
      return;
    }
    const approval = (m.approvals || []).find(function (a) { return a.id === S.selectedApproval; });
    if (approval) {
      el.innerHTML = '<div class="star-selected-head">' +
        '<div class="star-selected-orb" style="--c:' + esc(approval.color) + '">◇</div>' +
        '<div><h3>' + esc(short(approval.title, 32)) + '</h3><p>APPROVAL · ' +
        esc(String(approval.type || "").toUpperCase()) + ' · ' + esc(approval.statusLabel) + '</p></div></div>' +
        '<div class="star-selected-meta"><span>TASK <b>' + esc(short(approval.taskTitle || "—", 22)) +
        '</b></span><span>OPTIONS <b>' + approval.optionCount + '</b></span>' +
        (approval.amount ? '<span>AMOUNT <b>' + esc(approval.currency) + " " + approval.amount + '</b></span>' : "") +
        '</div><div class="star-selected-tasks">' +
        (approval.options || []).slice(0, 3).map(function (option) {
          return '<div class="star-selected-task"><i style="background:' + esc(approval.color) + '"></i>' +
            esc(short(option, 58)) + '</div>';
        }).join("") +
        '<div class="star-selected-comment"><span>' + esc(short(approval.description || "等待老板审批", 120)) +
        '</span></div></div>' + approvalActions(approval);
      return;
    }
    const artifact = (m.artifacts || []).find(function (a) { return a.id === S.selectedArtifact; });
    if (artifact) {
      el.innerHTML = '<div class="star-selected-head">' +
        '<div class="star-selected-orb" style="--c:' + esc(artifact.color) + '">▧</div>' +
        '<div><h3>' + esc(short(artifact.name, 32)) + '</h3><p>' + esc(artifact.kindLabel) +
        ' · ' + esc(artifact.mime || "FILE") + '</p></div></div>' +
        '<div class="star-selected-meta"><span>SIZE <b>' + artifact.size + ' B</b></span>' +
        '<span>TASK <b>' + esc(short(artifact.taskTitle || "—", 22)) + '</b></span>' +
        '<span>AT <b>' + esc(fmtClock(artifact.createdAt)) + '</b></span></div>' +
        '<div class="star-selected-tasks"><div class="star-selected-task"><i style="background:' +
        esc(artifact.color) + '"></i>DELIVERY CARGO · 已归档到 mission 证据链</div></div>';
      return;
    }
    let agent = m.agents.find(function (a) { return a.id === S.selectedAgent; });
    const task = m.tasks.find(function (t) { return t.id === S.selectedTask; });
    if (task && !agent) agent = null;
    if (task) {
      el.innerHTML = '<div class="star-selected-head">' +
        '<div class="star-selected-orb" style="--c:' + esc(task.color) + '">' + (task.status === "done" ? "✓" : task.status === "blocked" ? "!" : "◈") + '</div>' +
        '<div><h3>' + esc(short(task.title, 34)) + '</h3><p>' + esc(task.statusLabel) + ' · ' + esc(task.agentName || "UNASSIGNED") + '</p></div></div>' +
        '<div class="star-selected-meta"><span>PROGRESS <b>' + Math.round(task.progress) + '%</b></span><span>PRIORITY <b>' + esc(task.priorityLabel) + '</b></span><span>NODE <b>' + esc(String(task.id).slice(-6).toUpperCase()) + '</b></span></div>' +
        '<div class="star-selected-tasks"><div class="star-selected-task"><i style="background:' + esc(task.color) + '"></i>' + esc(short(task.title, 46)) + '</div>' +
        (task.deps && task.deps.length ? '<div class="star-selected-task"><i style="background:' + COLORS.amber + '"></i>depends on ' + esc(task.deps.map(function (d) { return String(d).slice(-6); }).join(" · ")) + '</div>' : '') + '</div>';
      return;
    }
    if (!agent) {
      el.innerHTML = '<div class="star-selected-empty">点击轨道上的章鱼 / 蜘蛛节点，查看它的任务、触手与神经连接。</div>';
      return;
    }
    const tasks = m.tasks.filter(function (t) { return t.agentId === agent.id; });
    el.innerHTML = '<div class="star-selected-head">' +
      '<div class="star-selected-orb" style="--c:' + esc(agent.color) + '">' + esc(agent.initials) + '</div>' +
      '<div><h3>' + esc(agent.name) + '</h3><p>' + esc(agent.roleLabel) + ' · ' + esc(agent.statusLabel) + '</p></div></div>' +
      '<div class="star-selected-meta"><span>TASKS <b>' + agent.doneCount + '/' + agent.taskCount + '</b></span><span>PROGRESS <b>' + Math.round(agent.progress) + '%</b></span><span>LINKS <b>' + m.links.filter(function (l) { return l.a === agent.id || l.b === agent.id; }).length + '</b></span></div>' +
      '<div class="star-selected-tasks">' + (tasks.length ? tasks.slice(0, 3).map(function (t) {
        return '<div class="star-selected-task"><i style="background:' + esc(t.color) + '"></i>' + esc(short(t.title, 40)) + '</div>';
      }).join("") : '<div class="star-selected-empty">待命巡检 · 暂无挂载任务</div>') + '</div>';
  }

  function updateTicker(event) {
    const el = $("starTicker");
    if (!el || !event) return;
    el.innerHTML = '<b>' + esc(event.actorName || "CORE") + '</b> // ' + esc(short(event.title, 100));
    S.statusLine = event.title;
  }

  function clearEntitySelection() {
    S.selectedCode = "";
    S.selectedApproval = "";
    S.selectedArtifact = "";
    document.querySelectorAll("[data-star-code]").forEach(function (row) {
      row.classList.remove("active");
    });
  }

  function selectAgent(id) {
    S.selectedAgent = id;
    S.agentLabel = true;
    S.selectedTask = "";
    clearEntitySelection();
    renderSelected();
    const rows = document.querySelectorAll("[data-star-agent]");
    rows.forEach(function (row) { row.classList.toggle("selected", row.getAttribute("data-star-agent") === id); });
  }

  function selectTask(id) {
    S.selectedTask = id;
    clearEntitySelection();
    const task = S.model && S.model.tasks.find(function (t) { return t.id === id; });
    if (task && task.agentId) { S.selectedAgent = task.agentId; S.agentLabel = true; }
    renderSelected();
  }

  function selectCode(id) {
    const run = S.model && (S.model.codeRuns || []).find(function (r) { return r.id === id; });
    S.selectedCode = run ? id : "";
    S.selectedApproval = "";
    S.selectedArtifact = "";
    S.selectedTask = run && run.taskId ? run.taskId : "";
    if (run && run.agentId) { S.selectedAgent = run.agentId; S.agentLabel = true; }
    renderSelected();
    document.querySelectorAll("[data-star-code]").forEach(function (row) {
      row.classList.toggle("active", row.getAttribute("data-star-code") === S.selectedCode);
    });
  }

  function selectApproval(id) {
    const approval = S.model && (S.model.approvals || []).find(function (a) { return a.id === id; });
    S.selectedCode = "";
    S.selectedApproval = approval ? id : "";
    S.selectedArtifact = "";
    S.selectedTask = approval && approval.taskId ? approval.taskId : "";
    document.querySelectorAll("[data-star-code]").forEach(function (row) {
      row.classList.remove("active");
    });
    renderSelected();
  }

  function selectArtifact(id) {
    const artifact = S.model && (S.model.artifacts || []).find(function (a) { return a.id === id; });
    S.selectedCode = "";
    S.selectedApproval = "";
    S.selectedArtifact = artifact ? id : "";
    S.selectedTask = artifact && artifact.taskId ? artifact.taskId : "";
    document.querySelectorAll("[data-star-code]").forEach(function (row) {
      row.classList.remove("active");
    });
    renderSelected();
  }

  function applyInitialSelection() {
    if (!INITIAL_SELECT || !S.model) return false;
    const m = S.model;
    const id = INITIAL_SELECT;
    if ((m.approvals || []).some(function (a) { return a.id === id; })) {
      selectApproval(id); return true;
    }
    if ((m.codeRuns || []).some(function (r) { return r.id === id; })) {
      selectCode(id); return true;
    }
    if ((m.tasks || []).some(function (t) { return t.id === id; })) {
      selectTask(id); return true;
    }
    if ((m.agents || []).some(function (a) { return a.id === id; })) {
      selectAgent(id); return true;
    }
    return false;
  }

  async function switchMode() {
    if (S.mode === "demo") {
      setLoader(false, "LINKING LIVE MISSION ORBIT…");
      try {
        S.loadToken += 1;
        const token = S.loadToken;
        const model = await loadLive(S.selectedMission);
        if (token !== S.loadToken) return;
        applyModel(model);
        showToast("LIVE ORBIT // 已接入实时任务");
      } catch (e) {
        setLoader(true);
        showToast("BRIDGE OFFLINE // 保留演示轨道");
      }
    } else {
      S.loadToken += 1;
      applyModel(AO.StarRingModel.demo());
      showToast("DEMO ORBIT // 演示数据");
    }
  }

  async function selectMission(id) {
    if (!id || id === S.selectedMission) return;
    if (S.mode === "live") {
      setLoader(false, "ALIGNING MISSION ORBIT…");
      try {
        S.loadToken += 1;
        const token = S.loadToken;
        const model = await loadLive(id);
        if (token !== S.loadToken) return;
        applyModel(model, { keepSelection: true });
      } catch (e) {
        setLoader(true);
        showToast("MISSION LINK FAILED // " + short(e.message || "offline", 28));
      }
      return;
    }
    const row = (S.model.missions || []).find(function (m) { return m.id === id; });
    if (!row) return;
    S.selectedMission = id;
    S.model.mission.title = row.title;
    S.model.mission.status = row.status;
    S.model.mission.progress = row.progress;
    S.model.mission.id = row.id;
    renderHud();
    showToast("DEMO ORBIT // " + short(row.title, 24));
  }

  function resetCamera() {
    S.camera.yaw = 0;
    S.camera.pitch = 0.5;
    S.camera.zoom = 1;
    S.camera.targetZoom = 1;
    showToast("VIEW RESET // 轨道视角已归零");
  }

  function togglePause() {
    S.paused = !S.paused;
    const btn = $("starPauseBtn");
    if (btn) { btn.textContent = S.paused ? "▶" : "Ⅱ"; btn.classList.toggle("active", S.paused); }
    if (!S.paused && !S.reduced && !S.e2e) startLoop();
    else if (S.paused) { cancelAnimationFrame(S.raf); draw(0.8); }
    showToast(S.paused ? "ORBIT PAUSED" : "ORBIT RESUMED");
  }

  function fullscreen() {
    const el = document.documentElement;
    if (!document.fullscreenElement) {
      if (el.requestFullscreen) el.requestFullscreen().catch(function () { showToast("FULLSCREEN UNAVAILABLE"); });
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
  }

  function buildScene() {
    const m = S.model;
    if (!m) return;
    S.cx = S.W * 0.5;
    S.cy = S.H * (S.W > 860 ? 0.505 : 0.49);
    S.R = Math.min(S.W * (S.W > 860 ? 0.36 : S.W <= 480 ? 0.38 : 0.44), S.H * 0.50);
    S.tilt = clamp(0.27 + S.camera.pitch * 0.55, 0.32, 0.66);
    const add = function (angle, radius, meta) {
      const p = project(angle, radius);
      return Object.assign(p, meta || {});
    };
    const agents = m.agents || [];
    // Drop tentacle-chain state for agents that left the selected mission;
    // otherwise switching between large missions keeps hundreds of stale chains.
    const activeAgentIds = new Set(agents.map(function (a) { return a.id; }));
    Object.keys(S.octoArms || {}).forEach(function (id) {
      if (!activeAgentIds.has(id)) delete S.octoArms[id];
    });
    S.agentPos = {};
    S.agentList = agents.map(function (a, i) {
      const angle = -Math.PI / 2 + (i / Math.max(1, agents.length)) * TAU + 0.18;
      const pos = add(angle, S.R * 0.62, { id: a.id, type: "agent", data: a, angle: angle, radius: S.R * 0.62 });
      S.agentPos[a.id] = pos;
      return pos;
    });
    const tasks = m.tasks || [];
    S.taskPos = {};
    S.taskList = tasks.map(function (t, i) {
      const angle = -Math.PI / 2 + 0.42 + (i / Math.max(1, tasks.length)) * TAU;
      const pos = add(angle, S.R * 0.41, { id: t.id, type: "task", data: t, angle: angle, radius: S.R * 0.41 });
      S.taskPos[t.id] = pos;
      return pos;
    });
    const gates = m.gates || [];
    S.gatePos = {};
    (gates).forEach(function (g, i) {
      const angle = -Math.PI / 2 + (i / Math.max(1, gates.length)) * TAU;
      S.gatePos[g.key] = add(angle, S.R * 0.255, { id: g.key, type: "gate", data: g, angle: angle, radius: S.R * 0.255 });
    });
    // Only the four freshest signals get a dot on the outer ring. The rest
    // stay in the right-hand signal feed, where they can be read calmly.
    const events = (m.events || []).slice(0, 4);
    S.outerPos = {};
    S.outerList = events.map(function (e, i) {
      const angle = -Math.PI / 2 + 0.12 + (i / Math.max(1, events.length)) * TAU;
      const pos = add(angle, S.R * 0.84, { id: e.id, type: "event", data: e, angle: angle, radius: S.R * 0.84 });
      S.outerPos[e.id] = pos;
      return pos;
    });
    S.missionPos = {};
    (m.missions || []).slice(0, 6).forEach(function (mission, i) {
      const angle = -Math.PI / 2 + (i / Math.max(1, Math.min(6, (m.missions || []).length))) * TAU;
      S.missionPos[mission.id] = add(angle, S.R * 0.99, { id: mission.id, type: "mission", data: mission, angle: angle, radius: S.R * 0.99 });
    });
    // New control-plane layers: code runs, approvals and delivery cargo.
    const codeRuns = (m.codeRuns || []).slice(0, 6);
    S.codePos = {};
    S.codeList = codeRuns.map(function (run, i) {
      const angle = -Math.PI / 2 + 0.10 + (i / Math.max(1, codeRuns.length)) * TAU;
      const pos = add(angle, S.R * 0.735, {
        id: run.id, type: "code", data: run, angle: angle, radius: S.R * 0.735
      });
      S.codePos[run.id] = pos;
      return pos;
    });
    S.approvalPos = {};
    const approvalRows = (m.approvals || []).filter(function (a) {
      return a.status === "review";
    }).slice(0, 4);
    S.approvalList = approvalRows.map(function (approval, i) {
      const angle = -Math.PI / 2 - 0.12 + (i / Math.max(1, approvalRows.length)) * TAU;
      const pos = add(angle, S.R * 0.905, {
        id: approval.id, type: "approval", data: approval,
        angle: angle, radius: S.R * 0.905
      });
      S.approvalPos[approval.id] = pos;
      return pos;
    });
    S.artifactPos = {};
    const artifactRows = (m.artifacts || []).slice(0, 4);
    S.artifactList = artifactRows.map(function (artifact, i) {
      const angle = -Math.PI / 2 + 0.28 + (i / Math.max(1, artifactRows.length)) * TAU;
      const pos = add(angle, S.R * 0.955, {
        id: artifact.id, type: "artifact", data: artifact,
        angle: angle, radius: S.R * 0.955
      });
      S.artifactPos[artifact.id] = pos;
      return pos;
    });
    S.codeLinks = S.codeList.map(function (pos) {
      const run = pos.data;
      const anchor = (run.taskId && S.taskPos[run.taskId]) ? run.taskId :
        (run.agentId && S.agentPos[run.agentId]) ? run.agentId : "";
      return anchor ? { a: anchor, b: run.id, run: run } : null;
    }).filter(Boolean);
    // Logical links, with a small set of extra neural arcs for a living network.
    const byId = {};
    S.agentList.forEach(function (p) { byId[p.id] = p; });
    S.taskList.forEach(function (p) { byId[p.id] = p; });
    S.linkList = (m.links || []).map(function (link, i) {
      return { a: link.a, b: link.b, kind: link.kind, weight: link.weight || 1, idx: i };
    }).filter(function (l) { return byId[l.a] && byId[l.b]; });
    // Link every task to its agent even when the model omitted it.
    S.taskList.forEach(function (p) {
      const t = p.data;
      if (t.agentId && S.agentPos[t.agentId] && !S.linkList.some(function (l) { return (l.a === t.agentId && l.b === t.id) || (l.b === t.agentId && l.a === t.id); })) {
        S.linkList.push({ a: t.agentId, b: t.id, kind: "task", weight: 1, idx: hash(t.id) });
      }
    });
    // Neural loops between neighbours plus a few cross-links for a web, not a fence.
    S.agentList.forEach(function (p, i) {
      const next = S.agentList[(i + 1) % S.agentList.length];
      if (next && !S.linkList.some(function (l) { return (l.a === p.id && l.b === next.id) || (l.a === next.id && l.b === p.id); })) {
        S.linkList.push({ a: p.id, b: next.id, kind: "neural", weight: 0.7, idx: i });
      }
      if (S.agentList.length > 3) {
        const far = S.agentList[(i + 2) % S.agentList.length];
        if (far && i % 2 === 0 && !S.linkList.some(function (l) { return (l.a === p.id && l.b === far.id) || (l.a === far.id && l.b === p.id); })) {
          S.linkList.push({ a: p.id, b: far.id, kind: "neural", weight: 0.42, idx: 20 + i });
        }
      }
    });
    buildFlow();
    buildDeliverySpiders();
    if (!S.coreParticles.length) {
      S.coreParticles = Array.from({ length: 18 }, function (_, i) {
        return { angle: rand(i + 1) * TAU, radius: 0.35 + rand(i + 8) * 0.75, speed: 0.006 + rand(i + 3) * 0.012, size: 0.7 + rand(i + 5) * 1.8 };
      });
    }
    updatePositions();
  }

  function buildFlow() {
    // Data lanes: each synapse carries multiple packets, the spider web gets
    // its own spoke/ring traffic, and three inner lanes keep the core alive.
    const wide = S.W > 900;
    S.pulseList = [];
    (S.linkList || []).forEach(function (link, i) {
      const count = link.kind === "task" ? 3 : 2;
      for (let j = 0; j < count; j += 1) {
        S.pulseList.push({
          link: link,
          phase: rand(hash(link.a + link.b) + i * 7 + j),
          speed: (link.kind === "task" ? 0.14 : 0.10) + (hash(link.a + link.b) % 9) / 100 + j * 0.012,
          tail: 0.018 + j * 0.004
        });
      }
    });
    S.streamList = [];
    const spokes = WEB.spokes;
    for (let i = 0; i < spokes; i += 1) {
      const color = i % 4 === 0 ? COLORS.amber : i % 3 === 0 ? COLORS.purple : COLORS.teal;
      S.streamList.push({
        kind: "spoke", index: i, phase: rand(i + 11),
        speed: 0.055 + rand(i + 22) * 0.07, dir: i % 2 ? 1 : -1, color: color
      });
      if (wide) {
        S.streamList.push({
          kind: "spoke", index: i, phase: rand(i + 91),
          speed: 0.045 + rand(i + 77) * 0.06, dir: i % 2 ? -1 : 1,
          color: i % 5 === 0 ? COLORS.teal : COLORS.purple
        });
      }
    }
    for (let ring = 0; ring < WEB.rings; ring += 1) {
      const count = wide ? 2 : 1;
      for (let j = 0; j < count; j += 1) {
        S.streamList.push({
          kind: "ring", ring: ring, phase: rand(ring * 13 + j * 7 + 5),
          speed: (ring % 2 ? -1 : 1) * (0.045 + rand(ring * 5 + j) * 0.05),
          color: ring === WEB.rings - 1 ? COLORS.amber : ring % 2 ? COLORS.purple : COLORS.teal
        });
      }
    }
    S.orbitFlow = Array.from({ length: wide ? 18 : 12 }, function (_, i) {
      return {
        angle: rand(i + 31) * TAU,
        radius: 0.30 + (i % 3) * 0.055 + rand(i + 41) * 0.02,
        speed: (0.07 + rand(i + 51) * 0.09) * (i % 2 ? 1 : -1),
        size: 0.8 + rand(i + 61) * 1.6,
        color: i % 7 === 0 ? COLORS.amber : i % 3 === 0 ? COLORS.purple : COLORS.teal
      };
    });
    S.crawlers = [
      { kind: "ring", angle: -Math.PI / 2 + 0.7, radius: 0.84, speed: 0.044, phase: 0.4, size: 1.5, color: COLORS.teal, queen: true },
      { kind: "ring", angle: -Math.PI / 2 + 3.5, radius: 0.84, speed: -0.038, phase: 2.2, size: 0.96, color: COLORS.purple },
      { kind: "spoke", angle: -Math.PI / 2 + 0.25, radius: 0.64, speed: 0.018, phase: 1.6, size: 0.9, color: COLORS.amber },
      { kind: "spoke", angle: -Math.PI / 2 + 4.0, radius: 0.56, speed: -0.014, phase: 4.3, size: 0.76, color: COLORS.teal }
    ];
    S.flowCount = S.pulseList.length + S.streamList.length + S.orbitFlow.length;
  }

  // ---------- delivery couriers: spiders carry each finished task to the next agent ----------
  function buildDeliveryRoutes() {
    const tasks = (S.model && S.model.tasks) || [];
    const agents = (S.model && S.model.agents) || [];
    const agentIds = agents.map(function (a) { return a.id; });
    const byTask = {};
    tasks.forEach(function (t) { byTask[t.id] = t; });
    const routes = [];
    const seen = {};
    const add = function (fromId, toId, task, kind) {
      if (!fromId || !toId || fromId === toId) return;
      if (!S.agentPos[fromId] || !S.agentPos[toId]) return;
      const id = (task ? task.id : "handoff") + ">" + fromId + ">" + toId;
      if (seen[id]) return;
      seen[id] = true;
      routes.push({
        id: id,
        fromId: fromId,
        toId: toId,
        task: task || null,
        kind: kind || "delivery",
        label: task ? task.title : "HANDOFF",
        color: task ? (task.color || COLORS.teal) : COLORS.teal,
        progress: task ? task.progress : 0
      });
    };
    const delivered = tasks.filter(function (t) {
      return t.agentId && (t.status === "done" || t.status === "review");
    });
    delivered.forEach(function (task) {
      const targets = [];
      tasks.forEach(function (next) {
        if (!next.agentId || next.agentId === task.agentId) return;
        if ((next.deps || []).indexOf(task.id) >= 0) targets.push(next.agentId);
      });
      if (!targets.length) {
        const idx = agentIds.indexOf(task.agentId);
        if (idx >= 0 && agentIds.length > 1) targets.push(agentIds[(idx + 1) % agentIds.length]);
      }
      Array.from(new Set(targets)).forEach(function (toId) {
        add(task.agentId, toId, task, "delivery");
      });
    });
    // Early in a mission nothing is delivered yet. Keep one handoff courier
    // alive from the working agent so the orbit shows where work is going.
    if (!routes.length && agents.length > 1) {
      const active = agents.find(function (a) {
        return ["running", "review", "blocked"].indexOf(a.status) >= 0;
      }) || agents[0];
      const idx = agentIds.indexOf(active.id);
      if (idx >= 0) add(active.id, agentIds[(idx + 1) % agentIds.length], null, "handoff");
    }
    // Too many parallel couriers turns the orbit into noise. Keep the most
    // advanced deliveries first and cap the visual routes.
    routes.sort(function (a, b) {
      return (b.task ? b.task.progress : 0) - (a.task ? a.task.progress : 0);
    });
    return routes.slice(0, 8);
  }

  function buildDeliverySpiders() {
    const routes = buildDeliveryRoutes();
    const stats = (S.model && S.model.stats) || {};
    const completion = clamp(stats.completion || 0, 0, 100) / 100;
    const delivered = Number(stats.done) || 0;
    const previous = {};
    (S.deliverySpiders || []).forEach(function (s) { previous[s.id] = s; });
    S.deliveryRoutes = routes;
    S.deliverySpiders = routes.map(function (route, i) {
      const seed = hash(route.id + "|" + i);
      const old = previous[route.id] || {};
      // Couriers carry the task color only on the packet. The spider itself is
      // instrument steel and stays smaller than the octopus it serves.
      const growth = Math.min(1.72, 0.8 + completion * 0.9 + Math.min(0.16, delivered * 0.02));
      return {
        id: route.id,
        route: route,
        fromId: route.fromId,
        toId: route.toId,
        label: route.label,
        color: calmColor(route.color, 0.58),
        accent: route.color,
        phase: old.phase != null ? old.phase : (seed % 997) / 997,
        lastU: old.lastU,
        size: growth,
        legScale: 1 + completion * 0.55,
        gait: 1 + completion * 1.5,
        speed: 0.07 + completion * 0.18 + (seed % 7) * 0.004,
        curveSign: seed % 2 ? 1 : -1,
        packet: true
      };
    });
    const lead = S.deliverySpiders[0] || null;
    S.deliveryStats = {
      routes: routes.length,
      progress: Math.round(completion * 100),
      delivered: delivered,
      growth: lead ? lead.size : 0.95,
      speed: lead ? lead.speed : 0.07
    };
  }

  function deliveryCurve(spider) {
    const a = S.agentPos[spider.fromId];
    const b = S.agentPos[spider.toId];
    if (!a || !b) return null;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const lift = Math.min(120, len * 0.46) * (spider.curveSign || 1);
    const nx = -dy / len;
    const ny = dx / len;
    const p0 = { x: a.x, y: a.y };
    const p3 = { x: b.x, y: b.y };
    return {
      p0: p0,
      c1: { x: a.x + dx * 0.28 + nx * lift, y: a.y + dy * 0.28 + ny * lift },
      c2: { x: a.x + dx * 0.72 + nx * lift, y: a.y + dy * 0.72 + ny * lift },
      p3: p3
    };
  }

  function deliveryPoint(spider, u) {
    const curve = deliveryCurve(spider);
    if (!curve) return null;
    return bezierPoint(curve.p0, curve.c1, curve.c2, curve.p3, clamp(u, 0, 1));
  }

  function spawnDeliveryBurst(x, y, color, size, t) {
    S.deliveryBursts.push({
      x: x, y: y, born: t, color: color, size: size, ring: true, life: 1.05
    });
    const count = 10;
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * TAU + rand(i + 71) * 0.5;
      const speed = 18 + rand(i + 13) * 34;
      S.deliveryBursts.push({
        x: x, y: y, born: t, color: color, ring: false, life: 0.72 + rand(i + 31) * 0.45,
        vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed,
        size: 0.7 + rand(i + 51) * 1.6
      });
    }
  }

  function drawDeliverySilk(t) {
    if (!S.deliverySpiders.length) return;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    S.deliverySpiders.forEach(function (spider) {
      const curve = deliveryCurve(spider);
      if (!curve) return;
      const strength = 0.08 + (S.deliveryStats.progress || 0) / 100 * 0.16;
      ctx.setLineDash([1.5, 4.6]);
      ctx.lineDashOffset = -t * (10 + spider.speed * 45);
      ctx.strokeStyle = rgba(spider.color, strength);
      ctx.lineWidth = Math.max(0.7, spider.size * 0.8);
      ctx.beginPath();
      ctx.moveTo(curve.p0.x, curve.p0.y);
      ctx.bezierCurveTo(curve.c1.x, curve.c1.y, curve.c2.x, curve.c2.y, curve.p3.x, curve.p3.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = rgba(COLORS.ice, 0.06 + strength * 0.25);
      ctx.lineWidth = 0.45;
      ctx.beginPath();
      ctx.moveTo(curve.p0.x, curve.p0.y);
      ctx.bezierCurveTo(curve.c1.x, curve.c1.y, curve.c2.x, curve.c2.y, curve.p3.x, curve.p3.y);
      ctx.stroke();
      // A live mote runs just ahead of the courier, leaving a silk shimmer.
      const u = (t * spider.speed + spider.phase) % 1;
      const q = deliveryPoint(spider, Math.min(0.99, u + 0.018));
      if (q) {
        const g = ctx.createRadialGradient(q.x, q.y, 0, q.x, q.y, 8 + spider.size * 4);
        g.addColorStop(0, rgba(spider.color, 0.34));
        g.addColorStop(1, rgba(spider.color, 0));
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(q.x, q.y, 8 + spider.size * 4, 0, TAU); ctx.fill();
      }
    });
    ctx.restore();
  }

  function drawDeliveryBursts(t) {
    if (!S.deliveryBursts.length) return;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    S.deliveryBursts = S.deliveryBursts.filter(function (b) {
      return t - b.born < b.life;
    });
    S.deliveryBursts.forEach(function (b) {
      const age = clamp((t - b.born) / b.life, 0, 1);
      if (b.ring) {
        ctx.strokeStyle = rgba(b.color, (1 - age) * 0.55);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(b.x, b.y, 3 + age * (18 + b.size * 6), 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = rgba(COLORS.ice, (1 - age) * 0.3);
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        ctx.arc(b.x, b.y, 1 + age * (10 + b.size * 3), 0, TAU);
        ctx.stroke();
      } else {
        const x = b.x + (b.vx || 0) * age;
        const y = b.y + (b.vy || 0) * age;
        ctx.fillStyle = rgba(b.color, (1 - age) * 0.9);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.4, b.size * (1 - age * 0.55)), 0, TAU);
        ctx.fill();
      }
    });
    ctx.restore();
  }

  function drawDeliverySpiders(t) {
    if (!S.deliverySpiders.length) return;
    drawDeliverySilk(t);
    S.deliverySpiders.forEach(function (spider, i) {
      const curve = deliveryCurve(spider);
      if (!curve) return;
      const u = (t * spider.speed + spider.phase) % 1;
      if (spider.lastU != null && u < spider.lastU) {
        spawnDeliveryBurst(curve.p3.x, curve.p3.y, spider.color, spider.size, t);
      }
      spider.lastU = u;
      const p = deliveryPoint(spider, u);
      const p2 = deliveryPoint(spider, Math.min(0.997, u + 0.012));
      if (!p || !p2) return;
      spider.x = p.x; spider.y = p.y; spider.u = u;
      const heading = Math.atan2(p2.y - p.y, p2.x - p.x);
      drawCrawler(
        { x: p.x, y: p.y, scale: 0.86 + (S.agentPos[spider.fromId] ? S.agentPos[spider.fromId].scale * 0.18 : 0.1) },
        heading,
        {
          size: spider.size,
          color: spider.color,
          phase: spider.phase * TAU,
          legScale: spider.legScale,
          gait: spider.gait,
          courier: true,
          packet: true
        },
        t
      );
      const focused = S.hover && S.hover.type === "courier" && S.hover.id === spider.id;
      if (focused) {
        ctx.save();
        ctx.strokeStyle = rgba(COLORS.ice, 0.7);
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 11 + spider.size * 5, 0, TAU);
        ctx.stroke();
        ctx.restore();
      }
      if (focused) {
        ctx.save();
        ctx.font = "600 5.8px " + FONT_MONO;
        ctx.textAlign = "center";
        ctx.fillStyle = rgba(spider.color, 0.92);
        ctx.fillText(short(spider.label, 18), p.x, p.y - 13 - spider.size * 4.5);
        ctx.restore();
      }
    });
    drawDeliveryBursts(t);
  }

  function updatePositions() {
    if (!S.model) return;
    const apply = function (list) {
      list.forEach(function (p) {
        const next = project(p.angle, p.radius);
        p.x = next.x; p.y = next.y; p.z = next.z; p.depth = next.depth; p.scale = next.scale;
      });
    };
    apply(S.agentList || []);
    apply(S.taskList || []);
    apply(Object.values(S.gatePos || {}));
    apply(S.outerList || []);
    apply(Object.values(S.missionPos || {}));
    apply(S.codeList || []);
    apply(S.approvalList || []);
    apply(S.artifactList || []);
  }

  function project(angle, radius) {
    const a = angle + S.camera.yaw + S.rot;
    const sin = Math.sin(a);
    const cos = Math.cos(a);
    const depth = (sin + 1) / 2;
    const parallax = S.parallax || { x: 0, y: 0 };
    return {
      x: S.cx + cos * radius * S.camera.zoom * (S.breath || 1) + parallax.x * (0.3 + depth * 0.7),
      y: S.cy + sin * radius * S.tilt * S.camera.zoom * (S.breath || 1) + parallax.y * (0.3 + depth * 0.7),
      z: sin,
      depth: depth,
      scale: 0.78 + depth * 0.28
    };
  }

  // ---------- background ----------
  function buildBackground() {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(S.W * S.dpr));
    c.height = Math.max(1, Math.round(S.H * S.dpr));
    const b = c.getContext("2d");
    b.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    const W = S.W, H = S.H;
    const g = b.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#030b12");
    g.addColorStop(0.45, "#02080e");
    g.addColorStop(1, "#010509");
    b.fillStyle = g;
    b.fillRect(0, 0, W, H);
    // A cold, narrow palette: teal instrument light on the left, steel haze
    // on the right, amber only where the observatory warms its instruments.
    const nebula = [
      [W * 0.16, H * 0.2, W * 0.36, "rgba(85,214,194,0.068)"],
      [W * 0.83, H * 0.24, W * 0.32, "rgba(143,180,200,0.05)"],
      [W * 0.5, H * 0.82, W * 0.5, "rgba(230,184,108,0.028)"],
      [W * 0.28, H * 0.78, W * 0.25, "rgba(85,214,194,0.03)"]
    ];
    nebula.forEach(function (n) {
      const rg = b.createRadialGradient(n[0], n[1], 0, n[0], n[1], n[2]);
      rg.addColorStop(0, n[3]);
      rg.addColorStop(1, "rgba(0,0,0,0)");
      b.fillStyle = rg;
      b.fillRect(0, 0, W, H);
    });
    // distant star field
    for (let i = 0; i < 420; i += 1) {
      const x = rand(i + 1) * W;
      const y = rand(i + 55) * H;
      const size = rand(i + 101) > 0.94 ? 1.7 : 0.55;
      const alpha = 0.16 + rand(i + 7) * 0.5;
      b.fillStyle = i % 17 === 0 ? "rgba(85,214,194," + alpha + ")" : i % 23 === 0 ? "rgba(143,180,200," + alpha + ")" : "rgba(220,245,255," + alpha + ")";
      b.fillRect(x, y, size, size);
    }
    // faint orbital engineering grid
    b.save();
    b.translate(W * 0.5, H * 0.5);
    b.strokeStyle = "rgba(85,214,194,0.035)";
    b.lineWidth = 1;
    for (let r = 80; r < Math.max(W, H); r += 62) {
      b.beginPath(); b.arc(0, 0, r, 0, TAU); b.stroke();
    }
    b.strokeStyle = "rgba(181,140,255,0.025)";
    for (let a = 0; a < 12; a += 1) {
      b.beginPath();
      b.moveTo(0, 0);
      b.lineTo(Math.cos(a / 12 * TAU) * Math.max(W, H), Math.sin(a / 12 * TAU) * Math.max(W, H));
      b.stroke();
    }
    b.restore();
    S.bg = c;
    S.bgCtx = b;
    buildGlints();
    buildMist();
    buildBloom();
  }

  function buildGlints() {
    S.glints = Array.from({ length: 28 }, function (_, i) {
      return {
        x: rand(i + 900) * S.W,
        y: rand(i + 940) * S.H,
        size: 0.6 + rand(i + 980) * 1.5,
        phase: rand(i + 1020) * TAU,
        speed: 0.15 + rand(i + 1060) * 0.35,
        color: i % 9 === 0 ? COLORS.amber : i % 5 === 0 ? COLORS.purple : COLORS.ice
      };
    });
  }

  function buildMist() {
    S.bokeh = Array.from({ length: 8 }, function (_, i) {
      return {
        x: rand(i + 1400) * S.W,
        y: rand(i + 1440) * S.H,
        r: 12 + rand(i + 1480) * 34,
        phase: rand(i + 1520) * TAU,
        speed: 0.004 + rand(i + 1560) * 0.008,
        color: i % 4 === 0 ? COLORS.purple : i % 3 === 0 ? COLORS.teal : COLORS.ice
      };
    });
    S.mist = Array.from({ length: 5 }, function (_, i) {
      return {
        angle: rand(i + 1100) * TAU,
        radius: 0.18 + rand(i + 1140) * 0.75,
        size: 0.22 + rand(i + 1180) * 0.32,
        phase: rand(i + 1220) * TAU,
        speed: 0.008 + rand(i + 1260) * 0.012,
        color: i % 3 === 0 ? COLORS.purple : i % 2 ? COLORS.teal : "#6ba7c9"
      };
    });
  }

  function buildBloom() {
    if (typeof ctx.filter !== "string") { S.canBlur = false; return; }
    S.canBlur = true;
    const scale = S.W > 900 ? 0.28 : 0.22;
    const w = Math.max(1, Math.round(S.W * scale));
    const h = Math.max(1, Math.round(S.H * scale));
    const make = function () {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      return c;
    };
    S.bloom = make(); S.bloomCtx = S.bloom.getContext("2d");
    S.bloomBlur = make(); S.bloomBlurCtx = S.bloomBlur.getContext("2d");
    S.bloomWide = make(); S.bloomWideCtx = S.bloomWide.getContext("2d");
  }

  function drawGlints(t) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    S.glints.forEach(function (g) {
      const twinkle = 0.35 + 0.65 * Math.max(0, Math.sin(t * g.speed + g.phase));
      const x = g.x + Math.sin(t * 0.012 + g.phase) * 2;
      const y = g.y + Math.cos(t * 0.01 + g.phase) * 2;
      const len = g.size * (2.2 + twinkle * 2.6);
      ctx.strokeStyle = rgba(g.color, 0.06 + twinkle * 0.12);
      ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(x - len, y); ctx.lineTo(x + len, y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x, y - len); ctx.lineTo(x, y + len); ctx.stroke();
      ctx.fillStyle = rgba(g.color, 0.18 + twinkle * 0.4);
      ctx.beginPath(); ctx.arc(x, y, g.size * 0.55, 0, TAU); ctx.fill();
    });
    ctx.restore();
  }

  function drawAurora(t) {
    const bands = [
      { y: 0.30, amp: 0.075, color: COLORS.teal, alpha: 0.014, phase: 0.0 },
      { y: 0.70, amp: 0.055, color: COLORS.steel, alpha: 0.011, phase: 2.1 }
    ];
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    bands.forEach(function (band) {
      const y = S.H * band.y + Math.sin(t * 0.018 + band.phase) * S.H * 0.025;
      const g = ctx.createLinearGradient(0, y - S.H * 0.13, 0, y + S.H * 0.13);
      g.addColorStop(0, rgba(band.color, 0));
      g.addColorStop(0.45, rgba(band.color, band.alpha));
      g.addColorStop(1, rgba(band.color, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(-S.W * 0.1, y);
      ctx.bezierCurveTo(S.W * 0.24, y - S.H * band.amp, S.W * 0.68,
        y + S.H * band.amp, S.W * 1.1, y - S.H * 0.02);
      ctx.lineTo(S.W * 1.1, y + S.H * 0.18);
      ctx.bezierCurveTo(S.W * 0.62, y + S.H * (0.18 + band.amp), S.W * 0.2,
        y + S.H * (0.18 - band.amp), -S.W * 0.1, y + S.H * 0.18);
      ctx.closePath();
      ctx.fill();
    });
    ctx.restore();
  }

  function drawNebula(t) {
    const clouds = [
      { x: 0.18, y: 0.22, r: 0.42, color: COLORS.steel, phase: 0.4 },
      { x: 0.82, y: 0.20, r: 0.34, color: COLORS.teal, phase: 2.2 },
      { x: 0.50, y: 0.86, r: 0.48, color: COLORS.amber, phase: 4.1 },
      { x: 0.24, y: 0.76, r: 0.30, color: COLORS.teal, phase: 5.2 }
    ];
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    clouds.forEach(function (cloud, i) {
      const x = S.W * cloud.x + Math.sin(t * 0.012 + cloud.phase) * S.W * 0.035;
      const y = S.H * cloud.y + Math.cos(t * 0.010 + cloud.phase) * S.H * 0.025;
      const r = Math.max(S.W, S.H) * cloud.r;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba(cloud.color, i === 2 ? 0.013 : 0.017));
      g.addColorStop(0.48, rgba(cloud.color, 0.006));
      g.addColorStop(1, rgba(cloud.color, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    });
    ctx.restore();
  }

  function drawAxis(t) {
    const top = S.cy - S.R * 1.03;
    const bottom = S.cy + S.R * 1.03;
    const beam = ctx.createLinearGradient(S.cx, top, S.cx, bottom);
    beam.addColorStop(0, "rgba(85,214,194,0)");
    beam.addColorStop(0.22, "rgba(85,214,194,0.055)");
    beam.addColorStop(0.5, "rgba(232,255,250,0.11)");
    beam.addColorStop(0.78, "rgba(85,214,194,0.055)");
    beam.addColorStop(1, "rgba(85,214,194,0)");
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = beam;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(S.cx, top); ctx.lineTo(S.cx, bottom); ctx.stroke();
    for (let i = 0; i < 14; i += 1) {
      const y = top + (bottom - top) * i / 13;
      const w = i % 4 === 0 ? 7 : 3;
      ctx.strokeStyle = "rgba(85,214,194," + (0.05 + 0.03 * Math.sin(t * 0.7 + i)) + ")";
      ctx.beginPath(); ctx.moveTo(S.cx - w, y); ctx.lineTo(S.cx + w, y); ctx.stroke();
    }
    ctx.restore();
  }

  function drawMist(t) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    S.mist.forEach(function (m) {
      const a = m.angle + t * m.speed;
      const x = S.cx + Math.cos(a) * S.R * m.radius;
      const y = S.cy + Math.sin(a) * S.R * m.radius * S.tilt;
      const r = S.R * m.size;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba(m.color, 0.022));
      g.addColorStop(0.55, rgba(m.color, 0.009));
      g.addColorStop(1, rgba(m.color, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
    });
    ctx.restore();
  }

  function drawBloom() {
    if (!S.canBlur || !S.bloom || S.reduced) return;
    const b = S.bloomCtx, blur = S.bloomBlurCtx, wide = S.bloomWideCtx;
    if (!b || !blur || !wide) return;
    b.clearRect(0, 0, S.bloom.width, S.bloom.height);
    b.globalCompositeOperation = "source-over";
    b.filter = "brightness(1.08) contrast(1.08) saturate(1.02)";
    b.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, S.bloom.width, S.bloom.height);
    b.filter = "none";
    blur.clearRect(0, 0, S.bloomBlur.width, S.bloomBlur.height);
    blur.filter = "blur(5px)";
    blur.drawImage(S.bloom, 0, 0);
    blur.filter = "none";
    wide.clearRect(0, 0, S.bloomWide.width, S.bloomWide.height);
    wide.filter = "blur(15px)";
    wide.drawImage(S.bloom, 0, 0);
    wide.filter = "none";
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.14;
    ctx.drawImage(S.bloomBlur, 0, 0, canvas.width, canvas.height);
    ctx.globalAlpha = 0.055;
    ctx.drawImage(S.bloomWide, 0, 0, canvas.width, canvas.height);
    ctx.restore();
  }

  function drawBackground() {
    if (S.bg) ctx.drawImage(S.bg, 0, 0, S.W, S.H);
    else { ctx.fillStyle = "#02060b"; ctx.fillRect(0, 0, S.W, S.H); }
  }

  function drawAmbientLight(t) {
    // Broad, low-alpha light volume. This is the "room light" behind the
    // rings; it keeps the scene readable instead of piling up sharp glows.
    const breathe = 0.5 + 0.5 * Math.sin(t * 0.32);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const core = ctx.createRadialGradient(S.cx, S.cy, 0, S.cx, S.cy, S.R * 1.25);
    core.addColorStop(0, "rgba(85,214,194," + (0.045 + breathe * 0.025) + ")");
    core.addColorStop(0.42, "rgba(85,214,194,0.018)");
    core.addColorStop(1, "rgba(85,214,194,0)");
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, S.W, S.H);
    const side = ctx.createRadialGradient(S.W * 0.82, S.H * 0.28, 0, S.W * 0.82, S.H * 0.28, S.R * 0.95);
    side.addColorStop(0, "rgba(181,140,255,0.035)");
    side.addColorStop(1, "rgba(181,140,255,0)");
    ctx.fillStyle = side;
    ctx.fillRect(0, 0, S.W, S.H);
    for (let i = 0; i < 3; i += 1) {
      const a = -0.95 + i * 2.15 + Math.sin(t * 0.025 + i) * 0.16;
      const spread = 0.065 + i * 0.012;
      const len = S.R * (1.05 + i * 0.06);
      const x1 = S.cx + Math.cos(a - spread) * len;
      const y1 = S.cy + Math.sin(a - spread) * len * S.tilt;
      const x2 = S.cx + Math.cos(a + spread) * len;
      const y2 = S.cy + Math.sin(a + spread) * len * S.tilt;
      const beam = ctx.createLinearGradient(S.cx, S.cy, x1, y1);
      beam.addColorStop(0, "rgba(232,255,250,0.040)");
      beam.addColorStop(0.5, "rgba(85,214,194,0.016)");
      beam.addColorStop(1, "rgba(85,214,194,0)");
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.moveTo(S.cx, S.cy);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  function drawLightSweep(t) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 2; i += 1) {
      const start = t * 0.15 + i * Math.PI + 0.25;
      ctx.beginPath();
      ctx.ellipse(S.cx, S.cy, S.R * 0.62 * S.camera.zoom,
        S.R * 0.62 * S.tilt * S.camera.zoom, 0, start, start + 0.56);
      ctx.strokeStyle = rgba(COLORS.ice, 0.055);
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = rgba(COLORS.ice, 0.16);
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    const sweep = t * 0.05;
    for (let i = 0; i < 2; i += 1) {
      const a = sweep + i * Math.PI + 0.4;
      const len = S.R * 1.02;
      const g = ctx.createLinearGradient(S.cx, S.cy,
        S.cx + Math.cos(a) * len, S.cy + Math.sin(a) * len);
      g.addColorStop(0, "rgba(235,255,255,0.06)");
      g.addColorStop(0.5, "rgba(85,214,194,0.02)");
      g.addColorStop(1, "rgba(85,214,194,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(S.cx, S.cy);
      ctx.lineTo(S.cx + Math.cos(a - 0.018) * len, S.cy + Math.sin(a - 0.018) * len);
      ctx.lineTo(S.cx + Math.cos(a + 0.018) * len, S.cy + Math.sin(a + 0.018) * len);
      ctx.closePath();
      ctx.fill();
    }
    const sweepAngle = t * 0.12;
    const sweepGradient = ctx.createLinearGradient(S.cx, S.cy,
      S.cx + Math.cos(sweepAngle) * S.R * 1.08, S.cy + Math.sin(sweepAngle) * S.R * 1.08);
    sweepGradient.addColorStop(0, "rgba(85,214,194,0.035)");
    sweepGradient.addColorStop(0.6, "rgba(85,214,194,0.012)");
    sweepGradient.addColorStop(1, "rgba(85,214,194,0)");
    ctx.fillStyle = sweepGradient;
    ctx.beginPath();
    ctx.moveTo(S.cx, S.cy);
    ctx.arc(S.cx, S.cy, S.R * 1.04, sweepAngle - 0.34, sweepAngle);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // ---------- rings / web / core ----------
  function roundRect(x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function ringPath(radius) {
    ctx.beginPath();
    ctx.ellipse(S.cx, S.cy, radius * S.camera.zoom, radius * S.tilt * S.camera.zoom, 0, 0, TAU);
  }

  function drawTicks(radius, color, count, alpha) {
    ctx.save();
    for (let i = 0; i < count; i += 1) {
      const a = i / count * TAU + S.rot * 0.3;
      const p1 = project(a, radius * 0.985);
      const p2 = project(a, radius * (i % 5 === 0 ? 0.965 : 0.975));
      ctx.strokeStyle = rgba(color, (i % 5 === 0 ? 0.42 : 0.18) * alpha);
      ctx.lineWidth = i % 5 === 0 ? 1.2 : 0.7;
      ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
    }
    ctx.restore();
  }

  function drawGyro(t) {
    // Three great circles at different tilts give the ring a volumetric,
    // armillary-sphere read. They are visual only; data rings stay readable.
    const rings = [
      { r: 0.72, tilt: 0.34, rot: 0.55 + t * 0.018, color: COLORS.purple, alpha: 0.10 },
      { r: 0.88, tilt: 0.18, rot: -0.78 + t * 0.013, color: COLORS.teal, alpha: 0.085 },
      { r: 1.00, tilt: 0.11, rot: 1.08 - t * 0.010, color: COLORS.amber, alpha: 0.055 }
    ];
    ctx.save();
    ctx.translate(S.cx, S.cy);
    ctx.globalCompositeOperation = "lighter";
    rings.forEach(function (ring, index) {
      ctx.save();
      ctx.rotate(ring.rot);
      const rx = S.R * ring.r * S.camera.zoom;
      const ry = S.R * ring.r * ring.tilt * S.camera.zoom;
      ctx.strokeStyle = rgba(ring.color, ring.alpha * 0.16);
      ctx.lineWidth = 7;
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, TAU); ctx.stroke();
      ctx.strokeStyle = rgba(ring.color, ring.alpha);
      ctx.lineWidth = 0.8;
      ctx.setLineDash([2, 11]);
      ctx.lineDashOffset = -t * (7 + index * 2);
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
      for (let j = 0; j < 3; j += 1) {
        const a = t * (0.11 + index * 0.025) + j * TAU / 3 + index * 0.8;
        const x = Math.cos(a) * rx;
        const y = Math.sin(a) * ry;
        ctx.fillStyle = rgba(ring.color, 0.7);
        ctx.beginPath(); ctx.arc(x, y, 1.5, 0, TAU); ctx.fill();
        ctx.fillStyle = rgba(ring.color, 0.12);
        ctx.beginPath(); ctx.arc(x, y, 5.5, 0, TAU); ctx.fill();
      }
      ctx.restore();
    });
    ctx.restore();
  }

  function drawRingBands(t) {
    const bands = [
      [0.62, COLORS.teal, 0.026],
      [0.84, COLORS.purple, 0.018]
    ];
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    bands.forEach(function (band, i) {
      ctx.strokeStyle = rgba(band[1], band[2] + Math.sin(t * 0.4 + i) * 0.004);
      ctx.lineWidth = S.R * (i ? 0.085 : 0.11);
      ringPath(band[0]);
      ctx.stroke();
    });
    ctx.restore();
  }

  function drawRings(t) {
    const radii = [
      [S.R * 0.255, COLORS.amber, 0.28],
      [S.R * 0.41, COLORS.amber, 0.22],
      [S.R * 0.62, COLORS.teal, 0.44],
      [S.R * 0.84, COLORS.purple, 0.25],
      [S.R * 0.99, "#61758a", 0.12]
    ];
    radii.forEach(function (row, i) {
      const r = row[0], color = row[1], alpha = row[2];
      ctx.save();
      ctx.lineWidth = i === 2 ? 5 : 3;
      ringPath(r);
      ctx.strokeStyle = rgba(color, alpha * 0.12);
      ctx.stroke();
      ctx.lineWidth = i === 2 ? 1.1 : 0.65;
      ringPath(r);
      ctx.strokeStyle = rgba(color, alpha);
      ctx.stroke();
      ctx.setLineDash(i === 2 ? [3, 9] : [1, 7]);
      ctx.lineDashOffset = -t * (i % 2 ? 10 : -7);
      ringPath(r);
      ctx.strokeStyle = rgba(color, alpha * 0.45);
      ctx.stroke();
      ctx.restore();
      drawTicks(r, color, i === 2 ? 72 : 48, alpha);
    });
    // comet arcs on the agent ring
    ctx.save();
    for (let i = 0; i < 3; i += 1) {
      const start = t * 0.18 + i * 2.1;
      ctx.beginPath();
      ctx.ellipse(S.cx, S.cy, S.R * 0.62 * S.camera.zoom, S.R * 0.62 * S.tilt * S.camera.zoom, 0, start, start + 0.52);
      ctx.strokeStyle = rgba(i === 0 ? COLORS.teal : i === 1 ? COLORS.amber : COLORS.purple, 0.38);
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();
    // ring labels
    ctx.save();
    ctx.font = "500 6px " + FONT_MONO;
    ctx.fillStyle = "rgba(124,167,181,.62)";
    ctx.letterSpacing = "1px";
    const labels = [
      [S.R * 0.255, "GATE VECTOR"],
      [S.R * 0.41, "TASK LATTICE"],
      [S.R * 0.62, "OCTOPUS CREW"],
      [S.R * 0.84, "SIGNAL WEB"]
    ];
    labels.forEach(function (row) {
      const p = project(-Math.PI / 2 - 0.1, row[0]);
      ctx.fillText(row[1], p.x + 8, p.y - 5);
    });
    // two polar rings make the star ring read as a volume, not a flat HUD
    const polar = [
      [S.R * 0.62, 0.62, COLORS.purple, 0.15, 0.72],
      [S.R * 0.84, 0.34, COLORS.teal, 0.10, -0.56]
    ];
    polar.forEach(function (row) {
      ctx.save();
      ctx.translate(S.cx, S.cy);
      ctx.rotate(row[4]);
      ctx.beginPath();
      ctx.ellipse(0, 0, row[0] * S.camera.zoom, row[0] * row[1] * S.tilt * S.camera.zoom, 0, 0, TAU);
      ctx.strokeStyle = rgba(row[2], row[3]);
      ctx.lineWidth = 0.7;
      ctx.setLineDash([2, 10]);
      ctx.lineDashOffset = t * 8;
      ctx.stroke();
      ctx.restore();
    });
    // orbital satellites
    [S.R * 0.62, S.R * 0.84].forEach(function (radius, ring) {
      for (let i = 0; i < 7; i += 1) {
        const a = -Math.PI / 2 + i / 7 * TAU + t * (ring ? -0.035 : 0.05);
        const p = project(a, radius);
        ctx.fillStyle = rgba(ring ? COLORS.purple : COLORS.amber, 0.34);
        ctx.beginPath(); ctx.arc(p.x, p.y, ring ? 1.3 : 1.8, 0, TAU); ctx.fill();
        ctx.fillStyle = rgba(ring ? COLORS.purple : COLORS.amber, 0.09);
        ctx.beginPath(); ctx.arc(p.x, p.y, ring ? 4.5 : 6, 0, TAU); ctx.fill();
      }
    });
    ctx.restore();
  }

  function webStrand(from, to, sag, color, alpha, width) {
    const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
    const dx = to.x - from.x, dy = to.y - from.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const cx = mx + (dy / len) * sag;
    const cy = my - (dx / len) * sag;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.quadraticCurveTo(cx, cy, to.x, to.y);
    ctx.strokeStyle = rgba(color, alpha);
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function drawWeb(t) {
    const spokes = WEB.spokes;
    const inner = S.R * 0.255;
    const outer = S.R * 0.84;
    const ringDiv = WEB.rings + 1;
    ctx.save();
    for (let i = 0; i < spokes; i += 1) {
      const a = -Math.PI / 2 + i / spokes * TAU + S.rot * 0.24;
      const p1 = project(a, inner);
      const p2 = project(a, outer);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.quadraticCurveTo(S.cx + (p2.x - S.cx) * 0.55, S.cy + (p2.y - S.cy) * 0.55, p2.x, p2.y);
      ctx.strokeStyle = rgba(i % 4 === 0 ? COLORS.teal : "#a7c3cc", i % 4 === 0 ? 0.065 : 0.03);
      ctx.lineWidth = i % 4 === 0 ? 0.8 : 0.45;
      ctx.stroke();
    }
    for (let ring = 0; ring < WEB.rings; ring += 1) {
      const radius = inner + (outer - inner) * (ring + 1) / ringDiv;
      const last = ring === WEB.rings - 1;
      for (let i = 0; i < spokes; i += 1) {
        const a1 = -Math.PI / 2 + i / spokes * TAU + S.rot * 0.24;
        const a2 = -Math.PI / 2 + ((i + 1) % spokes) / spokes * TAU + S.rot * 0.24;
        const p1 = project(a1, radius);
        const p2 = project(a2, radius);
        const p3 = project((a1 + a2) / 2, radius * (ring % 2 ? 0.955 : 0.97));
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.quadraticCurveTo(p3.x, p3.y, p2.x, p2.y);
        ctx.strokeStyle = rgba(last ? COLORS.amber : COLORS.teal, last ? 0.042 : 0.024);
        ctx.lineWidth = 0.5;
        ctx.stroke();
      }
    }
    // Agent silk: each hybrid keeps one faint strand tied to the outer web.
    S.agentList.forEach(function (p, i) {
      const offset = i % 2 ? 0.22 : -0.18;
      const anchor = project(p.angle + offset, S.R * 0.84);
      webStrand(p, anchor, 8 + (i % 3) * 7, COLORS.teal, 0.05, 0.45);
    });
    // selected agent / task silk emphasis
    const selected = S.selectedAgent && S.agentPos[S.selectedAgent];
    if (selected) {
      S.taskList.forEach(function (tp) {
        if (tp.data.agentId !== S.selectedAgent) return;
        webStrand(selected, tp, 14 + (hash(tp.id) % 20), COLORS.teal, 0.22, 0.8);
      });
      const reach = project(selected.angle, S.R * 0.84);
      webStrand(selected, reach, 22, COLORS.purple, 0.14, 0.7);
    }
    ctx.restore();
  }

  function drawWebFlow(t) {
    const fs = S.flowScale || 1;
    const inner = S.R * 0.255;
    const outer = S.R * 0.84;
    const webRot = S.rot * 0.24;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    (S.streamList || []).forEach(function (stream) {
      let p, back, color = stream.color || COLORS.teal;
      if (stream.kind === "spoke") {
        const a = -Math.PI / 2 + stream.index / WEB.spokes * TAU + webRot;
        const u = ((t * stream.speed + stream.phase) % 1 + 1) % 1;
        const radius = inner + (outer - inner) * u;
        p = project(a, radius);
        back = project(a, radius - stream.dir * (outer - inner) * 0.045);
      } else {
        const a = -Math.PI / 2 + stream.phase * TAU + webRot + t * stream.speed;
        const radius = inner + (outer - inner) * (stream.ring + 1) / (WEB.rings + 1);
        p = project(a, radius);
        back = project(a - Math.sign(stream.speed) * 0.06, radius);
      }
      ctx.strokeStyle = rgba(color, 0.1);
      ctx.lineWidth = 0.8 * fs;
      ctx.beginPath(); ctx.moveTo(back.x, back.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      ctx.fillStyle = rgba(color, 0.46);
      ctx.beginPath(); ctx.arc(p.x, p.y, 0.85 * fs, 0, TAU); ctx.fill();
      ctx.fillStyle = rgba(color, 0.07);
      ctx.beginPath(); ctx.arc(p.x, p.y, 3.6 * fs, 0, TAU); ctx.fill();
    });
    ctx.restore();
  }

  function drawOrbitFlow(t) {
    const fs = S.flowScale || 1;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    (S.orbitFlow || []).forEach(function (f) {
      const a = f.angle + t * f.speed;
      const p = project(a, S.R * f.radius);
      const tail = project(a - Math.sign(f.speed) * 0.035, S.R * f.radius);
      ctx.strokeStyle = rgba(f.color, 0.12);
      ctx.lineWidth = 0.7 * fs;
      ctx.beginPath(); ctx.moveTo(tail.x, tail.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      ctx.fillStyle = rgba(f.color, 0.44);
      ctx.beginPath(); ctx.arc(p.x, p.y, f.size * fs, 0, TAU); ctx.fill();
      ctx.fillStyle = rgba(f.color, 0.06);
      ctx.beginPath(); ctx.arc(p.x, p.y, f.size * 4 * fs, 0, TAU); ctx.fill();
    });
    ctx.restore();
  }

  function drawCore(t) {
    const pulse = 1 + Math.sin(t * 1.7) * 0.035;
    const r = 16 + S.R * 0.035;
    const glow = ctx.createRadialGradient(S.cx, S.cy, 0, S.cx, S.cy, r * 5.8);
    glow.addColorStop(0, "rgba(235,255,255,0.95)");
    glow.addColorStop(0.08, "rgba(85,214,194,0.56)");
    glow.addColorStop(0.32, "rgba(85,214,194,0.11)");
    glow.addColorStop(1, "rgba(85,214,194,0)");
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const halo = ctx.createRadialGradient(S.cx, S.cy, r * 0.8, S.cx, S.cy, r * 7.2);
    halo.addColorStop(0, "rgba(85,214,194,0.075)");
    halo.addColorStop(0.42, "rgba(181,140,255,0.022)");
    halo.addColorStop(1, "rgba(85,214,194,0)");
    ctx.fillStyle = halo;
    ctx.beginPath(); ctx.arc(S.cx, S.cy, r * 7.2, 0, TAU); ctx.fill();
    for (let i = 0; i < 3; i += 1) {
      const start = t * 0.22 + i * TAU / 3;
      ctx.beginPath();
      ctx.arc(S.cx, S.cy, r * (1.55 + i * 0.42), start, start + 0.62);
      ctx.strokeStyle = rgba(i === 1 ? COLORS.purple : COLORS.ice, 0.12);
      ctx.lineWidth = 5.5;
      ctx.stroke();
      ctx.strokeStyle = rgba(COLORS.ice, 0.22);
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(S.cx, S.cy);
    ctx.rotate(-0.16);
    for (let i = 0; i < 3; i += 1) {
      const rx = r * (2.15 + i * 0.48);
      const ry = r * (0.52 + i * 0.06);
      ctx.strokeStyle = rgba(i === 0 ? COLORS.teal : COLORS.amber, 0.12 - i * 0.025);
      ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, TAU); ctx.stroke();
      const orbit = t * (0.18 + i * 0.03) + i * 2.1;
      ctx.strokeStyle = rgba(COLORS.ice, 0.22 - i * 0.04);
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, orbit, orbit + 0.7); ctx.stroke();
    }
    for (let i = 0; i < 12; i += 1) {
      const a = t * (0.30 + (i % 3) * 0.05) + i * TAU / 12;
      ctx.fillStyle = rgba(i % 3 ? COLORS.teal : COLORS.amber, 0.36);
      ctx.beginPath(); ctx.arc(Math.cos(a) * r * 2.45, Math.sin(a) * r * 0.62,
        i % 4 ? 0.8 : 1.3, 0, TAU); ctx.fill();
    }
    ctx.restore();
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(S.cx, S.cy, r * 5.8, 0, TAU); ctx.fill();
    // Slow light waves keep the core alive without a sharp strobe.
    for (let i = 0; i < 3; i += 1) {
      const phase = ((t * 0.11 + i / 3) % 1);
      const rr = r * 1.2 + phase * S.R * 0.92;
      ctx.strokeStyle = rgba(i % 2 ? COLORS.purple : COLORS.teal, 0.10 * (1 - phase));
      ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(S.cx, S.cy, rr, 0, TAU); ctx.stroke();
    }
    // star spikes
    for (let i = 0; i < 8; i += 1) {
      const a = t * 0.035 + i / 8 * TAU;
      const len = (i % 2 ? r * 4.8 : r * 8.6) * pulse;
      const w = i % 2 ? 0.025 : 0.012;
      ctx.beginPath();
      ctx.moveTo(S.cx + Math.cos(a - w) * r * 0.8, S.cy + Math.sin(a - w) * r * 0.8);
      ctx.lineTo(S.cx + Math.cos(a) * len, S.cy + Math.sin(a) * len);
      ctx.lineTo(S.cx + Math.cos(a + w) * r * 0.8, S.cy + Math.sin(a + w) * r * 0.8);
      ctx.closePath();
      const sg = ctx.createLinearGradient(S.cx, S.cy, S.cx + Math.cos(a) * len, S.cy + Math.sin(a) * len);
      sg.addColorStop(0, "rgba(232,255,255,0.55)");
      sg.addColorStop(1, "rgba(85,214,194,0)");
      ctx.fillStyle = sg;
      ctx.fill();
    }
    // accretion particles
    S.coreParticles.forEach(function (p) {
      const a = p.angle + t * p.speed;
      const rr = r * p.radius;
      ctx.fillStyle = rgba(p.radius < 0.7 ? COLORS.amber : COLORS.teal, 0.28 + p.size * 0.13);
      ctx.beginPath(); ctx.arc(S.cx + Math.cos(a) * rr, S.cy + Math.sin(a) * rr * S.tilt, p.size, 0, TAU); ctx.fill();
    });
    // core orb
    ctx.globalCompositeOperation = "source-over";
    const orb = ctx.createRadialGradient(S.cx - r * 0.35, S.cy - r * 0.4, r * 0.05, S.cx, S.cy, r * 1.2);
    orb.addColorStop(0, "#ffffff");
    orb.addColorStop(0.18, "#d6fff8");
    orb.addColorStop(0.5, "#55d6c2");
    orb.addColorStop(0.85, "#0a6f69");
    orb.addColorStop(1, "rgba(2,18,20,0.25)");
    ctx.fillStyle = orb;
    ctx.beginPath(); ctx.arc(S.cx, S.cy, r, 0, TAU); ctx.fill();
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = rgba(COLORS.teal, 0.7); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(S.cx, S.cy, r + 4, 0, TAU); ctx.stroke();
    // progress ring
    const pct = clamp((S.model && S.model.stats && S.model.stats.completion) || 0, 0, 100) / 100;
    ctx.strokeStyle = rgba(COLORS.ice, 0.14); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(S.cx, S.cy, r + 9, -Math.PI / 2, TAU - Math.PI / 2); ctx.stroke();
    ctx.strokeStyle = COLORS.teal;
    ctx.shadowColor = COLORS.teal; ctx.shadowBlur = 12; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(S.cx, S.cy, r + 9, -Math.PI / 2, -Math.PI / 2 + pct * TAU); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.restore();
  }

  // The readout is drawn after bloom so the number stays crisp while the core
  // behind it keeps its soft halo. HUD text should never be filtered by glow.
  function drawCoreReadout() {
    if (!S.model || !ctx) return;
    const r = 16 + S.R * 0.035;
    const pct = clamp((S.model.stats && S.model.stats.completion) || 0, 0, 100) / 100;
    ctx.save();
    ctx.textAlign = "center";
    ctx.fillStyle = "#e8ffff";
    ctx.font = "600 " + Math.max(9, Math.min(15, S.R * 0.036)) + "px " + FONT_MONO;
    ctx.fillText(Math.round(pct * 100) + "%", S.cx, S.cy + r + 28);
    ctx.fillStyle = "rgba(127,208,189,.82)";
    ctx.font = "500 6px " + FONT_MONO;
    ctx.fillText("MISSION CORE", S.cx, S.cy + r + 38);
    ctx.fillStyle = "rgba(143,180,200,.68)";
    ctx.font = "500 5.4px " + FONT_MONO;
    ctx.fillText("DATA FLOW " + String(S.flowCount || 0) + " PKT", S.cx, S.cy + r + 47);
    ctx.restore();
  }

  // ---------- links / nodes / agents ----------
  function curvePoint(p1, p2, c, t) {
    const mt = 1 - t;
    return {
      x: mt * mt * p1.x + 2 * mt * t * c.x + t * t * p2.x,
      y: mt * mt * p1.y + 2 * mt * t * c.y + t * t * p2.y
    };
  }

  function linkGeometry(link) {
    const a = S.agentPos[link.a] || S.taskPos[link.a] || S.outerPos[link.a];
    const b = S.agentPos[link.b] || S.taskPos[link.b] || S.outerPos[link.b];
    if (!a || !b) return null;
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.max(1, Math.hypot(dx, dy));
    const bend = (hash(link.a + link.b) % 2 ? 1 : -1) * Math.min(len * 0.18, 34);
    const c = { x: (a.x + b.x) / 2 + (-dy / len) * bend, y: (a.y + b.y) / 2 + (dx / len) * bend };
    return { a: a, b: b, c: c, len: len };
  }

  function drawLinks(t) {
    const selected = S.selectedAgent || S.selectedTask;
    ctx.save();
    S.linkList.forEach(function (link) {
      const g = linkGeometry(link);
      if (!g) return;
      let color = COLORS.teal, alpha = 0.14, width = 0.55, dash = [];
      if (link.kind === "task") {
        const task = S.taskPos[link.b] ? S.taskPos[link.b].data : null;
        color = task ? task.color : COLORS.teal;
        alpha = task && task.status === "blocked" ? 0.34 : task && (task.status === "running" || task.status === "review") ? 0.28 : 0.12;
        width = task && task.status !== "done" ? 0.9 : 0.6;
      } else if (link.kind === "dependency") {
        color = COLORS.amber; alpha = 0.1; width = 0.5; dash = [2, 5];
      } else if (link.kind === "neural") {
        color = COLORS.purple; alpha = 0.075 + link.weight * 0.04; width = 0.45;
      }
      if (selected && (link.a === selected || link.b === selected)) { alpha += 0.25; width += 0.55; }
      ctx.setLineDash(dash);
      const grad = ctx.createLinearGradient(g.a.x, g.a.y, g.b.x, g.b.y);
      grad.addColorStop(0, rgba(COLORS.teal, alpha * 1.15));
      grad.addColorStop(0.45, rgba(color, alpha));
      grad.addColorStop(1, rgba(color, alpha * 0.32));
      ctx.strokeStyle = grad;
      ctx.lineWidth = width;
      ctx.beginPath(); ctx.moveTo(g.a.x, g.a.y); ctx.quadraticCurveTo(g.c.x, g.c.y, g.b.x, g.b.y); ctx.stroke();
      if (link.kind === "task" && !S.reduced) {
        const task = S.taskPos[link.b] ? S.taskPos[link.b].data : null;
        if (task && task.status !== "done") {
          ctx.setLineDash([1, 7]);
          ctx.lineDashOffset = -t * 24;
          ctx.strokeStyle = rgba(color, 0.42);
          ctx.lineWidth = Math.max(0.7, width * 0.9);
          ctx.beginPath(); ctx.moveTo(g.a.x, g.a.y); ctx.quadraticCurveTo(g.c.x, g.c.y, g.b.x, g.b.y); ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      // synapse endpoints
      ctx.fillStyle = rgba(color, alpha * 1.5);
      ctx.beginPath(); ctx.arc(g.a.x, g.a.y, width + 0.7, 0, TAU); ctx.fill();
      ctx.beginPath(); ctx.arc(g.b.x, g.b.y, width + 0.7, 0, TAU); ctx.fill();
    });
    // Flowing packets: multiple lanes per link, each with a short comet tail.
    if (!S.paused && !S.reduced) {
      const fs = S.flowScale || 1;
      ctx.globalCompositeOperation = "lighter";
      S.pulseList.forEach(function (p) {
        const g = linkGeometry(p.link);
        if (!g) return;
        const ph = ((t * p.speed + p.phase) % 1);
        const task = p.link.kind === "task" && S.taskPos[p.link.b] ? S.taskPos[p.link.b].data : null;
        const color = task ? task.color : p.link.kind === "dependency" ? COLORS.amber : p.link.kind === "neural" ? COLORS.purple : COLORS.teal;
        if (p._last != null && ph < p._last && S.flares.length < 42) {
          S.flares.push({ x: g.b.x, y: g.b.y, color: color, born: t, size: task ? 12 : 8 });
        }
        p._last = ph;
        const points = [];
        for (let k = 3; k >= 0; k -= 1) {
          const u = (ph - k * (p.tail || 0.02) + 1) % 1;
          points.push(curvePoint(g.a, g.b, g.c, u));
        }
        ctx.strokeStyle = rgba(color, 0.18);
        ctx.lineWidth = 1.05 * fs;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let k = 1; k < points.length; k += 1) ctx.lineTo(points[k].x, points[k].y);
        ctx.stroke();
        for (let k = 0; k < points.length - 1; k += 1) {
          ctx.fillStyle = rgba(color, 0.09 + k * 0.035);
          ctx.beginPath(); ctx.arc(points[k].x, points[k].y, (1.1 + k * 0.28) * fs, 0, TAU); ctx.fill();
        }
        const pos = points[points.length - 1];
        ctx.fillStyle = rgba(color, 0.82);
        ctx.beginPath(); ctx.arc(pos.x, pos.y, (1.15 + (1 - ph) * 0.75) * fs, 0, TAU); ctx.fill();
        ctx.fillStyle = rgba(color, 0.15);
        ctx.beginPath(); ctx.arc(pos.x, pos.y, 5.2 * fs, 0, TAU); ctx.fill();
      });
      ctx.globalCompositeOperation = "source-over";
    }
    ctx.restore();
  }

  function drawTaskNode(p, t) {
    const task = p.data;
    const r = 5.4 + task.priority * 0.55;
    const color = task.color || stateColor(task.status);
    const focus = S.selectedTask === task.id || (S.hover && S.hover.type === "task" && S.hover.id === task.id);
    // Archived work is a calm tick on the orbit, not another competing glyph.
    // Hover / selection still expands it into the full node.
    if (task.status === "done" && !focus) {
      ctx.save();
      ctx.fillStyle = rgba(color, 0.3);
      ctx.beginPath(); ctx.arc(p.x, p.y, 1.6, 0, TAU); ctx.fill();
      ctx.strokeStyle = rgba(color, 0.12);
      ctx.lineWidth = 0.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, 4.4, 0, TAU); ctx.stroke();
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.translate(p.x, p.y);
    const alpha = 0.62 + p.depth * 0.3;
    ctx.globalAlpha = alpha;
    ctx.rotate(Math.PI / 4 + t * (task.status === "running" ? 0.3 : 0.04));
    ctx.fillStyle = rgba(color, task.status === "done" ? 0.2 : 0.45);
    ctx.strokeStyle = rgba(color, 0.9);
    ctx.lineWidth = focus ? 1.6 : 0.9;
    ctx.beginPath(); ctx.rect(-r, -r, r * 2, r * 2); ctx.fill(); ctx.stroke();
    ctx.rotate(-Math.PI / 4 - t * (task.status === "running" ? 0.3 : 0.04));
    if (task.status === "running" || task.status === "review") {
      ctx.strokeStyle = rgba(color, 0.7);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(0, 0, r + 5, -Math.PI / 2, -Math.PI / 2 + clamp(task.progress, 0, 100) / 100 * TAU);
      ctx.stroke();
    }
    if (task.status === "blocked") {
      ctx.strokeStyle = rgba(COLORS.red, 0.5);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(0, 0, r + 6 + Math.sin(t * 3) * 1.5, 0, TAU); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    if (focus) {
      ctx.strokeStyle = rgba(COLORS.ice, 0.7);
      ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.arc(0, 0, r + 12, 0, TAU); ctx.stroke();
    }
    ctx.restore();
    if (focus) {
      drawNodeLabel(p, short(task.title, 24), task.statusLabel + " " + Math.round(task.progress) + "%", color, focus);
    }
  }

  function drawGateNode(p, t) {
    const g = p.data;
    const color = g.color || stateColor(g.status);
    const focus = S.hover && S.hover.type === "gate" && S.hover.id === g.key;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(Math.PI / 6);
    ctx.fillStyle = rgba(color, 0.16);
    ctx.strokeStyle = rgba(color, focus ? 0.95 : 0.5);
    ctx.lineWidth = focus ? 1.4 : 0.8;
    ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(8, -4); ctx.lineTo(8, 4); ctx.lineTo(0, 9); ctx.lineTo(-8, 4); ctx.lineTo(-8, -4); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.rotate(-Math.PI / 6);
    ctx.fillStyle = rgba(color, 0.9);
    ctx.font = "600 6px " + FONT_MONO;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(String((g.label || "").slice(0, 1)), 0, 0.5);
    ctx.restore();
    ctx.save();
    ctx.font = "600 5.8px " + FONT_MONO;
    ctx.textAlign = "center";
    ctx.fillStyle = rgba(color, 0.78);
    ctx.fillText(g.label + " · " + String(g.status).toUpperCase(), p.x, p.y + 17);
    ctx.restore();
  }

  function drawNodeLabel(p, title, sub, color, focus, yOffset) {
    const x = p.x;
    const y = p.y + (yOffset || 16);
    ctx.save();
    ctx.font = "500 " + (focus ? 8 : 6.3) + "px " + FONT_MONO;
    const w = Math.min(130, Math.max(ctx.measureText(title).width + 18, 44));
    const h = sub ? 22 : 14;
    ctx.fillStyle = "rgba(2,9,13,0.82)";
    ctx.strokeStyle = rgba(color, focus ? 0.55 : 0.18);
    ctx.lineWidth = 0.7;
    roundRect(x - w / 2, y, w, h, 3);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = focus ? "#eaffff" : "#a9cbd4";
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(title, x, y + (sub ? 7 : 7));
    if (sub) {
      ctx.fillStyle = rgba(color, 0.8);
      ctx.font = "500 5.2px " + FONT_MONO;
      ctx.fillText(sub, x, y + 16);
    }
    ctx.restore();
  }

  function strokeTapered(p0, c1, c2, p3, width, color, alpha) {
    const steps = 10;
    ctx.lineCap = "round";
    for (let i = 0; i < steps; i += 1) {
      const t0 = i / steps;
      const t1 = (i + 1) / steps;
      const a = bezierPoint(p0, c1, c2, p3, t0);
      const b = bezierPoint(p0, c1, c2, p3, t1);
      ctx.strokeStyle = rgba(color, alpha * (1 - t0 * 0.5));
      ctx.lineWidth = Math.max(0.5, width * (1 - t0 * 0.68));
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
  }

  function octoArmsFor(agent) {
    if (!S.octoArms) S.octoArms = {};
    if (!S.octoArms[agent.id]) {
      S.octoArms[agent.id] = Array.from({ length: 8 }, function (_, i) {
        const phase = i * 1.37 + (hash(agent.id) % 97) / 19;
        const base = (i - 3.5) * 0.46;
        const points = [];
        for (let k = 0; k < 8; k += 1) {
          const r = 0.46 + k * 0.46;
          const ang = base + Math.sin(phase + k * 0.5) * 0.16 + k * 0.06;
          points.push({ x: Math.cos(ang) * r, y: Math.sin(ang) * r, px: Math.cos(ang) * r, py: Math.sin(ang) * r });
        }
        return { phase: phase, points: points };
      });
    }
    return S.octoArms[agent.id];
  }

  function updateOctoArms(agent, arms, t, status) {
    const active = status === "running" ? 1.25 : status === "blocked" ? 0.55 : 0.92;
    // Segment length matches the target spacing, so Verlet does not stretch
    // the chain into sharp kinks. The result is a soft, continuous curl.
    const seg = 0.49;
    arms.forEach(function (arm, i) {
      const base = (i - 3.5) * 0.46 + Math.sin(t * 0.5 + i * 1.3) * 0.025;
      const anchor = arm.points[0];
      anchor.x = Math.cos(base) * 0.55;
      anchor.y = Math.sin(base) * 0.55;
      anchor.px = anchor.x; anchor.py = anchor.y;
      for (let k = 1; k < arm.points.length; k += 1) {
        const point = arm.points[k];
        const vx = (point.x - point.px) * (0.86 - active * 0.02);
        const vy = (point.y - point.py) * (0.86 - active * 0.02);
        point.px = point.x; point.py = point.y;
        const targetR = (0.46 + k * 0.46) * (1 + Math.sin(t * 1.1 + arm.phase + k * 0.4) * 0.03);
        // A cumulative curl (not per-segment noise) gives the arm an octopus
        // spiral: gentle at the mantle, curling further toward the tip.
        const targetAng = base +
          Math.sin(t * (0.65 + active * 0.22) + arm.phase + k * 0.22) * 0.14 +
          Math.sin(t * 0.45 + arm.phase + k * 0.25) * 0.06 +
          k * 0.09;
        const tx = Math.cos(targetAng) * targetR;
        const ty = Math.sin(targetAng) * targetR;
        point.x += vx + (tx - point.x) * (0.018 + active * 0.006) +
          Math.cos(targetAng + Math.PI / 2) * Math.sin(t * 2.4 + arm.phase + k * 0.4) * 0.004;
        point.y += vy + (ty - point.y) * (0.018 + active * 0.006) +
          Math.sin(targetAng + Math.PI / 2) * Math.sin(t * 2.1 + arm.phase + k * 0.4) * 0.004;
      }
      for (let pass = 0; pass < 2; pass += 1) {
        for (let k = 1; k < arm.points.length; k += 1) {
          const a = arm.points[k - 1];
          const b = arm.points[k];
          const dx = b.x - a.x, dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.0001;
          const correction = (dist - seg) / dist;
          b.x -= dx * correction * 0.55;
          b.y -= dy * correction * 0.55;
          if (k > 1) {
            a.x += dx * correction * 0.45;
            a.y += dy * correction * 0.45;
          }
        }
        anchor.x = Math.cos(base) * 0.55;
        anchor.y = Math.sin(base) * 0.55;
      }
      for (let k = 1; k < arm.points.length; k += 1) {
        const point = arm.points[k];
        const radius = Math.hypot(point.x, point.y) || 1;
        if (radius > 4.0) {
          point.x = point.x / radius * 4.0;
          point.y = point.y / radius * 4.0;
        }
      }
    });
  }

  function catmullRom(p0, p1, p2, p3, u) {
    const u2 = u * u;
    const u3 = u2 * u;
    return {
      x: 0.5 * (2 * p1.x + (-p0.x + p2.x) * u +
        (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * u2 +
        (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * u3),
      y: 0.5 * (2 * p1.y + (-p0.y + p2.y) * u +
        (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * u2 +
        (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * u3)
    };
  }

  function smoothArmPoints(points, samples) {
    const out = [];
    for (let i = 0; i < points.length - 1; i += 1) {
      const p0 = points[Math.max(0, i - 1)];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[Math.min(points.length - 1, i + 2)];
      for (let s = 0; s < samples; s += 1) {
        out.push(catmullRom(p0, p1, p2, p3, s / samples));
      }
    }
    out.push(points[points.length - 1]);
    return out;
  }

  function drawOctoArms(p, bodyR, color, selected, t) {
    const agent = p.data;
    const arms = octoArmsFor(agent);
    updateOctoArms(agent, arms, t, agent.status);
    const scale = p.scale;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(Math.atan2(p.y - S.cy, p.x - S.cx));
    // One radial gradient shared by all arms: dense at the mantle, fading
    // toward the tips. Each arm is a smooth Catmull-Rom ribbon, not segments.
    const armGrad = ctx.createRadialGradient(0, 0, bodyR * 0.35, 0, 0, bodyR * 4.2);
    armGrad.addColorStop(0, rgba(color, selected ? 0.7 : 0.5));
    armGrad.addColorStop(0.55, rgba(color, selected ? 0.48 : 0.31));
    armGrad.addColorStop(1, rgba(color, 0.06));
    arms.forEach(function (arm) {
      const points = smoothArmPoints(arm.points, 3);
      const left = [];
      const right = [];
      for (let k = 0; k < points.length; k += 1) {
        const prev = points[Math.max(0, k - 1)];
        const next = points[Math.min(points.length - 1, k + 1)];
        const dx = next.x - prev.x;
        const dy = next.y - prev.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const frac = k / Math.max(1, points.length - 1);
        const half = Math.max(0.35, (3.7 - frac * 3.05) * scale);
        const x = points[k].x * bodyR;
        const y = points[k].y * bodyR;
        left.push({ x: x + nx * half, y: y + ny * half });
        right.push({ x: x - nx * half, y: y - ny * half });
      }
      ctx.beginPath();
      ctx.moveTo(left[0].x, left[0].y);
      for (let k = 1; k < left.length; k += 1) ctx.lineTo(left[k].x, left[k].y);
      for (let k = right.length - 1; k >= 0; k -= 1) ctx.lineTo(right[k].x, right[k].y);
      ctx.closePath();
      ctx.fillStyle = armGrad;
      ctx.fill();
      ctx.strokeStyle = rgba(COLORS.void, selected ? 0.42 : 0.3);
      ctx.lineWidth = 0.7;
      ctx.stroke();
      const tip = points[points.length - 1];
      const tipX = tip.x * bodyR, tipY = tip.y * bodyR;
      const glow = ctx.createRadialGradient(tipX, tipY, 0, tipX, tipY, Math.max(4, bodyR * 0.45));
      glow.addColorStop(0, rgba(color, 0.2));
      glow.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(tipX, tipY, Math.max(4, bodyR * 0.45), 0, TAU); ctx.fill();
      ctx.fillStyle = rgba(COLORS.ice, 0.4);
      ctx.beginPath(); ctx.arc(tipX, tipY, Math.max(0.6, widthSafe(scale) * 0.5), 0, TAU); ctx.fill();
    });
    ctx.restore();
  }

  function widthSafe(scale) {
    return Math.max(1, 1.8 * scale);
  }

  function drawAgent(p, t) {
    const a = p.data;
    const selected = S.selectedAgent === a.id;
    const hovered = S.hover && S.hover.type === "agent" && S.hover.id === a.id;
    const scale = p.scale * (selected ? 1.12 : hovered ? 1.05 : 1);
    const bodyR = 12.5 * scale + (S.W < 680 ? 2 : 2);
    // Crew identity is a subtle tint, not a rainbow. The bright color on the
    // canvas is reserved for state (running / review / blocked).
    const color = calmColor(a.color || COLORS.teal, 0.7);
    const status = a.status || "standby";
    const scolor = stateColor(status);
    const outward = Math.atan2(p.y - S.cy, p.x - S.cx);
    const alpha = 0.72 + p.depth * 0.28;
    ctx.save();
    ctx.globalAlpha = alpha;
    // Orbital motion trail: a short fading wake behind each hybrid.
    const trailDir = S.autoRot >= 0 ? -1 : 1;
    const trailLen = status === "running" ? 7 : status === "review" ? 5 : 3;
    ctx.globalCompositeOperation = "lighter";
    for (let i = 1; i <= trailLen; i += 1) {
      const q = project(p.angle + trailDir * i * 0.014, p.radius);
      const fade = (1 - i / (trailLen + 1));
      ctx.fillStyle = rgba(color, fade * (status === "running" ? 0.08 : 0.04));
      ctx.beginPath(); ctx.arc(q.x, q.y, Math.max(0.5, (bodyR * 0.22) * fade), 0, TAU); ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
    // Octopus mantle: the elongated hood behind the head marks this node as
    // an agent, not a courier. Spiders are the separate delivery layer below.
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(outward);
    const mantle = ctx.createLinearGradient(-bodyR * 1.6, 0, bodyR * 0.5, 0);
    mantle.addColorStop(0, rgba(color, 0.06));
    mantle.addColorStop(0.55, rgba(color, selected ? 0.32 : 0.2));
    mantle.addColorStop(1, rgba(color, 0.05));
    const breathe = 1 + Math.sin(t * 0.85 + (hash(a.id) % 11)) * 0.04;
    ctx.scale(breathe, 1 + Math.cos(t * 0.7 + (hash(a.id) % 7)) * 0.025);
    ctx.fillStyle = mantle;
    ctx.strokeStyle = rgba(color, selected ? 0.8 : 0.42);
    ctx.lineWidth = Math.max(0.7, 0.9 * scale);
    ctx.beginPath();
    ctx.ellipse(-bodyR * 0.72, 0, bodyR * 1.35, bodyR * 0.92, 0, 0, TAU);
    ctx.fill(); ctx.stroke();
    ctx.strokeStyle = rgba(COLORS.ice, selected ? 0.4 : 0.16);
    ctx.lineWidth = 0.55;
    ctx.beginPath();
    ctx.ellipse(-bodyR * 0.9, -bodyR * 0.08, bodyR * 0.78, bodyR * 0.5, -0.2, Math.PI * 0.9, Math.PI * 1.6);
    ctx.stroke();
    ctx.restore();
    drawOctoArms(p, bodyR, color, selected, t);
    // aura
    const aura = ctx.createRadialGradient(p.x, p.y, bodyR * 0.5, p.x, p.y, bodyR * 3);
    aura.addColorStop(0, rgba(color, selected ? 0.14 : 0.06));
    aura.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = aura;
    ctx.beginPath(); ctx.arc(p.x, p.y, bodyR * 3, 0, TAU); ctx.fill();
    // body orb
    const orb = ctx.createRadialGradient(p.x - bodyR * 0.35, p.y - bodyR * 0.42, bodyR * 0.1, p.x, p.y, bodyR);
    orb.addColorStop(0, "#cfeff2");
    orb.addColorStop(0.15, color);
    orb.addColorStop(0.66, rgba(color, 0.72));
    orb.addColorStop(1, "rgba(2,12,17,0.95)");
    ctx.fillStyle = orb;
    ctx.strokeStyle = rgba(color, 0.9);
    ctx.lineWidth = selected ? 1.8 : 0.9;
    ctx.beginPath(); ctx.arc(p.x, p.y, bodyR, 0, TAU); ctx.fill(); ctx.stroke();
    // Glass shell: a specular highlight and a short rim light make the orb
    // read as a lens instead of a flat filled circle.
    const glass = ctx.createRadialGradient(p.x - bodyR * 0.48, p.y - bodyR * 0.52,
      0, p.x, p.y, bodyR * 1.05);
    glass.addColorStop(0, "rgba(255,255,255,0.22)");
    glass.addColorStop(0.32, "rgba(220,255,250,0.08)");
    glass.addColorStop(1, "rgba(220,255,250,0)");
    ctx.fillStyle = glass;
    ctx.beginPath(); ctx.arc(p.x, p.y, bodyR, 0, TAU); ctx.fill();
    ctx.strokeStyle = rgba(COLORS.ice, selected ? 0.6 : 0.34);
    ctx.lineWidth = 0.8;
    ctx.beginPath(); ctx.arc(p.x, p.y, bodyR * 0.84, -2.35, -1.05); ctx.stroke();
    ctx.fillStyle = "rgba(235,252,255,0.62)";
    ctx.beginPath(); ctx.arc(p.x - bodyR * 0.22, p.y - bodyR * 0.28, Math.max(0.8, bodyR * 0.07), 0, TAU); ctx.fill();
    // eyes: two calm lens points, no extra speckle
    const eyeY = p.y - bodyR * 0.18;
    ctx.fillStyle = "#e8f7fa";
    ctx.beginPath(); ctx.arc(p.x - bodyR * 0.3, eyeY, Math.max(1.1, bodyR * 0.1), 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(p.x + bodyR * 0.3, eyeY, Math.max(1.1, bodyR * 0.1), 0, TAU); ctx.fill();
    ctx.fillStyle = "#041015";
    ctx.beginPath(); ctx.arc(p.x - bodyR * 0.27, eyeY + 0.3, Math.max(0.5, bodyR * 0.04), 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(p.x + bodyR * 0.33, eyeY + 0.3, Math.max(0.5, bodyR * 0.04), 0, TAU); ctx.fill();
    // progress arc
    ctx.strokeStyle = rgba(scolor, 0.9);
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(p.x, p.y, bodyR + 4.5, -Math.PI / 2, -Math.PI / 2 + clamp(a.progress, 0, 100) / 100 * TAU); ctx.stroke();
    ctx.fillStyle = rgba(scolor, 0.9);
    ctx.beginPath(); ctx.arc(p.x, p.y, 1.8, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
    // selected brackets
    if (selected) {
      ctx.strokeStyle = rgba(COLORS.ice, 0.75);
      ctx.lineWidth = 1;
      const b = bodyR + 12;
      for (let i = 0; i < 4; i += 1) {
        const sx = p.x + (i % 2 ? b : -b);
        const sy = p.y + (i < 2 ? -b : b);
        ctx.beginPath();
        ctx.moveTo(sx, sy + (i < 2 ? 6 : -6)); ctx.lineTo(sx, sy); ctx.lineTo(sx + (i % 2 ? -6 : 6), sy);
        ctx.stroke();
      }
    }
    // labels
    const showLabel = hovered || (selected && (S.agentLabel || S.W < 680));
    if (showLabel) {
      const lx = p.x + Math.cos(outward) * (bodyR + 24);
      const ly = p.y + Math.sin(outward) * (bodyR + 24);
      ctx.strokeStyle = rgba(color, selected ? 0.5 : 0.2);
      ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(p.x + Math.cos(outward) * (bodyR + 4), p.y + Math.sin(outward) * (bodyR + 4)); ctx.lineTo(lx, ly); ctx.stroke();
      const align = Math.cos(outward) > 0.22 ? "left" : Math.cos(outward) < -0.22 ? "right" : "center";
      const name = selected || hovered ? a.name : short(a.name, 10);
      const role = a.roleLabel + " · " + a.statusLabel;
      ctx.font = "600 " + (selected ? 10 : 8.2) + "px " + FONT_UI;
      const nw = ctx.measureText(name).width;
      ctx.font = "500 5.6px " + FONT_MONO;
      const rw = ctx.measureText(role).width;
      const w = Math.max(nw, rw) + 12;
      const x = align === "left" ? lx : align === "right" ? lx - w : lx - w / 2;
      const y = ly - 9;
      ctx.fillStyle = "rgba(2,9,14,0.78)";
      ctx.strokeStyle = rgba(color, selected ? 0.45 : 0.15);
      ctx.lineWidth = 0.6;
      roundRect(x, y, w, 22, 3); ctx.fill(); ctx.stroke();
      ctx.textAlign = "left"; ctx.textBaseline = "middle";
      ctx.fillStyle = selected ? "#f3ffff" : "#c2e1e8";
      ctx.font = "600 " + (selected ? 9.5 : 7.8) + "px " + FONT_UI;
      ctx.fillText(name, x + 6, y + 8);
      ctx.fillStyle = rgba(color, 0.85);
      ctx.font = "500 5.2px " + FONT_MONO;
      ctx.fillText(short(role, 20), x + 6, y + 16.5);
    }
    ctx.restore();
  }

  function bezierPoint(p0, p1, p2, p3, t) {
    const mt = 1 - t;
    return {
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y
    };
  }

  function drawOuterNodes(t) {
    (S.outerList || []).forEach(function (p) {
      const e = p.data;
      const color = e.status === "blocked" ? COLORS.red :
        e.kind === "artifact" ? COLORS.amber :
        e.kind === "code" ? COLORS.green :
        e.kind === "approval" ? COLORS.amber :
        e.kind === "task" ? COLORS.teal : COLORS.purple;
      const pulse = 1 + Math.sin(t * 2 + hash(e.id) % 7) * 0.14;
      ctx.fillStyle = rgba(color, 0.34);
      ctx.beginPath(); ctx.arc(p.x, p.y, 1.9 * pulse * p.scale, 0, TAU); ctx.fill();
      ctx.strokeStyle = rgba(color, 0.1);
      ctx.lineWidth = 0.55;
      ctx.beginPath(); ctx.arc(p.x, p.y, 4.8 * p.scale, 0, TAU); ctx.stroke();
      if (S.hover && S.hover.type === "event" && S.hover.id === e.id) {
        drawNodeLabel(p, short(e.title, 30), e.actorName || e.kind, color, true, 10);
      }
    });
    (Object.values(S.missionPos || {})).forEach(function (p) {
      const m = p.data;
      const current = m.id === S.selectedMission;
      ctx.fillStyle = rgba(current ? COLORS.teal : "#7d9baa", current ? 0.85 : 0.35);
      ctx.beginPath(); ctx.arc(p.x, p.y, current ? 2.6 : 1.5, 0, TAU); ctx.fill();
      if (current || (S.hover && S.hover.type === "mission" && S.hover.id === m.id)) {
        ctx.fillStyle = rgba(current ? "#c9fff8" : "#6f909e", current ? 0.7 : 0.4);
        ctx.font = "500 6px " + FONT_MONO;
        ctx.textAlign = "center";
        ctx.fillText(short(m.title, 16), p.x, p.y + 10);
      }
    });
  }

  function codeCurve(a, b, bend) {
    if (!a || !b) return null;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const lift = Math.min(86, len * 0.28) * (bend || 1);
    return {
      p0: { x: a.x, y: a.y },
      c: {
        x: (a.x + b.x) / 2 + (-dy / len) * lift,
        y: (a.y + b.y) / 2 + (dx / len) * lift
      },
      p3: { x: b.x, y: b.y }
    };
  }

  function drawCodeUplinks(t) {
    if (!(S.codeLinks || []).length) return;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    S.codeLinks.forEach(function (link, i) {
      const a = S.taskPos[link.a] || S.agentPos[link.a];
      const b = S.codePos[link.b];
      const curve = codeCurve(a, b, i % 2 ? -1 : 1);
      if (!curve) return;
      const color = link.run.color || COLORS.teal;
      const active = link.run.status === "running" || link.run.status === "review";
      ctx.strokeStyle = rgba(color, active ? 0.28 : 0.14);
      ctx.lineWidth = link.run.status === "running" ? 1.2 : 0.75;
      ctx.setLineDash([2.5, 5]);
      ctx.lineDashOffset = -t * (active ? 18 : 7);
      ctx.beginPath();
      ctx.moveTo(curve.p0.x, curve.p0.y);
      ctx.quadraticCurveTo(curve.c.x, curve.c.y, curve.p3.x, curve.p3.y);
      ctx.stroke();
      ctx.setLineDash([]);
      const packets = active ? 2 : 1;
      for (let j = 0; j < packets; j += 1) {
        const u = (t * (0.16 + j * 0.02) + i * 0.19 + j * 0.43) % 1;
        const mt = 1 - u;
        const x = mt * mt * curve.p0.x + 2 * mt * u * curve.c.x + u * u * curve.p3.x;
        const y = mt * mt * curve.p0.y + 2 * mt * u * curve.c.y + u * u * curve.p3.y;
        const glow = ctx.createRadialGradient(x, y, 0, x, y, 6);
        glow.addColorStop(0, rgba(color, 0.7));
        glow.addColorStop(1, rgba(color, 0));
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(x, y, 6, 0, TAU); ctx.fill();
      }
    });
    ctx.restore();
  }

  function drawApprovalLinks(t) {
    if (!(S.approvalList || []).length) return;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    S.approvalList.forEach(function (p, i) {
      const task = S.taskPos[p.data.taskId];
      const anchor = task || { x: S.cx, y: S.cy };
      const curve = codeCurve(anchor, p, i % 2 ? 1 : -1);
      if (!curve) return;
      const color = p.data.color || COLORS.amber;
      ctx.strokeStyle = rgba(color, 0.25);
      ctx.lineWidth = 0.8;
      ctx.setLineDash([1.5, 5]);
      ctx.lineDashOffset = -t * 11;
      ctx.beginPath();
      ctx.moveTo(curve.p0.x, curve.p0.y);
      ctx.quadraticCurveTo(curve.c.x, curve.c.y, curve.p3.x, curve.p3.y);
      ctx.stroke();
      ctx.setLineDash([]);
      const u = (t * 0.1 + i * 0.31) % 1;
      const mt = 1 - u;
      const x = mt * mt * curve.p0.x + 2 * mt * u * curve.c.x + u * u * curve.p3.x;
      const y = mt * mt * curve.p0.y + 2 * mt * u * curve.c.y + u * u * curve.p3.y;
      ctx.fillStyle = rgba(color, 0.75);
      ctx.beginPath(); ctx.arc(x, y, 1.6, 0, TAU); ctx.fill();
    });
    ctx.restore();
  }

  function drawCodeNode(p, t) {
    const run = p.data;
    const color = run.color || COLORS.teal;
    const focus = S.selectedCode === run.id ||
      (S.hover && S.hover.type === "code" && S.hover.id === run.id);
    // Shipped runs keep a small diamond tick; only live work earns a full node.
    if (run.status === "done" && !focus) {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.PI / 4);
      ctx.strokeStyle = rgba(color, 0.22);
      ctx.lineWidth = 0.7;
      const tick = 2.8 * p.scale;
      ctx.strokeRect(-tick, -tick, tick * 2, tick * 2);
      ctx.restore();
      return;
    }
    const active = run.status === "running";
    const review = run.status === "review";
    const pulse = 1 + Math.sin(t * 2.2 + hash(run.id) % 9) * 0.08;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.globalAlpha = 0.72 + p.depth * 0.24;
    if (active || review) {
      ctx.strokeStyle = rgba(color, active ? 0.32 : 0.22);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(0, 0, (12 + Math.sin(t * 2 + 1) * 1.6) * p.scale * pulse, 0, TAU);
      ctx.stroke();
    }
    ctx.rotate(Math.PI / 4);
    const r = (active ? 7 : 6) * p.scale;
    ctx.fillStyle = rgba(color, active ? 0.32 : 0.16);
    ctx.strokeStyle = rgba(color, focus ? 1 : 0.68);
    ctx.lineWidth = focus ? 1.7 : 0.9;
    ctx.beginPath(); ctx.rect(-r, -r, r * 2, r * 2); ctx.fill(); ctx.stroke();
    ctx.rotate(-Math.PI / 4);
    ctx.fillStyle = rgba(COLORS.ice, 0.82);
    ctx.font = "700 " + Math.max(4.8, 6.2 * p.scale) + "px " + FONT_MONO;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("</>", 0, 0.5);
    if (run.checkpoint) {
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = rgba(COLORS.ice, 0.86);
      ctx.strokeStyle = rgba(color, 0.9);
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(9 * p.scale, -11 * p.scale);
      ctx.lineTo(13 * p.scale, -7 * p.scale);
      ctx.lineTo(9 * p.scale, -3 * p.scale);
      ctx.lineTo(5 * p.scale, -7 * p.scale);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.rotate(-Math.PI / 4);
    }
    if (run.comments) {
      for (let i = 0; i < Math.min(3, run.comments); i += 1) {
        const a = t * 0.9 + i * (TAU / 3);
        const cx = Math.cos(a) * (14 + p.scale * 2);
        const cy = Math.sin(a) * (8 + p.scale);
        ctx.fillStyle = rgba(COLORS.amber, 0.85);
        ctx.beginPath(); ctx.arc(cx, cy, 1.35, 0, TAU); ctx.fill();
      }
    }
    ctx.restore();
    if (focus) {
      drawNodeLabel(p, short(run.branch || run.title, 24),
        run.statusLabel + " · " + run.diffFiles + "F +" + run.add + "/-" + run.del, color, focus, 13);
    }
    if (focus) {
      ctx.save();
      ctx.strokeStyle = rgba(COLORS.ice, 0.72);
      ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.arc(p.x, p.y, 18 + p.scale * 3, 0, TAU); ctx.stroke();
      ctx.restore();
    }
  }

  function drawCodeNodes(t) {
    (S.codeList || []).forEach(function (p) { drawCodeNode(p, t); });
  }

  function drawApprovalNode(p, t) {
    const approval = p.data;
    const color = approval.color || COLORS.amber;
    const focus = S.selectedApproval === approval.id ||
      (S.hover && S.hover.type === "approval" && S.hover.id === approval.id);
    const scan = (t * 0.38) % 1;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.globalAlpha = 0.78 + p.depth * 0.2;
    ctx.strokeStyle = rgba(color, 0.18);
    ctx.lineWidth = 0.7;
    ctx.beginPath(); ctx.arc(0, 0, 12 * p.scale, 0, TAU); ctx.stroke();
    ctx.rotate(Math.PI / 6);
    ctx.fillStyle = rgba(color, 0.14);
    ctx.strokeStyle = rgba(color, focus ? 0.96 : 0.55);
    ctx.lineWidth = focus ? 1.6 : 0.9;
    ctx.beginPath();
    ctx.moveTo(0, -8 * p.scale); ctx.lineTo(7 * p.scale, -4 * p.scale);
    ctx.lineTo(7 * p.scale, 4 * p.scale); ctx.lineTo(0, 8 * p.scale);
    ctx.lineTo(-7 * p.scale, 4 * p.scale); ctx.lineTo(-7 * p.scale, -4 * p.scale);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.rotate(-Math.PI / 6);
    ctx.strokeStyle = rgba(color, 0.55 + scan * 0.4);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, -10 * p.scale);
    ctx.lineTo(0, 10 * p.scale);
    ctx.stroke();
    ctx.fillStyle = rgba(color, 0.92);
    ctx.font = "700 " + Math.max(5, 6.5 * p.scale) + "px " + FONT_MONO;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("!", 0, 0.5);
    ctx.restore();
    if (focus) {
      drawNodeLabel(p, short(approval.title, 20), "APPROVAL · " + approval.type.toUpperCase(),
        color, focus, 13);
    }
  }

  function drawApprovalNodes(t) {
    (S.approvalList || []).forEach(function (p) { drawApprovalNode(p, t); });
  }

  function drawArtifactNode(p, t) {
    const artifact = p.data;
    const color = artifact.color || COLORS.purple;
    const focus = S.selectedArtifact === artifact.id ||
      (S.hover && S.hover.type === "artifact" && S.hover.id === artifact.id);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.globalAlpha = 0.58 + p.depth * 0.28;
    ctx.rotate(t * 0.18 + (hash(artifact.id) % 10) * 0.12 + Math.PI / 4);
    ctx.fillStyle = rgba(color, focus ? 0.4 : 0.16);
    ctx.strokeStyle = rgba(color, focus ? 0.95 : 0.5);
    ctx.lineWidth = focus ? 1.4 : 0.7;
    const s = (focus ? 5.2 : 4.1) * p.scale;
    ctx.beginPath(); ctx.rect(-s, -s, s * 2, s * 2); ctx.fill(); ctx.stroke();
    ctx.rotate(-t * 0.18);
    ctx.restore();
    if (focus) {
      drawNodeLabel(p, short(artifact.name, 26), artifact.kindLabel + " · " + artifact.size + "B",
        color, true, 9);
    }
  }

  function drawArtifactNodes(t) {
    (S.artifactList || []).forEach(function (p) { drawArtifactNode(p, t); });
  }

  function spiderLegIK(hipX, hipY, footX, footY, len1, len2, bend) {
    let dx = footX - hipX;
    let dy = footY - hipY;
    let dist = Math.hypot(dx, dy) || 0.0001;
    const maxDist = len1 + len2 - 0.01;
    if (dist > maxDist) {
      footX = hipX + dx / dist * maxDist;
      footY = hipY + dy / dist * maxDist;
      dx = footX - hipX; dy = footY - hipY; dist = maxDist;
    }
    const minDist = Math.abs(len1 - len2) + 0.01;
    if (dist < minDist) {
      footX = hipX + dx / dist * minDist;
      footY = hipY + dy / dist * minDist;
      dx = footX - hipX; dy = footY - hipY; dist = minDist;
    }
    const a = (len1 * len1 - len2 * len2 + dist * dist) / (2 * dist);
    const h = Math.sqrt(Math.max(0, len1 * len1 - a * a));
    const ux = dx / dist, uy = dy / dist;
    const mx = hipX + ux * a;
    const my = hipY + uy * a;
    return {
      kx: mx - uy * h * bend,
      ky: my + ux * h * bend,
      fx: footX,
      fy: footY
    };
  }

  function drawCrawler(p, heading, crawler, t) {
    const s = crawler.size * (0.82 + p.scale * 0.34) * (0.9 + (S.flowScale || 1) * 0.1);
    const bodyR = 6.4 * s;
    const legScale = crawler.legScale || 1;
    const gait = crawler.gait || 1;
    const aura = ctx.createRadialGradient(p.x, p.y, bodyR * 0.4, p.x, p.y, bodyR * (crawler.courier ? 5.4 : 4.2));
    aura.addColorStop(0, rgba(crawler.color, crawler.courier ? 0.12 : 0.09));
    aura.addColorStop(1, rgba(crawler.color, 0));
    ctx.fillStyle = aura;
    ctx.beginPath(); ctx.arc(p.x, p.y, bodyR * (crawler.courier ? 5.4 : 4.2), 0, TAU); ctx.fill();
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(heading);
    // Dragline: a faint silk thread behind the crawler.
    ctx.strokeStyle = rgba(crawler.color, crawler.courier ? 0.26 : 0.22);
    ctx.lineWidth = crawler.courier ? 0.7 : 0.55;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(-bodyR * 3.4 * legScale, Math.sin(t * 1.2 * gait + crawler.phase) * bodyR * 0.5,
      -bodyR * 7.5 * legScale, Math.sin(t * 0.8 * gait + crawler.phase) * bodyR * 0.8);
    ctx.stroke();
    // Eight legs driven by an alternating-tetrapod central pattern generator.
    // Each foot has a stance/swing cycle and a two-bone IK solve; the joints
    // stay attached to the hip while the foot plants on the silk.
    for (let i = 0; i < 8; i += 1) {
      const side = i < 4 ? -1 : 1;
      const idx = i % 4;
      const group = (i < 4 ? idx % 2 === 0 : idx % 2 === 1);
      const phaseOffset = group ? 0 : Math.PI;
      const cycle = ((t * gait * 1.25 + phaseOffset / TAU + crawler.phase / TAU) % 1 + 1) % 1;
      const duty = 0.62;
      const stride = bodyR * 0.56 * legScale;
      const reach = bodyR * 1.62 * legScale;
      const hipX = (idx - 1.5) * bodyR * 0.45;
      const hipY = side * bodyR * 0.18;
      let footX, footY, lift;
      if (cycle < duty) {
        const u = cycle / duty;
        footX = hipX + stride * (0.85 - 1.7 * u);
        footY = side * reach;
        lift = 0;
      } else {
        const u = (cycle - duty) / (1 - duty);
        footX = hipX + stride * (-0.85 + 1.7 * u);
        footY = side * (reach - Math.sin(u * Math.PI) * bodyR * 0.62 * legScale);
        lift = Math.sin(u * Math.PI);
      }
      const knee = spiderLegIK(
        hipX, hipY, footX, footY,
        bodyR * 1.02 * legScale, bodyR * 0.92 * legScale, -side
      );
      ctx.strokeStyle = "rgba(3,9,13,0.92)";
      ctx.lineWidth = Math.max(1.1, 2.3 * s);
      ctx.beginPath();
      ctx.moveTo(hipX, hipY); ctx.lineTo(knee.kx, knee.ky); ctx.lineTo(knee.fx, knee.fy);
      ctx.stroke();
      ctx.strokeStyle = rgba(crawler.color, crawler.courier ? 0.66 : 0.62);
      ctx.lineWidth = Math.max(0.5, (crawler.courier ? 1.0 : 0.9) * s);
      ctx.beginPath();
      ctx.moveTo(hipX, hipY); ctx.lineTo(knee.kx, knee.ky); ctx.lineTo(knee.fx, knee.fy);
      ctx.stroke();
      ctx.strokeStyle = rgba(COLORS.ice, crawler.courier ? 0.18 : 0.14);
      ctx.lineWidth = 0.35;
      ctx.beginPath();
      ctx.moveTo(hipX, hipY); ctx.lineTo(knee.kx, knee.ky); ctx.lineTo(knee.fx, knee.fy);
      ctx.stroke();
      ctx.fillStyle = rgba(crawler.color, 0.82);
      ctx.beginPath(); ctx.arc(knee.kx, knee.ky, Math.max(0.55, 0.8 * s), 0, TAU); ctx.fill();
      ctx.fillStyle = rgba(crawler.color, lift > 0.1 ? 0.5 : 0.92);
      ctx.beginPath(); ctx.arc(knee.fx, knee.fy, Math.max(0.45, 0.7 * s), 0, TAU); ctx.fill();
      if (crawler.courier && lift === 0) {
        ctx.strokeStyle = rgba(COLORS.ice, 0.24);
        ctx.lineWidth = 0.4;
        ctx.beginPath();
        ctx.arc(knee.fx, knee.fy, Math.max(1.2, bodyR * 0.16), 0, TAU);
        ctx.stroke();
      }
    }
    // Body: abdomen + cephalothorax, with a soft rim light.
    ctx.shadowColor = crawler.color;
    ctx.shadowBlur = crawler.courier ? 12 : 10;
    ctx.fillStyle = "rgba(3,9,13,0.94)";
    ctx.strokeStyle = rgba(crawler.color, crawler.courier ? 0.76 : 0.88);
    ctx.lineWidth = Math.max(0.7, 0.95 * s);
    ctx.beginPath();
    ctx.ellipse(-bodyR * 0.48, 0, bodyR * 0.78, bodyR * 0.6, 0, 0, TAU);
    ctx.fill(); ctx.stroke();
    ctx.beginPath();
    ctx.arc(bodyR * 0.52, 0, bodyR * 0.48, 0, TAU);
    ctx.fill(); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = rgba(crawler.color, 0.55);
    ctx.beginPath(); ctx.arc(-bodyR * 0.6, 0, bodyR * 0.16, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(-bodyR * 0.35, -bodyR * 0.15, bodyR * 0.1, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(-bodyR * 0.35, bodyR * 0.15, bodyR * 0.1, 0, TAU); ctx.fill();
    // Eyes and fangs.
    ctx.fillStyle = "rgba(220,255,250,0.92)";
    ctx.beginPath(); ctx.arc(bodyR * 0.68, -bodyR * 0.19, Math.max(0.6, 0.9 * s), 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(bodyR * 0.68, bodyR * 0.19, Math.max(0.6, 0.9 * s), 0, TAU); ctx.fill();
    if (crawler.queen) {
      ctx.strokeStyle = rgba(COLORS.amber, 0.38);
      ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.arc(0, 0, bodyR * 1.05, 0, TAU); ctx.stroke();
      ctx.fillStyle = rgba(COLORS.amber, 0.75);
      ctx.beginPath(); ctx.arc(-bodyR * 0.48, -bodyR * 0.52, Math.max(0.7, 1.1 * s), 0, TAU); ctx.fill();
    }
    ctx.strokeStyle = rgba(crawler.color, 0.7);
    ctx.lineWidth = 0.7;
    ctx.beginPath(); ctx.moveTo(bodyR * 0.9, -bodyR * 0.1); ctx.lineTo(bodyR * 1.15, -bodyR * 0.2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(bodyR * 0.9, bodyR * 0.1); ctx.lineTo(bodyR * 1.15, bodyR * 0.2); ctx.stroke();
    if (crawler.packet) {
      // The courier carries a glowing deliverable: a tiny document cube with
      // two data lines and a status gem, held above the cephalothorax. Only
      // this packet keeps the task's semantic color.
      const packetColor = crawler.accent || crawler.color;
      const px = bodyR * 0.18;
      const py = -bodyR * 1.18;
      const pw = Math.max(4.2, bodyR * 0.58);
      const ph = Math.max(5.2, bodyR * 0.72);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.sin(t * 2.2 + crawler.phase) * 0.08);
      ctx.shadowColor = packetColor;
      ctx.shadowBlur = 10;
      ctx.fillStyle = "rgba(232,255,255,0.94)";
      ctx.strokeStyle = rgba(packetColor, 0.9);
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(-pw * 0.5, -ph * 0.5);
      ctx.lineTo(pw * 0.22, -ph * 0.5);
      ctx.lineTo(pw * 0.5, -ph * 0.22);
      ctx.lineTo(pw * 0.5, ph * 0.5);
      ctx.lineTo(-pw * 0.5, ph * 0.5);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = rgba(packetColor, 0.5);
      ctx.lineWidth = 0.35;
      ctx.beginPath();
      ctx.moveTo(-pw * 0.3, -ph * 0.18); ctx.lineTo(pw * 0.28, -ph * 0.18);
      ctx.moveTo(-pw * 0.3, 0); ctx.lineTo(pw * 0.28, 0);
      ctx.moveTo(-pw * 0.3, ph * 0.18); ctx.lineTo(pw * 0.12, ph * 0.18);
      ctx.stroke();
      ctx.fillStyle = rgba(packetColor, 0.9);
      ctx.beginPath(); ctx.arc(pw * 0.28, ph * 0.28, Math.max(0.8, pw * 0.12), 0, TAU); ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  function drawCrawlers(t) {
    (S.crawlers || []).forEach(function (crawler) {
      let p, ahead;
      if (crawler.kind === "ring") {
        const angle = crawler.angle + t * crawler.speed;
        const radius = S.R * (crawler.radius + Math.sin(t * 0.55 + crawler.phase) * 0.006);
        p = project(angle, radius);
        ahead = project(angle + (crawler.speed >= 0 ? 0.012 : -0.012), radius);
      } else {
        const angle = crawler.angle + Math.sin(t * 0.09 + crawler.phase) * 0.018;
        const radius = S.R * (crawler.radius + Math.sin(t * 0.12 + crawler.phase) * 0.10);
        p = project(angle, radius);
        ahead = project(angle, radius + (crawler.speed >= 0 ? 2.5 : -2.5));
      }
      drawCrawler(p, Math.atan2(ahead.y - p.y, ahead.x - p.x), crawler, t);
    });
  }

  function drawFlares(t) {
    const fs = S.flowScale || 1;
    S.flares = S.flares.filter(function (f) { return t - f.born < 0.9; });
    if (!S.flares.length) return;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    S.flares.forEach(function (f) {
      const age = clamp((t - f.born) / 0.9, 0, 1);
      const radius = (2 + age * f.size) * fs;
      ctx.strokeStyle = rgba(f.color, (1 - age) * 0.42);
      ctx.lineWidth = 1.1 * fs;
      ctx.beginPath(); ctx.arc(f.x, f.y, radius, 0, TAU); ctx.stroke();
      ctx.fillStyle = rgba(f.color, (1 - age) * 0.55);
      ctx.beginPath(); ctx.arc(f.x, f.y, Math.max(0.7, 2.2 * (1 - age)), 0, TAU); ctx.fill();
    });
    ctx.restore();
  }

  function drawBokeh(t) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    S.bokeh.forEach(function (b) {
      const x = b.x + Math.sin(t * b.speed + b.phase) * 26;
      const y = b.y + Math.cos(t * b.speed * 0.8 + b.phase) * 18;
      const g = ctx.createRadialGradient(x, y, 0, x, y, b.r);
      g.addColorStop(0, rgba(b.color, 0.030));
      g.addColorStop(0.55, rgba(b.color, 0.010));
      g.addColorStop(1, rgba(b.color, 0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(x, y, b.r, 0, TAU); ctx.fill();
    });
    ctx.restore();
  }

  function drawDust(t) {
    if (!S.dust.length) {
      for (let i = 0; i < 40; i += 1) {
        S.dust.push({ x: rand(i + 200) * S.W, y: rand(i + 300) * S.H, v: 0.03 + rand(i + 400) * 0.15, s: 0.4 + rand(i + 500) * 1.1, a: 0.06 + rand(i + 600) * 0.25 });
      }
    }
    ctx.save();
    S.dust.forEach(function (d, i) {
      if (!S.paused && !S.reduced) d.y -= d.v;
      if (d.y < -2) d.y = S.H + 2;
      const x = d.x + Math.sin(t * 0.15 + i) * 4;
      ctx.fillStyle = rgba(i % 5 ? COLORS.ice : COLORS.teal, d.a);
      ctx.fillRect(x, d.y, d.s, d.s);
    });
    // shooting stars
    if (!S.paused && !S.reduced && Math.random() < 0.0022 && S.shoots.length < 2) {
      S.shoots.push({ x: S.W * (0.15 + Math.random() * 0.7), y: S.H * (0.08 + Math.random() * 0.3), vx: 2.2 + Math.random() * 1.8, vy: 0.8 + Math.random() * 0.8, life: 1 });
    }
    S.shoots.forEach(function (s) {
      s.x += s.vx; s.y += s.vy; s.life -= 0.014;
      const g = ctx.createLinearGradient(s.x, s.y, s.x - s.vx * 18, s.y - s.vy * 18);
      g.addColorStop(0, "rgba(200,255,250," + Math.max(0, s.life) * 0.7 + ")");
      g.addColorStop(1, "rgba(85,214,194,0)");
      ctx.strokeStyle = g; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x - s.vx * 18, s.y - s.vy * 18); ctx.stroke();
    });
    S.shoots = S.shoots.filter(function (s) { return s.life > 0; });
    ctx.restore();
  }

  // ---------- main draw ----------
  function draw(t) {
    if (!ctx) return;
    ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    ctx.clearRect(0, 0, S.W, S.H);
    drawBackground();
    drawGlints(t);
    drawAurora(t);
    drawNebula(t);
    drawAmbientLight(t);
    drawMist(t);
    drawDust(t);
    drawGyro(t);
    drawAxis(t);
    drawRings(t);
    drawRingBands(t);
    drawLightSweep(t);
    drawWeb(t);
    drawWebFlow(t);
    drawOrbitFlow(t);
    drawCore(t);
    // far/back agents first
    const back = S.agentList.slice().sort(function (a, b) { return a.depth - b.depth; });
    back.filter(function (p) { return p.depth < 0.48; }).forEach(function (p) { drawAgent(p, t); });
    drawOuterNodes(t);
    drawLinks(t);
    (S.taskList || []).slice().sort(function (a, b) { return a.depth - b.depth; }).forEach(function (p) { drawTaskNode(p, t); });
    Object.values(S.gatePos || {}).forEach(function (p) { drawGateNode(p, t); });
    drawCodeUplinks(t);
    drawApprovalLinks(t);
    drawCodeNodes(t);
    drawApprovalNodes(t);
    drawArtifactNodes(t);
    back.filter(function (p) { return p.depth >= 0.48; }).forEach(function (p) { drawAgent(p, t); });
    drawCrawlers(t);
    drawDeliverySpiders(t);
    drawFlares(t);
    drawBokeh(t);
    // hover/selection marker on empty canvas
    if (S.hover && S.hover.type === "agent" && S.agentPos[S.hover.id]) {
      const p = S.agentPos[S.hover.id];
      ctx.strokeStyle = rgba(COLORS.ice, 0.2); ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.arc(p.x, p.y, 35, 0, TAU); ctx.stroke();
    }
    drawBloom();
    drawCoreReadout();
    S.frame += 1;
  }

  function frame(now) {
    if (S.paused || S.reduced) return;
    const t = (now - S.startedAt) / 1000;
    if (!S.drag) S.rot += S.autoRot * (S.mode === "live" ? 1 : 1.4);
    const targetX = S.drag ? 0 : ((S.pointer.x / Math.max(1, S.W)) - 0.5) * 16;
    const targetY = S.drag ? 0 : ((S.pointer.y / Math.max(1, S.H)) - 0.5) * 10;
    S.parallax.x = lerp(S.parallax.x, targetX, 0.045);
    S.parallax.y = lerp(S.parallax.y, targetY, 0.045);
    S.breath = 1 + Math.sin(t * 0.22) * 0.005;
    updatePositions();
    // ease zoom
    if (Math.abs(S.camera.zoom - S.camera.targetZoom) > 0.001) {
      S.camera.zoom = lerp(S.camera.zoom, S.camera.targetZoom, 0.08);
      buildScene();
    }
    draw(t);
    if (now - S.hudAt > 900) { S.hudAt = now; updateSource(); }
    S.raf = requestAnimationFrame(frame);
  }

  function startLoop() {
    cancelAnimationFrame(S.raf);
    S.startedAt = performance.now();
    S.lastFrame = S.startedAt;
    if (S.reduced || S.e2e) {
      draw(S.e2e ? 4.6 : 0.8);
      return;
    }
    S.raf = requestAnimationFrame(frame);
  }

  // ---------- events ----------
  function resize() {
    S.W = Math.max(1, window.innerWidth);
    S.H = Math.max(1, window.innerHeight);
    S.dpr = Math.min(2, window.devicePixelRatio || 1);
    S.flowScale = clamp(S.W / 1500, 1, 1.35);
    if (!S.pointer.x && !S.pointer.y) S.pointer = { x: S.W / 2, y: S.H / 2 };
    if (!canvas) return;
    canvas.width = Math.round(S.W * S.dpr);
    canvas.height = Math.round(S.H * S.dpr);
    canvas.style.width = S.W + "px";
    canvas.style.height = S.H + "px";
    buildBackground();
    S.dust = [];
    if (S.model) { buildScene(); }
    if (S.paused || S.reduced || S.e2e || STILL) draw(4.6);
  }

  function canvasPoint(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  function hitTest(x, y) {
    let best = null;
    let bestD = 30;
    S.agentList.forEach(function (p) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < Math.max(26, 36 * p.scale) && d < bestD) { bestD = d; best = { type: "agent", id: p.id, data: p.data }; }
    });
    S.taskList.forEach(function (p) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < 16 && d < bestD) { bestD = d; best = { type: "task", id: p.id, data: p.data }; }
    });
    Object.values(S.gatePos || {}).forEach(function (p) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < 13 && d < bestD) { bestD = d; best = { type: "gate", id: p.id, data: p.data }; }
    });
    (S.codeList || []).forEach(function (p) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < 13 + p.scale * 3 && d < bestD) {
        bestD = d;
        best = { type: "code", id: p.id, data: p.data };
      }
    });
    (S.approvalList || []).forEach(function (p) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < 12 + p.scale * 2 && d < bestD) {
        bestD = d;
        best = { type: "approval", id: p.id, data: p.data };
      }
    });
    (S.artifactList || []).forEach(function (p) {
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < 10 && d < bestD) {
        bestD = d;
        best = { type: "artifact", id: p.id, data: p.data };
      }
    });
    (S.deliverySpiders || []).forEach(function (spider) {
      if (spider.x == null || spider.y == null) return;
      const d = Math.hypot(spider.x - x, spider.y - y);
      if (d < 10 + spider.size * 5 && d < bestD) {
        bestD = d;
        best = { type: "courier", id: spider.id, data: spider };
      }
    });
    return best;
  }

  function showTooltip(hit, x, y) {
    const el = $("starTooltip");
    if (!el) return;
    if (!hit) { el.hidden = true; return; }
    let title = "", sub = "";
    if (hit.type === "agent") {
      title = hit.data.name;
      sub = hit.data.roleLabel + " · " + hit.data.statusLabel + " · " + Math.round(hit.data.progress) + "%";
    } else if (hit.type === "task") {
      title = short(hit.data.title, 28);
      sub = hit.data.statusLabel + " · " + Math.round(hit.data.progress) + "% · " + hit.data.agentName;
    } else if (hit.type === "code") {
      const run = hit.data;
      title = "</> " + short(run.branch || run.title, 26);
      sub = "CODE " + run.statusLabel + " · " + run.diffFiles + " files +" + run.add + "/-" + run.del +
        (run.comments ? " · " + run.comments + " comments" : "") +
        (run.checkpoint ? " · checkpoint" : "");
    } else if (hit.type === "approval") {
      title = "◇ " + short(hit.data.title, 24);
      sub = "APPROVAL · " + String(hit.data.type || "").toUpperCase() + " · " + hit.data.statusLabel +
        (hit.data.taskTitle ? " · " + short(hit.data.taskTitle, 16) : "");
    } else if (hit.type === "artifact") {
      title = "▧ " + short(hit.data.name, 24);
      sub = String(hit.data.kindLabel || "FILE") + " · " + hit.data.size + " B" +
        (hit.data.taskTitle ? " · " + short(hit.data.taskTitle, 16) : "");
    } else if (hit.type === "courier") {
      const spider = hit.data;
      const route = spider.route || {};
      title = "🕷 " + short(spider.label, 24);
      const fromAgent = (S.model && S.model.agents || []).find(function (a) { return a.id === route.fromId; });
      const toAgent = (S.model && S.model.agents || []).find(function (a) { return a.id === route.toId; });
      sub = "DELIVERY · " + (fromAgent ? short(fromAgent.name, 12) : "AGENT") + " → " +
        (toAgent ? short(toAgent.name, 12) : "AGENT") + " · 体型 " + spider.size.toFixed(1) +
        "× · 速度 " + (spider.speed / 0.07).toFixed(1) + "×";
    } else {
      title = hit.data.label || hit.id;
      sub = String(hit.data.status || "").toUpperCase();
    }
    el.innerHTML = "<b>" + esc(title) + "</b><em>" + esc(sub) + "</em>";
    el.style.left = Math.min(S.W - 220, x + 14) + "px";
    el.style.top = Math.min(S.H - 60, y + 12) + "px";
    el.hidden = false;
  }

  function onPointerDown(ev) {
    if (ev.button !== 0) return;
    const p = canvasPoint(ev);
    S.drag = { x: p.x, y: p.y, yaw: S.camera.yaw, pitch: S.camera.pitch, moved: false };
    S.dragged = false;
    canvas.setPointerCapture && canvas.setPointerCapture(ev.pointerId);
  }
  function onPointerMove(ev) {
    const p = canvasPoint(ev);
    if (S.drag) {
      const dx = p.x - S.drag.x, dy = p.y - S.drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) S.dragged = true;
      S.camera.yaw = S.drag.yaw + dx * 0.0045;
      S.camera.pitch = clamp(S.drag.pitch + dy * 0.0025, 0.12, 0.92);
      S.tilt = clamp(0.25 + S.camera.pitch * 0.52, 0.3, 0.62);
      buildScene();
      if (S.paused || S.reduced) draw(0.8);
      return;
    }
    const hit = hitTest(p.x, p.y);
    S.hover = hit;
    S.pointer = p;
    showTooltip(hit, p.x, p.y);
    canvas.style.cursor = hit ? "pointer" : "grab";
  }
  function onPointerUp(ev) {
    if (S.drag && !S.dragged && ev) {
      const p = canvasPoint(ev);
      const hit = hitTest(p.x, p.y);
      if (hit) {
        if (hit.type === "agent") selectAgent(hit.id);
        else if (hit.type === "task") selectTask(hit.id);
        else if (hit.type === "code") selectCode(hit.id);
        else if (hit.type === "approval") selectApproval(hit.id);
        else if (hit.type === "artifact") selectArtifact(hit.id);
        else if (hit.type === "courier") {
          const task = hit.data.route && hit.data.route.task;
          if (task) selectTask(task.id);
          else showToast("HANDOFF // " + short(hit.data.label, 28));
        }
        else if (hit.type === "gate") showToast(hit.data.label + " // " + String(hit.data.status).toUpperCase());
      }
    }
    S.drag = null;
  }

  async function performStarAction(action, id) {
    if (!id || S.acting) return;
    if (S.mode !== "live") {
      showToast("DEMO ORBIT // 只读演示，接入本机 bridge 后可操作");
      return;
    }
    S.acting = true;
    document.querySelectorAll("[data-star-action]").forEach(function (btn) { btn.disabled = true; });
    let message = "";
    let continueId = "";
    try {
      if (action === "approve" || action === "reject") {
        const decision = action === "approve" ? "approved" : "rejected";
        const note = $("starActionNote");
        const option = $("starApprovalOption");
        showToast(decision === "approved" ? "APPROVING // 正在提交审批…" : "REJECTING // 正在驳回…");
        await postJson("/approvals/" + encodeURIComponent(id) + "/resolve", {
          decision: decision,
          optionId: option ? option.value : "",
          note: note ? note.value : ""
        });
        message = decision === "approved" ? "APPROVED // 审批已通过" : "REJECTED // 已驳回";
      } else if (action === "commit") {
        showToast("MERGING // 正在校验并提交 code run…");
        await postJson("/code/runs/" + encodeURIComponent(id) + "/commit", {}, 30000);
        message = "MERGED // code run 已合并";
      } else if (action === "continue") {
        const feedback = $("starActionFeedback");
        showToast("CONTINUING // 正在从 checkpoint 继续…");
        const data = await postJson("/code/runs/" + encodeURIComponent(id) + "/continue", {
          feedback: feedback ? feedback.value : ""
        }, 30000);
        continueId = data.run && data.run.id ? data.run.id : "";
        message = "CONTINUED // 已从 checkpoint 继续";
      } else if (action === "stop") {
        showToast("STOPPING // 正在停止 code run…");
        await postJson("/code/runs/" + encodeURIComponent(id) + "/stop", {}, 20000);
        message = "STOPPED // code run 已停止";
      } else if (action === "push") {
        showToast("PUSHING // 正在推送分支…");
        await postJson("/code/runs/" + encodeURIComponent(id) + "/push", { remote: "origin" }, 120000);
        message = "PUSHED // 分支已推送";
      } else if (action === "pr") {
        const run = (S.model.codeRuns || []).find(function (r) { return r.id === id; });
        showToast("OPENING PR // 正在创建 Pull Request…");
        const data = await postJson("/code/runs/" + encodeURIComponent(id) + "/pr", {
          title: run ? short(run.prompt || run.branch || "Agent Office run", 120) : ""
        }, 120000);
        message = data.url ? "PR CREATED // " + short(data.url, 38) : "PR CREATED // 请在 GitHub 查看";
      } else {
        S.acting = false;
        document.querySelectorAll("[data-star-action]").forEach(function (btn) { btn.disabled = false; });
        return;
      }
    } catch (e) {
      showToast("ACTION FAILED // " + short(e.message || "bridge error", 48));
      S.acting = false;
      document.querySelectorAll("[data-star-action]").forEach(function (btn) { btn.disabled = false; });
      return;
    }
    S.acting = false;
    showToast(message);
    try {
      const model = await loadLive(S.selectedMission);
      applyModel(model, { keepSelection: true });
      if (continueId && (model.codeRuns || []).some(function (r) { return r.id === continueId; })) {
        selectCode(continueId);
      }
    } catch (e) {
      showToast(message + " · SYNC LAG");
    }
    document.querySelectorAll("[data-star-action]").forEach(function (btn) { btn.disabled = false; });
  }

  async function performBulkApproval(decision) {
    if (S.bulkBusy) return;
    if (S.mode !== "live") {
      showToast("DEMO ORBIT // 只读演示，接入 bridge 后可批量审批");
      return;
    }
    const ids = Array.from(S.selectedApprovals).filter(function (id) {
      return (S.model.approvals || []).some(function (approval) {
        return approval.id === id && approval.status === "review" && approval.type !== "decision";
      });
    });
    if (!ids.length) return;
    S.bulkBusy = true;
    document.querySelectorAll("[data-star-bulk]").forEach(function (btn) { btn.disabled = true; });
    showToast((decision === "approved" ? "BULK APPROVING // " : "BULK REJECTING // ") +
      ids.length + " 条门禁…");
    let done = 0;
    let failed = 0;
    for (let i = 0; i < ids.length; i += 1) {
      try {
        await postJson("/approvals/" + encodeURIComponent(ids[i]) + "/resolve", {
          decision: decision, optionId: "", note: ""
        }, 15000);
        done += 1;
      } catch (e) {
        failed += 1;
      }
    }
    S.selectedApprovals.clear();
    S.bulkBusy = false;
    renderGateQueue();
    showToast("BULK DONE // " + done + "/" + ids.length +
      (failed ? " · " + failed + " FAILED" : ""));
    try {
      const model = await loadLive(S.selectedMission);
      applyModel(model, { keepSelection: true });
    } catch (e) {
      showToast("BULK DONE · SYNC LAG");
    }
  }

  function renderLaunchWorkspaces() {
    const select = $("starLaunchWorkspace");
    const empty = $("starLaunchEmpty");
    const submit = $("starLaunchSubmit");
    if (!select) return;
    const list = S.workspaceList || [];
    select.innerHTML = list.length ? list.map(function (workspace) {
      return '<option value="' + esc(workspace.id) + '">' +
        esc(short(workspace.name || workspace.id, 26)) +
        ' · ' + esc(short(workspace.base || "HEAD", 12)) + '</option>';
    }).join("") : '<option value="">NO WORKSPACE</option>';
    select.disabled = !list.length;
    if (empty) empty.hidden = !!list.length;
    if (submit) submit.disabled = !list.length;
  }

  function toggleLaunchExecutor() {
    const executor = $("starLaunchExecutor");
    const providerWrap = $("starLaunchProviderWrap");
    const agentWrap = $("starLaunchAgentWrap");
    const agent = $("starLaunchAgent");
    const cli = executor && executor.value === "cli";
    if (providerWrap) providerWrap.hidden = cli;
    if (agentWrap) agentWrap.hidden = !cli;
    if (agent) agent.required = cli;
  }

  async function openLaunch() {
    if (S.mode !== "live") {
      showToast("DEMO ORBIT // 只读演示，接入本机 bridge 后可启动 run");
      return;
    }
    const overlay = $("starLaunch");
    if (!overlay) return;
    const prompt = $("starLaunchPrompt");
    const provider = $("starLaunchProvider");
    const agent = $("starLaunchAgent");
    const test = $("starLaunchTest");
    const executor = $("starLaunchExecutor");
    const permission = $("starLaunchPermission");
    const pathEl = $("starLaunchPath");
    const nameEl = $("starLaunchName");
    const add = $("starLaunchAdd");
    if (prompt) prompt.value = "";
    if (provider) provider.value = "nvidia";
    if (agent) agent.value = "";
    if (test) test.value = "";
    if (executor) executor.value = "native";
    if (permission) permission.value = "review";
    if (pathEl) pathEl.value = "";
    if (nameEl) nameEl.value = "";
    if (add) add.open = false;
    toggleLaunchExecutor();
    overlay.hidden = false;
    await refreshLaunchWorkspaces();
    if (prompt) setTimeout(function () { prompt.focus(); }, 30);
  }

  async function refreshLaunchWorkspaces() {
    const select = $("starLaunchWorkspace");
    if (select) {
      select.innerHTML = '<option value="">LOADING…</option>';
      select.disabled = true;
    }
    try {
      const data = await json("/code/workspaces", 5000);
      S.workspaceList = data.workspaces || [];
    } catch (e) {
      S.workspaceList = [];
      showToast("LAUNCH // bridge 不可用");
    }
    renderLaunchWorkspaces();
  }

  async function addLaunchWorkspace() {
    const pathEl = $("starLaunchPath");
    const nameEl = $("starLaunchName");
    const button = $("starLaunchAddBtn");
    const path = pathEl ? pathEl.value.trim() : "";
    const name = nameEl ? nameEl.value.trim() : "";
    if (!path) {
      showToast("ADD REPOSITORY // 请填写本地 Git 仓库路径");
      return;
    }
    if (button) { button.disabled = true; button.textContent = "ADDING…"; }
    try {
      const data = await postJson("/code/workspaces", { path: path, name: name }, 20000);
      const workspace = data.workspace || {};
      await refreshLaunchWorkspaces();
      const select = $("starLaunchWorkspace");
      if (workspace.id && select) select.value = workspace.id;
      if (pathEl) pathEl.value = "";
      if (nameEl) nameEl.value = "";
      const details = $("starLaunchAdd");
      if (details) details.open = false;
      showToast("WORKSPACE ADDED // " + short(workspace.name || path, 26));
    } catch (e) {
      showToast("ADD FAILED // " + short(e.message || "bridge error", 52));
    } finally {
      if (button) { button.disabled = false; button.textContent = "ADD"; }
    }
  }

  function closeLaunch() {
    const overlay = $("starLaunch");
    if (overlay) overlay.hidden = true;
    const submit = $("starLaunchSubmit");
    if (submit) { submit.disabled = false; submit.textContent = "START RUN"; }
  }

  async function submitLaunch() {
    if (S.launchBusy) return;
    const workspace = $("starLaunchWorkspace");
    const prompt = $("starLaunchPrompt");
    const executor = $("starLaunchExecutor");
    const provider = $("starLaunchProvider");
    const agent = $("starLaunchAgent");
    const test = $("starLaunchTest");
    const permission = $("starLaunchPermission");
    const submit = $("starLaunchSubmit");
    const workspaceId = workspace ? workspace.value : "";
    const text = prompt ? prompt.value.trim() : "";
    const kind = executor ? executor.value : "native";
    if (!workspaceId) { showToast("LAUNCH // 先选择一个 workspace"); return; }
    if (text.length < 4) { showToast("LAUNCH // 请填写任务描述"); return; }
    const agentCmd = agent ? agent.value.trim() : "";
    if (kind === "cli" && !agentCmd) { showToast("LAUNCH // 请填写 Agent command"); return; }
    const body = {
      workspaceId: workspaceId,
      prompt: text,
      executor: kind,
      testCommand: test ? test.value.trim() : "",
      permission: permission ? permission.value : "review"
    };
    if (kind === "native") body.providerId = (provider && provider.value.trim()) || "nvidia";
    else body.agentCmd = agentCmd;
    if (S.selectedMission) body.missionId = S.selectedMission;
    S.launchBusy = true;
    if (submit) { submit.disabled = true; submit.textContent = "STARTING…"; }
    try {
      const data = await postJson("/code/runs", body, 30000);
      const runId = data.run && data.run.id ? data.run.id : "";
      closeLaunch();
      showToast("RUN STARTED // " + short(runId || "queued", 22));
      try {
        const model = await loadLive(S.selectedMission);
        applyModel(model, { keepSelection: true });
        if (runId && (model.codeRuns || []).some(function (r) { return r.id === runId; })) {
          selectCode(runId);
        }
      } catch (e) {
        showToast("RUN STARTED · SYNC LAG");
      }
    } catch (e) {
      showToast("LAUNCH FAILED // " + short(e.message || "bridge error", 48));
    } finally {
      S.launchBusy = false;
      if (submit) { submit.disabled = false; submit.textContent = "START RUN"; }
    }
  }

  function bind() {
    window.addEventListener("resize", resize);
    if (canvas) {
      canvas.addEventListener("pointerdown", onPointerDown);
      canvas.addEventListener("pointermove", onPointerMove);
      canvas.addEventListener("pointerup", onPointerUp);
      canvas.addEventListener("pointercancel", onPointerUp);
      canvas.addEventListener("pointerleave", function () { S.hover = null; showTooltip(null); });
      canvas.addEventListener("wheel", function (ev) {
        ev.preventDefault();
        S.camera.targetZoom = clamp(S.camera.targetZoom + (ev.deltaY > 0 ? -0.04 : 0.04), 0.86, 1.22);
      }, { passive: false });
    }
    const on = function (id, fn) { const el = $(id); if (el) el.addEventListener("click", fn); };
    on("starDemoBtn", switchMode);
    on("starPauseBtn", togglePause);
    on("starResetBtn", resetCamera);
    on("starFullBtn", fullscreen);
    on("starLaunchBtn", openLaunch);
    on("starLaunchClose", closeLaunch);
    on("starLaunchCancel", closeLaunch);
    on("starLaunchAddBtn", addLaunchWorkspace);
    const launchForm = $("starLaunchForm");
    if (launchForm) launchForm.addEventListener("submit", function (ev) {
      ev.preventDefault();
      submitLaunch();
    });
    const launchExecutor = $("starLaunchExecutor");
    if (launchExecutor) launchExecutor.addEventListener("change", toggleLaunchExecutor);
    const launchOverlay = $("starLaunch");
    if (launchOverlay) launchOverlay.addEventListener("click", function (ev) {
      if (ev.target === launchOverlay) closeLaunch();
    });
    const list = $("starMissionList");
    if (list) list.addEventListener("click", function (ev) {
      const row = ev.target.closest("[data-mission-id]");
      if (row) selectMission(row.getAttribute("data-mission-id"));
    });
    const crew = $("starCrewList");
    if (crew) crew.addEventListener("click", function (ev) {
      const row = ev.target.closest("[data-star-agent]");
      if (row) selectAgent(row.getAttribute("data-star-agent"));
    });
    const gateQueue = $("starGateQueue");
    if (gateQueue) {
      gateQueue.addEventListener("click", function (ev) {
        const pick = ev.target.closest("[data-star-approval-select]");
        if (pick) {
          const id = pick.getAttribute("data-star-approval-select");
          if (pick.checked) S.selectedApprovals.add(id);
          else S.selectedApprovals.delete(id);
          renderGateQueue();
          return;
        }
        const row = ev.target.closest("[data-star-approval]");
        if (row) selectApproval(row.getAttribute("data-star-approval"));
      });
      gateQueue.addEventListener("keydown", function (ev) {
        if (ev.key !== "Enter" && ev.key !== " ") return;
        if (ev.target.closest("[data-star-approval-select]")) return;
        const row = ev.target.closest("[data-star-approval]");
        if (!row) return;
        ev.preventDefault();
        selectApproval(row.getAttribute("data-star-approval"));
      });
    }
    const bulkBar = $("starBulkBar");
    if (bulkBar) {
      bulkBar.addEventListener("click", function (ev) {
        const all = ev.target.closest("#starBulkAll");
        if (all) {
          const bulkable = ((S.model && S.model.approvals) || []).filter(function (approval) {
            return approval.status === "review" && approval.type !== "decision";
          });
          if (all.checked) bulkable.forEach(function (approval) { S.selectedApprovals.add(approval.id); });
          else S.selectedApprovals.clear();
          renderGateQueue();
          return;
        }
        const action = ev.target.closest("[data-star-bulk]");
        if (action) performBulkApproval(action.getAttribute("data-star-bulk"));
      });
    }
    const codeList = $("starCodeList");
    if (codeList) codeList.addEventListener("click", function (ev) {
      const row = ev.target.closest("[data-star-code]");
      if (row) selectCode(row.getAttribute("data-star-code"));
    });
    const selectedCard = $("starSelected");
    if (selectedCard) selectedCard.addEventListener("click", function (ev) {
      const btn = ev.target.closest("[data-star-action]");
      if (!btn || btn.disabled) return;
      performStarAction(btn.getAttribute("data-star-action"), btn.getAttribute("data-star-action-id"));
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.target && /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) return;
      if (ev.code === "Space") { ev.preventDefault(); togglePause(); }
      else if (ev.key === "f" || ev.key === "F") fullscreen();
      else if (ev.key === "r" || ev.key === "R") resetCamera();
      else if (ev.key === "d" || ev.key === "D") switchMode();
      else if (ev.key === "Escape") {
        const launch = $("starLaunch");
        if (launch && !launch.hidden) { closeLaunch(); return; }
        if (!document.fullscreenElement) {
          S.selectedTask = "";
          clearEntitySelection();
          renderSelected();
        }
      }
    });
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) { cancelAnimationFrame(S.raf); }
      else if (!S.paused && !S.reduced && !S.e2e) startLoop();
    });
    setInterval(function () {
      const el = $("starClock");
      if (el) el.textContent = fmtClock();
      if (S.model && S.mode === "live") {
        const sync = $("starSync");
        if (sync) sync.textContent = "SYNC " + fmtClock();
      }
    }, 1000);
    setInterval(function () {
      if (!S.model || !S.model.events || !S.model.events.length) return;
      S.tickerAt = (S.tickerAt + 1) % S.model.events.length;
      updateTicker(S.model.events[S.tickerAt]);
    }, 5200);
  }

  // ---------- boot ----------
  async function boot() {
    if (!canvas || !ctx) {
      setLoader(false, "CANVAS UNAVAILABLE");
      return;
    }
    bind();
    resize();
    if (E2E || FORCE_DEMO || REDUCED) {
      // E2E and reduced-motion render one deterministic frame. The browser
      // suite uses ?e2e=1 so continuous rAF cannot stall --dump-dom.
      applyModel(AO.StarRingModel.demo());
      applyInitialSelection();
      buildScene();
      draw(4.6);
      setLoader(true);
      if (E2E) runSelfTest();
      return;
    }
    setLoader(false, "LINKING ORBITAL GRID…");
    // Auto: prefer a live mission with actual tasks; otherwise show the richly
    // populated demo orbit and keep a one-click LIVE toggle.
    try {
      S.loadToken += 1;
      const token = S.loadToken;
      const live = await loadLive(INITIAL_MISSION);
      if (token !== S.loadToken) return;
      if (!FORCE_LIVE && !INITIAL_MISSION && live.stats.tasks < 2 && live.stats.activeAgents === 0) {
        applyModel(AO.StarRingModel.demo());
        showToast("LIVE ORBIT IDLE // 显示演示轨道");
      } else {
        applyModel(live);
      }
    } catch (e) {
      applyModel(AO.StarRingModel.demo());
      showToast("BRIDGE OFFLINE // DEMO ORBIT");
    }
    applyInitialSelection();
    if (STILL) {
      draw(4.6);
      setLoader(true);
      return;
    }
    startLoop();
    if (!S.paused) {
      setInterval(async function () {
        if (S.mode !== "live" || S.paused) return;
        try {
          const model = await loadLive(S.selectedMission);
          if (model.mission.id !== S.selectedMission && S.selectedMission) return;
          applyModel(model, { keepSelection: true });
        } catch (e) {
          const sync = $("starSync");
          if (sync) sync.textContent = "SYNC LOST";
        }
      }, 12000);
    }
  }

  function runSelfTest() {
    const checks = [];
    let failed = 0;
    const check = function (name, ok, extra) {
      if (!ok) failed += 1;
      checks.push((ok ? "PASS " : "FAIL ") + name + (extra ? "  " + extra : ""));
    };
    check("model has agents", (S.model.agents || []).length >= 1, String((S.model.agents || []).length));
    check("model has tasks", (S.model.tasks || []).length >= 1, String((S.model.tasks || []).length));
    check("model has links", (S.model.links || []).length >= 1, String((S.model.links || []).length));
    check("crawling spiders present", (S.crawlers || []).length >= 2, String((S.crawlers || []).length));
    check("delivery spiders present", (S.deliverySpiders || []).length >= 1, String((S.deliverySpiders || []).length));
    check("octopus arms simulated", Object.keys(S.octoArms || {}).length >= (S.model.agents || []).length,
      Object.keys(S.octoArms || {}).length + " agents");
    check("octopus arm chains", Object.values(S.octoArms || {}).every(function (arms) {
      return arms.length === 8 && arms.every(function (a) { return a.points.length === 8; });
    }));
    check("delivery spiders carry packets", (S.deliverySpiders || []).every(function (s) { return s.packet; }));
    check("delivery spiders grow legs with orbit", (S.deliverySpiders || []).every(function (s) { return s.legScale >= 1; }));
    check("delivery silk routes present", (S.deliveryRoutes || []).length >= 1, String((S.deliveryRoutes || []).length));
    check("code runs present", (S.model.codeRuns || []).length >= 1, String((S.model.codeRuns || []).length));
    check("code orbit nodes", (S.codeList || []).length === (S.model.codeRuns || []).length,
      (S.codeList || []).length + " nodes");
    check("code uplinks", (S.codeLinks || []).length >= 1, String((S.codeLinks || []).length));
    check("approval ring nodes", (S.approvalList || []).length >= 1, String((S.approvalList || []).length));
    check("cargo shards", (S.artifactList || []).length >= 1, String((S.artifactList || []).length));
    check("code HUD rows", document.querySelectorAll("[data-star-code]").length ===
      (S.model.codeRuns || []).filter(function (r) { return r.status !== "done"; }).length);
    const firstCode = (S.model.codeRuns || [])[0];
    if (firstCode) {
      selectCode(firstCode.id);
      check("code detail opens", /CODE|CHECKPOINT|COMMENTS/.test(document.querySelector("#starSelected").textContent));
      const reviewCode = (S.model.codeRuns || []).find(function (r) { return r.status === "review"; });
      if (reviewCode) {
        selectCode(reviewCode.id);
        const commitBtn = document.querySelector('[data-star-action="commit"]');
        check("code commit action wired", !!commitBtn && commitBtn.disabled);
        const continueBtn = document.querySelector('[data-star-action="continue"]');
        const feedback = document.querySelector("#starActionFeedback");
        check("code continue action wired", !!continueBtn && !!feedback && continueBtn.disabled);
      }
      const runningCode = (S.model.codeRuns || []).find(function (r) { return r.status === "running"; });
      if (runningCode) {
        selectCode(runningCode.id);
        const stopBtn = document.querySelector('[data-star-action="stop"]');
        check("code stop action wired", !!stopBtn && stopBtn.disabled);
      }
      const doneCode = (S.model.codeRuns || []).find(function (r) { return r.status === "done"; });
      if (doneCode) {
        selectCode(doneCode.id);
        const pushBtn = document.querySelector('[data-star-action="push"]');
        check("code push action wired", !!pushBtn && pushBtn.disabled);
      }
    }
    const firstApproval = (S.model.approvals || []).find(function (a) { return a.status === "review"; });
    if (firstApproval) {
      selectApproval(firstApproval.id);
      check("approval detail opens", /APPROVAL|OPTIONS/.test(document.querySelector("#starSelected").textContent));
      const yes = document.querySelector('[data-star-action="approve"]');
      const no = document.querySelector('[data-star-action="reject"]');
      const note = document.querySelector("#starActionNote");
      check("approval actions wired", !!yes && !!no && !!note && yes.disabled && no.disabled);
    }
    const firstArtifact = (S.model.artifacts || [])[0];
    if (firstArtifact) {
      selectArtifact(firstArtifact.id);
      check("artifact detail opens", /SIZE|DELIVERY CARGO/.test(document.querySelector("#starSelected").textContent));
    }
    check("multi-lane data flow", (S.pulseList || []).length >= (S.linkList || []).length * 2,
      (S.pulseList || []).length + " packets / " + (S.linkList || []).length + " links");
    check("web flow streams", (S.streamList || []).length >= WEB.spokes + WEB.rings,
      (S.streamList || []).length + " streams");
    check("orbit flow motes", (S.orbitFlow || []).length >= 12, String((S.orbitFlow || []).length));
    check("bloom pipeline", !S.canBlur || !!S.bloom, S.canBlur ? "canvas filter" : "fallback");
    check("atmosphere layers", (S.glints || []).length >= 20 && (S.mist || []).length >= 4,
      (S.glints || []).length + " glints / " + (S.mist || []).length + " mist");
    check("gate queue rendered", document.querySelectorAll("[data-star-approval]").length ===
      Math.min(6, (S.model.approvals || []).filter(function (a) { return a.status === "review"; }).length));
    const bulkBar = document.querySelector("#starBulkBar");
    const bulkButtons = document.querySelectorAll("[data-star-bulk]");
    check("bulk approval bar wired", !!bulkBar && !bulkBar.hidden && bulkButtons.length === 2 &&
      Array.prototype.every.call(bulkButtons, function (btn) { return btn.disabled; }));
    const bulkPicks = (S.model.approvals || []).filter(function (a) {
      return a.status === "review" && a.type !== "decision";
    }).length;
    check("bulk approval picks", document.querySelectorAll("[data-star-approval-select]").length === bulkPicks,
      String(bulkPicks));
    const launchBtn = document.querySelector("#starLaunchBtn");
    check("launch run wired", !!launchBtn && launchBtn.disabled &&
      !!document.querySelector("#starLaunchForm") && !!document.querySelector("#starLaunchPrompt") &&
      !!document.querySelector("#starLaunchAddBtn") && !!document.querySelector("#starLaunchPath"));
    check("crew cards rendered", document.querySelectorAll("[data-star-agent]").length === S.model.agents.length);
    check("mission selector rendered", document.querySelectorAll("[data-mission-id]").length >= 1);
    check("canvas has size", canvas.width > 0 && canvas.height > 0, canvas.width + "x" + canvas.height);
    let pixels = 0;
    try {
      const sx = Math.max(0, Math.floor((S.cx - 220) * S.dpr));
      const sy = Math.max(0, Math.floor((S.cy - 220) * S.dpr));
      const img = ctx.getImageData(sx, sy, Math.min(canvas.width - sx, 440 * S.dpr), Math.min(canvas.height - sy, 440 * S.dpr)).data;
      for (let i = 3; i < img.length; i += 4) if (img[i] > 0) pixels += 1;
    } catch (e) { pixels = 0; }
    check("canvas has content", pixels > 100, String(pixels));
    check("source label", !!document.querySelector("#starSource b"), document.querySelector("#starSource b") && document.querySelector("#starSource b").textContent);
    try {
      const probe = AO.StarRingModel.normalizeLive({
        missions: [{
          id: "msn-probe", title: "Probe mission", status: "active",
          members: [{ id: "a-probe", name: "Probe Agent", role: "engineer" }],
          stats: {}, updatedAt: "2026-01-01T00:00:00Z"
        }],
        agents: [{ id: "a-probe", name: "Probe Agent", role: "engineer" }],
        activity: []
      }, {
        mission: {
          id: "msn-probe", title: "Probe mission", status: "active",
          tasks: [{ id: "task-probe", title: "Probe task", status: "in_progress", assigneeId: "a-probe", progress: 40 }],
          approvals: [{ id: "apr-probe", type: "spend", title: "Probe approval", status: "pending", taskId: "task-probe" }],
          artifacts: [{ id: "art-probe", name: "probe.ts", kind: "code", size: 12 }],
          delivery: { fileCount: 3, codeFiles: 2, verification: { passed: 1 } },
          evaluation: { actualTokens: 1234, modelCost: 0.02, currency: "USD" }
        }
      }, {
        missionId: "msn-probe",
        codeRuns: [{
          id: "cr-probe", status: "waiting_approval", missionId: "msn-probe",
          taskId: "task-probe", branch: "ao/cr-probe", testOutput: "OK",
          checkpointCommit: "abc123", reviewComments: [{ id: "rc-probe", file: "probe.ts", line: 1, body: "probe comment" }]
        }]
      });
      check("live code normalized", probe.codeRuns.length === 1 &&
        probe.codeRuns[0].comments === 1 && probe.codeRuns[0].checkpoint);
      check("live approval normalized", probe.approvals.length === 1 &&
        probe.approvals[0].status === "review");
      check("live cargo normalized", probe.cargo.files === 3 && probe.artifacts.length === 1);
      check("live telemetry normalized", probe.stats.tokens === 1234 && probe.stats.cost === 0.02);
    } catch (err) {
      check("live model probe", false, String(err && err.message || err));
    }
    check("no runtime exception", !S.runtimeError, S.runtimeError || "");
    const pre = document.createElement("pre");
    pre.id = "out";
    pre.style.cssText = "position:fixed;left:-9999px;top:0;white-space:pre-wrap";
    pre.textContent = checks.join("\n") + "\n\n" + (failed ? "FAILED: " + failed : "ALL CHECKS PASS");
    document.body.appendChild(pre);
    document.documentElement.dataset.selftest = failed ? "fail" : "pass";
    document.title = failed ? "FAIL" : "PASS";
  }

  window.addEventListener("error", function (event) {
    S.runtimeError = (event && event.message) || "error";
  });
  boot();
})();

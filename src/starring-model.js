(function () {
  "use strict";

  const AO = (window.AgentOffice = window.AgentOffice || {});
  const PALETTE = ["#55d6c2", "#f2b544", "#ff7fa8", "#b58cff", "#7bd88f", "#ff8f5e", "#8fd3ff"];
  const TASK_COLORS = {
    done: "#55d6c2",
    running: "#7bd88f",
    working: "#7bd88f",
    review: "#f2b544",
    blocked: "#ff6b6b",
    queued: "#61758a",
    backlog: "#61758a",
    standby: "#8ba0b5"
  };
  const TASK_LABELS = {
    done: "DELIVERED",
    running: "RUNNING",
    working: "WORKING",
    review: "REVIEW",
    blocked: "BLOCKED",
    queued: "QUEUED",
    backlog: "QUEUED",
    standby: "STANDBY"
  };

  function hash(str) {
    let h = 2166136261;
    str = String(str || "");
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, Number(n) || 0));
  }

  function statusKey(raw) {
    const s = String(raw || "").toLowerCase();
    if (s === "in_progress" || s === "in-progress" || s === "active" || s === "executing") return "running";
    if (s === "completed" || s === "complete") return "done";
    if (s === "waiting_boss" || s === "waiting" || s === "pending") return "review";
    if (s === "error" || s === "failed" || s === "blocked" || s === "interrupted") return "blocked";
    if (s === "queued" || s === "scheduled" || s === "backlog" || s === "off") return "queued";
    return s || "standby";
  }

  function taskStatus(raw) {
    const s = statusKey(raw);
    if (s === "done") return "done";
    if (s === "review") return "review";
    if (s === "blocked") return "blocked";
    if (s === "running" || s === "working") return "running";
    return "queued";
  }

  function taskLabel(raw) {
    return TASK_LABELS[taskStatus(raw)] || TASK_LABELS.standby;
  }

  function roleLabel(role) {
    const r = AO.ROLES && AO.ROLES[role];
    if (r) return r.label;
    return String(role || "AGENT").replace(/^./, function (c) { return c.toUpperCase(); });
  }

  function roleColor(role) {
    const r = AO.ROLES && AO.ROLES[role];
    return (r && r.color) || PALETTE[hash(role) % PALETTE.length];
  }

  function initials(name) {
    const text = String(name || "AI").replace(/\s+/g, " ").trim();
    if (!text) return "AI";
    const parts = text.split(" ");
    if (parts.length > 1) return (parts[0][0] + parts[1][0]).toUpperCase();
    return text.slice(0, 2).toUpperCase();
  }

  function fmtPct(n) {
    return Math.round(clamp(n, 0, 100));
  }

  function missionStatus(status) {
    const s = statusKey(status);
    if (s === "done") return { key: "done", label: "ARCHIVED", color: "#55d6c2" };
    if (s === "blocked" || s === "error") return { key: "blocked", label: "BLOCKED", color: "#ff6b6b" };
    if (s === "review") return { key: "review", label: "GATE", color: "#f2b544" };
    if (s === "running") return { key: "running", label: "LIVE", color: "#7bd88f" };
    return { key: "active", label: "ACTIVE", color: "#55d6c2" };
  }

  function pickMission(missions) {
    const rows = (missions || []).filter(Boolean);
    // Mission summaries do not always include tasks; choose the mission the
    // user touched most recently so the big screen follows the current run.
    const visible = rows.filter(function (m) { return !m.archived; });
    visible.sort(function (a, b) {
      return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    });
    return visible[0] || rows[0] || null;
  }

  function normalizeTask(task, agents, index) {
    const id = task.id || ("task-" + index);
    const status = taskStatus(task.status);
    const assigned = task.assigneeId || task.executorId || task.agentId || task.memberId || task.ownerId || "";
    let agent = agents.find(function (a) { return a.id === assigned; });
    if (!agent && agents.length) agent = agents[index % agents.length];
    const progress = clamp(
      task.progress != null ? task.progress :
        status === "done" ? 100 : status === "review" ? 88 : status === "running" ? 54 : 0,
      0, 100
    );
    return {
      id: id,
      title: task.title || "未命名任务",
      status: status,
      statusLabel: taskLabel(status),
      color: TASK_COLORS[status] || TASK_COLORS.standby,
      progress: progress,
      priority: Number(task.priority && String(task.priority).replace(/[^\d]/g, "")) || 2,
      priorityLabel: task.priority || "P2",
      agentId: agent ? agent.id : "",
      agentName: agent ? agent.name : "UNASSIGNED",
      deps: (task.deps || task.dependencies || task.dependsOn || []).slice(0, 4),
      estimate: task.estimate || null,
      actual: task.actual || null,
      kind: "task",
      index: index
    };
  }

  function normalizeAgent(member, index, tasks, fallbackColor) {
    const id = member.id || ("agent-" + index);
    const assigned = tasks.filter(function (t) { return t.agentId === id; });
    let status = "standby";
    if (assigned.some(function (t) { return t.status === "blocked"; })) status = "blocked";
    else if (assigned.some(function (t) { return t.status === "review"; })) status = "review";
    else if (assigned.some(function (t) { return t.status === "running"; })) status = "running";
    else if (assigned.length && assigned.every(function (t) { return t.status === "done"; })) status = "done";
    else if (assigned.some(function (t) { return t.status === "queued"; })) status = "queued";
    const progress = assigned.length
      ? assigned.reduce(function (n, t) { return n + t.progress; }, 0) / assigned.length
      : 0;
    return {
      id: id,
      name: member.name || member.titleZh || ("Agent " + (index + 1)),
      role: member.role || "engineer",
      roleLabel: member.roleLabelZh || member.titleZh || roleLabel(member.role),
      color: member.color || fallbackColor || roleColor(member.role),
      color2: PALETTE[(index + 1) % PALETTE.length],
      status: status,
      statusLabel: TASK_LABELS[status === "done" ? "done" : status] || "STANDBY",
      progress: progress,
      online: member.online !== false,
      external: member.source === "external" || !!member.runtime,
      source: member.runtime || member.source || "local",
      initials: initials(member.name || member.titleZh || "AI"),
      skills: (member.skills || []).slice(0, 4),
      tasks: assigned.map(function (t) { return t.id; }),
      taskCount: assigned.length,
      doneCount: assigned.filter(function (t) { return t.status === "done"; }).length,
      index: index
    };
  }

  function uniqueColors(agents) {
    const seen = {};
    const used = {};
    agents.forEach(function (a) { used[a.color] = true; });
    let cursor = 0;
    agents.forEach(function (a) {
      if (!seen[a.color]) {
        seen[a.color] = true;
        return;
      }
      // Keep role colors; only the second engineer / duplicate gets a new
      // accent, never reassign every agent's identity color.
      let candidate = PALETTE[cursor % PALETTE.length];
      let guard = 0;
      while (used[candidate] && guard < PALETTE.length) {
        cursor += 1; guard += 1;
        candidate = PALETTE[cursor % PALETTE.length];
      }
      cursor += 1;
      a.color = candidate;
      used[candidate] = true;
    });
  }

  function buildLinks(agents, tasks) {
    const links = [];
    const seen = {};
    function add(a, b, kind, weight) {
      if (!a || !b || a === b) return;
      const key = [a, b].sort().join("|") + "|" + kind;
      if (seen[key]) return;
      seen[key] = true;
      links.push({ a: a, b: b, kind: kind, weight: weight || 1 });
    }
    tasks.forEach(function (t) {
      if (t.agentId) add(t.agentId, t.id, "task", t.status === "blocked" ? 2.2 : 1);
    });
    tasks.forEach(function (t) {
      (t.deps || []).forEach(function (dep) { add(dep, t.id, "dependency", 0.6); });
    });
    agents.forEach(function (a, i) {
      const next = agents[(i + 1) % agents.length];
      if (next) add(a.id, next.id, "neural", 0.8);
    });
    return links;
  }

  function demoEvents(mission, agents) {
    const base = Date.now() - 1000 * 60 * 8;
    const raw = [
      ["顾遥", "research", "把 5 个竞品的定价与转化路径并成一张图", "done"],
      ["苏晚", "design", "高保真稿 v3 已锁版，间距再收 2px", "review"],
      ["陈默", "engineer", "Hero 组件接入星际主题，正在跑构建", "running"],
      ["周野", "engineer", "定价页和 FAQ 已提测，等待回归", "review"],
      ["唐可", "qa", "发现移动端断点溢出，已挂阻塞标签", "blocked"],
      ["林澈", "manager", "发布窗口定在 18:00，先处理阻塞项", "running"]
    ];
    return raw.map(function (row, i) {
      const agent = agents.find(function (a) { return a.name === row[0]; }) || agents[i % agents.length];
      return {
        id: "demo-event-" + i,
        at: new Date(base + i * 1000 * 62).toISOString(),
        title: row[2],
        detail: mission.title + " · " + (agent ? agent.roleLabel : "crew"),
        actorId: agent ? agent.id : "",
        actorName: row[0],
        status: row[3],
        kind: row[1],
        missionTitle: mission.title
      };
    }).reverse();
  }

  function demo(now) {
    const scenario = (AO.SCENARIOS && AO.SCENARIOS.launch) || { tasks: [], goal: "发布 AI 产品官网" };
    const definitions = (AO.AGENTS || []).slice(0, 6);
    const defs = definitions.map(function (d, i) {
      return Object.assign({}, d, {
        name: d.name, role: d.role, color: roleColor(d.role),
        skills: ["plan", "build", "review"].slice(0, 2 + (i % 2)),
        online: true, source: "demo"
      });
    });
    const statuses = ["done", "done", "review", "running", "queued", "running", "blocked", "running"];
    const progresses = [100, 100, 88, 68, 16, 42, 42, 60];
    let rawTasks = scenario.tasks.slice(0, 8).map(function (t, i) {
      return Object.assign({}, t, {
        status: statuses[i % statuses.length],
        progress: progresses[i % progresses.length],
        assigneeId: ""
      });
    });
    // Make the demo deterministic and visually rich: assign by role, split
    // engineering work across the two engineers.
    const engineerIds = defs.filter(function (a) { return a.role === "engineer"; }).map(function (a) { return a.id; });
    let engineerCursor = 0;
    rawTasks = rawTasks.map(function (t) {
      const roleAgents = defs.filter(function (a) { return a.role === t.role; });
      if (t.role === "engineer" && engineerIds.length) {
        t.assigneeId = engineerIds[engineerCursor % engineerIds.length];
        engineerCursor += 1;
      } else if (roleAgents.length) {
        t.assigneeId = roleAgents[0].id;
      }
      return t;
    });
    const baseAgents = defs.map(function (d, i) {
      return normalizeAgent(d, i, [], PALETTE[i % PALETTE.length]);
    });
    const tasks = rawTasks.map(function (t, i) {
      return normalizeTask(t, baseAgents, i);
    });
    const agents = defs.map(function (d, i) {
      return normalizeAgent(d, i, tasks, PALETTE[i % PALETTE.length]);
    });
    uniqueColors(agents);
    const derivedDone = tasks.filter(function (t) { return t.status === "done"; }).length;
    const derivedCompletion = Math.round(tasks.reduce(function (n, t) { return n + t.progress; }, 0) / Math.max(1, tasks.length));
    const mission = {
      id: "demo-sprint-01",
      title: "产品发布冲刺 · SPRINT 01",
      status: "active",
      description: "从调研到上线，6 个 agent 自己拆活、自己协作、自己收尾。",
      progress: derivedCompletion,
      deadline: "",
      autoRun: { status: "running" },
      stats: { tasks: tasks.length, done: derivedDone, review: tasks.filter(function (t) { return t.status === "review"; }).length, blocked: tasks.filter(function (t) { return t.status === "blocked"; }).length, approvals: 1 },
      updatedAt: new Date().toISOString()
    };
    return finalize({
      mode: "demo",
      sourceLabel: "DEMO ORBIT",
      mission: mission,
      missions: [
        { id: mission.id, title: mission.title, status: "active", progress: derivedCompletion, updatedAt: mission.updatedAt },
        { id: "demo-growth", title: "Q4 增长实验", status: "review", progress: 74, updatedAt: mission.updatedAt },
        { id: "demo-design", title: "设计系统 v2", status: "done", progress: 100, updatedAt: mission.updatedAt },
        { id: "demo-support", title: "客服知识库", status: "queued", progress: 12, updatedAt: mission.updatedAt }
      ],
      agents: agents,
      tasks: tasks,
      events: demoEvents(mission, agents),
      gates: [
        { key: "discuss", label: "DISCUSS", status: "done", progress: 100, color: "#55d6c2" },
        { key: "approve", label: "APPROVE", status: "review", progress: 74, color: "#f2b544" },
        { key: "execute", label: "EXECUTE", status: "running", progress: 58, color: "#7bd88f" },
        { key: "ship", label: "DELIVER", status: "queued", progress: 18, color: "#b58cff" }
      ],
      stats: {
        agents: agents.length,
        activeAgents: agents.filter(function (a) { return ["running", "review", "blocked"].indexOf(a.status) >= 0; }).length,
        tasks: tasks.length,
        done: tasks.filter(function (t) { return t.status === "done"; }).length,
        running: tasks.filter(function (t) { return t.status === "running"; }).length,
        review: tasks.filter(function (t) { return t.status === "review"; }).length,
        blocked: tasks.filter(function (t) { return t.status === "blocked"; }).length,
        completion: derivedCompletion,
        links: 0,
        tokens: 18420,
        cost: 0.0317,
        currency: "USD",
        approvals: 1
      },
      updatedAt: new Date().toISOString()
    }, tasks);
  }

  function normalizeLive(overview, detail, options) {
    options = options || {};
    const missions = (overview && overview.missions) || [];
    const selectedId = options.missionId || "";
    let mission = selectedId ? missions.find(function (m) { return m.id === selectedId; }) : null;
    if (!mission) {
      const detailed = detail && detail.mission ? detail.mission : null;
      if (detailed) mission = missions.find(function (m) { return m.id === detailed.id; }) || detailed;
      else mission = pickMission(missions);
    }
    if (!mission) throw new Error("no missions");
    const full = detail && detail.mission && detail.mission.id === mission.id ? detail.mission : mission;
    const rawTasks = (full.tasks || []).slice(0, 12);
    const rawMembers = (mission.members || full.members || []).slice(0, 8);
    // Include recently seen external agents when the selected mission has a
    // small crew, but keep the selected mission's members first.
    const directory = (overview && overview.agents) || [];
    const members = rawMembers.slice();
    directory.forEach(function (a) {
      if (members.length >= 6) return;
      if (!members.some(function (m) { return m.id === a.id; })) members.push(a);
    });
    if (!members.length) {
      throw new Error("mission has no agents");
    }
    const provisionalAgents = members.map(function (m, i) {
      return normalizeAgent(m, i, [], PALETTE[i % PALETTE.length]);
    });
    const tasks = rawTasks.map(function (t, i) {
      return normalizeTask(t, provisionalAgents, i);
    });
    const agents = members.map(function (m, i) {
      return normalizeAgent(m, i, tasks, PALETTE[i % PALETTE.length]);
    });
    uniqueColors(agents);
    // Re-bind tasks to the final agent ids/colors.
    tasks.forEach(function (t) {
      const a = agents.find(function (x) { return x.id === t.agentId; });
      if (a) { t.agentName = a.name; }
    });
    const status = missionStatus(mission.status);
    const stats = Object.assign({}, mission.stats || {});
    const done = tasks.filter(function (t) { return t.status === "done"; }).length || stats.done || 0;
    const completion = tasks.length
      ? Math.round(tasks.reduce(function (n, t) { return n + t.progress; }, 0) / tasks.length)
      : (stats.progress || 0);
    const activity = (overview && overview.activity) || [];
    const scopedActivity = activity.filter(function (e) {
      return !e.missionId || e.missionId === mission.id;
    });
    const events = (scopedActivity.length ? scopedActivity : activity).slice(0, 10).map(function (e) {
      return {
        id: e.id,
        at: e.at,
        title: e.title || e.detail || "SIGNAL",
        detail: e.detail || e.missionTitle || "",
        actorId: e.actorId || "",
        actorName: e.actorName || "",
        status: e.status || "done",
        kind: e.kind || "signal",
        missionTitle: e.missionTitle || mission.title
      };
    });
    const gateStatus = function (g) {
      if (g === "discuss") {
        const d = (mission.discussion || {}).status;
        return d === "done" || d === "partial" ? "done" : d === "running" || d === "queued" ? "running" : "queued";
      }
      if (g === "approve") {
        if (stats.approvals) return "review";
        return "done";
      }
      if (g === "execute") {
        if (completion >= 100) return "done";
        const auto = (mission.autoRun || {}).status || "";
        return auto === "running" ? "running" : completion > 0 ? "running" : "queued";
      }
      return completion >= 100 ? "done" : "queued";
    };
    const gates = [
      { key: "discuss", label: "DISCUSS", status: gateStatus("discuss"), progress: gateStatus("discuss") === "done" ? 100 : 40, color: "#55d6c2" },
      { key: "approve", label: "APPROVE", status: gateStatus("approve"), progress: stats.approvals ? 56 : 100, color: "#f2b544" },
      { key: "execute", label: "EXECUTE", status: gateStatus("execute"), progress: completion, color: "#7bd88f" },
      { key: "ship", label: "DELIVER", status: gateStatus("ship"), progress: completion >= 100 ? 100 : Math.round(completion * 0.6), color: "#b58cff" }
    ];
    const missionRows = missions.slice(0, 6).map(function (m) {
      const ms = missionStatus(m.status);
      return {
        id: m.id, title: m.title, status: m.status,
        statusLabel: ms.label, color: ms.color,
        progress: (m.stats && m.stats.progress) || 0,
        updatedAt: m.updatedAt || ""
      };
    });
    const tokens = tasks.reduce(function (n, t) {
      return n + Number((t.actual && t.actual.tokens) || 0);
    }, 0);
    return finalize({
      mode: "live",
      sourceLabel: "LIVE ORBIT",
      mission: {
        id: mission.id,
        title: mission.title,
        status: mission.status,
        description: mission.description || "",
        progress: completion,
        deadline: mission.deadline || "",
        autoRun: mission.autoRun || {},
        stats: { tasks: tasks.length, done: done, review: stats.review || 0, blocked: stats.blocked || 0, approvals: stats.approvals || 0 },
        updatedAt: mission.updatedAt || ""
      },
      missions: missionRows,
      agents: agents,
      tasks: tasks,
      events: events,
      gates: gates,
      stats: {
        agents: agents.length,
        activeAgents: agents.filter(function (a) { return ["running", "review", "blocked"].indexOf(a.status) >= 0; }).length,
        tasks: tasks.length,
        done: done,
        running: tasks.filter(function (t) { return t.status === "running"; }).length,
        review: tasks.filter(function (t) { return t.status === "review"; }).length,
        blocked: tasks.filter(function (t) { return t.status === "blocked"; }).length,
        completion: completion,
        links: 0,
        tokens: tokens,
        cost: 0,
        currency: mission.currency || "USD",
        approvals: stats.approvals || 0
      },
      updatedAt: new Date().toISOString()
    }, tasks);
  }

  function finalize(model, tasks) {
    const agents = model.agents || [];
    const links = buildLinks(agents, tasks || []);
    model.links = links;
    model.stats.links = links.length;
    if (!model.stats.tasks) model.stats.tasks = (tasks || []).length;
    if (!model.stats.agents) model.stats.agents = agents.length;
    if (model.stats.completion == null) {
      model.stats.completion = tasks && tasks.length
        ? Math.round(tasks.reduce(function (n, t) { return n + t.progress; }, 0) / tasks.length)
        : 0;
    }
    model.generatedAt = Date.now();
    return model;
  }

  AO.StarRingModel = {
    demo: demo,
    normalizeLive: normalizeLive,
    pickMission: pickMission,
    hash: hash,
    clamp: clamp,
    palette: PALETTE,
    statusKey: statusKey,
    taskStatus: taskStatus,
    taskLabel: taskLabel,
    missionStatus: missionStatus
  };
})();

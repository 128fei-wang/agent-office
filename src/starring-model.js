(function () {
  "use strict";

  const AO = (window.AgentOffice = window.AgentOffice || {});
  // Cooled identity palette for the HUD dots. The canvas pulls these further
  // toward steel; keeping the source muted avoids a rainbow in either place.
  const PALETTE = ["#6fcbbd", "#e6b86c", "#b99aa6", "#8aa9c9", "#7fd0bd", "#c9a07a", "#8fd3ff"];
  const TASK_COLORS = {
    done: "#6fcbbd",
    running: "#7fd0bd",
    working: "#7fd0bd",
    review: "#e6b86c",
    blocked: "#e07a7a",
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
  const CODE_LABELS = {
    running: "BUILDING",
    review: "REVIEW",
    done: "SHIPPED",
    blocked: "FAILED",
    queued: "QUEUED"
  };
  const CODE_COLORS = {
    running: "#7fd0bd",
    review: "#e6b86c",
    done: "#8fb4c8",
    blocked: "#e07a7a",
    queued: "#6f8795"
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

  function softColor(hex, amount) {
    const raw = String(hex || "").replace("#", "");
    const full = raw.length === 3 ? raw.split("").map(function (c) { return c + c; }).join("") : raw;
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return "#8fb4c8";
    const mix = amount == null ? 0.4 : amount;
    const r = Math.round(((n >> 16) & 255) * (1 - mix) + 143 * mix);
    const g = Math.round(((n >> 8) & 255) * (1 - mix) + 180 * mix);
    const b = Math.round((n & 255) * (1 - mix) + 200 * mix);
    return "#" + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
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

  function codeStatus(raw) {
    const s = String(raw || "").toLowerCase();
    if (s === "waiting_approval" || s === "review") return "review";
    if (s === "failed" || s === "error" || s === "blocked") return "blocked";
    if (s === "done" || s === "committed" || s === "pushed") return "done";
    if (s === "running") return "running";
    return "queued";
  }

  function codeLabel(raw) {
    return CODE_LABELS[codeStatus(raw)] || CODE_LABELS.queued;
  }

  function diffSummary(text) {
    let files = 0, add = 0, del = 0;
    String(text || "").split("\n").forEach(function (line) {
      if (line.startsWith("diff --git ")) files += 1;
      else if (line.charAt(0) === "+" && !line.startsWith("+++")) add += 1;
      else if (line.charAt(0) === "-" && !line.startsWith("---")) del += 1;
    });
    return { files: files, add: add, del: del };
  }

  function testStatus(output) {
    const text = String(output || "");
    if (!text.trim()) return "not-run";
    if (/(^|\n)\s*OK\b|passed|success|0 failures/i.test(text)) return "passed";
    if (/FAILED|failed|error/i.test(text)) return "failed";
    return "passed";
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
    if (s === "done") return { key: "done", label: "ARCHIVED", color: "#6fcbbd" };
    if (s === "blocked" || s === "error") return { key: "blocked", label: "BLOCKED", color: "#e07a7a" };
    if (s === "review") return { key: "review", label: "GATE", color: "#e6b86c" };
    if (s === "running") return { key: "running", label: "LIVE", color: "#7fd0bd" };
    return { key: "active", label: "ACTIVE", color: "#6fcbbd" };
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
      artifactIds: (task.artifactIds || []).slice(0, 8),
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
      color: softColor(member.color || fallbackColor || roleColor(member.role), 0.48),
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

  function normalizeCodeRun(run, agents, tasks) {
    if (!run || !run.id) return null;
    const status = codeStatus(run.status);
    const task = (tasks || []).find(function (t) { return t.id === run.taskId; }) || null;
    let agent = task ? (agents || []).find(function (a) { return a.id === task.agentId; }) : null;
    if (!agent && (agents || []).length) agent = agents[0];
    const diff = diffSummary(run.diff);
    const comments = Array.isArray(run.reviewComments) ? run.reviewComments : [];
    const progress = status === "done" ? 100 : status === "review" ? 90 :
      status === "running" ? 64 : status === "blocked" ? 36 : 12;
    return {
      id: run.id,
      branch: run.branch || run.id,
      prompt: run.prompt || "",
      title: run.prompt || run.branch || run.id,
      status: status,
      statusLabel: codeLabel(status),
      color: CODE_COLORS[status] || CODE_COLORS.queued,
      taskId: run.taskId || "",
      taskTitle: task ? task.title : "",
      agentId: task ? task.agentId : (agent ? agent.id : ""),
      agentName: task ? task.agentName : (agent ? agent.name : "UNASSIGNED"),
      agentColor: agent ? agent.color : CODE_COLORS[status],
      diffFiles: diff.files,
      add: diff.add,
      del: diff.del,
      comments: comments.length,
      commentList: comments.slice(0, 4).map(function (comment) {
        return {
          id: comment.id || "",
          file: comment.file || "",
          line: Number(comment.line) || 0,
          side: comment.side === "old" ? "old" : "new",
          body: comment.body || ""
        };
      }),
      checkpoint: !!run.checkpointCommit || !!run.checkpointRef,
      checkpointCommit: run.checkpointCommit || "",
      permission: run.permission || "review",
      executor: run.executor || "cli",
      testStatus: testStatus(run.testOutput),
      testCommand: run.testCommand || "",
      committedAt: run.committedAt || "",
      pushedAt: run.pushedAt || "",
      pushedBranch: run.pushedBranch || "",
      mergeCommit: run.mergeCommit || "",
      prUrl: run.prUrl || "",
      failReason: run.failReason || "",
      reviewReason: run.reviewReason || "",
      updatedAt: run.endedAt || run.startedAt || run.createdAt || "",
      startedAt: run.startedAt || run.createdAt || "",
      progress: progress,
      kind: "code"
    };
  }

  function normalizeCodeRuns(rows, agents, tasks) {
    const seen = {};
    return (rows || []).map(function (run) {
      return normalizeCodeRun(run, agents, tasks);
    }).filter(function (run) {
      if (!run || seen[run.id]) return false;
      seen[run.id] = true;
      return true;
    }).sort(function (a, b) {
      const weight = { running: 0, review: 1, blocked: 2, queued: 3, done: 4 };
      return (weight[a.status] - weight[b.status]) ||
        String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    }).slice(0, 8);
  }

  function normalizeApproval(row, tasks) {
    if (!row || !row.id) return null;
    const pending = row.status === "pending" || row.status === "review";
    const approved = row.status === "approved" || row.status === "resolved";
    const status = pending ? "review" : approved ? "done" : "blocked";
    const task = (tasks || []).find(function (t) { return t.id === row.taskId; }) || null;
    return {
      id: row.id,
      title: row.title || row.type || "APPROVAL",
      type: row.type || "approval",
      description: row.description || "",
      status: status,
      statusLabel: pending ? "WAITING" : approved ? "APPROVED" : "REJECTED",
      color: pending ? "#e6b86c" : approved ? "#7fd0bd" : "#e07a7a",
      taskId: row.taskId || "",
      taskTitle: task ? task.title : ((row.task || {}).title || ""),
      amount: Number(row.amount) || 0,
      currency: row.currency || "",
      options: (row.options || []).map(function (option) {
        return option.label || option.id || String(option);
      }).slice(0, 4),
      optionItems: (row.options || []).map(function (option) {
        return {
          id: String(option.id || option.label || option),
          label: String(option.label || option.id || option)
        };
      }).slice(0, 4),
      optionCount: (row.options || []).length,
      createdAt: row.createdAt || "",
      kind: "approval"
    };
  }

  function normalizeApprovals(rows, tasks) {
    return (rows || []).map(function (row) {
      return normalizeApproval(row, tasks);
    }).filter(Boolean).sort(function (a, b) {
      return (a.status === "review" ? 0 : 1) - (b.status === "review" ? 0 : 1) ||
        String(b.createdAt || "").localeCompare(String(a.createdAt || ""));
    }).slice(0, 6);
  }

  function normalizeArtifact(row, tasks) {
    if (!row || !row.id) return null;
    const task = (tasks || []).find(function (t) {
      return (t.artifactIds || []).indexOf(row.id) >= 0;
    }) || null;
    return {
      id: row.id,
      name: row.name || row.id,
      kind: row.kind || "file",
      mime: row.mime || "",
      size: Number(row.size) || 0,
      taskId: task ? task.id : "",
      taskTitle: task ? task.title : "",
      createdAt: row.createdAt || "",
      color: row.kind === "image" ? "#8fb4c8" :
        row.kind === "code" ? "#89c9c1" : "#b7a98a",
      kindLabel: String(row.kind || "file").toUpperCase(),
      kindType: "artifact"
    };
  }

  function normalizeArtifacts(rows, tasks) {
    return (rows || []).map(function (row) {
      return normalizeArtifact(row, tasks);
    }).filter(Boolean).slice(0, 10);
  }

  function cargoSummary(delivery, artifacts) {
    delivery = delivery || {};
    const verification = delivery.verification || {};
    return {
      files: Number(delivery.fileCount) || 0,
      code: Number(delivery.codeFiles) || 0,
      docs: Number(delivery.docFiles) || 0,
      tasks: Number(delivery.tasksWithFiles) || 0,
      agents: Number(delivery.agentCount) || 0,
      passed: Number(verification.passed) || 0,
      failed: Number(verification.failed) || 0,
      missing: Number(verification.missing) || 0,
      warnings: (delivery.warnings || []).length,
      entrypoints: (delivery.entrypoints || []).slice(0, 3),
      artifacts: (artifacts || []).length
    };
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
    const codeNow = new Date().toISOString();
    const codeRuns = normalizeCodeRuns([
      {
        id: "cr-demo-hero", branch: "ao/cr-hero-nav", status: "running",
        prompt: "Hero 与导航接入发布主题", taskId: tasks[3] ? tasks[3].id : "",
        testCommand: "npm test", testOutput: "Ran 8 tests\nOK", permission: "review",
        startedAt: codeNow, checkpointCommit: "7c1a9f2",
        reviewComments: [
          { id: "rc-demo-1", file: "src/pages/Home.tsx", line: 42, side: "new", body: "CTA 的空状态要保留，否则首屏会塌。" },
          { id: "rc-demo-2", file: "src/styles/hero.css", line: 18, side: "old", body: "这里不要动断点，移动端已经验收过。" }
        ],
        diff: "diff --git a/src/pages/Home.tsx b/src/pages/Home.tsx\n--- a/src/pages/Home.tsx\n+++ b/src/pages/Home.tsx\n@@ -1 +1 @@\n-old\n+<Hero copy={copy} />\n"
      },
      {
        id: "cr-demo-pricing", branch: "ao/cr-pricing-faq", status: "waiting_approval",
        prompt: "定价页与 FAQ 的发布前复核", taskId: tasks[4] ? tasks[4].id : "",
        testCommand: "npm test", testOutput: "Ran 8 tests\nOK", permission: "review",
        startedAt: codeNow,
        reviewComments: [
          { id: "rc-demo-3", file: "src/pages/Pricing.tsx", line: 27, side: "new", body: "对比表在窄屏下需要横向滚动提示。" }
        ],
        diff: "diff --git a/src/pages/Pricing.tsx b/src/pages/Pricing.tsx\n--- a/src/pages/Pricing.tsx\n+++ b/src/pages/Pricing.tsx\n@@ -1 +1 @@\n-old\n+<PricingCard highlighted />\n"
      },
      {
        id: "cr-demo-release", branch: "ao/cr-release-check", status: "done",
        prompt: "端到端测试与发布检查", taskId: tasks[6] ? tasks[6].id : "",
        testCommand: "npm test", testOutput: "Ran 12 tests\nOK", permission: "auto",
        startedAt: codeNow, checkpointCommit: "d2f4a80",
        committedAt: codeNow, mergeCommit: "d2f4a80",
        diff: "diff --git a/tests/e2e/launch.spec.ts b/tests/e2e/launch.spec.ts\n--- a/tests/e2e/launch.spec.ts\n+++ b/tests/e2e/launch.spec.ts\n@@ -1 +1 @@\n-old\n+test('publish', async () => {})\n"
      }
    ], agents, tasks);
    const approvals = normalizeApprovals([
      {
        id: "apr-demo-spend", type: "spend", title: "发布投放预算确认",
        description: "上线后 24 小时的投放预算，需老板确认。",
        amount: 1200, currency: "CNY", status: "pending",
        taskId: tasks[4] ? tasks[4].id : "", createdAt: codeNow,
        options: [{ label: "批准 1200" }, { label: "减半" }]
      },
      {
        id: "apr-demo-login", type: "authorization", title: "发布账号登录授权",
        description: "发布窗口需要生产环境登录权限。",
        status: "pending", createdAt: codeNow, service: "github.com",
        scopes: ["repo:write", "deploy:production"],
        taskId: tasks[6] ? tasks[6].id : "",
        options: [{ label: "已授权" }]
      }
    ], tasks);
    const artifacts = normalizeArtifacts([
      { id: "art-demo-1", name: "release-manifest.json", kind: "code", mime: "application/json", size: 2480, createdAt: codeNow },
      { id: "art-demo-2", name: "hero.tsx", kind: "code", mime: "text/typescript", size: 8120, createdAt: codeNow },
      { id: "art-demo-3", name: "launch-report.md", kind: "doc", mime: "text/markdown", size: 6400, createdAt: codeNow },
      { id: "art-demo-4", name: "pricing-check.png", kind: "image", mime: "image/png", size: 124000, createdAt: codeNow },
      { id: "art-demo-5", name: "e2e-results.json", kind: "code", mime: "application/json", size: 3200, createdAt: codeNow },
      { id: "art-demo-6", name: "rollback-plan.md", kind: "doc", mime: "text/markdown", size: 4100, createdAt: codeNow }
    ], tasks);
    const cargo = cargoSummary({
      fileCount: 18, codeFiles: 11, docFiles: 4, tasksWithFiles: 6, agentCount: 5,
      warnings: [], entrypoints: ["index.html", "src/pages/Home.tsx"],
      verification: { passed: 9, failed: 0, missing: 1 }
    }, artifacts);
    const mission = {
      id: "demo-sprint-01",
      title: "产品发布冲刺 · SPRINT 01",
      status: "active",
      description: "从调研到上线，6 个 agent 自己拆活、自己协作、自己收尾。",
      progress: derivedCompletion,
      deadline: "",
      autoRun: { status: "running" },
      workflow: { status: "ready", version: "2.0" },
      delivery: { status: "partial", fileCount: cargo.files },
      stats: { tasks: tasks.length, done: derivedDone, review: tasks.filter(function (t) { return t.status === "review"; }).length, blocked: tasks.filter(function (t) { return t.status === "blocked"; }).length, approvals: approvals.filter(function (a) { return a.status === "review"; }).length },
      updatedAt: new Date().toISOString()
    };
    const demoFeed = demoEvents(mission, agents).concat(codeRuns.map(function (run, i) {
      return {
        id: "demo-code-event-" + i, at: new Date(Date.now() - (i + 1) * 54000).toISOString(),
        title: "CODE " + run.statusLabel + " · " + run.branch,
        detail: run.taskTitle || run.title,
        actorId: run.agentId, actorName: run.agentName,
        status: run.status, kind: "code", missionTitle: mission.title
      };
    })).concat(approvals.filter(function (a) { return a.status === "review"; }).map(function (a) {
      return {
        id: "demo-approval-event-" + a.id, at: a.createdAt || codeNow,
        title: "APPROVAL · " + a.title, detail: a.taskTitle || a.type,
        actorName: "BOSS GATE", status: "review", kind: "approval", missionTitle: mission.title
      };
    })).sort(function (a, b) {
      return String(b.at || "").localeCompare(String(a.at || ""));
    }).slice(0, 12);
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
      codeRuns: codeRuns,
      approvals: approvals,
      artifacts: artifacts,
      cargo: cargo,
      events: demoFeed,
      gates: [
        { key: "discuss", label: "DISCUSS", status: "done", progress: 100, color: "#6fcbbd" },
        { key: "approve", label: "APPROVE", status: "review", progress: 74, color: "#e6b86c" },
        { key: "execute", label: "EXECUTE", status: "running", progress: 58, color: "#7fd0bd" },
        { key: "ship", label: "DELIVER", status: "queued", progress: 18, color: "#8aa9c9" }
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
        approvals: approvals.filter(function (a) { return a.status === "review"; }).length,
        codeRuns: codeRuns.length,
        activeCodeRuns: codeRuns.filter(function (r) { return r.status === "running" || r.status === "review"; }).length,
        codeComments: codeRuns.reduce(function (n, r) { return n + r.comments; }, 0),
        checkpoints: codeRuns.filter(function (r) { return r.checkpoint; }).length,
        artifacts: artifacts.length,
        cargoFiles: cargo.files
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
    const codeRuns = normalizeCodeRuns((options.codeRuns || []).filter(function (run) {
      return !run.missionId || run.missionId === mission.id;
    }), agents, tasks);
    const approvalRows = (full.approvals || mission.approvals || overview.approvals || []).filter(function (a) {
      return !a.missionId || a.missionId === mission.id;
    });
    const approvals = normalizeApprovals(approvalRows, tasks);
    const artifacts = normalizeArtifacts(full.artifacts || mission.artifacts || [], tasks);
    const cargo = cargoSummary(full.delivery || mission.delivery || {}, artifacts);
    const pendingApprovals = approvals.filter(function (a) { return a.status === "review"; }).length;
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
    const baseEvents = (scopedActivity.length ? scopedActivity : activity).slice(0, 10).map(function (e) {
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
    const codeEvents = codeRuns.slice(0, 4).map(function (run, i) {
      return {
        id: "code-event-" + run.id + "-" + i,
        at: run.updatedAt || run.startedAt || new Date().toISOString(),
        title: "CODE " + run.statusLabel + " · " + run.branch,
        detail: run.taskTitle || run.title,
        actorId: run.agentId,
        actorName: run.agentName || "CODE OPS",
        status: run.status,
        kind: "code",
        missionTitle: mission.title
      };
    });
    const approvalEvents = approvals.filter(function (a) {
      return a.status === "review";
    }).slice(0, 3).map(function (approval) {
      return {
        id: "approval-event-" + approval.id,
        at: approval.createdAt || new Date().toISOString(),
        title: "APPROVAL · " + approval.title,
        detail: approval.taskTitle || approval.type,
        actorId: "",
        actorName: "BOSS GATE",
        status: "review",
        kind: "approval",
        missionTitle: mission.title
      };
    });
    const events = baseEvents.concat(codeEvents, approvalEvents).sort(function (a, b) {
      return String(b.at || "").localeCompare(String(a.at || ""));
    }).slice(0, 12);
    const gateStatus = function (g) {
      if (g === "discuss") {
        const d = (mission.discussion || {}).status;
        return d === "done" || d === "partial" ? "done" : d === "running" || d === "queued" ? "running" : "queued";
      }
      if (g === "approve") {
        if (pendingApprovals || stats.approvals) return "review";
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
      { key: "discuss", label: "DISCUSS", status: gateStatus("discuss"), progress: gateStatus("discuss") === "done" ? 100 : 40, color: "#6fcbbd" },
      { key: "approve", label: "APPROVE", status: gateStatus("approve"), progress: (pendingApprovals || stats.approvals) ? 56 : 100, color: "#e6b86c" },
      { key: "execute", label: "EXECUTE", status: gateStatus("execute"), progress: completion, color: "#7fd0bd" },
      { key: "ship", label: "DELIVER", status: gateStatus("ship"), progress: completion >= 100 ? 100 : Math.round(completion * 0.6), color: "#8aa9c9" }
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
    const evaluation = full.evaluation || mission.evaluation || {};
    const taskTokens = tasks.reduce(function (n, t) {
      return n + Number((t.actual && t.actual.tokens) || 0);
    }, 0);
    const tokens = Number(evaluation.actualTokens) || taskTokens;
    const cost = Number(evaluation.modelCost) || 0;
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
        workflow: mission.workflow || {},
        delivery: mission.delivery || {},
        stats: { tasks: tasks.length, done: done, review: stats.review || 0, blocked: stats.blocked || 0, approvals: pendingApprovals },
        updatedAt: mission.updatedAt || ""
      },
      missions: missionRows,
      agents: agents,
      tasks: tasks,
      codeRuns: codeRuns,
      approvals: approvals,
      artifacts: artifacts,
      cargo: cargo,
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
        cost: cost,
        currency: (evaluation.currency) || mission.currency || "USD",
        approvals: pendingApprovals,
        codeRuns: codeRuns.length,
        activeCodeRuns: codeRuns.filter(function (r) { return r.status === "running" || r.status === "review"; }).length,
        codeComments: codeRuns.reduce(function (n, r) { return n + r.comments; }, 0),
        checkpoints: codeRuns.filter(function (r) { return r.checkpoint; }).length,
        artifacts: artifacts.length,
        cargoFiles: cargo.files
      },
      updatedAt: new Date().toISOString()
    }, tasks);
  }

  function finalize(model, tasks) {
    const agents = model.agents || [];
    const links = buildLinks(agents, tasks || []);
    model.links = links;
    model.stats.links = links.length;
    model.codeRuns = Array.isArray(model.codeRuns) ? model.codeRuns : [];
    model.approvals = Array.isArray(model.approvals) ? model.approvals : [];
    model.artifacts = Array.isArray(model.artifacts) ? model.artifacts : [];
    model.cargo = model.cargo || cargoSummary({}, model.artifacts);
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
    codeStatus: codeStatus,
    codeLabel: codeLabel,
    diffSummary: diffSummary,
    missionStatus: missionStatus
  };
})();

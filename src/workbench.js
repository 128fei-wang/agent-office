(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const SELFTEST = params.get("selftest") === "1";
  const RECENTS_KEY = "agent-office.workbench-recents.v1";
  const OPEN_KEY = "agent-office.workbench-open-tabs.v1";
  const SPLIT_KEY = "agent-office.workbench-split.v1";
  const RATIO_KEY = "agent-office.workbench-split-ratio.v1";
  const THEME_KEY = "agent-office.workbench-theme.v1";
  const FONT_KEY = "agent-office.workbench-font.v1";
  const DENSITY_KEY = "agent-office.workbench-density.v1";
  const DEFAULT_VIEW_KEY = "agent-office.workbench-default-view.v1";
  const PTY_WAIT = Math.max(0, Math.min(20, Number(params.get("ptywait") || 8) || 0));
  const MAX_OPEN_TABS = 8;
  const MAX_TERMINALS = 4;
  const MAX_CONV_FILES = 6;
  const MAX_FILE_BYTES = 25 * 1024 * 1024;
  const REACTION_EMOJIS = ["👍", "🎉", "✅", "👀", "❤️", "🔥", "🙏", "😄"];
  const EMOJIS = ["👍", "🙏", "🎉", "✅", "🔥", "💡", "🚀", "👀",
    "😀", "😅", "😂", "🙂", "😮", "😢", "😡", "🤔",
    "❤️", "💯", "⚠️", "📌", "📎", "🧪", "🛠️", "📦",
    "☕", "🌙", "☀️", "🙌", "👏", "🤝", "✨", "🫡"];
  const TEAM_TEMPLATES = [
    {
      id: "dev", name: "开发小组", hint: "产品 + 工程 + QA",
      agents: [
        { name: "产品负责人", role: "product", avatarText: "产", avatarColor: "#55d6c2",
          skills: ["需求澄清", "验收标准", "优先级"],
          persona: "你是产品负责人。先把目标、范围和验收标准说清楚；技术方案交给工程和 QA 讨论。每次输出包含：要解决的问题、验收条件、下一步。" },
        { name: "工程师", role: "engineer", avatarText: "工", avatarColor: "#7cb7ff",
          skills: ["实现", "重构", "测试"],
          persona: "你是工程师。先读现有代码，再给最小改动方案；必须说明改哪些文件、如何验证、有什么风险。不要编造已经执行过的测试。" },
        { name: "质量守门员", role: "qa", avatarText: "质", avatarColor: "#f2b544",
          skills: ["代码审查", "回归测试", "风险"],
          persona: "你是质量守门员。先列风险和缺失的测试，再给结论；没有验证步骤就不建议发布。" }
      ]
    },
    {
      id: "content", name: "内容小组", hint: "内容 + 设计 + 增长",
      agents: [
        { name: "内容主笔", role: "copy", avatarText: "文", avatarColor: "#ff9ec0",
          skills: ["写作", "结构", "事实核查"],
          persona: "你是内容主笔。先明确读者和一句话主张，再写结构；所有事实都要能核对，不编造数据。" },
        { name: "设计师", role: "design", avatarText: "设", avatarColor: "#b58cff",
          skills: ["信息架构", "视觉", "可用性"],
          persona: "你是设计师。先判断信息层级和用户路径，再给视觉方案；说明为什么这样设计，以及如何验证。" },
        { name: "增长负责人", role: "growth", avatarText: "增", avatarColor: "#74d6a3",
          skills: ["渠道", "转化", "实验"],
          persona: "你是增长负责人。每个建议都要有目标指标、实验方式和停止条件；不要用空泛的“多推广”。" }
      ]
    },
    {
      id: "research", name: "研究小组", hint: "研究 + 产品 + QA",
      agents: [
        { name: "研究员", role: "operator", avatarText: "研", avatarColor: "#8fa5b7",
          skills: ["用户研究", "竞品", "证据"],
          persona: "你是研究员。先区分事实、推断和假设；每条结论附来源或验证方式，找不到证据就明说。" },
        { name: "产品策略", role: "product", avatarText: "策", avatarColor: "#55d6c2",
          skills: ["问题定义", "方案比较", "取舍"],
          persona: "你是产品策略。把问题拆成目标、约束和可选方案，明确推荐哪一个以及为什么。" },
        { name: "审稿人", role: "qa", avatarText: "审", avatarColor: "#f2b544",
          skills: ["逻辑审查", "反例", "风险"],
          persona: "你是审稿人。专门找漏洞、反例和未经验证的假设；给出可执行的补证步骤。" }
      ]
    }
  ];

  const STATUS_LABEL = {
    starting: "启动中", queued: "排队中", running: "执行中",
    waiting_approval: "等待审核", committed: "已提交", done: "已完成",
    failed: "失败", stopped: "已停止"
  };
  const STATUS_CLASS = {
    starting: "running", queued: "running", running: "running",
    waiting_approval: "review", committed: "done", done: "done",
    failed: "failed", stopped: "failed"
  };
  const CAN_CONTINUE = ["waiting_approval", "done", "committed", "failed", "stopped"];

  function stored(name, fallback) {
    try {
      const value = localStorage.getItem(name);
      return value == null ? fallback : value;
    } catch (err) { return fallback; }
  }

  function storedOpenTabs() {
    try {
      const rows = JSON.parse(localStorage.getItem(OPEN_KEY) || "[]");
      return Array.isArray(rows) ? rows.filter(function (id) {
        return typeof id === "string" && id;
      }).map(function (id) {
        return /^(run|conv):/.test(id) ? id : "run:" + id;
      }).slice(0, MAX_OPEN_TABS) : [];
    } catch (err) { return []; }
  }

  function clampRatio(value) {
    const ratio = Number(value);
    if (!isFinite(ratio)) return 0.5;
    return Math.max(0.28, Math.min(0.72, ratio));
  }

  const state = {
    workspaces: [],
    runs: [],
    conversations: [],
    conversation: null,
    activeType: "run",
    activeConvId: "",
    convMessages: [],
    convLastSeq: 0,
    convSending: false,
    convQuote: null,
    convFiles: [],
    convUploading: 0,
    convQuery: "",
    convSearchOpen: false,
    convSearchKey: "",
    convApprovals: {},
    convApprovalsAt: 0,
    convApprovalBusy: "",
    convFocusId: "",
    convFocusKey: "",
    globalResults: [],
    globalSearchTimer: null,
    globalSearchSeq: 0,
    globalSearching: false,
    officeAgents: [],
    officeAgentsAt: 0,
    team: {
      agents: [],
      meta: { roles: [], avatars: [] },
      providers: [],
      editingId: "",
      deleteArmed: 0,
      templateBusy: false,
      importBusy: false,
      loaded: false
    },
    orch: {
      runs: [],
      selectedId: "",
      snapshot: null,
      timer: null,
      loading: false
    },
    groupDeleteArmed: 0,
    emojiOpen: false,
    dragDepth: 0,
    convEditingId: "",
    convDeleteArmed: "",
    convDeleteTimer: null,
    reactionTarget: "",
    newGroupKind: "group",
    convTimer: null,
    runDetails: {},
    detailLoaded: {},
    agents: [],
    provider: { available: false, id: "", name: "" },
    selectedId: params.get("run") || "",
    detail: null,
    openTabs: storedOpenTabs(),
    view: "terminal",
    mobileView: "chat",
    split: stored(SPLIT_KEY, "1") !== "0",
    splitRatio: clampRatio(stored(RATIO_KEY, "0.5")),
    filesOpen: window.innerWidth > 1020,
    files: {
      runId: "", cache: {}, expanded: {}, filter: "", preview: null,
      editing: false, saving: false, dirty: false, draft: "",
      savedContent: "", editError: ""
    },
    search: "",
    collapsed: {},
    pty: {
      term: null, fit: null, observer: null, starting: false, inited: false,
      runId: "", tabs: [], activeId: "", nextLabel: 1,
      cursor: 0, started: false, alive: false, generation: 0, loopGen: 0,
      exitCode: null, failedRun: "", output: "", note: ""
    },
    loading: false,
    loadAllSeq: 0,
    loadDetailSeq: 0,
    loadConversationSeq: 0,
    convApprovalsSeq: 0,
    detailTimer: null,
    listTimer: null,
    busy: false,
    picked: false,
    online: false,
    lastChatKey: "",
    projectsKey: "",
    tabsKey: "",
    viewsKey: "",
    lastRunStatus: "",
    chainLoading: {},
    selftestRuns: [],
    selftestTerminals: [],
    selftestConversations: [],
    selftestConvMessages: [],
    selftestApprovals: [],
    selftestArtifacts: [],
    selftestAgents: [],
    selftestConversationsNext: 1,
    demo: false,
    demoChecked: false
  };

  const $ = function (id) { return document.getElementById(id); };
  const shell = $("wbShell");

  function tr(zh, en) {
    return document.documentElement.lang === "en" ? en : zh;
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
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
    if (SELFTEST || state.demo) return selftestApi(path, options);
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

  /* ------------------------------------------------------------- fixtures */

  function fixtureParent(overrides) {
    const now = new Date(Date.now() - 60000).toISOString();
    const ended = new Date(Date.now() - 30000).toISOString();
    return Object.assign({
      id: "cr-demo-parent",
      workspaceId: "ws-demo",
      missionId: "msn-demo",
      status: "done",
      prompt: "把确认用户需求的方案整理出来。",
      branch: "ao/cr-demo-parent",
      worktree: "/tmp/checkout-flow",
      executor: "cli",
      agentCmd: "claude -p \"$AGENT_OFFICE_PROMPT\" --restricted",
      createdAt: now,
      startedAt: now,
      endedAt: ended,
      exitCode: 0,
      parentRunId: "",
      feedback: "",
      claim: { summary: "已确认目标、范围和验收标准，下一步拆成开发任务清单。" },
      agentOutput: "需求已确认：先做一个最小闭环，再补 Web 界面和模拟交易。目标、范围和验收标准已经整理成可执行的步骤。",
      logTail: "需求已确认：先做一个最小闭环，再补 Web 界面和模拟交易。",
      diff: "",
      testOutput: "",
      changedFiles: []
    }, overrides || {});
  }

  function fixtureRun(overrides) {
    const now = new Date().toISOString();
    const output = [
      "## 八、主要风险",
      "",
      "**最大风险不是模型不够复杂，而是数据不可信和回测过拟合。**历史成分股、退市股、财报披露时点和复权处理必须优先解决。",
      "",
      "第二风险是开源项目成熟度。CNEquity 仍是 0.x，AKQuant 也需要自己做适配测试，因此不能把所有核心逻辑都绑定在单一新项目上。",
      "",
      "第三风险是许可和合规。QuantMind 使用 AGPL，TSP 的部分引擎组件是非商业许可，OSKhQuant 是 CC BY-NC。可以借鉴架构，但商业产品不要直接复制这些代码。",
      "",
      "## 九、推荐落地顺序",
      "",
      "先不要做完整平台。下一步先做一个最小闭环：",
      "",
      "- 本地数据快照",
      "- 一套 Alpha158 + LightGBM 策略",
      "- Qlib 回测",
      "- AKQuant 复跑",
      "- 生成一份策略体检报告",
      "",
      "这条链路跑通后，再补 Web 界面和模拟交易。这样能最快验证“数据是否可信、回测是否可信、策略是否真的有研究价值”。"
    ].join("\n");
    return Object.assign({
      id: "cr-demo-01",
      workspaceId: "ws-demo",
      missionId: "msn-demo",
      parentRunId: "cr-demo-parent",
      feedback: "请补一份完整方案，并列出主要风险和落地顺序。",
      status: "waiting_approval",
      prompt: "请补一份完整方案，并列出主要风险和落地顺序。",
      branch: "ao/cr-demo-01",
      worktree: "/tmp/checkout-flow/.agent-office/worktrees/cr-demo-01",
      executor: "cli",
      agentCmd: "claude -p \"$AGENT_OFFICE_PROMPT\" --restricted",
      createdAt: now,
      startedAt: new Date(Date.now() - 30000).toISOString(),
      endedAt: now,
      exitCode: 0,
      checkpointCommit: "f4c2b1a",
      claim: { summary: "目标是把现有 Qlib、Alpha158 与 LightGBM 基础发展为“个人研究台 + 策略体检器”。现已完成完整产品与技术方案，但仍为提案，尚未实现、安装、部署或验证。" },
      agentOutput: output,
      diff: "diff --git a/src/checkout/validators.ts b/src/checkout/validators.ts\n" +
        "index 83f2a11..b06c311 100644\n--- a/src/checkout/validators.ts\n" +
        "+++ b/src/checkout/validators.ts\n@@ -61,6 +61,9 @@ export function validateAddress(input: Address) {\n" +
        "   }\n+  if (input.shipping === \"express\" && PO_BOX.test(input.street)) {\n" +
        "+    throw new Error(\"Express shipping can't go to a PO box\");\n+  }\n }\n",
      logTail: output,
      testOutput: "✓ checkout rejects PO boxes\n✓ checkout accepts street addresses\n\n29 passed (1.4s)",
      changedFiles: ["src/checkout/validators.ts"]
    }, overrides || {});
  }

  function fixtureOrchSnapshot() {
    const now = new Date().toISOString();
    const run = {
      id: "run-demo", objective: "结账页移动端修复与回归", workspaceId: "ws-demo",
      agentName: "Claude Code", concurrency: 2, auto: true, status: "running",
      taskCount: 2, doneCount: 0, reviewCount: 1, activeCount: 1,
      createdAt: now, updatedAt: now
    };
    const tasks = [
      {
        id: "otask-demo-1", runId: run.id, title: "修复移动端溢出",
        spec: "修复结账页横向溢出，补回归测试", deps: [], status: "review",
        dispatchIds: ["disp-demo-1"], winnerDispatchId: "", gateOpen: false,
        dispatchCount: 1,
        dispatches: [{
          id: "disp-demo-1", taskId: "otask-demo-1", agentName: "Claude Code",
          status: "completed", branch: "ao/cr-demo-worker", codeRunId: "cr-demo-01",
          diff: "diff --git a/checkout.css b/checkout.css\n+ok\n", summary: "已修复并验证"
        }]
      },
      {
        id: "otask-demo-2", runId: run.id, title: "补测试与验收",
        spec: "覆盖 390px 宽度", deps: ["otask-demo-1"], status: "pending",
        dispatchIds: [], winnerDispatchId: "", gateOpen: false,
        dispatchCount: 0, dispatches: []
      }
    ];
    return {
      run: run, tasks: tasks,
      dispatches: tasks.flatMap(function (task) { return task.dispatches; }),
      messages: [
        { id: "omsg-1", runId: run.id, type: "note", subject: "Worker started", body: "Claude Code · ao/cr-demo-worker" },
        { id: "omsg-2", runId: run.id, type: "completion", subject: "Dispatch completed", body: "已修复并验证" }
      ],
      gates: []
    };
  }

  function fixtureConversation() {
    const now = new Date().toISOString();
    return {
      id: "conv-demo",
      kind: "group",
      title: "checkout-flow 交付群",
      missionId: "msn-demo",
      members: [
        { id: "boss", name: "老板", role: "boss", roleLabelZh: "老板", color: "#2563eb" },
        { id: "claude", name: "Claude Code", role: "engineer", roleLabelZh: "工程师",
          logoUrl: "assets/logos/claude.svg", color: "#d97757" },
        { id: "codex", name: "Codex", role: "engineer", roleLabelZh: "工程师",
          logoUrl: "assets/logos/codex.svg", color: "#10a37f" }
      ],
      messageCount: 5,
      lastSeq: 5,
      readSeq: 0,
      unreadCount: 2,
      pinned: true,
      muted: false,
      localReply: true,
      createdAt: now,
      updatedAt: now,
      lastMessage: { text: "29 个测试通过，diff 已就绪，等待审核。", createdAt: now }
    };
  }

  function fixtureTeamConversation() {
    const now = new Date(Date.now() - 180000).toISOString();
    return {
      id: "conv-team",
      kind: "group",
      title: "交付小队",
      missionId: "",
      members: [
        { id: "boss", name: "老板", role: "boss", roleLabelZh: "老板", color: "#2563eb" },
        { id: "claude", name: "Claude Code", role: "engineer", roleLabelZh: "工程师",
          logoUrl: "assets/logos/claude.svg", color: "#d97757" }
      ],
      messageCount: 1,
      lastSeq: 1,
      readSeq: 0,
      unreadCount: 0,
      pinned: false,
      muted: false,
      localReply: true,
      createdAt: now,
      updatedAt: now,
      lastMessage: { text: "群聊已创建。", createdAt: now }
    };
  }

  function fixtureConvMessages() {
    const base = Date.now() - 120000;
    const at = function (offset) { return new Date(base + offset).toISOString(); };
    return [
      { id: "cmsg-1", seq: 1, conversationId: "conv-demo", senderId: "system", senderType: "system",
        senderName: "System", type: "system", text: "任务已创建：修复结账页 PO box 校验，并补回归测试。",
        createdAt: at(0), attachments: [] },
      { id: "cmsg-2", seq: 2, conversationId: "conv-demo", senderId: "boss", senderType: "boss",
        senderName: "老板", type: "text", text: "修复结账页 PO box 校验，补一个回归测试。",
        createdAt: at(20000), attachments: [] },
      { id: "cmsg-3", seq: 3, conversationId: "conv-demo", senderId: "claude", senderType: "agent",
        senderName: "Claude Code", type: "text",
        text: "已完成 `validators.ts` 的修改，并补了 express + PO box 的回归用例。",
        createdAt: at(60000), attachments: [],
        meta: { quote: { id: "cmsg-2", senderName: "老板",
          text: "修复结账页 PO box 校验，补一个回归测试。" } } },
      { id: "cmsg-4", seq: 4, conversationId: "conv-demo", senderId: "claude", senderType: "agent",
        senderName: "Claude Code", type: "report",
        text: "**汇报**\n\n- 已完成：PO box 校验\n- 测试：29 passed\n- 风险：无\n- diff 已就绪，等待审核。\n\n参考：https://github.com/example/checkout-flow/releases/tag/v2026.12.10-build-abcdef1234567890",
        createdAt: at(90000), attachments: [
          { id: "art-demo-1", name: "validators.diff", mime: "text/plain",
            size: 2048, kind: "document", url: "/files/art-demo-1/raw" }
        ] },
      { id: "cmsg-5", seq: 5, conversationId: "conv-demo", senderId: "system", senderType: "system",
        senderName: "System", type: "approval",
        text: "需要老板审批 [spend]：升级 CI 并发额度\n金额：120 USD\n审批通过前，相关执行不得继续。",
        createdAt: at(110000), attachments: [],
        meta: { approvalId: "apr-demo", approvalType: "spend" } },
      { id: "cmsg-team-1", seq: 1, conversationId: "conv-team", senderId: "system",
        senderType: "system", senderName: "System", type: "system",
        text: "交付小队已创建。", createdAt: at(5000), attachments: [] }
    ];
  }

  function fixtureApprovals() {
    return [{
      id: "apr-demo", missionId: "msn-demo", type: "spend",
      title: "升级 CI 并发额度", description: "ci 队列等待时间过长，需要提高并发。",
      status: "pending", createdAt: new Date(Date.now() - 110000).toISOString(),
      resolvedAt: "", amount: 120, currency: "USD"
    }];
  }

  const FIXTURE_AGENTS = [
    { id: "claude", name: "Claude Code", version: "2.1.326", available: true, command: "claude -p \"$AGENT_OFFICE_PROMPT\"" },
    { id: "codex", name: "Codex CLI", version: "0.167.1", available: true, command: "codex exec --sandbox workspace-write \"$AGENT_OFFICE_PROMPT\"" }
  ];

  const FIXTURE_OFFICE_AGENTS = [
    { id: "claude", name: "Claude Code", titleZh: "Claude Code", titleEn: "Claude Code",
      role: "engineer", skills: ["edit", "test"], color: "#d97757",
      logoUrl: "assets/logos/claude.svg", source: "external" },
    { id: "codex", name: "Codex", titleZh: "Codex", titleEn: "Codex",
      role: "engineer", skills: ["edit", "review"], color: "#10a37f",
      logoUrl: "assets/logos/codex.svg", source: "external" },
    { id: "msn-product", name: "产品经理", titleZh: "产品经理", titleEn: "Product",
      role: "product", skills: ["brief", "scope"], color: "#7cb7ff", source: "role" },
    { id: "msn-qa", name: "测试", titleZh: "测试", titleEn: "QA",
      role: "qa", skills: ["test", "review"], color: "#4ade80", source: "role" }
  ];

  const FIXTURE_FILES = {
    "": [
      { name: "src", path: "src", type: "dir", size: 0, hidden: false, gitStatus: "" },
      { name: "README.md", path: "README.md", type: "file", size: 1240, hidden: false, gitStatus: "M" },
      { name: "package.json", path: "package.json", type: "file", size: 620, hidden: false, gitStatus: "" },
      { name: ".gitignore", path: ".gitignore", type: "file", size: 80, hidden: true, gitStatus: "" }
    ],
    "src": [
      { name: "checkout", path: "src/checkout", type: "dir", size: 0, hidden: false, gitStatus: "" },
      { name: "app.ts", path: "src/app.ts", type: "file", size: 2100, hidden: false, gitStatus: "" }
    ],
    "src/checkout": [
      { name: "validators.ts", path: "src/checkout/validators.ts", type: "file", size: 3400, hidden: false, gitStatus: "M" },
      { name: "shipping.ts", path: "src/checkout/shipping.ts", type: "file", size: 1900, hidden: false, gitStatus: "" }
    ]
  };
  const FIXTURE_CONTENT = {
    "README.md": "# checkout-flow\n\nA small checkout flow used by the Agent Office workbench fixture.\n\n## Development\n\n```bash\npnpm install\npnpm test\n```\n",
    "package.json": "{\n  \"name\": \"checkout-flow\",\n  \"private\": true,\n  \"scripts\": {\n    \"test\": \"vitest run\"\n  }\n}\n",
    ".gitignore": "node_modules\ndist\n.env\n",
    "src/app.ts": "import { validateAddress } from \"./checkout/validators\";\n\nexport function checkout(input: Address) {\n  validateAddress(input);\n  return { ok: true };\n}\n",
    "src/checkout/validators.ts": "import { PO_BOX } from \"./shipping\";\n\nexport function validateAddress(input: Address) {\n  if (!input.street) throw new Error(\"street is required\");\n  if (input.shipping === \"express\" && PO_BOX.test(input.street)) {\n    throw new Error(\"Express shipping can't go to a PO box\");\n  }\n}\n",
    "src/checkout/shipping.ts": "export const PO_BOX = /^\\s*P\\.?\\s*O\\.?\\s*Box/i;\n"
  };

  async function selftestApi(path, options) {
    const method = (options && options.method) || "GET";
    const pathname = path.split("?")[0];
    if (pathname === "/files" && method === "POST") {
      const body = JSON.parse((options && options.body) || "{}");
      const mime = body.mime || "application/octet-stream";
      const id = "art-demo-" + ((state.selftestArtifacts || []).length + 2);
      const artifact = {
        id: id, name: body.name || "file", mime: mime, size: Number(body.size || 0),
        kind: /^image\//.test(mime) ? "image" : "document",
        url: "/files/" + id + "/raw"
      };
      state.selftestArtifacts = state.selftestArtifacts || [];
      state.selftestArtifacts.push(artifact);
      return { ok: true, artifact: artifact };
    }
    if (pathname === "/approvals" && method === "GET") {
      return { approvals: state.selftestApprovals || [] };
    }
    if (pathname.indexOf("/approvals/") === 0 && pathname.endsWith("/resolve") && method === "POST") {
      const id = pathname.split("/")[2] || "";
      const body = JSON.parse((options && options.body) || "{}");
      const approval = (state.selftestApprovals || []).find(function (row) {
        return row.id === id;
      });
      if (!approval) throw new Error("selftest: approval not found");
      approval.status = body.decision === "approved" ? "approved" : "rejected";
      approval.resolvedAt = new Date().toISOString();
      approval.resolution = { decision: approval.status, note: body.note || "" };
      return { ok: true, approval: approval };
    }
    if (pathname === "/missions/agents" && method === "GET") {
      return { agents: state.selftestAgents || [] };
    }
    if (pathname === "/conversations/search" && method === "GET") {
      const query = new URLSearchParams(path.split("?")[1] || "");
      const needle = String(query.get("q") || "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(50, Number(query.get("limit") || 30) || 30));
      const results = [];
      if (needle) {
        (state.selftestConvMessages || []).slice().reverse().forEach(function (message) {
          if (results.length >= limit || message.deleted) return;
          const haystack = (String(message.text || "") + " " +
            String(message.senderName || "")).toLowerCase();
          if (haystack.indexOf(needle) < 0) return;
          const conversation = (state.selftestConversations || []).find(function (row) {
            return row.id === message.conversationId;
          });
          if (!conversation) return;
          results.push({
            message: message,
            conversation: { id: conversation.id, title: conversation.title,
              kind: conversation.kind, missionId: conversation.missionId || "" }
          });
        });
      }
      return { query: needle, results: results };
    }
    if (pathname === "/conversations" && method === "GET") {
      return { conversations: state.selftestConversations || [] };
    }
    if (pathname === "/conversations" && method === "POST") {
      const body = JSON.parse((options && options.body) || "{}");
      const directory = state.selftestAgents || [];
      const members = (body.memberIds || []).map(function (id) {
        return directory.find(function (agent) { return agent.id === id; });
      }).filter(Boolean);
      if (!members.length) throw new Error("selftest: choose at least one agent");
      const conversation = {
        id: "conv-new-" + (state.selftestConversationsNext++),
        kind: body.kind === "direct" ? "direct" : "group",
        title: body.title || (body.kind === "direct" ? "私聊" : "新群聊"),
        missionId: "", members: members, pinned: false, muted: false,
        readSeq: 0, unreadCount: 0, messageCount: 0, lastSeq: 0,
        lastMessage: null, createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      state.selftestConversations.push(conversation);
      window.__wbConversationCreate = { body: body, conversation: conversation };
      return { ok: true, conversation: conversation };
    }
    if (path.indexOf("/conversations/") === 0) {
      const pathname = path.split("?")[0];
      const parts = pathname.split("/");
      const id = parts[2] || "";
      if (method === "DELETE" && parts[3] !== "messages") {
        state.selftestConversations = (state.selftestConversations || [])
          .filter(function (row) { return row.id !== id; });
        state.selftestConvMessages = (state.selftestConvMessages || [])
          .filter(function (msg) { return msg.conversationId !== id; });
        window.__wbConversationDelete = id;
        return { ok: true };
      }
      const conv = (state.selftestConversations || []).find(function (row) {
        return row.id === id;
      });
      if (!conv) throw new Error("selftest: conversation not found");
      if (parts[3] === "messages" && parts[4]) {
        const message = (state.selftestConvMessages || []).find(function (msg) {
          return msg.id === parts[4];
        });
        if (!message) throw new Error("selftest: message not found");
        if (parts[5] === "react" && method === "POST") {
          const body = JSON.parse((options && options.body) || "{}");
          const emoji = body.emoji || "";
          const reactions = message.reactions || {};
          const rows = Array.isArray(reactions[emoji]) ? reactions[emoji].slice() : [];
          const mine = rows.some(function (row) { return row.id === "boss"; });
          if (mine) {
            rows.splice(0, rows.length,
              ...rows.filter(function (row) { return row.id !== "boss"; }));
          } else {
            rows.push({ id: "boss", name: "老板" });
          }
          if (rows.length) reactions[emoji] = rows;
          else delete reactions[emoji];
          message.reactions = reactions;
          window.__wbMessageReact = { id: message.id, emoji: emoji };
          return { ok: true, message: message };
        }
        if (method === "PATCH") {
          const body = JSON.parse((options && options.body) || "{}");
          message.text = body.text || "";
          message.editedAt = new Date().toISOString();
          window.__wbMessageEdit = { id: message.id, text: message.text };
          return { ok: true, message: message };
        }
        if (method === "DELETE") {
          message.deleted = true;
          message.deletedAt = new Date().toISOString();
          message.text = "";
          message.meta = {};
          message.attachments = [];
          message.reactions = {};
          window.__wbMessageDelete = message.id;
          return { ok: true, message: message };
        }
      }
      if (pathname.endsWith("/messages") && method === "GET") {
        const query = new URLSearchParams(path.split("?")[1] || "");
        const since = Number(query.get("since") || 0) || 0;
        const conversationMessages = (state.selftestConvMessages || [])
          .filter(function (msg) { return msg.conversationId === id; });
        const rows = conversationMessages.filter(function (msg) {
          return Number(msg.seq || 0) > since;
        });
        const lastSeq = Math.max(since, ...conversationMessages
          .map(function (msg) { return Number(msg.seq || 0); }), 0);
        return { messages: rows, lastSeq: lastSeq };
      }
      if (pathname.endsWith("/messages") && method === "POST") {
        const body = JSON.parse((options && options.body) || "{}");
        window.__wbConversationPayload = { id: id, body: body };
        const seq = Math.max(0, ...(state.selftestConvMessages || [])
          .filter(function (msg) { return msg.conversationId === id; })
          .map(function (msg) { return Number(msg.seq || 0); })) + 1;
        const message = {
          id: "cmsg-boss-" + seq, seq: seq, conversationId: id,
          senderId: "boss", senderType: "boss",
          senderName: "老板", type: "text", text: body.text || "",
          createdAt: new Date().toISOString(),
          meta: body.meta || {},
          attachments: (body.attachmentIds || []).map(function (id) {
            return (state.selftestArtifacts || []).find(function (file) { return file.id === id; });
          }).filter(Boolean)
        };
        state.selftestConvMessages.push(message);
        conv.lastSeq = seq;
        conv.messageCount = (conv.messageCount || 0) + 1;
        conv.lastMessage = { text: message.text, createdAt: message.createdAt };
        window.setTimeout(function () {
          const replySeq = seq + 1;
          const reply = {
            id: "cmsg-agent-" + replySeq, seq: replySeq, conversationId: id,
            senderId: "claude", senderType: "agent", senderName: "Claude Code", type: "text",
            text: "收到，我继续处理。", createdAt: new Date().toISOString(),
            attachments: []
          };
          (state.selftestConvMessages || []).push(reply);
          conv.lastSeq = replySeq;
          conv.messageCount = (conv.messageCount || 0) + 1;
          conv.lastMessage = { text: reply.text, createdAt: reply.createdAt };
        }, 350);
        return { ok: true, message: message, replyPending: true };
      }
      if (method === "PATCH") {
        const body = JSON.parse((options && options.body) || "{}");
        window.__wbConversationPatch = { id: id, body: body };
        if (body.readSeq != null) {
          conv.readSeq = Number(body.readSeq) || 0;
          conv.unreadCount = 0;
        }
        if (body.pinned != null) conv.pinned = !!body.pinned;
        if (body.muted != null) conv.muted = !!body.muted;
        if (Array.isArray(body.memberIds)) {
          const directory = state.selftestAgents || [];
          const members = body.memberIds.map(function (memberId) {
            return directory.find(function (agent) { return agent.id === memberId; });
          }).filter(Boolean);
          if (!members.length) throw new Error("selftest: choose at least one agent");
          conv.members = members;
        }
        return { ok: true, conversation: conv };
      }
      if (method === "GET") return { conversation: conv };
    }
    if (path === "/code/workspaces" && method === "GET") {
      return { workspaces: [
        { id: "ws-demo", name: "checkout-flow", path: "/tmp/checkout-flow", base: "" },
        { id: "ws-ops", name: "ops-console", path: "/tmp/ops-console", base: "" }
      ] };
    }
    if (path === "/code/workspaces" && method === "POST") {
      const body = JSON.parse((options && options.body) || "{}");
      return { workspace: { id: "ws-new", name: body.name || "repo", path: body.path } };
    }
    if (path.indexOf("/code/runs?workspaceId=") === 0) {
      const workspaceId = decodeURIComponent(path.split("=")[1] || "");
      const rows = state.selftestRuns.length ? state.selftestRuns : [fixtureRun(), fixtureParent()];
      return { runs: rows.filter(function (run) {
        return !workspaceId || run.workspaceId === workspaceId;
      }) };
    }
    if (path.indexOf("/code/runs/") === 0 && path.indexOf("/terminal") >= 0) {
      return selftestTerminal(path, method, options);
    }
    if (path.indexOf("/code/runs/") === 0 && path.indexOf("/files") >= 0) {
      const query = new URLSearchParams(path.split("?")[1] || "");
      const rel = query.get("path") || "";
      return { tree: { worktree: "/tmp/checkout-flow", path: rel,
        entries: FIXTURE_FILES[rel] || [], truncated: false } };
    }
    if (path.indexOf("/code/runs/") === 0 && path.indexOf("/file?") >= 0) {
      const query = new URLSearchParams(path.split("?")[1] || "");
      const rel = query.get("path") || "";
      if (method === "POST") {
        const body = JSON.parse((options && options.body) || "{}");
        const content = String(body.content || "");
        window.__wbFileWriteCount = Number(window.__wbFileWriteCount || 0) + 1;
        if (content.indexOf("__WB_SAVE_SLOW__") >= 0) {
          await new Promise(function (resolve) { window.setTimeout(resolve, 320); });
        }
        if (content.indexOf("__WB_SAVE_FAIL__") >= 0) {
          throw new Error("selftest: simulated save failure");
        }
        FIXTURE_CONTENT[rel] = content;
        const row = (FIXTURE_FILES[""] || []).find(function (entry) {
          return entry.path === rel;
        });
        if (row) row.size = content.length;
        return { ok: true, file: { path: rel, name: rel.split("/").pop(),
          size: content.length, binary: false, truncated: false,
          content: content, gitStatus: "M" } };
      }
      const content = FIXTURE_CONTENT[rel] || "";
      return { file: { path: rel, name: rel.split("/").pop(), size: content.length,
        binary: false, truncated: false, content: content } };
    }
    if (path.indexOf("/code/runs/") === 0 && method === "GET") {
      const id = path.split("/")[3];
      return { run: state.selftestRuns.find(function (run) { return run.id === id; }) ||
        fixtureRun({ id: id }) };
    }
    if (path === "/system/local-agents") return { agents: FIXTURE_AGENTS };
    if (path === "/system/pick-folder") return { ok: true, cancelled: false, path: "/tmp/checkout-flow" };
    if (path === "/missions/overview") return { ai: { available: true, provider: "nvidia" } };
    if (path === "/providers") {
      return { providers: [{ id: "nvidia", name: "NVIDIA NIM", configured: true, default: true }] };
    }
    if (path === "/code/runs" && method === "POST") {
      const body = JSON.parse((options && options.body) || "{}");
      window.__wbStartPayload = body;
      const run = fixtureRun({ id: "cr-demo-new", status: "running", prompt: body.prompt,
        feedback: "", parentRunId: "", agentCmd: body.agentCmd || "", agentOutput: "", logTail: "" });
      state.selftestRuns = [run].concat(state.selftestRuns);
      return { run: run };
    }
    if (path.indexOf("/code/runs/") === 0 && path.endsWith("/continue") && method === "POST") {
      const id = path.split("/")[3];
      const body = JSON.parse((options && options.body) || "{}");
      window.__wbContinuePayload = { id: id, body: body };
      const parent = state.selftestRuns.find(function (run) { return run.id === id; }) || fixtureRun();
      const child = fixtureRun({
        id: "cr-demo-child", status: "running", parentRunId: id,
        feedback: body.feedback || "", prompt: body.feedback || "",
        agentOutput: "", logTail: "", claim: {}, createdAt: new Date().toISOString()
      });
      state.selftestRuns = [child].concat(state.selftestRuns);
      return { run: child, parentId: id };
    }
    if (path.indexOf("/code/runs/") === 0 && path.endsWith("/stop") && method === "POST") {
      return { ok: true };
    }
    if (path.indexOf("/code/runs/") === 0 && path.endsWith("/commit") && method === "POST") {
      return { ok: true, mergeCommit: "abc12345" };
    }
    throw new Error("selftest: unknown endpoint " + path);
  }

  function selftestTerminal(path, method, options) {
    if (!state.selftestTerminals) state.selftestTerminals = [];
    const terms = state.selftestTerminals;
    const describe = function (term) {
      return { id: term.id, runId: term.runId, cwd: "/tmp/checkout-flow",
        shell: "zsh", cols: term.cols, rows: term.rows,
        alive: term.alive, exitCode: term.exitCode, createdAt: term.createdAt };
    };
    if (method === "POST") {
      const body = JSON.parse((options && options.body) || "{}");
      if (body.op === "list") return { ok: true, terminals: terms.map(describe) };
      if (body.op === "start") {
        window.__wbTerminalStart = body;
        const index = terms.length + 1;
        const term = {
          id: "term-demo-" + index, runId: path.split("/")[3],
          cols: body.cols || 100, rows: body.rows || 30, alive: true,
          exitCode: null, createdAt: new Date().toISOString(),
          text: index === 1 ?
            "\u001b[32m29 passed\u001b[0m (1.4s)\r\n$ " : "SECOND_SHELL_READY\r\n$ "
        };
        terms.push(term);
        return { ok: true, terminal: describe(term), terminals: terms.map(describe) };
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
        const index = terms.findIndex(function (term) { return term.id === body.terminalId; });
        if (index >= 0) terms.splice(index, 1);
        return { ok: true, alive: false, terminals: terms.map(describe) };
      }
    }
    const query = new URLSearchParams(path.split("?")[1] || "");
    const terminalId = query.get("terminalId") || "";
    const cursor = Math.max(0, Number(query.get("cursor") || 0) || 0);
    const term = terms.find(function (row) { return row.id === terminalId; }) ||
      terms[terms.length - 1];
    if (!term) throw new Error("selftest: terminal not found");
    const text = term.text || "";
    const chunk = cursor < text.length ? text.slice(cursor) : "";
    return { terminal: {
      id: term.id, cursor: cursor + chunk.length, data: chunk ? btoa(chunk) : "",
      reset: cursor === 0 && text.length > 0, alive: term.alive, exitCode: term.exitCode,
      cols: term.cols, rows: term.rows, shell: "zsh"
    } };
  }

  /* --------------------------------------------------------------- basics */

  const ICON_FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
  const ICON_FILE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>';

  function workspaceFor(run) {
    if (!run) return null;
    return state.workspaces.find(function (ws) { return ws.id === run.workspaceId; }) || null;
  }
  function workspaceName(run) {
    const ws = workspaceFor(run);
    return (ws && ws.name) || "workspace";
  }
  function runTitle(run) {
    const text = String((run && (run.prompt || run.feedback)) || "未命名会话")
      .replace(/\/feedback:[\s\S]*$/i, "").trim();
    const line = text.split("\n").find(function (row) { return row.trim(); }) || "未命名会话";
    return line.length > 58 ? line.slice(0, 57) + "…" : line;
  }
  function statusLabel(run) { return STATUS_LABEL[(run && run.status) || ""] || "未知"; }
  function statusClass(run) { return STATUS_CLASS[(run && run.status) || ""] || "failed"; }
  function duration(run) {
    if (!run) return "";
    const start = Date.parse(run.startedAt || run.createdAt || "");
    const end = Date.parse(run.endedAt || "");
    if (!isFinite(start)) return "";
    const seconds = Math.max(0, Math.round(((isFinite(end) ? end : Date.now()) - start) / 1000));
    if (seconds < 60) return seconds + "s";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + "m " + (seconds % 60) + "s";
    return Math.floor(minutes / 60) + "h " + (minutes % 60) + "m";
  }
  function clock(value) {
    const time = Date.parse(value || "");
    if (!isFinite(time)) return "";
    const date = new Date(time);
    return String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
  }
  function ago(value) {
    const time = Date.parse(value || "");
    if (!isFinite(time)) return "";
    const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
    if (seconds < 60) return seconds + "秒前";
    if (seconds < 3600) return Math.floor(seconds / 60) + "分钟前";
    if (seconds < 86400) return Math.floor(seconds / 3600) + "小时前";
    return Math.floor(seconds / 86400) + "天前";
  }
  function cleanLog(text) {
    return String(text || "").replace(/\x1b\[[0-9;]*m/g, "").replace(/\r/g, "");
  }
  function agentName(run) {
    if (!run) return "Agent";
    if (run.executor === "native") return "Model · " + (state.provider.name || "provider");
    if (/codex/i.test(run.agentCmd || "")) return "Codex";
    if (/claude/i.test(run.agentCmd || "")) return "Claude Code";
    return "Local agent";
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

  /* ---------------------------------------------------------------- theme */

  function applyTheme(theme) {
    const value = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", value);
    try { localStorage.setItem(THEME_KEY, value); } catch (err) {}
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", value === "dark" ? "#1a1a1a" : "#fafafa");
    if (state.pty.term) {
      try { state.pty.term.options.theme = xtermTheme(); } catch (err) {}
    }
  }
  /* -------------------------------------------------------- preferences */

  function applyPrefs() {
    const font = stored(FONT_KEY, "m");
    document.documentElement.setAttribute("data-wb-font",
      ["s", "m", "l"].indexOf(font) >= 0 ? font : "m");
    const density = stored(DENSITY_KEY, "comfortable");
    document.documentElement.setAttribute("data-wb-density",
      density === "compact" ? "compact" : "comfortable");
  }

  function renderPrefs() {
    const font = document.documentElement.getAttribute("data-wb-font") || "m";
    const density = document.documentElement.getAttribute("data-wb-density") || "comfortable";
    Array.prototype.forEach.call(
      document.querySelectorAll("[data-wb-font-choice]"), function (button) {
        button.classList.toggle("active",
          button.getAttribute("data-wb-font-choice") === font);
      });
    Array.prototype.forEach.call(
      document.querySelectorAll("[data-wb-density-choice]"), function (button) {
        button.classList.toggle("active",
          button.getAttribute("data-wb-density-choice") === density);
      });
    const view = $("wbPrefsDefaultView");
    if (view) view.value = stored(DEFAULT_VIEW_KEY, "terminal");
  }

  function openPrefs() {
    renderPrefs();
    const modal = $("wbPrefsModal");
    if (modal) modal.hidden = false;
  }

  function closePrefs() {
    const modal = $("wbPrefsModal");
    if (modal) modal.hidden = true;
  }

  function setPref(key, value) {
    try { localStorage.setItem(key, value); } catch (err) {}
    applyPrefs();
    renderPrefs();
  }

  function applyDefaultView(view) {
    const value = ["terminal", "changes", "tests"].indexOf(view) >= 0 ? view : "terminal";
    try { localStorage.setItem(DEFAULT_VIEW_KEY, value); } catch (err) {}
    setView(value);
  }

  function resetWorkbenchSplit() {
    state.split = true;
    state.splitRatio = 0.5;
    try {
      localStorage.setItem(SPLIT_KEY, "1");
      localStorage.setItem(RATIO_KEY, "0.5");
    } catch (err) {}
    layout();
    toast("分栏已恢复 50 / 50");
  }

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  }
  function xtermTheme() {
    if (currentTheme() === "dark") {
      return {
        background: "#111111", foreground: "#e5e7eb", cursor: "#60a5fa",
        cursorAccent: "#111111", selectionBackground: "rgba(96,165,250,0.25)",
        black: "#3f3f46", red: "#f87171", green: "#4ade80", yellow: "#fbbf24",
        blue: "#60a5fa", magenta: "#c084fc", cyan: "#22d3ee", white: "#e5e7eb",
        brightBlack: "#71717a", brightRed: "#fca5a5", brightGreen: "#86efac",
        brightYellow: "#fde68a", brightBlue: "#93c5fd", brightMagenta: "#d8b4fe",
        brightCyan: "#67e8f9", brightWhite: "#fafafa"
      };
    }
    return {
      background: "#ffffff", foreground: "#24292f", cursor: "#2563eb",
      cursorAccent: "#ffffff", selectionBackground: "rgba(37,99,235,0.16)",
      black: "#24292f", red: "#cf222e", green: "#116329", yellow: "#9a6700",
      blue: "#0969da", magenta: "#8250df", cyan: "#1b7c83", white: "#6e7781",
      brightBlack: "#57606a", brightRed: "#a40e26", brightGreen: "#1a7f37",
      brightYellow: "#633c01", brightBlue: "#218bff", brightMagenta: "#a475f9",
      brightCyan: "#3192aa", brightWhite: "#8c959f"
    };
  }

  /* ----------------------------------------------------------------- tabs */

  function persistOpenTabs() {
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(state.openTabs.slice(0, MAX_OPEN_TABS))); }
    catch (err) {}
  }

  function runById(id) {
    return state.runDetails[id] || state.runs.find(function (run) { return run.id === id; }) || null;
  }

  function conversationById(id) {
    return state.conversations.find(function (conv) { return conv.id === id; }) || null;
  }

  function conversationTitle(conv) {
    const title = String((conv && conv.title) || "群聊").replace(/^#+\s*/, "").trim();
    return title.length > 58 ? title.slice(0, 57) + "…" : (title || "群聊");
  }

  function conversationAvatarHTML(conv) {
    const text = String((conv && conv.avatarText) || "").trim().slice(0, 2);
    if (text) {
      return '<i class="wb-conv-kind custom" style="background:' +
        esc((conv && conv.avatarColor) || "#7cb7ff") + '">' + esc(text) + '</i>';
    }
    return '<i class="wb-conv-kind">' +
      ((conv && conv.kind === "direct") ? "@" : "#") + '</i>';
  }

  function officeAgentName(agent) {
    return String((agent && (agent.titleZh || agent.name || agent.titleEn)) || "Agent");
  }

  function officeAgentRole(agent) {
    return String((agent && (agent.roleLabelZh || agent.role || agent.titleEn)) || "");
  }

  function highlightMatch(text, query) {
    const value = String(text || "");
    const needle = String(query || "").trim();
    if (!needle) return esc(value);
    const lower = value.toLowerCase();
    const target = needle.toLowerCase();
    let index = lower.indexOf(target);
    if (index < 0) return esc(value);
    let out = "";
    let cursor = 0;
    let guard = 0;
    while (index >= 0 && guard < 20) {
      out += esc(value.slice(cursor, index)) + "<mark>" +
        esc(value.slice(index, index + target.length)) + "</mark>";
      cursor = index + target.length;
      index = lower.indexOf(target, cursor);
      guard += 1;
    }
    return out + esc(value.slice(cursor));
  }

  function fileUrl(file) {
    const raw = String((file && (file.url || ("/files/" + file.id + "/raw"))) || "");
    let url = /^https?:\/\//i.test(raw) ? raw : bridge() + raw;
    try {
      const token = window.AGENT_OFFICE_SESSION;
      if (token) {
        const parsed = new URL(url, location.href);
        if (/^(127\.0\.0\.1|localhost|\[::1\])$/.test(parsed.hostname)) {
          parsed.searchParams.set("session", token);
          url = parsed.toString();
        }
      }
    } catch (err) {}
    return url;
  }

  function fmtSize(bytes) {
    const size = Number(bytes || 0);
    if (!size) return "";
    if (size < 1024) return size + " B";
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + " KB";
    return (size / (1024 * 1024)).toFixed(1) + " MB";
  }

  function messageById(id) {
    return state.convMessages.find(function (msg) { return msg.id === id; }) || null;
  }

  function approvalFor(msg) {
    const id = msg && msg.meta && msg.meta.approvalId;
    return id ? (state.convApprovals[id] || null) : null;
  }

  function queueGlobalSearch() {
    if (state.globalSearchTimer) window.clearTimeout(state.globalSearchTimer);
    state.globalSearchSeq += 1;
    const seq = state.globalSearchSeq;
    const query = state.search.trim();
    if (query.length < 2) {
      state.globalResults = [];
      state.globalSearching = false;
      state.projectsKey = "";
      if (state.convFocusId) {
        state.convFocusId = "";
        state.convFocusKey = "";
        state.lastChatKey = "";
        renderConversationChat();
      }
      renderSidebar();
      return;
    }
    state.globalSearching = true;
    state.projectsKey = "";
    renderSidebar();
    state.globalSearchTimer = window.setTimeout(async function () {
      try {
        const data = await api("/conversations/search?q=" +
          encodeURIComponent(query) + "&limit=30", null, 10000);
        if (seq !== state.globalSearchSeq) return;
        state.globalResults = data.results || [];
      } catch (err) {
        if (seq === state.globalSearchSeq) state.globalResults = [];
      } finally {
        if (seq === state.globalSearchSeq) {
          state.globalSearching = false;
          state.projectsKey = "";
          renderSidebar();
        }
      }
    }, 260);
  }

  function replaceConversationMessage(message) {
    if (!message || !message.id) return;
    const index = state.convMessages.findIndex(function (row) {
      return row.id === message.id;
    });
    if (index >= 0) state.convMessages[index] = message;
  }

  function updateConversationPreview(message) {
    if (!message) return;
    const row = conversationById(message.conversationId ||
      (state.conversation && state.conversation.id));
    if (!row) return;
    if (row.lastMessage && row.lastMessage.id === message.id) {
      row.lastMessage.text = message.deleted ? "消息已删除" : String(message.text || "");
      row.lastMessage.senderType = message.senderType;
      row.lastMessage.attachmentCount = message.deleted ? 0 :
        (message.attachments || []).length;
    }
    state.projectsKey = "";
    renderSidebar();
  }

  function startMessageEdit(id) {
    const message = messageById(id);
    if (!message || message.senderType !== "boss" || message.deleted ||
        message.type !== "text") return;
    state.convEditingId = id;
    state.lastChatKey = "";
    renderConversationChat();
  }

  function cancelMessageEdit() {
    state.convEditingId = "";
    state.lastChatKey = "";
    renderConversationChat();
  }

  async function saveMessageEdit(id) {
    const message = messageById(id);
    const editor = $("wbEditDraft");
    if (!message || !editor) return;
    const text = String(editor.value || "").trim();
    if (!text) { toast("消息不能为空"); return; }
    const convId = message.conversationId || (state.conversation && state.conversation.id);
    try {
      const data = await api("/conversations/" + encodeURIComponent(convId) +
        "/messages/" + encodeURIComponent(id), {
        method: "PATCH", body: JSON.stringify({ text: text })
      }, 12000);
      if (data.message) {
        replaceConversationMessage(data.message);
        updateConversationPreview(data.message);
      }
      state.convEditingId = "";
      state.lastChatKey = "";
      renderConversationChat();
      renderConversationInfo();
      toast("消息已更新");
    } catch (err) {
      toast("更新失败 · " + (err.message || err));
    }
  }

  async function deleteConversationMessage(id) {
    const message = messageById(id);
    if (!message || message.senderType !== "boss" || message.type !== "text") return;
    if (state.convDeleteArmed !== id) {
      state.convDeleteArmed = id;
      if (state.convDeleteTimer) window.clearTimeout(state.convDeleteTimer);
      state.convDeleteTimer = window.setTimeout(function () {
        state.convDeleteArmed = "";
        state.convDeleteTimer = null;
      }, 4000);
      toast("再次点击 × 确认删除");
      return;
    }
    state.convDeleteArmed = "";
    if (state.convDeleteTimer) {
      window.clearTimeout(state.convDeleteTimer);
      state.convDeleteTimer = null;
    }
    const convId = message.conversationId || (state.conversation && state.conversation.id);
    try {
      const data = await api("/conversations/" + encodeURIComponent(convId) +
        "/messages/" + encodeURIComponent(id), { method: "DELETE" }, 12000);
      if (data.message) {
        replaceConversationMessage(data.message);
        updateConversationPreview(data.message);
      }
      state.convEditingId = "";
      state.lastChatKey = "";
      renderConversationChat();
      renderConversationInfo();
      toast("消息已删除");
    } catch (err) {
      toast("删除失败 · " + (err.message || err));
    }
  }

  function closeReactionMenu() {
    state.reactionTarget = "";
    const menu = $("wbReactionMenu");
    if (menu) menu.hidden = true;
  }

  function openReactionMenu(messageId, anchor) {
    const menu = $("wbReactionMenu");
    if (!menu || !anchor) return;
    state.reactionTarget = messageId;
    menu.innerHTML = REACTION_EMOJIS.map(function (emoji) {
      return '<button type="button" data-wb-reaction-emoji="' + esc(emoji) +
        '">' + emoji + '</button>';
    }).join("");
    menu.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const width = 250;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.left - 20));
    const top = rect.bottom + 38 > window.innerHeight ? rect.top - 40 : rect.bottom + 4;
    menu.style.left = left + "px";
    menu.style.top = Math.max(8, top) + "px";
  }

  async function toggleMessageReaction(messageId, emoji) {
    const message = messageById(messageId);
    if (!message) return;
    const convId = message.conversationId || (state.conversation && state.conversation.id);
    try {
      const data = await api("/conversations/" + encodeURIComponent(convId) +
        "/messages/" + encodeURIComponent(messageId) + "/react", {
        method: "POST", body: JSON.stringify({ emoji: emoji })
      }, 12000);
      if (data.message) replaceConversationMessage(data.message);
      state.lastChatKey = "";
      renderConversationChat();
    } catch (err) {
      toast("回应失败 · " + (err.message || err));
    }
  }

  function copyConversationText(text) {
    const value = String(text || "");
    if (!value) return;
    const done = function () { toast("已复制"); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(done, function () { toast("复制失败"); });
      return;
    }
    try {
      const area = document.createElement("textarea");
      area.value = value;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      document.execCommand("copy");
      document.body.removeChild(area);
      done();
    } catch (err) {
      toast("复制失败");
    }
  }

  function tabKey(kind, id) {
    return kind + ":" + id;
  }

  function parseTabKey(key) {
    const index = String(key || "").indexOf(":");
    if (index < 0) return { kind: "run", id: String(key || "") };
    return { kind: key.slice(0, index), id: key.slice(index + 1) };
  }

  function activeTabKey() {
    return state.activeType === "conv" ?
      tabKey("conv", state.activeConvId) : tabKey("run", state.selectedId);
  }

  function addOpenTab(key) {
    if (!key || /:$/.test(key) || state.openTabs.indexOf(key) >= 0) return;
    state.openTabs.unshift(key);
    state.openTabs = state.openTabs.slice(0, MAX_OPEN_TABS);
    persistOpenTabs();
  }

  function renderTabs() {
    const box = $("wbTabs");
    if (!box) return;
    const active = activeTabKey();
    const key = state.openTabs.map(function (tab) {
      const parsed = parseTabKey(tab);
      if (parsed.kind === "conv") {
        const conv = conversationById(parsed.id);
        return tab + ":" + (conv ? conversationTitle(conv) : "");
      }
      const run = runById(parsed.id);
      return tab + ":" + (run ? run.status + ":" + runTitle(run) : "");
    }).join("|") + "|" + active;
    if (key === state.tabsKey) return;
    state.tabsKey = key;
    box.innerHTML = state.openTabs.map(function (tab) {
      const parsed = parseTabKey(tab);
      const isActive = tab === active;
      if (parsed.kind === "conv") {
        const conv = conversationById(parsed.id);
        if (!conv) return "";
        return '<div class="wb-tab conv' + (isActive ? " active" : "") +
          '" role="tab" tabindex="0" aria-selected="' + (isActive ? "true" : "false") +
          '" data-wb-open-tab="' + esc(tab) + '">' +
          '<i class="wb-tab-ico"></i><span class="wb-tab-title">' +
          esc(conversationTitle(conv)) + '</span>' +
          '<button type="button" class="wb-tab-x" data-wb-tab-close="' + esc(tab) +
          '" aria-label="关闭会话">×</button></div>';
      }
      const run = runById(parsed.id);
      if (!run) return "";
      return '<div class="wb-tab ' + statusClass(run) + (isActive ? " active" : "") +
        '" role="tab" tabindex="0" aria-selected="' + (isActive ? "true" : "false") +
        '" data-wb-open-tab="' + esc(tab) + '">' +
        '<i class="wb-tab-ico"></i><span class="wb-tab-title">' + esc(runTitle(run)) +
        '</span><button type="button" class="wb-tab-x" data-wb-tab-close="' + esc(tab) +
        '" aria-label="关闭会话">×</button></div>';
    }).join("");
  }

  function closeTab(key) {
    state.openTabs = state.openTabs.filter(function (row) { return row !== key; });
    persistOpenTabs();
    if (activeTabKey() === key) {
      const next = state.openTabs[0] || "";
      if (next) {
        const parsed = parseTabKey(next);
        if (parsed.kind === "conv") openConversation(parsed.id);
        else openRun(parsed.id);
        return;
      }
      state.activeType = "run";
      state.selectedId = "";
      state.activeConvId = "";
      state.detail = null;
      state.conversation = null;
      detachPty();
      resetFiles("");
      try { history.replaceState(null, "", location.pathname); } catch (err) {}
    }
    renderAll();
  }

  async function openRun(id) {
    if (!id) return;
    const changed = state.activeType !== "run" || state.selectedId !== id;
    if (changed) detachPty();
    state.activeType = "run";
    state.selectedId = id;
    addOpenTab(tabKey("run", id));
    try { history.replaceState(null, "", "?run=" + encodeURIComponent(id)); } catch (err) {}
    renderTabs();
    renderSidebar();
    if (changed || !state.detail) await loadDetail();
    renderAll();
  }

  async function openConversation(id) {
    if (!id) return;
    const changed = state.activeType !== "conv" || state.activeConvId !== id;
    state.activeType = "conv";
    state.activeConvId = id;
    state.selectedId = "";
    detachPty();
    addOpenTab(tabKey("conv", id));
    try { history.replaceState(null, "", "?conv=" + encodeURIComponent(id)); } catch (err) {}
    renderTabs();
    renderSidebar();
    if (changed || !state.conversation || state.conversation.id !== id) {
      await loadConversation(id);
    }
    renderAll();
  }

  async function openSearchResult(convId, messageId) {
    if (!convId) return;
    await openConversation(convId);
    if (state.activeType !== "conv" || state.activeConvId !== convId) return;
    state.convFocusId = messageId || "";
    state.convFocusKey = "";
    state.lastChatKey = "";
    renderConversationChat();
    shell.classList.remove("side-open");
  }

  /* -------------------------------------------------------------- sidebar */

  function filteredRuns() {
    const needle = state.search.trim().toLowerCase();
    if (!needle) return state.runs;
    return state.runs.filter(function (run) {
      return [run.prompt, run.feedback, workspaceName(run), run.branch]
        .join(" ").toLowerCase().indexOf(needle) >= 0;
    });
  }

  function filteredConversations() {
    const needle = state.search.trim().toLowerCase();
    const rows = state.conversations.slice();
    const filtered = !needle ? rows : rows.filter(function (conv) {
      const last = conv.lastMessage && conv.lastMessage.text ? conv.lastMessage.text : "";
      return [conv.title, last, conv.kind].join(" ").toLowerCase().indexOf(needle) >= 0;
    });
    return filtered.sort(function (a, b) {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      return Date.parse(b.updatedAt || b.createdAt || "") -
        Date.parse(a.updatedAt || a.createdAt || "");
    });
  }

  function renderSidebar() {
    const box = $("wbProjects");
    if (!box) return;
    const runs = filteredRuns();
    const convs = filteredConversations();
    const key = JSON.stringify({
      search: state.search, selected: state.selectedId,
      activeType: state.activeType, activeConv: state.activeConvId,
      collapsed: state.collapsed, minute: Math.floor(Date.now() / 60000),
      workspaces: state.workspaces.map(function (ws) { return [ws.id, ws.name]; }),
      runs: runs.map(function (run) {
        return [run.id, run.status, run.createdAt, runTitle(run)];
      }),
      convs: convs.map(function (conv) {
        return [conv.id, conv.title, conv.updatedAt, conv.lastSeq, conv.unreadCount,
          conv.readSeq, conv.pinned, conv.muted];
      }),
      global: state.globalResults.map(function (row) {
        return [row.message && row.message.id, row.conversation && row.conversation.id];
      }),
      globalSearching: state.globalSearching
    });
    if (key === state.projectsKey) return;
    state.projectsKey = key;
    if (!state.workspaces.length && !state.conversations.length) {
      box.innerHTML = '<div class="wb-project-empty">还没有项目和群聊。点「＋」新建会话。</div>';
      return;
    }
    const projectHtml = state.workspaces.length ? state.workspaces.map(function (ws) {
      const rows = runs.filter(function (run) { return run.workspaceId === ws.id; })
        .sort(function (a, b) {
          return Date.parse(b.createdAt || "") - Date.parse(a.createdAt || "");
        });
      if (!rows.length && state.search.trim()) return "";
      const collapsed = !!state.collapsed[ws.id];
      return '<div class="wb-project' + (collapsed ? " collapsed" : "") + '">' +
        '<button type="button" class="wb-project-head" data-wb-project="' + esc(ws.id) + '">' +
        '<span class="wb-chev">' + (collapsed ? "▸" : "▾") + '</span>' +
        '<span class="wb-tree-icon">' + ICON_FOLDER + '</span>' +
        '<span class="wb-proj-name">' + esc(ws.name || "project") + '</span>' +
        '<span class="wb-proj-count">' + rows.length + '</span></button>' +
        '<div class="wb-project-runs">' +
        (rows.length ? rows.map(function (run) {
          return '<button type="button" class="wb-session' +
            (state.activeType === "run" && run.id === state.selectedId ? " active" : "") +
            '" data-wb-run="' + esc(run.id) + '">' +
            '<span class="wb-session-top"><i class="wb-session-dot ' + statusClass(run) + '"></i>' +
            '<b>' + esc(runTitle(run)) + '</b></span>' +
            '<em>' + esc(statusLabel(run)) +
            (ago(run.createdAt) ? " · " + esc(ago(run.createdAt)) : "") +
            '</em></button>';
        }).join("") : '<div class="wb-project-empty">还没有会话</div>') +
        '</div></div>';
    }).join("") : "";

    const convHtml = '<div class="wb-conv-section"><b>群聊</b>' +
      '<span class="wb-conv-section-side"><i>' + state.conversations.length + '</i>' +
      '<button type="button" data-wb-group-new title="新建群聊" aria-label="新建群聊">＋</button>' +
      '</span></div>' + (convs.length ? convs.map(function (conv) {
        const unread = Number(conv.unreadCount || 0);
        const last = conv.lastMessage && conv.lastMessage.text ?
          String(conv.lastMessage.text).replace(/\s+/g, " ").slice(0, 48) : "";
        return '<button type="button" class="wb-conv-row' +
          (state.activeType === "conv" && conv.id === state.activeConvId ? " active" : "") +
          '" data-wb-conv="' + esc(conv.id) + '">' +
          '<span class="wb-conv-top">' + conversationAvatarHTML(conv) + '<b>' +
          esc(conversationTitle(conv)) + '</b>' +
          (conv.pinned ? '<span class="wb-conv-flag" title="已置顶">⇧</span>' : "") +
          (conv.muted ? '<span class="wb-conv-flag" title="已静音">◌</span>' : "") +
          (unread > 0 ? '<span class="wb-conv-unread' + (conv.muted ? " muted" : "") + '">' +
            Math.min(99, unread) + '</span>' : "") + '</span>' +
          '<em>' + (conv.kind === "direct" ? "私聊" : "群聊") + ' · ' +
          (conv.members ? conv.members.length : 0) + ' 人' +
          (last ? " · " + esc(last) : "") +
          (conv.updatedAt || conv.createdAt ? " · " + esc(ago(conv.updatedAt || conv.createdAt)) : "") +
          '</em></button>';
      }).join("") : '<div class="wb-project-empty">' +
        (state.search.trim() ? "没有匹配的群聊。" : "还没有群聊。") + '</div>');

    const searchHtml = state.search.trim() ? '<div class="wb-conv-section"><b>消息</b><i>' +
      (state.globalResults.length || "") + '</i></div>' +
      (state.globalResults.length ? state.globalResults.map(function (row) {
        const message = row.message || {};
        const conv = row.conversation || {};
        const text = String(message.text || "").replace(/\s+/g, " ").trim();
        return '<button type="button" class="wb-search-result" data-wb-search-conv="' +
          esc(conv.id) + '" data-wb-search-msg="' + esc(message.id) + '">' +
          '<span class="wb-search-result-top"><i>#</i><b>' +
          esc(conversationTitle(conv)) + '</b><em>' +
          esc(message.senderName || "") + '</em></span>' +
          '<span class="wb-search-result-text">' +
          highlightMatch(text.slice(0, 120), state.search) + '</span></button>';
      }).join("") : '<div class="wb-search-empty">' +
        (state.globalSearching ? "搜索中…" : "没有匹配的消息。") + '</div>') : "";

    box.innerHTML = projectHtml + convHtml + searchHtml;
  }

  const renderProjects = renderSidebar;

  /* ---------------------------------------------------------------- markdown */

  function inlineMd(text) {
    let value = esc(text);
    value = value.replace(/`([^`\n]+)`/g, "<code>$1</code>");
    value = value.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    value = value.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    value = value.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return value;
  }

  function renderMarkdown(raw) {
    const lines = String(raw || "").replace(/\r/g, "").split("\n");
    const out = [];
    let paragraph = [];
    let list = null;
    let fence = false;
    let code = [];
    function flushParagraph() {
      if (!paragraph.length) return;
      out.push("<p>" + paragraph.map(inlineMd).join("<br>") + "</p>");
      paragraph = [];
    }
    function flushList() {
      if (!list) return;
      out.push("<" + list.type + ">" + list.items.map(function (item) {
        return "<li>" + inlineMd(item) + "</li>";
      }).join("") + "</" + list.type + ">");
      list = null;
    }
    lines.forEach(function (line) {
      if (fence) {
        if (/^```/.test(line)) {
          out.push("<pre><code>" + code.map(esc).join("\n") + "</code></pre>");
          code = [];
          fence = false;
        } else {
          code.push(line);
        }
        return;
      }
      if (/^```/.test(line)) {
        flushParagraph(); flushList();
        fence = true;
        return;
      }
      if (!line.trim()) { flushParagraph(); flushList(); return; }
      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        flushParagraph(); flushList();
        const level = Math.min(4, heading[1].length);
        out.push("<h" + level + ">" + inlineMd(heading[2]) + "</h" + level + ">");
        return;
      }
      if (/^([-*_])\1{2,}$/.test(line.trim())) {
        flushParagraph(); flushList(); out.push("<hr>"); return;
      }
      const quote = line.match(/^>\s?(.*)$/);
      if (quote) {
        flushParagraph(); flushList();
        out.push("<blockquote>" + inlineMd(quote[1]) + "</blockquote>");
        return;
      }
      const ul = line.match(/^\s*[-*+]\s+(.*)$/);
      const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (ul || ol) {
        flushParagraph();
        const type = ul ? "ul" : "ol";
        if (!list || list.type !== type) { flushList(); list = { type: type, items: [] }; }
        list.items.push((ul || ol)[1]);
        return;
      }
      flushList();
      paragraph.push(line);
    });
    if (fence && code.length) out.push("<pre><code>" + code.map(esc).join("\n") + "</code></pre>");
    flushParagraph(); flushList();
    return out.join("");
  }

  /* ------------------------------------------------------------------ chat */

  function chainFor(detail) {
    if (!detail) return [];
    const ids = [];
    const seen = {};
    let current = detail;
    while (current && current.id && !seen[current.id] && ids.length < 20) {
      seen[current.id] = true;
      ids.unshift(current.id);
      current = current.parentRunId ? runById(current.parentRunId) : null;
    }
    return ids.map(runById).filter(Boolean);
  }

  function ensureChain(detail) {
    const ids = chainFor(detail).map(function (run) { return run.id; });
    ids.forEach(function (id) {
      if (state.detailLoaded[id] || state.chainLoading[id]) return;
      state.chainLoading[id] = true;
      api("/code/runs/" + encodeURIComponent(id), null, 12000).then(function (data) {
        if (data && data.run) {
          state.runDetails[id] = data.run;
          state.detailLoaded[id] = true;
        }
      }).catch(function () {}).finally(function () {
        state.chainLoading[id] = false;
        if (state.detail && state.detail.id === detail.id) renderChat();
      });
    });
  }

  function worklineHTML(run) {
    const cls = statusClass(run);
    const parts = [];
    if (["running", "starting", "queued", "failed", "stopped"].indexOf(run.status) >= 0) {
      parts.push(statusLabel(run));
    }
    if (duration(run)) parts.push("Worked for " + duration(run));
    if (clock(run.endedAt || run.createdAt)) parts.push(clock(run.endedAt || run.createdAt));
    if (run.diff) parts.push("diff ready");
    return '<div class="wb-workline ' + cls + '"><i></i><span>' + esc(parts.join(" · ")) + "</span></div>";
  }

  function assistantHTML(run) {
    const full = cleanLog(run.agentOutput || run.logTail || "");
    const raw = full.length > 12000 ? full.slice(-12000) : full;
    const summary = (run.claim && run.claim.summary) || "";
    const body = raw || summary;
    const running = ["starting", "queued", "running"].indexOf(run.status) >= 0;
    const recap = summary && raw && summary !== raw ? summary : "";
    let html = '<div class="wb-msg assistant"><div class="wb-assistant">';
    if (body) html += '<div class="wb-md">' + renderMarkdown(body) + "</div>";
    if (running) html += '<div class="wb-typing">Agent 正在工作</div>';
    else if (!body) html += '<div class="wb-empty-thread">这个 run 还没有输出。</div>';
    if (run.failReason) html += '<div class="wb-typing">失败原因：' + esc(run.failReason) + "</div>";
    html += worklineHTML(run);
    if (recap) html += '<div class="wb-recap"><b>Recap:</b> ' + esc(recap) + "</div>";
    html += "</div></div>";
    return html;
  }

  function chatHTML(detail) {
    const chain = chainFor(detail);
    if (!chain.length) return '<div class="wb-empty-thread">选择一个会话开始。</div>';
    return '<div class="wb-thread-inner">' + chain.map(function (run) {
      const isFirst = !run.parentRunId;
      const userText = isFirst ? (run.prompt || "") : (run.feedback || run.prompt || "");
      return '<div class="wb-msg user"><div class="wb-user-chevron">›</div>' +
        '<div class="wb-user-text">' + esc(userText) + "</div></div>" +
        assistantHTML(run);
    }).join("") + "</div>";
  }

  function updateSendVisibility() {
    const draft = $("wbDraft");
    const send = $("wbSendBtn");
    if (!draft || !send) return;
    const hasFiles = state.activeType === "conv" && state.convFiles.some(function (file) {
      return file.id && !file.uploading && !String(file.id).startsWith("upload-");
    });
    send.hidden = draft.disabled || (!String(draft.value || "").trim() && !hasFiles);
  }

  function renderChat() {
    if (state.activeType === "conv") { renderConversationChat(); return; }
    const thread = $("wbThread");
    if (!thread) return;
    const detail = state.detail;
    if (!detail) { thread.innerHTML = ""; return; }
    ensureChain(detail);
    const chain = chainFor(detail);
    const key = chain.map(function (run) {
      return run.id + ":" + run.status + ":" + (run.endedAt || "") + ":" +
        String(run.agentOutput || run.logTail || "").length + ":" +
        String((run.claim && run.claim.summary) || "").length;
    }).join("|") + "|" + detail.status + "|" + detail.id;
    if (key !== state.lastChatKey) {
      const stick = !state.lastChatKey ||
        thread.scrollHeight - thread.scrollTop - thread.clientHeight < 160;
      state.lastChatKey = key;
      thread.innerHTML = chatHTML(detail);
      if (stick) thread.scrollTop = thread.scrollHeight;
    }
    const canContinue = CAN_CONTINUE.indexOf(detail.status) >= 0;
    const draft = $("wbDraft");
    const send = $("wbSendBtn");
    const hint = $("wbComposerHint");
    if (send) send.disabled = !canContinue || state.busy;
    if (draft) {
      draft.disabled = !canContinue || state.busy;
      const who = agentName(detail).replace(/^Model · /, "");
      draft.placeholder = canContinue ?
        "Ask " + who + " to do anything" : "运行中，结束后可继续…";
      $("wbComposerModelName").textContent = who;
      $("wbComposerModel").title = agentName(detail) + " · " + statusLabel(detail);
      updateSendVisibility();
    }
    if (hint) hint.textContent = canContinue ?
      (detail.checkpointCommit ? "从当前检查点继续，会新建一个 run" : "发送反馈，继续这个会话") :
      "运行中；结束后可继续";
    $("wbModelLabel").textContent = agentName(detail) + " · " + workspaceName(detail);
  }

  /* ---------------------------------------------------------------- views */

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
    const tabKey = activeTab() ? activeTab().id + ":" + activeTab().alive : "";
    const key = [run.id, run.status, run.exitCode, run.diff || "",
      run.testOutput || "", String(run.agentOutput || run.logTail || "").length,
      state.view, state.split, tabKey].join("|");
    if (key === state.viewsKey) {
      $("wbPaneZoomBtn").textContent = state.split ? "⤢" : "⤡";
      return;
    }
    state.viewsKey = key;
    const pty = ptyActive(run);
    $("wbTerminalBody").textContent = cleanLog(run.agentOutput || run.logTail || "") || "No output yet.";
    $("wbTerminalBody").hidden = pty;
    $("wbPty").hidden = !pty;
    const tab = activeTab();
    $("wbTerminalLabel").textContent = agentName(run).toUpperCase() +
      (pty ? " · " + (tab ? tab.label.toUpperCase() : "PTY") : " · LOG");
    if (pty) setPtyStatus();
    else {
      $("wbTerminalStatus").textContent = state.pty.note ||
        (statusLabel(run) + (run.exitCode != null ? " · exit " + run.exitCode : ""));
    }
    const files = (String(run.diff || "").match(/^diff --git /gm) || []).length;
    $("wbChangeCount").textContent = files ? String(files) : "";
    $("wbChangesLabel").textContent = files ? files + " file" + (files === 1 ? "" : "s") : "no changes";
    $("wbChangesBody").innerHTML = diffHTML(run.diff);
    $("wbTestsLabel").textContent = run.testOutput ? (run.exitCode === 0 ? "passed" : "output") : "not run";
    $("wbTestsBody").textContent = run.testOutput || "没有配置测试命令，或测试尚未运行。";
    $("wbPaneZoomBtn").textContent = state.split ? "⤢" : "⤡";
    $("wbPaneZoomBtn").title = state.split ? "只看右侧" : "恢复分屏";
  }

  function renderMobileViews() {
    const active = window.innerWidth <= 1020 && state.mobileView === "chat" ? "chat" : state.view;
    document.querySelectorAll("[data-wb-mobile]").forEach(function (button) {
      button.classList.toggle("active", button.getAttribute("data-wb-mobile") === active);
    });
    document.querySelectorAll("[data-wb-view]").forEach(function (button) {
      button.classList.toggle("active", button.getAttribute("data-wb-view") === state.view);
    });
  }

  function setView(view) {
    state.view = ["terminal", "changes", "tests"].indexOf(view) >= 0 ? view : "terminal";
    if (window.innerWidth <= 1020) state.mobileView = state.view;
    $("wbTermView").hidden = state.view !== "terminal";
    $("wbChanges").hidden = state.view !== "changes";
    $("wbTests").hidden = state.view !== "tests";
    renderMobileViews();
    layout();
    if (state.view === "terminal") {
      window.requestAnimationFrame(function () { fitPty(); mountPty(); });
    }
  }

  function splitAvailable() {
    if (window.innerWidth <= 1020) return false;
    return state.activeType === "conv" ? !!state.conversation : !!state.detail;
  }

  function applySplitRatio() {
    const work = $("wbWork");
    if (!work) return;
    work.style.gridTemplateColumns = splitAvailable() && state.split ?
      (state.splitRatio * 100).toFixed(2) + "% 6px minmax(0, 1fr)" : "";
    const handle = $("wbSplitHandle");
    if (handle) {
      handle.hidden = !(splitAvailable() && state.split);
      handle.setAttribute("aria-valuenow", String(Math.round(state.splitRatio * 100)));
    }
    $("wbSplitBtn").setAttribute("aria-pressed",
      splitAvailable() && state.split ? "true" : "false");
  }

  function layout() {
    const work = $("wbWork");
    if (!work) return;
    const convMode = state.activeType === "conv" && !!state.conversation;
    const hasWork = convMode || !!state.detail;
    work.hidden = !hasWork;
    $("wbEmpty").hidden = hasWork;
    document.body.classList.toggle("conv-mode", convMode);
    if (!convMode) {
      const searchBar = $("wbConvSearchBar");
      if (searchBar) searchBar.hidden = true;
    }
    renderConvTools();
    const split = convMode ? window.innerWidth > 1020 : (splitAvailable() && state.split);
    work.classList.toggle("single", !split);
    work.classList.toggle("show-chat", convMode || state.mobileView === "chat");
    applySplitRatio();
    const paneHead = $("wbViewPane").querySelector(".wb-pane-head");
    if (paneHead) paneHead.hidden = convMode;
    $("wbPaneTabs").hidden = convMode;
    $("wbPaneZoomBtn").hidden = convMode;
    $("wbSplitBtn").hidden = convMode;
    $("wbFilesBtn").hidden = convMode;
    $("wbConvView").hidden = !convMode;
    if (convMode) {
      $("wbTermView").hidden = true;
      $("wbChanges").hidden = true;
      $("wbTests").hidden = true;
    } else {
      $("wbTermView").hidden = state.view !== "terminal";
      $("wbChanges").hidden = state.view !== "changes";
      $("wbTests").hidden = state.view !== "tests";
    }
    const showFiles = state.filesOpen && !convMode;
    $("wbFilesPanel").hidden = !showFiles;
    $("wbFilesPanel").classList.toggle("files-open", showFiles);
    shell.classList.toggle("no-files", !showFiles);
    $("wbFilesBtn").setAttribute("aria-pressed", showFiles ? "true" : "false");
    renderMobileViews();
    if (!convMode && terminalVisible()) mountPty();
  }

  /* ------------------------------------------------------------------ pty */

  function ptySupported() {
    return !!(window.Terminal && window.FitAddon && window.FitAddon.FitAddon);
  }
  function activeTab() {
    return state.pty.tabs.find(function (tab) { return tab.id === state.pty.activeId; }) || null;
  }
  function ptyActive(run) {
    return !!(run && state.pty.started && state.pty.runId === run.id && activeTab());
  }
  function b64bytes(value) {
    const raw = window.atob(String(value || ""));
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }
  function makeTab(desc, label) {
    return {
      id: String((desc && desc.id) || ""),
      label: "Shell " + label,
      alive: !desc || desc.alive !== false,
      exitCode: desc && desc.exitCode != null ? desc.exitCode : null,
      cursor: 0, output: "", attached: false
    };
  }
  function renderTermTabs() {
    const list = $("wbTermTabList");
    if (!list) return;
    list.innerHTML = state.pty.tabs.map(function (tab) {
      const active = tab.id === state.pty.activeId;
      return '<div class="wb-term-tab' + (active ? " active" : "") +
        (tab.alive ? "" : " exited") + '" role="tab" tabindex="0" aria-selected="' +
        (active ? "true" : "false") + '" data-wb-term="' + esc(tab.id) + '">' +
        '<i></i><span>' + esc(tab.label) + '</span><button type="button" class="wb-term-x" ' +
        'data-wb-term-close="' + esc(tab.id) + '" aria-label="关闭终端">×</button></div>';
    }).join("");
    const add = $("wbTermNewBtn");
    if (add) add.disabled = state.pty.tabs.length >= MAX_TERMINALS || state.pty.starting;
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
      fontFamily: '"SF Mono", "Cascadia Code", Menlo, Consolas, monospace',
      fontSize: 12,
      lineHeight: 1.35,
      scrollback: 5000,
      theme: xtermTheme()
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
  function fitPty() {
    if (!state.pty.fit || !terminalVisible()) return;
    try { state.pty.fit.fit(); } catch (err) {}
  }
  function terminalVisible() {
    const view = $("wbTermView");
    const pane = $("wbViewPane");
    return !!view && !view.hidden && !!pane && pane.offsetParent !== null &&
      !$("wbWork").hidden;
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
    if (state.pty.term) { try { state.pty.term.reset(); } catch (err) {} }
    renderTermTabs();
    $("wbPty").hidden = true;
    $("wbTerminalBody").hidden = false;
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
      body: JSON.stringify({ op: "input", data: data, terminalId: state.pty.activeId })
    }, 8000).catch(function (err) {
      if (err && (err.code === "terminal_exited" || err.code === "terminal_not_started" ||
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
        while (state.pty.runId === runId && state.pty.activeId === terminalId &&
               state.pty.generation === generation && terminalVisible() &&
               (first || state.pty.alive)) {
          first = false;
          let data;
          try {
            data = await api("/code/runs/" + encodeURIComponent(runId) +
              "/terminal?terminalId=" + encodeURIComponent(terminalId) +
              "&cursor=" + state.pty.cursor + "&wait=" + PTY_WAIT, null, 20000);
          } catch (err) {
            if (state.pty.generation !== generation) break;
            if (err && (err.code === "terminal_not_started" || err.code === "terminal_exited" ||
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
          if (payload.reset) { try { term.reset(); } catch (err) {} }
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
          if (!payload.alive) { renderTermTabs(); break; }
          if (!payload.data) await new Promise(function (resolve) { setTimeout(resolve, 140); });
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
    try { state.pty.term.options.theme = xtermTheme(); } catch (err) {}
    updateTermHeader();
    renderTermTabs();
    setPtyStatus();
    fitPty();
    readPtyLoop(state.pty.runId, tab.id, generation);
  }
  async function addTerminal() {
    const run = state.detail;
    if (!run || state.pty.starting || !state.pty.term) return;
    if (state.pty.tabs.length >= MAX_TERMINALS) { toast("每个会话最多 4 个终端"); return; }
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
    state.pty.tabs = state.pty.tabs.filter(function (tab) { return tab.id !== terminalId; });
    if (state.pty.activeId !== terminalId) { renderTermTabs(); return; }
    state.pty.generation += 1;
    const next = state.pty.tabs.find(function (tab) { return tab.alive; }) ||
      state.pty.tabs[0] || null;
    if (next) { attachTerminal(next); return; }
    state.pty.activeId = "";
    state.pty.started = false;
    state.pty.alive = false;
    state.pty.cursor = 0;
    state.pty.output = "";
    if (state.pty.term) { try { state.pty.term.reset(); } catch (err) {} }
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
    if (!term) { showPtyFallback("xterm unavailable · log only"); return; }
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
        const data = await api("/code/runs/" + encodeURIComponent(run.id) + "/terminal", {
          method: "POST", body: JSON.stringify({ op: "list" })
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
        attachTerminal(state.pty.tabs.find(function (tab) { return tab.alive; }) ||
          state.pty.tabs[0]);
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
    if (!tab) { if (state.pty.tabs.length) attachTerminal(state.pty.tabs[0]); return; }
    if (!tab.attached) { attachTerminal(tab); return; }
    fitPty();
    if (tab.alive && state.pty.loopGen !== state.pty.generation) {
      readPtyLoop(run.id, tab.id, state.pty.generation);
    } else {
      setPtyStatus();
    }
  }

  /* ---------------------------------------------------------------- files */

  function resetFiles(runId) {
    state.files = {
      runId: runId || "", cache: {}, expanded: {}, filter: "", preview: null,
      editing: false, saving: false, dirty: false, draft: "",
      savedContent: "", editError: ""
    };
    const filter = $("wbFileFilter");
    if (filter) filter.value = "";
    renderFiles();
    if (runId) loadDir("");
  }

  async function loadDir(path, force) {
    const runId = state.files.runId;
    if (!runId) return;
    const existing = state.files.cache[path];
    if (!force && existing && (existing.loading || existing.entries)) return;
    state.files.cache[path] = { loading: true, entries: [] };
    renderFiles();
    try {
      const data = await api("/code/runs/" + encodeURIComponent(runId) +
        "/files?path=" + encodeURIComponent(path), null, 15000);
      if (state.files.runId !== runId) return;
      const tree = data.tree || {};
      state.files.cache[path] = {
        entries: tree.entries || [], truncated: !!tree.truncated, loading: false
      };
    } catch (err) {
      if (state.files.runId !== runId) return;
      state.files.cache[path] = { error: err.message || String(err), entries: [] };
    }
    renderFiles();
  }

  function fileRow(row, depth) {
    const isDir = row.type === "dir";
    const open = !!state.files.expanded[row.path];
    const status = row.gitStatus ?
      '<span class="wb-tree-status ' + (row.gitStatus === "A" ? "added" :
        (row.gitStatus === "D" ? "deleted" : "")) + '">' + esc(row.gitStatus) + "</span>" : "";
    return '<button type="button" class="wb-tree-row ' + (isDir ? "dir" : "file") + '" ' +
      (isDir ? 'data-wb-dir="' + esc(row.path) + '"' : 'data-wb-file="' + esc(row.path) + '"') +
      ' style="padding-left:' + (6 + depth * 13) + 'px" title="' + esc(row.path) + '">' +
      '<span class="wb-tree-chev">' + (isDir ? (open ? "▾" : "▸") : "") + '</span>' +
      '<span class="wb-tree-icon">' + (isDir ? ICON_FOLDER : ICON_FILE) + '</span>' +
      '<span class="wb-tree-name">' + esc(row.name) + '</span>' +
      status + (isDir ? "" : '<span class="wb-tree-size">' + esc(formatSize(row.size)) + "</span>") +
      "</button>";
  }

  function formatSize(size) {
    const value = Number(size || 0);
    if (value < 1024) return value + " B";
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + " K";
    return (value / 1024 / 1024).toFixed(1) + " M";
  }

  function treeHTML(path, depth) {
    const cache = state.files.cache[path];
    if (!cache) return "";
    if (cache.loading) {
      return '<div class="wb-tree-empty" style="padding-left:' + (10 + depth * 13) + 'px">加载中…</div>';
    }
    if (cache.error) {
      return '<div class="wb-tree-empty" style="padding-left:' + (10 + depth * 13) + 'px">' +
        esc(cache.error) + "</div>";
    }
    const needle = state.files.filter.trim().toLowerCase();
    const rows = (cache.entries || []).filter(function (row) {
      if (!needle) return true;
      return row.type === "dir" || row.name.toLowerCase().indexOf(needle) >= 0;
    });
    if (!rows.length) {
      return '<div class="wb-tree-empty" style="padding-left:' + (10 + depth * 13) + 'px">' +
        (needle ? "没有匹配的文件" : "空目录") + "</div>";
    }
    const html = rows.map(function (row) {
      let rowHtml = fileRow(row, depth);
      if (row.type === "dir" && state.files.expanded[row.path]) {
        rowHtml += treeHTML(row.path, depth + 1);
      }
      return rowHtml;
    }).join("");
    return html + (cache.truncated ?
      '<div class="wb-tree-empty" style="padding-left:' + (10 + depth * 13) +
      'px">仅显示前 400 项</div>' : "");
  }

  function filePreviewEditable(preview) {
    return !!(preview && !preview.loading && !preview.readError &&
      !preview.binary && !preview.truncated &&
      typeof preview.content === "string");
  }

  function syncFileEditorState(preview) {
    const editing = !!(preview && state.files.editing);
    const saving = editing && !!state.files.saving;
    const dirty = editing && !!state.files.dirty;
    const editBtn = $("wbFileEditBtn");
    const saveBtn = $("wbFileSaveBtn");
    const cancelBtn = $("wbFileCancelBtn");
    const editor = $("wbFileEditor");
    const content = $("wbFileContent");
    const dirtyLabel = $("wbFileDirty");
    const errorBox = $("wbFileError");
    if (!editBtn || !saveBtn || !cancelBtn || !editor || !content ||
        !dirtyLabel || !errorBox) return;

    editBtn.hidden = !filePreviewEditable(preview) || editing;
    saveBtn.hidden = !editing;
    cancelBtn.hidden = !editing;
    saveBtn.textContent = saving ? "保存中…" : "保存";
    saveBtn.disabled = saving;
    saveBtn.setAttribute("aria-busy", saving ? "true" : "false");
    cancelBtn.disabled = saving;
    editor.hidden = !editing;
    editor.readOnly = saving;
    content.hidden = editing;
    dirtyLabel.hidden = !dirty;
    errorBox.hidden = !state.files.editError;
    errorBox.textContent = state.files.editError || "";
    if (editing && editor.value !== state.files.draft) {
      editor.value = state.files.draft;
    }
  }

  function clearFileEditorState() {
    state.files.editing = false;
    state.files.saving = false;
    state.files.dirty = false;
    state.files.draft = "";
    state.files.savedContent = "";
    state.files.editError = "";
  }

  function fileEditorCanLeave(action) {
    if (state.files.saving) {
      toast("文件正在保存，请稍候");
      return false;
    }
    if (state.files.editing && state.files.dirty &&
        !window.confirm("文件有未保存修改，确定" + action + "吗？")) {
      const editor = $("wbFileEditor");
      if (editor) editor.focus();
      return false;
    }
    return true;
  }

  function beginFileEdit() {
    const preview = state.files.preview;
    if (!filePreviewEditable(preview) || state.files.saving) return;
    state.files.editing = true;
    state.files.dirty = false;
    state.files.saving = false;
    state.files.draft = preview.content;
    state.files.savedContent = preview.content;
    state.files.editError = "";
    renderFiles();
    window.requestAnimationFrame(function () {
      const editor = $("wbFileEditor");
      if (!editor || editor.hidden) return;
      editor.focus();
      editor.setSelectionRange(editor.value.length, editor.value.length);
    });
  }

  function cancelFileEdit(force) {
    if (!state.files.editing) return true;
    if (!force && !fileEditorCanLeave("取消修改")) return false;
    clearFileEditorState();
    renderFiles();
    return true;
  }

  function renderFiles() {
    const run = state.detail;
    const panel = $("wbFilesPanel");
    if (!panel) return;
    if (!run) {
      $("wbFilePath").textContent = "~";
      $("wbFileTree").innerHTML = '<div class="wb-tree-empty">选择一个会话后显示 worktree 文件。</div>';
      $("wbFilePreview").hidden = true;
      $("wbFileTree").hidden = false;
      return;
    }
    $("wbFilePath").textContent = (run.worktree || "").replace(/^\/Users\/[^/]+/, "~");
    const preview = state.files.preview;
    if (preview) {
      $("wbFileTree").hidden = true;
      $("wbFileFilter").parentElement.hidden = true;
      $("wbFilePreview").hidden = false;
      $("wbFilePreviewName").textContent = preview.name || "file";
      $("wbFilePreviewMeta").textContent = preview.loading ? "读取中…" :
        (state.files.saving ? "保存中…" :
        (preview.binary ? "二进制文件" :
          (preview.readError ? "读取失败" :
            formatSize(preview.size) + (preview.truncated ? " · 已截断" : ""))));
      $("wbFileContent").textContent = preview.loading ? "读取中…" :
        (preview.binary ? "这个文件不是文本，无法预览。" : (preview.content || ""));
      syncFileEditorState(preview);
      return;
    }
    $("wbFilePreview").hidden = true;
    $("wbFileTree").hidden = false;
    $("wbFileFilter").parentElement.hidden = false;
    $("wbFileTree").innerHTML = treeHTML("", 0);
  }

  async function openFile(path) {
    if (!fileEditorCanLeave("切换到其他文件")) return false;
    clearFileEditorState();
    const runId = state.files.runId;
    state.files.preview = { path: path, name: String(path).split("/").pop(),
      loading: true, content: "", size: 0, binary: false, truncated: false };
    renderFiles();
    try {
      const data = await api("/code/runs/" + encodeURIComponent(runId) +
        "/file?path=" + encodeURIComponent(path), null, 15000);
      if (!state.detail || state.files.runId !== runId) return;
      state.files.preview = Object.assign({ loading: false }, data.file || {});
    } catch (err) {
      state.files.preview = { path: path, name: String(path).split("/").pop(),
        loading: false, content: "无法读取文件：" + (err.message || err),
        size: 0, binary: false, truncated: false, readError: true };
    }
    renderFiles();
    return true;
  }

  async function saveFile() {
    const preview = state.files.preview;
    const runId = state.files.runId;
    if (!preview || !runId || !state.files.editing || state.files.saving) return;
    const path = preview.path;
    const content = state.files.draft;
    state.files.saving = true;
    state.files.editError = "";
    renderFiles();
    try {
      const data = await api("/code/runs/" + encodeURIComponent(runId) +
        "/file?path=" + encodeURIComponent(path), {
        method: "POST",
        body: JSON.stringify({ content: content })
      }, 15000);
      if (state.files.runId !== runId || !state.files.preview ||
          state.files.preview.path !== path) return;
      state.files.preview = Object.assign({ loading: false }, data.file || {});
      state.files.savedContent = content;
      state.files.dirty = false;
      state.files.saving = false;
      state.files.editing = false;
      state.files.draft = "";
      state.files.editError = "";
      renderFiles();
      toast("已保存");
      const slash = path.lastIndexOf("/");
      loadDir(slash >= 0 ? path.slice(0, slash) : "", true);
    } catch (err) {
      if (state.files.runId !== runId || !state.files.preview ||
          state.files.preview.path !== path) return;
      state.files.saving = false;
      state.files.editError = "保存失败：" + (err.message || String(err));
      renderFiles();
    }
  }

  function loadRunFiles() {
    const run = state.detail;
    if (!run) { resetFiles(""); return; }
    if (state.files.runId === run.id) return;
    resetFiles(run.id);
  }

  /* ------------------------------------------------------------------ data */

  function demoTabs() {
    return ["run:cr-demo-01", "conv:conv-demo", "run:cr-demo-parent"];
  }

  function demoWasDismissed() {
    try { return sessionStorage.getItem("agent-office.workbench-demo-dismissed") === "1"; }
    catch (err) { return false; }
  }

  function dismissDemo() {
    try { sessionStorage.setItem("agent-office.workbench-demo-dismissed", "1"); } catch (err) {}
  }

  function updateDemoBanner() {
    const banner = $("wbDemoBanner");
    if (banner) banner.hidden = !state.demo;
  }

  function resetTransient() {
    state.detail = null;
    state.runDetails = {};
    state.detailLoaded = {};
    state.lastChatKey = "";
    state.projectsKey = "";
    state.tabsKey = "";
    state.viewsKey = "";
    state.lastRunStatus = "";
    state.openTabs = [];
    state.selectedId = "";
    state.chainLoading = {};
    state.conversation = null;
    state.activeConvId = "";
    state.convMessages = [];
    state.convLastSeq = 0;
    state.convQuote = null;
    state.convFiles = [];
    state.convUploading = 0;
    state.convQuery = "";
    state.convSearchOpen = false;
    state.convSearchKey = "";
    state.convApprovals = {};
    state.convApprovalsAt = 0;
    state.convApprovalBusy = "";
    state.convFocusId = "";
    state.convFocusKey = "";
    state.globalResults = [];
    state.officeAgents = [];
    state.officeAgentsAt = 0;
    state.groupDeleteArmed = 0;
    state.emojiOpen = false;
    state.dragDepth = 0;
    state.convEditingId = "";
    state.convDeleteArmed = "";
    state.reactionTarget = "";
    state.newGroupKind = "group";
    detachPty();
    resetFiles("");
  }

  async function enterDemo() {
    if (state.demo) return;
    state.demoChecked = true;
    state.demo = true;
    state.selftestRuns = [fixtureRun(), fixtureParent()];
    state.selftestTerminals = [];
    state.selftestConversations = [fixtureConversation(), fixtureTeamConversation()];
    state.selftestConvMessages = fixtureConvMessages();
    state.selftestApprovals = fixtureApprovals();
    state.selftestArtifacts = [];
    state.selftestAgents = FIXTURE_OFFICE_AGENTS.slice();
    state.selftestConversationsNext = 1;
    resetTransient();
    state.openTabs = demoTabs();
    state.activeType = "run";
    state.selectedId = "cr-demo-01";
    state.activeConvId = "";
    state.split = true;
    updateDemoBanner();
    await loadAll("cr-demo-01");
  }

  async function leaveDemo(reload) {
    if (!state.demo) return;
    state.demo = false;
    state.selftestRuns = [];
    state.selftestTerminals = [];
    state.selftestConversations = [];
    state.selftestConvMessages = [];
    state.selftestApprovals = [];
    state.selftestArtifacts = [];
    state.selftestAgents = [];
    state.selftestConversationsNext = 1;
    state.officeAgents = [];
    state.officeAgentsAt = 0;
    resetTransient();
    updateDemoBanner();
    if (reload) await loadAll();
  }

  async function loadLocalAgents() {
    if (state.agents.length) return state.agents;
    try {
      const data = await api("/system/local-agents", null, 9000);
      state.agents = (data.agents || []).filter(function (a) { return a.available && a.command; });
    } catch (err) { state.agents = []; }
    return state.agents;
  }

  async function loadOfficeAgents(force) {
    if (!force && state.officeAgents.length &&
        Date.now() - state.officeAgentsAt < 60000) {
      return state.officeAgents;
    }
    try {
      const data = await api("/missions/agents", null, 9000);
      state.officeAgents = (data.agents || []).filter(function (agent) {
        return agent && agent.id;
      });
      state.officeAgentsAt = Date.now();
    } catch (err) {
      state.officeAgents = state.officeAgents || [];
    }
    return state.officeAgents;
  }

  /* ---------------------------------------------------------- orchestration */

  function orchStatusLabel(status) {
    return {
      pending: "待开始", ready: "可派发", dispatched: "执行中", racing: "对比中",
      review: "待验收", done: "已完成", failed: "失败", blocked: "阻塞",
      queued: "排队", starting: "启动中", running: "执行中",
      completed: "已完成", stopped: "已停止", superseded: "已让位"
    }[status] || status || "—";
  }

  function orchTaskById(id) {
    return ((state.orch.snapshot || {}).tasks || []).find(function (task) {
      return task.id === id;
    }) || null;
  }

  function renderOrchRuns() {
    const select = $("wbOrchRunSelect");
    if (!select) return;
    const runs = state.orch.runs || [];
    select.innerHTML = runs.length ? runs.map(function (run) {
      return '<option value="' + esc(run.id) + '">' +
        esc(run.objective.slice(0, 48)) + " · " + esc(orchStatusLabel(run.status)) +
        '</option>';
    }).join("") : '<option value="">还没有运行</option>';
    if (state.orch.selectedId) select.value = state.orch.selectedId;
    const form = $("wbOrchNewForm");
    if (form) form.hidden = runs.length > 0 && !!state.orch.selectedId;
  }

  function renderOrchMain() {
    const box = $("wbOrchMain");
    if (!box) return;
    const snap = state.orch.snapshot;
    if (!snap || !snap.run) {
      box.innerHTML = '<div class="wb-orch-empty">还没有编排运行。先新建一个目标。</div>';
      return;
    }
    const run = snap.run;
    const tasks = snap.tasks || [];
    const messages = (snap.messages || []).slice(-8).reverse();
    box.innerHTML =
      '<div class="wb-orch-head"><b>' + esc(run.objective.slice(0, 80)) + '</b>' +
      '<span>' + esc(orchStatusLabel(run.status)) + ' · ' + esc(run.agentName || "worker") +
      ' · 并发 ' + esc(run.concurrency) + '</span>' +
      '<button type="button" data-wb-orch-run="' + esc(run.id) + '" data-auto="' +
      (run.auto ? "0" : "1") + '" class="' + (run.auto ? "" : "primary") + '">' +
      (run.auto ? "暂停调度" : "开始调度") + '</button></div>' +
      '<div class="wb-orch-stat"><span>任务 <b>' + tasks.length + '</b></span>' +
      '<span>待验收 <b>' + tasks.filter(function (t) { return t.status === "review"; }).length + '</b></span>' +
      '<span>执行中 <b>' + (snap.dispatches || []).filter(function (d) {
        return ["queued", "starting", "running"].indexOf(d.status) >= 0;
      }).length + '</b></span></div>' +
      tasks.map(function (task) {
        const deps = (task.deps || []).map(function (id) {
          const dep = orchTaskById(id);
          return dep ? dep.title : id;
        }).join("、");
        const gate = (snap.gates || []).find(function (item) {
          return item.taskId === task.id && item.status === "open";
        });
        return '<div class="wb-orch-task"><div class="wb-orch-task-top">' +
          '<b>' + esc(task.title) + '</b><em>' + esc(orchStatusLabel(task.status)) + '</em></div>' +
          (deps ? '<div class="wb-orch-dispatch">依赖：' + esc(deps) + '</div>' : "") +
          (gate ? '<div class="wb-orch-gate"><b>需要你决定</b><span>' + esc(gate.question) +
            '</span>' + (gate.options || []).map(function (option) {
              return '<button type="button" data-wb-orch-gate="' + esc(gate.id) +
                '" data-wb-orch-gate-value="' + esc(option) + '">' + esc(option) + '</button>';
            }).join("") + '</div>' : "") +
          (task.dispatches || []).map(function (dispatch) {
            const active = ["queued", "starting", "running"].indexOf(dispatch.status) >= 0;
            const completed = dispatch.status === "completed";
            return '<div class="wb-orch-dispatch"><b>' + esc(dispatch.agentName || "worker") +
              '</b> · ' + esc(orchStatusLabel(dispatch.status)) +
              (dispatch.branch ? ' · ' + esc(dispatch.branch) : "") +
              (dispatch.depth ? ' · 嵌套 L' + esc(dispatch.depth) : "") +
              ((dispatch.expectedPaths || []).length ? ' · 范围 ' + esc(dispatch.expectedPaths.join(", ")) : "") +
              ((dispatch.toolCount || (dispatch.toolCalls || []).length) ? ' · 工具 ' + esc(dispatch.toolCount || dispatch.toolCalls.length) : "") +
              (dispatch.diff ? ' · diff ' + esc(String(dispatch.diff).split("\n").length) + ' 行' : "") +
              (dispatch.codeRunId ? ' <button type="button" data-wb-orch-open-run="' +
                esc(dispatch.codeRunId) + '">打开会话</button>' : "") +
              (completed && task.status === "review" ?
                ' <button type="button" class="primary" data-wb-orch-pick="' +
                esc(task.id) + '" data-wb-orch-pick-dispatch="' + esc(dispatch.id) +
                '">选此结果</button>' : "") +
              (active ? ' <button type="button" data-wb-orch-stop="' +
                esc(dispatch.id) + '">停止</button>' : "") +
              ((dispatch.toolCalls || []).length ? '<details class="wb-orch-diffbox"><summary>tools</summary><pre>' +
                esc(dispatch.toolCalls.map(function (call) {
                  return (call.allowed ? "✓ " : "✗ ") + call.tool + " · " +
                    (call.result || "");
                }).join("\n").slice(0, 4000)) + '</pre></details>' : "") +
              (dispatch.diff ? '<details class="wb-orch-diffbox"><summary>diff</summary><pre>' +
                esc(String(dispatch.diff).slice(0, 6000)) + '</pre></details>' : "") +
              '</div>';
          }).join("") +
          '<div class="wb-orch-task-actions">' +
          (["pending", "ready", "failed"].indexOf(task.status) >= 0 ?
            '<button type="button" data-wb-orch-dispatch="' + esc(task.id) + '">派发</button>' : "") +
          (["pending", "ready"].indexOf(task.status) >= 0 && run.raceCmd ?
            '<button type="button" data-wb-orch-race="' + esc(task.id) + '">对比 2 个</button>' : "") +
          (task.status === "review" ?
            '<button type="button" class="primary" data-wb-orch-accept="' + esc(task.id) + '">验收最新</button>' : "") +
          '</div></div>';
      }).join("") +
      (tasks.length === 0 ?
        '<div class="wb-orch-plan"><button type="button" id="wbOrchPlanBtn">AI 拆任务</button>' +
        '<span>写目标，让协调者拆成有依赖的任务；拆完再点开始。</span></div>' : "") +
      '<div class="wb-orch-add"><input id="wbOrchTaskTitle" placeholder="新任务标题" autocomplete="off" />' +
      '<button type="button" id="wbOrchAddTask">＋ 加任务</button></div>' +
      (tasks.length ? '<label class="wb-field" style="margin-top:6px"><span>新任务依赖（可多选）</span>' +
        '<select id="wbOrchTaskDeps" multiple size="3">' + tasks.map(function (task) {
          return '<option value="' + esc(task.id) + '">' + esc(task.title) + '</option>';
        }).join("") + '</select></label>' : "") +
      '<div class="wb-orch-inbox"><b>INBOX</b>' + (messages.length ? messages.map(function (msg) {
        return '<div class="wb-orch-msg"><b>' + esc(msg.type || "note") + '</b><span>' +
          esc(msg.subject || "") + (msg.body ? " · " + esc(msg.body.slice(0, 180)) : "") + '</span></div>';
      }).join("") : '<div class="wb-orch-msg"><span>还没有消息。</span></div>') + '</div>';
  }

  function renderOrch() {
    renderOrchRuns();
    renderOrchMain();
  }

  async function loadOrchRuns() {
    try {
      const data = await api("/orchestration/runs", null, 9000);
      state.orch.runs = data.runs || [];
      if (!state.orch.selectedId && state.orch.runs.length) {
        state.orch.selectedId = state.orch.runs[0].id;
      }
      if (state.orch.selectedId &&
          !state.orch.runs.some(function (run) { return run.id === state.orch.selectedId; })) {
        state.orch.selectedId = state.orch.runs.length ? state.orch.runs[0].id : "";
      }
      renderOrchRuns();
      if (state.orch.selectedId) await loadOrchSnapshot();
      else {
        state.orch.snapshot = null;
        renderOrchMain();
      }
    } catch (err) {
      toast("编排加载失败 · " + (err.message || err));
    }
  }

  async function loadOrchSnapshot() {
    if (!state.orch.selectedId) {
      state.orch.snapshot = null;
      renderOrchMain();
      return;
    }
    try {
      const data = await api("/orchestration/runs/" +
        encodeURIComponent(state.orch.selectedId) + "?diff=1", null, 12000);
      state.orch.snapshot = data;
      renderOrchMain();
    } catch (err) {
      state.orch.snapshot = null;
      renderOrchMain();
    }
  }

  function renderOrchWorkspaces(selectedId) {
    const ws = $("wbOrchWorkspace");
    if (!ws) return;
    const rows = state.workspaces || [];
    ws.innerHTML = rows.map(function (workspace) {
      return '<option value="' + esc(workspace.id) + '">' +
        esc(workspace.name || workspace.path) + '</option>';
    }).join("") || '<option value="">还没有代码项目</option>';
    if (selectedId) ws.value = selectedId;
  }

  async function registerOrchWorkspace() {
    const button = $("wbOrchAddWorkspace");
    if (!button || button.disabled) return;
    button.disabled = true;
    button.textContent = "选择中…";
    const error = $("wbOrchError");
    try {
      const result = await api("/system/pick-folder", { method: "POST", body: "{}" }, 185000);
      if (!result || !result.path) return;
      const path = String(result.path).trim();
      let workspace = (state.workspaces || []).find(function (row) {
        return row.path === path;
      });
      if (!workspace) {
        const created = await api("/code/workspaces", {
          method: "POST",
          body: JSON.stringify({
            path: path,
            name: path.replace(/\/+$/, "").split("/").pop() || "project"
          })
        }, 20000);
        workspace = created.workspace || {};
      }
      const data = await api("/code/workspaces");
      state.workspaces = data.workspaces || [];
      renderOrchWorkspaces(workspace.id);
      error.hidden = true;
      toast("项目已登记，可以开始编排");
    } catch (err) {
      error.hidden = false;
      error.textContent = "登记项目失败：" + (err.message || String(err));
    } finally {
      button.disabled = false;
      button.textContent = "＋ 登记项目";
    }
  }

  async function openOrchestration() {
    if (state.demo) {
      toast("演示模式不启动真实编排。退出演示后再用。");
      return;
    }
    const modal = $("wbOrchModal");
    if (!modal) return;
    modal.hidden = false;
    if (SELFTEST) {
      const snap = fixtureOrchSnapshot();
      state.orch.runs = [snap.run];
      state.orch.selectedId = snap.run.id;
      state.orch.snapshot = snap;
      renderOrch();
      return;
    }
    await loadLocalAgents();
    if (!state.workspaces.length) {
      try { await loadAll(); } catch (err) {}
    }
    renderOrchWorkspaces();
    const agent = $("wbOrchAgent");
    if (agent) {
      agent.innerHTML = '<option value="__custom__">自定义命令</option>' +
        (state.agents || []).map(function (item, index) {
          return '<option value="' + index + '">' + esc(item.name || item.id) + '</option>';
        }).join("");
    }
    state.orch.selectedId = "";
    await loadOrchRuns();
    if (state.orch.timer) window.clearInterval(state.orch.timer);
    state.orch.timer = window.setInterval(function () {
      if (!$("wbOrchModal").hidden) loadOrchSnapshot();
    }, 2000);
  }

  function closeOrchestration() {
    const modal = $("wbOrchModal");
    if (modal) modal.hidden = true;
    if (state.orch.timer) window.clearInterval(state.orch.timer);
    state.orch.timer = null;
  }

  function showOrchNew(show) {
    const form = $("wbOrchNewForm");
    if (form) form.hidden = !show;
    if (show) {
      state.orch.selectedId = "";
      state.orch.snapshot = null;
      renderOrchMain();
    }
  }

  async function fillOrchCodex() {
    const button = $("wbOrchUseCodex");
    const error = $("wbOrchError");
    if (!button || button.disabled) return;
    button.disabled = true;
    button.textContent = "检测中…";
    try {
      await loadLocalAgents();
      const codex = (state.agents || []).find(function (agent) {
        return agent.id === "codex" || /codex/i.test(agent.name || "");
      });
      if (!codex || !codex.command) {
        throw new Error("没有检测到 Codex CLI；先安装 codex 再重试。");
      }
      $("wbOrchRaceCmd").value = codex.command;
      error.hidden = true;
      toast("已填入本机 Codex " + (codex.version || ""));
    } catch (err) {
      error.hidden = false;
      error.textContent = err.message || String(err);
    } finally {
      button.disabled = false;
      button.textContent = "用 Codex";
    }
  }

  async function createOrchRun() {
    const objective = String($("wbOrchObjective").value || "").trim();
    const workspaceId = $("wbOrchWorkspace").value;
    const error = $("wbOrchError");
    if (!objective) {
      error.hidden = false;
      error.textContent = "先写目标：这次编排要完成什么？例如「修复移动端溢出并补回归测试」。";
      return;
    }
    if (!workspaceId) {
      error.hidden = false;
      error.textContent = "还没有代码项目。点项目旁的「＋ 登记项目」，选择一个本机 Git 仓库。";
      return;
    }
    const agentSelect = $("wbOrchAgent").value;
    const local = agentSelect === "__custom__" ? null : (state.agents || [])[Number(agentSelect)];
    const agentCmd = String($("wbOrchAgentCmd").value || "").trim() ||
      (local && local.command) || "";
    if (!agentCmd) {
      error.hidden = false;
      error.textContent = "填一个 Agent 命令，或先在本机安装 Claude Code / Codex。";
      return;
    }
    error.hidden = true;
    const button = $("wbOrchCreateBtn");
    button.disabled = true;
    try {
      const data = await api("/orchestration/runs", {
        method: "POST",
        body: JSON.stringify({
          objective: objective,
          workspaceId: workspaceId,
          agentCmd: agentCmd,
          agentName: local ? (local.name || local.id) : "custom",
          concurrency: Number($("wbOrchConcurrency").value || 2),
          testCommand: $("wbOrchTest").value || "",
          raceCmd: $("wbOrchRaceCmd").value || "",
          allowedPaths: String($("wbOrchPaths").value || "").split(/[,，]/).map(function (item) {
            return item.trim();
          }).filter(Boolean),
          allowedTools: String($("wbOrchTools").value || "").split(/[,，]/).map(function (item) {
            return item.trim();
          }).filter(Boolean)
        })
      }, 20000);
      state.orch.selectedId = data.run.id;
      $("wbOrchObjective").value = "";
      toast("编排运行已创建");
      await loadOrchRuns();
    } catch (err) {
      error.hidden = false;
      error.textContent = "创建失败 · " + (err.message || err);
    } finally {
      button.disabled = false;
    }
  }

  async function planOrchTasks() {
    if (!state.orch.selectedId) return;
    const button = $("wbOrchPlanBtn");
    if (button) { button.disabled = true; button.textContent = "拆解中…"; }
    try {
      const data = await api("/orchestration/runs/" +
        encodeURIComponent(state.orch.selectedId) + "/plan", {
        method: "POST", body: "{}"
      }, 90000);
      toast("已拆出 " + ((data.tasks || []).length) + " 个任务 · " + (data.provider || ""));
      await loadOrchSnapshot();
    } catch (err) {
      toast("拆任务失败 · " + (err.message || err));
      renderOrchMain();
    }
  }

  async function addOrchTask() {
    if (!state.orch.selectedId) return;
    const input = $("wbOrchTaskTitle");
    const title = String((input && input.value) || "").trim();
    if (!title) return;
    const deps = Array.prototype.slice.call(
      ($("wbOrchTaskDeps") || {}).selectedOptions || []
    ).map(function (option) { return option.value; });
    try {
      await api("/orchestration/runs/" +
        encodeURIComponent(state.orch.selectedId) + "/tasks", {
        method: "POST",
        body: JSON.stringify({ title: title, spec: title, deps: deps })
      }, 12000);
      if (input) input.value = "";
      await loadOrchSnapshot();
    } catch (err) {
      toast("加任务失败 · " + (err.message || err));
    }
  }

  async function dispatchOrchTask(taskId) {
    try {
      await api("/orchestration/tasks/" + encodeURIComponent(taskId) + "/dispatch", {
        method: "POST", body: "{}"
      }, 60000);
      toast("Worker 已启动");
      await loadOrchSnapshot();
    } catch (err) {
      toast("派发失败 · " + (err.message || err));
    }
  }

  async function raceOrchTask(taskId) {
    const snap = state.orch.snapshot || {};
    const run = snap.run || {};
    if (!run.raceCmd) {
      toast("先在运行配置里填写「对比 Agent 命令」。");
      return;
    }
    try {
      await api("/orchestration/tasks/" + encodeURIComponent(taskId) + "/race", {
        method: "POST",
        body: JSON.stringify({
          workers: [
            { agentName: run.agentName || "worker", agentCmd: run.agentCmd || "" },
            { agentName: "对比 worker", agentCmd: run.raceCmd }
          ]
        })
      }, 120000);
      toast("两个 worker 已并行启动");
      await loadOrchSnapshot();
    } catch (err) {
      toast("Race 启动失败 · " + (err.message || err));
    }
  }

  async function resolveOrchGate(gateId, resolution) {
    try {
      await api("/orchestration/gates/" + encodeURIComponent(gateId) + "/resolve", {
        method: "POST", body: JSON.stringify({ resolution: resolution })
      }, 12000);
      toast("已记录决定");
      await loadOrchSnapshot();
    } catch (err) {
      toast("提交决定失败 · " + (err.message || err));
    }
  }

  async function stopOrchDispatch(dispatchId) {
    try {
      await api("/orchestration/dispatches/" + encodeURIComponent(dispatchId) + "/stop", {
        method: "POST", body: "{}"
      }, 30000);
      toast("Worker 已停止");
      await loadOrchSnapshot();
    } catch (err) {
      toast("停止失败 · " + (err.message || err));
    }
  }

  async function acceptOrchTask(taskId, dispatchId) {
    const task = orchTaskById(taskId);
    const completed = ((task && task.dispatches) || []).filter(function (dispatch) {
      return dispatch.status === "completed";
    });
    dispatchId = dispatchId || (completed.length ? completed[completed.length - 1].id : "");
    try {
      await api("/orchestration/tasks/" + encodeURIComponent(taskId) + "/accept", {
        method: "POST", body: JSON.stringify({ dispatchId: dispatchId })
      }, 20000);
      toast("任务已验收，后续依赖可继续");
      await loadOrchSnapshot();
    } catch (err) {
      toast("验收失败 · " + (err.message || err));
    }
  }

  async function toggleOrchRun(runId, auto) {
    try {
      await api("/orchestration/runs/" + encodeURIComponent(runId) +
        (auto ? "/start" : "/pause"), { method: "POST", body: "{}" }, 12000);
      await loadOrchRuns();
    } catch (err) {
      toast("调度失败 · " + (err.message || err));
    }
  }

  /* ------------------------------------------------------------- team studio */

  function teamInitials(name) {
    const text = String(name || "AI").trim();
    if (!text) return "AI";
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length > 1) {
      return (words[0].slice(0, 1) + words[1].slice(0, 1)).toUpperCase();
    }
    return text.slice(0, 2).toUpperCase();
  }

  function teamAgentById(id) {
    return (state.team.agents || []).find(function (agent) {
      return agent.id === id;
    }) || null;
  }

  function teamRoleLabel(roleId) {
    const role = (state.team.meta.roles || []).find(function (row) {
      return row.id === roleId;
    });
    if (role) return role.titleZh || role.titleEn || role.id;
    return roleId || "Agent";
  }

  function teamAvatarColor(agent) {
    if (agent.avatarColor) return agent.avatarColor;
    const preset = (state.team.meta.avatars || []).find(function (row) {
      return row.id === agent.avatar;
    });
    return (preset && preset.color) || agent.logoColor || "#7cb7ff";
  }

  function teamAvatarHTML(agent) {
    const text = agent.avatarText || teamInitials(agent.name);
    return '<span class="wb-conv-avatar" style="background:' +
      esc(teamAvatarColor(agent)) + '">' + esc(String(text).slice(0, 2)) + '</span>';
  }

  function teamProviderLabel(providerId) {
    if (!providerId) return "自动选择";
    const provider = (state.team.providers || []).find(function (row) {
      return row.id === providerId;
    });
    return provider ? (provider.name || provider.id) : providerId;
  }

  function blankTeamDraft() {
    return {
      name: "", role: "engineer", avatar: "custom", avatarText: "",
      avatarColor: "#7cb7ff", skills: "", persona: "", provider: "",
      autoReply: true
    };
  }

  function teamDraftFromAgent(agent) {
    return {
      name: agent.name || "",
      role: agent.role || "engineer",
      avatar: agent.avatar || "auto",
      avatarText: agent.avatarText || "",
      avatarColor: agent.avatarColor || teamAvatarColor(agent),
      skills: (agent.skills || []).join(", "),
      persona: agent.persona || "",
      provider: agent.provider || "",
      autoReply: agent.autoReply !== false
    };
  }

  function teamError(message) {
    const box = $("wbTeamError");
    if (!box) return;
    box.hidden = !message;
    box.textContent = message || "";
  }

  function renderTeamOptions() {
    const roleEl = $("wbTeamRole");
    const providerEl = $("wbTeamProvider");
    const avatarEl = $("wbTeamAvatar");
    if (!roleEl || !providerEl || !avatarEl) return;
    const roles = (state.team.meta.roles && state.team.meta.roles.length) ?
      state.team.meta.roles : [
        { id: "engineer", titleZh: "工程师" }, { id: "product", titleZh: "产品策略" },
        { id: "design", titleZh: "设计" }, { id: "qa", titleZh: "质量" },
        { id: "copy", titleZh: "内容文案" }, { id: "operator", titleZh: "执行" }
      ];
    roleEl.innerHTML = roles.map(function (role) {
      return '<option value="' + esc(role.id) + '">' +
        esc(role.titleZh || role.titleEn || role.id) + '</option>';
    }).join("");
    providerEl.innerHTML = '<option value="">自动选择</option>' +
      (state.team.providers || []).map(function (provider) {
        return '<option value="' + esc(provider.id) + '">' +
          esc(provider.name || provider.id) + '</option>';
      }).join("");
    const avatars = (state.team.meta.avatars && state.team.meta.avatars.length) ?
      state.team.meta.avatars : [
        { id: "auto", labelZh: "自动" }, { id: "custom", labelZh: "自定义缩写" },
        { id: "bot", labelZh: "机器人" }, { id: "fox", labelZh: "狐狸" },
        { id: "owl", labelZh: "猫头鹰" }, { id: "rocket", labelZh: "火箭" }
      ];
    avatarEl.innerHTML = avatars.map(function (avatar) {
      return '<option value="' + esc(avatar.id) + '">' +
        esc(avatar.labelZh || avatar.labelEn || avatar.id) + '</option>';
    }).join("");
  }

  function fillTeamForm(draft) {
    $("wbTeamName").value = draft.name || "";
    $("wbTeamRole").value = draft.role || "engineer";
    $("wbTeamAvatar").value = draft.avatar || "custom";
    $("wbTeamAvatarText").value = draft.avatarText || "";
    $("wbTeamAvatarColor").value = draft.avatarColor || "#7cb7ff";
    $("wbTeamSkills").value = draft.skills || "";
    $("wbTeamPersona").value = draft.persona || "";
    $("wbTeamProvider").value = draft.provider || "";
    $("wbTeamAutoReply").checked = draft.autoReply !== false;
  }

  function readTeamForm() {
    return {
      name: String($("wbTeamName").value || "").trim(),
      role: $("wbTeamRole").value || "engineer",
      avatar: $("wbTeamAvatar").value || "custom",
      avatarText: String($("wbTeamAvatarText").value || "").trim().slice(0, 2),
      avatarColor: $("wbTeamAvatarColor").value || "#7cb7ff",
      skills: String($("wbTeamSkills").value || "").trim(),
      persona: String($("wbTeamPersona").value || "").trim(),
      provider: $("wbTeamProvider").value || "",
      autoReply: !!$("wbTeamAutoReply").checked
    };
  }

  function renderTeamPreview() {
    const draft = readTeamForm();
    const avatar = $("wbTeamPreviewAvatar");
    const name = $("wbTeamPreviewName");
    const role = $("wbTeamPreviewRole");
    const status = $("wbTeamPreviewStatus");
    if (avatar) {
      avatar.textContent = draft.avatarText || teamInitials(draft.name);
      avatar.style.background = draft.avatarColor || "#7cb7ff";
    }
    if (name) name.textContent = draft.name || "新 Agent";
    if (role) role.textContent = teamRoleLabel(draft.role);
    if (status) status.textContent = state.team.editingId ? "已保存" : "尚未保存";
  }

  function renderTeamTemplates() {
    const box = $("wbTeamTemplates");
    if (!box) return;
    box.innerHTML = '<b>从模板开始</b>' + TEAM_TEMPLATES.map(function (template) {
      return '<button type="button" data-wb-team-template="' + esc(template.id) +
        '" title="' + esc(template.hint) + '"' +
        (state.team.templateBusy ? " disabled" : "") + '>' +
        esc(template.name) + '</button>';
    }).join("");
  }

  function uniqueTeamName(base) {
    let name = base;
    let n = 2;
    while ((state.team.agents || []).some(function (agent) { return agent.name === name; })) {
      name = base + " " + n;
      n += 1;
    }
    return name;
  }

  async function applyTeamTemplate(templateId) {
    const template = TEAM_TEMPLATES.find(function (row) { return row.id === templateId; });
    if (!template || state.team.templateBusy) return;
    state.team.templateBusy = true;
    renderTeamTemplates();
    teamError("");
    const created = [];
    try {
      for (const item of template.agents) {
        const data = await api("/agents", {
          method: "POST",
          body: JSON.stringify({
            managed: true,
            name: uniqueTeamName(item.name),
            role: item.role,
            avatar: "custom",
            avatarText: item.avatarText,
            avatarColor: item.avatarColor,
            skills: item.skills || [],
            persona: item.persona || "",
            provider: "",
            autoReply: true
          })
        }, 12000);
        if (data.agent && data.agent.id) created.push(data.agent);
      }
      if (!created.length) throw new Error("模板没有创建任何 Agent");
      created.forEach(function (agent) { state.team.agents.push(agent); });
      state.team.editingId = created[0].id;
      state.officeAgents = [];
      state.officeAgentsAt = 0;
      loadOfficeAgents(true);
      renderTeam();
      toast(template.name + " 已创建 " + created.length + " 个 Agent");
    } catch (err) {
      if (created.length) {
        created.forEach(function (agent) { state.team.agents.push(agent); });
        state.team.editingId = created[0].id;
        renderTeam();
      }
      teamError("模板创建中断 · 已创建 " + created.length + " 个 · " + (err.message || err));
    } finally {
      state.team.templateBusy = false;
      renderTeamTemplates();
    }
  }

  function buildTeamExport() {
    const groups = (state.conversations || []).filter(function (conv) {
      return conv.kind === "group" && !conv.missionId;
    }).map(function (conv) {
      return {
        title: rawConversationTitle(conv),
        announcement: conv.announcement || "",
        avatarText: conv.avatarText || "",
        avatarColor: conv.avatarColor || "",
        replyMode: conv.replyMode || "auto",
        memory: conv.memory !== false,
        memberNames: (conv.members || []).filter(function (member) {
          return member.id !== "boss";
        }).map(function (member) {
          return officeAgentName(member);
        })
      };
    });
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      agents: (state.team.agents || []).map(function (agent) {
        return {
          name: agent.name || "",
          role: agent.role || "engineer",
          avatar: agent.avatar || "custom",
          avatarText: agent.avatarText || "",
          avatarColor: agent.avatarColor || "#7cb7ff",
          skills: agent.skills || [],
          persona: agent.persona || "",
          provider: agent.provider || "",
          autoReply: agent.autoReply !== false
        };
      }),
      groups: groups
    };
  }

  function downloadTeamExport() {
    try {
      const payload = buildTeamExport();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const stamp = new Date().toISOString().slice(0, 10);
      link.href = url;
      link.download = "agent-office-team-" + stamp + ".json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      toast("团队配置已导出（不含密钥）");
    } catch (err) {
      teamError("导出失败 · " + (err.message || err));
    }
  }

  function directoryAgentByName(name) {
    return (state.officeAgents || []).find(function (agent) {
      return officeAgentName(agent) === name || agent.name === name;
    }) || null;
  }

  async function importTeamPayload(payload) {
    if (!payload || payload.version !== 1 || !Array.isArray(payload.agents)) {
      throw new Error("不是有效的团队配置文件");
    }
    if (state.team.importBusy) throw new Error("团队导入正在进行");
    state.team.importBusy = true;
    try {
      return await importTeamPayloadInner(payload);
    } finally {
      state.team.importBusy = false;
    }
  }

  async function importTeamPayloadInner(payload) {
    await loadOfficeAgents(true);
    const byName = {};
    let createdAgents = 0;
    for (const row of payload.agents.slice(0, 50)) {
      const name = String((row && row.name) || "").trim();
      if (!name) continue;
      let agent = (state.team.agents || []).find(function (item) {
        return item.name === name;
      });
      if (!agent) {
        const data = await api("/agents", {
          method: "POST",
          body: JSON.stringify({
            managed: true,
            name: name,
            role: row.role || "engineer",
            avatar: row.avatar || "custom",
            avatarText: row.avatarText || "",
            avatarColor: row.avatarColor || "#7cb7ff",
            skills: Array.isArray(row.skills) ? row.skills.slice(0, 20) : [],
            persona: String(row.persona || "").slice(0, 4000),
            provider: row.provider || "",
            autoReply: row.autoReply !== false
          })
        }, 12000);
        agent = data.agent;
        if (agent && agent.id) {
          state.team.agents.push(agent);
          createdAgents += 1;
        }
      }
      if (agent && agent.id) byName[name] = agent.id;
    }
    let createdGroups = 0;
    const groups = Array.isArray(payload.groups) ? payload.groups.slice(0, 50) : [];
    for (const group of groups) {
      const names = Array.isArray(group.memberNames) ? group.memberNames : [];
      const memberIds = names.map(function (name) {
        return byName[name] || (directoryAgentByName(name) || {}).id || "";
      }).filter(Boolean);
      if (!memberIds.length) continue;
      const body = {
        kind: "group",
        title: String(group.title || "导入的群聊").slice(0, 120),
        memberIds: memberIds,
        announcement: String(group.announcement || "").slice(0, 1000),
        avatarText: String(group.avatarText || "").slice(0, 2),
        avatarColor: group.avatarColor || "#7cb7ff",
        replyMode: group.replyMode || "auto",
        memory: group.memory !== false
      };
      await api("/conversations", {
        method: "POST", body: JSON.stringify(body)
      }, 15000);
      createdGroups += 1;
    }
    state.officeAgents = [];
    state.officeAgentsAt = 0;
    await loadAll();
    renderTeam();
    return { agents: createdAgents, groups: createdGroups };
  }

  async function handleTeamImportFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const result = await importTeamPayload(payload);
      toast("已导入 " + result.agents + " 个 Agent · " + result.groups + " 个群聊");
    } catch (err) {
      teamError("导入失败 · " + (err.message || err));
    } finally {
      const input = $("wbTeamImportFile");
      if (input) input.value = "";
    }
  }

  function renderTeamList() {
    const list = $("wbTeamList");
    if (!list) return;
    const agents = state.team.agents || [];
    if (!agents.length) {
      list.innerHTML = '<div class="wb-team-empty">还没有自定义 Agent。<br />' +
        '新建一个，设置它的人设和默认模型。</div>';
      return;
    }
    list.innerHTML = agents.map(function (agent) {
      const active = agent.id === state.team.editingId ? " active" : "";
      return '<button type="button" class="wb-team-item' + active +
        '" data-wb-team-agent="' + esc(agent.id) + '">' +
        teamAvatarHTML(agent) +
        '<span><b>' + esc(agent.name || agent.id) + '</b><em>' +
        esc(teamRoleLabel(agent.role) + " · " + teamProviderLabel(agent.provider)) +
        '</em></span></button>';
    }).join("");
  }

  function renderTeam() {
    renderTeamOptions();
    renderTeamTemplates();
    renderTeamList();
    const agent = teamAgentById(state.team.editingId);
    fillTeamForm(agent ? teamDraftFromAgent(agent) : blankTeamDraft());
    const remove = $("wbTeamDeleteBtn");
    if (remove) {
      remove.hidden = !agent;
      remove.textContent = "删除 Agent";
      remove.disabled = false;
    }
    state.team.deleteArmed = 0;
    renderTeamPreview();
  }

  function selectTeamAgent(id) {
    state.team.editingId = id || "";
    teamError("");
    renderTeam();
    $("wbTeamName").focus();
  }

  function newTeamAgent() {
    state.team.editingId = "";
    teamError("");
    renderTeam();
    $("wbTeamName").focus();
  }

  async function openTeamStudio() {
    if (SELFTEST || state.demo) {
      toast("演示模式不写入真实团队；退出演示后再创建 Agent。");
      return;
    }
    const modal = $("wbTeamModal");
    if (!modal) return;
    teamError("");
    modal.hidden = false;
    try {
      const results = await Promise.all([
        api("/agents", null, 9000),
        api("/providers", null, 9000)
      ]);
      const agentData = results[0] || {};
      const providerData = results[1] || {};
      state.team.meta = agentData.meta || { roles: [], avatars: [] };
      state.team.agents = (agentData.agents || []).filter(function (agent) {
        return agent && agent.managed;
      });
      state.team.providers = (providerData.providers || []).filter(function (provider) {
        return provider && provider.configured;
      });
      state.team.loaded = true;
      if (!teamAgentById(state.team.editingId)) {
        state.team.editingId = state.team.agents.length ? state.team.agents[0].id : "";
      }
      renderTeam();
    } catch (err) {
      teamError("无法读取真实团队 · " + (err.message || err));
      renderTeamOptions();
      renderTeamTemplates();
      renderTeamList();
      renderTeamPreview();
    }
  }

  function closeTeamStudio() {
    const modal = $("wbTeamModal");
    if (modal) modal.hidden = true;
    state.team.deleteArmed = 0;
  }

  async function saveTeamAgent() {
    const draft = readTeamForm();
    if (!draft.name) {
      teamError("先给 Agent 起一个名字。");
      $("wbTeamName").focus();
      return;
    }
    if (draft.avatar === "custom" && !draft.avatarText) {
      draft.avatarText = teamInitials(draft.name);
      $("wbTeamAvatarText").value = draft.avatarText;
    }
    const skills = draft.skills.split(/[,，;；]/).map(function (item) {
      return item.trim();
    }).filter(Boolean).slice(0, 20);
    const payload = {
      managed: true,
      name: draft.name,
      role: draft.role,
      avatar: draft.avatar,
      avatarText: draft.avatarText,
      avatarColor: draft.avatarColor,
      skills: skills,
      persona: draft.persona,
      provider: draft.provider,
      autoReply: draft.autoReply
    };
    const button = $("wbTeamSaveBtn");
    button.disabled = true;
    teamError("");
    try {
      const path = state.team.editingId ?
        "/agents/" + encodeURIComponent(state.team.editingId) : "/agents";
      const data = await api(path, {
        method: state.team.editingId ? "PATCH" : "POST",
        body: JSON.stringify(payload)
      }, 12000);
      const agent = data.agent || {};
      if (!agent.id) throw new Error("保存后没有返回 Agent");
      const at = state.team.agents.findIndex(function (row) {
        return row.id === agent.id;
      });
      if (at >= 0) state.team.agents[at] = agent;
      else state.team.agents.unshift(agent);
      state.team.editingId = agent.id;
      state.officeAgents = [];
      state.officeAgentsAt = 0;
      loadOfficeAgents(true);
      renderTeam();
      toast("Agent 已保存 · 现在可以在建群时选择它");
    } catch (err) {
      teamError("保存失败 · " + (err.message || err));
    } finally {
      button.disabled = false;
    }
  }

  async function deleteTeamAgent() {
    const agent = teamAgentById(state.team.editingId);
    if (!agent) return;
    const button = $("wbTeamDeleteBtn");
    if (!state.team.deleteArmed) {
      state.team.deleteArmed = Date.now();
      button.textContent = "再次点击确认删除";
      window.setTimeout(function () {
        if (Date.now() - state.team.deleteArmed >= 3500) {
          state.team.deleteArmed = 0;
          if ($("wbTeamDeleteBtn") && !$("wbTeamDeleteBtn").hidden) {
            $("wbTeamDeleteBtn").textContent = "删除 Agent";
          }
        }
      }, 3600);
      return;
    }
    button.disabled = true;
    teamError("");
    try {
      await api("/agents/" + encodeURIComponent(agent.id), { method: "DELETE" }, 10000);
      state.team.agents = state.team.agents.filter(function (row) {
        return row.id !== agent.id;
      });
      state.team.editingId = state.team.agents.length ? state.team.agents[0].id : "";
      state.officeAgents = [];
      state.officeAgentsAt = 0;
      loadOfficeAgents(true);
      renderTeam();
      toast("Agent 已删除");
    } catch (err) {
      button.disabled = false;
      teamError("删除失败 · " + (err.message || err));
    }
  }

  function rawConversationTitle(conv) {
    return String((conv && conv.title) || "").replace(/^#+\s*/, "").trim();
  }

  function groupMemberDirectory(conv) {
    const byId = {};
    (state.officeAgents || []).forEach(function (agent) { byId[agent.id] = agent; });
    ((conv && conv.members) || []).forEach(function (member) {
      if (member && member.id !== "boss" && !byId[member.id]) byId[member.id] = member;
    });
    return Object.keys(byId).map(function (id) { return byId[id]; });
  }

  function groupMemberRowsHTML(agents, selected, editable) {
    const boss = '<div class="wb-group-member fixed">' +
      '<span class="wb-conv-avatar">老</span><span>老板</span><em>群主</em></div>';
    return boss + (agents || []).map(function (agent) {
      const checked = selected.indexOf(agent.id) >= 0;
      const control = editable ?
        '<input type="checkbox" value="' + esc(agent.id) + '"' +
        (checked ? " checked" : "") + ' aria-label="' + esc(officeAgentName(agent)) + '" />' :
        '<span class="wb-member-dot">✓</span>';
      return '<label class="wb-group-member' + (editable ? "" : " fixed") + '">' +
        control + avatarHTML(agent, officeAgentName(agent)) +
        '<span>' + esc(officeAgentName(agent)) + '</span><em>' +
        esc(officeAgentRole(agent)) + '</em></label>';
    }).join("");
  }

  function renderGroupDrawer() {
    const conv = state.conversation;
    if (!conv) return;
    const editable = conv.kind === "group" && !conv.missionId;
    const memberIds = (conv.members || []).map(function (member) {
      return member.id;
    }).filter(function (id) { return id !== "boss"; });
    $("wbGroupDrawerTitle").textContent = conv.kind === "direct" ?
      "DIRECT CHAT" : "GROUP SETTINGS";
    $("wbGroupTitle").value = rawConversationTitle(conv);
    $("wbGroupPinBtn").textContent = conv.pinned ? "取消置顶" : "置顶";
    $("wbGroupPinBtn").setAttribute("aria-pressed", conv.pinned ? "true" : "false");
    $("wbGroupMuteBtn").textContent = conv.muted ? "取消静音" : "静音";
    $("wbGroupMuteBtn").setAttribute("aria-pressed", conv.muted ? "true" : "false");
    $("wbGroupAvatarText").value = conv.avatarText || "";
    $("wbGroupAvatarColor").value = conv.avatarColor || "#7cb7ff";
    $("wbGroupAnnouncement").value = conv.announcement || "";
    $("wbGroupReplyMode").value = conv.replyMode || "auto";
    $("wbGroupMemory").checked = conv.memory !== false;
    const agents = editable ? groupMemberDirectory(conv) :
      (conv.members || []).filter(function (member) { return member.id !== "boss"; });
    $("wbGroupMembers").innerHTML = groupMemberRowsHTML(agents, memberIds, editable);
    $("wbGroupMemberCount").textContent = (conv.members || []).length + " 人";
    const note = $("wbGroupMemberNote");
    if (conv.missionId) {
      note.hidden = false;
      note.textContent = "任务群成员由任务分配决定，不能在这里修改。";
    } else if (conv.kind === "direct") {
      note.hidden = false;
      note.textContent = "私聊成员固定；需要多人协作请新建群聊。";
    } else {
      note.hidden = true;
      note.textContent = "";
    }
    $("wbGroupDeleteBtn").hidden = !!conv.missionId;
    $("wbGroupDeleteBtn").disabled = false;
    $("wbGroupDeleteBtn").textContent = "删除群聊";
    $("wbGroupStatus").textContent = "";
    state.groupDeleteArmed = 0;
  }

  async function openGroupDrawer() {
    if (!state.conversation) return;
    await loadOfficeAgents();
    if (!state.conversation) return;
    renderGroupDrawer();
    $("wbGroupDrawer").hidden = false;
  }

  function closeGroupDrawer() {
    $("wbGroupDrawer").hidden = true;
    state.groupDeleteArmed = 0;
  }

  async function saveGroupSettings() {
    const conv = state.conversation;
    if (!conv) return;
    const title = $("wbGroupTitle").value.trim();
    const status = $("wbGroupStatus");
    if (!title) {
      status.textContent = "群名称不能为空。";
      return;
    }
    const body = {
      title: title,
      announcement: String($("wbGroupAnnouncement").value || "").trim(),
      avatarText: String($("wbGroupAvatarText").value || "").trim().slice(0, 2),
      avatarColor: $("wbGroupAvatarColor").value || "#7cb7ff",
      replyMode: $("wbGroupReplyMode").value || "auto",
      memory: !!$("wbGroupMemory").checked
    };
    if (conv.kind === "group" && !conv.missionId) {
      const checked = Array.prototype.slice.call(
        $("wbGroupMembers").querySelectorAll('input[type="checkbox"]:checked')
      ).map(function (input) { return input.value; });
      if (!checked.length) {
        status.textContent = "至少保留一个成员。";
        return;
      }
      body.memberIds = checked;
    }
    const save = $("wbGroupSaveBtn");
    save.disabled = true;
    status.textContent = "保存中…";
    try {
      const data = await api("/conversations/" + encodeURIComponent(conv.id), {
        method: "PATCH", body: JSON.stringify(body)
      }, 10000);
      const updated = data.conversation || {};
      state.conversation = Object.assign({}, conv, body, updated);
      const row = conversationById(conv.id);
      if (row) Object.assign(row, body, updated);
      state.projectsKey = "";
      renderSidebar();
      renderConversationInfo();
      renderTabs();
      renderConversationChat();
      renderGroupDrawer();
      status.textContent = "已保存。";
      toast("群设置已保存");
    } catch (err) {
      status.textContent = "保存失败 · " + (err.message || err);
    } finally {
      save.disabled = false;
    }
  }

  async function deleteCurrentGroup() {
    const conv = state.conversation;
    if (!conv || conv.missionId) return;
    const button = $("wbGroupDeleteBtn");
    if (!state.groupDeleteArmed) {
      state.groupDeleteArmed = Date.now();
      button.textContent = "再次点击确认删除";
      window.setTimeout(function () {
        if (Date.now() - state.groupDeleteArmed >= 3500) {
          state.groupDeleteArmed = 0;
          if ($("wbGroupDeleteBtn")) $("wbGroupDeleteBtn").textContent = "删除群聊";
        }
      }, 3600);
      return;
    }
    button.disabled = true;
    try {
      await api("/conversations/" + encodeURIComponent(conv.id), {
        method: "DELETE"
      }, 10000);
      state.conversations = state.conversations.filter(function (row) {
        return row.id !== conv.id;
      });
      state.openTabs = state.openTabs.filter(function (tab) {
        return tab !== tabKey("conv", conv.id);
      });
      persistOpenTabs();
      closeGroupDrawer();
      toast("群聊已删除");
      const nextTab = state.openTabs[0];
      if (nextTab) {
        const parsed = parseTabKey(nextTab);
        if (parsed.kind === "conv") await openConversation(parsed.id);
        else await openRun(parsed.id);
      } else if (state.conversations.length) {
        await openConversation(state.conversations[0].id);
      } else {
        state.activeType = "run";
        state.activeConvId = "";
        state.conversation = null;
        state.selectedId = "";
        state.detail = null;
        renderAll();
      }
    } catch (err) {
      button.disabled = false;
      button.textContent = "删除群聊";
      state.groupDeleteArmed = 0;
      toast("删除失败 · " + (err.message || err));
    }
  }

  function renderNewGroupKind() {
    const kind = state.newGroupKind === "direct" ? "direct" : "group";
    const buttons = $("wbNewGroupKind").querySelectorAll("[data-wb-new-kind]");
    Array.prototype.forEach.call(buttons, function (button) {
      button.classList.toggle("active",
        button.getAttribute("data-wb-new-kind") === kind);
    });
    $("wbGroupModalKicker").textContent = kind === "direct" ? "NEW DIRECT" : "NEW GROUP";
    $("wbGroupModalTitle").textContent = kind === "direct" ? "新建私聊" : "新建群聊";
    $("wbGroupModalSub").textContent = kind === "direct" ?
      "选择一位 Agent 开始一对一对话；留空名称时使用 Agent 名称。" :
      "选择一个名称和参与 Agent。群聊在工作台里与代码会话并列，可置顶、静音、搜索。";
    $("wbNewGroupTitleLabel").textContent = kind === "direct" ? "会话名称（可留空）" : "群名称";
    $("wbNewGroupTitle").placeholder = kind === "direct" ?
      "留空则使用 Agent 名称" : "例如：结账页交付群";
    $("wbCreateGroupBtn").textContent = kind === "direct" ? "创建私聊" : "创建群聊";
    const boxes = Array.prototype.slice.call(
      $("wbNewGroupMembers").querySelectorAll('input[type="checkbox"]'));
    if (kind === "direct") {
      const checked = boxes.filter(function (box) { return box.checked; });
      checked.slice(1).forEach(function (box) { box.checked = false; });
    }
  }

  async function openNewGroup() {
    closeGroupDrawer();
    await loadOfficeAgents();
    state.newGroupKind = "group";
    $("wbNewGroupTitle").value = "";
    $("wbNewGroupError").hidden = true;
    $("wbNewGroupMembers").innerHTML = groupMemberRowsHTML(
      state.officeAgents || [], [], true);
    renderNewGroupKind();
    $("wbGroupModal").hidden = false;
    window.setTimeout(function () {
      try { $("wbNewGroupTitle").focus(); } catch (err) {}
    }, 30);
  }

  function closeNewGroup() {
    $("wbGroupModal").hidden = true;
  }

  async function createNewGroup() {
    const title = $("wbNewGroupTitle").value.trim();
    const kind = state.newGroupKind === "direct" ? "direct" : "group";
    const error = $("wbNewGroupError");
    const memberIds = Array.prototype.slice.call(
      $("wbNewGroupMembers").querySelectorAll('input[type="checkbox"]:checked')
    ).map(function (input) { return input.value; });
    if (kind === "group" && !title) {
      error.hidden = false;
      error.textContent = "请填写群名称。";
      return;
    }
    if (!memberIds.length) {
      error.hidden = false;
      error.textContent = "请至少选择一个 Agent。";
      return;
    }
    if (kind === "direct" && memberIds.length !== 1) {
      error.hidden = false;
      error.textContent = "私聊只能选择一位 Agent。";
      return;
    }
    const button = $("wbCreateGroupBtn");
    button.disabled = true;
    error.hidden = true;
    try {
      const payload = { kind: kind, memberIds: memberIds };
      if (title) payload.title = title;
      const data = await api("/conversations", {
        method: "POST",
        body: JSON.stringify(payload)
      }, 15000);
      if (data.conversation) {
        state.conversations.unshift(data.conversation);
        state.projectsKey = "";
        closeNewGroup();
        await openConversation(data.conversation.id);
        toast(kind === "direct" ? "私聊已创建" : "群聊已创建");
      }
    } catch (err) {
      error.hidden = false;
      error.textContent = "创建失败 · " + (err.message || err);
    } finally {
      button.disabled = false;
    }
  }

  async function openDirectWithAgent(agentId) {
    if (!agentId) return;
    const existing = state.conversations.find(function (conv) {
      return conv.kind === "direct" && (conv.members || []).some(function (member) {
        return member.id === agentId;
      });
    });
    if (existing) {
      await openConversation(existing.id);
      return;
    }
    try {
      const data = await api("/conversations", {
        method: "POST",
        body: JSON.stringify({ kind: "direct", memberIds: [agentId] })
      }, 15000);
      if (data.conversation) {
        state.conversations.unshift(data.conversation);
        state.projectsKey = "";
        await openConversation(data.conversation.id);
        toast("私聊已创建");
      }
    } catch (err) {
      toast("打开私聊失败 · " + (err.message || err));
    }
  }

  function renderEmojiMenu() {
    const menu = $("wbEmojiMenu");
    if (!menu) return;
    menu.innerHTML = EMOJIS.map(function (emoji) {
      return '<button type="button" data-wb-emoji="' + esc(emoji) + '">' +
        emoji + '</button>';
    }).join("");
  }

  function toggleEmojiMenu(open) {
    state.emojiOpen = !!open;
    const menu = $("wbEmojiMenu");
    const button = $("wbConvEmojiBtn");
    if (menu) {
      menu.hidden = !state.emojiOpen;
      if (state.emojiOpen) renderEmojiMenu();
    }
    if (button) button.setAttribute("aria-expanded", state.emojiOpen ? "true" : "false");
  }

  function insertEmoji(emoji) {
    const draft = $("wbDraft");
    if (!draft) return;
    const start = typeof draft.selectionStart === "number" ?
      draft.selectionStart : draft.value.length;
    const end = typeof draft.selectionEnd === "number" ?
      draft.selectionEnd : start;
    draft.value = draft.value.slice(0, start) + emoji + draft.value.slice(end);
    const cursor = start + emoji.length;
    try { draft.setSelectionRange(cursor, cursor); } catch (err) {}
    try { draft.focus({ preventScroll: true }); } catch (err) {}
    draft.dispatchEvent(new Event("input", { bubbles: true }));
    toggleEmojiMenu(false);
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
    const seq = ++state.loadAllSeq;
    state.loading = true;
    state.online = false;
    try {
      const data = await api("/code/workspaces");
      if (seq !== state.loadAllSeq) return;
      state.workspaces = data.workspaces || [];
      state.online = true;
      const lists = await Promise.all(state.workspaces.slice(0, 12).map(function (ws) {
        return api("/code/runs?workspaceId=" + encodeURIComponent(ws.id)).then(function (res) {
          return (res.runs || []).map(function (run) {
            return Object.assign({}, run, { workspaceId: ws.id });
          });
        }).catch(function () { return []; });
      }));
      if (seq !== state.loadAllSeq) return;
      state.runs = lists.reduce(function (all, rows) { return all.concat(rows); }, []);
      const convData = await api("/conversations").catch(function () {
        return { conversations: [] };
      });
      if (seq !== state.loadAllSeq) return;
      state.conversations = convData.conversations || [];
      if (!SELFTEST && !state.demo && !state.demoChecked &&
          !state.workspaces.length && !state.runs.length &&
          !state.conversations.length && !demoWasDismissed()) {
        await enterDemo();
        return;
      }
      state.demoChecked = true;
      state.runs.forEach(function (run) {
        if (!state.runDetails[run.id]) state.runDetails[run.id] = run;
      });
      const runIds = state.runs.map(function (run) { return run.id; });
      const convIds = state.conversations.map(function (conv) { return conv.id; });
      state.openTabs = state.openTabs.filter(function (tab) {
        const parsed = parseTabKey(tab);
        return parsed.kind === "conv" ? convIds.indexOf(parsed.id) >= 0 :
          runIds.indexOf(parsed.id) >= 0;
      });
      if (select) {
        state.activeType = "run";
        state.selectedId = select;
        addOpenTab(tabKey("run", select));
      }
      if (state.activeType === "conv") {
        if (!state.activeConvId || convIds.indexOf(state.activeConvId) < 0) {
          state.activeType = "run";
          state.activeConvId = "";
        }
      } else if (!state.selectedId || runIds.indexOf(state.selectedId) < 0) {
        state.selectedId = "";
      }
      if (activeTabKey().endsWith(":")) {
        const first = state.openTabs[0] ? parseTabKey(state.openTabs[0]) : null;
        if (first && first.kind === "conv") {
          state.activeType = "conv"; state.activeConvId = first.id;
        } else if (first) {
          state.activeType = "run"; state.selectedId = first.id;
        } else if (convIds.length) {
          state.activeType = "conv"; state.activeConvId = convIds[0];
        } else if (runIds.length) {
          state.activeType = "run"; state.selectedId = runIds[0];
        }
      }
      if (state.activeType === "conv" && state.activeConvId) {
        addOpenTab(tabKey("conv", state.activeConvId));
      } else if (state.selectedId) {
        addOpenTab(tabKey("run", state.selectedId));
      }
      persistOpenTabs();
      if (state.activeType === "conv") await loadConversation(state.activeConvId, true);
      else await loadDetail();
      renderAll();
    } catch (err) {
      if (seq !== state.loadAllSeq) return;
      state.online = false;
      state.workspaces = [];
      state.runs = [];
      state.conversations = [];
      if (!SELFTEST && !state.demo && !state.demoChecked && !demoWasDismissed()) {
        await enterDemo();
        return;
      }
      renderAll();
    } finally {
      if (seq === state.loadAllSeq) state.loading = false;
    }
  }

  async function loadDetail() {
    if (!state.selectedId) {
      state.detail = null;
      renderAll();
      return;
    }
    const seq = ++state.loadDetailSeq;
    const runId = state.selectedId;
    try {
      const data = await api("/code/runs/" + encodeURIComponent(runId));
      if (seq !== state.loadDetailSeq || state.selectedId !== runId) return;
      state.detail = data.run || null;
      if (state.detail) {
        state.runDetails[state.detail.id] = state.detail;
        state.detailLoaded[state.detail.id] = true;
        const prevStatus = state.lastRunStatus;
        state.lastRunStatus = state.detail.status;
        if (prevStatus && prevStatus !== state.detail.status &&
            ["waiting_approval", "done", "committed", "failed", "stopped"]
              .indexOf(state.detail.status) >= 0 &&
            state.files.runId === state.detail.id) {
          state.files.cache = {};
          state.files.expanded = {};
          if (!state.files.editing) state.files.preview = null;
          renderFiles();
          loadDir("");
        }
      }
      state.online = true;
    } catch (err) {
      if (seq !== state.loadDetailSeq || state.selectedId !== runId) return;
      state.detail = null;
      state.online = false;
    }
    if (seq !== state.loadDetailSeq || state.selectedId !== runId) return;
    renderAll();
  }

  /* ---------------------------------------------------------- conversations */

  function conversationMember(msg) {
    const conv = state.conversation;
    if (!conv || !Array.isArray(conv.members)) return null;
    return conv.members.find(function (m) { return m.id === msg.senderId; }) || null;
  }

  function avatarHTML(member, name) {
    const label = String(name || "A").trim().slice(0, 1).toUpperCase();
    const logo = member && member.logoUrl ? String(member.logoUrl) : "";
    if (/^(assets\/|https?:\/\/)/.test(logo)) {
      return '<span class="wb-conv-avatar"><img src="' + esc(logo) +
        '" alt="" loading="lazy" /></span>';
    }
    return '<span class="wb-conv-avatar">' + esc(label) + '</span>';
  }

  function conversationAttachmentHTML(files) {
    if (!Array.isArray(files) || !files.length) return "";
    return '<div class="wb-conv-attach">' + files.map(function (file) {
      if (!file || (!file.id && !file.url)) return "";
      const href = esc(fileUrl(file));
      const name = esc(file.name || file.id || "file");
      const size = fmtSize(file.size);
      if (file.kind === "image") {
        return '<a class="wb-conv-attach-img" href="' + href +
          '" target="_blank" rel="noopener noreferrer" title="' + name +
          '"><img src="' + href + '" alt="' + name + '" loading="lazy" /></a>';
      }
      return '<a class="wb-conv-attach-file" href="' + href +
        '" target="_blank" rel="noopener noreferrer" download="' + name +
        '"><span>' + name + '</span>' + (size ? '<em>' + esc(size) + '</em>' : "") +
        '</a>';
    }).join("") + '</div>';
  }

  function conversationQuoteHTML(quote) {
    if (!quote || !quote.text) return "";
    return '<div class="wb-conv-quote-msg"><b>' + esc(quote.senderName || "引用") +
      '</b><span>' + esc(String(quote.text).slice(0, 180)) + '</span></div>';
  }

  function conversationActionsHTML(msg) {
    if (msg.deleted) return "";
    const copyable = !!(msg.text || (msg.meta && msg.meta.quote));
    const editable = msg.senderType === "boss" && msg.type === "text";
    return '<span class="wb-conv-msg-actions">' +
      (copyable ? '<button type="button" class="wb-conv-mini" data-wb-msg-copy="' +
        esc(msg.id) + '" title="复制">⧉</button>' : "") +
      (msg.text ? '<button type="button" class="wb-conv-mini" data-wb-msg-quote="' +
        esc(msg.id) + '" title="引用">↩</button>' : "") +
      '<button type="button" class="wb-conv-mini" data-wb-msg-react="' +
      esc(msg.id) + '" title="添加回应">☺</button>' +
      (editable ? '<button type="button" class="wb-conv-mini" data-wb-msg-edit="' +
        esc(msg.id) + '" title="编辑">✎</button>' : "") +
      (editable ? '<button type="button" class="wb-conv-mini danger" data-wb-msg-delete="' +
        esc(msg.id) + '" title="删除">×</button>' : "") + '</span>';
  }

  function conversationReactionsHTML(msg) {
    const reactions = msg && msg.reactions ? msg.reactions : {};
    const keys = Object.keys(reactions);
    if (!keys.length) return "";
    return '<div class="wb-conv-reactions">' + keys.map(function (emoji) {
      const rows = Array.isArray(reactions[emoji]) ? reactions[emoji] : [];
      if (!rows.length) return "";
      const mine = rows.some(function (row) { return row.id === "boss"; });
      return '<button type="button" class="wb-reaction' + (mine ? " mine" : "") +
        '" data-wb-react-toggle="' + esc(emoji) + '" data-msg-id="' + esc(msg.id) +
        '" title="' + esc(rows.map(function (row) {
          return row.name || row.id || "";
        }).join("、")) + '">' + emoji + ' <b>' + rows.length + '</b></button>';
    }).join("") + '</div>';
  }

  function approvalMessageHTML(msg) {
    const id = (msg.meta && msg.meta.approvalId) || "";
    const approval = id ? state.convApprovals[id] : null;
    const status = approval ? String(approval.status || "") : "";
    const pending = !!id && (!status || status === "pending");
    const label = !id ? "审批记录" : status === "approved" ? "已批准" :
      status === "rejected" ? "已驳回" : "等待审批";
    const busy = state.convApprovalBusy === id;
    const options = approval && Array.isArray(approval.options) ? approval.options : [];
    const optionRow = pending && approval && approval.type === "decision" && options.length ?
      '<div class="wb-conv-approval-options">' + options.map(function (option) {
        return '<button type="button" data-wb-approve="' + esc(id) +
          '" data-decision="approved" data-option-id="' + esc(option.id || "") + '"' +
          (busy ? " disabled" : "") + '>' + esc(option.label || option.id || "选项") + '</button>';
      }).join("") + '</div>' : "";
    const actions = pending && id ? optionRow + '<div class="wb-conv-approval-actions">' +
      (optionRow ? "" : '<button type="button" data-wb-approve="' + esc(id) +
      '" data-decision="approved"' + (busy ? " disabled" : "") + '>批准</button>') +
      '<button type="button" class="ghost" data-wb-approve="' + esc(id) +
      '" data-decision="rejected"' + (busy ? " disabled" : "") + '>驳回</button></div>' : "";
    return '<div class="wb-conv-msg approval" data-msg-id="' + esc(msg.id) +
      '"><div class="wb-conv-approval" data-approval="' +
      esc(id) + '"><div class="wb-conv-approval-head"><span>APPROVAL</span><b class="' +
      esc(status) + '">' + label + '</b>' +
      '<em>' + esc(clock((approval && approval.createdAt) || msg.createdAt || "")) + '</em>' +
      '</div><div class="wb-md">' +
      renderMarkdown(String(msg.text || (approval && approval.description) || "").slice(0, 12000)) +
      '</div>' + actions + '</div></div>';
  }

  function conversationMessageHTML(msg) {
    const text = String(msg.text || "");
    const createdAt = clock(msg.createdAt || "");
    if (msg.deleted) {
      return '<div class="wb-conv-msg deleted" data-msg-id="' + esc(msg.id) +
        '"><div class="wb-conv-tombstone">消息已删除 · ' + esc(createdAt) +
        '</div></div>';
    }
    if (state.convEditingId === msg.id) {
      return '<div class="wb-conv-msg boss" data-msg-id="' + esc(msg.id) +
        '"><div class="wb-conv-body"><div class="wb-edit-box">' +
        '<textarea id="wbEditDraft" data-wb-edit-id="' + esc(msg.id) +
        '" rows="3">' + esc(text) + '</textarea>' +
        '<div class="wb-edit-actions">' +
        '<button type="button" data-wb-edit-cancel="1">取消</button>' +
        '<button type="button" data-wb-edit-save="' + esc(msg.id) + '">保存</button>' +
        '</div></div></div></div>';
    }
    if (msg.type === "approval") return approvalMessageHTML(msg);
    if (msg.senderType === "system") {
      return '<div class="wb-conv-msg system" data-msg-id="' + esc(msg.id) +
        '"><div class="wb-conv-system">' +
        esc(text.slice(0, 6000)) + '</div></div>';
    }
    const member = conversationMember(msg);
    const name = msg.senderName || (member && member.name) || "Agent";
    const role = (member && (member.roleLabelZh || member.role)) || "";
    const quote = msg.meta && msg.meta.quote;
    const attachments = conversationAttachmentHTML(msg.attachments);
    const actions = conversationActionsHTML(msg);
    if (msg.senderType === "boss") {
      return '<div class="wb-conv-msg boss" data-msg-id="' + esc(msg.id) +
        '"><div class="wb-conv-body">' +
        conversationQuoteHTML(quote) +
        '<div class="wb-md">' + renderMarkdown(text.slice(0, 12000)) + '</div>' +
        attachments + conversationReactionsHTML(msg) +
        '<div class="wb-conv-head" style="justify-content:flex-end;margin-top:4px">' +
        '<em>' + esc(createdAt) + '</em>' +
        (msg.editedAt ? '<em class="wb-conv-edited">已编辑</em>' : "") +
        actions + '</div></div></div>';
    }
    return '<div class="wb-conv-msg" data-msg-id="' + esc(msg.id) + '">' +
      avatarHTML(member, name) +
      '<div class="wb-conv-body"><div class="wb-conv-head"><b>' + esc(name) + '</b>' +
      (role ? '<em>' + esc(role) + '</em>' : "") + '<em>' + esc(createdAt) + '</em>' +
      (msg.editedAt ? '<em class="wb-conv-edited">已编辑</em>' : "") +
      actions + '</div>' + conversationQuoteHTML(quote) +
      '<div class="wb-md">' + renderMarkdown(text.slice(0, 12000)) + '</div>' +
      attachments + conversationReactionsHTML(msg) + '</div></div>';
  }

  function renderConversationChat() {
    const thread = $("wbThread");
    if (!thread) return;
    const conv = state.conversation;
    if (!conv) { thread.innerHTML = ""; return; }
    let rows = state.convMessages.slice(-80);
    if (state.convFocusId) {
      const focusIndex = state.convMessages.findIndex(function (msg) {
        return msg.id === state.convFocusId;
      });
      if (focusIndex >= 0) {
        rows = state.convMessages.slice(Math.max(0, focusIndex - 30),
          Math.min(state.convMessages.length, focusIndex + 31));
      }
    }
    const approvalKey = rows.map(function (msg) {
      const approval = approvalFor(msg);
      return approval ? approval.id + ":" + approval.status : "";
    }).join("|");
    const key = conv.id + ":" + state.convLastSeq + ":" + rows.length + ":" +
      state.convSending + ":" + state.convUploading + ":" + approvalKey + ":" +
      state.convApprovalBusy + ":" + state.convFocusId + ":" + state.convEditingId;
    if (key !== state.lastChatKey) {
      const stick = !state.lastChatKey ||
        thread.scrollHeight - thread.scrollTop - thread.clientHeight < 160;
      state.lastChatKey = key;
      thread.innerHTML = '<div class="wb-thread-inner">' +
        (rows.length ? rows.map(conversationMessageHTML).join("") :
          '<div class="wb-empty-thread">群聊还没有消息，发第一条吧。</div>') + '</div>';
      if (stick && !state.convFocusId) thread.scrollTop = thread.scrollHeight;
    }
    if (state.convEditingId) {
      const editor = $("wbEditDraft");
      if (editor) {
        try {
          editor.focus({ preventScroll: true });
          editor.setSelectionRange(editor.value.length, editor.value.length);
        } catch (err) {}
      }
    }
    if (state.convFocusId && state.convFocusKey !== state.convFocusId) {
      const target = Array.prototype.find.call(
        thread.querySelectorAll("[data-msg-id]"), function (node) {
          return node.getAttribute("data-msg-id") === state.convFocusId;
        });
      if (target) {
        state.convFocusKey = state.convFocusId;
        try { target.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (err) {}
        target.classList.add("wb-conv-target");
        window.setTimeout(function () { target.classList.remove("wb-conv-target"); }, 2600);
      }
    }
    applyConversationSearch(false);
    const draft = $("wbDraft");
    const send = $("wbSendBtn");
    if (draft) {
      draft.disabled = state.convSending || state.convUploading > 0;
      const short = conversationTitle(conv);
      draft.placeholder = state.convUploading > 0 ? "附件上传中…" :
        "Message " + (short.length > 30 ? short.slice(0, 29) + "…" : short);
    }
    if (send) send.disabled = state.convSending || state.convUploading > 0;
    $("wbComposerModelName").textContent = conv.kind === "direct" ? "私聊" : "群聊";
    $("wbComposerModel").title = (conv.members ? conv.members.length : 0) + " 人 · " +
      (conv.missionId || "群聊");
    renderConvTools();
    updateSendVisibility();
  }

  function renderConvTools() {
    const tools = $("wbConvTools");
    if (!tools) return;
    const convMode = state.activeType === "conv" && !!state.conversation;
    tools.hidden = !convMode;
    if (!convMode) return;
    const quote = state.convQuote;
    const quoteBox = $("wbConvQuote");
    if (quoteBox) {
      quoteBox.hidden = !quote;
      if (quote) {
        $("wbConvQuoteName").textContent = quote.senderName || "引用";
        $("wbConvQuoteText").textContent = String(quote.text || "").slice(0, 180);
      }
    }
    const filesBox = $("wbConvFiles");
    if (filesBox) {
      filesBox.hidden = !state.convFiles.length;
      filesBox.innerHTML = state.convFiles.map(function (file, index) {
        return '<span class="wb-conv-file' + (file.uploading ? " uploading" : "") + '">' +
          '<span>' + esc(file.name || "file") + '</span>' +
          (file.uploading ? '<em>上传中</em>' : (fmtSize(file.size) ? '<em>' + esc(fmtSize(file.size)) + '</em>' : "")) +
          '<button type="button" data-wb-file-remove="' + index + '" aria-label="移除附件">×</button></span>';
      }).join("");
    }
    const attach = $("wbConvAttachBtn");
    if (attach) {
      attach.disabled = state.convUploading > 0 || state.convFiles.length >= MAX_CONV_FILES;
    }
    const note = $("wbConvToolNote");
    if (note) {
      note.textContent = state.convFiles.length ?
        state.convFiles.length + "/" + MAX_CONV_FILES + " 个文件" :
        "最多 " + MAX_CONV_FILES + " 个文件 · 单个 25 MB";
    }
    updateSendVisibility();
  }

  function applyConversationSearch(scroll) {
    const thread = $("wbThread");
    if (!thread) return;
    const bar = $("wbConvSearchBar");
    if (bar) bar.hidden = !state.convSearchOpen;
    const query = state.convQuery.trim().toLowerCase();
    const nodes = Array.prototype.slice.call(thread.querySelectorAll(".wb-conv-msg"));
    let hits = 0;
    let first = null;
    nodes.forEach(function (node) {
      const match = !!query && node.textContent.toLowerCase().indexOf(query) >= 0;
      node.classList.toggle("wb-conv-search-hit", match);
      node.classList.toggle("wb-conv-search-dim", !!query && !match);
      if (match) {
        hits += 1;
        if (!first) first = node;
      }
    });
    const count = $("wbConvSearchCount");
    if (count) count.textContent = query ? String(hits) : "";
    if (scroll && query && query !== state.convSearchKey && first) {
      try { first.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (err) {}
    }
    state.convSearchKey = query;
  }

  function renderConversationInfo() {
    const conv = state.conversation;
    if (!conv) { $("wbConvInfo").innerHTML = ""; return; }
    const members = Array.isArray(conv.members) ? conv.members : [];
    const relatedRun = state.runs.find(function (run) {
      return conv.missionId && run.missionId === conv.missionId;
    });
    const pendingApprovals = Object.keys(state.convApprovals).filter(function (id) {
      const approval = state.convApprovals[id];
      return approval && approval.status === "pending" &&
        (!conv.missionId || approval.missionId === conv.missionId);
    }).length;
    $("wbConvMetaTop").textContent = members.length + " 人";
    $("wbConvInfo").innerHTML =
      '<div class="wb-conv-summary"><b>' + esc(conversationTitle(conv)) + '</b><br>' +
      (conv.kind === "direct" ? "私聊" : "群聊") + ' · ' +
      (conv.messageCount || state.convMessages.length) + ' 条消息' +
      (conv.pinned ? ' · 已置顶' : "") + (conv.muted ? ' · 已静音' : "") + '<br>' +
      esc(conv.missionId || "") +
      (pendingApprovals ? '<br><span class="wb-conv-pending">' + pendingApprovals +
        ' 个待审批</span>' : "") + '</div>' +
      (conv.announcement ? '<div class="wb-conv-announcement"><b>群公告</b><p>' +
        esc(conv.announcement).replace(/\n/g, "<br>") + '</p></div>' : "") +
      members.map(function (member) {
        const role = member.roleLabelZh || member.role || "";
        return '<div class="wb-conv-member">' + avatarHTML(member, member.name) +
          '<div class="wb-conv-member-copy"><b>' + esc(member.name || member.id) +
          '</b><em>' + esc(role) + '</em></div></div>';
      }).join("") +
      '<div class="wb-conv-actions">' +
      '<button type="button" data-wb-conv-pin="' + (conv.pinned ? "0" : "1") + '">' +
      (conv.pinned ? "取消置顶" : "置顶") + '</button>' +
      '<button type="button" data-wb-conv-mute="' + (conv.muted ? "0" : "1") + '">' +
      (conv.muted ? "取消静音" : "静音") + '</button>' +
      '<button type="button" data-wb-conv-search-open>搜索消息</button>' +
      (relatedRun ? '<button type="button" data-wb-conv-run="' + esc(relatedRun.id) +
        '">打开代码会话</button>' : "") +
      '<button type="button" data-wb-conv-new>新建代码会话</button></div>';
  }

  async function loadConversationApprovals(force) {
    const conv = state.conversation;
    if (!conv || !conv.missionId) {
      state.convApprovals = {};
      state.convApprovalsAt = 0;
      return;
    }
    if (!force && Date.now() - state.convApprovalsAt < 10000) return;
    const seq = ++state.convApprovalsSeq;
    const convId = conv.id;
    try {
      const data = await api("/approvals", null, 8000);
      if (seq !== state.convApprovalsSeq ||
          !state.conversation || state.conversation.id !== convId) return;
      const map = {};
      (data.approvals || []).forEach(function (approval) {
        if (!approval || !approval.id) return;
        if (approval.missionId && conv.missionId && approval.missionId !== conv.missionId) return;
        map[approval.id] = approval;
      });
      state.convApprovals = map;
      state.convApprovalsAt = Date.now();
    } catch (err) {
      state.convApprovalsAt = Date.now() - 7000;
    }
  }

  async function loadConversation(id, incremental) {
    if (!id) return;
    const seq = ++state.loadConversationSeq;
    const changed = !state.conversation || state.conversation.id !== id;
    if (changed) {
      state.conversation = conversationById(id);
      state.convMessages = [];
      state.convLastSeq = 0;
      state.lastChatKey = "";
      state.convQuote = null;
      state.convFiles = [];
      state.convUploading = 0;
      state.convQuery = "";
      state.convSearchOpen = false;
      state.convSearchKey = "";
      state.convApprovals = {};
      state.convApprovalsAt = 0;
      state.convApprovalBusy = "";
      state.convFocusId = "";
      state.convFocusKey = "";
      state.convEditingId = "";
      state.convDeleteArmed = "";
      state.reactionTarget = "";
      const reactionMenu = $("wbReactionMenu");
      if (reactionMenu) reactionMenu.hidden = true;
      if (!$("wbGroupDrawer").hidden) closeGroupDrawer();
      if (state.emojiOpen) toggleEmojiMenu(false);
      const searchInput = $("wbConvSearch");
      if (searchInput) searchInput.value = "";
      const searchBar = $("wbConvSearchBar");
      if (searchBar) searchBar.hidden = true;
    } else {
      const fresh = conversationById(id);
      if (fresh) state.conversation = Object.assign({}, state.conversation, fresh);
    }
    if (!state.conversation) return;
    const since = incremental && state.convLastSeq ? state.convLastSeq : 0;
    try {
      const data = await api("/conversations/" + encodeURIComponent(id) +
        "/messages?since=" + since, null, 15000);
      if (seq !== state.loadConversationSeq ||
          state.activeType !== "conv" || state.activeConvId !== id) return;
      const rows = data.messages || [];
      const seen = {};
      state.convMessages.forEach(function (msg) { seen[msg.id] = true; });
      rows.forEach(function (msg) {
        if (msg && msg.id && !seen[msg.id]) {
          seen[msg.id] = true;
          state.convMessages.push(msg);
        }
      });
      state.convMessages.sort(function (a, b) {
        return Number(a.seq || 0) - Number(b.seq || 0);
      });
      state.convLastSeq = Math.max(state.convLastSeq,
        Number(data.lastSeq || 0),
        state.convMessages.reduce(function (max, msg) {
          return Math.max(max, Number(msg.seq || 0));
        }, 0));
      const row = conversationById(id);
      const previousRead = row ? Number(row.readSeq || 0) : 0;
      if (row) {
        row.readSeq = state.convLastSeq;
        row.unreadCount = 0;
        row.lastSeq = Math.max(Number(row.lastSeq || 0), state.convLastSeq);
      }
      state.conversation.readSeq = state.convLastSeq;
      state.conversation.unreadCount = 0;
      if (state.convLastSeq && state.convLastSeq > previousRead) {
        markConversationRead(id, state.convLastSeq);
      }
      await loadConversationApprovals(changed || !state.convApprovalsAt);
      if (seq !== state.loadConversationSeq ||
          state.activeType !== "conv" || state.activeConvId !== id) return;
      renderTabs();
      renderSidebar();
      renderConversationChat();
      renderConversationInfo();
      layout();
    } catch (err) {
      if (seq === state.loadConversationSeq &&
          state.activeType === "conv" && state.activeConvId === id) {
        $("wbThread").innerHTML = '<div class="wb-empty-thread">群聊加载失败：' +
          esc(err.message || err) + '</div>';
      }
    }
  }

  function markConversationRead(id, seq) {
    api("/conversations/" + encodeURIComponent(id), {
      method: "PATCH", body: JSON.stringify({ readSeq: seq })
    }, 8000).catch(function () {});
  }

  async function sendConversationMessage() {
    const draft = $("wbDraft");
    const text = String((draft && draft.value) || "").trim();
    const conv = state.conversation;
    const files = state.convFiles.filter(function (file) {
      return file.id && !file.uploading && !String(file.id).startsWith("upload-");
    });
    if ((!text && !files.length) || !conv || state.convSending || state.convUploading) return;
    const quote = state.convQuote;
    state.convSending = true;
    state.lastChatKey = "";
    renderConversationChat();
    try {
      const body = {
        senderId: "boss", senderType: "boss", type: "text", text: text,
        attachmentIds: files.map(function (file) { return file.id; })
      };
      if (quote) body.meta = { quote: quote };
      const data = await api("/conversations/" + encodeURIComponent(conv.id) + "/messages", {
        method: "POST",
        body: JSON.stringify(body)
      }, 20000);
      if (data.message) {
        if (!state.convMessages.some(function (msg) { return msg.id === data.message.id; })) {
          state.convMessages.push(data.message);
        }
        state.convLastSeq = Math.max(state.convLastSeq, Number(data.message.seq || 0));
        if (state.conversation) {
          state.conversation.readSeq = state.convLastSeq;
          state.conversation.unreadCount = 0;
          state.conversation.updatedAt = data.message.createdAt || state.conversation.updatedAt;
        }
      }
      if (draft) draft.value = "";
      state.convQuote = null;
      state.convFiles = [];
      state.convUploading = 0;
      state.convFocusId = "";
      state.convFocusKey = "";
      state.convEditingId = "";
      state.convSending = false;
      state.lastChatKey = "";
      renderConversationChat();
      renderConversationInfo();
      renderTabs();
      renderSidebar();
      if (draft) window.setTimeout(function () { draft.focus(); }, 30);
    } catch (err) {
      state.convSending = false;
      renderConversationChat();
      toast("发送失败 · " + (err.message || err));
    }
  }

  async function uploadConversationFile(file) {
    if (SELFTEST || state.demo) {
      const demo = await selftestApi("/files", {
        method: "POST",
        body: JSON.stringify({ name: file.name, size: file.size, mime: file.type || "" })
      });
      return demo.artifact;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(function () { controller.abort(); }, 60000);
    try {
      const extra = {
        "Content-Type": "application/octet-stream",
        "X-Filename": encodeURIComponent(file.name),
        "X-Mime": file.type || "application/octet-stream",
        "X-Mission-Id": (state.conversation && state.conversation.missionId) || "",
        "X-Conversation-Id": (state.conversation && state.conversation.id) || "",
        "X-Uploaded-By": "boss"
      };
      if (window.AGENT_OFFICE_SESSION) extra["X-Agent-Office-Session"] = window.AGENT_OFFICE_SESSION;
      const res = await fetch(bridge() + "/files", {
        method: "POST", signal: controller.signal, headers: extra, body: file
      });
      let data = {};
      try { data = await res.json(); } catch (err) {}
      if (!res.ok) throw new Error(data.error || ("上传失败 HTTP " + res.status));
      if (!data.artifact) throw new Error("上传失败：没有返回文件信息");
      return data.artifact;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function handleConversationFiles(files) {
    if (!state.conversation || !files || !files.length) return;
    const room = MAX_CONV_FILES - state.convFiles.length;
    if (room <= 0) { toast("最多同时发送 " + MAX_CONV_FILES + " 个文件"); return; }
    const accepted = Array.prototype.slice.call(files, 0, room).filter(function (file) {
      if (file.size > MAX_FILE_BYTES) {
        toast("文件不能超过 25 MB · " + file.name);
        return false;
      }
      return true;
    });
    if (!accepted.length) return;
    const placeholders = accepted.map(function (file) {
      const row = {
        id: "upload-" + Math.random().toString(36).slice(2),
        name: file.name, size: file.size, mime: file.type || "", uploading: true
      };
      state.convFiles.push(row);
      return row;
    });
    state.convUploading += accepted.length;
    renderConvTools();
    renderConversationChat();
    for (let index = 0; index < accepted.length; index += 1) {
      const file = accepted[index];
      const placeholder = placeholders[index];
      try {
        const artifact = await uploadConversationFile(file);
        const at = state.convFiles.indexOf(placeholder);
        if (at >= 0 && artifact) state.convFiles[at] = artifact;
      } catch (err) {
        const at = state.convFiles.indexOf(placeholder);
        if (at >= 0) state.convFiles.splice(at, 1);
        toast("上传失败 · " + file.name + (err && err.message ? " · " + err.message : ""));
      } finally {
        state.convUploading = Math.max(0, state.convUploading - 1);
        renderConvTools();
        renderConversationChat();
      }
    }
  }

  function setConversationQuote(msg) {
    if (!msg) return;
    state.convQuote = {
      id: msg.id,
      senderName: msg.senderName || "消息",
      text: String(msg.text || "").slice(0, 500)
    };
    renderConvTools();
    const draft = $("wbDraft");
    if (draft) {
      try { draft.focus({ preventScroll: true }); } catch (err) {}
    }
  }

  function openConversationSearch(open) {
    state.convSearchOpen = !!open;
    const bar = $("wbConvSearchBar");
    if (bar) bar.hidden = !state.convSearchOpen;
    if (state.convSearchOpen) {
      const input = $("wbConvSearch");
      if (input) {
        input.value = state.convQuery;
        try { input.focus({ preventScroll: true }); input.select(); } catch (err) {}
      }
    } else {
      state.convQuery = "";
      state.convSearchKey = "";
      state.convFocusId = "";
      state.convFocusKey = "";
      const input = $("wbConvSearch");
      if (input) input.value = "";
      applyConversationSearch(false);
      renderConversationChat();
    }
  }

  async function updateConversationFlags(patch) {
    const conv = state.conversation;
    if (!conv) return;
    try {
      const data = await api("/conversations/" + encodeURIComponent(conv.id), {
        method: "PATCH", body: JSON.stringify(patch)
      }, 8000);
      const updated = data.conversation || {};
      state.conversation = Object.assign({}, conv, patch, updated);
      const row = conversationById(conv.id);
      if (row) Object.assign(row, patch, updated);
      state.projectsKey = "";
      renderSidebar();
      renderConversationInfo();
      renderTabs();
      toast(patch.pinned != null ? (patch.pinned ? "已置顶" : "已取消置顶") :
        patch.muted != null ? (patch.muted ? "已静音" : "已取消静音") : "已更新");
    } catch (err) {
      toast("更新失败 · " + (err.message || err));
    }
  }

  async function resolveConversationApproval(id, decision, optionId) {
    if (!id || state.convApprovalBusy) return;
    state.convApprovalBusy = id;
    state.lastChatKey = "";
    renderConversationChat();
    try {
      const body = { decision: decision, note: "在 Workbench 审批" };
      if (optionId) body.optionId = optionId;
      const data = await api("/approvals/" + encodeURIComponent(id) + "/resolve", {
        method: "POST",
        body: JSON.stringify(body)
      }, 15000);
      if (data.approval) state.convApprovals[id] = data.approval;
      else state.convApprovals[id] = Object.assign({}, state.convApprovals[id] || {},
        { id: id, status: decision });
      state.convApprovalsAt = Date.now();
      toast(decision === "approved" ? "已批准" : "已驳回");
    } catch (err) {
      toast("审批失败 · " + (err.message || err));
    } finally {
      state.convApprovalBusy = "";
      state.lastChatKey = "";
      renderConversationChat();
      renderConversationInfo();
    }
  }

  function startPolling() {
    stopPolling();
    state.detailTimer = window.setInterval(function () {
      if (state.activeType === "run" && state.selectedId) loadDetail();
    }, 1600);
    state.convTimer = window.setInterval(function () {
      if (state.activeType === "conv" && state.activeConvId) {
        loadConversation(state.activeConvId, true);
      }
    }, 2000);
    state.listTimer = window.setInterval(function () { loadAll(); }, 10000);
  }
  function stopPolling() {
    if (state.detailTimer) window.clearInterval(state.detailTimer);
    if (state.convTimer) window.clearInterval(state.convTimer);
    if (state.listTimer) window.clearInterval(state.listTimer);
    state.detailTimer = null;
    state.convTimer = null;
    state.listTimer = null;
  }

  function renderAll() {
    renderSidebar();
    renderTabs();
    renderHeaderState();
    if (state.activeType === "conv") {
      renderConversationChat();
      renderConversationInfo();
    } else {
      renderChat();
      renderViews();
      loadRunFiles();
    }
    layout();
  }

  function renderHeaderState() {
    const pill = $("wbRunStatus");
    const related = $("wbRelatedBtn");
    const searchBtn = $("wbConvSearchBtn");
    const groupBtn = $("wbGroupBtn");
    if (searchBtn) searchBtn.setAttribute("aria-pressed", state.convSearchOpen ? "true" : "false");
    if (state.activeType === "conv") {
      const conv = state.conversation;
      if (!conv) {
        pill.hidden = true; related.hidden = true;
        if (searchBtn) searchBtn.hidden = true;
        if (groupBtn) groupBtn.hidden = true;
        return;
      }
      pill.hidden = false;
      pill.className = "wb-run-status";
      pill.querySelector("b").textContent = (conv.kind === "direct" ? "私聊" : "群聊") +
        " · " + ((conv.members || []).length) + " 人";
      $("wbStopBtn").hidden = true;
      $("wbCommitBtn").hidden = true;
      if (searchBtn) searchBtn.hidden = false;
      if (groupBtn) groupBtn.hidden = false;
      const linkedRun = state.runs.find(function (run) {
        return conv.missionId && run.missionId === conv.missionId;
      });
      related.hidden = !linkedRun;
      related.title = "打开这个任务的代码会话";
      $("wbMeta").textContent = conv.missionId || "群聊";
      $("wbFootPath").textContent = "";
      $("wbFootStatus").textContent = state.demo ? "DEMO · 预览数据" :
        ("BRIDGE " + (state.online ? "ONLINE" : "OFFLINE"));
      $("wbBridgeStatus").className = "wb-bridge " +
        (state.demo ? "" : (state.online ? "online" : "offline"));
      $("wbBridgeStatus").innerHTML = "<i></i> " +
        (state.demo ? "DEMO" : (state.online ? "BRIDGE ONLINE" : "BRIDGE OFFLINE"));
      return;
    }
    const run = state.detail;
    if (searchBtn) searchBtn.hidden = true;
    if (groupBtn) groupBtn.hidden = true;
    if (!run) { pill.hidden = true; related.hidden = true; return; }
    pill.hidden = false;
    pill.className = "wb-run-status " + statusClass(run);
    pill.querySelector("b").textContent = statusLabel(run) +
      (duration(run) ? " · " + duration(run) : "");
    $("wbStopBtn").hidden = !(run.status === "running" || run.status === "starting" ||
      run.status === "queued");
    $("wbCommitBtn").hidden = !(run.status === "waiting_approval" && run.diff);
    const linkedConv = state.conversations.find(function (conv) {
      return run.missionId && conv.missionId === run.missionId;
    });
    related.hidden = !linkedConv;
    related.title = "打开这个任务的任务群聊";
    const ws = workspaceFor(run);
    $("wbMeta").textContent = (ws ? ws.name + " · " : "") + (run.branch || "");
    $("wbFootPath").textContent = run.worktree || "";
    if (state.demo) {
      $("wbFootStatus").textContent = "DEMO · 预览数据";
      $("wbBridgeStatus").className = "wb-bridge";
      $("wbBridgeStatus").innerHTML = "<i></i> DEMO";
    } else {
      $("wbFootStatus").textContent = "BRIDGE " + (state.online ? "ONLINE" : "OFFLINE");
      $("wbBridgeStatus").className = "wb-bridge " + (state.online ? "online" : "offline");
      $("wbBridgeStatus").innerHTML = "<i></i> " + (state.online ? "BRIDGE ONLINE" : "BRIDGE OFFLINE");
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

  /* --------------------------------------------------------------- actions */

  async function sendFeedback() {
    if (state.activeType === "conv") { await sendConversationMessage(); return; }
    const draft = $("wbDraft");
    const text = String((draft && draft.value) || "").trim();
    if (!text || !state.detail || state.busy) return;
    const runId = state.detail.id;
    state.busy = true;
    renderChat();
    try {
      const data = await api("/code/runs/" + encodeURIComponent(runId) + "/continue", {
        method: "POST", body: JSON.stringify({ feedback: text })
      }, 30000);
      if (draft) { draft.value = ""; updateSendVisibility(); }
      const child = data.run || {};
      toast("已从检查点继续 · " + (child.id || "新 run"));
      state.busy = false;
      if (child.id) {
        state.runDetails[child.id] = child;
        addOpenTab(tabKey("run", child.id));
      }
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
      await api("/code/runs/" + encodeURIComponent(state.detail.id) + "/stop",
        { method: "POST" }, 20000);
      toast("已停止");
      loadAll();
    } catch (err) { toast("停止失败 · " + (err.message || err)); }
  }

  async function commitRun() {
    if (!state.detail) return;
    try {
      const data = await api("/code/runs/" + encodeURIComponent(state.detail.id) + "/commit",
        { method: "POST" }, 40000);
      toast("已提交 · " + ((data.mergeCommit || "").slice(0, 8) || "done"));
      loadAll();
    } catch (err) { toast("提交失败 · " + (err.message || err)); }
  }

  /* ----------------------------------------------------------------- modal */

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
    if (state.demo) await leaveDemo(false);
    const modal = $("wbModal");
    $("wbNewPrompt").value = "";
    $("wbNewPath").value = "";
    $("wbModalError").hidden = true;
    modal.hidden = false;
    renderRecents();
    await Promise.all([loadLocalAgents(), loadProvider()]);
    const select = $("wbNewAgent");
    const options = state.agents.map(function (a) {
      return '<option value="' + esc(a.id) + '">' + esc(a.name) +
        (a.version ? " · " + esc(a.version) : "") + "</option>";
    });
    if (state.provider.available) {
      options.push('<option value="__model__">模型 · ' +
        esc(state.provider.name || state.provider.id) + "</option>");
    }
    select.innerHTML = options.join("") || '<option value="">没有可用执行者</option>';
    $("wbAgentWrap").hidden = !options.length;
    window.setTimeout(function () { $("wbNewPrompt").focus(); }, 50);
  }
  function closeNew() { $("wbModal").hidden = true; }

  async function pickFolder() {
    if (state.picked) return;
    state.picked = true;
    const button = $("wbPickBtn");
    button.disabled = true;
    button.textContent = "选择中…";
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
      button.disabled = false;
      button.textContent = "选择…";
    }
  }
  function showModalError(text) {
    const el = $("wbModalError");
    el.hidden = !text;
    el.textContent = text || "";
  }

  async function startSession() {
    if (state.busy) return;
    const prompt = String($("wbNewPrompt").value || "").trim();
    const path = String($("wbNewPath").value || "").trim();
    const agentId = $("wbNewAgent").value || "";
    if (prompt.length < 4) { showModalError("先写清楚要让 Agent 做什么。"); return; }
    if (!path) { showModalError("请选择项目文件夹。"); return; }
    const agent = state.agents.find(function (a) { return a.id === agentId; }) || null;
    const useModel = agentId === "__model__" || (!agent && state.provider.available);
    if (!agent && !useModel) { showModalError("没有可用执行者。先接入本机 Agent 或模型。"); return; }
    state.busy = true;
    const start = $("wbStartBtn");
    start.disabled = true;
    start.textContent = "启动中…";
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
      const run = result.run || {};
      if (run.id) {
        state.runDetails[run.id] = run;
        addOpenTab(tabKey("run", run.id));
      }
      await loadAll(run.id || "");
      startPolling();
      toast("会话已开始 · " + (run.id || "queued"));
    } catch (err) {
      showModalError(err.message || String(err));
    } finally {
      state.busy = false;
      start.disabled = false;
      start.textContent = "开始";
    }
  }

  /* ------------------------------------------------------------- split drag */

  function setupSplitHandle() {
    const handle = $("wbSplitHandle");
    const work = $("wbWork");
    if (!handle || !work) return;
    let dragging = false;
    function ratioFrom(event) {
      const rect = work.getBoundingClientRect();
      if (!rect.width) return state.splitRatio;
      return clampRatio((event.clientX - rect.left) / rect.width);
    }
    handle.addEventListener("pointerdown", function (event) {
      if (handle.hidden) return;
      event.preventDefault();
      dragging = true;
      try { handle.setPointerCapture(event.pointerId); } catch (err) {}
      document.body.classList.add("wb-resizing");
    });
    handle.addEventListener("pointermove", function (event) {
      if (!dragging) return;
      event.preventDefault();
      state.splitRatio = ratioFrom(event);
      applySplitRatio();
    });
    function finish(event) {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove("wb-resizing");
      try { handle.releasePointerCapture(event.pointerId); } catch (err) {}
      try { localStorage.setItem(RATIO_KEY, String(state.splitRatio)); } catch (err) {}
      fitPty();
    }
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("dblclick", function () {
      state.splitRatio = 0.5;
      applySplitRatio();
      try { localStorage.setItem(RATIO_KEY, "0.5"); } catch (err) {}
      fitPty();
    });
    handle.addEventListener("keydown", function (event) {
      let delta = 0;
      if (event.key === "ArrowLeft") delta = -0.02;
      else if (event.key === "ArrowRight") delta = 0.02;
      else return;
      event.preventDefault();
      state.splitRatio = clampRatio(state.splitRatio + delta);
      applySplitRatio();
      try { localStorage.setItem(RATIO_KEY, String(state.splitRatio)); } catch (err) {}
      fitPty();
    });
  }

  /* ------------------------------------------------------------------ bind */

  function setupConversationDrop() {
    const chat = $("wbChat");
    const zone = $("wbDropZone");
    if (!chat || !zone) return;
    let depth = 0;
    chat.addEventListener("dragenter", function (event) {
      if (state.activeType !== "conv" || !state.conversation) return;
      event.preventDefault();
      depth += 1;
      zone.hidden = false;
    });
    chat.addEventListener("dragover", function (event) {
      if (state.activeType !== "conv" || !state.conversation) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      zone.hidden = false;
    });
    chat.addEventListener("dragleave", function (event) {
      depth = Math.max(0, depth - 1);
      if (!depth) zone.hidden = true;
    });
    chat.addEventListener("drop", function (event) {
      if (state.activeType !== "conv" || !state.conversation) return;
      event.preventDefault();
      depth = 0;
      zone.hidden = true;
      const files = event.dataTransfer && event.dataTransfer.files;
      if (files && files.length) handleConversationFiles(files);
    });
  }

  function bind() {
    setupConversationDrop();
    setupSplitHandle();
    document.addEventListener("click", function (event) {
      const closeTabBtn = event.target.closest("[data-wb-tab-close]");
      if (closeTabBtn) {
        event.preventDefault(); event.stopPropagation();
        closeTab(closeTabBtn.getAttribute("data-wb-tab-close"));
        return;
      }
      const openTab = event.target.closest("[data-wb-open-tab]");
      if (openTab) {
        const parsed = parseTabKey(openTab.getAttribute("data-wb-open-tab"));
        if (parsed.kind === "conv") openConversation(parsed.id);
        else openRun(parsed.id);
        return;
      }
      const openRunTab = event.target.closest("[data-wb-open-run]");
      if (openRunTab) { openRun(openRunTab.getAttribute("data-wb-open-run")); return; }
      const searchHit = event.target.closest("[data-wb-search-conv]");
      if (searchHit) {
        openSearchResult(searchHit.getAttribute("data-wb-search-conv"),
          searchHit.getAttribute("data-wb-search-msg") || "");
        return;
      }
      const convRow = event.target.closest("[data-wb-conv]");
      if (convRow) {
        state.convFocusId = "";
        state.convFocusKey = "";
        openConversation(convRow.getAttribute("data-wb-conv"));
        shell.classList.remove("side-open");
        return;
      }
      const run = event.target.closest("[data-wb-run]");
      if (run) { openRun(run.getAttribute("data-wb-run")); shell.classList.remove("side-open"); return; }
      const convRun = event.target.closest("[data-wb-conv-run]");
      if (convRun) { openRun(convRun.getAttribute("data-wb-conv-run")); return; }
      if (event.target.closest("[data-wb-conv-new]")) { openNew(); return; }
      if (event.target.closest("[data-wb-group-new]") ||
          event.target.closest("#wbGroupNewBtn")) {
        openNewGroup();
        return;
      }
      if (event.target.closest("#wbGroupBtn")) { openGroupDrawer(); return; }
      if (event.target.closest("#wbOrchBtn")) { openOrchestration(); return; }
      if (event.target.closest("[data-wb-orch-close]")) { closeOrchestration(); return; }
      if (event.target.closest("#wbOrchNewBtn")) { showOrchNew(true); return; }
      if (event.target.closest("#wbOrchCreateBtn")) { createOrchRun(); return; }
      if (event.target.closest("#wbOrchUseCodex")) { fillOrchCodex(); return; }
      if (event.target.closest("#wbOrchAddWorkspace")) { registerOrchWorkspace(); return; }
      if (event.target.closest("#wbOrchAddTask")) { addOrchTask(); return; }
      if (event.target.closest("#wbOrchPlanBtn")) { planOrchTasks(); return; }
      const orchDispatch = event.target.closest("[data-wb-orch-dispatch]");
      if (orchDispatch) {
        dispatchOrchTask(orchDispatch.getAttribute("data-wb-orch-dispatch"));
        return;
      }
      const orchAccept = event.target.closest("[data-wb-orch-accept]");
      if (orchAccept) {
        acceptOrchTask(orchAccept.getAttribute("data-wb-orch-accept"));
        return;
      }
      const orchPick = event.target.closest("[data-wb-orch-pick]");
      if (orchPick) {
        acceptOrchTask(orchPick.getAttribute("data-wb-orch-pick"),
          orchPick.getAttribute("data-wb-orch-pick-dispatch"));
        return;
      }
      const orchGate = event.target.closest("[data-wb-orch-gate]");
      if (orchGate) {
        resolveOrchGate(orchGate.getAttribute("data-wb-orch-gate"),
          orchGate.getAttribute("data-wb-orch-gate-value") || "yes");
        return;
      }
      const orchStop = event.target.closest("[data-wb-orch-stop]");
      if (orchStop) {
        stopOrchDispatch(orchStop.getAttribute("data-wb-orch-stop"));
        return;
      }
      const orchRace = event.target.closest("[data-wb-orch-race]");
      if (orchRace) {
        raceOrchTask(orchRace.getAttribute("data-wb-orch-race"));
        return;
      }
      const orchRun = event.target.closest("[data-wb-orch-run]");
      if (orchRun) {
        toggleOrchRun(orchRun.getAttribute("data-wb-orch-run"),
          orchRun.getAttribute("data-auto") === "1");
        return;
      }
      const orchOpenRun = event.target.closest("[data-wb-orch-open-run]");
      if (orchOpenRun) {
        closeOrchestration();
        openRun(orchOpenRun.getAttribute("data-wb-orch-open-run"));
        return;
      }
      if (event.target.closest("#wbTeamBtn")) { openTeamStudio(); return; }
      if (event.target.closest("[data-wb-team-close]")) { closeTeamStudio(); return; }
      if (event.target.closest("#wbTeamNewBtn")) { newTeamAgent(); return; }
      if (event.target.closest("#wbTeamNewGroupBtn")) {
        closeTeamStudio();
        openNewGroup();
        return;
      }
      const teamTemplate = event.target.closest("[data-wb-team-template]");
      if (teamTemplate) {
        applyTeamTemplate(teamTemplate.getAttribute("data-wb-team-template"));
        return;
      }
      const teamRow = event.target.closest("[data-wb-team-agent]");
      if (teamRow) {
        selectTeamAgent(teamRow.getAttribute("data-wb-team-agent"));
        return;
      }
      if (event.target.closest("#wbTeamSaveBtn")) { saveTeamAgent(); return; }
      if (event.target.closest("#wbTeamDeleteBtn")) { deleteTeamAgent(); return; }
      if (event.target.closest("#wbTeamExportBtn")) { downloadTeamExport(); return; }
      if (event.target.closest("#wbTeamImportBtn")) {
        const input = $("wbTeamImportFile");
        if (input) input.click();
        return;
      }
      if (event.target.closest("[data-wb-group-close]")) { closeGroupDrawer(); return; }
      if (event.target.closest("#wbGroupPinBtn")) {
        const conv = state.conversation;
        if (!conv) return;
        updateConversationFlags({ pinned: !conv.pinned }).then(function () {
          renderGroupDrawer();
        });
        return;
      }
      if (event.target.closest("#wbGroupMuteBtn")) {
        const conv = state.conversation;
        if (!conv) return;
        updateConversationFlags({ muted: !conv.muted }).then(function () {
          renderGroupDrawer();
        });
        return;
      }
      if (event.target.closest("#wbGroupSaveBtn")) { saveGroupSettings(); return; }
      if (event.target.closest("#wbGroupDeleteBtn")) { deleteCurrentGroup(); return; }
      if (event.target.closest("#wbGroupSearchBtn")) {
        closeGroupDrawer();
        openConversationSearch(true);
        renderHeaderState();
        return;
      }
      const kindBtn = event.target.closest("[data-wb-new-kind]");
      if (kindBtn) {
        state.newGroupKind = kindBtn.getAttribute("data-wb-new-kind") === "direct" ?
          "direct" : "group";
        renderNewGroupKind();
        return;
      }
      if (event.target.closest("[data-wb-group-modal-close]")) { closeNewGroup(); return; }
      if (event.target.closest("#wbCreateGroupBtn")) { createNewGroup(); return; }
      if (event.target.closest("#wbConvEmojiBtn")) {
        toggleEmojiMenu(!state.emojiOpen);
        return;
      }
      const emojiBtn = event.target.closest("[data-wb-emoji]");
      if (emojiBtn) {
        insertEmoji(emojiBtn.getAttribute("data-wb-emoji"));
        return;
      }
      if (state.emojiOpen && !event.target.closest("#wbEmojiMenu") &&
          !event.target.closest("#wbConvEmojiBtn")) {
        toggleEmojiMenu(false);
      }
      const quoteBtn = event.target.closest("[data-wb-msg-quote]");
      if (quoteBtn) {
        setConversationQuote(messageById(quoteBtn.getAttribute("data-wb-msg-quote")));
        return;
      }
      const editBtn = event.target.closest("[data-wb-msg-edit]");
      if (editBtn) {
        startMessageEdit(editBtn.getAttribute("data-wb-msg-edit"));
        return;
      }
      const deleteBtn = event.target.closest("[data-wb-msg-delete]");
      if (deleteBtn) {
        deleteConversationMessage(deleteBtn.getAttribute("data-wb-msg-delete"));
        return;
      }
      const reactBtn = event.target.closest("[data-wb-msg-react]");
      if (reactBtn) {
        openReactionMenu(reactBtn.getAttribute("data-wb-msg-react"), reactBtn);
        return;
      }
      const reactionToggle = event.target.closest("[data-wb-react-toggle]");
      if (reactionToggle) {
        closeReactionMenu();
        toggleMessageReaction(reactionToggle.getAttribute("data-msg-id"),
          reactionToggle.getAttribute("data-wb-react-toggle"));
        return;
      }
      const reactionEmoji = event.target.closest("[data-wb-reaction-emoji]");
      if (reactionEmoji) {
        const target = state.reactionTarget;
        closeReactionMenu();
        if (target) toggleMessageReaction(target, reactionEmoji.getAttribute("data-wb-reaction-emoji"));
        return;
      }
      const editSave = event.target.closest("[data-wb-edit-save]");
      if (editSave) {
        saveMessageEdit(editSave.getAttribute("data-wb-edit-save"));
        return;
      }
      if (event.target.closest("[data-wb-edit-cancel]")) {
        cancelMessageEdit();
        return;
      }
      if (state.reactionTarget && !event.target.closest("#wbReactionMenu") &&
          !event.target.closest("[data-wb-msg-react]")) {
        closeReactionMenu();
      }
      const copyBtn = event.target.closest("[data-wb-msg-copy]");
      if (copyBtn) {
        const msg = messageById(copyBtn.getAttribute("data-wb-msg-copy"));
        if (msg) copyConversationText(msg.text || "");
        return;
      }
      const removeFile = event.target.closest("[data-wb-file-remove]");
      if (removeFile) {
        state.convFiles.splice(Number(removeFile.getAttribute("data-wb-file-remove")), 1);
        renderConvTools();
        renderConversationChat();
        return;
      }
      if (event.target.closest("#wbConvQuoteClose")) {
        state.convQuote = null;
        renderConvTools();
        return;
      }
      if (event.target.closest("#wbConvAttachBtn")) {
        const input = $("wbConvFileInput");
        if (input) input.click();
        return;
      }
      if (event.target.closest("#wbConvSearchBtn")) {
        openConversationSearch(!state.convSearchOpen);
        renderHeaderState();
        return;
      }
      if (event.target.closest("#wbConvSearchClose")) {
        openConversationSearch(false);
        renderHeaderState();
        return;
      }
      if (event.target.closest("[data-wb-conv-search-open]")) {
        openConversationSearch(true);
        renderHeaderState();
        return;
      }
      const pinBtn = event.target.closest("[data-wb-conv-pin]");
      if (pinBtn) {
        updateConversationFlags({ pinned: pinBtn.getAttribute("data-wb-conv-pin") === "1" });
        return;
      }
      const muteBtn = event.target.closest("[data-wb-conv-mute]");
      if (muteBtn) {
        updateConversationFlags({ muted: muteBtn.getAttribute("data-wb-conv-mute") === "1" });
        return;
      }
      const approveBtn = event.target.closest("[data-wb-approve]");
      if (approveBtn) {
        resolveConversationApproval(approveBtn.getAttribute("data-wb-approve"),
          approveBtn.getAttribute("data-decision") || "approved",
          approveBtn.getAttribute("data-option-id") || "");
        return;
      }
      if (event.target.closest("#wbRelatedBtn")) {
        if (state.activeType === "conv" && state.conversation) {
          const linked = state.runs.find(function (row) {
            return state.conversation.missionId && row.missionId === state.conversation.missionId;
          });
          if (linked) openRun(linked.id);
        } else if (state.detail) {
          const linked = state.conversations.find(function (conv) {
            return state.detail.missionId && conv.missionId === state.detail.missionId;
          });
          if (linked) openConversation(linked.id);
        }
        return;
      }
      const project = event.target.closest("[data-wb-project]");
      if (project) {
        const id = project.getAttribute("data-wb-project");
        state.collapsed[id] = !state.collapsed[id];
        renderProjects();
        return;
      }
      if (event.target.closest("#wbMenuBtn")) { $("wbSide").classList.toggle("side-open"); return; }
      if (event.target.closest("#wbDemoNewBtn")) {
        event.preventDefault();
        leaveDemo(false).then(function () { openNew(); });
        return;
      }
      if (event.target.closest("#wbDemoExitBtn")) {
        dismissDemo();
        leaveDemo(true);
        return;
      }
      if (event.target.closest("#wbEmptyOrchBtn")) {
        openOrchestration().then(function () {
          showOrchNew(true);
          fillOrchCodex();
        });
        return;
      }
      if (event.target.closest("#wbEmptyDemoBtn")) { enterDemo(); return; }
      if (event.target.closest("#wbEmptyTeamBtn")) { openTeamStudio(); return; }
      if (event.target.closest("#wbNewBtn") || event.target.closest("#wbNewBtn2") ||
          event.target.closest("#wbTabNewBtn") || event.target.closest("#wbEmptyNewBtn")) {
        openNew(); return;
      }
      if (event.target.closest("#wbSplitBtn")) {
        if (window.innerWidth <= 1020) { toast("窗口太窄；先切到单个视图"); return; }
        if (!state.detail) { toast("先打开一个会话"); return; }
        state.split = !state.split;
        try { localStorage.setItem(SPLIT_KEY, state.split ? "1" : "0"); } catch (err) {}
        layout();
        window.requestAnimationFrame(function () { fitPty(); mountPty(); });
        return;
      }
      if (event.target.closest("#wbPaneZoomBtn")) {
        if (!state.detail) return;
        state.split = !state.split;
        try { localStorage.setItem(SPLIT_KEY, state.split ? "1" : "0"); } catch (err) {}
        layout();
        window.requestAnimationFrame(function () { fitPty(); mountPty(); });
        return;
      }
      if (event.target.closest("#wbFilesBtn")) {
        state.filesOpen = !state.filesOpen;
        layout();
        return;
      }
      if (event.target.closest("#wbFilesClose")) {
        state.filesOpen = false;
        layout();
        return;
      }
      if (event.target.closest("#wbPrefsBtn")) { openPrefs(); return; }
      if (event.target.closest("[data-wb-prefs-close]")) { closePrefs(); return; }
      const fontChoice = event.target.closest("[data-wb-font-choice]");
      if (fontChoice) {
        setPref(FONT_KEY, fontChoice.getAttribute("data-wb-font-choice"));
        return;
      }
      const densityChoice = event.target.closest("[data-wb-density-choice]");
      if (densityChoice) {
        setPref(DENSITY_KEY, densityChoice.getAttribute("data-wb-density-choice"));
        return;
      }
      if (event.target.closest("#wbPrefsResetSplit")) { resetWorkbenchSplit(); return; }
      if (event.target.closest("#wbThemeBtn")) {
        applyTheme(currentTheme() === "dark" ? "light" : "dark");
        return;
      }
      const viewTab = event.target.closest("[data-wb-view]");
      if (viewTab) {
        if (!state.detail) { toast("先打开一个会话"); return; }
        setView(viewTab.getAttribute("data-wb-view"));
        return;
      }
      const mobileTab = event.target.closest("[data-wb-mobile]");
      if (mobileTab) {
        if (!state.detail) { toast("先打开一个会话"); return; }
        const key = mobileTab.getAttribute("data-wb-mobile");
        if (key === "chat") {
          state.mobileView = "chat";
          layout();
        } else {
          setView(key);
        }
        return;
      }
      const termClose = event.target.closest("[data-wb-term-close]");
      if (termClose) {
        event.preventDefault(); event.stopPropagation();
        closeTerminal(termClose.getAttribute("data-wb-term-close"));
        return;
      }
      const termTab = event.target.closest("[data-wb-term]");
      if (termTab) { switchTerminal(termTab.getAttribute("data-wb-term")); return; }
      if (event.target.closest("#wbTermNewBtn")) { addTerminal(); return; }
      if (event.target.closest("#wbFileRefresh")) {
        if (!fileEditorCanLeave("刷新文件树")) return;
        clearFileEditorState();
        state.files.cache = {};
        state.files.preview = null;
        state.files.expanded = {};
        renderFiles();
        loadDir("");
        return;
      }
      if (event.target.closest("#wbFileEditBtn")) { beginFileEdit(); return; }
      if (event.target.closest("#wbFileSaveBtn")) { saveFile(); return; }
      if (event.target.closest("#wbFileCancelBtn")) { cancelFileEdit(); return; }
      if (event.target.closest("#wbFileBack")) {
        if (!fileEditorCanLeave("返回文件树")) return;
        clearFileEditorState();
        state.files.preview = null;
        renderFiles();
        return;
      }
      const dir = event.target.closest("[data-wb-dir]");
      if (dir) {
        const path = dir.getAttribute("data-wb-dir");
        if (state.files.expanded[path]) delete state.files.expanded[path];
        else {
          state.files.expanded[path] = true;
          loadDir(path);
        }
        renderFiles();
        return;
      }
      const file = event.target.closest("[data-wb-file]");
      if (file) { openFile(file.getAttribute("data-wb-file")); return; }
      if (event.target.closest("[data-wb-close]")) { closeNew(); return; }
      const recent = event.target.closest("[data-wb-recent]");
      if (recent) { $("wbNewPath").value = recent.getAttribute("data-wb-recent") || ""; return; }
      if (event.target.closest("#wbPickBtn")) { pickFolder(); return; }
      if (event.target.closest("#wbStartBtn")) { startSession(); return; }
      if (event.target.closest("#wbSendBtn")) { sendFeedback(); return; }
      if (event.target.closest("#wbStopBtn")) { stopRun(); return; }
      if (event.target.closest("#wbCommitBtn")) { commitRun(); return; }
      if (event.target.closest("#wbOpenOfficeBtn")) { location.href = "index.html"; return; }
    });

    document.addEventListener("keydown", function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key &&
          event.key.toLowerCase() === "s" && state.files.editing) {
        event.preventDefault();
        saveFile();
        return;
      }
      if (event.key === "Escape") {
        if (!$("wbOrchModal").hidden) { closeOrchestration(); return; }
        if (!$("wbPrefsModal").hidden) { closePrefs(); return; }
        if (!$("wbTeamModal").hidden) { closeTeamStudio(); return; }
        if (!$("wbModal").hidden) { closeNew(); return; }
        if (!$("wbGroupModal").hidden) { closeNewGroup(); return; }
        if (!$("wbGroupDrawer").hidden) { closeGroupDrawer(); return; }
        if (state.emojiOpen) { toggleEmojiMenu(false); return; }
        if (state.reactionTarget) { closeReactionMenu(); return; }
        if (state.convEditingId) { cancelMessageEdit(); return; }
        if (state.convSearchOpen) {
          openConversationSearch(false);
          renderHeaderState();
          return;
        }
        if (state.convQuote) {
          state.convQuote = null;
          renderConvTools();
          return;
        }
        if (state.files.editing) { cancelFileEdit(); return; }
        if (state.files.preview) { state.files.preview = null; renderFiles(); return; }
        if ($("wbSide").classList.contains("side-open")) {
          $("wbSide").classList.remove("side-open");
        }
        return;
      }
      if (event.key === "?" && !event.metaKey && !event.ctrlKey &&
          !/INPUT|TEXTAREA|SELECT/.test((event.target.tagName || ""))) {
        event.preventDefault();
        openPrefs();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && (event.key === "k" || event.key === "K")) {
        event.preventDefault();
        $("wbSearch").focus();
        return;
      }
      if (event.key === "n" && !event.metaKey && !event.ctrlKey &&
          !/INPUT|TEXTAREA|SELECT/.test((event.target.tagName || ""))) {
        event.preventDefault(); openNew(); return;
      }
      const termTab = event.target && event.target.closest ?
        event.target.closest("[data-wb-term]") : null;
      if (termTab && (event.key === "Enter" || event.key === " ") &&
          !event.target.closest("[data-wb-term-close]")) {
        event.preventDefault();
        switchTerminal(termTab.getAttribute("data-wb-term"));
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing &&
          event.target && event.target.id === "wbNewPrompt") {
        event.preventDefault(); startSession(); return;
      }
      if (event.key === "Enter" && !event.isComposing && event.target &&
          event.target.id === "wbNewGroupTitle") {
        event.preventDefault(); createNewGroup(); return;
      }
      if (event.key === "Enter" && !event.isComposing && event.target &&
          event.target.id === "wbGroupTitle") {
        event.preventDefault(); saveGroupSettings(); return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing &&
          event.target && event.target.id === "wbDraft") {
        event.preventDefault(); sendFeedback();
      }
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing &&
          event.target && event.target.id === "wbEditDraft") {
        event.preventDefault();
        saveMessageEdit(event.target.getAttribute("data-wb-edit-id") || "");
      }
    });

    const draft = $("wbDraft");
    if (draft) {
      draft.addEventListener("input", function () {
        draft.style.height = "auto";
        draft.style.height = Math.min(140, Math.max(28, draft.scrollHeight)) + "px";
        updateSendVisibility();
      });
      draft.addEventListener("paste", function (event) {
        if (state.activeType !== "conv" || !state.conversation) return;
        const clip = event.clipboardData;
        if (!clip || !clip.items) return;
        const files = [];
        Array.prototype.forEach.call(clip.items, function (item) {
          if (item.kind !== "file") return;
          const file = item.getAsFile();
          if (!file) return;
          files.push(file.name ? file : new File([file], "pasted-image.png",
            { type: file.type || "image/png" }));
        });
        if (files.length) {
          event.preventDefault();
          handleConversationFiles(files);
        }
      });
    }
    const convSearch = $("wbConvSearch");
    if (convSearch) {
      convSearch.addEventListener("input", function () {
        state.convQuery = convSearch.value || "";
        applyConversationSearch(true);
      });
    }
    const convFileInput = $("wbConvFileInput");
    if (convFileInput) {
      convFileInput.addEventListener("change", function () {
        handleConversationFiles(convFileInput.files);
        convFileInput.value = "";
      });
    }
    const orchSelect = $("wbOrchRunSelect");
    if (orchSelect) {
      orchSelect.addEventListener("change", function () {
        state.orch.selectedId = orchSelect.value || "";
        showOrchNew(false);
        loadOrchSnapshot();
      });
    }
    const prefsView = $("wbPrefsDefaultView");
    if (prefsView) {
      prefsView.addEventListener("change", function () {
        applyDefaultView(prefsView.value);
      });
    }
    const teamImportFile = $("wbTeamImportFile");
    if (teamImportFile) {
      teamImportFile.addEventListener("change", function () {
        handleTeamImportFile(teamImportFile.files && teamImportFile.files[0]);
      });
    }
    const newGroupMembers = $("wbNewGroupMembers");
    if (newGroupMembers) {
      newGroupMembers.addEventListener("change", function (event) {
        if (state.newGroupKind !== "direct" || !event.target ||
            event.target.type !== "checkbox" || !event.target.checked) return;
        Array.prototype.forEach.call(
          newGroupMembers.querySelectorAll('input[type="checkbox"]'),
          function (box) {
            if (box !== event.target) box.checked = false;
          });
      });
    }
    const search = $("wbSearch");
    if (search) {
      search.addEventListener("input", function () {
        state.search = search.value || "";
        renderProjects();
        queueGlobalSearch();
      });
    }
    const filter = $("wbFileFilter");
    if (filter) {
      filter.addEventListener("input", function () {
        state.files.filter = filter.value || "";
        renderFiles();
      });
    }
    const fileEditor = $("wbFileEditor");
    if (fileEditor) {
      fileEditor.addEventListener("input", function () {
        if (!state.files.editing) return;
        state.files.draft = fileEditor.value;
        state.files.dirty = state.files.draft !== state.files.savedContent;
        syncFileEditorState(state.files.preview);
      });
    }
    let resizeTimer = null;
    let lastWidth = window.innerWidth;
    window.addEventListener("resize", function () {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(function () {
        if (lastWidth > 1020 && window.innerWidth <= 1020) state.filesOpen = false;
        lastWidth = window.innerWidth;
        layout();
        fitPty();
      }, 120);
    });
    document.addEventListener("input", function (event) {
      if (event.target.closest("#wbTeamModal")) renderTeamPreview();
    });
    document.addEventListener("change", function (event) {
      if (event.target.closest("#wbTeamModal")) renderTeamPreview();
    });

    window.addEventListener("keydown", function (event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
        event.preventDefault();
        if (window.innerWidth <= 720) $("wbSide").classList.toggle("side-open");
        else { state.filesOpen = !state.filesOpen; layout(); }
      }
    });
  }

  /* ------------------------------------------------------------------ boot */

  async function applyDeepLinks() {
    if (params.get("studio") === "team") await openTeamStudio();
    const create = params.get("new");
    if (create === "group" || create === "direct") {
      await openNewGroup();
      if (create === "direct") {
        state.newGroupKind = "direct";
        renderNewGroupKind();
      }
    }
    const dm = params.get("dm");
    if (dm) await openDirectWithAgent(dm);
    const messageId = params.get("msg");
    if (messageId && state.activeType === "conv" && state.activeConvId) {
      state.convFocusId = messageId;
      state.convFocusKey = "";
      state.lastChatKey = "";
      renderConversationChat();
    }
  }

  async function boot() {
    applyTheme(stored(THEME_KEY, "light"));
    applyPrefs();
    bind();
    if (params.get("demo") === "1") {
      await enterDemo();
      if (params.get("conv")) await openConversation(params.get("conv"));
      else setView(stored(DEFAULT_VIEW_KEY, "terminal"));
      await applyDeepLinks();
      startPolling();
      return;
    }
    if (SELFTEST) {
      state.selftestRuns = [fixtureRun(), fixtureParent()];
      state.selftestConversations = [fixtureConversation(), fixtureTeamConversation()];
      state.selftestConvMessages = fixtureConvMessages();
      state.selftestApprovals = fixtureApprovals();
      state.selftestArtifacts = [];
      state.selftestAgents = FIXTURE_OFFICE_AGENTS.slice();
      state.selftestConversationsNext = 1;
      state.split = true;
      state.openTabs = demoTabs();
    }
    if (params.get("conv")) {
      state.activeType = "conv";
      state.activeConvId = params.get("conv");
    }
    setView(stored(DEFAULT_VIEW_KEY, "terminal"));
    await loadAll(state.selectedId || "");
    if (state.runs.length && state.selectedId) await loadDetail();
    await applyDeepLinks();
    startPolling();
    layout();
  }

  window.AgentOfficeWorkbench = {
    state: state,
    reload: function () { return loadAll(); },
    select: openRun,
    setView: setView,
    toggleSplit: function () { state.split = !state.split; layout(); },
    layout: layout,
    typeTerminal: sendPtyInput,
    openFile: openFile,
    renderMarkdown: renderMarkdown,
    openNew: openNew,
    openTeamStudio: openTeamStudio,
    buildTeamExport: buildTeamExport,
    importTeamPayload: importTeamPayload,
    closeTab: closeTab,
    attachConversationFiles: handleConversationFiles,
    setConversationQuote: setConversationQuote,
    resolveConversationApproval: resolveConversationApproval,
    updateConversationFlags: updateConversationFlags
  };

  boot();
})();

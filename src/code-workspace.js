(function () {
  "use strict";

  const AO = window.AgentOffice;

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  function shortPath(value, limit) {
    const text = String(value || "");
    const max = limit || 58;
    return text.length > max ? "…" + text.slice(text.length - max + 1) : text;
  }

  function statusLabel(status, lang) {
    const zh = {
      starting: "启动中", queued: "排队", running: "执行中", waiting_approval: "待审核",
      failed: "失败", done: "已提交"
    };
    const en = {
      starting: "Starting", queued: "Queued", running: "Running", waiting_approval: "Review",
      failed: "Failed", done: "Committed"
    };
    return (lang === "en" ? en : zh)[status] || status || "—";
  }

  function diffRows(diff) {
    const raw = String(diff || "").split("\n");
    if (raw.length && raw[raw.length - 1] === "") raw.pop();
    const rows = [];
    let file = "", oldLine = 0, newLine = 0, inHunk = false;
    raw.slice(0, 3000).forEach(function (line) {
      let kind = "meta", side = "", number = 0;
      if (line.startsWith("diff --git ")) {
        const match = line.match(/ b\/(.+)$/);
        if (match) file = match[1];
        inHunk = false;
      } else if (line.startsWith("@@")) {
        const match = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
        if (match) {
          oldLine = parseInt(match[1], 10);
          newLine = parseInt(match[3], 10);
        }
        inHunk = true;
      } else if (inHunk) {
        if (line.charAt(0) === "+") {
          kind = "add"; side = "new"; number = newLine++;
        } else if (line.charAt(0) === "-") {
          kind = "del"; side = "old"; number = oldLine++;
        } else if (line.charAt(0) !== "\\") {
          kind = "context"; side = "new"; number = newLine;
          oldLine += 1;
          newLine += 1;
        }
      } else if (line.startsWith("--- ")) {
        const path = line.slice(4).split("\t")[0].trim();
        if (path !== "/dev/null" && !file) file = path.replace(/^a\//, "");
      } else if (line.startsWith("+++ ")) {
        const path = line.slice(4).split("\t")[0].trim();
        if (path !== "/dev/null") file = path.replace(/^b\//, "");
      }
      rows.push({ text: line, kind: kind, file: file, side: side, number: number });
    });
    return rows;
  }

  function commentBubble(comment) {
    return '<div class="code-comment" data-code-comment="' + esc(comment.id) + '">' +
      '<button type="button" class="code-comment-del" data-code-comment-delete="' +
      esc(comment.id) + '" aria-label="Delete comment">×</button>' +
      '<div class="code-comment-head">' + esc(comment.file) + ':' + esc(comment.line) +
      ' · ' + esc(comment.side === "old" ? "old" : "new") + '</div>' +
      '<div class="code-comment-body">' + esc(comment.body) + '</div></div>';
  }

  function diffHTML(diff, comments, draft) {
    const rows = diffRows(diff);
    if (!rows.some(function (row) { return row.text.trim(); })) {
      return '<div class="code-empty">No diff yet.</div>';
    }
    const grouped = {};
    (Array.isArray(comments) ? comments : []).forEach(function (comment) {
      const key = [comment.file, comment.side === "old" ? "old" : "new",
        Number(comment.line)].join("\u0000");
      (grouped[key] || (grouped[key] = [])).push(comment);
    });
    return '<div class="code-diff">' + rows.map(function (row) {
      const clickable = row.file && row.side && row.number > 0;
      const selected = clickable && draft && draft.file === row.file &&
        draft.side === row.side && draft.line === row.number;
      let html = '<div class="code-diff-line ' + row.kind +
        (clickable ? " clickable" : "") + (selected ? " selected" : "") + '"' +
        (clickable ? ' role="button" tabindex="0" data-code-diff-file="' + esc(row.file) +
          '" data-code-diff-line="' + row.number + '" data-code-diff-side="' + esc(row.side) + '"' : "") +
        '>' + esc(row.text || " ") + '</div>';
      if (clickable) {
        const key = [row.file, row.side, row.number].join("\u0000");
        (grouped[key] || []).forEach(function (comment) {
          html += commentBubble(comment);
        });
      }
      return html;
    }).join("") + '</div>';
  }

  function diffStats(diff) {
    const text = String(diff || "");
    const files = (text.match(/^diff --git /gm) || []).length;
    let add = 0, del = 0;
    text.split("\n").forEach(function (line) {
      if (line.charAt(0) === "+" && !line.startsWith("+++")) add += 1;
      if (line.charAt(0) === "-" && !line.startsWith("---")) del += 1;
    });
    return { files: files, add: add, del: del };
  }

  class CodeWorkspacePanel {
    constructor(renderer) {
      this.renderer = renderer;
      this.root = document.getElementById("codeRoot");
      this.workspaces = [];
      this.runs = [];
      this.selectedWorkspaceId = "";
      this.selectedRunId = "";
      this.detail = null;
      this.loading = false;
      this.busy = false;
      this.error = "";
      this.adding = false;
      this.context = null;
      this.lastFocus = null;
      this.pollTimer = null;
      this.providers = [];
      this.feedback = "";
      this.commentDraft = null;
      this.form = {
        prompt: "", agentCmd: "", testCommand: "", base: "", permission: "review",
        executor: "native", providerId: "nvidia"
      };
      this.bind();
    }

    t(zh, en) {
      return AO.lang === "en" ? en : zh;
    }

    bridge() {
      const ext = this.renderer && this.renderer.external;
      return String((ext && ext.bridgeUrl) || AO.BRIDGE_DEFAULT || "").replace(/\/+$/, "");
    }

    async api(path, options) {
      const res = await fetch(this.bridge() + path, Object.assign({
        cache: "no-store",
        headers: { "Content-Type": "application/json" }
      }, options || {}));
      let data = {};
      try { data = await res.json(); } catch (err) {}
      if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
      return data;
    }

    toast(text) {
      if (this.renderer && this.renderer.toast) this.renderer.toast(text);
    }

    bind() {
      const self = this;
      if (!this.root) return;
      this.root.addEventListener("click", function (event) {
        if (event.target.closest("[data-code-close]")) { self.close(); return; }
        const ws = event.target.closest("[data-code-workspace]");
        if (ws) {
          self.selectedWorkspaceId = ws.getAttribute("data-code-workspace");
          self.selectedRunId = "";
          self.detail = null;
          self.feedback = "";
          self.commentDraft = null;
          self.stopPoll();
          self.form.base = "";
          self.render();
          self.loadRuns();
          return;
        }
        if (event.target.closest("[data-code-add-workspace]")) {
          self.adding = true;
          self.selectedRunId = "";
          self.detail = null;
          self.feedback = "";
          self.commentDraft = null;
          self.stopPoll();
          self.render();
          return;
        }
        if (event.target.closest("[data-code-back]")) {
          self.selectedRunId = "";
          self.detail = null;
          self.feedback = "";
          self.commentDraft = null;
          self.stopPoll();
          self.render();
          return;
        }
        const deleteComment = event.target.closest("[data-code-comment-delete]");
        if (deleteComment) {
          self.deleteComment(deleteComment.getAttribute("data-code-comment-delete"));
          return;
        }
        if (event.target.closest("[data-code-comment-cancel]")) {
          self.commentDraft = null;
          self.renderMain();
          return;
        }
        const diffLine = event.target.closest("[data-code-diff-file]");
        if (diffLine) {
          self.selectDiffLine(diffLine);
          return;
        }
        const run = event.target.closest("[data-code-run]");
        if (run) {
          self.openRun(run.getAttribute("data-code-run"));
          return;
        }
        const action = event.target.closest("[data-code-action]");
        if (action) self.runAction(action.getAttribute("data-code-action"));
      });
      this.root.addEventListener("input", function (event) {
        const field = event.target && event.target.getAttribute("data-code-field");
        if (field && Object.prototype.hasOwnProperty.call(self.form, field)) {
          self.form[field] = event.target.value;
          return;
        }
        if (event.target && event.target.id === "codeFeedback") {
          self.feedback = event.target.value;
          return;
        }
        if (event.target && event.target.id === "codeCommentText" && self.commentDraft) {
          self.commentDraft.text = event.target.value;
        }
      });
      this.root.addEventListener("keydown", function (event) {
        if ((event.key === "Enter" || event.key === " ") &&
            event.target && event.target.matches("[data-code-diff-file]")) {
          event.preventDefault();
          self.selectDiffLine(event.target);
        }
      });
      this.root.addEventListener("change", function (event) {
        const field = event.target && event.target.getAttribute("data-code-field");
        if (field && Object.prototype.hasOwnProperty.call(self.form, field)) {
          self.form[field] = event.target.value;
          if (field === "executor") self.renderMain();
        }
      });
      this.root.addEventListener("submit", function (event) {
        const form = event.target;
        if (!form) return;
        if (form.id === "codeWorkspaceForm") {
          event.preventDefault();
          self.createWorkspace(form);
          return;
        }
        if (form.id === "codeRunForm") {
          event.preventDefault();
          self.createRun(form);
          return;
        }
        if (form.id === "codeCommentForm") {
          event.preventDefault();
          self.createComment(form);
        }
      });
      document.addEventListener("keydown", function (event) {
        if (event.key === "Escape" && self.root && !self.root.hidden) self.close();
      });
    }

    open(context) {
      if (!this.root) return;
      this.context = context && context.taskId ? context : null;
      this.lastFocus = document.activeElement;
      this.root.hidden = false;
      this.root.setAttribute("aria-hidden", "false");
      if (AO.syncAppInert) AO.syncAppInert();
      this.error = "";
      this.renderShell();
      this.load();
    }

    openTask(mission, task) {
      if (!mission || !task) return;
      const lines = [task.brief || task.title || "", task.acceptance ? "验收：" + task.acceptance : ""];
      this.form.prompt = lines.filter(Boolean).join("\n\n");
      this.form.base = "";
      this.selectedRunId = "";
      this.detail = null;
      this.adding = false;
      this.open({ missionId: mission.id, taskId: task.id,
        title: task.title || "", missionTitle: mission.title || "" });
    }

    close() {
      if (!this.root) return;
      this.stopPoll();
      this.feedback = "";
      this.commentDraft = null;
      this.root.hidden = true;
      this.root.innerHTML = "";
      this.root.setAttribute("aria-hidden", "true");
      if (AO.syncAppInert) AO.syncAppInert();
      if (this.lastFocus && this.lastFocus.isConnected) {
        try { this.lastFocus.focus({ preventScroll: true }); } catch (err) {}
      }
      this.lastFocus = null;
    }

    selectedWorkspace() {
      return this.workspaces.find(function (row) {
        return row.id === this.selectedWorkspaceId;
      }, this) || null;
    }

    nativeProviders() {
      const ids = ["nvidia", "deepseek", "openai", "kimi", "qwen",
        "doubao", "ollama", "workbuddy"];
      return this.providers.filter(function (item) {
        return (item.configured || item.detected || item.localReady) &&
          ids.indexOf(item.id) >= 0;
      });
    }

    renderShell() {
      this.root.innerHTML =
        '<div class="code-backdrop" data-code-close></div>' +
        '<section class="code-window" role="dialog" aria-modal="true" aria-labelledby="codeTitle">' +
        '<header class="code-head"><div><span class="code-eyebrow">CODE WORKSPACE · GIT WORKTREE</span>' +
        '<h2 id="codeTitle">' + esc(this.t("代码工作区", "Code Workspace")) + '</h2>' +
        '<p>' + esc(this.t("在独立 worktree 中运行编码 Agent，审阅 diff 与测试，再决定提交、推送和开 PR。",
          "Run a coding agent in an isolated worktree, review the diff and tests, then commit, push or open a PR.")) +
        '</p></div><button type="button" class="code-close" data-code-close aria-label="' +
        esc(this.t("关闭", "Close")) + '">×</button></header>' +
        '<div class="code-body"><aside class="code-side">' +
        '<div class="code-side-head"><span>' + esc(this.t("仓库", "REPOSITORIES")) + '</span>' +
        '<button type="button" class="code-new" data-code-add-workspace>+ ' +
        esc(this.t("添加", "Add")) + '</button></div>' +
        '<div class="code-workspace-list" id="codeWorkspaceList"></div>' +
        '<div class="code-side-foot">' + esc(this.t("所有命令只在本机运行", "Everything runs on this machine")) + '</div>' +
        '</aside><main class="code-main" id="codeMain"></main></div></section>';
    }

    async load() {
      this.loading = true;
      this.error = "";
      this.render();
      try {
        const data = await this.api("/code/workspaces");
        this.workspaces = data.workspaces || [];
        try {
          const providers = await this.api("/providers");
          this.providers = providers.providers || [];
          const ready = this.nativeProviders();
          if (ready.length && !ready.some((item) => item.id === this.form.providerId)) {
            this.form.providerId = ready[0].id;
          }
        } catch (err) {}
        if (this.selectedWorkspaceId && !this.workspaces.some((row) =>
          row.id === this.selectedWorkspaceId)) {
          this.selectedWorkspaceId = "";
        }
        if (!this.selectedWorkspaceId && this.workspaces.length) {
          this.selectedWorkspaceId = this.workspaces[0].id;
        }
        if (this.selectedWorkspaceId) await this.loadRuns();
      } catch (err) {
        this.error = err.message || String(err);
      } finally {
        this.loading = false;
        this.render();
      }
    }

    async loadRuns() {
      if (!this.selectedWorkspaceId) {
        this.runs = [];
        return;
      }
      try {
        const data = await this.api("/code/runs?workspaceId=" +
          encodeURIComponent(this.selectedWorkspaceId));
        this.runs = data.runs || [];
        if (this.selectedRunId) {
          const row = this.runs.find(function (item) {
            return item.id === this.selectedRunId;
          });
          if (row && !this.detail) this.detail = row;
          if (row && this.detail) {
            Object.keys(row).forEach(function (key) { this.detail[key] = row[key]; }, this);
          }
        }
        if (!this.selectedRunId) this.renderMain();
      } catch (err) {
        this.error = err.message || String(err);
        this.renderMain();
      }
    }

    async openRun(runId) {
      this.selectedRunId = runId;
      this.stopPoll();
      this.error = "";
      this.detail = null;
      this.feedback = "";
      this.commentDraft = null;
      this.renderMain();
      await this.refreshRun();
    }

    async refreshRun() {
      if (!this.selectedRunId) return;
      try {
        const data = await this.api("/code/runs/" + encodeURIComponent(this.selectedRunId));
        this.detail = data.run || null;
        this.renderMain();
        if (this.detail && ["starting", "queued", "running"].indexOf(this.detail.status) >= 0) {
          this.startPoll();
        } else {
          this.stopPoll();
        }
      } catch (err) {
        this.error = err.message || String(err);
        this.renderMain();
      }
    }

    startPoll() {
      if (this.pollTimer) return;
      const self = this;
      this.pollTimer = window.setTimeout(function () {
        self.pollTimer = null;
        self.refreshRun();
      }, 1600);
    }

    stopPoll() {
      if (this.pollTimer) {
        window.clearTimeout(this.pollTimer);
        this.pollTimer = null;
      }
    }

    render() {
      const list = this.root && this.root.querySelector("#codeWorkspaceList");
      if (!list) return;
      if (!this.workspaces.length) {
        list.innerHTML = '<div class="code-side-empty">' +
          esc(this.t("还没有仓库。添加一个本地 Git 仓库开始。", "No repository yet. Add a local Git repo to start.")) +
          "</div>";
      } else {
        list.innerHTML = this.workspaces.map((workspace) => {
          const active = workspace.id === this.selectedWorkspaceId ? " active" : "";
          return '<button type="button" class="code-ws' + active + '" data-code-workspace="' +
            esc(workspace.id) + '"><b>' + esc(workspace.name) + '</b><span>' +
            esc(shortPath(workspace.path, 42)) + '</span><em>' +
            Number(workspace.runCount || 0) + " runs</em></button>";
        }).join("");
      }
      this.renderMain();
    }

    renderMain() {
      const main = this.root && this.root.querySelector("#codeMain");
      if (!main) return;
      if (this.loading) {
        main.innerHTML = '<div class="code-loading">' + esc(this.t("加载中…", "Loading…")) + "</div>";
        return;
      }
      if (this.error) {
        main.innerHTML = '<div class="code-error"><b>' +
          esc(this.t("代码工作区错误", "Code workspace error")) + '</b><p>' +
          esc(this.error) + "</p></div>";
        return;
      }
      if (!this.workspaces.length || this.adding) {
        main.innerHTML = this.workspaceFormHTML();
        return;
      }
      if (this.selectedRunId) {
        main.innerHTML = this.runDetailHTML();
        return;
      }
      main.innerHTML = this.workspaceMainHTML();
    }

    workspaceFormHTML() {
      return '<div class="code-panel code-add-panel"><div class="code-panel-kicker">ADD REPOSITORY</div>' +
        '<h3>' + esc(this.t("登记一个本地仓库", "Register a local repository")) + '</h3>' +
        '<p>' + esc(this.t("只接受本机绝对路径的 Git 仓库。运行会创建独立 worktree，不改动当前工作区。",
          "Use an absolute path to a local Git repository. Runs create an isolated worktree and never edit your current checkout.")) + '</p>' +
        '<form id="codeWorkspaceForm" class="code-form">' +
        '<label><span>' + esc(this.t("仓库路径", "Repository path")) + '</span>' +
        '<input name="path" type="text" autocomplete="off" placeholder="/Users/you/project" required /></label>' +
        '<label><span>' + esc(this.t("显示名称（可选）", "Display name (optional)")) + '</span>' +
        '<input name="name" type="text" autocomplete="off" placeholder="My project" /></label>' +
        '<div class="code-form-actions"><button type="submit" class="code-primary">' +
        esc(this.t("添加仓库", "Add repository")) + '</button>' +
        (this.workspaces.length ? '<button type="button" class="code-ghost" data-code-back>' +
          esc(this.t("返回", "Back")) + '</button>' : "") + '</div></form></div>';
    }

    workspaceMainHTML() {
      const workspace = this.selectedWorkspace();
      if (!workspace) return "";
      return '<div class="code-workspace-head"><div><span class="code-panel-kicker">REPOSITORY</span>' +
        '<h3>' + esc(workspace.name) + '</h3><p class="code-path">' + esc(workspace.path) + '</p>' +
        (this.context ? '<span class="code-context">' + esc(this.t("任务", "Task")) + ' · ' +
          esc(this.context.missionTitle ? this.context.missionTitle + " · " + (this.context.title || this.context.taskId) : (this.context.title || this.context.taskId)) + '</span>' : "") + '</div>' +
        '<div class="code-repo-meta"><span>' + esc(this.t("默认分支", "Base")) + ' <b>' +
        esc(workspace.base) + '</b></span><span>remote <b>' + esc(workspace.remote) + '</b></span></div></div>' +
        '<div class="code-grid"><section class="code-panel">' +
        '<div class="code-panel-kicker">NEW RUN</div><h3>' +
        esc(this.t("在 worktree 中启动 Agent", "Start an agent in a worktree")) + '</h3>' +
        '<p class="code-hint">' + esc(this.t(
          "命令通过 $AGENT_OFFICE_PROMPT 读取任务描述。示例：claude -p \"$AGENT_OFFICE_PROMPT\"",
          "The command receives the prompt in $AGENT_OFFICE_PROMPT. Example: claude -p \"$AGENT_OFFICE_PROMPT\"")) + '</p>' +
        '<form id="codeRunForm" class="code-form">' +
        '<label><span>' + esc(this.t("任务描述", "Prompt")) + '</span>' +
        '<textarea name="prompt" rows="4" data-code-field="prompt" placeholder="' +
        esc(this.t("例如：修复登录页在移动端的横向溢出，并补一个回归测试。",
          "e.g. Fix the mobile horizontal overflow on the login page and add a regression test.")) + '">' +
        esc(this.form.prompt) + '</textarea></label>' +
        '<label><span>' + esc(this.t("执行方式", "Executor")) + '</span>' +
        '<select name="executor" data-code-field="executor">' +
        '<option value="native"' + (this.form.executor !== "cli" ? " selected" : "") + '>' +
        esc(this.t("内置模型（无需安装 CLI）", "Built-in model (no CLI install)")) + '</option>' +
        '<option value="cli"' + (this.form.executor === "cli" ? " selected" : "") + '>' +
        esc(this.t("自定义 Agent CLI", "Custom agent CLI")) + '</option></select></label>' +
        (this.form.executor === "cli" ?
          '<label><span>' + esc(this.t("Agent 命令", "Agent command")) + '</span>' +
          '<input name="agentCmd" type="text" data-code-field="agentCmd" placeholder="claude -p &quot;$AGENT_OFFICE_PROMPT&quot;" value="' +
          esc(this.form.agentCmd) + '" required /></label>' :
          '<label><span>' + esc(this.t("模型服务", "Model provider")) + '</span>' +
          '<select name="providerId" data-code-field="providerId">' +
          (this.nativeProviders().length ? this.nativeProviders().map((item) => {
            return '<option value="' + esc(item.id) + '"' +
              (item.id === this.form.providerId || (!this.form.providerId && item.default) ? " selected" : "") +
              '>' + esc(item.name || item.id) + '</option>';
          }).join("") : '<option value="nvidia">NVIDIA NIM</option>') +
          '</select></label>') +
        '<div class="code-form-row"><label><span>' + esc(this.t("测试命令（可选）", "Test command (optional)")) + '</span>' +
        '<input name="testCommand" type="text" data-code-field="testCommand" placeholder="python3 -m unittest" value="' +
        esc(this.form.testCommand) + '" /></label>' +
        '<label><span>' + esc(this.t("基线", "Base")) + '</span>' +
        '<input name="base" type="text" data-code-field="base" placeholder="HEAD" value="' +
        esc(this.form.base || workspace.base) + '" /></label></div>' +
        '<label><span>' + esc(this.t("提交权限", "Commit policy")) + '</span>' +
        '<select name="permission" data-code-field="permission">' +
        '<option value="review"' + (this.form.permission !== "auto" ? " selected" : "") + '>' +
        esc(this.t("审核后提交", "Review before commit")) + '</option>' +
        '<option value="auto"' + (this.form.permission === "auto" ? " selected" : "") + '>' +
        esc(this.t("门禁通过后自动提交", "Auto-commit when gates pass")) + '</option></select></label>' +
        '<div class="code-form-actions"><button type="submit" class="code-primary">' +
        esc(this.t("启动运行", "Start run")) + '</button></div></form></section>' +
        '<section class="code-panel"><div class="code-panel-kicker">RUNS</div><h3>' +
        esc(this.t("最近运行", "Recent runs")) + '</h3>' +
        (this.runs.length ? '<div class="code-run-list">' + this.runs.map((run) =>
          '<button type="button" class="code-run-row" data-code-run="' + esc(run.id) + '">' +
          '<span class="code-status ' + esc(run.status) + '">' + esc(statusLabel(run.status, AO.lang)) + '</span>' +
          '<b>' + esc((run.prompt || run.branch || run.id).slice(0, 90)) + '</b>' +
          '<em>' + esc(run.branch || "") +
          ((Array.isArray(run.reviewComments) && run.reviewComments.length) ?
            ' · ' + run.reviewComments.length + ' ' + esc(this.t("条评论", "comments")) : "") +
          '</em></button>').join("") + '</div>' :
          '<div class="code-empty">' + esc(this.t("还没有运行。", "No runs yet.")) + '</div>') +
        '</section></div>';
    }

    runDetailHTML() {
      const run = this.detail;
      if (!run) return '<div class="code-loading">' + esc(this.t("加载运行…", "Loading run…")) + "</div>";
      const stats = diffStats(run.diff);
      const comments = Array.isArray(run.reviewComments) ? run.reviewComments : [];
      const active = ["starting", "queued", "running"].indexOf(run.status) >= 0;
      const actions = [];
      if (active) actions.push('<button type="button" class="code-danger" data-code-action="stop">' +
        esc(this.t("停止", "Stop")) + '</button>');
      if (run.status === "waiting_approval") actions.push(
        '<button type="button" class="code-primary" data-code-action="commit">' +
        esc(this.t("审核通过并提交", "Approve & commit")) + '</button>');
      if (run.status === "waiting_approval" || run.status === "failed") actions.push(
        '<button type="button" class="code-ghost" data-code-action="continue">' +
        esc(this.t("带反馈继续", "Continue with feedback")) + '</button>');
      if (run.committedAt && !run.pushedAt) actions.push(
        '<button type="button" class="code-primary" data-code-action="push">' +
        esc(this.t("推送分支", "Push branch")) + '</button>');
      if (run.pushedAt && !run.prUrl) actions.push(
        '<button type="button" class="code-primary" data-code-action="pr">' +
        esc(this.t("创建 PR（gh）", "Open PR (gh)")) + '</button>');
      actions.push('<button type="button" class="code-ghost" data-code-action="refresh">' +
        esc(this.t("刷新", "Refresh")) + '</button>');
      return '<div class="code-detail-head"><button type="button" class="code-back" data-code-back>← ' +
        esc(this.t("返回", "Back")) + '</button><div><span class="code-panel-kicker">RUN · ' +
        esc(run.id) + '</span><h3>' + esc((run.prompt || run.branch || "").slice(0, 180)) + '</h3>' +
        '<p class="code-path">' + esc(run.branch) + ' · ' + esc(shortPath(run.worktree, 76)) + '</p></div>' +
        '<span class="code-status ' + esc(run.status) + '">' + esc(statusLabel(run.status, AO.lang)) + '</span></div>' +
        '<div class="code-detail-meta"><span>' + esc(this.t("基线", "Base")) + ' <code>' +
        esc((run.baseCommit || "").slice(0, 12)) + '</code></span><span>' + esc(this.t("权限", "Policy")) +
        ' <b>' + esc(run.permission === "auto" ? this.t("自动提交", "Auto-commit") :
          this.t("审核后提交", "Review")) + '</b></span><span>' + esc(this.t("变更", "Changes")) +
        ' <b>' + stats.files + '</b> files <b class="code-add">+' + stats.add + '</b> / <b class="code-del">−' +
        stats.del + '</b></span><span>' + esc(this.t("行内评论", "Inline comments")) + ' <b>' +
        comments.length + '</b></span></div>' +
        (run.failReason ? '<div class="code-alert fail"><b>' + esc(this.t("失败", "Failed")) +
          '</b> ' + esc(run.failReason) + '</div>' : "") +
        (run.reviewReason ? '<div class="code-alert review"><b>' + esc(this.t("需要人工复核", "Needs review")) +
          '</b> ' + esc(run.reviewReason) + '</div>' : "") +
        (run.autoError ? '<div class="code-alert review"><b>auto</b> ' + esc(run.autoError) + '</div>' : "") +
        ((run.status === "waiting_approval" || run.status === "failed") ?
          '<label class="code-feedback"><span>' + esc(this.t("审阅反馈", "Review feedback")) +
          (comments.length ? ' · ' + comments.length + ' ' + esc(this.t("条行内评论会一起带入",
            "inline comments included")) : "") +
          '</span><textarea id="codeFeedback" rows="2" placeholder="' +
          esc(this.t("例如：保留现有 API，补一个边界测试，再继续。",
            "e.g. keep the API, add an edge-case test and continue.")) + '">' +
          esc(this.feedback) + '</textarea></label>' : "") +
        '<div class="code-actions">' + actions.join("") + '</div>' +
        '<div class="code-detail-grid"><section class="code-panel"><div class="code-panel-kicker">DIFF</div>' +
        '<p class="code-diff-hint">' + esc(this.t("点任意新增/删除/上下文行添加行内评论；继续时会自动带入。",
          "Click any added, deleted or context line to comment; comments are included when you continue.")) + '</p>' +
        diffHTML(run.diff, comments, this.commentDraft) + this.commentFormHTML() +
        '</section><section class="code-panel code-side-detail">' +
        (run.logTail ? '<div class="code-panel-kicker">LIVE OUTPUT</div><pre class="code-output code-live">' +
          esc(String(run.logTail).slice(0, 24000)) + '</pre>' :
          (active ? '<div class="code-panel-kicker">LIVE OUTPUT</div><div class="code-empty">' +
            esc(this.t("等待 Agent 输出…", "Waiting for agent output…")) + '</div>' : "")) +
        '<div class="code-panel-kicker">COMMAND</div><code class="code-command">' + esc(run.agentCmd) + '</code>' +
        (run.testCommand ? '<div class="code-panel-kicker">TEST</div><code class="code-command">' +
          esc(run.testCommand) + '</code>' : "") +
        (run.testOutput ? '<div class="code-panel-kicker">TEST OUTPUT</div><pre class="code-output">' +
          esc(String(run.testOutput).slice(0, 20000)) + '</pre>' : "") +
        (run.agentOutput ? '<div class="code-panel-kicker">AGENT OUTPUT</div><pre class="code-output">' +
          esc(String(run.agentOutput).slice(0, 24000)) + '</pre>' : "") +
        (run.prUrl ? '<div class="code-panel-kicker">PULL REQUEST</div><a class="code-pr" href="' +
          esc(run.prUrl) + '" target="_blank" rel="noopener">' + esc(run.prUrl) + '</a>' : "") +
        '</section></div>';
    }

    commentFormHTML() {
      const draft = this.commentDraft;
      if (!draft) return "";
      return '<form id="codeCommentForm" class="code-comment-form">' +
        '<div class="code-comment-form-head">' + esc(this.t("行内评论", "Inline comment")) +
        ' · ' + esc(draft.file) + ':' + draft.line + ' (' + esc(draft.side) + ')</div>' +
        '<textarea name="body" id="codeCommentText" rows="2" maxlength="2000" required placeholder="' +
        esc(this.t("这条行具体要改什么？", "What should change on this line?")) + '">' +
        esc(draft.text || "") + '</textarea>' +
        '<div class="code-comment-form-actions"><button type="submit" class="code-primary">' +
        esc(this.t("保存评论", "Add comment")) + '</button>' +
        '<button type="button" class="code-ghost" data-code-comment-cancel>' +
        esc(this.t("取消", "Cancel")) + '</button></div></form>';
    }

    selectDiffLine(node) {
      if (!node) return;
      const main = this.root.querySelector("#codeMain");
      const scrollTop = main ? main.scrollTop : 0;
      this.commentDraft = {
        file: node.getAttribute("data-code-diff-file") || "",
        line: Number(node.getAttribute("data-code-diff-line") || 0),
        side: node.getAttribute("data-code-diff-side") === "old" ? "old" : "new",
        text: ""
      };
      this.renderMain();
      if (main) main.scrollTop = scrollTop;
      const input = this.root.querySelector("#codeCommentText");
      if (input) {
        try { input.focus({ preventScroll: true }); } catch (err) { input.focus(); }
      }
    }

    async createComment(form) {
      if (this.busy || !this.selectedRunId || !this.commentDraft) return;
      const body = form.elements.body.value.trim();
      if (!body) return;
      const draft = this.commentDraft;
      const main = this.root.querySelector("#codeMain");
      const scrollTop = main ? main.scrollTop : 0;
      this.busy = true;
      try {
        const data = await this.api("/code/runs/" +
          encodeURIComponent(this.selectedRunId) + "/comments", {
          method: "POST",
          body: JSON.stringify({
            file: draft.file, line: draft.line, side: draft.side, body: body
          })
        });
        this.detail = data.run || this.detail;
        this.commentDraft = null;
        this.renderMain();
        if (main) main.scrollTop = scrollTop;
        this.toast(this.t("评论已保存", "Comment saved"));
      } catch (err) {
        this.toast(err.message || String(err));
      } finally {
        this.busy = false;
      }
    }

    async deleteComment(commentId) {
      if (this.busy || !this.selectedRunId || !commentId) return;
      this.busy = true;
      try {
        const data = await this.api("/code/runs/" +
          encodeURIComponent(this.selectedRunId) + "/comments/" +
          encodeURIComponent(commentId), { method: "DELETE" });
        this.detail = data.run || this.detail;
        this.renderMain();
        this.toast(this.t("评论已删除", "Comment deleted"));
      } catch (err) {
        this.toast(err.message || String(err));
      } finally {
        this.busy = false;
      }
    }

    async createWorkspace(form) {
      if (this.busy) return;
      this.busy = true;
      try {
        const body = {
          path: form.elements.path.value.trim(),
          name: form.elements.name.value.trim()
        };
        const data = await this.api("/code/workspaces", {
          method: "POST", body: JSON.stringify(body)
        });
        this.adding = false;
        this.selectedWorkspaceId = data.workspace.id;
        await this.load();
        this.toast(this.t("仓库已添加", "Repository added"));
      } catch (err) {
        this.toast(err.message || String(err));
      } finally {
        this.busy = false;
      }
    }

    async createRun(form) {
      if (this.busy || !this.selectedWorkspaceId) return;
      this.busy = true;
      try {
        const body = {
          workspaceId: this.selectedWorkspaceId,
          prompt: form.elements.prompt.value.trim(),
          executor: form.elements.executor.value,
          agentCmd: form.elements.agentCmd ? form.elements.agentCmd.value.trim() : "",
          testCommand: form.elements.testCommand.value.trim(),
          base: form.elements.base.value.trim(),
          permission: form.elements.permission.value,
          missionId: this.context ? this.context.missionId : "",
          taskId: this.context ? this.context.taskId : ""
        };
        const provider = form.elements.providerId;
        if (provider) body.providerId = provider.value;
        const data = await this.api("/code/runs", {
          method: "POST", body: JSON.stringify(body)
        });
        this.form = { prompt: "", agentCmd: "", testCommand: "", base: "",
          permission: "review", executor: "native", providerId: "nvidia" };
        await this.loadRuns();
        this.openRun(data.run.id);
        this.toast(this.t("运行已启动", "Run started"));
      } catch (err) {
        this.toast(err.message || String(err));
      } finally {
        this.busy = false;
      }
    }

    async runAction(action) {
      if (this.busy || !this.selectedRunId) return;
      if (action === "refresh") {
        await this.refreshRun();
        return;
      }
      this.busy = true;
      try {
        let body = {};
        if (action === "continue") {
          const feedback = this.root.querySelector("#codeFeedback");
          body = { feedback: (feedback ? feedback.value : this.feedback || "").trim() };
        }
        if (action === "push") {
          const workspace = this.selectedWorkspace();
          body = { remote: (workspace && workspace.remote) || "origin" };
        }
        if (action === "pr") {
          body = { title: (this.detail && this.detail.prompt || "").slice(0, 120) };
        }
        const result = await this.api("/code/runs/" + encodeURIComponent(this.selectedRunId) + "/" + action, {
          method: "POST", body: JSON.stringify(body)
        });
        if (action === "continue" && result.run) {
          this.selectedRunId = result.run.id;
          this.detail = result.run;
          this.feedback = "";
          this.commentDraft = null;
          await this.loadRuns();
          await this.refreshRun();
          this.toast(this.t("已从 checkpoint 继续", "Continued from checkpoint"));
          return;
        }
        await this.refreshRun();
        await this.loadRuns();
        if (this.context && this.renderer && this.renderer.missions &&
            this.renderer.missions.refreshOverview) {
          try { await this.renderer.missions.refreshOverview(); } catch (err) {}
        }
        this.toast(this.t("操作完成", "Done"));
      } catch (err) {
        this.toast(err.message || String(err));
      } finally {
        this.busy = false;
      }
    }
  }

  AO.CodeWorkspacePanel = CodeWorkspacePanel;
})();

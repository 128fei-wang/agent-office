(function () {
  "use strict";

  const AO = window.AgentOffice;
  const state = { online: null, file: false, checkedAt: 0 };

  function tr(zh, en) {
    return AO.lang === "en" ? en : zh;
  }

  function renderer() {
    const app = window.AgentOfficeApp;
    return app && app.renderer ? app.renderer : null;
  }

  function bridgeUrl() {
    const view = renderer();
    const ext = view && view.external;
    return String((ext && ext.bridgeUrl) || AO.BRIDGE_DEFAULT || "http://127.0.0.1:8787")
      .replace(/\/+$/, "");
  }

  function startCommand() {
    if (location.protocol === "file:") {
      let dir = "";
      try {
        dir = decodeURIComponent(location.pathname || "").replace(/\/index\.html?$/i, "");
      } catch (err) {}
      return dir ? 'cd "' + dir + '" && ./start.sh' : "./start.sh";
    }
    return "cd agent-office && ./start.sh";
  }

  function toast(text) {
    const view = renderer();
    if (view && typeof view.toast === "function") view.toast(text);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (err) {}
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      return ok;
    } catch (err) {
      return false;
    }
  }

  async function copyStart() {
    const ok = await copyText(startCommand());
    toast(ok
      ? tr("启动命令已复制，粘贴到终端运行", "Start command copied; paste it into a terminal")
      : startCommand());
    return ok;
  }

  function updateChip() {
    const chip = document.getElementById("bridgeStatusChip");
    if (!chip) return;
    if (state.online) {
      chip.hidden = true;
      return;
    }
    chip.hidden = false;
    chip.classList.toggle("file", state.file);
    const label = state.file
      ? tr("本地文件 · 仅演示", "Local file · demo only")
      : tr("Bridge 未连接", "Bridge offline");
    chip.innerHTML = '<i></i>' + label;
    chip.title = tr("真实 AI 需要先启动本机 bridge；点击查看启动方法",
                    "Real AI needs the local bridge; click for startup steps");
  }

  async function checkBridge(force) {
    if (!force && state.checkedAt && Date.now() - state.checkedAt < 4000) {
      return state.online;
    }
    state.checkedAt = Date.now();
    if (location.protocol === "file:") {
      state.file = true;
      state.online = false;
      updateChip();
      return false;
    }
    state.file = false;
    const view = renderer();
    const ext = view && view.external;
    if (ext && ext.bridgeOnline) {
      state.online = true;
      updateChip();
      return true;
    }
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(function () { controller.abort(); }, 1800);
      const response = await fetch(bridgeUrl() + "/health", {
        cache: "no-store", signal: controller.signal
      });
      window.clearTimeout(timer);
      state.online = !!response.ok;
    } catch (err) {
      state.online = false;
    }
    updateChip();
    return state.online;
  }

  function setDemo(on) {
    if (AO.DemoMode && AO.DemoMode.enabled !== !!on) {
      AO.DemoMode.setEnabled(!!on, { silent: true });
    }
  }

  async function sampleTask(text) {
    const message = String(text || "").trim() ||
      tr("帮我调研一下竞品", "Research our competitors");
    setDemo(true);
    await new Promise(function (resolve) { window.setTimeout(resolve, 260); });
    const input = document.getElementById("bossTaskInput");
    const send = document.getElementById("bossTaskSend");
    if (!input || !send) {
      toast(tr("没有找到任务输入框，请刷新页面", "Task input not found; reload the page"));
      return false;
    }
    try {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(input, message);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      send.click();
      toast(tr("示例任务已派出 · 看右下角任务和 LIVE FEED",
               "Sample task sent · watch the board and LIVE FEED"));
      input.focus();
      return true;
    } catch (err) {
      toast(tr("示例任务发送失败，请重试", "Could not send the sample task; try again"));
      return false;
    }
  }

  async function readyProvider() {
    const view = renderer();
    const ext = view && view.external;
    if (!ext) return null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!ext.bridgeOnline || !(ext.providers || []).length) {
        try { await ext.refresh(); } catch (err) {}
      }
      const providers = ext.providers || [];
      const readyDefault = providers.find(function (item) {
        return item.default && (item.configured || item.detected || item.localReady);
      });
      const detected = providers.find(function (item) { return item.detected; });
      const configured = providers.find(function (item) { return item.configured; });
      const localReady = providers.find(function (item) { return item.localReady; });
      const ready = readyDefault || detected || configured || localReady;
      if (ready) return ready;
      await new Promise(function (resolve) { window.setTimeout(resolve, 350); });
    }
    return null;
  }

  async function useLocalAI() {
    const view = renderer();
    const ext = view && view.external;
    if (!ext) return false;
    const online = await checkBridge(true);
    if (!online) {
      toast(tr("本机 bridge 未启动：真实 AI 需要先运行 ./start.sh",
               "Local bridge is not running: start ./start.sh for real AI"));
      if (AO.aiSetup) AO.aiSetup.open();
      return false;
    }
    const provider = await readyProvider();
    const existing = (ext.agents || []).find(function (agent) {
      return agent && (agent.provider || agent.managed);
    });
    if (!provider && !existing) {
      toast(tr("还没有可用模型：接一个 API Key，或先用演示",
               "No model is ready: connect an API key, or use the demo"));
      if (AO.aiSetup) AO.aiSetup.open();
      return false;
    }
    if (provider && typeof ext.connectProvider === "function") {
      await ext.connectProvider(provider.id);
    }
    try { await ext.refresh(); } catch (err) {}
    setDemo(false);
    await new Promise(function (resolve) { window.setTimeout(resolve, 260); });
    if (view && view.missions) {
      try {
        await view.missions.open();
        view.missions.openForm("mission");
      } catch (err) {}
    }
    return true;
  }

  function bindChip() {
    const chip = document.getElementById("bridgeStatusChip");
    if (!chip || chip.dataset.bound === "1") return;
    chip.dataset.bound = "1";
    chip.addEventListener("click", function () {
      if (AO.aiSetup) AO.aiSetup.open();
      else if (renderer() && renderer().features) renderer().features.guide.open();
    });
  }

  AO.Onboarding = {
    state: state,
    startCommand: startCommand,
    copyStart: copyStart,
    checkBridge: checkBridge,
    sampleTask: sampleTask,
    useLocalAI: useLocalAI,
    readyProvider: readyProvider,
    updateChip: updateChip
  };

  window.addEventListener("load", function () {
    bindChip();
    checkBridge(true);
    window.setTimeout(function () { bindChip(); checkBridge(true); }, 1200);
    window.setInterval(function () { checkBridge(true); }, 10000);
  });
})();

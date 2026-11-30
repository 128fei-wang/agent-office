(function () {
  "use strict";

  const AO = (window.AgentOffice = window.AgentOffice || {});
  let toastTimer = 0;

  function toast(text) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () { el.classList.remove("show"); }, 3200);
  }

  function bridge() {
    try {
      return String(localStorage.getItem("agent-office.bridge-url") ||
        AO.BRIDGE_DEFAULT || "http://127.0.0.1:8787").replace(/\/+$/, "");
    } catch (err) {
      return String(AO.BRIDGE_DEFAULT || "http://127.0.0.1:8787").replace(/\/+$/, "");
    }
  }

  function loadingPage(win) {
    try {
      win.document.open();
      win.document.write("<!doctype html><html><head><meta charset=\"utf-8\"><title>正在启动电商运营系统…</title>" +
        "<style>html,body{margin:0;height:100%;background:#071018;color:#b9e3e6;" +
        "font:14px/1.7 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;display:grid;place-items:center}" +
        "main{text-align:center}i{display:block;width:34px;height:34px;margin:0 auto 16px;border:1px solid #1f4b50;" +
        "border-top-color:#55d6c2;border-radius:50%;animation:s 1s linear infinite}" +
        "b{display:block;color:#eaffff;font-size:16px;letter-spacing:.5px}" +
        "span{display:block;margin-top:6px;color:#6f9aa5;font-size:12px}" +
        "@keyframes s{to{transform:rotate(360deg)}}</style></head><body><main><i></i>" +
        "<b>正在启动电商运营系统</b><span>首次启动需要约 1–3 秒，请保持窗口打开。</span></main></body></html>");
      win.document.close();
    } catch (err) {}
  }

  async function open() {
    // Open synchronously before the fetch so popup blockers keep the gesture.
    const win = window.open("", "_blank");
    if (!win) {
      toast("浏览器拦截了新窗口，请允许弹窗后重试");
      return;
    }
    try { win.opener = null; } catch (err) {}
    loadingPage(win);
    try {
      const res = await fetch(bridge() + "/shop-ops/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}"
      });
      let data = {};
      try { data = await res.json(); } catch (err) {}
      if (!res.ok || !data.ok || !data.url) {
        throw new Error(data.error || ("bridge " + res.status));
      }
      win.location.replace(data.url);
      toast("电商运营系统已启动");
    } catch (err) {
      try { win.close(); } catch (closeErr) {}
      toast("电商系统启动失败：" + (err && err.message ? err.message : err));
    }
  }

  AO.ShopOps = { open: open, bridge: bridge };

  document.addEventListener("click", function (event) {
    const el = event.target.closest("[data-shop-ops]");
    if (!el) return;
    event.preventDefault();
    if (el.dataset.busy) return;
    el.dataset.busy = "1";
    Promise.resolve(open()).finally(function () { delete el.dataset.busy; });
  });
})();

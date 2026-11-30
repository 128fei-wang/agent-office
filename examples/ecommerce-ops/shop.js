(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const initialTab = new URLSearchParams(location.search).get("tab") || "";
  const VALID_TABS = ["dashboard", "selection", "detail", "content", "campaigns", "review", "ops"];
  const S = {
    data: null,
    tab: VALID_TABS.indexOf(initialTab) >= 0 ? initialTab : "dashboard",
    detailSku: "",
    contentFilter: "all",
    toastTimer: 0,
  };
  const TABS = {
    dashboard: "运营总览", selection: "选品", detail: "商品与详情页",
    content: "内容种草", campaigns: "投放计划", review: "首周复盘", ops: "改价与审计",
  };

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function money(value, currency) {
    const n = Number(value || 0);
    const c = currency || (S.data && S.data.currency) || "CNY";
    return (c === "CNY" ? "¥" : "$") + n.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function num(value) { return Number(value || 0).toLocaleString("zh-CN"); }
  function pct(value, digits) {
    if (value == null || Number.isNaN(Number(value))) return "—";
    return Number(value).toFixed(digits == null ? 2 : digits) + "%";
  }
  function dateLabel(day) {
    if (!day) return "—";
    return String(day).slice(5).replace("-", "/");
  }
  function short(value, n) {
    const s = String(value == null ? "" : value);
    return s.length > n ? s.slice(0, Math.max(1, n - 1)) + "…" : s;
  }
  const ZH = {
    spend: "预算", price: "改价", approved: "已批准", rejected: "已驳回", pending: "待处理",
    organic_fallback: "自然流量兜底", organic: "自然流量", awaiting_budget: "待预算",
    planned: "已批准", running: "运行中", done: "完成", success: "成功", failed: "失败",
    published: "已发布", ready: "可发布", draft: "草稿", open: "待复核", matched: "已匹配",
    PENDING: "待回写", SUCCESS: "成功", FAILED: "失败", 入选: "入选", 观察: "观察", 淘汰: "淘汰",
  };
  function zh(value) { return ZH[value] || value || "—"; }
  function statusPill(status, label) {
    const s = String(status || "").toLowerCase();
    let cls = "";
    if (s === "done" || s === "approved" || s === "success" || s === "published" || s === "matched" || s === "入选" || s === "planned") cls = "done";
    else if (s === "pending" || s === "review" || s === "ready" || s === "awaiting_budget" || s === "观察" || s === "open") cls = "warn";
    else if (s === "rejected" || s === "blocked" || s === "failed" || s === "淘汰" || s === "error") cls = "danger";
    else if (s === "running" || s === "organic" || s === "organic_fallback") cls = "live";
    return '<span class="pill ' + cls + '">' + esc(label || zh(status)) + '</span>';
  }

  async function api(method, path, body) {
    const init = { method: method, headers: {} };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const res = await fetch(path, init);
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
    return data;
  }
  function toast(text) {
    const el = $("toast");
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
  }
  async function load(showError) {
    try {
      const data = await api("GET", "/api/state");
      S.data = data;
      if (!S.detailSku || !data.products.some(p => p.sku === S.detailSku)) {
        S.detailSku = (data.products.find(p => p.status === "入选") || data.products[0] || {}).sku || "";
      }
      renderNav();
      render();
      $("boot").classList.add("done");
    } catch (err) {
      $("boot").classList.add("done");
      if (showError !== false) toast("加载失败：" + err.message);
    }
  }

  function renderNav() {
    const d = S.data && S.data.dashboard;
    const counts = d ? d.counts : {};
    document.querySelectorAll("#nav button").forEach(btn => {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === S.tab);
    });
    const dot = counts.pendingApprovals ? " · " + counts.pendingApprovals : "";
    $("topMission").textContent = S.data ? S.data.mission : "电商运营：选品到首周复盘";
    const navOps = document.querySelector('#nav button[data-tab="ops"]');
    if (navOps) navOps.innerHTML = '<span class="nav-ico">▣</span><span>改价与审计' + dot + '</span><i>07</i>';
  }

  function render() {
    if (!S.data) return;
    document.querySelectorAll(".view").forEach(v => { v.hidden = v.getAttribute("data-view") !== S.tab; });
    $("pageTitle").textContent = TABS[S.tab] || "Shop Ops";
    if (S.tab === "dashboard") renderDashboard();
    else if (S.tab === "selection") renderSelection();
    else if (S.tab === "detail") renderDetail();
    else if (S.tab === "content") renderContent();
    else if (S.tab === "campaigns") renderCampaigns();
    else if (S.tab === "review") renderReview();
    else if (S.tab === "ops") renderOps();
  }

  function go(tab) { S.tab = tab; renderNav(); render(); window.scrollTo({ top: 0, behavior: "smooth" }); }

  function chart(series) {
    const rows = series || [];
    if (!rows.length) return '<div class="empty">还没有首周数据。到「首周复盘」录入一天数据。</div>';
    const W = 760, H = 218, padL = 42, padR = 14, padT = 18, padB = 28;
    const maxRevenue = Math.max(1, ...rows.map(r => Number(r.revenue) || 0));
    const maxOrders = Math.max(1, ...rows.map(r => Number(r.orders) || 0));
    const innerW = W - padL - padR, innerH = H - padT - padB;
    const x = i => padL + (rows.length === 1 ? innerW / 2 : i / (rows.length - 1) * innerW);
    const yRev = v => padT + innerH - (Number(v) || 0) / maxRevenue * innerH;
    const pts = rows.map((r, i) => [x(i), yRev(r.revenue)]);
    const line = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
    const area = line + " L" + pts[pts.length - 1][0].toFixed(1) + " " + (padT + innerH) + " L" + pts[0][0].toFixed(1) + " " + (padT + innerH) + " Z";
    let grid = "";
    for (let g = 0; g < 4; g += 1) {
      const gy = padT + innerH / 4 * g;
      const val = Math.round(maxRevenue * (1 - g / 4));
      grid += '<line x1="' + padL + '" y1="' + gy + '" x2="' + (W - padR) + '" y2="' + gy + '" stroke="rgba(85,214,194,.09)" stroke-dasharray="2 5"/>';
      grid += '<text x="' + (padL - 8) + '" y="' + (gy + 3) + '" fill="#4e7482" font-size="7" text-anchor="end">' + val + '</text>';
    }
    const bars = rows.map((r, i) => {
      const h = (Number(r.orders) || 0) / maxOrders * 27;
      return '<rect x="' + (x(i) - 12) + '" y="' + (padT + innerH - h) + '" width="24" height="' + h + '" rx="1" fill="rgba(242,181,68,.18)"/>';
    }).join("");
    const dots = pts.map((p, i) => '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="2.4" fill="#55d6c2"/>').join("");
    const labels = rows.map((r, i) => '<text x="' + x(i) + '" y="' + (H - 8) + '" fill="#557b89" font-size="7" text-anchor="middle">' + esc(dateLabel(r.day)) + '</text>').join("");
    const orders = rows.map((r, i) => '<text x="' + x(i) + '" y="' + (padT + innerH + 14) + '" fill="#8a7249" font-size="6" text-anchor="middle">' + (r.orders || 0) + ' 单</text>').join("");
    return '<div class="chart-legend"><span><i style="background:#55d6c2"></i>GMV</span><span><i style="background:#f2b544"></i>订单</span></div>' +
      '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="首周 GMV 与订单趋势">' +
      grid + bars + '<path d="' + area + '" fill="rgba(85,214,194,.08)"/>' +
      '<path d="' + line + '" fill="none" stroke="#55d6c2" stroke-width="2" stroke-linejoin="round"/>' +
      dots + labels + orders + '</svg>';
  }

  function alertHtml() {
    const alerts = (S.data.dashboard && S.data.dashboard.alerts) || [];
    if (!alerts.length) return '<div class="empty">没有新的系统告警。</div>';
    return '<div class="insight-list">' + alerts.map(a =>
      '<div class="insight ' + (a.tone === "red" ? "bad" : a.tone === "amber" ? "warn" : "") + '"><b>' + esc(a.title) + '</b><span>' + esc(a.detail) + '</span></div>'
    ).join("") + '</div>';
  }

  function renderDashboard() {
    const d = S.data.dashboard;
    const c = d.counts;
    const fallback = S.data.campaigns.find(camp => camp.status === "organic_fallback");
    const tasksDone = (d.tasks || []).filter(t => t.status === "done").length;
    $("view-dashboard").innerHTML =
      (fallback ? '<div class="banner section"><b>!</b><div><h3>首周付费预算被驳回，系统已自动切到自然流量</h3><p>' + esc(fallback.note) + ' 其他任务没有停：选品、详情页、内容、复盘都可以继续。</p></div><button type="button" class="btn amber" data-go="campaigns">查看投放计划 →</button></div>' : '') +
      '<div class="kpis section">' +
        '<div class="kpi accent"><span>首周 GMV</span><b>' + money(d.gmv) + '</b><em>' + num(d.orders) + ' 单 · AOV ' + money(d.aov) + '</em></div>' +
        '<div class="kpi"><span>转化率 CVR</span><b>' + pct(d.cvr) + '</b><em>' + num(d.clicks) + ' 次点击 / ' + num(d.impressions) + ' 次曝光</em></div>' +
        '<div class="kpi amber"><span>自然流量占比</span><b>' + pct(d.organicShare, 1) + '</b><em>付费预算：' + money(d.adSpend) + '</em></div>' +
        '<div class="kpi"><span>选品池</span><b>' + c.products + '</b><em>' + S.data.products.filter(p => p.status === "入选").length + ' 个已入选</em></div>' +
        '<div class="kpi ' + (c.failedQueue ? "danger" : "") + '"><span>待处理</span><b>' + (c.pendingApprovals + c.failedQueue + c.openDiffs) + '</b><em>' + c.pendingApprovals + ' 审批 · ' + c.failedQueue + ' 回写 · ' + c.openDiffs + ' 对账</em></div>' +
        '<div class="kpi"><span>审计链</span><b>' + (S.data.auditVerify.valid ? "OK" : "ERR") + '</b><em>' + c.audit + ' 条记录 · SHA-256 链</em></div>' +
      '</div>' +
      '<div class="grid two section">' +
        '<section class="card"><div class="card-head"><h2>首周趋势 / GMV & ORDERS</h2><span>LAST 7 DAYS</span></div><div class="card-body"><div class="chart-wrap">' + chart(d.series) + '</div></div></section>' +
        '<section class="card"><div class="card-head"><h2>SYSTEM ALERTS</h2><span>' + d.alerts.length + ' SIGNALS</span></div><div class="card-body">' + alertHtml() + '</div></section>' +
      '</div>' +
      '<div class="grid two section">' +
        '<section class="card"><div class="card-head"><h2>本轮交付清单</h2><span>' + tasksDone + '/' + d.tasks.length + ' READY</span></div><div class="card-body"><div class="checklist">' +
          d.tasks.map(t => '<div class="check-row"><i>' + (t.status === "done" ? "✓" : "·") + '</i><b>' + esc(t.name) + '</b><span>' + esc(t.detail) + '</span></div>').join("") +
        '</div></div></section>' +
        '<section class="card"><div class="card-head"><h2>下一步</h2><span>NEXT ACTIONS</span></div><div class="card-body"><div class="insight-list">' +
          (c.pendingApprovals ? '<div class="insight warn"><b>处理 ' + c.pendingApprovals + ' 项老板审批</b><span>改价审批通过后才写入新价格；投放预算被驳回会自动转自然流量。</span><button type="button" class="btn sm amber" data-go="ops">去审批 →</button></div>' : '') +
          '<div class="insight"><b>补齐 5 屏详情页</b><span>在「商品与详情页」编辑卖点、场景、信任和行动屏，右侧实时预览。</span><button type="button" class="btn sm" data-go="detail">打开编辑器 →</button></div>' +
          '<div class="insight"><b>录入今天的复盘数据</b><span>曝光、点击、订单、GMV 会实时重算 CTR / CVR / 自然流量占比。</span><button type="button" class="btn sm" data-go="review">去复盘 →</button></div>' +
        '</div></div></section>' +
      '</div>';
  }

  function renderSelection() {
    const products = S.data.products;
    const statuses = ["全部", "入选", "观察", "淘汰"];
    $("view-selection").innerHTML =
      '<div class="section" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">' +
        '<div><p class="tiny">评分 = 毛利率 35% + 需求 25% + 竞争度 20% + 合规 20%。</p></div>' +
        '<button type="button" class="btn primary" data-action="toggle-form" data-target="productForm">＋ 新增 SKU</button>' +
      '</div>' +
      '<section class="form-panel section" id="productForm" hidden><h3>新增 SKU</h3><form data-form="product"><div class="form-grid">' +
        '<div class="field"><label>SKU</label><input name="sku" required placeholder="MEM-DDR5-32G"></div>' +
        '<div class="field"><label>名称</label><input name="name" required placeholder="商品名称"></div>' +
        '<div class="field"><label>类目</label><input name="category" placeholder="电脑硬件"></div>' +
        '<div class="field"><label>成本 / CNY</label><input name="cost" type="number" min="0" step="0.01" required></div>' +
        '<div class="field"><label>售价 / CNY</label><input name="price" type="number" min="0.01" step="0.01" required></div>' +
        '<div class="field"><label>库存</label><input name="stock" type="number" min="0" value="0"></div>' +
        '<div class="field"><label>需求 0-100</label><input name="demand" type="number" min="0" max="100" value="60"></div>' +
        '<div class="field"><label>竞争 0-100</label><input name="competition" type="number" min="0" max="100" value="50"></div>' +
        '<div class="field"><label>合规 0-100</label><input name="compliance" type="number" min="0" max="100" value="85"></div>' +
        '<div class="field full"><label>卖点（逗号分隔）</label><input name="points" placeholder="高频, 32GB, 终身质保"></div>' +
      '</div><div class="form-actions"><button type="button" class="btn ghost" data-action="close-form" data-target="productForm">取消</button><button class="btn primary" type="submit">保存 SKU</button></div></form></section>' +
      '<section class="card section"><div class="card-head"><h2>选品池 / ' + products.length + ' SKUS</h2><span>SCORE / MARGIN / STOCK</span></div><div class="table-wrap"><table class="data"><thead><tr><th>商品</th><th>类目</th><th>价格 / 成本</th><th>毛利</th><th>选品分</th><th>需求/竞争</th><th>库存</th><th>状态</th></tr></thead><tbody>' +
        products.map(p =>
          '<tr><td><b>' + esc(p.name) + '</b><span class="tiny">' + esc(p.sku) + '</span></td>' +
          '<td>' + esc(p.category) + '</td>' +
          '<td><b>' + money(p.price) + '</b><span class="tiny">成本 ' + money(p.cost) + '</span></td>' +
          '<td>' + pct(p.margin, 1) + '</td>' +
          '<td><div class="score"><div class="score-line"><i><em style="width:' + p.score + '%"></em></i><b>' + p.score + '</b></div><div class="bar-label"><span>DEMAND ' + p.demand + '</span><span>COMP ' + p.competition + '</span></div></div></td>' +
          '<td>' + p.demand + ' / ' + p.competition + '</td>' +
          '<td>' + p.stock + '</td>' +
          '<td>' + statusPill(p.status) + '<div class="actions" style="margin-top:5px">' +
            ['入选', '观察', '淘汰'].map(st => '<button type="button" class="btn sm ' + (st === p.status ? "primary" : "ghost") + '" data-action="set-status" data-sku="' + esc(p.sku) + '" data-status="' + st + '">' + st + '</button>').join("") +
          '</div></td></tr>').join("") +
      '</tbody></table></div></section>';
  }

  function selectedProduct() {
    return S.data.products.find(p => p.sku === S.detailSku) || S.data.products[0] || null;
  }

  function renderDetail() {
    const p = selectedProduct();
    if (!p) { $("view-detail").innerHTML = '<div class="empty">还没有商品。先到选品页新增 SKU。</div>'; return; }
    const screens = (p.detail && p.detail.screens) || [];
    const screenFields = [0, 1, 2, 3, 4].map(i => {
      const s = screens[i] || {};
      return '<div class="field"><label>第 ' + (i + 1) + ' 屏标题</label><input name="screen' + i + 'Title" value="' + esc(s.title || "") + '"></div>' +
        '<div class="field full"><label>第 ' + (i + 1) + ' 屏文案</label><textarea name="screen' + i + 'Copy">' + esc(s.copy || "") + '</textarea></div>';
    }).join("");
    const previewScreens = screens.length ? screens.map((s, i) => '<div class="preview-screen"><i>' + (i + 1) + '</i><div><b>' + esc(s.title || "未命名屏") + '</b><span>' + esc(s.copy || "") + '</span></div></div>').join("") : '<div class="empty">还没有 5 屏结构，用左侧编辑器补充。</div>';
    $("view-detail").innerHTML =
      '<div class="section" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">' +
        '<div class="field" style="max-width:360px;min-width:240px"><label>正在编辑</label><select id="detailSku">' + S.data.products.map(x => '<option value="' + esc(x.sku) + '"' + (x.sku === p.sku ? " selected" : "") + '>' + esc(x.name) + ' · ' + esc(x.sku) + '</option>').join("") + '</select></div>' +
        '<span class="pill live">' + esc(p.status) + '</span>' +
      '</div>' +
      '<div class="detail-grid">' +
        '<section class="card"><div class="card-head"><h2>详情页编辑器</h2><span>5-SCREEN STRUCTURE</span></div><div class="card-body">' +
          '<form data-form="detail" data-sku="' + esc(p.sku) + '"><div class="form-grid">' +
            '<div class="field full"><label>商品标题</label><input name="name" value="' + esc(p.name) + '"></div>' +
            '<div class="field"><label>售价 / CNY</label><input name="price" type="number" step="0.01" min="0.01" value="' + p.price + '"></div>' +
            '<div class="field"><label>成本 / CNY</label><input name="cost" type="number" step="0.01" min="0" value="' + p.cost + '"></div>' +
            '<div class="field"><label>库存</label><input name="stock" type="number" min="0" value="' + p.stock + '"></div>' +
            '<div class="field full"><label>核心卖点（逗号分隔）</label><input name="points" value="' + esc((p.selling_points || []).join(", ")) + '"></div>' +
            screenFields +
          '</div><div class="form-actions"><button type="button" class="btn ghost" data-action="copy-json" data-sku="' + esc(p.sku) + '">复制详情页 JSON</button><button type="submit" class="btn primary">保存详情页</button></div></form>' +
        '</div></section>' +
        '<section class="product-preview"><div class="preview-top"><span class="tiny">' + esc(p.category) + ' / PREVIEW</span><h3>' + esc(p.name) + '</h3><p>' + esc((p.detail && p.detail.hero) || "给商品写一句真正的购买理由。") + '</p><div class="preview-price">' + money(p.price) + '<small>首周价</small></div></div><div class="preview-body"><div class="preview-points">' + (p.selling_points || []).map(x => '<span>' + esc(x) + '</span>').join("") + '</div><div class="preview-screens">' + previewScreens + '</div></div></section>' +
      '</div>';
  }

  function renderContent() {
    const rows = S.data.content;
    const channels = ["全部", ...new Set(rows.map(r => r.channel))];
    const filtered = S.contentFilter === "all" ? rows : rows.filter(r => r.channel === S.contentFilter);
    const statusLabel = { draft: "草稿", ready: "可发布", published: "已发布" };
    $("view-content").innerHTML =
      '<div class="section" style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">' +
        '<div class="actions">' + channels.map(ch => '<button type="button" class="btn sm ' + ((S.contentFilter === "all" && ch === "全部") || S.contentFilter === ch ? "primary" : "ghost") + '" data-action="content-filter" data-channel="' + esc(ch === "全部" ? "all" : ch) + '">' + esc(ch) + '</button>').join("") + '</div>' +
        '<button type="button" class="btn primary" data-action="toggle-form" data-target="contentForm">＋ 新建内容</button>' +
      '</div>' +
      '<section class="form-panel section" id="contentForm" hidden><h3>新建内容草稿</h3><form data-form="content"><div class="form-grid">' +
        '<div class="field"><label>SKU</label><select name="sku">' + S.data.products.map(p => '<option value="' + esc(p.sku) + '">' + esc(p.name) + '</option>').join("") + '</select></div>' +
        '<div class="field"><label>渠道</label><select name="channel"><option>小红书</option><option>短视频</option><option>朋友圈</option><option>平台搜索</option></select></div>' +
        '<div class="field"><label>标题</label><input name="title" required placeholder="用户为什么会停下来？"></div>' +
        '<div class="field full"><label>开头钩子</label><input name="hook" placeholder="先别急着换显卡：你的内存可能已经满了。"></div>' +
        '<div class="field full"><label>正文 / 脚本</label><textarea name="body" placeholder="痛点 → 卖点 → 场景 → 信任 → 行动"></textarea></div>' +
      '</div><div class="form-actions"><button type="button" class="btn ghost" data-action="close-form" data-target="contentForm">取消</button><button class="btn primary" type="submit">保存草稿</button></div></form></section>' +
      '<div class="cards section">' + (filtered.length ? filtered.map(c =>
        '<article class="mini-card"><div class="mini-meta">' + statusPill(c.status || "draft") + '<span>' + esc(c.channel) + '</span><span>' + esc(c.sku) + '</span></div><h3>' + esc(c.title) + '</h3><p>' + esc(c.hook ? c.hook + " " : "") + esc(short(c.body || "", 90)) + '</p><div class="mini-actions">' +
          (c.status !== "published" ? '<button type="button" class="btn sm" data-action="content-status" data-id="' + esc(c.id) + '" data-status="' + (c.status === "draft" ? "ready" : "published") + '">' + (c.status === "draft" ? "标记可发布" : "发布") + '</button>' : '<span class="pill done">已发布</span>') +
          '<button type="button" class="btn sm ghost" data-action="content-status" data-id="' + esc(c.id) + '" data-status="draft">回草稿</button>' +
        '</div></article>').join("") : '<div class="empty">这个渠道还没有内容。</div>') + '</div>';
  }

  function renderCampaigns() {
    const rows = S.data.campaigns;
    const products = S.data.products;
    const statusText = { organic: "自然流量", organic_fallback: "自然流量兜底", awaiting_budget: "待预算审批", planned: "预算已批 / 待投放", running: "投放中", done: "结束" };
    $("view-campaigns").innerHTML =
      '<div class="banner section"><b>i</b><div><h3>付费预算被驳回不会停机</h3><p>系统只会把投放切到自然流量：内容、搜索词、老客触达继续；其他运营任务不受影响。驳回结果会写入审计链。</p></div></div>' +
      '<div class="section" style="display:flex;justify-content:flex-end"><button type="button" class="btn primary" data-action="toggle-form" data-target="campaignForm">＋ 新建投放计划</button></div>' +
      '<section class="form-panel section" id="campaignForm" hidden><h3>新建投放计划</h3><form data-form="campaign"><div class="form-grid">' +
        '<div class="field"><label>计划名称</label><input name="name" required placeholder="首周信息流测试"></div>' +
        '<div class="field"><label>SKU</label><select name="sku">' + products.map(p => '<option value="' + esc(p.sku) + '">' + esc(p.name) + '</option>').join("") + '</select></div>' +
        '<div class="field"><label>渠道</label><input name="channel" value="小红书信息流"></div>' +
        '<div class="field"><label>日预算 / CNY</label><input name="dailyBudget" type="number" min="0" step="0.01" value="0"></div>' +
        '<div class="field"><label>总预算 / CNY</label><input name="totalBudget" type="number" min="0" step="0.01" value="0"></div>' +
        '<div class="field"><label>出价 / CNY</label><input name="bid" type="number" min="0" step="0.01" value="0"></div>' +
      '</div><p class="tiny">总预算 &gt; 0 会生成老板审批；驳回后自动转为 0 预算自然流量计划。</p><div class="form-actions"><button type="button" class="btn ghost" data-action="close-form" data-target="campaignForm">取消</button><button class="btn primary" type="submit">创建计划</button></div></form></section>' +
      '<div class="cards">' + (rows.length ? rows.map(c => {
        const prod = products.find(p => p.sku === c.sku);
        return '<article class="mini-card"><div class="mini-meta">' + statusPill(c.status) + '<span>' + esc(c.channel) + '</span><span>' + esc(c.sku) + '</span></div><h3>' + esc(c.name) + '</h3><p>' + esc(c.note || "") + '</p><div class="mini-meta"><span>日预算 ' + money(c.daily_budget) + '</span><span>总预算 ' + money(c.total_budget) + '</span><span>出价 ' + money(c.bid) + '</span></div><div class="mini-actions">' +
          (prod ? '<button type="button" class="btn sm ghost" data-go="detail" data-sku="' + esc(c.sku) + '">关联商品 →</button>' : '') +
          (c.status === "awaiting_budget" && c.approval_id ? '<button type="button" class="btn sm amber" data-go="ops">处理预算审批 →</button>' : '') +
        '</div></article>';
      }).join("") : '<div class="empty">还没有投放计划。</div>') + '</div>';
  }

  function reviewRows() {
    return S.data.metrics.slice().sort((a, b) => a.day.localeCompare(b.day)).slice(-14).reverse();
  }

  function renderReview() {
    const d = S.data.dashboard;
    const rows = reviewRows();
    const products = S.data.products;
    $("view-review").innerHTML =
      '<div class="kpis section">' +
        '<div class="kpi accent"><span>GMV</span><b>' + money(d.gmv) + '</b><em>' + d.orders + ' 单</em></div>' +
        '<div class="kpi"><span>CTR</span><b>' + pct(d.ctr) + '</b><em>点击 / 曝光</em></div>' +
        '<div class="kpi"><span>CVR</span><b>' + pct(d.cvr) + '</b><em>订单 / 点击</em></div>' +
        '<div class="kpi amber"><span>AOV</span><b>' + money(d.aov) + '</b><em>客单价</em></div>' +
        '<div class="kpi"><span>自然流量</span><b>' + pct(d.organicShare, 1) + '</b><em>无付费预算</em></div>' +
        '<div class="kpi"><span>广告 ROI</span><b>' + (d.roi == null ? "—" : d.roi + "x") + '</b><em>广告花费 ' + money(d.adSpend) + '</em></div>' +
      '</div>' +
      '<div class="grid two section">' +
        '<section class="card"><div class="card-head"><h2>REVENUE / ORDERS</h2><span>LAST 7 DAYS</span></div><div class="card-body"><div class="chart-wrap">' + chart(d.series) + '</div></div></section>' +
        '<section class="card"><div class="card-head"><h2>复盘结论</h2><span>AUTO INSIGHTS</span></div><div class="card-body"><div class="insight-list">' +
          '<div class="insight"><b>CVR ' + pct(d.cvr) + '，先优化详情页而不是加预算</b><span>首周付费预算为 0，流量主要来自内容；把详情页第 1/2 屏的痛点和卖点对齐，优先提升点击后的转化。</span></div>' +
          '<div class="insight warn"><b>自然流量占比 ' + pct(d.organicShare, 1) + '</b><span>「首周信息流测试」预算被驳回后，系统已转为内容种草 + 搜索词 + 老客触达；继续用零预算跑完首周。</span></div>' +
          '<div class="insight"><b>复盘下一步</b><span>保留 CTR 最高的两条内容，A/B 两版详情页首屏；第 8 天再决定是否申请小额预算。</span></div>' +
        '</div></div></section>' +
      '</div>' +
      '<section class="form-panel section"><h3>录入 / 更新一天数据</h3><form data-form="metric"><div class="form-grid">' +
        '<div class="field"><label>日期</label><input name="day" type="date" value="' + new Date().toISOString().slice(0, 10) + '" required></div>' +
        '<div class="field"><label>SKU</label><select name="sku">' + products.map(p => '<option value="' + esc(p.sku) + '">' + esc(p.sku) + '</option>').join("") + '</select></div>' +
        '<div class="field"><label>曝光</label><input name="impressions" type="number" min="0" value="0"></div>' +
        '<div class="field"><label>点击</label><input name="clicks" type="number" min="0" value="0"></div>' +
        '<div class="field"><label>订单</label><input name="orders" type="number" min="0" value="0"></div>' +
        '<div class="field"><label>GMV / CNY</label><input name="revenue" type="number" min="0" step="0.01" value="0"></div>' +
        '<div class="field"><label>广告花费 / CNY</label><input name="adSpend" type="number" min="0" step="0.01" value="0"></div>' +
        '<div class="field"><label>广告订单</label><input name="adOrders" type="number" min="0" value="0"></div>' +
        '<div class="field full"><label>备注</label><input name="note" placeholder="内容 / 活动 / 异常"></div>' +
      '</div><div class="form-actions"><button class="btn primary" type="submit">保存数据</button></div></form></section>' +
      '<section class="card"><div class="card-head"><h2>明细数据</h2><span>' + rows.length + ' ROWS · CSV EXPORT</span></div><div class="table-wrap"><table class="data"><thead><tr><th>日期</th><th>SKU</th><th>曝光</th><th>点击</th><th>CTR</th><th>订单</th><th>CVR</th><th>GMV</th><th>广告费</th><th>备注</th></tr></thead><tbody>' +
        rows.map(r => '<tr><td>' + esc(r.day) + '</td><td>' + esc(r.sku) + '</td><td>' + num(r.impressions) + '</td><td>' + num(r.clicks) + '</td><td>' + pct(r.impressions ? r.clicks / r.impressions * 100 : 0) + '</td><td>' + num(r.orders) + '</td><td>' + pct(r.clicks ? r.orders / r.clicks * 100 : 0) + '</td><td>' + money(r.revenue) + '</td><td>' + money(r.ad_spend) + '</td><td>' + esc(short(r.note || "", 20)) + '</td></tr>').join("") +
      '</tbody></table></div></section>';
  }

  function renderOps() {
    const approvals = S.data.approvals;
    const pending = approvals.filter(a => a.status === "pending");
    const history = approvals.filter(a => a.status !== "pending");
    const queue = S.data.queue;
    const diffs = S.data.reconcile;
    const audit = S.data.auditVerify;
    $("view-ops").innerHTML =
      '<div class="grid two section">' +
        '<section class="card"><div class="card-head"><h2>老板审批</h2><span>' + pending.length + ' PENDING</span></div><div class="card-body">' +
          (pending.length ? '<div class="insight-list">' + pending.map(a =>
            '<div class="approval"><div><h4>' + esc(a.title) + '</h4><p>' + esc(a.description) + '</p>' + (a.amount ? '<p class="tiny">金额：' + money(a.amount) + '</p>' : '') + '<div class="actions"><button type="button" class="btn sm primary" data-action="resolve" data-id="' + esc(a.id) + '" data-decision="approved">批准</button><button type="button" class="btn sm danger" data-action="resolve" data-id="' + esc(a.id) + '" data-decision="rejected">驳回</button></div></div><span class="pill warn">' + esc(a.type) + '</span></div>'
          ).join("") + '</div>' : '<div class="empty">没有待审批事项。改价或付费投放会自动生成审批。</div>') +
          '<h3 style="margin:16px 0 8px;font:600 9px/1 var(--mono);color:#88aab4">历史</h3><div class="timeline">' + history.slice(0, 6).map(a => '<div class="tl-row"><i style="background:' + (a.status === "approved" ? "#55d6c2" : "#ff6b6b") + '"></i><div><b>' + esc(a.title) + '</b><span>' + esc(a.status) + ' · ' + esc(a.type) + '</span></div><em>' + esc((a.resolved_at || "").slice(5, 16)) + '</em></div>').join("") + '</div>' +
        '</div></section>' +
        '<section class="card"><div class="card-head"><h2>改价申请</h2><span>PRICE / AUDIT</span></div><div class="card-body"><form data-form="price"><div class="form-grid cols-2">' +
          '<div class="field"><label>SKU</label><select name="sku">' + S.data.products.map(p => '<option value="' + esc(p.sku) + '">' + esc(p.sku) + ' · ' + money(p.price) + '</option>').join("") + '</select></div>' +
          '<div class="field"><label>新价格 / CNY</label><input name="newPrice" type="number" min="0.01" step="0.01" required></div>' +
          '<div class="field full"><label>原因</label><input name="reason" placeholder="首周冲量 / 清库存 / 竞品跟价"></div>' +
        '</div><div class="form-actions"><button class="btn primary" type="submit">提交改价审批</button></div></form>' +
        '<p class="tiny" style="margin-top:10px">审批通过后才会修改商品价格，并写入审计链与回写队列。</p></div></section>' +
      '</div>' +
      '<div class="grid two section">' +
        '<section class="card"><div class="card-head"><h2>回写队列</h2><span>' + queue.length + ' TASKS</span></div><div class="card-body">' +
          (queue.length ? queue.map(q => '<div class="queue-row"><div><b>' + esc(q.id) + ' · ' + esc(q.sku) + ' · ' + esc(q.status) + '</b><span>' + esc(q.idempotency_key) + ' · 尝试 ' + q.attempts + ' 次 · ' + esc(q.last_error || "—") + '</span></div>' + (q.status !== "SUCCESS" ? '<button type="button" class="btn sm" data-action="retry" data-id="' + esc(q.id) + '">重试</button>' : statusPill("success")) + '</div>').join("") : '<div class="empty">队列为空。</div>') +
        '</div></section>' +
        '<section class="card"><div class="card-head"><h2>对账差异 / READ ONLY</h2><span>' + diffs.length + ' ROWS</span></div><div class="card-body">' +
          (diffs.length ? diffs.map(r => '<div class="diff-row"><div><b>' + esc(r.day) + ' · ' + esc(r.channel) + '</b><span>平台 ' + money(r.platform_amount) + ' / 本地 ' + money(r.local_amount) + ' · ' + esc(r.note || "") + '</span></div>' + statusPill(r.status) + '</div>').join("") : '<div class="empty">没有差异。</div>') +
        '</div></section>' +
      '</div>' +
      '<section class="card"><div class="card-head"><h2>审计链 / SHA-256</h2><span>' + (audit.valid ? "VALID · " : "INVALID · ") + audit.count + ' ENTRIES</span></div><div class="card-body"><div class="table-wrap"><table class="data"><thead><tr><th>SEQ</th><th>时间</th><th>操作</th><th>SKU</th><th>结果</th><th>HASH</th></tr></thead><tbody>' +
        S.data.audit.map(a => '<tr><td>' + a.seq + '</td><td>' + esc((a.ts || "").slice(5, 19)) + '</td><td>' + esc(a.action) + '</td><td>' + esc(a.sku || "—") + '</td><td>' + statusPill(a.result) + '</td><td class="tiny">' + esc(String(a.hash || "").slice(0, 16)) + '…</td></tr>').join("") +
      '</tbody></table></div></div></section>';
  }

  function formData(form) {
    const out = {};
    new FormData(form).forEach((value, key) => { out[key] = value; });
    return out;
  }

  async function submitForm(form) {
    const kind = form.getAttribute("data-form");
    const data = formData(form);
    try {
      if (kind === "product") {
        await api("POST", "/api/products", {
          sku: data.sku, name: data.name, category: data.category, cost: data.cost,
          price: data.price, stock: data.stock, demand: data.demand,
          competition: data.competition, compliance: data.compliance,
          sellingPoints: String(data.points || "").split(",").map(x => x.trim()).filter(Boolean),
        });
        toast("SKU 已创建");
      } else if (kind === "detail") {
        const sku = form.getAttribute("data-sku");
        const product = S.data.products.find(p => p.sku === sku);
        if (!product) throw new Error("商品不存在");
        const screens = [0, 1, 2, 3, 4].map(i => ({ title: data["screen" + i + "Title"] || "", copy: data["screen" + i + "Copy"] || "" })).filter(s => s.title || s.copy);
        await api("POST", "/api/products/" + encodeURIComponent(product.id), {
          name: data.name, price: data.price, cost: data.cost, stock: data.stock,
          sellingPoints: String(data.points || "").split(",").map(x => x.trim()).filter(Boolean),
          detail: { hero: (product.detail && product.detail.hero) || "", screens: screens },
        });
        S.detailSku = sku;
        toast("详情页已保存");
      } else if (kind === "content") {
        await api("POST", "/api/content", data);
        toast("内容草稿已创建");
      } else if (kind === "campaign") {
        const res = await api("POST", "/api/campaigns", data);
        toast(res.campaign && res.campaign.status === "awaiting_budget" ? "已创建，等待预算审批" : "自然流量计划已创建");
      } else if (kind === "price") {
        await api("POST", "/api/price-requests", data);
        toast("改价申请已提交，等待老板审批");
      } else if (kind === "metric") {
        await api("POST", "/api/metrics", data);
        toast("复盘数据已保存");
      }
      await load();
    } catch (err) { toast("保存失败：" + err.message); }
  }

  async function resolveApproval(id, decision) {
    try {
      await api("POST", "/api/approvals/" + encodeURIComponent(id) + "/resolve", { decision: decision, note: decision === "rejected" ? "老板驳回，系统按兜底方案继续" : "老板批准" });
      toast(decision === "rejected" ? "已驳回：相关任务转兜底，其他工作继续" : "已批准，继续执行");
      await load();
    } catch (err) { toast("审批失败：" + err.message); }
  }

  async function retryQueue(id) {
    try {
      await api("POST", "/api/queue/" + encodeURIComponent(id) + "/retry", {});
      toast("已重试回写");
      await load();
    } catch (err) { toast("重试失败：" + err.message); }
  }

  function bind() {
    document.addEventListener("click", async (event) => {
      const tab = event.target.closest("[data-tab]");
      if (tab) { go(tab.getAttribute("data-tab")); return; }
      const goBtn = event.target.closest("[data-go]");
      if (goBtn) {
        const target = goBtn.getAttribute("data-go");
        if (goBtn.getAttribute("data-sku")) S.detailSku = goBtn.getAttribute("data-sku");
        go(target);
        return;
      }
      const toggle = event.target.closest('[data-action="toggle-form"]');
      if (toggle) { const el = $(toggle.getAttribute("data-target")); if (el) el.hidden = false; return; }
      const close = event.target.closest('[data-action="close-form"]');
      if (close) { const el = $(close.getAttribute("data-target")); if (el) el.hidden = true; return; }
      const status = event.target.closest('[data-action="set-status"]');
      if (status) {
        try {
          await api("POST", "/api/products/" + encodeURIComponent(S.data.products.find(p => p.sku === status.getAttribute("data-sku")).id), { status: status.getAttribute("data-status") });
          toast("选品状态已更新"); await load();
        } catch (err) { toast("更新失败：" + err.message); }
        return;
      }
      const contentStatus = event.target.closest('[data-action="content-status"]');
      if (contentStatus) {
        try {
          await api("POST", "/api/content/" + encodeURIComponent(contentStatus.getAttribute("data-id")), { status: contentStatus.getAttribute("data-status") });
          toast("内容状态已更新"); await load();
        } catch (err) { toast("更新失败：" + err.message); }
        return;
      }
      const filter = event.target.closest('[data-action="content-filter"]');
      if (filter) { S.contentFilter = filter.getAttribute("data-channel"); render(); return; }
      const resolve = event.target.closest('[data-action="resolve"]');
      if (resolve) { await resolveApproval(resolve.getAttribute("data-id"), resolve.getAttribute("data-decision")); return; }
      const retry = event.target.closest('[data-action="retry"]');
      if (retry) { await retryQueue(retry.getAttribute("data-id")); return; }
      const copy = event.target.closest('[data-action="copy-json"]');
      if (copy) {
        const p = S.data.products.find(x => x.sku === copy.getAttribute("data-sku"));
        if (p && navigator.clipboard) {
          try { await navigator.clipboard.writeText(JSON.stringify(p.detail || {}, null, 2)); toast("详情页 JSON 已复制"); }
          catch (e) { toast("剪贴板不可用"); }
        }
        return;
      }
      if (event.target.closest("#refreshBtn")) { await load(); toast("数据已刷新"); return; }
    });
    document.addEventListener("change", (event) => {
      if (event.target.id === "detailSku") { S.detailSku = event.target.value; renderDetail(); }
    });
    document.addEventListener("submit", async (event) => {
      const form = event.target.closest("form[data-form]");
      if (!form) return;
      event.preventDefault();
      const submit = form.querySelector('button[type="submit"]');
      if (submit) submit.disabled = true;
      try { await submitForm(form); } finally { if (submit) submit.disabled = false; }
    });
    setInterval(() => {
      const el = $("clock");
      if (el) el.textContent = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    }, 1000);
    const el = $("clock");
    if (el) el.textContent = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  }

  bind();
  load();
})();

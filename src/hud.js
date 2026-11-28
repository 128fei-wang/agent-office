(function () {
  "use strict";
  const AO = window.AgentOffice;
  const layer = document.getElementById("hudLayer");
  const rings = new Map();
  const COLORS = { working: "var(--tech-cyan,#55d6c2)", reviewing: "var(--tech-amber,#f2b544)", blocked: "var(--tech-red,#ff6b6b)", celebrating: "var(--tech-pink,#ff7fa8)" };

  function ringFor(id) {
    let el = rings.get(id);
    if (!el) {
      el = document.createElement("div");
      el.className = "hud-ring";
      layer.appendChild(el);
      rings.set(id, el);
    }
    return el;
  }
  function sync(world, selectedId) {
    if (!layer || !world || !world.agents) return;
    const seen = {};
    world.agents.forEach(function (a) {
      seen[a.id] = true;
      const el = ringFor(a.id);
      const task = a.taskId && world.tasks ? world.tasks.find(function (t) { return t.id === a.taskId; }) : null;
      const pct = task ? Math.max(0, Math.min(100, task.progress || 0)) : (a.state === "working" ? 45 : 0);
      el.style.left = a.x + "px";
      el.style.top = (a.y - 28) + "px";
      el.style.setProperty("--p", pct);
      el.style.setProperty("--c", COLORS[a.state] || COLORS.working);
      el.classList.toggle("is-focus", a.id === selectedId);
      el.classList.toggle("is-alert", a.state === "blocked");
      el.classList.toggle("is-muted", a.state !== "working" && a.state !== "blocked" && a.id !== selectedId);
    });
    Object.keys(rings).forEach(function (id) {
      if (!seen[id]) { rings[id].remove(); delete rings[id]; }
    });
  }
  function reset() {
    Object.keys(rings).forEach(function (id) { rings[id].remove(); delete rings[id]; });
  }
  AO.HUD = { sync: sync, reset: reset };
})();

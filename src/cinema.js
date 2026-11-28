(function () {
  "use strict";
  const AO = window.AgentOffice;
  const stage = document.getElementById("stage");
  let prev = new Map();
  let merged = false;

  function at(x, y, className, color) {
    if (!stage || (AO.Motion && !AO.Motion.enabled)) return;
    const el = document.createElement("div");
    el.className = className;
    el.style.left = x + "px";
    el.style.top = y + "px";
    if (color) el.style.setProperty("--c", color);
    stage.appendChild(el);
    setTimeout(function () { el.remove(); }, 1100);
  }
  function agentAt(renderer, id) {
    const agents = renderer && renderer.world ? renderer.world.agents : [];
    const a = agents.find(function (x) { return x.id === id; });
    return a ? { x: a.x, y: a.y - 26 } : { x: 600, y: 320 };
  }
  function observe(world, renderer) {
    if (!world || !world.tasks) return;
    let allDone = world.tasks.length > 0;
    world.tasks.forEach(function (t) {
      const old = prev.get(t.id);
      if (old !== t.status) {
        if (t.status === "done") {
          const p = agentAt(renderer, t.assignee);
          at(p.x, p.y, "fx-shock", "var(--tech-cyan,#55d6c2)");
        } else if (t.status === "blocked") {
          stage.classList.add("is-glitch");
          setTimeout(function () { stage.classList.remove("is-glitch"); }, 220);
        }
        prev.set(t.id, t.status);
      }
      if (t.status !== "done") allDone = false;
    });
    if (allDone && world.tasks.length && !merged) {
      merged = true;
      const el = document.createElement("div");
      el.className = "fx-stamp";
      el.textContent = "MERGED";
      stage.appendChild(el);
      setTimeout(function () { el.remove(); }, 1600);
    }
    if (!allDone) merged = false;
  }
  AO.Cinema = { observe: observe };
})();

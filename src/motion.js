(function () {
  "use strict";
  const AO = window.AgentOffice;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const forcedOff = /(?:^|[?&])fx=off(?:&|$)/.test(window.location.search);
  const listeners = {};
  let running = false, last = 0, raf = 0;
  const motion = {
    enabled: !reduce.matches && !forcedOff,
    now: 0,
    on: function (name, fn) {
      (listeners[name] || (listeners[name] = [])).push(fn);
      return function () {};
    },
    emit: function (name, data) {
      (listeners[name] || []).forEach(function (fn) {
        try { fn(data); } catch (e) { /* one listener must not break the clock */ }
      });
    },
    start: function () {
      if (running) return;
      running = true;
      last = performance.now();
      document.documentElement.classList.toggle("fx-off", !this.enabled);
      raf = requestAnimationFrame(tick);
    },
    stop: function () {
      running = false;
      cancelAnimationFrame(raf);
    }
  };
  function tick(now) {
    if (!running) return;
    const dt = Math.min(50, now - last);
    last = now;
    motion.now = now;
    if (motion.enabled) motion.emit("tick", { dt: dt, t: now });
    raf = requestAnimationFrame(tick);
  }
  if (reduce.addEventListener) {
    reduce.addEventListener("change", function (e) {
      motion.enabled = !e.matches && !forcedOff;
      document.documentElement.classList.toggle("fx-off", !motion.enabled);
      if (!motion.enabled) motion.emit("reduced", {});
    });
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) motion.stop();
    else motion.start();
  });
  AO.Motion = motion;
})();

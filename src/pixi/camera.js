(function () {
  "use strict";
  const AO = window.AgentOffice;

  // camera.js — M3 camera controller (ANIMATION-PIXI-PLAN.md §3 / M3.1).
  // Owns world.position/scale and eases them toward a target transform:
  //   reset()            → back to the full-office identity frame
  //   focus(x, y, zoom)  → centre + push-in on a point (dispatch 1.04)
  //   reduced-motion     → no easing, no push — jump straight to target.
  // The DOM reference shares this transform math (dev-rooms.js `__cameraFor`),
  // so a focused frame matches the DOM camera frame ("同机位"). One source of
  // camera truth drives both renderers.

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function create(world) {
    const stage = AO.STAGE;
    const c = {
      world: world,
      stage: stage,
      reducedMotion: false,
      zoom: 1.04,           // dispatch push factor (M3.1)
      maxZoom: 1.7,
      tau: 130,             // easing time constant (ms)
      cur: { x: 0, y: 0, s: 1 },
      tgt: { x: 0, y: 0, s: 1 },
      mode: "full",
      settled: true,

      apply: function () {
        c.world.position.set(Math.round(c.cur.x), Math.round(c.cur.y));
        c.world.scale.set(c.cur.s, c.cur.s);
        return c;
      },

      setReducedMotion: function (on) {
        c.reducedMotion = !!on;
        return c;
      },

      reset: function () {
        c.tgt = { x: 0, y: 0, s: 1 };
        c.mode = "full";
        if (c.reducedMotion) {
          c.cur = { x: 0, y: 0, s: 1 };
          c.apply();
          c.settled = true;
        } else {
          c.settled = false;
        }
        return c;
      },

      // Push toward a world point. Absolute target scale (not multiplicative):
      // repeated dispatches stay at the single 1.04 push instead of compounding.
      focus: function (x, y, zoom) {
        if (c.reducedMotion) return c;             // M3.1: reduced-motion 不推
        const s = clamp(zoom == null ? c.zoom : zoom, 1.0, c.maxZoom);
        c.tgt = {
          s: s,
          x: c.stage.w / 2 - x * s,
          y: c.stage.h / 2 - y * s
        };
        c.mode = "focus";
        c.settled = false;
        return c;
      },

      // dt in ms. Exponential ease is frame-rate independent (same motion at
      // any fps); the DOM/engine interpolate walking the same way so nothing
      // desyncs.
      update: function (dt) {
        if (c.settled) return c;
        const k = c.reducedMotion ? 1 : (1 - Math.exp(-dt / c.tau));
        c.cur.x += (c.tgt.x - c.cur.x) * k;
        c.cur.y += (c.tgt.y - c.cur.y) * k;
        c.cur.s += (c.tgt.s - c.cur.s) * k;
        c.apply();
        if (Math.abs(c.tgt.x - c.cur.x) < 0.5 &&
            Math.abs(c.tgt.y - c.cur.y) < 0.5 &&
            Math.abs(c.tgt.s - c.cur.s) < 0.001) {
          c.cur = { x: c.tgt.x, y: c.tgt.y, s: c.tgt.s };
          c.apply();
          c.settled = true;
        }
        return c;
      }
    };

    c.apply();
    return c;
  }

  AO.PixiCamera = { create: create };
})();

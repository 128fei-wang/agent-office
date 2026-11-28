(function () {
  "use strict";
  const AO = window.AgentOffice;

  // fx.js — M3 moments (ANIMATION-PIXI-PLAN.md §3 / M3.3).
  // Transient, tick-driven effects drawn into the fxLayer (inside `world`).
  // The five reproducible moments mirror render.js detectBursts + cinema.js:
  //   dispatch  — 任务下发: beam from the board to the assignee + moving dot
  //   done      — 任务完成: shockwave ring + particles at the assignee
  //   blocked   — 阻塞:     red full-frame flash (fades out)
  //   merge     — 全部完成: MERGED stamp + warm light wash
  //   celebrate — 收工:     SHIP IT stamp + burst trio
  // Each effect is { node, t, dur, draw(p) }, advanced by update(dt) and
  // removed when it expires. `play(name, payload)` fires one explicitly;
  // `observe(world)` diffs task statuses so the same moments fire from live
  // world transitions — one code path, reproducible on demand.

  const BOARD = { x: 465, y: 140 };   // matches fx.js ROOMS.board / whiteboard centre

  function colorToInt(c) {
    if (typeof c === "number") return c;
    if (typeof c === "string" && c[0] === "#") {
      const n = parseInt(c.slice(1), 16);
      return Number.isFinite(n) ? n : 0x55d6c2;
    }
    return 0x55d6c2;
  }

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function easeOut(p) { return 1 - (1 - p) * (1 - p); }

  function quadMid(a, b, bend) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    return {
      x: (a.x + b.x) / 2 + (-dy / len) * bend,
      y: (a.y + b.y) / 2 + (dx / len) * bend
    };
  }
  function quadAt(a, c, b, t) {
    const u = 1 - t;
    return {
      x: u * u * a.x + 2 * u * t * c.x + t * t * b.x,
      y: u * u * a.y + 2 * u * t * c.y + t * t * b.y
    };
  }

  function create(container, opts) {
    opts = opts || {};
    const effects = [];
    const fx = {
      container: container,
      effects: effects,
      reducedMotion: !!opts.reducedMotion,
      enabled: opts.enabled !== false,   // M4: ?fx=off → no moments fire at all
      onMoment: opts.onMoment || null,
      prevStatus: {},
      wasDone: false,
      wasMerged: false,
      log: [],                    // ordered moment names (for acceptance)
      counts: { dispatch: 0, done: 0, blocked: 0, merge: 0, celebrate: 0 }
    };

    function add(effect) {
      effects.push(effect);
      container.addChild(effect.node);
    }
    function remove(effect) {
      container.removeChild(effect.node);
      effect.node.destroy({ children: true });
    }

    fx.update = function (dt) {
      for (let i = effects.length - 1; i >= 0; i--) {
        const e = effects[i];
        e.t += dt;
        if (e.t >= e.dur) { remove(e); effects.splice(i, 1); }
        else e.draw(clamp01(e.t / e.dur));
      }
      return effects.length;
    };

    fx.play = function (name, payload) {
      if (!fx.enabled) return fx;
      payload = payload || {};
      switch (name) {
        case "dispatch": dispatchFx(payload.from || BOARD, payload.to, payload.color); break;
        case "done": doneFx(payload.at, payload.color); break;
        case "blocked": blockedFx(); break;
        case "merge": mergeFx(); break;
        case "celebrate": celebrateFx(); break;
        default: return fx;
      }
      fx.counts[name] = (fx.counts[name] || 0) + 1;
      fx.log.push(name);
      if (fx.onMoment) fx.onMoment(name, payload);
      return fx;
    };

    // --- moment builders ----------------------------------------------------

    function dispatchFx(from, to, color) {
      if (!to) return;
      const col = colorToInt(color || 0x55d6c2);
      const node = new PIXI.Container();
      const line = new PIXI.Graphics();
      const dot = new PIXI.Graphics();
      node.addChild(line);
      node.addChild(dot);
      const a = from, b = to;
      const mid = quadMid(a, b, 24);
      const dur = fx.reducedMotion ? 1 : 700;
      add({
        node: node, t: 0, dur: dur,
        draw: function (p) {
          const e = easeOut(p);
          line.clear();
          line.lineStyle(2, col, 0.85 - 0.5 * p, 0.5);
          line.moveTo(a.x, a.y);
          line.quadraticCurveTo(mid.x, mid.y, b.x, b.y);
          line.lineStyle(0);
          dot.clear();
          dot.beginFill(col, 0.35);
          dot.drawCircle(quadAt(a, mid, b, e).x, quadAt(a, mid, b, e).y, 7);
          dot.endFill();
          dot.beginFill(col, 1);
          dot.drawCircle(quadAt(a, mid, b, e).x, quadAt(a, mid, b, e).y, 3);
          dot.endFill();
        }
      });
    }

    function doneFx(at, color) {
      const p = at || { x: 600, y: 300 };
      const col = colorToInt(color || 0x55d6c2);
      const node = new PIXI.Container();
      const ring = new PIXI.Graphics();
      node.addChild(ring);
      const dur = fx.reducedMotion ? 1 : 560;
      add({
        node: node, t: 0, dur: dur,
        draw: function (q) {
          const e = easeOut(q);
          ring.clear();
          ring.lineStyle(2, col, 1 - q, 0.5);
          ring.drawCircle(p.x, p.y, 8 + e * 34);
          ring.lineStyle(0);
          for (let i = 0; i < 5; i++) {
            const ang = (i / 5) * Math.PI * 2 + q * 1.2;
            const r = e * 40;
            ring.beginFill(col, 1 - q);
            ring.drawCircle(p.x + Math.cos(ang) * r, p.y + Math.sin(ang) * r, 2);
            ring.endFill();
          }
        }
      });
    }

    function blockedFx() {
      const node = new PIXI.Graphics();
      const dur = fx.reducedMotion ? 1 : 320;
      add({
        node: node, t: 0, dur: dur,
        draw: function (q) {
          const alpha = q < 0.5 ? q * 2 : (1 - q) * 2;   // peak at mid
          node.clear();
          node.beginFill(0xff2b2b, alpha * 0.26);
          node.drawRect(0, 0, AO.STAGE.w, AO.STAGE.h);
          node.endFill();
          node.lineStyle(6, 0xff6b6b, alpha * 0.5, 0.5);
          node.drawRect(3, 3, AO.STAGE.w - 6, AO.STAGE.h - 6);
          node.lineStyle(0);
        }
      });
    }

    function mergeFx() {
      const node = new PIXI.Container();
      const warm = new PIXI.Graphics();
      const stamp = new PIXI.Text("MERGED", {
        fontFamily: "Menlo, Monaco, 'Courier New', monospace",
        fontSize: 46, fontWeight: "700", fill: 0xffffff,
        stroke: 0x55d6c2, strokeThickness: 2
      });
      stamp.anchor.set(0.5, 0.5);
      stamp.x = AO.STAGE.w / 2; stamp.y = AO.STAGE.h / 2;
      node.addChild(warm);
      node.addChild(stamp);
      const dur = fx.reducedMotion ? 1 : 1600;
      add({
        node: node, t: 0, dur: dur,
        draw: function (q) {
          const a = Math.min(1, q * 3) * (1 - q);   // rise then fade (warm light)
          warm.clear();
          warm.beginFill(0xffd296, a * 0.20);
          warm.drawRect(0, 0, AO.STAGE.w, AO.STAGE.h);
          warm.endFill();
          stamp.alpha = Math.min(1, q * 4);
          stamp.scale.set(0.8 + easeOut(Math.min(1, q * 2)) * 0.25);
        }
      });
    }

    function celebrateFx() {
      const node = new PIXI.Container();
      const ship = new PIXI.Text("SHIP IT", {
        fontFamily: "Menlo, Monaco, 'Courier New', monospace",
        fontSize: 40, fontWeight: "700", fill: 0xf2b544,
        stroke: 0x55d6c2, strokeThickness: 2
      });
      ship.anchor.set(0.5, 0.5);
      ship.x = AO.STAGE.w / 2; ship.y = AO.STAGE.h / 2 - 40;
      const bursts = new PIXI.Graphics();
      node.addChild(bursts);
      node.addChild(ship);
      const spots = [
        { x: 745, y: 520, c: 0xf2b544 },
        { x: 610, y: 515, c: 0x55d6c2 },
        { x: 800, y: 500, c: 0xb58cff }
      ];
      const dur = fx.reducedMotion ? 1 : 1200;
      add({
        node: node, t: 0, dur: dur,
        draw: function (q) {
          const e = easeOut(q);
          bursts.clear();
          spots.forEach(function (s) {
            bursts.lineStyle(2, s.c, 1 - q, 0.5);
            bursts.drawCircle(s.x, s.y, 6 + e * 46);
            bursts.lineStyle(0);
            bursts.beginFill(s.c, 1 - q);
            bursts.drawCircle(s.x, s.y, 3);
            bursts.endFill();
          });
          ship.alpha = Math.min(1, q * 4) * (1 - q * 0.3);
          ship.scale.set(0.9 + e * 0.1);
        }
      });
    }

    // --- live observation (mirrors render.js detectBursts + cinema.observe) --
    fx.observe = function (world) {
      if (!fx.enabled) return fx;
      if (!world || !Array.isArray(world.tasks)) return fx;
      const agents = world.agents || [];
      const byId = function (id) { return agents.find(function (a) { return a.id === id; }); };

      world.tasks.forEach(function (t) {
        const prev = fx.prevStatus[t.id];
        if (prev === t.status) return;
        if (t.status === "in_progress" && (prev == null || prev === "backlog")) {
          const assignee = byId(t.assignee);
          const role = AO.ROLES[t.role];
          fx.play("dispatch", {
            from: BOARD,
            to: assignee ? { x: assignee.x, y: assignee.y - 24 } : null,
            color: role ? role.color : "#55d6c2"
          });
        } else if (t.status === "done") {
          const assignee = byId(t.assignee);
          const role = AO.ROLES[t.role];
          fx.play("done", {
            at: assignee ? { x: assignee.x, y: assignee.y - 24 } : null,
            color: role ? role.color : "#55d6c2"
          });
        } else if (t.status === "blocked") {
          fx.play("blocked");
        }
        fx.prevStatus[t.id] = t.status;
      });

      const allDone = world.tasks.length > 0 &&
        world.tasks.every(function (t) { return t.status === "done"; });
      if (allDone && !fx.wasMerged) {
        fx.wasMerged = true;
        fx.play("merge");
      }
      if (!allDone) fx.wasMerged = false;

      if (world.done && !fx.wasDone) {
        fx.wasDone = true;
        fx.play("celebrate");
      }
      if (!world.done) fx.wasDone = false;

      return fx;
    };

    return fx;
  }

  AO.PixiFx = { create: create, BOARD: BOARD };
})();

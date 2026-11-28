(function () {
  "use strict";
  const AO = window.AgentOffice;

  // lighting.js — M3 lighting (ANIMATION-PIXI-PLAN.md §3 / M3.2).
  // day/night lightmap + screen/lamp additive glow. No blur anywhere: every
  // light is a flat additive polygon/pool, so the pixel layer stays crisp
  // (nearest) — the plan's "对像素贴图不做 blur" is guaranteed by construction.
  //
  // The layer lives INSIDE `world` (follows the camera), above room/actors and
  // below fx, so the light "washes" the scene but never blurs the pixels.

  const THEMES = {
    day: {
      tint: { color: 0xffd296, alpha: 0.03 },   // barely-there warm lift
      pools: 0xffd9a0,
      poolAlpha: 0.09,
      screen: 0x9fe8ff,
      screenAlpha: 0.18
    },
    night: {
      tint: { color: 0x12283f, alpha: 0.32 },   // cool dim wash
      pools: 0xbfe6ff,
      poolAlpha: 0.15,
      screen: 0x9fe8ff,
      screenAlpha: 0.28
    }
  };

  function create(stage) {
    const container = new PIXI.Container();
    container.name = "lightLayer";

    const tint = new PIXI.Graphics();
    tint.name = "lightTint";
    container.addChild(tint);

    const pools = new PIXI.Graphics();
    pools.name = "lightPools";
    pools.blendMode = PIXI.BLEND_MODES.ADD;      // screen/台灯 additive
    container.addChild(pools);

    const c = {
      container: container,
      tint: tint,
      pools: pools,
      theme: "day",
      screenOn: true,
      lampsOn: true,
      stage: stage,

      setTheme: function (theme) {
        c.theme = THEMES[theme] ? theme : "day";
        redraw(c);
        return c;
      },

      setEnabled: function (on) {
        c.container.visible = !!on;
        return c;
      },

      redraw: function () {
        redraw(c);
        return c;
      }
    };
    c.setTheme("day");
    return c;
  }

  function redraw(c) {
    const t = THEMES[c.theme];
    const W = c.stage.w, H = c.stage.h;

    // base tint over the whole frame (day = warm, night = cool dim)
    c.tint.clear();
    c.tint.beginFill(t.tint.color, t.tint.alpha);
    c.tint.drawRect(0, 0, W, H);
    c.tint.endFill();

    // additive pools: desk/lounge lamps + meeting screen + whiteboard
    c.pools.clear();
    if (c.lampsOn) {
      lampPools().forEach(function (p) {
        c.pools.beginFill(t.pools, t.poolAlpha);
        c.pools.drawEllipse(p.x, p.y, p.rx, p.ry);
        c.pools.endFill();
      });
    }
    if (c.screenOn) {
      screenPools().forEach(function (p) {
        c.pools.beginFill(t.screen, t.screenAlpha);
        c.pools.drawRoundedRect(p.x, p.y, p.w, p.h, 6);
        c.pools.endFill();
      });
    }
  }

  // Desk clusters + boss lamp + lounge — same warm pools scene.js already draws.
  function lampPools() {
    return [
      { x: 175, y: 200, rx: 130, ry: 110 },
      { x: 460, y: 340, rx: 180, ry: 130 },
      { x: 340, y: 490, rx: 250, ry: 130 },
      { x: 805, y: 240, rx: 160, ry: 120 },
      { x: 805, y: 510, rx: 160, ry: 95 },
      { x: 180, y: 350, rx: 90, ry: 75 }
    ];
  }

  function screenPools() {
    const wb = AO.LAYOUT.whiteboard;
    const sc = AO.MEETING.screen;
    return [
      { x: wb.x, y: wb.y, w: wb.w, h: wb.h },     // whiteboard "screen"
      { x: sc.x, y: sc.y, w: sc.w, h: sc.h }      // meeting-room screen
    ];
  }

  AO.PixiLighting = { create: create };
})();

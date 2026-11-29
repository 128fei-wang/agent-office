(function () {
  "use strict";
  const AO = window.AgentOffice;

  // ambience.js — tier-2 氛围层 (ANIMATION-PIXI-PLAN.md M5 "内容追平").
  //
  // The DOM renderer paints a live ambience layer between the office (furniture)
  // and the characters — floating dust, light shafts, monitor glow, the meeting
  // projector, coffee steam, a CRT scanline wash, a patrolling roomba and three
  // hanging pendants. Without it the Pixi office reads "dark and empty" even
  // with every furniture item present. This module reproduces all eight in flat
  // vector graphics so the pixel language stays crisp (no blur anywhere).
  //
  // Lifecycle mirrors the DOM:
  //   ?fx=off        → layer hidden        (.stage.fx-off .ambience-layer)
  //   reduced-motion → layer shown, frozen (animation: none in CSS)
  // The layer lives INSIDE `world` (follows the camera), above room/overlay and
  // below actors, so it matches the DOM z-order (office → ambience → chars).

  const MONO = "Menlo, Monaco, 'Courier New', monospace";

  const COL = {
    dust: 0x9dffef,
    beam: 0x6be5d3,
    monitor: 0x55d6c2,
    monitorAlt: 0xb58cff,
    projector: 0x93f1e4,
    steam: 0xebfffa,
    roomba: 0x253c48,
    roombaEdge: 0x85ffef,
    roombaLight: 0xa8fff2,
    pendantCord: 0x0b1016,
    pendantShade: 0x68848a,
    pendantShadeDark: 0x233942,
    pendantEdge: 0x0a1117,
    pendantGlow: 0xffe1a6,
    scan: 0xd3fff9
  };

  // Normalised phase from an accumulated (possibly negative) time.
  function phaseOf(t, dur) { return ((t % dur) + dur) % dur; }
  // Smooth 0..1..0 oscillation over phase p in [0,1).
  function breathe(p) { return 0.5 - 0.5 * Math.cos(p * 2 * Math.PI); }

  function create(world, opts) {
    opts = opts || {};
    const container = new PIXI.Container();
    container.name = "ambienceLayer";
    const reduced = !!opts.reducedMotion;
    container.visible = opts.enabled !== false;

    const updaters = [];   // function(dt) — advances its own clock, draws

    // --- dust: 20 glowing motes drifting up-and-right, looping ---------------
    const dust = new PIXI.Graphics();
    dust.name = "dust";
    container.addChild(dust);
    // [x, y, radius, durationOffset] — same table as render.js buildAmbience.
    const motes = [
      [80, 120, 2, 11], [210, 90, 1, 15], [350, 180, 2, 13], [520, 120, 1, 17],
      [690, 90, 2, 12], [820, 160, 1, 16], [930, 95, 2, 14], [140, 300, 1, 18],
      [300, 360, 2, 12], [460, 290, 1, 15], [610, 360, 2, 13], [760, 300, 1, 17],
      [880, 380, 2, 14], [200, 520, 1, 16], [380, 550, 2, 12], [540, 500, 1, 19],
      [700, 560, 2, 13], [900, 520, 1, 15], [470, 80, 1, 14], [590, 220, 2, 16]
    ];
    let dustT = 0;
    updaters.push(function (dt) {
      dustT += dt / 1000;
      dust.clear();
      for (let i = 0; i < motes.length; i++) {
        const m = motes[i];
        const dur = m[3] + 6;
        const p = phaseOf(dustT / dur + i * 0.73, 1);
        // ambienceDust: (0,10)→(18,-70), opacity 0→0.8→0.45→0
        const x = m[0] + 18 * p;
        const y = m[1] + 10 - 80 * p;
        let a;
        if (p < 0.16) a = 0.8 * (p / 0.16);
        else if (p < 0.55) a = 0.8 - 0.35 * ((p - 0.16) / 0.39);
        else a = 0.45 * (1 - (p - 0.55) / 0.45);
        dust.beginFill(COL.dust, Math.max(0, a));
        dust.drawCircle(x, y, m[2]);
        dust.endFill();
      }
    });

    // --- beams: three angled light shafts (subtle opacity pulse) ------------
    const beamSpecs = [
      { x: 230, w: 210, delay: 2 },
      { x: 610, w: 260, delay: 6 },
      { x: 820, w: 170, delay: 9 }
    ];
    beamSpecs.forEach(function (b) {
      const g = new PIXI.Graphics();
      // vertical gradient: 0.13 → 0.025 → transparent (approx 3 bands)
      const h = 520, top = -80;
      g.beginFill(COL.beam, 0.13);
      g.drawRect(0, top, b.w, h * 0.48);
      g.endFill();
      g.beginFill(COL.beam, 0.05);
      g.drawRect(0, top + h * 0.48, b.w, h * 0.34);
      g.endFill();
      g.beginFill(COL.beam, 0.02);
      g.drawRect(0, top + h * 0.82, b.w, h * 0.18);
      g.endFill();
      g.rotation = (13 * Math.PI) / 180;
      g.pivot.set(b.w / 2, top);
      g.position.set(b.x, top);
      container.addChild(g);
      let t = -b.delay;
      updaters.push(function (dt) {
        t += dt / 1000;
        // ambienceBeam: opacity 0.35→0.72 (base gradient is the full 0.13)
        g.alpha = 0.35 + 0.37 * breathe(phaseOf(t, 11));
      });
    });

    // --- monitors: per-desk screen glow (flicker) ---------------------------
    AO.DESKS.filter(function (d) { return !d.boss; }).forEach(function (desk, i) {
      const g = new PIXI.Graphics();
      const x = desk.x - 22 - (i % 2) * 3;
      const y = desk.y - 57 + (i % 3) * 2;
      g.beginFill(COL.monitor, 0.30);
      g.drawRoundedRect(x, y, 48, 26, 3);
      g.endFill();
      g.beginFill(COL.monitorAlt, 0.24);
      g.drawRoundedRect(x + 22, y, 22, 26, 3);
      g.endFill();
      g.alpha = 0.4;
      container.addChild(g);
      let t = -i * 0.9;
      updaters.push(function (dt) {
        t += dt / 1000;
        // monitorFlicker steps
        const p = phaseOf(t, 4.8);
        let k = 0.34;
        if (p < 0.18) k = 0.5;
        else if (p < 0.20) k = 0.24;
        else if (p < 0.48) k = 0.42;
        else if (p < 0.76) k = 0.34;
        g.alpha = k;
      });
    });

    // --- projector: light cone from the meeting screen ----------------------
    const sc = AO.MEETING.screen;
    const proj = new PIXI.Graphics();
    const ppx = sc.x - 6, ppy = sc.y + sc.h, ppw = sc.w + 12,
          pph = AO.MEETING.table.y - sc.y - sc.h + 10;
    // Vertical-gradient cone (top 0.20 → bottom 0.02) built from 4 trapezoid
    // bands — mirrors the DOM clip-path polygon(9% 0, 91% 0, 100% 100%, 0 100%)
    // + linear-gradient, with the same narrow-top / full-bottom silhouette.
    const pBands = [0.20, 0.10, 0.05, 0.02];
    const pN = pBands.length;
    for (let i = 0; i < pN; i++) {
      const t0 = i / pN, t1 = (i + 1) / pN;
      const l0 = ppx + ppw * 0.09 * (1 - t0), r0 = ppx + ppw * (1 - 0.09 * (1 - t0));
      const l1 = ppx + ppw * 0.09 * (1 - t1), r1 = ppx + ppw * (1 - 0.09 * (1 - t1));
      proj.beginFill(COL.projector, pBands[i]);
      proj.drawPolygon([
        l0, ppy + pph * t0,
        r0, ppy + pph * t0,
        r1, ppy + pph * t1,
        l1, ppy + pph * t1
      ]);
      proj.endFill();
    }
    proj.alpha = 0.42;
    container.addChild(proj);
    let projT = 0;
    updaters.push(function (dt) {
      projT += dt / 1000;
      // projectorBreathe: opacity 0.25→0.52 (× gradient ≈ faint cone)
      proj.alpha = 0.25 + 0.27 * breathe(phaseOf(projT, 7));
    });

    // --- steam: four puffs rising from the coffee machine -------------------
    const steamX = 914, steamY = 430;
    [0, 8, 16, 24].forEach(function (off, i) {
      const g = new PIXI.Graphics();
      g.beginFill(COL.steam, 0.4);
      g.drawEllipse(0, 0, 3.5, 9);
      g.endFill();
      g.position.set(steamX + off, steamY);
      g.alpha = 0;
      container.addChild(g);
      let t = -[0.5, 1.7, 2.8, 3.6][i];
      updaters.push(function (dt) {
        t += dt / 1000;
        const p = phaseOf(t, 4.2);
        // ambienceSteam: translateY 6→-46, scale 0.7→1.5, opacity 0→0.6→0
        g.y = steamY + (6 - 52 * p);
        const s = 0.7 + 0.8 * p;
        g.scale.set(s, s);
        const a = p < 0.22 ? 0.6 * (p / 0.22) : 0.6 * (1 - (p - 0.22) / 0.78);
        g.alpha = Math.max(0, a);
      });
    });

    // --- scan: faint CRT scanlines drifting 4px (barely visible texture) ----
    const scan = new PIXI.Graphics();
    scan.name = "scan";
    for (let yy = 0; yy <= AO.STAGE.h + 4; yy += 4) {
      scan.beginFill(COL.scan, 0.016);
      scan.drawRect(0, yy, AO.STAGE.w, 1);
      scan.endFill();
    }
    scan.alpha = 0.5;
    container.addChild(scan);
    let scanT = 0;
    updaters.push(function (dt) {
      scanT += dt / 1000;
      scan.y = phaseOf(scanT, 14) * 4;
    });

    // --- roomba: patrolling cleaner along its keyframe path ----------------
    const roomba = new PIXI.Graphics();
    roomba.beginFill(COL.roomba, 1);
    roomba.drawEllipse(0, 0, 9, 5);
    roomba.endFill();
    roomba.lineStyle(1, COL.roombaEdge, 0.28, 0.5);
    roomba.drawEllipse(0, 0, 9, 5);
    roomba.lineStyle(0);
    const roombaLight = new PIXI.Graphics();
    roombaLight.beginFill(COL.roombaLight, 1);
    roombaLight.drawCircle(-3, -1, 1.5);
    roombaLight.endFill();
    roomba.addChild(roombaLight);
    roomba.alpha = 0.82;
    roomba.position.set(610, 560);
    container.addChild(roomba);
    // [pct, x, y] keyframes from roombaPatrol.
    const rpath = [
      [0, 610, 560], [0.10, 610, 250], [0.18, 610, 520], [0.28, 250, 520],
      [0.36, 250, 610], [0.48, 850, 610], [0.58, 850, 360], [0.68, 700, 360],
      [0.78, 700, 575], [0.90, 430, 575], [1.0, 610, 560]
    ];
    let roombaT = 0;
    updaters.push(function (dt) {
      roombaT += dt / 1000;
      const p = phaseOf(roombaT, 34);
      let a = rpath[0], b = rpath[rpath.length - 1];
      for (let i = 0; i < rpath.length - 1; i++) {
        if (p >= rpath[i][0] && p <= rpath[i + 1][0]) { a = rpath[i]; b = rpath[i + 1]; break; }
      }
      const span = b[0] - a[0] || 1;
      const f = (p - a[0]) / span;
      roomba.x = a[1] + (b[1] - a[1]) * f;
      roomba.y = a[2] + (b[2] - a[2]) * f;
      roombaLight.alpha = Math.floor(roombaT * 1.2) % 2 ? 1 : 0.35;
    });

    // --- pendants: three hanging lamps (cord + shade + glow cone) -----------
    [190, 470, 790].forEach(function (x, i) {
      const pend = new PIXI.Container();
      pend.x = x;
      const cord = new PIXI.Graphics();
      cord.beginFill(COL.pendantCord, 0.8);
      cord.drawRect(-0.5, 0, 1, 34);
      cord.endFill();
      pend.addChild(cord);
      const shade = new PIXI.Graphics();
      shade.beginFill(COL.pendantShade, 1);
      shade.drawRoundedRect(-14, 31, 30, 9, 4);
      shade.endFill();
      shade.lineStyle(1, COL.pendantEdge, 1, 0.5);
      shade.drawRoundedRect(-14, 31, 30, 9, 4);
      shade.lineStyle(0);
      pend.addChild(shade);
      const glow = new PIXI.Graphics();
      glow.beginFill(COL.pendantGlow, 0.10);
      glow.drawPolygon([-30, 38, 30, 38, 43, 268, -43, 268]);
      glow.endFill();
      glow.alpha = 0.55;
      pend.addChild(glow);
      container.addChild(pend);
      let t = -[2.5, 5, 0][i];
      updaters.push(function (dt) {
        t += dt / 1000;
        const p = phaseOf(t, 8);
        // pendantSway -1.2°↔1.2° + pendantGlow 0.35↔0.65
        pend.rotation = (-1.2 + 2.4 * breathe(p)) * (Math.PI / 180);
        glow.alpha = 0.35 + 0.3 * breathe(p);
      });
    });

    function update(dt) {
      if (reduced) return 0;             // frozen, matches CSS animation:none
      for (let i = 0; i < updaters.length; i++) updaters[i](dt);
      return updaters.length;
    }

    return {
      container: container,
      update: update,
      reducedMotion: reduced,
      setEnabled: function (on) { container.visible = !!on; return this; }
    };
  }

  AO.PixiAmbience = { create: create, MONO: MONO };
})();

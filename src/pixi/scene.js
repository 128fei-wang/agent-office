(function () {
  "use strict";
  const AO = window.AgentOffice;

  // ---------------------------------------------------------------------------
  // scene.js — the-floor PixiJS 2.5D scene graph.
  //
  // Follows ANIMATION-PIXI-PLAN.md §2/§3:
  //   world (camera container)
  //   ├─ bgLayer    floor / walls / rugs / room shells / light pools
  //   ├─ roomLayer  furniture, y-sorted (depth = bottom edge)
  //   ├─ actorLayer agent sprites, y-sorted (depth = foot y)
  //   └─ fxLayer    beams / shockwave / particles / MERGED (reserved)
  //
  // Pixel language is preserved: furniture + agents are rasterized as crisp
  // NEAREST textures (see assets.js / furniture.js); floor/walls/rugs are flat
  // vector fills whose colours mirror styles.css.
  //
  // M2: the scene is no longer a static diorama. `sync(world, selectedId)`
  // drives the actor layer from the LIVE engine world — real agent x/y (walking
  // interpolation is already baked into engine.moveAgent), flip, state badge,
  // selection ring, and add/remove on hire. `hitTest` maps a canvas pointer
  // back to an agent id so clicking selects the same agent the DOM layer would.
  // ---------------------------------------------------------------------------

  // Day-theme palette, lifted from styles.css base block (line 777+).
  const PAL = {
    floor: 0x203334,
    wallTop: 0x2b3a4b,
    wallMid: 0x22303f,
    wallBottom: 0x1b2734,
    wallEdge: 0x3b4d61,
    openTop: 0x223837,      // office-rug open-top
    openBottom: 0x1e3333,   // office-rug open-bottom
    aisle: 0x101e22,        // aisle-rug
    bossFill: 0x4a3324,     // boss-office fill (warm brown)
    bossRug: 0x412c28,      // boss-rug
    meetingRug: 0x1f2e3a,   // meeting-rug
    loungeRug: 0x24333c,    // lounge-rug
    receptionRug: 0x3a3040, // reception-rug
    glass: 0x96d7eb,        // glass wall fill
    lightPool: 0xffd296,    // warm light pool
    cyan: 0x55d6c2,
    amber: 0xf2b544,
    purple: 0xc9a0dc
  };

  // Dressing palette — flat-vector colours for the decorative content the DOM
  // renderer paints but the Pixi scene did not (wall dressing, boss/meeting
  // interiors, lounge accents, desk details). Values mirror styles.css so the
  // two renderers read identically (M5 "内容追平", not a bug fix).
  const DRS = {
    // window / skyline
    winFrame: 0x455a70, winDark: 0x101c26,
    winSkyTop: 0x0b2537, winSkyMid: 0x12384a, winSkyBot: 0x1c4a55,
    winBar: 0x07131b, winBarTop: 0x55d6c2,
    // wall logo
    logoTop: 0x1a2632, logoBot: 0x111a23, logoBorder: 0x3b4d61,
    logoText: 0xd4e2ef, logoSub: 0x61758a,
    // neon
    neonBg: 0x2a0e1a, neonBorder: 0xff7fa8, neonText: 0xff9dbc,
    // clock
    clockFace: 0xd8e1e6, clockBorder: 0x596b7d, clockHand: 0x263542,
    // poster
    posterBg: 0xddd6c4, posterBorder: 0x3a2c23, posterText: 0x2a2119,
    // door (EXIT wing)
    doorTop: 0x1b2632, doorBot: 0x243345, doorBorder: 0x0d141c,
    doorHandle: 0xf2b544,
    // plaque
    plaqueBg: 0x14100b, plaqueBorder: 0xf2b544, plaqueText: 0xe0c17b,
    // boss office interior
    bossWinFrame: 0x4a5f74,
    bossSofaTop: 0x7d4030, bossSofaBot: 0x4b241a, bossSofaBorder: 0x2a140d,
    bossCushionTop: 0x8f4c38, bossCushionBot: 0x5c2d20, bossCushionBorder: 0x3a1c12,
    bossArmchairTop: 0x8a4a36, bossArmchairBot: 0x5a2c1f,
    bossTableTop: 0x4c3729, bossTableBot: 0x33241b, bossTableBorder: 0x1a100a,
    bossBarTop: 0x5a3d2b, bossBarBot: 0x3d291d, bossBarBorder: 0x1d110a,
    barMirrorTop: 0x78969f, barMirrorBot: 0x202a30, barMirrorBorder: 0xaad2e1,
    barRail: 0xf2b544, barText: 0xf2b544,
    bottle1: 0x2f5a4a, bottle2: 0x8a6a2a, bottle3: 0x6a3a2a, bottleBorder: 0x163028,
    glassFill: 0xc8e6f0, glassBorder: 0x7a99a8,
    trophyTop: 0xffe19a, trophyMid: 0xd39b35, trophyBot: 0x9a651d, trophyBorder: 0x6a4813,
    trophyWallTop: 0x2a2015, trophyWallBot: 0x120d09, trophyWallBorder: 0x5a4228,
    shelfWood: 0x4a3324, shelfBorder: 0x26170f,
    book1: 0xb65f4d, book2: 0xd6a74e, book3: 0x5f8fb5, book4: 0x7baa6d,
    // floor lamp
    lampShadeTop: 0xd8a65a, lampShadeBot: 0xa97635, lampShadeBorder: 0x3a2a19,
    lampPole: 0x3c4a58, lampPoleBorder: 0x141c24, lampBase: 0x232e39,
    // coffee sign
    coffeeSignBg: 0x26180d, coffeeSignBorder: 0xf2b544, coffeeSignText: 0xe8b46a,
    // meeting screen
    msBg: 0x0b141d, msBorder: 0x0c1219, msText: 0x82cde1, msGlow: 0x55d6c2,
    // desk accessories
    deskLampShade: 0xc9974f, deskLampShadeBorder: 0x3a2a19,
    deskLampPole: 0x2a303a, deskLampPoleBorder: 0x11161d, execLampShade: 0xe0b45b,
    nameplateBg: 0x1c120a, nameplateBorder: 0xf2b544, nameplateText: 0xf0cf87,
    deskPlant: 0x4f8f5c, deskPlantBorder: 0x23462e,
    deskLabelText: 0x8fa5ba, bossLabelText: 0xf0cf87
  };

  // State → badge colour. Mirrors the DOM state chips so "working/blocked/…"
  // read identically in both renderers (见 AO.STATE_LABELS / STATE_BADGES).
  const STATE_COLORS = {
    working: 0x55d6c2,      // cyan   — 进行中
    reviewing: 0xc9a0dc,    // purple — 评审中
    meeting: 0xf2b544,      // amber  — 开会中
    walking: 0x78b4cd,      // blue   — 移动中
    blocked: 0xff6b6b,      // red    — 阻塞
    coffee: 0xf2b544,       // amber  — 咖啡
    chatting: 0xb58cff,     // violet — 交流中
    idle: 0x9fb0c0,         // grey   — 空闲
    celebrating: 0xf2b544   // amber  — 庆祝中
  };

  // State → badge glyph colour (matches .agent-badge state rules in styles.css).
  // Kept separate from STATE_COLORS because coffee/celebrating differ there.
  const BADGE_COLORS = {
    working: 0x55d6c2,
    reviewing: 0xc9a0dc,
    meeting: 0xf2b544,
    blocked: 0xff6b6b,
    coffee: 0xd9a56f,
    celebrating: 0x7bd88f
  };
  function badgeColor(st) {
    return BADGE_COLORS[st] != null ? BADGE_COLORS[st] : 0x55d6c2;
  }

  function hex(c) {
    return (c >> 16 & 255) + "," + (c >> 8 & 255) + "," + (c & 255);
  }

  // "#rrggbb" (or any CSS colour) → 0xrrggbb. Falls back to the role default.
  function colorToInt(c) {
    if (typeof c === "number") return c;
    if (typeof c === "string" && c[0] === "#") {
      const n = parseInt(c.slice(1), 16);
      return Number.isFinite(n) ? n : 0x55d6c2;
    }
    return 0x55d6c2;
  }

  // Draw a rounded rectangle with a fill (and optional border) into `g`.
  function rect(g, x, y, w, h, color, alpha, radius, borderColor, borderAlpha) {
    g.beginFill(color, alpha == null ? 1 : alpha);
    if (radius) g.drawRoundedRect(x, y, w, h, radius);
    else g.drawRect(x, y, w, h);
    g.endFill();
    if (borderColor != null) {
      g.lineStyle(1, borderColor, borderAlpha == null ? 1 : borderAlpha, 0.5);
      if (radius) g.drawRoundedRect(x, y, w, h, radius);
      else g.drawRect(x, y, w, h);
      g.lineStyle(0);
    }
  }

  // Vertical gradient approximation: `stops` = [[color, alpha, frac], ...].
  function vGradient(g, x, y, w, h, stops) {
    let prev = 0;
    for (let i = 0; i < stops.length; i++) {
      const s = stops[i];
      const frac = s[2];
      const yy = y + prev * h;
      const hh = (frac - prev) * h;
      g.beginFill(s[0], s[1]);
      g.drawRect(x, yy, w, hh);
      g.endFill();
      prev = frac;
    }
  }

  // Filled ellipse (with optional border) into `g`.
  function ellipse(g, cx, cy, rx, ry, color, alpha, borderColor, borderAlpha) {
    if (color != null) {
      g.beginFill(color, alpha == null ? 1 : alpha);
      g.drawEllipse(cx, cy, rx, ry);
      g.endFill();
    }
    if (borderColor != null) {
      g.lineStyle(1, borderColor, borderAlpha == null ? 1 : borderAlpha, 0.5);
      g.drawEllipse(cx, cy, rx, ry);
      g.lineStyle(0);
    }
  }

  // Filled polygon (flat point list) with optional border.
  function poly(g, pts, color, alpha, borderColor, borderAlpha) {
    g.beginFill(color, alpha == null ? 1 : alpha);
    g.drawPolygon(pts);
    g.endFill();
    if (borderColor != null) {
      g.lineStyle(1, borderColor, borderAlpha == null ? 1 : borderAlpha, 0.5);
      g.drawPolygon(pts);
      g.lineStyle(0);
    }
  }

  // Small mono label (matches styles.css --mono flavour text).
  function makeText(str, x, y, opts) {
    opts = opts || {};
    const t = new PIXI.Text(str, {
      fontFamily: "Menlo, Monaco, 'Courier New', monospace",
      fontSize: opts.size != null ? opts.size : 10,
      fill: opts.fill != null ? opts.fill : 0xffffff,
      letterSpacing: opts.ls != null ? opts.ls : 1,
      fontWeight: opts.weight || "400"
    });
    t.anchor.set(opts.ax != null ? opts.ax : 0.5, opts.ay != null ? opts.ay : 0.5);
    t.x = x; t.y = y;
    if (opts.alpha != null) t.alpha = opts.alpha;
    if (opts.name) t.name = opts.name;
    return t;
  }

  // Floor lamp (shade + pole + base) — used by boss interior and lounge.
  function drawFloorLamp(g, x, y) {
    poly(g, [x + 1, y, x + 15, y, x + 16, y + 11, x, y + 11],
      DRS.lampShadeTop, 1, DRS.lampShadeBorder, 1);
    rect(g, x + 6, y + 10, 4, 50, DRS.lampPole, 1, 0, DRS.lampPoleBorder, 1);
    rect(g, x + 2, y + 58, 12, 4, DRS.lampBase, 1, 2, DRS.lampPoleBorder, 1);
  }

  function buildBg(stage) {
    const bg = new PIXI.Container();
    bg.name = "bgLayer";
    const W = stage.w, H = stage.h;

    // floor
    const g = new PIXI.Graphics();
    g.name = "floor";
    g.beginFill(PAL.floor, 1);
    g.drawRect(0, 0, W, H);
    g.endFill();
    bg.addChild(g);

    // walls (room boundary)
    const wallTop = new PIXI.Graphics();
    vGradient(wallTop, 0, 0, W, 56, [
      [PAL.wallTop, 1, 0], [PAL.wallMid, 1, 0.55], [PAL.wallBottom, 1, 1]
    ]);
    wallTop.beginFill(PAL.wallEdge, 1);
    wallTop.drawRect(0, 53, W, 3);
    wallTop.endFill();
    bg.addChild(wallTop);

    const wallBottom = new PIXI.Graphics();
    wallBottom.beginFill(PAL.wallMid, 1);
    wallBottom.drawRect(0, H - 22, W, 22);
    wallBottom.endFill();
    wallBottom.beginFill(PAL.wallEdge, 1);
    wallBottom.drawRect(0, H - 22, W, 2);
    wallBottom.endFill();
    bg.addChild(wallBottom);

    const wallLeft = new PIXI.Graphics();
    wallLeft.beginFill(PAL.wallMid, 1);
    wallLeft.drawRect(0, 0, 24, H);
    wallLeft.endFill();
    wallLeft.beginFill(PAL.wallEdge, 1);
    wallLeft.drawRect(22, 0, 2, H);
    wallLeft.endFill();
    bg.addChild(wallLeft);

    const wallRight = new PIXI.Graphics();
    wallRight.beginFill(PAL.wallMid, 1);
    wallRight.drawRect(W - 24, 0, 24, H);
    wallRight.endFill();
    wallRight.beginFill(PAL.wallEdge, 1);
    wallRight.drawRect(W - 24, 0, 2, H);
    wallRight.endFill();
    bg.addChild(wallRight);

    // warm light pools (very low alpha, screen-ish)
    [
      { x: 60, y: 100, w: 230, h: 190 },
      { x: 300, y: 230, w: 320, h: 220 },
      { x: 100, y: 390, w: 480, h: 210 },
      { x: 655, y: 125, w: 300, h: 230 },
      { x: 655, y: 430, w: 300, h: 160 },
      { x: 100, y: 285, w: 160, h: 135 }
    ].forEach((p) => {
      const lp = new PIXI.Graphics();
      lp.beginFill(PAL.lightPool, 0.06);
      lp.drawEllipse(p.x + p.w / 2, p.y + p.h / 2, p.w / 2, p.h / 2);
      lp.endFill();
      bg.addChild(lp);
    });

    // rugs
    const layout = AO.LAYOUT;
    const rugLayer = new PIXI.Container();

    rect(rugLayer.addChild(new PIXI.Graphics()), layout.openOffice.rugTop.x, layout.openOffice.rugTop.y,
      layout.openOffice.rugTop.w, layout.openOffice.rugTop.h, PAL.openTop, 0.52, 12, PAL.cyan, 0.13);
    rect(rugLayer.addChild(new PIXI.Graphics()), layout.openOffice.rugBottom.x, layout.openOffice.rugBottom.y,
      layout.openOffice.rugBottom.w, layout.openOffice.rugBottom.h, PAL.openBottom, 0.48, 12, PAL.cyan, 0.11);
    rect(rugLayer.addChild(new PIXI.Graphics()), layout.openOffice.aisleRug.x, layout.openOffice.aisleRug.y,
      layout.openOffice.aisleRug.w, layout.openOffice.aisleRug.h, PAL.aisle, 0.38);

    const boss = AO.BOSS_OFFICE;
    rect(rugLayer.addChild(new PIXI.Graphics()), boss.rect.x, boss.rect.y, boss.rect.w, boss.rect.h,
      PAL.bossFill, 0.66, 7, PAL.amber, 0.08);
    rect(rugLayer.addChild(new PIXI.Graphics()), boss.rug.x, boss.rug.y, boss.rug.w, boss.rug.h,
      PAL.bossRug, 1, 9, PAL.amber, 0.22);

    const reception = layout.reception;
    rect(rugLayer.addChild(new PIXI.Graphics()), reception.rug.x, reception.rug.y, reception.rug.w, reception.rug.h,
      PAL.receptionRug, 0.55, 9, PAL.purple, 0.24);

    const meeting = AO.MEETING;
    rect(rugLayer.addChild(new PIXI.Graphics()), meeting.rug.x, meeting.rug.y, meeting.rug.w, meeting.rug.h,
      PAL.meetingRug, 0.7, 9, 0x78b4cd, 0.16);

    rect(rugLayer.addChild(new PIXI.Graphics()), layout.lounge.x, layout.lounge.y, layout.lounge.w, layout.lounge.h,
      PAL.loungeRug, 0.6, 12);

    bg.addChild(rugLayer);

    // room shells — glass walls (thin border strips)
    const glassLayer = new PIXI.Container();

    // boss office glass
    const bRect = boss.rect;
    const bGl = [[bRect.x, bRect.y, bRect.w, 8],                    // top
                 [bRect.x, bRect.y, 8, bRect.h],                    // left
                 [bRect.x + bRect.w - 8, bRect.y, 8, bRect.h],      // right
                 [bRect.x, bRect.y + bRect.h - 8, 156, 8],          // bottom-left
                 [bRect.x + bRect.w - 30, bRect.y + bRect.h - 8, 30, 8]]; // bottom-right
    bGl.forEach((r) => rect(glassLayer.addChild(new PIXI.Graphics()), r[0], r[1], r[2], r[3], PAL.glass, 0.08, 0, 0xa0dcf0, 0.24));

    // meeting room glass
    const mRect = meeting.room;
    const mGl = [[mRect.x, mRect.y, mRect.w, 8],
                 [mRect.x, mRect.y, 8, mRect.h],
                 [mRect.x + mRect.w - 8, mRect.y, 8, mRect.h],
                 [mRect.x, mRect.y + mRect.h - 8, 50, 8],
                 [mRect.x + mRect.w - 190, mRect.y + mRect.h - 8, 190, 8]];
    mGl.forEach((r) => rect(glassLayer.addChild(new PIXI.Graphics()), r[0], r[1], r[2], r[3], PAL.glass, 0.08, 0, 0xa0dcf0, 0.24));

    bg.addChild(glassLayer);
    addWallDressing(bg);
    return bg;
  }

  // ---------------------------------------------------------------------------
  // Wall dressing — window / wall-logo / neon / clock / poster, mounted on the
  // top wall band so the scene reads "furnished" (mirrors render.js buildScene).
  // ---------------------------------------------------------------------------
  function addWallDressing(bg) {
    // window (300,10,200,30)
    const win = new PIXI.Graphics();
    win.name = "window";
    rect(win, 300, 10, 200, 30, DRS.winDark, 1, 2, DRS.winFrame, 1);
    vGradient(win, 302, 12, 196, 26, [
      [DRS.winSkyTop, 1, 0], [DRS.winSkyMid, 1, 0.55], [DRS.winSkyBot, 1, 1]
    ]);
    [12, 18, 9, 15, 21, 11, 17, 8, 14, 20, 10, 16, 13, 19].forEach(function (h, i) {
      const bx = 312 + i * 14;
      win.beginFill(DRS.winBar, 1);
      win.drawRect(bx, 38 - h, 8, h);
      win.endFill();
      win.beginFill(DRS.winBarTop, 0.45);
      win.drawRect(bx, 38 - h, 8, 1);
      win.endFill();
    });
    bg.addChild(win);

    // wall logo (58,8,190,36)
    const logo = new PIXI.Graphics();
    logo.name = "wall-logo";
    vGradient(logo, 58, 8, 190, 36, [[DRS.logoTop, 1, 0], [DRS.logoBot, 1, 1]]);
    logo.lineStyle(2, DRS.logoBorder, 1, 0.5);
    logo.drawRoundedRect(58, 8, 190, 36, 2);
    logo.lineStyle(0);
    bg.addChild(logo);
    bg.addChild(makeText("AGENT CO.", 69, 18, { size: 12, fill: DRS.logoText, ls: 2.4, weight: "700", ax: 0, ay: 0.5 }));
    bg.addChild(makeText("BUILD · SHIP · REPEAT", 69, 33, { size: 5.5, fill: DRS.logoSub, ls: 1.5, ax: 0, ay: 0.5 }));

    // neon sign (742,6,196,34)
    const neon = new PIXI.Graphics();
    neon.name = "neon";
    rect(neon, 742, 6, 196, 34, DRS.neonBg, 0.72, 4, DRS.neonBorder, 0.55);
    bg.addChild(neon);
    bg.addChild(makeText("SHIP IT", 840, 23, { size: 21, fill: DRS.neonText, ls: 5, weight: "700" }));

    // wall clock (952,8,28,28)
    const clock = new PIXI.Graphics();
    clock.name = "wall-clock";
    ellipse(clock, 966, 22, 14, 14, DRS.clockFace, 1, DRS.clockBorder, 1);
    ellipse(clock, 966, 22, 9, 9, null, 0, DRS.clockHand, 0.25);
    clock.lineStyle(2, DRS.clockHand, 1, 0.5);
    clock.moveTo(966, 22); clock.lineTo(970, 16);   // hour hand
    clock.moveTo(966, 22); clock.lineTo(962, 13);   // minute hand
    clock.lineStyle(0);
    bg.addChild(clock);

    // poster (608,62,38,52)
    const poster = new PIXI.Graphics();
    poster.name = "poster";
    rect(poster, 608, 62, 38, 52, DRS.posterBg, 1, 0, DRS.posterBorder, 1);
    bg.addChild(poster);
    bg.addChild(makeText("v2", 627, 72, { size: 15, fill: DRS.posterText, ls: 0, weight: "700" }));
    bg.addChild(makeText("less", 627, 96, { size: 6, fill: DRS.posterText, ls: 0.3, weight: "400" }));
    bg.addChild(makeText("meetings", 627, 104, { size: 6, fill: DRS.posterText, ls: 0.3, weight: "400" }));
  }

  // ---------------------------------------------------------------------------
  // Dressing layer — static decorative content between bg (floor/walls/rugs) and
  // room (furniture): boss/meeting interiors, lounge accents, EXIT door, zone
  // stencils, desk-glow halos. Baked once; not affected by furniture rebuild.
  // ---------------------------------------------------------------------------
  function buildDressing() {
    const d = new PIXI.Container();
    d.name = "dressingLayer";
    const L = AO.LAYOUT;
    const boss = AO.BOSS_OFFICE;
    const meeting = AO.MEETING;

    // EXIT wing door (962,310,38,100)
    const exit = new PIXI.Graphics();
    exit.name = "exit-door";
    rect(exit, 962, 310, 38, 100, DRS.doorTop, 1, 3, DRS.doorBorder, 1);
    rect(exit, 967, 358, 4, 9, DRS.doorHandle, 1, 2);
    d.addChild(exit);
    d.addChild(makeText("EXIT", 966, 320, { size: 5, fill: 0xffffff, ls: 1, alpha: 0.35, ax: 0, ay: 0 }));

    // zone stencils
    d.addChild(makeText("OPEN OFFICE", 140, 556, { size: 7, fill: 0xffffff, ls: 2.6, alpha: 0.09, ax: 0, ay: 0.5 }));
    d.addChild(makeText("LOUNGE", 672, 562, { size: 7, fill: 0xffffff, ls: 2.6, alpha: 0.09, ax: 0, ay: 0.5 }));

    // desk glow halos (behind desks)
    AO.DESKS.forEach(function (desk) {
      const agent = AO.AGENTS.find(function (a) { return a.deskId === desk.id; });
      const role = agent ? AO.ROLES[agent.role] : null;
      const color = role ? colorToInt(role.color) : 0x55d6c2;
      const isBoss = !!desk.boss;
      const g = new PIXI.Graphics();
      g.name = "desk-glow";
      g.beginFill(color, 0.08);
      g.drawEllipse(desk.x, desk.y - (isBoss ? 5 : 3), isBoss ? 72 : 60, isBoss ? 59 : 55);
      g.endFill();
      d.addChild(g);
    });

    // boss office window
    const bw = new PIXI.Graphics();
    rect(bw, boss.window.x, boss.window.y, boss.window.w, boss.window.h, DRS.winDark, 1, 2, DRS.bossWinFrame, 1);
    vGradient(bw, boss.window.x + 2, boss.window.y + 2, boss.window.w - 4, boss.window.h - 4, [
      [0x0a2436, 1, 0], [0x113849, 1, 0.55], [0x1c4c55, 1, 1]
    ]);
    bw.lineStyle(1, DRS.bossWinFrame, 0.7, 0.5);
    bw.moveTo(boss.window.x + boss.window.w / 2, boss.window.y);
    bw.lineTo(boss.window.x + boss.window.w / 2, boss.window.y + boss.window.h);
    bw.lineStyle(0);
    d.addChild(bw);

    // boss door (glass leaf)
    const bd = new PIXI.Graphics();
    rect(bd, boss.door.x, boss.door.y, boss.door.w, boss.door.h, 0x192832, 0.18, 2, 0xafe1f5, 0.3);
    poly(bd, [boss.door.x + 2, boss.door.y + 1, boss.door.x + 27, boss.door.y + 1,
      boss.door.x + 22, boss.door.y + 10, boss.door.x + 2, boss.door.y + 10], 0xaae1f0, 0.22, 0xb4e6fa, 0.45);
    ellipse(bd, boss.door.x + 29, boss.door.y + 6, 1.5, 1.5, DRS.doorHandle, 1);
    d.addChild(bd);
    d.addChild(makeText("CEO", boss.door.x + boss.door.w - 4, boss.door.y + 4, { size: 5, fill: 0xbedceb, ls: 1, alpha: 0.55, ax: 1, ay: 0 }));

    // boss plaque
    const plaque = new PIXI.Graphics();
    rect(plaque, boss.rect.x + 8, boss.rect.y + boss.rect.h - 22, 60, 10, DRS.plaqueBg, 0.86, 2, DRS.plaqueBorder, 0.35);
    d.addChild(plaque);
    d.addChild(makeText("CEO OFFICE", boss.rect.x + 38, boss.rect.y + boss.rect.h - 17, { size: 6, fill: DRS.plaqueText, ls: 1.4, weight: "400" }));

    // boss shelf
    const shelf = new PIXI.Graphics();
    rect(shelf, boss.shelf.x, boss.shelf.y, boss.shelf.w, boss.shelf.h, DRS.shelfWood, 1, 2, DRS.shelfBorder, 1);
    for (let r = 0; r < 3; r++) {
      const sy = boss.shelf.y + 4 + r * 18;
      rect(shelf, boss.shelf.x + 3, sy, 4, 14, DRS.book1, 0.85, 0, 0x2a1a12, 1);
      rect(shelf, boss.shelf.x + 7, sy, 4, 14, DRS.book2, 0.85, 0, 0x2a1a12, 1);
      rect(shelf, boss.shelf.x + 11, sy, 3, 14, DRS.book3, 0.85, 0, 0x2a1a12, 1);
      rect(shelf, boss.shelf.x + 14, sy, 3, 14, DRS.book4, 0.85, 0, 0x2a1a12, 1);
    }
    d.addChild(shelf);

    // boss trophy wall
    const tw = new PIXI.Graphics();
    vGradient(tw, boss.trophyWall.x, boss.trophyWall.y, boss.trophyWall.w, boss.trophyWall.h,
      [[DRS.trophyWallTop, 1, 0], [DRS.trophyWallBot, 1, 1]]);
    tw.lineStyle(2, DRS.trophyWallBorder, 1, 0.5);
    tw.drawRoundedRect(boss.trophyWall.x, boss.trophyWall.y, boss.trophyWall.w, boss.trophyWall.h, 2);
    tw.lineStyle(0);
    [11, 15, 10].forEach(function (h, i) {
      const tx = boss.trophyWall.x + 8 + i * 13;
      const ty = boss.trophyWall.y + boss.trophyWall.h - 8 - h;
      vGradient(tw, tx, ty, 8, h, [[DRS.trophyTop, 1, 0], [DRS.trophyMid, 1, 0.55], [DRS.trophyBot, 1, 1]]);
      tw.lineStyle(1, DRS.trophyBorder, 1, 0.5);
      tw.drawRoundedRect(tx, ty, 8, h, 2);
      tw.lineStyle(0);
    });
    d.addChild(tw);
    d.addChild(makeText("FOUNDER'S CLUB", boss.trophyWall.x + boss.trophyWall.w / 2,
      boss.trophyWall.y + boss.trophyWall.h - 2, { size: 4, fill: DRS.barText, ls: 0.7, alpha: 0.75, ay: 1 }));

    // boss sofa
    const sofa = new PIXI.Graphics();
    vGradient(sofa, boss.sofa.x, boss.sofa.y, boss.sofa.w, boss.sofa.h, [[DRS.bossSofaTop, 1, 0], [DRS.bossSofaBot, 1, 1]]);
    sofa.lineStyle(2, DRS.bossSofaBorder, 1, 0.5);
    sofa.drawRoundedRect(boss.sofa.x, boss.sofa.y, boss.sofa.w, boss.sofa.h, 8);
    sofa.lineStyle(0);
    rect(sofa, boss.sofa.x + 5, boss.sofa.y + 4, 18, 18, DRS.bossCushionTop, 1, 4, DRS.bossCushionBorder, 1);
    rect(sofa, boss.sofa.x + boss.sofa.w - 23, boss.sofa.y + 4, 18, 18, DRS.bossCushionTop, 1, 4, DRS.bossCushionBorder, 1);
    d.addChild(sofa);

    // boss coffee table
    const bt = new PIXI.Graphics();
    vGradient(bt, boss.coffeeTable.x, boss.coffeeTable.y, boss.coffeeTable.w, boss.coffeeTable.h,
      [[DRS.bossTableTop, 1, 0], [DRS.bossTableBot, 1, 1]]);
    bt.lineStyle(2, DRS.bossTableBorder, 1, 0.5);
    bt.drawRoundedRect(boss.coffeeTable.x, boss.coffeeTable.y, boss.coffeeTable.w, boss.coffeeTable.h, 6);
    bt.lineStyle(0);
    rect(bt, boss.coffeeTable.x + 6, boss.coffeeTable.y + 5, 6, 6, 0xd7cfbf, 1, 1, 0x3a2d21, 1);
    rect(bt, boss.coffeeTable.x + boss.coffeeTable.w - 20, boss.coffeeTable.y + 5, 14, 9, 0xe4ddcc, 1, 1, 0xb9ae98, 1);
    d.addChild(bt);

    // boss armchair
    const ac = new PIXI.Graphics();
    vGradient(ac, boss.armchair.x, boss.armchair.y, boss.armchair.w, boss.armchair.h,
      [[DRS.bossArmchairTop, 1, 0], [DRS.bossArmchairBot, 1, 1]]);
    ac.lineStyle(2, DRS.bossSofaBorder, 1, 0.5);
    ac.drawRoundedRect(boss.armchair.x, boss.armchair.y, boss.armchair.w, boss.armchair.h, 10);
    ac.lineStyle(0);
    rect(ac, boss.armchair.x + 4, boss.armchair.y + 6, boss.armchair.w - 8, 12, 0x965037, 0.55, 6, 0x000000, 0.16);
    d.addChild(ac);

    // boss bar
    const bar = new PIXI.Graphics();
    vGradient(bar, boss.bar.x, boss.bar.y, boss.bar.w, boss.bar.h, [[DRS.bossBarTop, 1, 0], [DRS.bossBarBot, 1, 1]]);
    bar.lineStyle(2, DRS.bossBarBorder, 1, 0.5);
    bar.drawRoundedRect(boss.bar.x, boss.bar.y, boss.bar.w, boss.bar.h, 3);
    bar.lineStyle(0);
    vGradient(bar, boss.bar.x + 4, boss.bar.y + 3, boss.bar.w - 8, 18, [[DRS.barMirrorTop, 0.2, 0], [DRS.barMirrorBot, 0.42, 1]]);
    bar.lineStyle(1, DRS.barMirrorBorder, 0.22, 0.5);
    bar.drawRoundedRect(boss.bar.x + 4, boss.bar.y + 3, boss.bar.w - 8, 18, 2);
    bar.lineStyle(0);
    rect(bar, boss.bar.x + 4, boss.bar.y + boss.bar.h - 8, boss.bar.w - 8, 1, DRS.barRail, 0.4);
    rect(bar, boss.bar.x + 10, boss.bar.y + boss.bar.h - 20, 5, 14, DRS.bottle1, 1, 1, DRS.bottleBorder, 1);
    rect(bar, boss.bar.x + 18, boss.bar.y + boss.bar.h - 22, 5, 16, DRS.bottle2, 1, 1, DRS.bottleBorder, 1);
    rect(bar, boss.bar.x + 26, boss.bar.y + boss.bar.h - 20, 5, 14, DRS.bottle3, 1, 1, DRS.bottleBorder, 1);
    rect(bar, boss.bar.x + boss.bar.w - 22, boss.bar.y + boss.bar.h - 13, 4, 6, DRS.glassFill, 0.55, 1, DRS.glassBorder, 1);
    rect(bar, boss.bar.x + boss.bar.w - 14, boss.bar.y + boss.bar.h - 13, 4, 6, DRS.glassFill, 0.55, 1, DRS.glassBorder, 1);
    d.addChild(bar);
    d.addChild(makeText("BAR", boss.bar.x + boss.bar.w - 5, boss.bar.y + 4, { size: 4, fill: DRS.barText, ls: 1.1, alpha: 0.75, ax: 1, ay: 0 }));

    // boss floor lamp
    const blamp = new PIXI.Graphics();
    drawFloorLamp(blamp, boss.lamp.x, boss.lamp.y);
    d.addChild(blamp);

    // meeting room door
    const md = new PIXI.Graphics();
    rect(md, meeting.door.x, meeting.door.y, meeting.door.w, meeting.door.h, 0x192832, 0.18, 2, 0xafe1f5, 0.3);
    poly(md, [meeting.door.x + 2, meeting.door.y + 1, meeting.door.x + 27, meeting.door.y + 1,
      meeting.door.x + 22, meeting.door.y + 10, meeting.door.x + 2, meeting.door.y + 10], 0xaae1f0, 0.22, 0xb4e6fa, 0.45);
    ellipse(md, meeting.door.x + 29, meeting.door.y + 6, 1.5, 1.5, DRS.doorHandle, 1);
    d.addChild(md);
    d.addChild(makeText("MEETING", meeting.door.x + meeting.door.w - 2, meeting.door.y + 2, { size: 5, fill: 0xbedceb, ls: 1, alpha: 0.55, ax: 1, ay: 0 }));

    // meeting plaque
    const mp = new PIXI.Graphics();
    rect(mp, meeting.room.x + 10, meeting.room.y + 10, 66, 10, 0x071317, 0.85, 2, 0x55d6c2, 0.3);
    d.addChild(mp);
    d.addChild(makeText("MEETING ROOM", meeting.room.x + 43, meeting.room.y + 15, { size: 6, fill: 0x55d6c2, ls: 1.4, weight: "400" }));

    // meeting screen
    const ms = new PIXI.Graphics();
    rect(ms, meeting.screen.x, meeting.screen.y, meeting.screen.w, meeting.screen.h, DRS.msBg, 1, 2, DRS.msBorder, 1);
    ms.lineStyle(1, 0x82cde1, 0.18, 0.5);
    ms.drawRoundedRect(meeting.screen.x + 1, meeting.screen.y + 1, meeting.screen.w - 2, meeting.screen.h - 2, 2);
    ms.lineStyle(0);
    [4, 7, 5, 9].forEach(function (h, i) {
      const bx = meeting.screen.x + meeting.screen.w - 20 + i * 4;
      rect(ms, bx, meeting.screen.y + meeting.screen.h - 4 - h, 3, h, i === 3 ? 0xf2b544 : DRS.msGlow, 0.9);
    });
    d.addChild(ms);
    d.addChild(makeText("Q3 · SHIP IT", meeting.screen.x + meeting.screen.w / 2,
      meeting.screen.y + meeting.screen.h / 2, { size: 6.5, fill: DRS.msText, ls: 1.4, alpha: 0.8 }));

    // lounge floor lamp
    const llamp = new PIXI.Graphics();
    drawFloorLamp(llamp, 662, 468);
    d.addChild(llamp);

    // coffee sign
    const cs = new PIXI.Graphics();
    rect(cs, 894, 414, 48, 14, DRS.coffeeSignBg, 0.86, 2, DRS.coffeeSignBorder, 0.35);
    d.addChild(cs);
    d.addChild(makeText("COFFEE", 918, 421, { size: 6, fill: DRS.coffeeSignText, ls: 2.2, weight: "400" }));

    // lounge tag
    d.addChild(makeText("LOUNGE", L.lounge.x + 10, L.lounge.y + 8, { size: 7, fill: 0xa0bed7, ls: 2, alpha: 0.5, ax: 0, ay: 0 }));

    return d;
  }

  // ---------------------------------------------------------------------------
  // Desk-top details — lamp / nameplate / plant / name-tag, drawn on top of the
  // desk sprites so the open office reads as occupied (mirrors render.js desks).
  // ---------------------------------------------------------------------------
  function buildDeskDetails(room) {
    AO.DESKS.forEach(function (desk) {
      const agent = AO.AGENTS.find(function (a) { return a.deskId === desk.id; });
      const role = agent ? AO.ROLES[agent.role] : null;
      const color = role ? role.color : "#55d6c2";
      const isBoss = !!desk.boss;
      const w = isBoss ? 104 : (desk.w || 90);
      const h = isBoss ? 46 : (desk.h || 42);
      const left = desk.x - w / 2;
      const top = desk.y - (isBoss ? 74 : 70);
      const depth = top + h;

      const detail = new PIXI.Graphics();
      detail.name = "desk-detail";

      // desk lamp (back-left of the surface)
      poly(detail, [left + 4, top + 3, left + 15, top + 3, left + 16, top + 9, left + 4, top + 9],
        isBoss ? DRS.execLampShade : DRS.deskLampShade, 1, DRS.deskLampShadeBorder, 1);
      rect(detail, left + 8, top + 9, 4, 6, DRS.deskLampPole, 1, 0, DRS.deskLampPoleBorder, 1);

      // nameplate (boss only)
      if (isBoss) {
        rect(detail, left + 8, top + h - 8, 44, 7, DRS.nameplateBg, 0.85, 1, DRS.nameplateBorder, 0.4);
        detail.addChild(makeText("林澈 · CEO", left + 30, top + h - 4, { size: 4.5, fill: DRS.nameplateText, ls: 0.6, weight: "400" }));
      }

      // desk plant (d2 / d6 / boss)
      if (desk.id === "d2" || desk.id === "d6" || isBoss) {
        const px = left + w - 14, py = top + 2;
        rect(detail, px, py + 5, 4, 7, DRS.deskPlant, 1, 0, DRS.deskPlantBorder, 1);
        rect(detail, px + 4, py + 3, 4, 9, DRS.deskPlant, 1, 0, DRS.deskPlantBorder, 1);
      }

      detail._depth = depth + 0.5;
      room.addChild(detail);

      // floating name tag above the desk
      if (agent) {
        const label = new PIXI.Container();
        label.name = "desk-label";
        const dot = new PIXI.Graphics();
        dot.beginFill(colorToInt(color), 1);
        dot.drawCircle(0, 0, 2);
        dot.endFill();
        dot.x = -30;
        label.addChild(dot);
        label.addChild(makeText(agent.name + (isBoss ? " · CEO" : ""), -24, 0, {
          size: isBoss ? 8 : 7.5,
          fill: isBoss ? DRS.bossLabelText : DRS.deskLabelText,
          ls: isBoss ? 1 : 0.8, weight: "400", ax: 0, ay: 0.5
        }));
        label.x = desk.x;
        label.y = desk.y - (isBoss ? 86 : 78);
        label.alpha = 0.85;
        label._depth = depth + 0.5;
        room.addChild(label);
      } else if (desk.hot) {
        // unassigned hot desk — "HOT DESK · 空位" tag (mirrors render.js)
        const label = new PIXI.Container();
        label.name = "desk-label";
        const dot = new PIXI.Graphics();
        dot.beginFill(0x3d5364, 1);
        dot.drawCircle(0, 0, 2);
        dot.endFill();
        dot.x = -30;
        label.addChild(dot);
        label.addChild(makeText("HOT DESK · 空位", -24, 0, {
          size: 7.5, fill: DRS.deskLabelText, ls: 0.8, weight: "400", ax: 0, ay: 0.5
        }));
        label.x = desk.x;
        label.y = desk.y - 78;
        label.alpha = 0.85;
        label._depth = depth + 0.5;
        room.addChild(label);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Furniture placement list: each entry maps a pixel kind to a footprint rect.
  // ---------------------------------------------------------------------------
  function furnitureEntries() {
    const L = AO.LAYOUT;
    const entries = [];

    entries.push({ kind: "whiteboard", r: L.whiteboard });

    // boss office desk
    entries.push({ kind: "boss-desk", r: AO.BOSS_OFFICE.desk });

    // reception
    entries.push({ kind: "reception-desk", r: L.reception.desk });
    entries.push({ kind: "reception-chair", r: L.reception.chair });

    // meeting room table + chairs
    entries.push({ kind: "meeting-table", r: AO.MEETING.table });
    AO.MEETING.seats.forEach((s) => {
      entries.push({ kind: "desk-chair", r: { x: s.x - 15, y: s.y - 13, w: 30, h: 14 } });
    });

    // lounge
    entries.push({ kind: "couch", r: L.couch });
    entries.push({ kind: "coffee", r: L.coffee });
    entries.push({ kind: "side-table", r: L.sideTable });
    entries.push({ kind: "beanbag", r: L.beanbag });
    entries.push({ kind: "cat", r: { x: 768, y: 484, w: 26, h: 16 } });

    // left wall storage
    entries.push({ kind: "server-rack", r: L.leftFurniture.serverRack });
    entries.push({ kind: "shelf", r: L.leftFurniture.shelf });
    entries.push({ kind: "printer", r: L.leftFurniture.printer });

    // open-office desks + chairs (AO.DESKS, boss flag included)
    AO.DESKS.forEach((d) => {
      const boss = !!d.boss;
      const w = boss ? 104 : (d.w || 90);
      const h = boss ? 46 : (d.h || 42);
      entries.push({ kind: boss ? "boss-desk" : "desk", r: { x: d.x - w / 2, y: d.y - (boss ? 74 : 70), w: w, h: h } });
      entries.push({
        kind: "desk-chair",
        r: { x: d.x - (boss ? 16 : 13), y: d.y - (boss ? 20 : 16), w: boss ? 32 : 26, h: boss ? 18 : 14 }
      });
    });

    // plants
    L.plants.forEach((p) => {
      entries.push({ kind: p.big ? "plant-big" : "plant", r: { x: p.x - 12, y: p.y - 42, w: 24, h: 42 } });
    });

    return entries;
  }

  // Rasterize a furniture sprite to a footprint. The texture is rasterized at
  // 4px/grid-cell (crisp); a single uniform scale maps it to the footprint
  // height so square pixels stay square. Width may drift a hair from the DOM
  // footprint (grids are ~proportional), which is imperceptible at pixel scale.
  function placeFurniture(entry, textures) {
    const g = AO.PixiFurniture.grid(entry.kind);
    if (!g) return null;
    const tex = textures[entry.kind];
    const sprite = new PIXI.Sprite(tex.texture);
    const nativeW = tex.canvas.width;   // gw * 4
    const nativeH = tex.canvas.height;  // gh * 4
    const scale = entry.r.h / nativeH;
    sprite.width = nativeW * scale;   // uniform, crisp
    sprite.height = nativeH * scale;
    sprite.x = Math.round(entry.r.x + (entry.r.w - sprite.width) / 2);
    sprite.y = Math.round(entry.r.y + (entry.r.h - sprite.height) / 2);
    sprite.roundPixels = true;
    // depth = bottom edge (front-most), used by y-sort
    sprite._depth = entry.r.y + entry.r.h;
    sprite._kind = entry.kind;
    return sprite;
  }

  function buildRoom(textures) {
    const room = new PIXI.Container();
    room.name = "roomLayer";
    const entries = furnitureEntries();
    entries.forEach((e) => {
      const s = placeFurniture(e, textures);
      if (s) room.addChild(s);
    });
    buildDeskDetails(room);
    sortByDepth(room);
    return room;
  }

  function sortByDepth(container) {
    container.children.sort((a, b) => (a._depth || 0) - (b._depth || 0));
  }

  // ---------------------------------------------------------------------------
  // Live actor layer (M2). Sprites are created/updated from world.agents.
  // ---------------------------------------------------------------------------

  // Character skin (M5 tier-2 "角色皮肤"). The DOM renderer wraps every agent
  // in shadow + aura + elliptical selection ring + state badge + speech bubble
  // + nametag + progress bar (render.js buildCharacters / updateCharacters and
  // styles.css .agent-*). The rasterized sprite is scaled by agentScale and
  // flips; the skin lives in UNSCALED decor containers so its text/glyphs stay
  // crisp — matching the DOM, where the sprite is 44px and the skin is drawn in
  // stage-space px, both scaled uniformly by the stage transform.
  //
  // node (foot at (0,0), +y down)
  //   ├─ _under  (shadow, aura, ring)             — behind the sprite
  //   ├─ _sprite (scaled, flips)                  — the rasterized agent
  //   └─ _over   (badge, bubble, nametag, progress) — in front of the sprite

  function makeNametag(name, roleColor) {
    const nt = new PIXI.Container();
    const bg = new PIXI.Graphics();
    const text = makeText(name, 0, 0, {
      size: 8.5, fill: 0xcfe0ef, ls: 0.5, weight: "400", ax: 0, ay: 0.5
    });
    nt.addChild(bg);
    nt.addChild(text);
    nt._bg = bg;
    nt._text = text;
    layoutNametag(nt, roleColor);
    return nt;
  }

  function layoutNametag(nt, roleColor) {
    const nw = nt._text.width;
    const dot = 4, gap = 4, padX = 5, bh = 12;
    const bw = padX + dot + gap + nw + padX;
    nt._bg.clear();
    rect(nt._bg, -bw / 2, 0, bw, bh, 0x080e14, 0.82, 3, 0xffffff, 0.12);
    nt._bg.beginFill(roleColor, 1);
    nt._bg.drawCircle(-bw / 2 + padX + dot / 2, bh / 2, dot / 2);
    nt._bg.endFill();
    nt._text.x = -bw / 2 + padX + dot + gap;
    nt._text.y = bh / 2;
    nt.y = 2; // .nametag { top: 2px } — just below the feet
  }

  function buildSkin(node, agent, roleColor) {
    const under = new PIXI.Container();
    under.name = "under";
    const over = new PIXI.Container();
    over.name = "over";

    // shadow — soft ellipse under the feet (.agent-shadow)
    const shadow = new PIXI.Graphics();
    shadow.name = "shadow";
    ellipse(shadow, 0, -2, 17, 4, 0x000000, 0.42);

    // aura — role glow behind the body (.agent-aura); redrawn per state
    const aura = new PIXI.Graphics();
    aura.name = "aura";

    // selection ring — ellipse at the feet (.agent-ring)
    const ring = new PIXI.Graphics();
    ring.name = "ring";

    under.addChild(shadow);
    under.addChild(aura);
    under.addChild(ring);

    // state badge — chip + glyph up-right of the head (.agent-badge)
    const badge = new PIXI.Container();
    badge.name = "badge";
    badge._bg = new PIXI.Graphics();
    badge._glyph = makeText("·", 0, 0, {
      size: 8, fill: 0xffffff, ls: 0, weight: "700", ax: 0.5, ay: 0.5
    });
    badge.addChild(badge._bg);
    badge.addChild(badge._glyph);
    badge.x = 12;   // .agent-badge { left: 12px }
    badge.y = -59;  // .agent-badge { top: -59px }

    // speech bubble — above the head (.agent-bubble)
    const bubble = new PIXI.Container();
    bubble.name = "bubble";
    bubble._bg = new PIXI.Graphics();
    bubble._tail = new PIXI.Graphics();
    bubble._text = makeText("", 0, 0, {
      size: 11, fill: 0x17202b, ls: 0, weight: "600", ax: 0.5, ay: 0.5
    });
    bubble.addChild(bubble._bg);
    bubble.addChild(bubble._tail);
    bubble.addChild(bubble._text);
    bubble.y = -56; // .agent-bubble { bottom: 56px }
    bubble.visible = false;

    // nametag — role dot + name, centred below the feet (.nametag)
    const nametag = makeNametag(agent.name, roleColor);

    // progress — thin bar below the feet, under the nametag (.agent-progress)
    const progress = new PIXI.Graphics();
    progress.name = "progress";
    progress.visible = false;

    over.addChild(badge);
    over.addChild(bubble);
    over.addChild(nametag);
    over.addChild(progress);

    node._under = under;
    node._over = over;
    node._aura = aura;
    node._ring = ring;
    node._badge = badge;
    node._bubble = bubble;
    node._nametag = nametag;
    node._progress = progress;
    node._roleColor = roleColor;
  }

  function layoutBubble(bubble) {
    const tw = bubble._text.width;
    const bw = tw + 14;
    const bh = bubble._text.height + 8;
    bubble._bg.clear();
    rect(bubble._bg, -bw / 2, -bh, bw, bh, 0xf3eee2, 1, 6);
    bubble._bg.lineStyle(2, 0x121a23, 1, 0.5);
    bubble._bg.drawRoundedRect(-bw / 2, -bh, bw, bh, 6);
    bubble._bg.lineStyle(0);
    bubble._text.x = 0;
    bubble._text.y = -bh / 2;
    // tail — a small downward "V" at the bottom centre
    bubble._tail.clear();
    poly(bubble._tail, [-3, 0, 3, 0, 0, 5], 0xf3eee2, 1, 0x121a23, 1);
  }

  function updateSkin(node, agent, selectedId, taskMap, tick) {
    const st = agent.state || "idle";
    const roleColor = node._roleColor;

    // --- aura ---
    const aura = node._aura;
    let auraColor = null, auraBase = 0;
    if (st === "blocked") { auraColor = 0xff6b6b; auraBase = 0.7; }
    else if (st === "celebrating") { auraColor = 0x7bd88f; auraBase = 0.6; }
    else if (st === "working" || st === "reviewing" || st === "meeting") { auraColor = roleColor; auraBase = 0.55; }
    aura.clear();
    if (auraColor != null) {
      // concentric ellipses approximate the radial-gradient centre glow
      ellipse(aura, 0, -22, 7, 6, auraColor, 0.30);
      ellipse(aura, 0, -22, 15, 12, auraColor, 0.16);
      ellipse(aura, 0, -22, 23, 18, auraColor, 0.09);
      ellipse(aura, 0, -22, 30, 24, auraColor, 0.04);
    }
    aura.alpha = auraBase;
    aura.visible = auraBase > 0;

    // --- selection ring ---
    const ring = node._ring;
    ring.clear();
    if (agent.id === selectedId) {
      ring.lineStyle(4, roleColor, 0.18, 0.5);
      ring.drawEllipse(0, -2, 20, 6);
      ring.lineStyle(2, roleColor, 0.85, 0.5);
      ring.drawEllipse(0, -2, 20, 6);
      ring.lineStyle(0);
    }

    // --- state badge ---
    const badge = node._badge;
    badge._glyph.text = AO.STATE_BADGES[st] || "·";
    badge._glyph.tint = badgeColor(st);
    const bw = Math.max(15, badge._glyph.width + 6);
    badge._bg.clear();
    rect(badge._bg, 0, 0, bw, 15, 0x0a1118, 0.92, 4, 0xffffff, 0.16);
    badge._glyph.x = bw / 2;
    badge._glyph.y = 7.5;

    // --- speech bubble ---
    const bubble = node._bubble;
    const showBubble = !!agent.bubble && agent.bubbleUntil > (tick || 0);
    if (showBubble && bubble._text.text !== agent.bubble) {
      bubble._text.text = agent.bubble;
      layoutBubble(bubble);
    }
    bubble.visible = showBubble;

    // --- progress bar ---
    const progress = node._progress;
    const task = agent.taskId && taskMap ? taskMap[agent.taskId] : null;
    const showProgress = !!task && (st === "working" || st === "reviewing");
    progress.clear();
    progress.visible = showProgress;
    if (showProgress) {
      rect(progress, -17, 18, 34, 3, 0x060e14, 0.7, 1.5);
      const pct = st === "reviewing" ? 100 :
        Math.max(0, Math.min(100, Number(task.progress) || 0));
      const fw = 34 * pct / 100;
      if (fw > 0) rect(progress, -17, 18, fw, 3, roleColor, 1, 1.5);
    }
  }

  function makeAgentSprite(agent, tex, agentScale) {
    const node = new PIXI.Container();
    node.name = "agent";
    node._agentId = agent.id;

    const role = AO.ROLES[agent.role] || { color: "#55d6c2" };
    buildSkin(node, agent, colorToInt(role.color));

    const sp = new PIXI.Sprite(tex.texture);
    sp.anchor.set(0.5, 1); // foot at (0, 0)
    sp.roundPixels = true;
    sp.scale.set(agentScale, agentScale);
    node._sprite = sp;

    node.addChild(node._under);
    node.addChild(sp);
    node.addChild(node._over);
    return node;
  }

  // Force (re-)bake a static layer into a single texture. cacheAsBitmap's
  // setter early-returns on an unchanged value, so a second rebuild (resize,
  // re-theme, re-rasterize) would silently keep the stale texture. Toggling
  // off->on is the only way to invalidate it — Pixi uses this same idiom
  // internally for cacheAsBitmapResolution / cacheAsBitmapMultisample changes.
  function bakeStatic(layer) {
    layer.cacheAsBitmap = false;
    layer.cacheAsBitmap = true;
    return layer;
  }

  // ---------------------------------------------------------------------------
  // Public builder. Returns a controller with the scene graph + live-sync hooks.
  // ---------------------------------------------------------------------------
  function build(app, opts) {
    opts = opts || {};
    const stage = AO.STAGE;
    const px = opts.px || 4;
    const agentScale = 44 / (AO.PixiAssets.GRID_W * px); // 44px wide on screen
    const world = new PIXI.Container();
    world.name = "world";
    app.stage.addChild(world);

    const bg = buildBg(stage);
    world.addChild(bg);
    // Static background (floor/walls/rugs/light pools, ~40 vector Graphics) is
    // re-tessellated by the rasterizer every frame otherwise. Bake it once into
    // a single NEAREST texture so each frame draws one quad — identical pixels,
    // no resolution/fx/fallback change (this is not a "降级").
    bakeStatic(bg);

    // Static dressing (boss/meeting interiors, lounge accents, EXIT door, zone
    // stencils, desk-glow halos) sits between bg and room — furniture must draw
    // over the halos/doors but under the actors. Baked once, like bg.
    const dressing = buildDressing();
    world.addChild(dressing);
    bakeStatic(dressing);

    // Layer order is fixed: bg → dressing → room → overlay → ambience → actors →
    // light → fx. Containers are created empty up front so z-order never depends
    // on async rasterization timing. Light sits above actors (washes them) and
    // below fx (moments draw on top of the wash).
    const room = new PIXI.Container(); room.name = "roomLayer";
    const actors = new PIXI.Container(); actors.name = "actorLayer";
    const fx = new PIXI.Container(); fx.name = "fxLayer";
    // overlay sits between room and actors: HUD-style graphics (sprint board)
    // that anchor to world-space furniture but must NOT be destroyed when the
    // room layer is rebuilt after async furniture rasterization. Keeping them
    // out of `room` makes their ownership explicit (no "controller guesses
    // whether rebuild ate its child").
    const overlay = new PIXI.Container(); overlay.name = "overlayLayer";
    world.addChild(room);
    world.addChild(overlay);

    // M5 tier-2: ambience (dust/beams/monitors/projector/steam/scan/roomba/
    // pendants) sits between overlay and actors — the DOM's ambienceLayer sits
    // between officeLayer and charLayer. Optional: when ambience.js isn't
    // loaded (M2 sync-only harness), the scene just skips the layer.
    const ambience = (AO.PixiAmbience && AO.PixiAmbience.create)
      ? AO.PixiAmbience.create(world, {
        reducedMotion: !!opts.reducedMotion,
        enabled: opts.fxEnabled !== false   // ?fx=off hides ambience, like the DOM
      })
      : null;
    if (ambience) world.addChild(ambience.container);

    world.addChild(actors);

    // M3: lighting + camera + fx controllers. These are optional — when the
    // modules aren't loaded (e.g. the M2 sync-only harness only pulls
    // furniture/assets/app/scene), the scene degrades to plain 2D sync with no
    // camera/light/fx. Every facade method below is null-safe for that path.
    const hasM3 = !!(AO.PixiLighting && AO.PixiCamera && AO.PixiFx);
    const lighting = hasM3 ? AO.PixiLighting.create(stage) : null;
    if (lighting) world.addChild(lighting.container);

    world.addChild(fx);

    const camera = hasM3 ? AO.PixiCamera.create(world) : null;
    if (camera && opts.reducedMotion) camera.setReducedMotion(true);

    const moments = hasM3 ? AO.PixiFx.create(fx, {
      reducedMotion: !!opts.reducedMotion,
      enabled: opts.fxEnabled !== false,   // M4: ?fx=off disables moments
      onMoment: function (name, payload) {
        // M3.1: a dispatch pushes the camera in on the receiving agent (1.04).
        if (name === "dispatch" && payload && payload.to) {
          camera.focus(payload.to.x, payload.to.y, 1.04);
        }
      }
    }) : null;

    const controller = {
      app: app,
      world: world,
      bg: bg,
      dressing: dressing,
      room: room,
      overlay: overlay,
      actors: actors,
      fx: fx,
      hasM3: hasM3,
      ready: false,
      px: px,
      agentScale: agentScale,
      selectedId: null,
      lastWorld: null,
      sprites: {},     // agentId → sprite (live world agents)
      secSprite: null, // static secretary NPC
      textures: {},    // agentId → { texture, canvas }
      jobs: {},        // agentId → rasterize promise (dedupe)
      onSelect: null,
      camera: camera,
      lighting: lighting,
      ambience: ambience,
      fx: moments
    };

    // Furniture (static, async).
    const furnitureJobs = AO.PixiFurniture.kinds.map((k) =>
      AO.PixiAssets.rasterizeFurniture(k, px).then((r) => ({ kind: k, r: r }))
    );
    Promise.all(furnitureJobs).then((rows) => {
      const ftex = {};
      rows.forEach((row) => { ftex[row.kind] = row.r; });
      room.children.forEach((c) => c.destroy({ children: true }));
      room.removeChildren();
      buildRoom(ftex).children.forEach((s) => room.addChild(s));
      sortByDepth(room);
      // Furniture is static once placed; bake the room into one texture (a
      // single draw call) instead of re-drawing every sprite each frame.
      // bakeStatic (not a bare `= true`) so a future second rebuild can't
      // leave a stale cache — the setter early-returns on an unchanged value.
      bakeStatic(room);
      // The sprint board lives in the dedicated overlay layer (NOT room), so
      // this furniture rebuild can never destroy it. No null-out, no "guess
      // whether rebuild ate its child" — ownership is by container, not luck.
      controller.ready = true;
    });

    // Secretary — a static NPC (not part of world.agents), same as the DOM
    // layer's `.npc.secretary`. Not selectable: shadow + sprite + nametag only
    // (no aura/badge/bubble/progress — matches buildCharacters' npc branch).
    if (AO.SECRETARY) {
      AO.PixiAssets.rasterizeAgent(AO.SECRETARY, px).then((r) => {
        const secRole = AO.ROLES[AO.SECRETARY.role] || { color: AO.SECRETARY.shirt };
        const roleColor = colorToInt(secRole.color);
        const node = new PIXI.Container();
        node.name = "secretary";
        node._agentId = "sec";

        const shadow = new PIXI.Graphics();
        ellipse(shadow, 0, -2, 17, 4, 0x000000, 0.42);

        const sp = new PIXI.Sprite(r.texture);
        sp.anchor.set(0.5, 1);
        sp.scale.set(agentScale, agentScale);
        sp.roundPixels = true;

        const nametag = makeNametag(AO.SECRETARY.name + " · EA", roleColor);

        node.addChild(shadow);
        node.addChild(sp);
        node.addChild(nametag);
        node.x = AO.SECRETARY.x;
        node.y = AO.SECRETARY.y;
        node._depth = AO.SECRETARY.y;
        controller.secSprite = node;
        actors.addChild(node);
        sortByDepth(actors);
      });
    }

    // --- live data hooks ---------------------------------------------------

    controller.ensureAgentTexture = function (agent) {
      if (this.textures[agent.id]) return this.textures[agent.id];
      if (this.jobs[agent.id]) return this.jobs[agent.id];
      const job = AO.PixiAssets.rasterizeAgent(agent, px).then((r) => {
        this.textures[agent.id] = r;
        return r;
      }).catch((e) => {
        if (window.__errors) window.__errors.push("tex:" + agent.id + ":" + (e && e.message));
        delete this.jobs[agent.id];
      });
      this.jobs[agent.id] = job;
      return job;
    };

    controller.sync = function (worldState, selectedId) {
      if (!worldState || !Array.isArray(worldState.agents)) return;
      this.lastWorld = worldState;
      if (selectedId != null) this.selectedId = selectedId;

      const taskMap = {};
      if (Array.isArray(worldState.tasks)) {
        worldState.tasks.forEach((t) => { taskMap[t.id] = t; });
      }

      worldState.agents.forEach((a) => {
        this.ensureAgentTexture(a);
        const tex = this.textures[a.id];
        if (!tex) return; // rasterizing — appears next tick
        let node = this.sprites[a.id];
        if (!node) {
          node = makeAgentSprite(a, tex, agentScale);
          this.sprites[a.id] = node;
          actors.addChild(node);
        }
        node.x = Math.round(a.x);
        node.y = Math.round(a.y);
        node._depth = a.y;
        // Only the rasterized sprite flips; the skin (nametag/bubble/badge)
        // must stay readable, matching the DOM `.flip .sprite` rule.
        node._sprite.scale.x = (a.flip ? -1 : 1) * agentScale;
        node._sprite.scale.y = agentScale;
        updateSkin(node, a, this.selectedId, taskMap, worldState.tick);
      });

      const seen = {};
      worldState.agents.forEach((a) => { seen[a.id] = true; });
      Object.keys(this.sprites).forEach((id) => {
        if (!seen[id]) {
          const sp = this.sprites[id];
          actors.removeChild(sp);
          sp.destroy({ children: true });
          delete this.sprites[id];
          delete this.textures[id];
        }
      });

      sortByDepth(actors);
      this.syncSprintBoard(worldState);
      // M3: auto-detect the five moments from live status transitions.
      if (this.fx) this.fx.observe(worldState);
    };

    // Live sprint board on the whiteboard — mirrors render.js renderWhiteboard():
    // done/total + in-progress count and a progress bar driven by world.tasks.
    controller.syncSprintBoard = function (worldState) {
      if (!worldState || !Array.isArray(worldState.tasks)) return;
      if (!this.sprint) {
        const wb = AO.LAYOUT.whiteboard;
        const sb = new PIXI.Container();
        sb.name = "sprintBoard";
        const meta = new PIXI.Text("", {
          fontFamily: "Menlo, Monaco, 'Courier New', monospace",
          fontSize: 13,
          fill: 0x2b231b,
          fontWeight: "700"
        });
        meta.name = "meta";
        meta.anchor.set(0.5, 0.5);
        const bar = new PIXI.Graphics();
        bar.name = "bar";
        sb.addChild(bar);
        sb.addChild(meta);
        sb.x = Math.round(wb.x + wb.w / 2);
        sb.y = Math.round(wb.y + wb.h / 2);
        this.sprint = sb;
        this.sprint.meta = meta;
        this.sprint.bar = bar;
        this.overlay.addChild(sb);
      }
      const total = worldState.tasks.length;
      const done = worldState.tasks.filter((t) => t.status === "done").length;
      const active = worldState.tasks.filter((t) => t.status === "in_progress").length;
      const sb = this.sprint;
      sb.meta.text = done + "/" + total + " 完成 · " + active + " 进行中";
      const bw = 150, bh = 9;
      const bar = sb.bar;
      bar.clear();
      bar.beginFill(0x2f8f80, 0.18);
      bar.drawRoundedRect(-bw / 2, 14, bw, bh, bh / 2);
      bar.endFill();
      const pct = total ? done / total : 0;
      if (pct > 0) {
        bar.beginFill(0x2f8f80, 1);
        bar.drawRoundedRect(-bw / 2, 14, Math.max(2, bw * pct), bh, bh / 2);
        bar.endFill();
      }
    };

    controller.refreshDecoration = function () {
      if (!this.lastWorld) return;
      const taskMap = {};
      if (Array.isArray(this.lastWorld.tasks)) {
        this.lastWorld.tasks.forEach((t) => { taskMap[t.id] = t; });
      }
      this.lastWorld.agents.forEach((a) => {
        const node = this.sprites[a.id];
        if (node) updateSkin(node, a, this.selectedId, taskMap, this.lastWorld.tick);
      });
    };

    controller.select = function (id) {
      this.selectedId = id;
      this.refreshDecoration();
      if (typeof this.onSelect === "function") this.onSelect(id);
    };

    controller.hitTest = function (screenX, screenY) {
      // getBounds() is camera-agnostic (includes world position/scale), so we
      // can compare directly against the app.view pixel space. Hit-test the
      // sprite only (not the skin) to keep click targets tidy — the DOM uses a
      // dedicated 48×62 .agent-hit box, and the 44×53 sprite bounds are close.
      let best = null;
      for (const id in this.sprites) {
        const node = this.sprites[id];
        const b = node._sprite ? node._sprite.getBounds() : node.getBounds();
        if (screenX >= b.x && screenX <= b.x + b.width &&
            screenY >= b.y && screenY <= b.y + b.height) {
          best = id; // later children draw on top; iterate keeps the last hit
        }
      }
      return best;
    };

    // --- M3: camera / lighting / fx facade --------------------------------

    // Advance transient animation (camera easing + fx lifetimes). dt in ms.
    // Driven by the app ticker in production, and callable manually in the
    // headless harness for deterministic verification.
    controller.update = function (dt) {
      if (this.camera) this.camera.update(dt);
      if (this.ambience) this.ambience.update(dt);
      if (this.fx) this.fx.update(dt);
      return this;
    };

    controller.focus = function (agentId, zoom) {
      if (!this.camera) return this;
      const w = this.lastWorld;
      if (!w) return this;
      const a = w.agents.find(function (x) { return x.id === agentId; });
      if (!a) return this;
      this.camera.focus(a.x, a.y - 30, zoom);
      return this;
    };

    controller.reset = function () {
      if (this.camera) this.camera.reset();
      return this;
    };

    controller.play = function (name, payload) {
      if (this.fx) this.fx.play(name, payload);
      return this;
    };

    controller.setTheme = function (t) {
      if (this.lighting) this.lighting.setTheme(t);
      return this;
    };

    return controller;
  }

  // ---------------------------------------------------------------------------
  // Camera — D4. Fit a world-space rect into the stage (pan + zoom + center).
  // The DOM reference uses the SAME transform math (see dev-rooms.js), so a
  // room frames identically in both renderers ("同机位").
  // ---------------------------------------------------------------------------
  function cameraFit(world, rect, margin) {
    const stage = AO.STAGE;
    margin = margin == null ? 0.8 : margin;
    const z = Math.min(stage.w / rect.w, stage.h / rect.h) * margin;
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    const tx = stage.w / 2 - cx * z;
    const ty = stage.h / 2 - cy * z;
    world.position.set(Math.round(tx), Math.round(ty));
    world.scale.set(z, z);
    return { scale: z, tx: tx, ty: ty, cx: cx, cy: cy };
  }

  function cameraReset(world) {
    world.position.set(0, 0);
    world.scale.set(1, 1);
  }

  AO.PixiScene = { build: build, sortByDepth: sortByDepth, camera: { fit: cameraFit, reset: cameraReset } };
})();

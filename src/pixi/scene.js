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
    return bg;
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
    sortByDepth(room);
    return room;
  }

  function sortByDepth(container) {
    container.children.sort((a, b) => (a._depth || 0) - (b._depth || 0));
  }

  // ---------------------------------------------------------------------------
  // Live actor layer (M2). Sprites are created/updated from world.agents.
  // ---------------------------------------------------------------------------

  function buildDecoration(sp, agent, roleColor) {
    const badge = new PIXI.Graphics();
    badge.name = "badge";
    const ring = new PIXI.Graphics();
    ring.name = "ring";
    sp.addChild(badge);
    sp.addChild(ring);
    sp._badge = badge;
    sp._ring = ring;
    sp._roleColor = roleColor;
  }

  function updateDecoration(sp, agent, selectedId) {
    const st = agent.state || "idle";
    const sc = STATE_COLORS[st] != null ? STATE_COLORS[st] : STATE_COLORS.idle;

    // Foot-anchored local space: (0,0) is the feet, texture head is at y≈-68.
    // Badge rides just above the head; ring outlines head→feet.
    const badge = sp._badge;
    if (badge) {
      badge.clear();
      badge.beginFill(sc, 1);
      badge.drawCircle(0, -72, 5);
      badge.endFill();
    }

    const ring = sp._ring;
    if (ring) {
      ring.clear();
      if (agent.id === selectedId) {
        ring.lineStyle(2, sp._roleColor, 1, 0.5);
        ring.drawRoundedRect(-22, -70, 44, 72, 4);
        ring.lineStyle(0);
      }
    }
  }

  function makeAgentSprite(agent, tex, agentScale) {
    const sp = new PIXI.Sprite(tex.texture);
    sp.anchor.set(0.5, 1); // foot at (x, y)
    sp.roundPixels = true;
    sp._agentId = agent.id;
    const role = AO.ROLES[agent.role] || { color: "#55d6c2" };
    buildDecoration(sp, agent, colorToInt(role.color));
    sp.scale.set(agentScale, agentScale);
    return sp;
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

    // Layer order is fixed: bg → room → actors → light → fx. Containers are
    // created empty up front so z-order never depends on async rasterization
    // timing. Light sits above actors (washes them) and below fx (moments draw
    // on top of the wash).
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
    // layer's `.npc.secretary`. Not selectable.
    if (AO.SECRETARY) {
      AO.PixiAssets.rasterizeAgent(AO.SECRETARY, px).then((r) => {
        const sp = new PIXI.Sprite(r.texture);
        sp.anchor.set(0.5, 1);
        sp.scale.set(agentScale, agentScale);
        sp.roundPixels = true;
        sp.x = AO.SECRETARY.x;
        sp.y = AO.SECRETARY.y;
        sp._depth = AO.SECRETARY.y;
        sp._agentId = "sec";
        controller.secSprite = sp;
        actors.addChild(sp);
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

      worldState.agents.forEach((a) => {
        this.ensureAgentTexture(a);
        const tex = this.textures[a.id];
        if (!tex) return; // rasterizing — appears next tick
        let sp = this.sprites[a.id];
        if (!sp) {
          sp = makeAgentSprite(a, tex, agentScale);
          this.sprites[a.id] = sp;
          actors.addChild(sp);
        }
        sp.x = Math.round(a.x);
        sp.y = Math.round(a.y);
        sp._depth = a.y;
        sp.scale.x = (a.flip ? -1 : 1) * agentScale;
        sp.scale.y = agentScale;
        updateDecoration(sp, a, this.selectedId);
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
      this.lastWorld.agents.forEach((a) => {
        const sp = this.sprites[a.id];
        if (sp) updateDecoration(sp, a, this.selectedId);
      });
    };

    controller.select = function (id) {
      this.selectedId = id;
      this.refreshDecoration();
      if (typeof this.onSelect === "function") this.onSelect(id);
    };

    controller.hitTest = function (screenX, screenY) {
      // getBounds() is camera-agnostic (includes world position/scale), so we
      // can compare directly against the app.view pixel space.
      let best = null;
      for (const id in this.sprites) {
        const sp = this.sprites[id];
        const b = sp.getBounds();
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

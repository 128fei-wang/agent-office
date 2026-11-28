(function () {
  "use strict";
  const AO = window.AgentOffice;

  // AO.OfficeRenderer — the §5 facade over the Pixi scene.
  //
  // M2 scope: `sync(world, selectedId)` + `select(id)` + `hitTest(x, y)`,
  // reading world.agents / world.tasks and never writing back to the engine.
  // `focus/reset/play/setTheme/setEnabled` are M3/M4 (camera, fx, lighting,
  // DOM fallback) — stubbed here so callers can depend on the full surface now.
  function create(opts) {
    opts = opts || {};
    const app = AO.PixiApp.create({
      width: opts.width || AO.STAGE.w,
      height: opts.height || AO.STAGE.h,
      resolution: opts.resolution != null ? opts.resolution : 2,
      backgroundColor: 0x05080d,
      preserveDrawingBuffer: !!opts.preserveDrawingBuffer
    });
    const scene = AO.PixiScene.build(app, opts);

    const self = {
      app: app,
      scene: scene,
      view: app.view,
      selectedId: null,

      mount: function (el) {
        if (el) el.appendChild(app.view);
        return this;
      },

      resize: function (w, h) {
        if (w && h) app.renderer.resize(w, h);
        return this;
      },

      // Every tick: drive the actor layer + sprint board + moment detection
      // from live world state.
      sync: function (world, selectedId) {
        if (selectedId != null) this.selectedId = selectedId;
        scene.sync(world, this.selectedId);
        return this;
      },

      select: function (id) {
        this.selectedId = id;
        scene.select(id);
        return this;
      },

      // canvas px → agentId (camera-agnostic via getBounds).
      hitTest: function (x, y) {
        return scene.hitTest(x, y);
      },

      // --- M3 surface ------------------------------------------------------
      // Advance transient animation (camera + fx). dt in ms.
      update: function (dt) { scene.update(dt); return this; },

      // camera push toward an agent (dispatch 1.04 → reduced-motion 不推).
      focus: function (id, zoom) { scene.focus(id, zoom); return this; },
      reset: function () { scene.reset(); return this; },

      // fire a moment explicitly: 'dispatch'|'done'|'blocked'|'merge'|'celebrate'.
      play: function (name, payload) { scene.play(name, payload); return this; },

      // day / night lightmap.
      setTheme: function (t) { scene.setTheme(t); return this; },

      // --- M4 surface ------------------------------------------------------
      setEnabled: function (bool) {
        if (bool === false) app.stop();
        else app.start();
        return this;
      },

      destroy: function () {
        // removeView=true (drops the canvas from the stage so a switch never
        // leaves a second canvas) + destroy the scene graph's children. We
        // deliberately do NOT pass texture:true/baseTexture:true: textures are
        // created fresh per rasterize (unique canvases) and a dom→pixi→dom
        // switch must be able to re-rasterize without hitting a half-destroyed
        // cached base texture (the "black image on re-entry" failure mode).
        app.destroy(true, { children: true });
      }
    };

    // Production path: the app ticker advances camera/fx every frame. The
    // headless harness drives update(dt) manually instead (autoTicker:false).
    if (opts.autoTicker !== false) {
      app.ticker.add(function () {
        scene.update(app.ticker.elapsedMS);
      });
    }

    scene.onSelect = function (id) { self.selectedId = id; };
    return self;
  }

  AO.OfficeRenderer = { create: create };
})();

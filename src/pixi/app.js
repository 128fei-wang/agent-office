(function () {
  "use strict";
  const AO = window.AgentOffice;

  // Pixel layer is always: antialias off, NEAREST scale, integer/round pixels.
  // Defaults follow ANIMATION-PIXI-PLAN.md M1 (resolution 2, roundPixels).
  function createApp(opts) {
    opts = opts || {};
    PIXI.settings.ROUND_PIXELS = true;
    PIXI.settings.SCALE_MODE = PIXI.SCALE_MODES.NEAREST;
    const app = new PIXI.Application({
      width: opts.width || (AO.STAGE && AO.STAGE.w) || 1000,
      height: opts.height || (AO.STAGE && AO.STAGE.h) || 620,
      backgroundColor: opts.backgroundColor != null ? opts.backgroundColor : 0x05080d,
      antialias: false,
      resolution: opts.resolution != null ? opts.resolution : 2,
      autoDensity: true,
      preserveDrawingBuffer: !!opts.preserveDrawingBuffer
    });
    return app;
  }

  AO.PixiApp = { create: createApp };
})();

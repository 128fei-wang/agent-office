(function () {
  "use strict";
  const AO = window.AgentOffice;

  // spriteSVG omits xmlns (fine as innerHTML, fatal as a standalone <img>/Blob).
  // Inject it so the SVG parses as an SVG document when loaded into an Image.
  function svgDoc(svg) {
    if (svg.indexOf("xmlns=") === -1) {
      svg = svg.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
    }
    return svg;
  }

  // Agent pixel-art → PIXI.Texture, fully programmatic (no screenshot, no CDP).
  //
  // `AO.spriteSVG(agent, w)` emits a 14×17 grid of integer <rect>s with
  // shape-rendering="crispEdges". We rasterize that SVG 1:1 onto a canvas at
  // `pxPerUnit` pixels per grid cell (integer ≥ 2) with imageSmoothing off,
  // then wrap the canvas as a NEAREST texture. Edges stay hard by construction
  // — no anti-aliasing, no feathering, no transparency halo.

  // Shared: crisp SVG → canvas → NEAREST PIXI.Texture. ImageSmoothing is off,
  // so edges stay hard by construction (no feathering / transparency halo).
  function rasterizeSVG(svg, w, h) {
    return new Promise(function (resolve, reject) {
      const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0, w, h);
        const tex = PIXI.Texture.from(canvas);
        tex.baseTexture.scaleMode = PIXI.SCALE_MODES.NEAREST;
        resolve({ texture: tex, canvas: canvas });
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("failed to rasterize svg"));
      };
      img.src = url;
    });
  }

  function rasterizeAgent(agent, pxPerUnit) {
    pxPerUnit = pxPerUnit || 4;
    const GW = 14, GH = 17;              // the spriteSVG grid
    const w = GW * pxPerUnit, h = GH * pxPerUnit;
    const svg = svgDoc(AO.spriteSVG(agent, w));  // width/height set; viewBox stays 0 0 14 17
    return rasterizeSVG(svg, w, h);
  }

  // Furniture pixel-art → texture. `kind` is a PixiFurniture kind; its grid
  // (gw×gh) is rasterized at `pxPerUnit` px per cell. The caller scales the
  // sprite to the AO.LAYOUT footprint with NEAREST — the pixel language holds.
  function rasterizeFurniture(kind, pxPerUnit) {
    pxPerUnit = pxPerUnit || 4;
    const g = AO.PixiFurniture.grid(kind);
    if (!g) return Promise.reject(new Error("unknown furniture kind: " + kind));
    const w = g.gw * pxPerUnit, h = g.gh * pxPerUnit;
    const svg = AO.PixiFurniture.svg(kind);
    return rasterizeSVG(svg, w, h);
  }

  // Rasterize a list of agents and return { id → { texture, canvas } }.
  function rasterizeAgents(agents, pxPerUnit) {
    const out = {};
    const jobs = agents.map(function (a) {
      return rasterizeAgent(a, pxPerUnit).then(function (r) {
        out[a.id] = r;
      });
    });
    return Promise.all(jobs).then(function () { return out; });
  }

  AO.PixiAssets = {
    rasterizeAgent: rasterizeAgent,
    rasterizeAgents: rasterizeAgents,
    rasterizeSVG: rasterizeSVG,
    rasterizeFurniture: rasterizeFurniture,
    svgDoc: svgDoc,
    GRID_W: 14,
    GRID_H: 17
  };
})();

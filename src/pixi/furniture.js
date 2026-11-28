(function () {
  "use strict";
  const AO = window.AgentOffice;

  // Furniture pixel-art → SVG grids. Same technique as sprites.js spriteSVG:
  // integer <rect>s on a small integer grid, shape-rendering="crispEdges".
  // Each kind records its grid size (gw × gh) chosen ~proportional to the real
  // AO.LAYOUT footprint, so `preserveAspectRatio="none"` stretch to the scene
  // size is imperceptible at pixel scale. Palette mirrors styles.css furniture.
  //
  // This is the "redraw, don't screenshot" path from ANIMATION-PIXI-PLAN.md:
  // render.js paints these as smooth DOM divs (border-radius gradients); those
  // cannot nearest-scale. Here they become true pixel art.

  const C = {
    // wood / desk / reception
    wood: "#6d4d36", woodDark: "#573c29", woodOutline: "#2d1d13", woodLight: "#8a6a4e",
    // couch
    couch: "#3f6d82", couchDark: "#32586b", cushion: "#4d7e94", cushionLight: "#6398ad",
    couchArm: "#2d5061", couchOutline: "#1c3541",
    // coffee machine
    machine: "#2a3644", machineDark: "#1d2732", machineOutline: "#0e151d",
    screen: "#0b1720", screenLine: "#55d6c2", slot: "#0b1218", led: "#ff6b6b",
    slotLine: "#384858",
    // side table
    sideTable: "#5a4030", sideTableOutline: "#2d1d13",
    // plant
    pot: "#8a5a3c", potOutline: "#3d2417", leaf: "#468357", leafLight: "#58a36a",
    leafOutline: "#23462e",
    // shelf
    shelfWood: "#4a3324", shelfOutline: "#26170f",
    book1: "#b65f4d", book2: "#d6a74e", book3: "#5f8fb5", book4: "#7baa6d",
    // printer
    printer: "#3d4c5c", printerDark: "#2a3644", printerOutline: "#111a22",
    paper: "#e4ddcc", paperLine: "#b9ae98", green: "#7bd88f",
    // server rack
    rack: "#2c3844", rackDark: "#1b242e", rackOutline: "#0c1219",
    slotBg: "#101a23", slotLine: "#3b4c5d", amber: "#f2b544", cyan: "#55d6c2",
    // beanbag
    beanbag: "#6b4a7a", beanbagDark: "#46305a", beanbagOutline: "#24192e",
    beanbagLight: "#85629a",
    // cat
    catBody: "#b97a4e", catHead: "#c98d63", catEar: "#8a5a3c",
    catOutline: "#5a3620", catEye: "#3a2416",
    // meeting table
    table: "#5b4778", tableDark: "#47345f", tableOutline: "#2a2038", tableLight: "#6f5a92",
    // monitor / chair
    monitor: "#1a212c", monitorOutline: "#0c1017", screen: "#0a1720",
    screenGlow: "#55d6c2", keyboard: "#241810", mug: "#d7cfbf",
    chair: "#2a3a4b", chairOutline: "#101922",
    // whiteboard
    board: "#eee9da", boardShade: "#ddd6c4", frame: "#3a2c23", frameBar: "#4a382b",
    ink: "#2b231b", inkFaint: "#89765e", progress: "#2f8f80",
    // boss furniture
    bossDesk: "#5a4030", bossDeskDark: "#47341f", bossDeskOutline: "#24170f",
  };

  const KINDS = {};

  function def(kind, gw, gh, draw) {
    KINDS[kind] = { gw: gw, gh: gh, draw: draw };
  }

  // ---- whiteboard (250×82) -------------------------------------------------
  def("whiteboard", 50, 16, function (P) {
    // frame + shadow
    P(0, 0, 50, 16, C.frame);                 // outer frame
    P(1, 1, 48, 13, C.board);                 // board face
    P(1, 1, 48, 1, C.boardShade);             // top shade
    // marker tray along the bottom
    P(2, 14, 46, 2, C.frameBar);
    // faint scribble lines (goal text + progress bar)
    P(4, 4, 30, 1, C.ink);
    P(4, 6, 24, 1, C.inkFaint);
    P(4, 8, 20, 1, C.inkFaint);
    P(4, 9, 20, 2, "#3a3226");                // progress track
    P(4, 9, 8, 2, C.progress);                // progress fill
  });

  // ---- couch (150×40) -------------------------------------------------------
  def("couch", 30, 8, function (P) {
    P(0, 1, 30, 7, C.couchOutline);           // silhouette
    P(1, 2, 28, 5, C.couch);                  // seat body
    P(1, 2, 28, 1, C.cushionLight);           // back highlight
    P(3, 3, 11, 4, C.cushion);                // left cushion
    P(16, 3, 11, 4, C.cushion);               // right cushion
    P(3, 3, 11, 1, C.cushionLight);
    P(16, 3, 11, 1, C.cushionLight);
    P(27, 0, 3, 8, C.couchArm);               // right arm
    P(27, 0, 3, 1, C.couchOutline);
  });

  // ---- coffee machine (36×58) ------------------------------------------------
  def("coffee", 18, 29, function (P) {
    P(0, 1, 18, 27, C.machineOutline);        // cabinet
    P(1, 2, 16, 25, C.machine);
    P(1, 2, 16, 1, "#3a4a5c");                // top light
    P(2, 5, 3, 3, C.led);                     // red power LED
    P(3, 11, 12, 8, C.screen);                // display
    P(4, 13, 9, 1, C.screenLine);             // cyan line
    P(6, 21, 6, 5, C.slot);                   // drip slot
    P(6, 21, 6, 1, C.slotLine);
    // base / feet
    P(1, 27, 16, 2, C.machineDark);
    P(1, 27, 16, 1, C.machineOutline);
  });

  // ---- side table (50×28) ----------------------------------------------------
  def("side-table", 20, 11, function (P) {
    P(1, 0, 18, 3, C.sideTableOutline);       // tabletop
    P(2, 1, 16, 2, C.sideTable);
    P(2, 1, 16, 1, C.woodLight);
    P(7, 3, 1, 7, C.sideTableOutline);        // leg
    P(13, 3, 1, 7, C.sideTableOutline);
    // mug on top
    P(15, 3, 2, 2, C.mug);
    P(17, 4, 1, 1, C.mug);
  });

  // ---- beanbag (30×22) --------------------------------------------------------
  def("beanbag", 15, 11, function (P) {
    P(2, 1, 12, 9, C.beanbagOutline);         // blob
    P(3, 2, 10, 7, C.beanbag);
    P(4, 2, 6, 1, C.beanbagLight);            // highlight
    P(3, 8, 10, 1, C.beanbagDark);            // base shade
    P(6, 1, 4, 1, C.beanbagOutline);
  });

  // ---- cat (26×16) ------------------------------------------------------------
  def("cat", 13, 8, function (P) {
    P(9, 5, 4, 1, C.catOutline);              // tail
    P(9, 4, 4, 1, C.catBody);
    P(3, 4, 6, 3, C.catOutline);              // body
    P(4, 4, 5, 2, C.catBody);
    P(1, 1, 6, 5, C.catOutline);              // head
    P(2, 2, 4, 3, C.catHead);
    P(1, 0, 3, 2, C.catOutline);              // ears
    P(2, 0, 2, 1, C.catEar);
    P(5, 0, 2, 1, C.catEar);
    P(3, 3, 2, 1, C.catEye);                  // eye
  });

  // ---- server rack (36×46) -----------------------------------------------------
  def("server-rack", 18, 23, function (P) {
    P(0, 0, 18, 23, C.rackOutline);
    P(1, 1, 16, 21, C.rack);
    // three unit slots
    for (let i = 0; i < 3; i++) {
      const y = 3 + i * 7;
      P(3, y, 12, 5, C.slotBg);
      P(3, y, 12, 1, C.slotLine);
      P(13, y + 1, 1, 1, i === 0 ? C.green : i === 1 ? C.amber : C.cyan); // LED
    }
    P(1, 1, 16, 1, C.rackDark);
  });

  // ---- shelf (40×100) -----------------------------------------------------------
  def("shelf", 10, 25, function (P) {
    P(0, 0, 10, 25, C.shelfOutline);
    P(1, 1, 8, 23, C.shelfWood);
    // three book rows
    for (let r = 0; r < 3; r++) {
      const y = 3 + r * 7;
      P(2, y, 2, 5, C.book1);
      P(4, y, 2, 5, C.book2);
      P(6, y, 1, 5, C.book3);
      P(7, y, 2, 5, C.book4);
      P(2, y, 6, 1, C.shelfWood);   // shelf divider
    }
  });

  // ---- printer (40×30) -----------------------------------------------------------
  def("printer", 16, 12, function (P) {
    P(0, 1, 16, 10, C.printerOutline);
    P(1, 2, 14, 8, C.printer);
    P(1, 2, 14, 1, C.printerDark);
    P(3, 4, 10, 2, "#0a1118");                // output slot
    P(3, 4, 10, 1, C.slotLine);
    P(4, 8, 8, 2, C.paper);                   // paper tray
    P(4, 8, 8, 1, C.paperLine);
    P(13, 3, 1, 1, C.green);                  // LED
  });

  // ---- reception desk (56×24) -----------------------------------------------------
  def("reception-desk", 28, 12, function (P) {
    P(0, 2, 28, 8, C.woodOutline);
    P(1, 3, 26, 6, C.wood);
    P(1, 3, 26, 1, C.woodLight);
    P(3, 9, 3, 3, C.woodDark);                // legs
    P(22, 9, 3, 3, C.woodDark);
    P(12, 4, 5, 2, C.monitor);                // small screen
    P(13, 5, 3, 1, C.screenGlow);
  });

  // ---- reception chair (26×12) -----------------------------------------------------
  def("reception-chair", 13, 6, function (P) {
    P(3, 0, 7, 5, C.chairOutline);
    P(4, 1, 5, 3, C.chair);
    P(4, 4, 5, 1, C.chairOutline);
    P(5, 5, 1, 1, C.chairOutline);            // stem
    P(5, 5, 3, 1, "#000000");                 // base
  });

  // ---- plant, small (24×28) -----------------------------------------------------
  def("plant", 12, 14, function (P) {
    // leaves
    P(2, 1, 3, 6, C.leafOutline);
    P(3, 2, 1, 4, C.leaf);
    P(5, 0, 2, 7, C.leafOutline);
    P(6, 1, 1, 5, C.leafLight);
    P(7, 1, 3, 6, C.leafOutline);
    P(8, 2, 1, 4, C.leaf);
    // pot
    P(3, 9, 6, 5, C.potOutline);
    P(4, 10, 4, 3, C.pot);
    P(2, 8, 8, 1, C.potOutline);
  });

  // ---- plant, big planter (40×50) -------------------------------------------------
  def("plant-big", 16, 20, function (P) {
    P(3, 1, 4, 9, C.leafOutline);
    P(4, 2, 2, 7, C.leaf);
    P(6, 0, 4, 11, C.leafOutline);
    P(7, 1, 2, 9, C.leafLight);
    P(9, 1, 4, 9, C.leafOutline);
    P(10, 2, 2, 7, C.leaf);
    // planter box
    P(2, 12, 12, 8, C.sideTableOutline);
    P(3, 13, 10, 6, C.sideTable);
    P(3, 13, 10, 1, C.woodLight);
  });

  // ---- desk / workstation (90×42) -------------------------------------------------
  def("desk", 30, 14, function (P) {
    // desk surface
    P(0, 2, 30, 6, C.woodOutline);
    P(1, 3, 28, 4, C.wood);
    P(1, 3, 28, 1, C.woodLight);
    P(2, 7, 2, 5, C.woodOutline);             // legs
    P(26, 7, 2, 5, C.woodOutline);
    // monitor
    P(11, 0, 8, 5, C.monitorOutline);
    P(12, 1, 6, 3, C.monitor);
    P(13, 2, 4, 1, C.screen);
    P(13, 2, 4, 1, C.screenGlow);
    P(14, 5, 2, 1, C.monitorOutline);         // stand
    // keyboard
    P(7, 4, 10, 2, C.keyboard);
    // mug
    P(24, 4, 2, 2, C.mug);
  });

  // ---- desk chair (26×16) ---------------------------------------------------------
  def("desk-chair", 13, 8, function (P) {
    P(3, 0, 7, 6, C.chairOutline);
    P(4, 1, 5, 4, C.chair);
    P(4, 5, 5, 1, C.chairOutline);
    P(6, 6, 1, 2, C.chairOutline);            // stem
    P(4, 7, 5, 1, "#000000");                 // base
  });

  // ---- meeting table (150×70) -----------------------------------------------------
  def("meeting-table", 30, 14, function (P) {
    P(1, 0, 28, 14, C.tableOutline);          // rounded slab
    P(2, 1, 26, 12, C.table);
    P(2, 1, 26, 2, C.tableLight);             // top highlight
    // surface items: papers, mug, pen
    P(6, 5, 6, 3, C.paper);
    P(14, 5, 6, 3, C.paper);
    P(20, 4, 2, 2, C.mug);
    P(22, 8, 5, 1, C.amber);                  // pen
  });

  // ---- boss desk (104×46) ---------------------------------------------------------
  def("boss-desk", 26, 11, function (P) {
    P(0, 2, 26, 7, C.bossDeskOutline);
    P(1, 3, 24, 5, C.bossDesk);
    P(1, 3, 24, 1, C.woodLight);
    P(2, 8, 3, 3, C.bossDeskDark);            // legs
    P(21, 8, 3, 3, C.bossDeskDark);
    P(11, 0, 7, 4, C.monitorOutline);         // dual monitor
    P(12, 1, 5, 2, C.monitor);
    P(13, 2, 3, 1, C.screenGlow);
    P(8, 4, 11, 1, C.keyboard);
  });

  // ---------------------------------------------------------------------------
  function furnitureSVG(kind) {
    const k = KINDS[kind];
    if (!k) return null;
    const parts = [];
    function P(x, y, pw, ph, color, opacity) {
      parts.push(
        '<rect x="' + x + '" y="' + y + '" width="' + pw + '" height="' + ph +
        '" fill="' + color + '"' + (opacity != null ? ' opacity="' + opacity + '"' : "") + "/>"
      );
    }
    k.draw(P);
    return (
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + k.gw + '" height="' + k.gh +
      '" viewBox="0 0 ' + k.gw + ' ' + k.gh + '" shape-rendering="crispEdges" aria-hidden="true">' +
      parts.join("") +
      "</svg>"
    );
  }

  AO.PixiFurniture = {
    svg: furnitureSVG,
    kinds: Object.keys(KINDS),
    grid: function (kind) { return KINDS[kind] || null; }
  };
})();

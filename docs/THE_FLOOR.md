# The Floor — PixiJS 2.5D office layer

> **Status:** shipped behind a feature switch. Default renderer is **DOM**;
> the Pixi layer is **optional** and gray-gated via `?renderer=pixi`.

"The Floor" is the 2.5D pixel-art office rendered with PixiJS v7.4.2 (MIT),
replacing the flat DOM `office/char/ambience` layers with a WebGL scene while
the DOM renderer keeps driving the HUD, panels and inspector. It is a visual
upgrade, not a new engine: it reads `world.agents` / `world.tasks` and never
writes back to the simulation.

## Renderer selection

`src/pixi/fallback.js` resolves the renderer from three inputs, in order:

| Priority | Source | Notes |
|---|---|---|
| 1 | URL `?renderer=dom\|pixi` | session-only, never persisted |
| 2 | `localStorage["agent-office.renderer.v1"]` | set by `select("pixi"\|"dom")` |
| 3 | default | `dom` |

Invalid values (`pixi2`, empty, `__proto__`, …) force `dom` and are cleared.
`pixi` also degrades to `dom` (never crashes) when either is true:

- WebGL is unavailable (`reason: "no-webgl"`), or
- the user prefers reduced motion (`reason: "reduced-motion"` — per plan §4.1
  "reduced-motion 全部回 DOM", not §6's in-place degrade).

`?fx=off` disables all five moments regardless of renderer.

## Architecture

```
vendor/pixi.min.js        PixiJS 7.4.2 (MIT; attributed in README)
src/pixi/app.js           AO.PixiApp — Application factory (1000×620, res 2)
src/pixi/assets.js        AO.PixiAssets — per-rasterize texture cache
src/pixi/furniture.js     async furniture rasterization (offscreen canvas)
src/pixi/fallback.js      AO.PixiFallback — pure renderer decision (no DOM)
src/pixi/camera.js        AO.PixiCamera — focus/reset, reduced-motion aware
src/pixi/lighting.js      AO.PixiLighting — day/night lightmap, no blur
src/pixi/fx.js            AO.PixiFx — five moments + diffing observer
src/pixi/scene.js         AO.PixiScene — sprite/overlay graph, hitTest, sync
src/pixi/renderer.js      AO.OfficeRenderer — the façade over the scene
```

`AO.OfficeRenderer.create(opts)` takes `{ width, height, resolution=2,
preserveDrawingBuffer, autoTicker, fxEnabled, reducedMotion }`. The production
path uses `autoTicker: true`; the headless harness drives `update(dt)`
manually with `autoTicker: false`.

### Five moments (`src/pixi/fx.js`)

| moment | trigger | effect |
|---|---|---|
| `dispatch` | task assigned | beam from the sprint board to the assignee + moving dot |
| `done` | task completed | shockwave ring + particles at the assignee |
| `blocked` | task blocked | red full-frame flash (fades out) |
| `merge` | all tasks done | `MERGED` stamp + warm light wash |
| `celebrate` | sprint finished | `SHIP IT` stamp + burst trio |

Moments are detected by diffing task statuses in `observe(world)` — a task's
same status transition fires **once** (prev-status dedupe), so the counts stay
correct even if the same world is synced repeatedly.

### Camera, lighting, fx

- **Camera** — `focus(agent)` pushes to ~1.04× and `reset()` returns to 1.0;
  under reduced motion it never pushes (jumps straight to target, no easing).
- **Lighting** — day/night light overlay + additive screen/lamp glows, applied
  without blur so the pixel layer stays crisp.
- **Fx** — five moments, each with a `dur`; `?fx=off` or `reducedMotion` makes
  them instant/disabled.

## Fallback and lifecycle

- **WebGL loss** — `webglcontextlost` is `preventDefault`-ed, then Pixi is torn
  down cleanly and the app falls back to DOM. A failure never leaves a
  half-broken canvas.
- **`renderer.destroy()`** — removes the canvas (`removeView=true`) and children
  but deliberately does **not** pass `texture:true / baseTexture:true`, so the
  shared texture cache survives and a `dom → pixi → dom` switch re-rasterizes
  cleanly (no black-on-re-entry).
- **Sprint board ownership** — the board lives in a dedicated overlay container
  that furniture rebuild does not clear, so it survives async re-rasterization.

## Testing

- `dev-pixi.html` — three-way self-check: `[pixi]`, `[dom]`, `[webgl-fail]`,
  covering the decision matrix, persistence, lifecycle switches, five-moment
  triggers, pixel-crispness and zero remote requests.
- `dev-pixi-m2.html` — M2-only page asserting `hasM3=false` and a clean run
  (guards against a silent M3 regression from load-order changes).
- `dev-pixi-m3.html` — camera/lighting/fx + explicit moment deltas.
- `dev-blocked-check.html` — engine blocker-holds-6-ticks regression.
- `scripts/browser_suite.py --smoke` — runs all of the above plus the DOM pages.
- `tests/test_fallback.py` — fallback unit tests.

Acceptance on main: smoke **12/12**, `python3 -m unittest discover -s tests`
**161 OK / 1 skipped** (the skipped case is a Node<18-only unrelated test).

## Known limitations

- **Static layers are baked once (`cacheAsBitmap`).** The `bg` and `room`
  layers are `cacheAsBitmap`, so the ~30 background vector Graphics and the
  furniture sprites rasterize once into a single texture instead of
  re-tessellating every frame. The bake is **NEAREST** (verified at runtime:
  both cache textures report `scaleMode === 0`), so pixels stay crisp at 1.0×
  and at the 1.04× camera push — no linear-filter grey edge. On software GL
  (SwiftShader) a clean 5 s full-step sample went 154 fps (no cache) → 357 fps
  (baked), a 2.3× win at identical pixels — no resolution, fx or renderer
  change, so it is
  an optimization, not a renderer downgrade. A clean reproducible **30 s**
  capture is not a headless number: SwiftShader + virtual-time budget pollute
  the segments (a measured "30 s" loop ran 56 s wall with segments [377, 78]),
  so "stable over 40 s" is not claimed and sustained 30 s FPS remains a
  real-GPU M5 check. The earlier "30 s collapse" was diagnosed as software-GL
  throttling; measurement shows the pure-CPU baseline is flat (not thermal)
  and the scene is flat (no leak) — the win is purely removing per-frame
  re-tessellation. The bake goes through `bakeStatic` (a `false`→`true`
  toggle) because Pixi's setter early-returns on an unchanged value; that
  guarantees a future resize / re-theme / second rebuild re-bakes instead of
  showing a stale texture.
- **Default is DOM.** Pixi is opt-in; there is no plan to flip the default
  until the M5 real-device pass is done.
- The Pixi layer renders the actor/office world only; HUD, panels, chat and
  inspectors remain DOM and are the source of truth for selection.

## M5 (not yet tagged)

- Real-device visual pass (Chrome + Safari, `dom` and `pixi`, all five moments,
  reduced-motion).
- 30 s continuous FPS on real hardware (the headless number above is
  SwiftShader-throttled and not a substitute).
- Screenshots for the docs.

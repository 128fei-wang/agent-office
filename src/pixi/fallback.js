(function () {
  "use strict";
  const AO = window.AgentOffice;

  // fallback.js — M4 renderer selection + feature switch (ANIMATION-PIXI-PLAN.md §4).
  //
  // Decides DOM vs Pixi for the world layer. The decision is PURE: `resolve`
  // takes URL params + a capability snapshot and returns {renderer, fx,
  // reducedMotion, reason} without touching the DOM. `apply` wraps it and
  // clears an invalid stored choice; `select` persists a validated choice.
  //
  // Rules (plan §4.1 / §4.2 / §6, refined by M4 acceptance):
  //   priority: URL ?renderer=dom|pixi  >  localStorage  >  default dom
  //   ?renderer=dom    → force DOM (session-only; does NOT write storage)
  //   ?renderer=pixi   → Pixi, but only if WebGL is available and reduced-motion
  //                      is off; otherwise fall back to DOM (no crash).
  //   invalid value    → DOM, and the invalid stored choice is cleared.
  //                      (URL values never write storage, so they cannot corrupt it.)
  //   ?fx=off          → fx disabled regardless of renderer
  //   ?webgl=fail      → force WebGL "unavailable" (test hook for the fallback path)
  //   no param         → stored choice (if valid), else default "dom"
  //   reduced-motion   → always DOM (plan: reduced-motion 全部回 DOM)

  const KEY = "agent-office.renderer.v1";
  const VALID = ["dom", "pixi"];

  function valid(v) {
    return VALID.indexOf(v) !== -1;
  }

  function urlGet(name) {
    try {
      if (typeof location === "undefined" || !location.search) return null;
      return new URLSearchParams(location.search).get(name);
    } catch (e) {
      return null;
    }
  }

  function canWebGL() {
    try {
      if (typeof document === "undefined") return false;
      // Test hook: ?webgl=fail forces the "WebGL unavailable" fallback path so
      // the DOM-fallback behaviour can be exercised on a WebGL-capable machine.
      if (urlGet("webgl") === "fail") return false;
      if (typeof window !== "undefined" && window.__forceWebGLFail) return false;
      const c = document.createElement("canvas");
      return !!(
        window.WebGLRenderingContext &&
        (c.getContext("webgl") || c.getContext("experimental-webgl"))
      );
    } catch (e) {
      return false;
    }
  }

  function reducedMotion() {
    try {
      return !!(
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      );
    } catch (e) {
      return false;
    }
  }

  function readStored() {
    try {
      return window.localStorage ? window.localStorage.getItem(KEY) : null;
    } catch (e) {
      return null;
    }
  }

  function clearStored() {
    try {
      if (!window.localStorage) return false;
      window.localStorage.removeItem(KEY);
      return true;
    } catch (e) {
      return false;
    }
  }

  function persist(choice) {
    try {
      if (!window.localStorage) return false;
      if (!valid(choice)) return false;
      window.localStorage.setItem(KEY, choice);
      return true;
    } catch (e) {
      return false;
    }
  }

  // Pure decision. params: {get(name)->string|null}; caps: {webgl, reducedMotion, stored}.
  function resolve(params, caps) {
    const get = (params && params.get) ? params.get.bind(params) : function () { return null; };
    const webgl = !!(caps && caps.webgl);
    const rm = !!(caps && caps.reducedMotion);
    const rawStored = caps && caps.stored;
    const stored = valid(rawStored) ? rawStored : null;

    const param = get("renderer");
    const fx = get("fx") !== "off";

    // `choose` maps a *valid* requested renderer onto the capability reality:
    // pixi degrades to dom on no-webgl / reduced-motion, never crashes.
    let renderer, reason;
    function choose(choice, why) {
      if (choice === "pixi") {
        if (!webgl) { renderer = "dom"; reason = "no-webgl"; }
        else if (rm) { renderer = "dom"; reason = "reduced-motion"; }
        else { renderer = "pixi"; reason = why; }
      } else {
        renderer = "dom";
        reason = why;
      }
    }

    if (param === "dom" || param === "pixi") {
      choose(param, "param");
    } else if (param !== null) {
      // Any other value (pixi2, "", __proto__, …) is invalid → force DOM.
      renderer = "dom";
      reason = "invalid-param";
    } else if (stored !== null) {
      choose(stored, "stored");
    } else {
      renderer = "dom";
      reason = "default";
    }

    return { renderer: renderer, fx: fx, reducedMotion: rm, reason: reason };
  }

  // Resolve + clear an invalid stored choice. URL params are session-only and
  // are never persisted, so an explicit ?renderer= cannot corrupt storage.
  function apply(params, caps) {
    const decision = resolve(params, caps);
    if (caps && caps.stored != null && !valid(caps.stored)) {
      clearStored();
    }
    return decision;
  }

  // Persist a *validated* choice (the "select/灰度" mechanism). Invalid input
  // clears the stored value (defensive) and returns false.
  function select(choice) {
    if (!valid(choice)) { clearStored(); return false; }
    return persist(choice);
  }

  // Real capability snapshot from the live environment.
  function detect() {
    return { webgl: canWebGL(), reducedMotion: reducedMotion(), stored: readStored() };
  }

  AO.PixiFallback = {
    KEY: KEY,
    VALID: VALID,
    canWebGL: canWebGL,
    reducedMotion: reducedMotion,
    readStored: readStored,
    clearStored: clearStored,
    persist: persist,
    select: select,
    resolve: resolve,
    apply: apply,
    detect: detect
  };
})();

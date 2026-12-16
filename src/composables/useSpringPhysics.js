/**
 * SITE-FORGE — useSpringPhysics.
 *
 * Motion for panels, drawers, toasts and the APK frame comes from a real
 * spring solver:
 *
 *     F = -k (x − target) − c v
 *     a = F / m
 *     semi-implicit Euler:  v ← v + a·Δt ;  x ← x + v·Δt
 *
 * (`v` is updated before `x`, which is what makes it semi-implicit and stable
 * for stiff springs at frame-rate timesteps.)
 *
 * Steps are sub-divided so a slow frame never destabilises the solver, and
 * `prefers-reduced-motion: reduce` short-circuits every spring to its target
 * (no animation), which is also what the CSS and the WebGL underlay do.
 */
import { ref, onBeforeUnmount, getCurrentInstance } from 'vue';

export const SPRING_PRESETS = Object.freeze({
  panel: { stiffness: 320, damping: 34, mass: 1 }, // drawer / side panel
  pop: { stiffness: 520, damping: 30, mass: 0.9 }, // toasts, chips
  frame: { stiffness: 240, damping: 28, mass: 1.1 }, // device frame resize
  settle: { stiffness: 180, damping: 26, mass: 1 }, // gentle content settle
  snap: { stiffness: 700, damping: 42, mass: 0.8 }, // quick tap feedback
});

const MAX_SUBSTEP_SECONDS = 1 / 240;
const DEFAULT_REST_SPEED = 0.02; // units/second
const DEFAULT_REST_DELTA = 0.01; // units
const MAX_FRAME_SECONDS = 0.064; // never simulate more than ~64 ms of a stalled tab in one go

/**
 * Advance one spring state with semi-implicit Euler.
 * Pure function — mutates and returns `state` ({ x, v }).
 *
 * @param {{x:number, v:number}} state
 * @param {number} target
 * @param {{stiffness:number, damping:number, mass:number}} config
 * @param {number} dtSeconds  frame delta in seconds (clamped internally)
 * @returns {{x:number, v:number, settled:boolean, iterations:number}}
 */
export function stepSpring(state, target, config, dtSeconds) {
  const stiffness = Number.isFinite(config.stiffness) && config.stiffness > 0 ? config.stiffness : 240;
  const damping = Number.isFinite(config.damping) && config.damping >= 0 ? config.damping : 28;
  const mass = Number.isFinite(config.mass) && config.mass > 0 ? config.mass : 1;
  const restDelta = Number.isFinite(config.restDelta) ? config.restDelta : DEFAULT_REST_DELTA;
  const restSpeed = Number.isFinite(config.restSpeed) ? config.restSpeed : DEFAULT_REST_SPEED;

  let dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
  if (dt > MAX_FRAME_SECONDS) dt = MAX_FRAME_SECONDS;
  let iterations = 0;

  while (dt > 1e-9) {
    const h = Math.min(dt, MAX_SUBSTEP_SECONDS);
    // Hooke's law + viscous damping:
    //   a = (-k·(x − target) − c·v) / m
    const displacement = state.x - target;
    const force = -stiffness * displacement - damping * state.v;
    const acceleration = force / mass;
    // Semi-implicit Euler: update velocity first, then position with the new velocity.
    state.v += acceleration * h;
    state.x += state.v * h;
    dt -= h;
    iterations += 1;
  }

  const settled = Math.abs(state.x - target) <= restDelta && Math.abs(state.v) <= restSpeed;
  if (settled) {
    state.x = target;
    state.v = 0;
  }
  return { x: state.x, v: state.v, settled, iterations };
}

/** Read the user's reduced-motion preference (false when unavailable). */
export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Create a standalone spring (no Vue required) — useful for canvas loops
 * and for unit tests.
 */
export function createSpring(options = {}) {
  const preset = SPRING_PRESETS[options.preset] || null;
  const config = {
    stiffness: options.stiffness ?? preset?.stiffness ?? 240,
    damping: options.damping ?? preset?.damping ?? 28,
    mass: options.mass ?? preset?.mass ?? 1,
  };
  const state = { x: Number.isFinite(options.value) ? options.value : 0, v: 0 };
  let target = Number.isFinite(options.target) ? options.target : state.x;
  let lastSettled = false;

  return {
    config,
    get value() {
      return state.x;
    },
    get velocity() {
      return state.v;
    },
    get target() {
      return target;
    },
    get settled() {
      return lastSettled;
    },
    setTarget(next) {
      target = Number.isFinite(next) ? next : target;
    },
    snap(next) {
      if (Number.isFinite(next)) target = next;
      state.x = target;
      state.v = 0;
      lastSettled = true;
    },
    /** Advance by dtSeconds. Returns true while still moving. */
    step(dtSeconds, opts = {}) {
      if (opts.reducedMotion) {
        state.x = target;
        state.v = 0;
        lastSettled = true;
        return false;
      }
      const res = stepSpring(state, target, config, dtSeconds);
      lastSettled = res.settled;
      return !res.settled;
    },
    /** Spring from `from` to `to` in one step (for interpolation helpers). */
    interpolate(from, to, dtSeconds, opts = {}) {
      if (opts.reducedMotion) return to;
      state.x = from;
      state.v = 0;
      target = to;
      let remaining = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
      let guard = 0;
      while (remaining > 1e-9 && guard < 600) {
        const slice = Math.min(remaining, 1 / 60);
        stepSpring(state, target, config, slice);
        remaining -= slice;
        guard += 1;
        if (Math.abs(state.x - target) <= DEFAULT_REST_DELTA && Math.abs(state.v) <= DEFAULT_REST_SPEED) break;
      }
      return state.x;
    },
  };
}

/**
 * Vue composable — a reactive spring driven by requestAnimationFrame.
 *
 * @param {object} [options]
 * @param {number} [options.initial=0]
 * @param {string} [options.preset='panel'] one of SPRING_PRESETS
 * @param {number} [options.stiffness]
 * @param {number} [options.damping]
 * @param {number} [options.mass]
 * @param {(value:number)=>void} [options.onUpdate]
 * @param {()=>void} [options.onRest]
 */
export function useSpringPhysics(options = {}) {
  const preset = SPRING_PRESETS[options.preset] || SPRING_PRESETS.panel;
  const config = {
    stiffness: options.stiffness ?? preset.stiffness,
    damping: options.damping ?? preset.damping,
    mass: options.mass ?? preset.mass,
  };

  const value = ref(Number.isFinite(options.initial) ? options.initial : 0);
  const velocity = ref(0);
  const target = ref(value.value);
  const moving = ref(false);
  const reducedMotion = ref(prefersReducedMotion());

  let rafId = 0;
  let lastTime = 0;
  let disposed = false;
  const state = { x: value.value, v: 0 };

  let mediaQuery = null;
  const onMotionChange = (event) => {
    reducedMotion.value = Boolean(event.matches);
    if (reducedMotion.value) snapTo(target.value);
  };
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      if (typeof mediaQuery.addEventListener === 'function') mediaQuery.addEventListener('change', onMotionChange);
      else if (typeof mediaQuery.addListener === 'function') mediaQuery.addListener(onMotionChange);
    } catch {
      mediaQuery = null;
    }
  }

  function publish() {
    value.value = state.x;
    velocity.value = state.v;
    if (typeof options.onUpdate === 'function') options.onUpdate(state.x);
  }

  function stopLoop() {
    if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    rafId = 0;
    lastTime = 0;
    moving.value = false;
  }

  function tick(timestamp) {
    if (disposed) return;
    if (!lastTime) lastTime = timestamp;
    const dt = Math.min(Math.max((timestamp - lastTime) / 1000, 0), MAX_FRAME_SECONDS);
    lastTime = timestamp;
    const res = stepSpring(state, target.value, config, dt);
    publish();
    if (res.settled || reducedMotion.value) {
      rafId = 0;
      lastTime = 0;
      moving.value = false;
      if (typeof options.onRest === 'function') options.onRest();
      return;
    }
    rafId = requestAnimationFrame(tick);
  }

  function ensureLoop() {
    if (disposed) return;
    if (reducedMotion.value) {
      state.x = target.value;
      state.v = 0;
      publish();
      moving.value = false;
      if (typeof options.onRest === 'function') options.onRest();
      return;
    }
    if (typeof requestAnimationFrame !== 'function') {
      state.x = target.value;
      state.v = 0;
      publish();
      return;
    }
    moving.value = true;
    if (!rafId) {
      lastTime = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  /** Spring toward a new target. */
  function springTo(next) {
    if (!Number.isFinite(next)) return;
    target.value = next;
    ensureLoop();
  }

  /** Jump immediately to a value (no animation). */
  function snapTo(next) {
    if (Number.isFinite(next)) target.value = next;
    state.x = target.value;
    state.v = 0;
    stopLoop();
    publish();
  }

  /** Give the spring an initial velocity (e.g. from a drag release) and continue to target. */
  function impulse(velocityPerSecond) {
    if (!Number.isFinite(velocityPerSecond)) return;
    state.v = velocityPerSecond;
    ensureLoop();
  }

  function cancel() {
    stopLoop();
  }

  function dispose() {
    disposed = true;
    stopLoop();
    if (mediaQuery) {
      try {
        if (typeof mediaQuery.removeEventListener === 'function') mediaQuery.removeEventListener('change', onMotionChange);
        else if (typeof mediaQuery.removeListener === 'function') mediaQuery.removeListener(onMotionChange);
      } catch { /* ignore */ }
      mediaQuery = null;
    }
  }

  if (getCurrentInstance()) {
    onBeforeUnmount(dispose);
  }

  return {
    value,
    velocity,
    target,
    moving,
    reducedMotion,
    config,
    springTo,
    snapTo,
    impulse,
    cancel,
    dispose,
    /** Test hook: advance the simulation deterministically without rAF. */
    stepManual(dtSeconds) {
      const res = stepSpring(state, target.value, config, dtSeconds);
      publish();
      return res;
    },
  };
}

/**
 * Create a spring-interpolated numeric tween helper (no Vue):
 * returns a function that samples the spring at time t (seconds).
 * Used for CSS transform values such as drawer offsets.
 */
export function springSample(from, to, elapsedSeconds, config = SPRING_PRESETS.panel, opts = {}) {
  if (opts.reducedMotion) return to;
  const spring = createSpring({ ...config, value: from });
  spring.setTarget(to);
  // Deterministic fixed-step sampling so the value is a pure function of time.
  const stepSize = 1 / 120;
  let t = Math.max(0, Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0);
  let guard = 0;
  while (t > 1e-9 && guard < 2000) {
    const slice = Math.min(t, stepSize);
    spring.step(slice);
    t -= slice;
    guard += 1;
  }
  return spring.value;
}

/** Damping ratio ζ = c / (2·√(k·m)) — used to label spring presets in the UI. */
export function dampingRatio(config) {
  const { stiffness = 240, damping = 28, mass = 1 } = config || {};
  return damping / (2 * Math.sqrt(stiffness * mass));
}

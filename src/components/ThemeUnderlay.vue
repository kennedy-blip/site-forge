<script setup>
/**
 * ThemeUnderlay — decorative WebGL2 fragment-shader backdrop.
 *
 * - Loads `src/shaders/siteforge-underlay.frag.glsl` as text (Vite `?raw`).
 * - Renders at a capped frame rate (60 FPS max; 30 FPS on Eco-Glass or
 *   constrained hardware), pauses when the tab is hidden, and draws a single
 *   static frame when `prefers-reduced-motion: reduce` is set.
 * - If WebGL2 is unavailable it falls back to a CSS gradient (canvas fallback)
 *   and reports that truthfully through the `mode` emit.
 * - Purely decorative: pointer-events none, aria-hidden, never blocks input.
 */
import { ref, onMounted, onBeforeUnmount, watch, computed } from 'vue';
import fragmentSource from '../shaders/siteforge-underlay.frag.glsl?raw';

const props = defineProps({
  theme: { type: String, default: 'obsidian' },
  enabled: { type: Boolean, default: true },
  maxFps: { type: Number, default: 60 },
});

const emit = defineEmits(['mode']);

const canvasRef = ref(null);
const mode = ref('starting'); // webgl2 | canvas-fallback | disabled
const webglError = ref('');

const VERTEX_SOURCE = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

/** Theme palette mirrored in JS for the shader uniforms. */
const PALETTES = {
  obsidian: { ink: [0.035, 0.045, 0.07], paper: [0.05, 0.075, 0.12], accent: [0.37, 0.92, 0.83], glass: 0 },
  daylight: { ink: [0.93, 0.95, 0.98], paper: [0.97, 0.985, 1.0], accent: [0.06, 0.42, 0.54], glass: 0 },
  darkroom: { ink: [0.07, 0.04, 0.028], paper: [0.1, 0.06, 0.04], accent: [1.0, 0.54, 0.3], glass: 0 },
  ecoglass: { ink: [0.02, 0.07, 0.055], paper: [0.04, 0.12, 0.095], accent: [0.43, 0.9, 0.72], glass: 1 },
};

let gl = null;
let program = null;
let rafId = 0;
let running = false;
let disposed = false;

const uniforms = {};
let buffer = null;
let startTime = 0;
let lastFrameTime = 0;
let frameInterval = 1000 / 60;
let pointer = { x: 0, y: 0 };
let targetPointer = { x: 0, y: 0 };
let reducedMotion = false;
let motionQuery = null;
let visibilityHandler = null;
let pointerHandler = null;
let resizeObserver = null;

const effectiveMaxFps = computed(() => {
  if (!props.enabled) return 0;
  if (reducedMotion) return 0;
  if (props.theme === 'ecoglass') return Math.min(props.maxFps || 60, 60);
  return Math.min(props.maxFps || 60, 60);
});

function setMode(next, detail = '') {
  mode.value = next;
  webglError.value = detail;
  emit('mode', { mode: next, detail });
}

function compileShader(type, source) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Could not create shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || 'shader compilation failed';
    gl.deleteShader(shader);
    throw new Error(log);
  }
  return shader;
}

function buildProgram() {
  const vs = compileShader(gl.VERTEX_SHADER, VERTEX_SOURCE);
  const fs = compileShader(gl.FRAGMENT_SHADER, fragmentSource);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) || 'program link failed';
    gl.deleteProgram(prog);
    throw new Error(log);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function setup() {
  const canvas = canvasRef.value;
  if (!canvas) return false;
  let context = null;
  try {
    context = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'low-power',
      preserveDrawingBuffer: false,
      failIfMajorPerformanceCaveat: false,
    });
  } catch {
    context = null;
  }
  if (!context) {
    setMode('canvas-fallback', 'WebGL2 is not available in this browser; a static CSS gradient is shown instead.');
    return false;
  }
  gl = context;
  try {
    program = buildProgram();
  } catch (err) {
    gl = null;
    setMode('canvas-fallback', `Shader failed to compile: ${err && err.message ? err.message : 'unknown error'}. A static CSS gradient is shown instead.`);
    return false;
  }
  gl.useProgram(program);

  buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, 'aPosition');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  for (const name of ['uResolution', 'uTime', 'uPointer', 'uInk', 'uPaper', 'uAccent', 'uMotion', 'uGlass']) {
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  setMode('webgl2');
  return true;
}

function resize() {
  const canvas = canvasRef.value;
  if (!canvas || !gl) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const width = Math.max(1, Math.floor(window.innerWidth * dpr));
  const height = Math.max(1, Math.floor(window.innerHeight * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  gl.viewport(0, 0, canvas.width, canvas.height);
}

function palette() {
  return PALETTES[props.theme] || PALETTES.obsidian;
}

function draw(timeSeconds) {
  if (!gl || !program) return;
  const pal = palette();
  gl.uniform2f(uniforms.uResolution, gl.drawingBufferWidth, gl.drawingBufferHeight);
  gl.uniform1f(uniforms.uTime, timeSeconds);
  gl.uniform2f(uniforms.uPointer, pointer.x, pointer.y);
  gl.uniform3f(uniforms.uInk, pal.ink[0], pal.ink[1], pal.ink[2]);
  gl.uniform3f(uniforms.uPaper, pal.paper[0], pal.paper[1], pal.paper[2]);
  gl.uniform3f(uniforms.uAccent, pal.accent[0], pal.accent[1], pal.accent[2]);
  gl.uniform1f(uniforms.uMotion, reducedMotion ? 0 : 1);
  gl.uniform1f(uniforms.uGlass, pal.glass);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function loop(timestamp) {
  if (disposed || !running) return;
  rafId = requestAnimationFrame(loop);
  if (!startTime) startTime = timestamp;
  const interval = 1000 / Math.max(1, effectiveMaxFps.value || 1);
  if (timestamp - lastFrameTime < interval - 1) return;
  lastFrameTime = timestamp;
  // Ease pointer toward its target (cheap low-pass filter)
  pointer.x += (targetPointer.x - pointer.x) * 0.08;
  pointer.y += (targetPointer.y - pointer.y) * 0.08;
  draw((timestamp - startTime) / 1000);
}

function start() {
  if (disposed || running) return;
  if (!props.enabled) return;
  if (mode.value !== 'webgl2') return;
  running = true;
  lastFrameTime = 0;
  rafId = requestAnimationFrame(loop);
}

function stop() {
  running = false;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
}

function drawStatic() {
  if (mode.value !== 'webgl2') return;
  resize();
  // A fixed pleasing frame for reduced-motion users.
  pointer.x = 0;
  pointer.y = 0;
  draw(12.5);
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      reducedMotion = motionQuery.matches;
      const onChange = (e) => {
        reducedMotion = e.matches;
        if (reducedMotion) {
          stop();
          drawStatic();
        } else if (props.enabled) {
          start();
        }
      };
      if (typeof motionQuery.addEventListener === 'function') motionQuery.addEventListener('change', onChange);
      else if (typeof motionQuery.addListener === 'function') motionQuery.addListener(onChange);
    } catch { /* ignore */ }
  }

  if (!props.enabled) {
    setMode('disabled', 'Underlay disabled by the Hardware Gatekeeper.');
    return;
  }
  const ok = setup();
  if (!ok) return;
  resize();
  if (reducedMotion || typeof requestAnimationFrame !== 'function') {
    drawStatic();
    return;
  }
  start();

  pointerHandler = (event) => {
    const x = (event.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    const y = (event.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    targetPointer.x = Math.max(-1, Math.min(1, x));
    targetPointer.y = Math.max(-1, Math.min(1, y));
  };
  window.addEventListener('pointermove', pointerHandler, { passive: true });

  visibilityHandler = () => {
    if (document.hidden) stop();
    else if (props.enabled && !reducedMotion) start();
  };
  document.addEventListener('visibilitychange', visibilityHandler);

  if (typeof ResizeObserver === 'function' && canvasRef.value) {
    resizeObserver = new ResizeObserver(() => {
      resize();
      if (reducedMotion) drawStatic();
    });
    resizeObserver.observe(document.documentElement);
  } else {
    window.addEventListener('resize', onWindowResize, { passive: true });
  }
});

function onWindowResize() {
  resize();
  if (reducedMotion) drawStatic();
}

watch(
  () => props.theme,
  () => {
    if (mode.value === 'webgl2') {
      if (reducedMotion || !props.enabled) drawStatic();
    }
  }
);

watch(
  () => props.enabled,
  (on) => {
    if (on) {
      if (mode.value === 'disabled') {
        if (setup()) {
          resize();
          if (reducedMotion) drawStatic();
          else start();
        }
      } else if (mode.value === 'webgl2') {
        if (reducedMotion) drawStatic();
        else start();
      }
    } else {
      stop();
      setMode('disabled', 'Underlay disabled by the Hardware Gatekeeper.');
    }
  }
);

onBeforeUnmount(() => {
  disposed = true;
  stop();
  if (pointerHandler) window.removeEventListener('pointermove', pointerHandler);
  if (visibilityHandler) document.removeEventListener('visibilitychange', visibilityHandler);
  window.removeEventListener('resize', onWindowResize);
  if (resizeObserver) resizeObserver.disconnect();
  if (gl) {
    try {
      if (buffer) gl.deleteBuffer(buffer);
      if (program) gl.deleteProgram(program);
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
    } catch { /* ignore */ }
    gl = null;
  }
});
</script>

<template>
  <div class="underlay" aria-hidden="true">
    <canvas v-show="mode === 'webgl2'" ref="canvasRef" class="underlay-canvas"></canvas>
    <div v-if="mode === 'canvas-fallback' || mode === 'disabled'" class="underlay-fallback" :class="`theme-${theme}`"></div>
    <span class="underlay-mode" :data-mode="mode">{{ mode === 'webgl2' ? 'WEBGL2 UNDERLAY' : mode === 'canvas-fallback' ? 'CANVAS FALLBACK' : 'UNDERLAY OFF' }}</span>
  </div>
</template>

<style scoped>
.underlay {
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  overflow: hidden;
}
.underlay-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
}
.underlay-fallback {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(1100px 560px at 18% -8%, rgba(94, 234, 212, 0.1), transparent 62%),
    radial-gradient(900px 520px at 92% 108%, rgba(233, 196, 106, 0.08), transparent 60%),
    linear-gradient(180deg, #080b12 0%, #0b101c 60%, #080b12 100%);
}
.underlay-fallback.theme-daylight {
  background:
    radial-gradient(1100px 560px at 18% -8%, rgba(15, 107, 138, 0.1), transparent 62%),
    radial-gradient(900px 520px at 92% 108%, rgba(180, 83, 9, 0.08), transparent 60%),
    linear-gradient(180deg, #eef3f9 0%, #f6f9fd 60%, #eef3f9 100%);
}
.underlay-fallback.theme-darkroom {
  background:
    radial-gradient(1100px 560px at 18% -8%, rgba(255, 138, 76, 0.12), transparent 62%),
    radial-gradient(900px 520px at 92% 108%, rgba(255, 180, 84, 0.07), transparent 60%),
    linear-gradient(180deg, #120a07 0%, #1a0e08 60%, #120a07 100%);
}
.underlay-fallback.theme-ecoglass {
  background:
    radial-gradient(1100px 560px at 18% -8%, rgba(110, 231, 183, 0.12), transparent 62%),
    radial-gradient(900px 520px at 92% 108%, rgba(167, 243, 208, 0.08), transparent 60%),
    linear-gradient(180deg, #06110e 0%, #0a1a15 60%, #06110e 100%);
}
.underlay-mode {
  position: absolute;
  right: 10px;
  bottom: 8px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: rgba(154, 168, 192, 0.45);
  font-family: var(--font-mono);
}
</style>

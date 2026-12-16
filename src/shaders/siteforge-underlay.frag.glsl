#version 300 es
// SITE-FORGE ambient underlay — WebGL2 fragment shader.
// Decorative only: it sits behind the workspace (pointer-events: none) and
// never intercepts input. The application is fully usable without it.
precision highp float;

uniform vec2 uResolution;   // drawing buffer size in pixels
uniform float uTime;        // seconds, capped at 60 FPS by the host loop
uniform vec2 uPointer;      // normalized pointer/tilt, -1..1
uniform vec3 uInk;          // theme ink color
uniform vec3 uPaper;        // theme paper color
uniform vec3 uAccent;       // theme accent color
uniform float uMotion;      // 1.0 = animated, 0.0 = reduced motion (static frame)
uniform float uGlass;       // 1.0 = eco-glass (low energy), 0.0 = standard

out vec4 outColor;

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
    mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float value = 0.0;
  float amplitude = 0.5;
  for (int i = 0; i < 4; i++) {
    value += amplitude * noise(p);
    p *= 2.03;
    amplitude *= 0.5;
  }
  return value;
}

void main() {
  vec2 uv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
  vec2 aspect = vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
  vec2 p = (uv - 0.5) * aspect;

  float t = uTime * uMotion * (1.0 - 0.5 * uGlass);

  // Slow topographic drift in the ink field.
  float field = fbm(p * 2.2 + vec2(t * 0.03, -t * 0.02));
  float ridges = fbm(p * 4.4 - vec2(t * 0.015, t * 0.025));

  // Soft vignette toward the paper tone with an accent glow near the pointer.
  vec3 base = mix(uInk * 0.72, uInk * 1.38, field * 0.85 + ridges * 0.15);
  float vignette = smoothstep(0.95, 0.25, length(p));
  base = mix(uInk * 0.55, base, vignette);

  vec2 pointerPos = uPointer * aspect * 0.42;
  float glow = exp(-distance(p, pointerPos) * 3.4);
  float contour = smoothstep(0.62, 0.66, ridges) * 0.10;
  base += uAccent * (glow * 0.16 + contour * (0.4 + 0.6 * uMotion));
  base = mix(base, uPaper, field * 0.035);

  // Subtle grain, deterministic per pixel.
  float grain = (hash(gl_FragCoord.xy + floor(t * 24.0)) - 0.5) * 0.018;
  base += grain * (1.0 - 0.6 * uGlass);

  outColor = vec4(clamp(base, 0.0, 1.0), 1.0);
}

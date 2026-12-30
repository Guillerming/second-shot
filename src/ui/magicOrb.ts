/** The glass ball with light inside that is the face of Magic Edit. Drawn by the GPU, its light falls on everything around it. */
export type Mood = 'speaking' | 'listening' | 'thinking' | 'waiting';

/** Where the ball is, in CSS pixels of its canvas. */
export interface Place { readonly x: number; readonly y: number; readonly radius: number }

export interface Orb {
  setMood(mood: Mood): void;
  /** How loud whoever is talking is right now, 0 to 1. */
  setLevel(level: number): void;
  /** Share of the work done, drawn as a ring around it. Null when there is none to show. */
  setProgress(done: number | null): void;
  /** Glides to another place. The first call puts it there. */
  moveTo(place: Place): void;
  start(): void;
  stop(): void;
  dispose(): void;
}

/** Sound of the last moments, which travels away from the ball as waves. */
const WAVES = 48;
const WAVE_SECONDS = 1.6;
const MAX_DENSITY = 1.5;
const GLIDE = 7;

interface Look { readonly speed: number; readonly swirl: number; readonly heat: number; readonly cool: number; readonly glow: number }
const LOOKS: Readonly<Record<Mood, Look>> = {
  speaking: { speed: 0.55, swirl: 0.35, heat: 1, cool: 0.35, glow: 1 },
  listening: { speed: 0.4, swirl: 0.2, heat: 0.9, cool: 0.75, glow: 0.85 },
  thinking: { speed: 1.25, swirl: 1.5, heat: 0.85, cool: 1, glow: 0.8 },
  waiting: { speed: 0.22, swirl: 0.15, heat: 0.75, cool: 0.45, glow: 0.6 },
};

const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 uSize, uCentre;
uniform float uRadius, uTime, uSwirl, uHeat, uCool, uGlow, uLevel, uProgress, uRing;
uniform float uWaves[${WAVES}];
out vec4 outColor;

float hash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

vec3 ember(float t) {
  vec3 c = mix(vec3(0.16, 0.012, 0.03), vec3(0.95, 0.16, 0.035), smoothstep(0.0, 0.45, t));
  c = mix(c, vec3(1.0, 0.50, 0.10), smoothstep(0.35, 0.72, t));
  return mix(c, vec3(1.0, 0.90, 0.66), smoothstep(0.7, 1.0, t));
}
vec3 aurora(float t) { return mix(vec3(0.42, 0.06, 0.62), vec3(0.05, 0.55, 0.78), smoothstep(0.2, 0.85, t)); }

/** Veils of light: thin sheets where the warped noise crosses its middle. */
vec4 veil(vec3 p) {
  p.xz *= turn(uTime * 0.35 + p.y * uSwirl);
  p.xy *= turn(uTime * 0.12);
  vec3 q = p * 1.5 + vec3(0.0, uTime * 0.3, 0.0);
  vec3 warp = vec3(noise(q), noise(q + 17.3), noise(q + 41.7)) - 0.5;
  float a = noise(p * 1.9 + warp * 2.6 + uTime * 0.2) - 0.5;
  float b = noise(p * 2.6 - warp * 2.0 + 9.0) - 0.5;
  float hot = exp(-abs(a) * 17.0);
  float cold = exp(-abs(b) * 20.0) * uCool;
  float core = exp(-dot(p, p) * 5.0) * (0.35 + uLevel * 1.5);
  vec3 light = ember(clamp(0.38 + warp.x + hot * 0.35 + core * 0.5, 0.0, 1.0)) * (hot * 1.25 + core) * uHeat
             + aurora(clamp(0.5 + warp.y * 1.6, 0.0, 1.0)) * cold * 0.85;
  return vec4(light, hot + cold + core);
}

vec3 ball(vec2 p, float jitter) {
  float z = sqrt(max(0.0, 1.0 - dot(p, p)));
  vec3 n = vec3(p, z);
  vec3 ripple = vec3(noise(n * 2.4 + uTime * 0.5), noise(n * 2.4 + 7.0 - uTime * 0.4), 0.5) - 0.5;
  vec3 bent = normalize(n + ripple * (0.16 + uLevel * 0.35));
  vec3 ray = refract(vec3(0.0, 0.0, -1.0), bent, 0.72);
  float far = -2.0 * dot(n, ray);
  const int STEPS = 34;
  float stride = far / float(STEPS);
  vec3 light = vec3(0.0);
  float clear = 1.0;
  for (int i = 0; i < STEPS; i++) {
    vec4 v = veil(n + ray * (float(i) + jitter) * stride);
    light += clear * v.rgb * stride * 1.9;
    clear *= exp(-v.a * stride * 0.75);
  }
  float rim = pow(1.0 - z, 3.0);
  // The edge splits the light, as thick glass does.
  vec3 film = 0.5 + 0.5 * cos(6.2831 * (vec3(0.0, 0.33, 0.62) + rim * 0.9 + p.y * 0.28 + uTime * 0.05));
  light += rim * mix(vec3(1.0, 0.45, 0.16), film, 0.5) * (0.55 + 0.5 * uGlow);
  // Two soft windows of a studio, reflected.
  vec2 h = turn(-0.62) * (bent.xy - vec2(-0.40, 0.52));
  light += vec3(1.0, 0.95, 0.88) * exp(-dot(h * vec2(3.2, 9.5), h * vec2(3.2, 9.5))) * 0.95;
  vec2 k = bent.xy - vec2(0.46, -0.62);
  light += vec3(1.0, 0.62, 0.4) * exp(-dot(k, k) * 26.0) * 0.32;
  return light;
}

void main() {
  vec2 at = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) - uCentre;
  at.y = -at.y;
  vec2 p = at / uRadius;
  float angle = atan(p.y, p.x);
  vec3 way = vec3(cos(angle), sin(angle), 0.0);
  // The surface gives with the voice.
  float edge = 1.0 + (noise(way * 1.6 + uTime * 0.7) - 0.5) * (0.03 + uLevel * 0.13) + uLevel * 0.07;
  // Its shape is lost with distance: far waves are round.
  float d = length(p) / mix(1.0, edge, exp(-max(0.0, length(p) - 1.0) * 1.6));
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float px = 1.5 / uRadius;

  vec3 light = vec3(0.0);
  float out_ = max(0.0, d - 1.0);
  float shimmer = 0.75 + 0.5 * noise(vec3(way.xy * 2.2, uTime * 0.35 + d * 0.5));
  light += vec3(1.0, 0.36, 0.10) * exp(-out_ * 3.4) * 0.34 * uGlow * shimmer * (1.0 + uLevel * 1.4);
  light += vec3(0.75, 0.20, 0.16) * exp(-out_ * 0.95) * 0.13 * uGlow;
  light += aurora(0.5 + 0.5 * way.x) * exp(-out_ * 1.5) * 0.08 * uCool * shimmer;

  // Nothing is cut at the edge of the canvas, however small it is.
  vec2 margin = min(gl_FragCoord.xy, uSize - gl_FragCoord.xy);
  light *= smoothstep(0.0, 0.55 * uRadius, min(margin.x, margin.y));

  float index = (d - 1.04) * ${(WAVES / 2.6).toFixed(3)};
  if (index > 0.0 && index < ${(WAVES - 1).toFixed(1)}) {
    int i = int(index);
    float heard = mix(uWaves[i], uWaves[i + 1], fract(index));
    float lines = pow(0.5 + 0.5 * cos(d * 57.0), 5.0);
    float fade = 1.0 - index / ${(WAVES - 1).toFixed(1)};
    light += mix(vec3(1.0, 0.66, 0.32), vec3(0.45, 0.62, 1.0), 1.0 - fade) * heard * lines * fade * fade * 0.6 * smoothstep(-1.42, -1.0, p.y);
  }

  if (uRing > 0.001) {
    float line = smoothstep(px * 1.4, 0.0, abs(length(p) - 1.22) - 0.006);
    float around = fract(0.25 - angle / 6.2831853);
    light += vec3(1.0, 0.75, 0.45) * line * uRing * (0.12 + 0.88 * step(around, uProgress));
  }

  float inside = smoothstep(1.0 + px, 1.0 - px, d);
  if (inside > 0.0) light = mix(light, ball(p / edge * 0.999, grain), inside);
  light = 1.0 - exp(-light * 1.55);
  light += (grain - 0.5) / 160.0 * smoothstep(0.0, 0.05, max(light.r, light.b));
  light = max(light, 0.0);
  outColor = vec4(light, max(inside, max(light.r, max(light.g, light.b))));
}`;

const NAMES = ['uSize', 'uCentre', 'uRadius', 'uTime', 'uSwirl', 'uHeat', 'uCool', 'uGlow', 'uLevel', 'uProgress', 'uRing', 'uWaves'] as const;

function link(gl: WebGL2RenderingContext): WebGLProgram | null {
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(shader));
  }
  gl.linkProgram(program);
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : null;
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function createOrb(canvas: HTMLCanvasElement): Orb {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false });
  const program = gl && link(gl);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const waves = new Float32Array(WAVES);
  let mood: Mood = 'waiting';
  let look: Look = LOOKS.waiting;
  let level = 0;
  let wanted = 0;
  let progress: number | null = null;
  let shown = { done: 0, ring: 0 };
  let place: Place | null = null;
  let target: Place | null = null;
  let clock = 20;
  let sinceWave = 0;
  let last = 0;
  let frame = 0;

  if (!gl || !program) {
    // Without a GPU the conversation still works, only without its face.
    const nothing = () => {};
    return { setMood: nothing, setLevel: nothing, setProgress: nothing, moveTo: nothing, start: nothing, stop: nothing, dispose: nothing };
  }
  const at = Object.fromEntries(NAMES.map((name) => [name, gl.getUniformLocation(program, name)])) as Record<(typeof NAMES)[number], WebGLUniformLocation | null>;
  gl.useProgram(program);

  function advance(seconds: number): void {
    const ease = 1 - Math.exp(-seconds * 3.5);
    const goal = LOOKS[mood];
    look = {
      speed: mix(look.speed, goal.speed, ease), swirl: mix(look.swirl, goal.swirl, ease), heat: mix(look.heat, goal.heat, ease),
      cool: mix(look.cool, goal.cool, ease), glow: mix(look.glow, goal.glow, ease),
    };
    // Rises with the voice and falls back slowly.
    level = mix(level, wanted, 1 - Math.exp(-seconds * (wanted > level ? 22 : 6)));
    shown = { done: mix(shown.done, progress ?? shown.done, ease), ring: mix(shown.ring, progress === null ? 0 : 1, ease) };
    clock += seconds * look.speed * (still ? 0.15 : 1) * (1 + level * 0.8);
    sinceWave += seconds;
    const every = WAVE_SECONDS / WAVES;
    while (sinceWave >= every) {
      waves.copyWithin(1, 0);
      waves[0] = still ? 0 : level;
      sinceWave -= every;
    }
    if (place && target) {
      const glide = still ? 1 : 1 - Math.exp(-seconds * GLIDE);
      place = { x: mix(place.x, target.x, glide), y: mix(place.y, target.y, glide), radius: mix(place.radius, target.radius, glide) };
    }
  }

  function draw(): void {
    if (!gl || !place) return;
    const density = Math.min(devicePixelRatio, MAX_DENSITY);
    const width = Math.round(canvas.clientWidth * density);
    const height = Math.round(canvas.clientHeight * density);
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    gl.viewport(0, 0, width, height);
    gl.uniform2f(at.uSize, width, height);
    gl.uniform2f(at.uCentre, place.x * density, place.y * density);
    gl.uniform1f(at.uRadius, Math.max(1, place.radius * density));
    gl.uniform1f(at.uTime, clock);
    gl.uniform1f(at.uSwirl, look.swirl);
    gl.uniform1f(at.uHeat, look.heat);
    gl.uniform1f(at.uCool, look.cool);
    gl.uniform1f(at.uGlow, look.glow);
    gl.uniform1f(at.uLevel, level);
    gl.uniform1f(at.uProgress, shown.done);
    gl.uniform1f(at.uRing, shown.ring);
    gl.uniform1fv(at.uWaves, waves);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function tick(now: number): void {
    advance(Math.min(0.05, (now - last) / 1000));
    last = now;
    draw();
    frame = requestAnimationFrame(tick);
  }

  return {
    setMood: (next) => { mood = next; },
    setLevel: (next) => { wanted = next; },
    setProgress: (done) => {
      if (progress === null && done !== null) shown = { ...shown, done: 0 };
      progress = done;
    },
    moveTo: (next) => {
      target = next;
      if (!place) {
        place = next;
        draw();
      }
    },
    start: () => {
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    },
    stop: () => {
      cancelAnimationFrame(frame);
      frame = 0;
    },
    dispose: () => {
      cancelAnimationFrame(frame);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}

export const VERTEX_SHADER = `#version 300 es
out vec2 vPos;
void main() {
  // One triangle that covers the whole output.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  vPos = p;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const HEADER = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vPos;
out vec4 outColor;
`;

/**
 * The colour correction. The same steps, in the same order, as gradeColor in core/color.ts,
 * which the colour matching and the tests use: change one and change the other.
 */
const GRADE = `
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
const float BALANCE = 0.18;

vec3 toneOf(float hue) {
  vec3 pure = clamp(abs(fract(hue + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
  return mix(vec3(1.0), pure, 0.65);
}

// a: exposure, brightness, contrast, saturation. b: temperature, tint, hue, gamma.
// k: blacks, whites, colorize, colorize hue.
vec3 grade(vec3 c, vec4 a, vec4 b, vec4 k) {
  c *= exp2(a.x);
  c *= vec3(1.0 + BALANCE * b.x, 1.0 - BALANCE * b.y, 1.0 - BALANCE * b.x);
  float low = k.x;
  float high = 1.0 - k.y;
  c = pow(max((c - low) / max(high - low, 1e-3), 0.0), vec3(1.0 / b.w));
  c = (c + a.y - 0.5) * (1.0 + a.z) + 0.5;
  c = mix(vec3(dot(c, LUMA)), c, 1.0 + a.w);
  if (abs(b.z) > 1e-4) {
    vec3 axis = vec3(0.5773503);
    c = c * cos(b.z) + cross(axis, c) * sin(b.z) + axis * dot(axis, c) * (1.0 - cos(b.z));
  }
  if (k.z > 0.0) {
    float light = clamp(dot(c, LUMA), 0.0, 1.0);
    vec3 tone = toneOf(k.w);
    vec3 over = light < 0.5 ? 2.0 * light * tone : 1.0 - 2.0 * (1.0 - light) * (1.0 - tone);
    c = mix(c, over, k.z);
  }
  return clamp(c, 0.0, 1.0);
}

vec3 applyLut(sampler3D lut, vec3 c, float size) {
  return texture(lut, (clamp(c, 0.0, 1.0) * (size - 1.0) + 0.5) / size).rgb;
}

vec3 unpremultiply(vec4 c) {
  return c.a > 0.0 ? c.rgb / c.a : vec3(0.0);
}
`;

/**
 * Draws one layer. For every output pixel it works backwards to the source pixel:
 * a flat clip undoes its position/scale/rotation; a 360 clip casts a ray through a
 * virtual camera and looks up where that ray lands on the sphere. Then it corrects the
 * colour (camera first, clip after) and cuts the result with the mask.
 */
export const LAYER_SHADER = `${HEADER}
const float PI = 3.141592653589793;
const int MODE_FLAT = 0;
const int MODE_EQUIRECT = 1;
const int MODE_FISHEYE_PAIR = 2;   // one texture per lens
const int MODE_FISHEYE_SIDE = 3;   // both lenses side by side in one texture

uniform sampler2D uTex;
uniform sampler2D uTex2;
uniform sampler2D uMask;
uniform sampler3D uCameraLut;
uniform sampler3D uFilterLut;
uniform int uMode;
uniform int uLens;         // 0 rectilinear, 1 stereographic
uniform int uQuarterTurns; // container rotation of a flat source
uniform int uMaskMode;     // 0 none, 1 fixed on the frame, 2 follows the clip
uniform vec2 uOut;         // output size in pixels
uniform vec2 uSrc;         // source size, in its own units
uniform float uFit;        // output pixels per source unit at 100 % scale
uniform float uFlipY;      // the source was drawn by this compositor: its rows run bottom to top
uniform vec4 uView;        // yaw, pitch, roll, fov (radians)
uniform vec4 uXform;       // x, y (fraction of output), scale, rotation (radians)
uniform float uOpacity;
uniform float uLensFov;    // radians
uniform float uLensSwap;
uniform vec4 uGradeA;
uniform vec4 uGradeB;
uniform vec4 uGradeK;
uniform float uCameraOn;
uniform float uCameraLutSize; // 0: the camera has no table
uniform vec4 uCameraA;
uniform vec4 uCameraB;
uniform vec4 uCameraK;
uniform float uFilterAmount;  // 0: no filter
uniform float uFilterSize;

${GRADE}

vec2 sourceUv;

vec4 sampleFlat() {
  vec2 p = vPos * uOut * 0.5;
  p -= vec2(uXform.x, -uXform.y) * uOut;
  float c = cos(uXform.w), s = sin(uXform.w);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  vec2 q = p / (uFit * uXform.z);
  vec2 uv = vec2(q.x / uSrc.x + 0.5, 0.5 - q.y / uSrc.y);
  sourceUv = uv;
  vec2 edge = fwidth(uv);
  vec2 inside = smoothstep(vec2(0.0), edge, uv) * smoothstep(vec2(0.0), edge, 1.0 - uv);
  vec2 st = uv;
  if (uQuarterTurns == 1) st = vec2(uv.y, 1.0 - uv.x);
  else if (uQuarterTurns == 2) st = 1.0 - uv;
  else if (uQuarterTurns == 3) st = vec2(1.0 - uv.y, uv.x);
  if (uFlipY > 0.5) st.y = 1.0 - st.y;
  vec4 texel = texture(uTex, clamp(st, 0.0, 1.0));
  return vec4(unpremultiply(texel), texel.a * inside.x * inside.y);
}

vec3 viewRay() {
  vec2 p = vPos * uOut / max(uOut.x, uOut.y);
  vec3 d;
  if (uLens == 0) {
    d = normalize(vec3(p, -1.0 / tan(uView.w * 0.5)));
  } else {
    float r = length(p) * tan(uView.w * 0.25);
    float theta = 2.0 * atan(r);
    d = r > 1e-6 ? vec3(normalize(p) * sin(theta), -cos(theta)) : vec3(0.0, 0.0, -1.0);
  }
  float cr = cos(uView.z), sr = sin(uView.z);
  d = vec3(cr * d.x - sr * d.y, sr * d.x + cr * d.y, d.z);
  float cp = cos(uView.y), sp = sin(uView.y);
  d = vec3(d.x, cp * d.y - sp * d.z, sp * d.y + cp * d.z);
  float cy = cos(uView.x), sy = sin(uView.x);
  return vec3(cy * d.x - sy * d.z, d.y, sy * d.x + cy * d.z);
}

vec3 sampleEquirect(vec3 d) {
  float lon = atan(d.x, -d.z);
  float lat = asin(clamp(d.y, -1.0, 1.0));
  vec2 uv = vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI);
  // Explicit level 0: the jump in longitude at the +-180 seam must not blur the lookup.
  return textureLod(uTex, uv, 0.0).rgb;
}

vec3 sampleLens(vec3 d, float back) {
  vec3 a = back < 0.5 ? d : vec3(-d.x, d.y, -d.z);
  float theta = acos(clamp(-a.z, -1.0, 1.0));
  float r = theta / (uLensFov * 0.5);
  float len = length(a.xy);
  vec2 dir = len > 1e-6 ? a.xy / len : vec2(0.0);
  vec2 uv = clamp(0.5 + 0.5 * r * vec2(dir.x, -dir.y), 0.0, 1.0);
  // Second image first: the convention of ffmpeg dfisheye, where the right half looks forward.
  float lens = abs(1.0 - back - uLensSwap);
  if (uMode == MODE_FISHEYE_SIDE) return textureLod(uTex, vec2((uv.x + lens) * 0.5, uv.y), 0.0).rgb;
  return lens < 0.5 ? textureLod(uTex, uv, 0.0).rgb : textureLod(uTex2, uv, 0.0).rgb;
}

vec3 sampleFisheye(vec3 d) {
  float theta = acos(clamp(-d.z, -1.0, 1.0));
  float overlap = clamp(uLensFov * 0.5 - PI * 0.5, 0.002, 0.08);
  float front = smoothstep(PI * 0.5 + overlap, PI * 0.5 - overlap, theta);
  if (front >= 1.0) return sampleLens(d, 0.0);
  if (front <= 0.0) return sampleLens(d, 1.0);
  return mix(sampleLens(d, 1.0), sampleLens(d, 0.0), front);
}

void main() {
  vec2 frameUv = vec2(vPos.x * 0.5 + 0.5, 0.5 - vPos.y * 0.5);
  sourceUv = frameUv;
  vec4 c;
  if (uMode == MODE_FLAT) c = sampleFlat();
  else if (uMode == MODE_EQUIRECT) c = vec4(sampleEquirect(viewRay()), 1.0);
  else c = vec4(sampleFisheye(viewRay()), 1.0);

  vec3 rgb = c.rgb;
  if (uCameraOn > 0.5) {
    if (uCameraLutSize > 0.0) rgb = applyLut(uCameraLut, rgb, uCameraLutSize);
    rgb = grade(rgb, uCameraA, uCameraB, uCameraK);
  }
  rgb = grade(rgb, uGradeA, uGradeB, uGradeK);
  if (uFilterAmount > 0.0) rgb = mix(rgb, applyLut(uFilterLut, rgb, uFilterSize), uFilterAmount);

  float alpha = c.a * uOpacity;
  if (uMaskMode == 1) alpha *= texture(uMask, frameUv).a;
  else if (uMaskMode == 2) alpha *= texture(uMask, clamp(sourceUv, 0.0, 1.0)).a;
  outColor = vec4(rgb * alpha, alpha);
}`;

/** An adjustment layer: regrades what is already drawn, as far as its opacity and its mask say. */
export const ADJUST_SHADER = `${HEADER}
uniform sampler2D uBack;
uniform sampler2D uMask;
uniform sampler3D uFilterLut;
uniform int uMaskMode;
uniform float uOpacity;
uniform vec4 uGradeA;
uniform vec4 uGradeB;
uniform vec4 uGradeK;
uniform float uFilterAmount;
uniform float uFilterSize;

${GRADE}

void main() {
  vec2 uv = vPos * 0.5 + 0.5;
  vec4 back = texture(uBack, uv);
  vec3 rgb = unpremultiply(back);
  vec3 graded = grade(rgb, uGradeA, uGradeB, uGradeK);
  if (uFilterAmount > 0.0) graded = mix(graded, applyLut(uFilterLut, graded, uFilterSize), uFilterAmount);
  float amount = uOpacity;
  if (uMaskMode != 0) amount *= texture(uMask, vec2(uv.x, 1.0 - uv.y)).a;
  outColor = vec4(mix(rgb, graded, amount) * back.a, back.a);
}`;

/** Lays a finished layer over the picture with a blend mode other than normal. */
export const BLEND_SHADER = `${HEADER}
uniform sampler2D uBack;
uniform sampler2D uTex;
uniform int uBlend;

${GRADE}

vec3 blend(vec3 b, vec3 s) {
  if (uBlend == 1) return b * s;
  if (uBlend == 2) return b + s - b * s;
  if (uBlend == 3) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));
  if (uBlend == 4) return (1.0 - 2.0 * s) * b * b + 2.0 * s * b;
  if (uBlend == 5) return min(b + s, 1.0);
  if (uBlend == 6) return min(b, s);
  if (uBlend == 7) return max(b, s);
  return abs(b - s);
}

void main() {
  vec2 uv = vPos * 0.5 + 0.5;
  vec4 back = texture(uBack, uv);
  vec4 layer = texture(uTex, uv);
  vec3 mixed = blend(unpremultiply(back), unpremultiply(layer));
  vec3 rgb = layer.rgb * (1.0 - back.a) + back.rgb * (1.0 - layer.a) + layer.a * back.a * mixed;
  outColor = vec4(rgb, layer.a + back.a - layer.a * back.a);
}`;

/** Puts the finished picture on the canvas. */
export const PRESENT_SHADER = `${HEADER}
uniform sampler2D uTex;
void main() {
  outColor = vec4(texture(uTex, vPos * 0.5 + 0.5).rgb, 1.0);
}`;

export const VERTEX_SHADER = `#version 300 es
out vec2 vPos;
void main() {
  // One triangle that covers the whole output.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  vPos = p;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

/**
 * Draws one layer. For every output pixel it works backwards to the source pixel:
 * a flat clip undoes its position/scale/rotation; a 360 clip casts a ray through a
 * virtual camera and looks up where that ray lands on the sphere.
 */
export const FRAGMENT_SHADER = `#version 300 es
precision highp float;

const float PI = 3.141592653589793;
const int MODE_FLAT = 0;
const int MODE_EQUIRECT = 1;
const int MODE_FISHEYE_PAIR = 2;   // one texture per lens
const int MODE_FISHEYE_SIDE = 3;   // both lenses side by side in one texture

uniform sampler2D uTex;
uniform sampler2D uTex2;
uniform int uMode;
uniform int uLens;        // 0 rectilinear, 1 stereographic
uniform int uQuarterTurns; // container rotation of a flat source
uniform vec2 uOut;        // output size in pixels
uniform vec2 uSrc;        // displayed source size in pixels
uniform vec4 uView;       // yaw, pitch, roll, fov (radians)
uniform vec4 uXform;      // x, y (fraction of output), scale, rotation (radians)
uniform vec4 uColor;      // exposure (stops), contrast, saturation, temperature (-1..1)
uniform float uOpacity;
uniform float uLensFov;   // radians
uniform float uLensSwap;

in vec2 vPos;
out vec4 outColor;

vec4 sampleFlat() {
  vec2 p = vPos * uOut * 0.5;
  p -= vec2(uXform.x, -uXform.y) * uOut;
  float c = cos(uXform.w), s = sin(uXform.w);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  float fit = min(uOut.x / uSrc.x, uOut.y / uSrc.y);
  vec2 q = p / (fit * uXform.z);
  vec2 uv = vec2(q.x / uSrc.x + 0.5, 0.5 - q.y / uSrc.y);
  vec2 edge = fwidth(uv);
  vec2 inside = smoothstep(vec2(0.0), edge, uv) * smoothstep(vec2(0.0), edge, 1.0 - uv);
  vec2 st = uv;
  if (uQuarterTurns == 1) st = vec2(uv.y, 1.0 - uv.x);
  else if (uQuarterTurns == 2) st = 1.0 - uv;
  else if (uQuarterTurns == 3) st = vec2(1.0 - uv.y, uv.x);
  return vec4(texture(uTex, clamp(st, 0.0, 1.0)).rgb, inside.x * inside.y);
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

vec3 grade(vec3 c) {
  c *= exp2(uColor.x);
  c *= vec3(1.0 + 0.18 * uColor.w, 1.0, 1.0 - 0.18 * uColor.w);
  c = (c - 0.5) * (1.0 + uColor.y) + 0.5;
  float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3(luma), c, 1.0 + uColor.z), 0.0, 1.0);
}

void main() {
  vec4 c;
  if (uMode == MODE_FLAT) c = sampleFlat();
  else if (uMode == MODE_EQUIRECT) c = vec4(sampleEquirect(viewRay()), 1.0);
  else c = vec4(sampleFisheye(viewRay()), 1.0);
  float alpha = c.a * uOpacity;
  outColor = vec4(grade(c.rgb) * alpha, alpha);
}`;

/**
 * 足迹宇宙的渲染着色器（定稿：天文摄影风格）。
 *
 * 六段 GLSL，全部手写、不引第三方库：
 *   1. 星球内核：三层噪声表面 + 暗斑 + 边缘变暗（limb darkening）
 *   2. 大气层：菲涅尔边缘光，受光侧厚、背光侧薄
 *   3. 星云背景：全天空均匀铺开的 fbm，带暗尘缝
 *   4. 星环：同心环带，给每个星系停留最久的那颗
 *   5. 星尘：点精灵 + 各自相位闪烁
 *   6. 调色：暗角 + 色差 + 胶片颗粒
 *
 * 参数来自 tmp/galaxy-lab 的调参定稿，改之前先去 lab 跑一遍对比，别直接改数字。
 * 这里 MUST NOT 出现 layout / 聚合数据：只消费渲染层传进来的颜色与标量。
 */

const NOISE = /* glsl */ `
float hash31(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i + vec3(0.0, 0.0, 0.0)), hash31(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise3(p);
    p *= 2.02;
    a *= 0.5;
  }
  return v;
}
`;

export const STAR_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vPos;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vViewDir = normalize(-mv.xyz);
  vPos = position;
  gl_Position = projectionMatrix * mv;
}
`;

export const STAR_FRAG = /* glsl */ `
${NOISE}

uniform vec3 uColor;
uniform float uEmissive;
uniform float uSurface;
uniform float uTime;

varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vPos;

void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(vViewDir);

  // 全宇宙共用一束侧上方主光：星球才有统一的昼夜面
  vec3 lightDir = normalize(vec3(0.72, 0.5, 0.36));
  float lambert = clamp(dot(n, lightDir), 0.0, 1.0);

  // 三层噪声：低频 = 大陆，中频 = 云带/地貌，高频 = 颗粒
  float c1 = fbm(vPos * 1.3 + vec3(uTime * 0.008, 0.0, 0.0));
  float c2 = fbm(vPos * 4.2 + vec3(0.0, uTime * 0.02, 0.0));
  float c3 = fbm(vPos * 11.0 + vec3(0.0, 0.0, uTime * 0.03));
  float albedo = c1 * 0.52 + c2 * 0.34 + c3 * 0.14;

  // uSurface 控制细节对比：1.0 时保持原样，越高明暗差越大
  albedo = clamp((albedo - 0.5) * mix(0.5, 1.6, uSurface) + 0.5, 0.0, 1.0);

  // 大块暗斑：陨石坑或厚云区，让表面不是均匀的岩石
  // 注意不能叫 patch，那是 GLSL 保留字
  float blotch = smoothstep(0.56, 0.74, fbm(vPos * 2.4 + 11.0));

  vec3 rock = mix(uColor * 0.26, uColor * 1.02, albedo);
  rock = mix(rock, uColor * 0.13, blotch * 0.55);
  // 去饱和：真实天体远没有调色板那么鲜艳
  rock = mix(rock, vec3(dot(rock, vec3(0.3333))), 0.3);

  // limb darkening：球边缘比中心暗，这是大气散射的结果，也是「实体」的铁证
  float limb = pow(clamp(dot(n, v), 0.0, 1.0), 0.38);
  vec3 color = rock * limb * (0.06 + 1.02 * smoothstep(0.0, 0.42, lambert));
  color += uColor * uEmissive * 0.035;

  gl_FragColor = vec4(color, 1.0);
}
`;

export const ATMO_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vLightDir;

void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vViewDir = normalize(-mv.xyz);
  // 与星球内核共用同一束光，大气才会在受光侧变厚
  vLightDir = normalize(normalMatrix * vec3(0.72, 0.5, 0.36));
  gl_Position = projectionMatrix * mv;
}
`;

export const ATMO_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
uniform float uBoost;

varying vec3 vNormal;
varying vec3 vViewDir;
varying vec3 vLightDir;

void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(vViewDir);

  // 菲涅尔：正对镜头的球心几乎透明，越靠边缘越亮
  float fres = pow(1.0 - abs(dot(n, v)), 5.0);
  // 受光侧大气更厚、背光侧只剩一层薄边，这一条让它从「发光泡泡」变成「有大气」
  float lit = clamp(dot(n, normalize(vLightDir)), 0.0, 1.0);
  // 0.42 是天文摄影的克制系数：大气只是暗示，不是灯管
  float alpha = fres * uIntensity * uBoost * (0.28 + 0.9 * lit) * 0.3;

  gl_FragColor = vec4(uColor * alpha, alpha);
}
`;

export const NEBULA_VERT = /* glsl */ `
varying vec3 vPos;

void main() {
  vPos = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const NEBULA_FRAG = /* glsl */ `
${NOISE}

uniform vec3 uTintA;
uniform vec3 uTintB;
uniform float uDensity;
uniform float uTime;

varying vec3 vPos;

void main() {
  vec3 p = normalize(vPos);

  // 不乘银河带函数：带函数会把星云压成一条，这里要的是「满天都有，但很淡」
  float d1 = fbm(p * 1.5 + vec3(0.0, uTime * 0.01, 0.0));
  float d2 = fbm(p * 4.6 - vec3(uTime * 0.014, 0.0, 0.0));
  // 暗尘：真实星云被尘埃切开的一道道暗缝，密度低也要有，否则像一层脏雾
  float dust = smoothstep(0.45, 0.85, fbm(p * 2.8 + 7.0));

  vec3 color = mix(vec3(0.42, 0.16, 0.34), vec3(1.0, 0.55, 0.22), clamp(d2 * 1.55, 0.0, 1.0));
  // 0.16 是压过一轮的值：0.34 时整片天空发灰，星球边界会糊
  float alpha = (0.4 + 0.6 * d1) * uDensity * 0.16 * (1.0 - dust * 0.7);
  alpha *= smoothstep(-0.95, 0.7, p.y);

  gl_FragColor = vec4(color, alpha);
}
`;

export const RING_VERT = /* glsl */ `
varying float vR;
varying float vA;

void main() {
  // RingGeometry 的 uv 是平面投影，不是径向，所以自己从位置算归一化半径
  float d = length(position.xy);
  vR = clamp((d - 1.35) / (1.95 - 1.35), 0.0, 1.0);
  vA = atan(position.y, position.x);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const RING_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;

varying float vR;
varying float vA;

void main() {
  // 内外两端淡出的环带
  float band = smoothstep(0.0, 0.18, vR) * (1.0 - smoothstep(0.6, 1.0, vR));
  // 细纹必须沿半径方向变化才是同心环；用角度会变成风扇叶片
  float striation = 0.55 + 0.45 * sin(vR * 42.0 + vA * 2.0);
  // 天文摄影的环不抢戏：把对比压平一点
  striation = striation * 0.7 + 0.3;

  float a = band * striation * uOpacity;
  gl_FragColor = vec4(uColor * a, a);
}
`;

export const DUST_VERT = /* glsl */ `
attribute float aSeed;
attribute float aSize;

uniform float uTime;
uniform float uPixelRatio;

varying float vTwinkle;
varying float vSeed;

void main() {
  vec3 p = position;
  // 每颗粒子按自己的相位做极慢漂移，整体像在呼吸，而不是一张静止的点阵
  float t = uTime * 0.06 + aSeed * 6.2831;
  p.x += sin(t) * 5.0;
  p.y += cos(t * 0.83) * 3.5;
  p.z += sin(t * 0.61) * 5.0;

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = aSize * uPixelRatio * (240.0 / max(-mv.z, 1.0));

  vTwinkle = 0.5 + 0.5 * sin(uTime * 1.5 + aSeed * 21.0);
  vSeed = aSeed;
}
`;

export const DUST_FRAG = /* glsl */ `
uniform vec3 uColor;

varying float vTwinkle;
varying float vSeed;

void main() {
  vec2 uv = gl_PointCoord - 0.5;
  float d = length(uv);
  float a = smoothstep(0.5, 0.0, d);
  a = pow(a, 2.4) * vTwinkle;

  // 星点偏暖白：天文摄影里的星空很少是纯蓝的
  vec3 color = mix(uColor, vec3(1.0, 0.94, 0.86), 0.55);
  gl_FragColor = vec4(color, a * 0.8 * 0.75);
}
`;

/** 调色后处理：暗角 + 色差 + 胶片颗粒。放在 Bloom 之后、OutputPass 之前 */
export const GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 1.15 },
    uGrain: { value: 0.035 },
    uAberration: { value: 0.55 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uVignette;
    uniform float uGrain;
    uniform float uAberration;
    varying vec2 vUv;

    float rand(vec2 co) {
      return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec2 dir = vUv - 0.5;
      // 色差：越靠边缘偏移越大，模拟镜头
      vec2 shift = dir * uAberration * 0.0016;

      vec3 color;
      color.r = texture2D(tDiffuse, vUv + shift).r;
      color.g = texture2D(tDiffuse, vUv).g;
      color.b = texture2D(tDiffuse, vUv - shift).b;

      color *= clamp(1.0 - dot(dir, dir) * uVignette, 0.0, 1.0);

      // 每帧变化的颗粒，静止颗粒会像脏屏幕
      float g = rand(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 137.0) - 0.5;
      color += g * uGrain;

      gl_FragColor = vec4(color, 1.0);
    }
  `,
};

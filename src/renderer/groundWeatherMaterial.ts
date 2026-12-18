import * as THREE from 'three'
import { PROCEDURAL_NOISE_GLSL } from './proceduralMaterials/noise.glsl'
import { getWorldEffectUniforms } from './worldEffectRuntime'
import { getWorldEnvironmentUniforms } from './worldEnvironmentRuntime'
import type { EnvironmentPresetId } from './defaultWorldLook'

const GROUND_WEATHER_SHADER_VERSION = 'ground-weather-v2'
const GROUND_BIOMES: Record<EnvironmentPresetId,number> = {minimal:0,meadow:1,desert:2,alpine:3,autumn:4}

/** 切换地表只更新 uniform，保留已有的雨水、反射和材质程序。 */
export function setGroundEnvironmentPreset(material: THREE.MeshStandardMaterial, preset: EnvironmentPresetId): void {
  material.userData.wildGroundBiome.value = GROUND_BIOMES[preset]
}

/**
 * 世界坐标地表与天气层：草土、沙纹和积雪共用同一套采样；雨后低洼处积水，
 * 雨滴落在随机位置后波纹从落点向外扩散并消失，
 * 积水呈镜面反射环境并带水的冷色 tint。全部由共享 uniform 驱动，默认关闭。
 */
export function applyGroundWeatherMaterial(material: THREE.MeshStandardMaterial): void {
  const environment = getWorldEnvironmentUniforms()
  const effects = getWorldEffectUniforms()
  const biome = {value:0}

  material.userData.wildGroundWeather = true
  material.userData.wildGroundBiome = biome
  material.userData.wildGroundWeatherShaderVersion = GROUND_WEATHER_SHADER_VERSION
  material.customProgramCacheKey = () => `wild-ground-weather:${GROUND_WEATHER_SHADER_VERSION}`
  material.onBeforeCompile = shader => installGroundWeatherShader(shader as MutableShader, {
    rain: environment.rain,
    time: effects.effectTime,
    puddles: effects.puddles,
    ripples: effects.ripples,
    reflections: effects.reflections,
    biome,
  })
  material.needsUpdate = true
}

interface MutableShader {
  uniforms: Record<string, { value: unknown }>
  vertexShader: string
  fragmentShader: string
}

interface GroundWeatherUniforms {
  rain: { value: number }
  time: { value: number }
  puddles: { value: number }
  ripples: { value: number }
  reflections: { value: number }
  biome: {value:number}
}

function installGroundWeatherShader(shader: MutableShader, uniforms: GroundWeatherUniforms): void {
  Object.assign(shader.uniforms, {
    uGroundRain: uniforms.rain,
    uGroundTime: uniforms.time,
    uGroundPuddles: uniforms.puddles,
    uGroundRipples: uniforms.ripples,
    uGroundReflections: uniforms.reflections,
    uGroundBiome: uniforms.biome,
  })

  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      `#include <common>
varying vec3 vGroundWorldPosition;`,
    )
    .replace(
      '#include <worldpos_vertex>',
      `#include <worldpos_vertex>
vec4 wildGroundWorldPosition = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  wildGroundWorldPosition = instanceMatrix * wildGroundWorldPosition;
#endif
vGroundWorldPosition = (modelMatrix * wildGroundWorldPosition).xyz;`,
    )

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
varying vec3 vGroundWorldPosition;
uniform float uGroundRain;
uniform float uGroundTime;
uniform float uGroundPuddles;
uniform float uGroundRipples;
uniform float uGroundReflections;
uniform float uGroundBiome;
${PROCEDURAL_NOISE_GLSL}

// 雨滴波纹：每个落点按自身相位周期性"落下一滴"，波纹从落点向外扩散并衰减。
float wildGroundRainRipple(vec2 p, float t) {
  float sum = 0.0;
  for (int i = 0; i < 5; i++) {
    vec2 cell = floor(p * 0.45 + float(i) * 3.9);
    float h1 = wildHash21(cell + float(i) * 13.7);
    float h2 = wildHash21(cell + float(i) * 29.3);
    vec2 center = cell + vec2(0.5) + (vec2(h1, h2) - 0.5) * 0.7;
    float d = length(p - center);
    float phase = fract(t * 0.7 + h1);      // 0→1：滴落→扩散→消失
    float radius = phase * 2.4;
    float ring = sin((d - radius) * 30.0) * exp(-abs(d - radius) * 5.0);
    float fade = smoothstep(0.0, 0.12, phase) * smoothstep(1.0, 0.45, phase);
    sum += ring * fade * exp(-radius * 1.1);
  }
  return clamp(sum, -1.0, 1.0);
}`,
    )
    .replace(
      '#include <map_fragment>',
      `vec3 wildGroundAlbedo = diffuseColor.rgb;
#include <map_fragment>
float wildSurfaceHeight = 0.0;
float wildGroundFootprint = max(length(dFdx(vGroundWorldPosition.xz)), length(dFdy(vGroundWorldPosition.xz)));
float wildGroundDetailFade = 1.0 - smoothstep(0.04, 0.3, wildGroundFootprint);
if (uGroundBiome > 0.5) {
  vec2 p = vGroundWorldPosition.xz;
  float patches = wildFbm(p * 0.12);
  // 用世界坐标采样：场景尺度和相机距离变化时，纹理仍保持米制尺度。
  float detailFade = wildGroundDetailFade;
  float grain = (wildValueNoise(p * 24.0) - 0.5) * detailFade;
  vec3 surface = vec3(1.0);
  if (uGroundBiome < 1.5 || uGroundBiome > 3.5) {
    float earth = smoothstep(0.47, 0.68, patches);
    vec3 grass = mix(vec3(0.69, 0.78, 0.58), vec3(1.16, 1.10, 0.81), patches);
    surface = mix(grass, vec3(1.04, 0.83, 0.58), earth * 0.68) + grain * 0.20;
    wildSurfaceHeight = patches * 0.045 + grain * 0.012;
  } else if (uGroundBiome < 2.5) {
    float ripple = sin(p.x * 19.0 + p.y * 6.0 + patches * 7.0) * detailFade;
    surface = mix(vec3(0.85, 0.76, 0.64), vec3(1.13, 1.08, 0.97), patches) + grain * 0.12 + ripple * 0.025;
    wildSurfaceHeight = ripple * 0.0025 + grain * 0.002;
  } else {
    surface = mix(vec3(0.77, 0.83, 0.90), vec3(1.04), patches) + grain * 0.08;
    wildSurfaceHeight = patches * 0.025 + grain * 0.004;
  }
  diffuseColor.rgb = wildGroundAlbedo * surface;
}
float wildPuddleMask = 0.0;
if (uGroundPuddles * uGroundRain > 0.0) {
  float wildPuddleNoise = wildFbm(vGroundWorldPosition.xz * 0.05 + vec2(7.3, 3.1));
  wildPuddleMask = smoothstep(0.40, 0.72, 1.0 - wildPuddleNoise)
    * smoothstep(0.15, 0.5, uGroundRain) * uGroundPuddles;
  vec3 geometricNormal = normalize(cross(dFdx(vGroundWorldPosition), dFdy(vGroundWorldPosition)));
  wildPuddleMask *= smoothstep(0.85, 0.99, abs(geometricNormal.y));
}
// 积水：变暗并带水的冷色 tint
diffuseColor.rgb *= 1.0 - wildPuddleMask * 0.5;
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.72, 0.84, 0.96), wildPuddleMask * 0.65);
float wildRippleWave = 0.0;
if (wildPuddleMask > 0.01 && uGroundRipples > 0.5 && wildGroundDetailFade > 0.0) {
  wildRippleWave = wildGroundRainRipple(vGroundWorldPosition.xz, uGroundTime) * wildGroundDetailFade;
  diffuseColor.rgb += vec3(0.42, 0.56, 0.72) * wildRippleWave * wildPuddleMask;
}`,
    )
    .replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
// 雨水是非金属；通过粗糙度产生反射，不能把积水区域改成金属镜面。
roughnessFactor = clamp(roughnessFactor - wildPuddleMask * 0.82 * uGroundReflections, 0.08, 1.0);`,
    )
    .replace(
      '#include <normal_fragment_maps>',
      `vec3 wildGroundBaseNormal = normal;
#include <normal_fragment_maps>
if (uGroundBiome > 0.5) {
  // 屏幕导数生成细微地表凹凸；远处细节已过滤，避免移动视角时闪烁。
  vec3 dx = dFdx(-vViewPosition), dy = dFdy(-vViewPosition);
  vec3 r1 = cross(dy, normal), r2 = cross(normal, dx);
  float determinant = dot(dx, r1);
  normal = normalize(abs(determinant) * normal - sign(determinant)
    * (dFdx(wildSurfaceHeight) * r1 + dFdy(wildSurfaceHeight) * r2));
}
// 积水覆盖细小草土凹凸，不能让每个噪点都成为锐利的镜面反光点。
normal = normalize(mix(normal, wildGroundBaseNormal, wildPuddleMask));
if (wildPuddleMask > 0.01 && uGroundRipples > 0.5 && wildGroundDetailFade > 0.0) {
  vec2 p = vGroundWorldPosition.xz;
  float h0 = wildGroundRainRipple(p, uGroundTime);
  float hx = wildGroundRainRipple(p + vec2(0.03, 0.0), uGroundTime);
  float hz = wildGroundRainRipple(p + vec2(0.0, 0.03), uGroundTime);
  vec3 wildRippleNormal = normalize(vec3((h0 - hx) * 26.0, 1.0, (h0 - hz) * 26.0));
  vec3 wildRippleViewNormal = normalize(mat3(viewMatrix) * wildRippleNormal);
  normal = normalize(mix(normal, wildRippleViewNormal, wildPuddleMask * 0.6 * wildGroundDetailFade));
}`,
    )
}

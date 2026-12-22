import * as THREE from 'three'
import type { RenderMaterialDescriptor, SurfaceFamily, SurfacePattern } from 'wild-core/materials'
import { PROCEDURAL_NOISE_GLSL } from '../proceduralMaterials/noise.glsl'
import {
  getWorldEnvironmentUniforms,
  getWorldRenderingUniforms,
} from '../worldEnvironmentRuntime'

const SHADER_VERSION = 'default-surface-v7'
const PATTERNS: Record<SurfacePattern, {
  code: number; color: number; roughness: number; relief: number; tileSize?: [number, number]
}> = {
  quartz: { code: 1, color: 0.2, roughness: 0.08, relief: 0.0003 },
  planks: { code: 2, color: 0.38, roughness: 0.12, relief: 0.0015, tileSize: [2.16, 2.4] },
  plaster: { code: 3, color: 0.16, roughness: 0.12, relief: 0.0006 },
  concrete: { code: 4, color: 0.22, roughness: 0.2, relief: 0.001 },
  travertine: { code: 5, color: 0.32, roughness: 0.22, relief: 0.0016 },
  tiles: { code: 6, color: 0.7, roughness: 0.3, relief: 0.002 },
  brushed: { code: 7, color: 0.09, roughness: 0.1, relief: 0.00004, tileSize: [0.6, 0.6] },
  linen: { code: 8, color: 0.25, roughness: 0.15, relief: 0.00035, tileSize: [0.6, 0.6] },
}

interface MutableShader {
  uniforms: Record<string, { value: unknown }>
  vertexShader: string
  fragmentShader: string
}

export interface DefaultSurfaceParams {
  family: SurfaceFamily
  familyCode: number
  patternCode: number
  uvScale: [number, number]
  tileSize?: [number, number]
  seed: number
  scale: number
  colorVariation: number
  roughnessVariation: number
  relief: number
  reliefRoughness: number
  courseCells: [number, number]
  grainFrequency: number
  wetnessAbsorption: number
  wetnessDarkening: number
  wetnessRoughnessReduction: number
  wetnessNormalFlattening: number
  rainStreakStrength: number
  snowAdhesion: number
  dustAdhesion: number
}

/**
 * 表面族的着色器编码。mineral 与 masonry 的图案完全不同（灰泥细粒 vs 错缝砖瓦），
 * 因此必须分开编码；masonry 追加为 5，不改动既有 0-4 的含义。
 */
const FAMILY_CODE: Record<SurfaceFamily, number> = {
  neutral: 0,
  mineral: 1,
  wood: 2,
  metal: 3,
  glass: 4,
  masonry: 5,
}

const MASONRY_FAMILY_CODE = FAMILY_CODE.masonry
/**
 * mineral 族（灰泥 / 混凝土 / 抹面 / 石材面）在着色器里的分支号。
 *
 * 为什么给它单开一个分支：这一族是**实际蓝图里占比最高的一族** ——
 * `resolveSurfaceFamily` 会按材质名里的 wall/floor/roof/stone/concrete/plaster
 * 关键词把 `wall_white`、`roof_white`、`deck_stone`、`slab_concrete` 全部归到 mineral，
 * 实测 `modern_pool_villa.wild` 的 18 处墙面引用全在这一族。
 * 而在加这个分支之前，mineral 的高度场只有**各向同性**的细粒噪声 —— 近看是均匀的
 * 砂纸感，中远看就退化成一块纯色，这正是"白墙像塑料"的直接原因。
 * 手工抹面/批荡的真实特征是**拉长的抹痕 + 大块深浅斑**（各向异性、低频），
 * 两者都不是细粒噪声能表达的，所以必须单独写。
 */
const MINERAL_FAMILY_CODE = FAMILY_CODE.mineral

/**
 * 每个族的凹凸参数。relief 为高度场振幅（米），直接等于表面坡度（米/米）的上限量级，
 * 因此与像素密度无关；courseCells / grainFrequency 都是米制频率（每米周期数）。
 */
const RELIEF_PRESETS: Record<SurfaceFamily, {
  relief: number
  reliefRoughness: number
  courseCells: [number, number]
  grainFrequency: number
}> = {
  masonry: { relief: 0.009, reliefRoughness: 0.3, courseCells: [3.3, 6.6], grainFrequency: 6 },
  // 默认表面表现微起伏；厘米级振幅会让抹灰、木材和金属都长出粗颗粒。
  // 砖缝与显式木板/石英石图案仍由各自配方控制。
  mineral: { relief: 0.0012, reliefRoughness: 0.22, courseCells: [3.3, 6.6], grainFrequency: 12 },
  wood: { relief: 0.0005, reliefRoughness: 0.18, courseCells: [3.3, 6.6], grainFrequency: 16 },
  metal: { relief: 0.00004, reliefRoughness: 0.14, courseCells: [3.3, 6.6], grainFrequency: 20 },
  neutral: { relief: 0.0008, reliefRoughness: 0.2, courseCells: [3.3, 6.6], grainFrequency: 12 },
  glass: { relief: 0, reliefRoughness: 0, courseCells: [3.3, 6.6], grainFrequency: 12 },
}

/**
 * 默认世界的低成本表面层。它只补充克制的微变化，不替代专用砖 Shader 或 PBR 贴图。
 * 所有表面族共用同一 GPU Program，差异仅通过 uniform 表达。
 */
export function applyDefaultSurfaceMaterial(
  material: THREE.MeshStandardMaterial,
  descriptor: RenderMaterialDescriptor,
  materialSeed: string,
  uvScale: [number, number] = [1, 1],
): void {
  if (descriptor.family === 'glass' || descriptor.quality === 'fallback') return
  const params = createDefaultSurfaceParams(descriptor, materialSeed, uvScale)
  material.userData.wildDefaultSurface = params
  material.userData.wildDefaultSurfaceShaderVersion = SHADER_VERSION
  material.customProgramCacheKey = () => `wild-surface:${SHADER_VERSION}`
  material.onBeforeCompile = shader => installDefaultSurfaceShader(shader as MutableShader, params)
  material.needsUpdate = true
}

export function installDefaultSurfaceShader(
  shader: MutableShader,
  params: DefaultSurfaceParams,
  tilePeriod?: THREE.Vector2,
): void {
  const environment = getWorldEnvironmentUniforms()
  const rendering = getWorldRenderingUniforms()
  if (tilePeriod) shader.uniforms.wildPatternPeriod = { value: tilePeriod }
  Object.assign(shader.uniforms, {
    wildSurfaceFamily: { value: params.familyCode },
    wildSurfacePattern: { value: params.patternCode },
    wildPatternUvScale: { value: new THREE.Vector2(...params.uvScale) },
    wildSurfaceSeed: { value: params.seed },
    wildSurfaceScale: { value: params.scale },
    wildSurfaceColorVariation: { value: params.colorVariation },
    wildSurfaceRoughnessVariation: { value: params.roughnessVariation },
    wildSurfaceRelief: { value: params.relief },
    wildSurfaceReliefRoughness: { value: params.reliefRoughness },
    wildSurfaceCourseCells: {
      value: new THREE.Vector2(params.courseCells[0], params.courseCells[1]),
    },
    wildSurfaceGrainFrequency: { value: params.grainFrequency },
    wildWorldWetness: environment.wetness,
    wildWorldRain: environment.rain,
    wildWorldSnow: environment.snow,
    wildWorldDust: environment.dust,
    wildSurfaceEnabled: rendering.surfaceEnabled,
    wildSurfaceToonEnabled: rendering.toonEnabled,
    wildSurfaceQuality: rendering.surfaceQuality,
    wildWeatherEnabled: rendering.weatherEnabled,
    wildWeatherQuality: rendering.weatherQuality,
    wildWetnessAbsorption: { value: params.wetnessAbsorption },
    wildWetnessDarkening: { value: params.wetnessDarkening },
    wildWetnessRoughnessReduction: { value: params.wetnessRoughnessReduction },
    wildWetnessNormalFlattening: { value: params.wetnessNormalFlattening },
    wildRainStreakStrength: { value: params.rainStreakStrength },
    wildSnowAdhesion: { value: params.snowAdhesion },
    wildDustAdhesion: { value: params.dustAdhesion },
  })

  shader.vertexShader = shader.vertexShader
    .replace(
      '#include <common>',
      `#include <common>
varying vec2 vWildPatternUv;
varying vec3 vWildDefaultWorldNormal;
varying vec3 vWildDefaultWorldPosition;`,
    )
    .replace('#include <uv_vertex>', '#include <uv_vertex>\nvWildPatternUv = uv;')
    .replace(
      '#include <defaultnormal_vertex>',
      `#include <defaultnormal_vertex>
// transformedNormal 已包含实例变换；从视图空间还原世界法线。
vWildDefaultWorldNormal = inverseTransformDirection(transformedNormal, viewMatrix);`,
    )
    .replace(
      '#include <worldpos_vertex>',
      `#include <worldpos_vertex>
vec4 wildDefaultWorldPosition = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  wildDefaultWorldPosition = instanceMatrix * wildDefaultWorldPosition;
#endif
vWildDefaultWorldPosition = (modelMatrix * wildDefaultWorldPosition).xyz;`,
    )

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
varying vec2 vWildPatternUv;
uniform vec2 wildPatternUvScale;
varying vec3 vWildDefaultWorldNormal;
varying vec3 vWildDefaultWorldPosition;
uniform int wildSurfaceFamily;
uniform int wildSurfacePattern;
uniform float wildSurfaceSeed;
uniform float wildSurfaceScale;
uniform float wildSurfaceColorVariation;
uniform float wildSurfaceRoughnessVariation;
uniform float wildWorldWetness;
uniform float wildWorldRain;
uniform float wildWorldSnow;
uniform float wildWorldDust;
uniform float wildSurfaceEnabled;
uniform float wildSurfaceToonEnabled;
uniform float wildSurfaceQuality;
uniform float wildWeatherEnabled;
uniform float wildWeatherQuality;
uniform float wildWetnessAbsorption;
uniform float wildWetnessDarkening;
uniform float wildWetnessRoughnessReduction;
uniform float wildWetnessNormalFlattening;
uniform float wildRainStreakStrength;
uniform float wildSnowAdhesion;
uniform float wildDustAdhesion;
uniform float wildSurfaceRelief;
uniform float wildSurfaceReliefRoughness;
uniform vec2 wildSurfaceCourseCells;
uniform float wildSurfaceGrainFrequency;
${PROCEDURAL_NOISE_GLSL}

/**
 * 按世界法线选主投影轴，把世界坐标折成「米制」平面坐标。
 * 这样凹凸尺度与 UV 约定无关：蓝图里既存在按米展开的 UV（屋面/外墙），
 * 也存在归一化 0..1 的 UV（楼板/门窗构件），用世界坐标才能同时正确。
 */
vec2 wildSurfaceMetricUv(vec3 worldPosition, vec3 worldNormal) {
  vec3 weight = abs(worldNormal);
  if (weight.x >= weight.y && weight.x >= weight.z) {
    return vec2(worldPosition.z, worldPosition.y);
  }
  if (weight.y >= weight.z) {
    return vec2(worldPosition.x, worldPosition.z);
  }
  return vec2(worldPosition.x, worldPosition.y);
}

/**
 * 错缝铺装（砖砌 / 瓦垄）：缝下沉、块面高低微差。
 * 返回约 [-1, 1] 的归一化高度，乘 wildSurfaceRelief 后即为米制高度。
 */
float wildSurfaceCourse(vec2 metric, vec2 cells, float seed) {
  vec2 grid = metric * cells;
  float row = floor(grid.y);
  grid.x += mod(row, 2.0) * 0.5;
  vec2 cell = floor(grid);
  vec2 local = fract(grid);
  vec2 edge = min(local, 1.0 - local);
  float face = smoothstep(0.0, 0.05, min(edge.x, edge.y));
  float block = wildHash21(cell + seed * 0.0017);
  // 叠一层沿进深方向的单调微倾，模拟瓦/砖一块压一块的叠压；否则块面完全平坦，
  // 只剩缝线，远看像贴上去的网格。
  return (face - 1.0) * 0.62 + (block - 0.5) * 0.3 * face + (local.y - 0.5) * 0.34 * face;
}

/** 细粒糙面：单倍频价值噪声，用于灰泥/混凝土/木/金属的微观起伏。 */
float wildSurfaceGrain(vec2 metric, float frequency, float seed) {
  return wildValueNoise(metric * frequency + vec2(seed * 0.0137, seed * 0.0071)) - 0.5;
}

/**
 * 抹面/批荡特征：**拉长的抹痕**（x）+ **大块深浅斑**（y），返回约 [-1,1]。
 *
 * 各向异性是刻意的：把横向频率压到 0.32、纵向抬到 2.6，等值线就变成横向长条，
 * 读起来才是"抹子走过的方向"；各向同性噪声只会得到一团团云斑，那是另一种材质。
 * 频率刻意取低（每米不到一次量级）：抹痕是**分米级**结构，
 * 高了就退化成细粒、和被它替代的 noise 没有区别，还会在远处闪。
 */
vec2 wildSurfacePlaster(vec2 metric, float seed) {
  return vec2(
    wildValueNoise(metric * vec2(0.32, 2.6) + vec2(seed * 0.0079, seed * 0.0023)) - 0.5,
    wildFbm(metric * 0.55 + vec2(seed * 0.0031, seed * 0.0053)) - 0.5
  );
}

float wildGrainWeight(vec2 pixelSpan, vec2 frequency) {
  vec2 footprint = pixelSpan * frequency;
  return 1.0 - smoothstep(0.35, 0.9, max(footprint.x, footprint.y));
}

float wildFilteredSine(float phase, float minPhaseSpan) {
  float phaseSpan = max(fwidth(phase), minPhaseSpan);
  return sin(phase) * (1.0 - smoothstep(1.0, 3.141593, phaseSpan));
}

// 拉丝和织物约每米 570 个周期。一个像素覆盖半个周期时保留一半对比度，
// 避免刚好两像素宽的细纹在中景突然消失。
vec2 wildFineLineWeight(vec2 pixelSpan) {
  return 1.0 - smoothstep(vec2(0.25), vec2(0.75), pixelSpan * 570.0);
}

// 按像素与细缝的重叠面积着色，保留缝宽并平滑亚像素边缘。
float wildJointCoverage(float edge, float halfWidth, float pixelSpan) {
  float radius = max(pixelSpan * 0.5, 0.0001);
  float covered = min(edge + radius, halfWidth) - max(edge - radius, -halfWidth);
  return clamp(covered / (2.0 * radius), 0.0, 1.0);
}

float wildJointCoverage(vec2 edge, float halfWidth, vec2 pixelSpan) {
  return max(wildJointCoverage(edge.x, halfWidth, pixelSpan.x), wildJointCoverage(edge.y, halfWidth, pixelSpan.y));
}

vec3 wildQuartzSurface(vec2 metric, vec2 pixelSpan, float seed) {
  float fade = wildGrainWeight(pixelSpan, vec2(180.0));
  float grain = wildValueNoise(metric * 180.0 + seed * 0.0013);
  float flecks = smoothstep(0.64, 0.9, grain) * fade;
  float cloud = wildValueNoise(metric * 1.4 + seed * 0.0031) - 0.5;
  return vec3(cloud * 0.45 + (flecks - 0.08) * 0.9, (grain - 0.5) * fade, -flecks * 0.4);
}

vec3 wildPlankSurface(vec2 metric, vec2 pixelSpan, float seed) {
  vec2 grid = metric / vec2(0.18, 1.2);
  grid.y += mod(floor(grid.x), 3.0) / 3.0;
  vec2 cell = floor(grid);
  vec2 edge = min(fract(grid), 1.0 - fract(grid)) * vec2(0.18, 1.2);
  float seam = wildJointCoverage(edge, 0.00165, pixelSpan);
  float board = wildHash21(cell + seed * 0.0017) - 0.5;
  float boardWeight = wildGrainWeight(pixelSpan, vec2(1.0 / 0.18, 1.0 / 1.2));
  float rings = wildFilteredSine(
    metric.x * 82.0 + wildFbm(metric * vec2(5.0, 0.35)) * 15.0 + board * 4.0, pixelSpan.x * 82.0
  );
  float grain = wildFilteredSine(
    metric.x * 460.0 + wildValueNoise(metric * vec2(4.0, 0.8)) * 14.0, pixelSpan.x * 460.0
  );
  return vec3(board * boardWeight * 0.65 + rings * 0.22 + grain * 0.12 - seam,
    rings * 0.04 + grain * 0.08 - seam, grain * 0.1 + seam * 0.5);
}

vec3 wildPatternSurface(vec2 metric, float seed, int pattern) {
  vec2 pixelSpan = fwidth(metric);
  float px = max(pixelSpan.x, pixelSpan.y);
  vec3 surface = vec3(0.0);
  if (pattern == 1) {
    surface = wildQuartzSurface(metric, pixelSpan, seed);
  } else if (pattern == 2) {
    surface = wildPlankSurface(metric, pixelSpan, seed);
  } else if (pattern == 3) {
    vec2 plaster = wildSurfacePlaster(metric, seed);
    float grain = wildSurfaceGrain(metric, 95.0, seed)
      * (1.0 - smoothstep(0.004, 0.018, px));
    surface = vec3(plaster.x * 0.65 + plaster.y * 0.45, plaster.x * 0.4 + grain * 0.2, grain);
  } else if (pattern == 4) {
    float cloud = wildFbm(metric * 2.8 + seed * 0.0017) - 0.5;
    float pores = smoothstep(0.74, 0.9, wildValueNoise(metric * 125.0 + seed * 0.003))
      * (1.0 - smoothstep(0.003, 0.014, px));
    vec2 panel = min(fract(metric / vec2(1.2, 0.6)), 1.0 - fract(metric / vec2(1.2, 0.6))) * vec2(1.2, 0.6);
    float joint = wildJointCoverage(panel, 0.001, pixelSpan);
    surface = vec3(cloud * 1.3 - pores * 0.45 - joint * 0.1, cloud * 0.12 - pores * 0.45 - joint * 0.15, pores * 0.4);
  } else if (pattern == 5) {
    float flow = wildFbm(metric * vec2(0.8, 3.5) + seed * 0.001);
    // 断续的石层由低频色斑主导，避免整块石材在顶面铺开时形成等强度的条纹。
    float layers = wildFilteredSine(metric.y * 42.0 + flow * 15.0, pixelSpan.y * 42.0) * 0.10;
    float pores = smoothstep(0.64, 0.86, wildValueNoise(metric * vec2(90.0, 230.0) + seed * 0.002))
      * wildGrainWeight(pixelSpan, vec2(90.0, 230.0));
    surface = vec3(layers + (flow - 0.5) * 0.7 - pores * 0.6, layers * 0.08 - pores * 0.6, pores * 0.65);
  } else if (pattern == 6) {
    vec2 cell = floor(metric / 0.6);
    vec2 edge = min(fract(metric / 0.6), 1.0 - fract(metric / 0.6)) * 0.6;
    float joint = wildJointCoverage(edge, 0.002, pixelSpan);
    float tile = wildHash21(cell + seed * 0.0017) - 0.5;
    float grain = wildSurfaceGrain(metric, 85.0, seed) * (1.0 - smoothstep(0.004, 0.015, px));
    surface = vec3(tile * 0.16 + grain * 0.04 - joint * 0.7, grain * 0.025 - joint, joint * 0.8);
  } else if (pattern == 7) {
    float brush = sin(metric.y * 3600.0 + wildValueNoise(metric * vec2(2.0, 65.0)) * 7.0)
      * wildFineLineWeight(pixelSpan).y;
    surface = vec3(brush * 0.3, brush * 0.4, brush * 0.35);
  } else if (pattern == 8) {
    // 斜视时经纬线的可见精度不同，单独滤波并在交织格无法分辨时取平均。
    vec2 weight = wildFineLineWeight(pixelSpan);
    vec2 weave = sin(metric * 3600.0) * weight;
    float over = mod(floor(metric.x * 570.0) + floor(metric.y * 570.0), 2.0);
    over = mix(0.5, over, min(weight.x, weight.y));
    float thread = mix(weave.x * 0.65 + weave.y * 0.2, weave.y * 0.65 + weave.x * 0.2, over);
    surface = vec3(thread * 0.5, thread, -abs(thread) * 0.3);
  }
  return surface;
}
${tilePeriod ? `
uniform vec2 wildPatternPeriod;

vec3 wildTilePattern(vec2 metric, float seed, int pattern) {
  vec2 period = wildPatternPeriod;
  // 在接缝附近过渡到相邻的样本，使颜色、粗糙度与凹凸连续。
  vec2 weight = smoothstep(0.82 * period, period, metric);
  vec3 base = wildPatternSurface(metric, seed, pattern);
  vec3 left = wildPatternSurface(metric - vec2(period.x, 0.0), seed, pattern);
  vec3 bottom = wildPatternSurface(metric - vec2(0.0, period.y), seed, pattern);
  vec3 corner = wildPatternSurface(metric - period, seed, pattern);
  return mix(mix(base, left, weight.x), mix(bottom, corner, weight.x), weight.y);
}
` : ''}`,
    )
    .replace(
      '#include <map_fragment>',
      `#include <map_fragment>
float wildDefaultSurfaceAmount = wildSurfaceEnabled * wildSurfaceQuality;
// 动画表现收敛默认微噪声；显式石材、木板、瓷砖图案保持原有细节。
if (wildSurfacePattern == 0) wildDefaultSurfaceAmount *= mix(1.0, 0.2, wildSurfaceToonEnabled);
float wildWeatherAmount = wildWeatherEnabled * wildWeatherQuality;
// 表面微变化噪声只在「表面层启用」或「雪/尘天气启用」时才计算；
// 关闭功能时通过 uniform 分支直接跳过，输出与原来完全一致。
float wildDefaultNoise = 0.5;
float wildDefaultDetail = 0.5;
float wildDefaultPattern = 0.0;
float wildSurfaceReliefUnit = 0.0;
// 抹面特征只在 mineral 分支里赋值；这里先给初值是为了让它在外层 if 之外也可读。
vec2 wildPlaster = vec2(0.0);
vec3 wildSpecialSurface = vec3(0.0);
if (wildDefaultSurfaceAmount > 0.0 || wildWeatherAmount * (wildWorldSnow + wildWorldDust) > 0.0) {
  // 色差与凹凸共用米制坐标，避免归一化 UV 把同一木纹/金属拉丝拉伸到整件构件。
  vec2 wildDefaultUv = (wildSurfacePattern > 0 ? vWildPatternUv * wildPatternUvScale
    : wildSurfaceMetricUv(vWildDefaultWorldPosition, normalize(vWildDefaultWorldNormal))) * wildSurfaceScale;
  if (wildSurfacePattern == 0 || wildWeatherAmount * (wildWorldSnow + wildWorldDust) > 0.0) {
    wildDefaultNoise = wildFbm(wildDefaultUv + vec2(wildSurfaceSeed * 0.0017));
    wildDefaultDetail = wildFbm(wildDefaultUv * 3.1 + vec2(wildSurfaceSeed * 0.0041));
    wildDefaultPattern = (wildDefaultNoise - 0.5) * 0.72 + (wildDefaultDetail - 0.5) * 0.28;
  }
  if (wildSurfacePattern > 0) {
    vec2 metric = vWildPatternUv * wildPatternUvScale;
    wildSpecialSurface = ${tilePeriod ? 'wildTilePattern' : 'wildPatternSurface'}(metric, wildSurfaceSeed, wildSurfacePattern);
    wildDefaultPattern = wildSpecialSurface.x;
  } else if (wildSurfaceFamily == 2) {
    float wildWoodWave = sin(
      wildDefaultUv.y * 7.0 + wildFbm(vec2(wildDefaultUv.x * 0.18, wildDefaultUv.y * 0.7)) * 5.0
    );
    wildDefaultPattern = wildDefaultPattern * 0.42 + wildWoodWave * 0.08;
  } else if (wildSurfaceFamily == 3) {
    float wildMetalBrush = sin(wildDefaultUv.y * 42.0 + wildDefaultDetail * 2.0) * 0.035;
    wildDefaultPattern = wildDefaultPattern * 0.2 + wildMetalBrush;
  } else if (wildSurfaceFamily == ${MINERAL_FAMILY_CODE}) {
    // 抹面：颜色上的不匀主要来自低频的抹痕与斑，而不是细粒。
    // ⚠️ 这里必须用**米制世界坐标**（和下面 relief 用的 wildSurfaceMetric 同一套），
    // 不能用 wildDefaultUv：蓝图里楼板/门窗构件是归一化 0..1 UV、外墙是米制 UV，
    // 两套混着用会让"颜色斑"和"凹凸痕"落在画面上的不同位置 —— 看起来像贴错图。
    wildPlaster = wildSurfacePlaster(
      wildSurfaceMetricUv(vWildDefaultWorldPosition, normalize(vWildDefaultWorldNormal)),
      wildSurfaceSeed
    );
    wildDefaultPattern = wildDefaultPattern * 0.5 + wildPlaster.x * 0.62 + wildPlaster.y * 0.44;
  }
#if __VERSION__ >= 300 && !defined( FLAT_SHADED )
  if (wildSurfacePattern > 0) {
    wildSurfaceReliefUnit = wildSpecialSurface.y;
  } else if (wildDefaultSurfaceAmount > 0.0 && wildSurfaceRelief > 0.0) {
    // 用视图空间 vNormal 还原世界法线：此处 normal 尚未由 normal_fragment_begin 声明。
    vec2 wildSurfaceMetric = wildSurfaceMetricUv(
      vWildDefaultWorldPosition,
      inverseTransformDirection(vNormal, viewMatrix)
    );
    // 一个特征小于约 1 像素时淡出，避免高频闪烁。粗/细两级按各自频率分别淡出，
    // 否则细粒会把整体提前淡掉（远处本该保留粗颗粒）。
    float wildSurfacePx = max(fwidth(wildSurfaceMetric.x), fwidth(wildSurfaceMetric.y));
    float wildSurfaceFreq = wildSurfaceFamily == ${MASONRY_FAMILY_CODE}
      ? max(wildSurfaceCourseCells.x, wildSurfaceCourseCells.y)
      : wildSurfaceGrainFrequency;
    float wildSurfaceMainFade = 1.0 - smoothstep(0.5, 1.0, wildSurfacePx * wildSurfaceFreq);
    float wildSurfaceFineFade = 1.0 - smoothstep(
      0.5, 1.0, wildSurfacePx * wildSurfaceFreq * 3.2
    );
    // 细粒糙面：两个倍频。单倍频要么近看呈团块，要么远处留不住。
    float wildSurfaceGrainNoise =
      wildSurfaceGrain(wildSurfaceMetric, wildSurfaceGrainFrequency, wildSurfaceSeed)
        * wildSurfaceMainFade
      + wildSurfaceGrain(
          wildSurfaceMetric, wildSurfaceGrainFrequency * 3.2, wildSurfaceSeed + 91.0
        ) * 0.45 * wildSurfaceFineFade;
    if (wildSurfaceFamily == ${MASONRY_FAMILY_CODE}) {
      // 砖缝/瓦垄为主体，另叠一层细粒与一层已算好的 fbm，避免块面过于"塑料平整"。
      wildSurfaceReliefUnit = wildSurfaceCourse(
        wildSurfaceMetric, wildSurfaceCourseCells, wildSurfaceSeed
      ) * wildSurfaceMainFade
        + wildSurfaceGrainNoise * 0.3
        + (wildDefaultDetail - 0.5) * 0.35;
    } else if (wildSurfaceFamily == ${MINERAL_FAMILY_CODE}) {
      // 抹面：抹痕/斑是低频结构，所以只吃 mainFade，不做细粒那级淡出 ——
      // 远处该保留的正是"整面墙深浅不匀"，那是辨认手工抹面的主要线索。
      // 细粒只留 0.75 权重，否则会在抹痕上再糊一层砂纸感，反而回到"塑料"。
      wildSurfaceReliefUnit = wildSurfaceGrainNoise * 0.75
        + wildPlaster.x * 1.15
        + wildPlaster.y * 0.7
        + (wildDefaultDetail - 0.5) * 0.4;
    } else {
      // 灰泥/混凝土/木/金属：细粒为主 + 复用 wildDefaultDetail（其 fbm 已含 0.15m~4cm 多倍频），
      // 不额外增加 fbm 采样开销。
      wildSurfaceReliefUnit = wildSurfaceGrainNoise + (wildDefaultDetail - 0.5) * 0.8;
    }
  }
#endif
}
if (wildDefaultSurfaceAmount > 0.0) {
  diffuseColor.rgb *= 1.0 + wildDefaultPattern * wildSurfaceColorVariation * wildDefaultSurfaceAmount;
}
float wildMaterialWetness = wildWorldWetness * wildWetnessAbsorption * wildWeatherAmount;
diffuseColor.rgb *= 1.0 - wildMaterialWetness * wildWetnessDarkening;`,
    )
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>
vec3 wildDefaultNormal = normalize(vWildDefaultWorldNormal);
float wildVerticalMask = 1.0 - abs(wildDefaultNormal.y);
float wildRainMask = 0.0;
if (wildWeatherAmount * wildWorldRain * wildRainStreakStrength > 0.0) {
  float wildRainColumns = wildFbm(vec2(
    vWildDefaultWorldPosition.x * 1.7 + vWildDefaultWorldPosition.z * 0.9,
    vWildDefaultWorldPosition.y * 0.12 + wildSurfaceSeed * 0.002
  ));
  wildRainMask = smoothstep(0.56, 0.84, wildRainColumns)
    * wildVerticalMask * wildWorldRain * wildRainStreakStrength * wildWeatherAmount;
}
diffuseColor.rgb *= 1.0 - wildRainMask * 0.16;
float wildUpward = smoothstep(0.28, 0.82, wildDefaultNormal.y);
float wildSnowMask = wildUpward * wildWorldSnow * wildSnowAdhesion * wildWeatherAmount
  * smoothstep(0.2, 0.72, wildDefaultDetail);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.93, 0.95), clamp(wildSnowMask, 0.0, 0.82));
float wildDustMask = wildUpward * wildWorldDust * wildDustAdhesion * wildWeatherAmount
  * smoothstep(0.18, 0.8, 1.0 - wildDefaultNoise);
diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.52, 0.44, 0.32), clamp(wildDustMask * 0.42, 0.0, 0.38));`,
    )
    .replace(
      '#include <roughnessmap_fragment>',
      `#include <roughnessmap_fragment>
roughnessFactor = clamp(
  roughnessFactor
    + wildDefaultPattern * wildSurfaceRoughnessVariation * wildDefaultSurfaceAmount
    + wildSpecialSurface.z * wildSurfaceRoughnessVariation * wildDefaultSurfaceAmount
    - wildSurfaceReliefUnit * wildSurfaceReliefRoughness * wildDefaultSurfaceAmount
    - wildMaterialWetness * wildWetnessRoughnessReduction,
  0.04,
  1.0
);`,
    )
    .replace(
      '#include <normal_fragment_maps>',
      `vec3 wildDefaultBaseNormal = normal;
#include <normal_fragment_maps>
normal = normalize(mix(
  normal,
  wildDefaultBaseNormal,
  clamp(wildMaterialWetness * wildWetnessNormalFlattening, 0.0, 0.7)
));
#if __VERSION__ >= 300 && !defined( FLAT_SHADED )
if (wildDefaultSurfaceAmount > 0.0 && wildSurfaceRelief > 0.0) {
  // 无参数化凹凸（Mikkelsen listing 3）：只给高度场，不需要切线，斜屋面同样成立。
  // 这里刻意不归一化屏幕空间导数：未归一化时扰动角恰好等于真实坡度（米/米），
  // 与像素密度无关；若像 three 的 bumpmap 那样归一化，强度会随分辨率漂移。
  vec3 wildSurfaceSigmaX = dFdx(-vViewPosition);
  vec3 wildSurfaceSigmaY = dFdy(-vViewPosition);
  float wildSurfaceHeight = wildSurfaceRelief * wildSurfaceReliefUnit * wildDefaultSurfaceAmount;
  vec2 wildSurfaceSlope = vec2(dFdx(wildSurfaceHeight), dFdy(wildSurfaceHeight));
  vec3 wildSurfaceR1 = cross(wildSurfaceSigmaY, normal);
  vec3 wildSurfaceR2 = cross(normal, wildSurfaceSigmaX);
  float wildSurfaceDet = dot(wildSurfaceSigmaX, wildSurfaceR1) * faceDirection;
  vec3 wildSurfaceGrad = sign(wildSurfaceDet) * (
    wildSurfaceSlope.x * wildSurfaceR1 + wildSurfaceSlope.y * wildSurfaceR2
  );
  vec3 wildSurfacePerturbed = abs(wildSurfaceDet) * normal - wildSurfaceGrad;
  float wildSurfaceLength = length(wildSurfacePerturbed);
  normal = wildSurfaceLength > 1e-9 ? wildSurfacePerturbed / wildSurfaceLength : normal;
}
#endif`,
    )
}

function createDefaultSurfaceParams(
  descriptor: RenderMaterialDescriptor,
  materialSeed: string,
  uvScale: [number, number],
): DefaultSurfaceParams {
  const family = descriptor.family
  // 各族的基础不匀度。mineral 单独一档（不像 masonry 那样靠砖块哈希出变化，
  // 它的不匀必须来自低频抹痕，所以色差权重比 neutral/mineral 共用档更高）。
  const base = family === 'masonry'
    ? { scale: 2.1, color: 0.11, roughness: 0.13 }
    : family === 'mineral'
      ? { scale: 2.1, color: 0.16, roughness: 0.13 }
      : family === 'wood'
        ? { scale: 5.2, color: 0.1, roughness: 0.085 }
        : family === 'metal'
          ? { scale: 8.5, color: 0.045, roughness: 0.065 }
          : { scale: 3.5, color: 0.04, roughness: 0.05 }
  const relief = RELIEF_PRESETS[family]
  const pattern = descriptor.pattern ? PATTERNS[descriptor.pattern] : undefined
  const patternCode = pattern?.code ?? 0
  return {
    family,
    familyCode: FAMILY_CODE[family],
    patternCode,
    uvScale,
    tileSize: pattern ? pattern.tileSize ?? [2.4, 2.4] : undefined,
    seed: hashString(materialSeed) % 65521,
    scale: base.scale,
    colorVariation: pattern?.color ?? base.color,
    roughnessVariation: pattern?.roughness ?? base.roughness,
    relief: pattern?.relief ?? relief.relief,
    reliefRoughness: patternCode ? 0.04 : relief.reliefRoughness,
    courseCells: relief.courseCells,
    grainFrequency: relief.grainFrequency,
    wetnessAbsorption: descriptor.environmentResponse.wetness?.absorption ?? 0,
    wetnessDarkening: descriptor.environmentResponse.wetness?.colorDarkening ?? 0,
    wetnessRoughnessReduction: descriptor.environmentResponse.wetness?.roughnessReduction ?? 0,
    wetnessNormalFlattening: descriptor.environmentResponse.wetness?.normalFlattening ?? 0.24,
    rainStreakStrength: descriptor.environmentResponse.rainStreak?.strength ?? 0,
    snowAdhesion: descriptor.environmentResponse.snow?.adhesion ?? 0,
    dustAdhesion: descriptor.environmentResponse.dust?.adhesion ?? 0,
  }
}

function hashString(value: string): number {
  let hash = 2166136261
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

import type { Blueprint, MaterialDef } from '../types/blueprint'
import type { SceneOperation } from '../types/scenePatch'

/** 墙饰带默认尺寸（米）：勒脚自墙底向上，压顶骑在墙顶向上。 */
export const WALL_TRIM_DEFAULTS = {
  baseboard: { height: 0.14, protrude: 0.01 },
  coping: { height: 0.055, protrude: 0.02 },
} as const

/** 墙饰带默认材质：混凝土勒脚 + 石材压顶（与六构件样板同表）。 */
export const WALL_TRIM_SURFACES: Record<keyof typeof WALL_TRIM_DEFAULTS, { name: string; material: MaterialDef }> = {
  baseboard: {
    name: '建模_混凝土勒脚',
    material: {
      baseColor: [0.42, 0.41, 0.39], roughness: 0.88, metallic: 0, albedo: 1,
      lightingCondition: 'D65_noon', surfaceFamily: 'mineral', surfacePattern: 'concrete',
    },
  },
  coping: {
    name: '建模_石材压顶',
    material: {
      baseColor: [0.70, 0.685, 0.65], roughness: 0.70, metallic: 0, albedo: 1,
      lightingCondition: 'D65_noon', surfaceFamily: 'mineral', surfacePattern: 'travertine',
    },
  },
}

/** 绘制墙工具默认带的饰带字段（每次返回新对象，避免调用方共用引用）。 */
export function defaultWallTrim() {
  return {
    baseboard: {
      height: WALL_TRIM_DEFAULTS.baseboard.height,
      protrude: WALL_TRIM_DEFAULTS.baseboard.protrude,
      material: WALL_TRIM_SURFACES.baseboard.name,
    },
    coping: {
      height: WALL_TRIM_DEFAULTS.coping.height,
      protrude: WALL_TRIM_DEFAULTS.coping.protrude,
      material: WALL_TRIM_SURFACES.coping.name,
    },
  }
}

/** 蓝图里缺哪个饰带材质就补哪个 upsert_material 操作。 */
export function wallTrimMaterialOperations(blueprint: Blueprint): SceneOperation[] {
  return (Object.keys(WALL_TRIM_SURFACES) as Array<keyof typeof WALL_TRIM_SURFACES>)
    .filter(kind => !blueprint.materials?.[WALL_TRIM_SURFACES[kind].name])
    .map(kind => ({
      op: 'upsert_material' as const,
      name: WALL_TRIM_SURFACES[kind].name,
      material: { ...WALL_TRIM_SURFACES[kind].material },
    }))
}

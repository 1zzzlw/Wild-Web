import * as compiler from 'wild-core/compiler'
import type { CompileObserver } from 'wild-core/profiler'
import type { Blueprint as CoreBlueprint } from 'wild-core/types'
import type { Blueprint } from '../types/blueprint'

// 兼容锁定的 1.0.3 发布包。仅在内核提供对应能力时解析设计约束。
const resolveDesign = Reflect.get(compiler, 'resolveBlueprintDesign') as unknown as
  ((source: Blueprint) => { blueprint: Blueprint; elevations: Record<string, number> }) | undefined
const hasDesign = Reflect.get(compiler, 'hasBlueprintDesign') as ((source: Blueprint) => boolean) | undefined

export function hasSceneDesign(blueprint: Blueprint): boolean {
  if (hasDesign) return hasDesign(blueprint)
  const { geometry } = blueprint
  return !!(blueprint.levels || geometry.rooms || geometry.assemblies
    || geometry.placements?.some(p => (p.layout as { type?: string })?.type !== 'grid')
    || geometry.elements?.some(e => e && (e.level || e.fromFloor || e.toFloor
      || (e.type === 'floor' && Array.isArray(e.holes) && e.holes.some(h => !Array.isArray(h)))))
    || geometry.components?.some(c => c && ('anchor' in c || 'followHole' in c || String(c.type) === 'assembly')))
}

export function sceneDesignError(source: Blueprint): string | undefined {
  if (!resolveDesign && hasSceneDesign(source)) return '当前 wild-core 版本不支持此蓝图的设计规则，请升级内核后重新加载'
}

export function compileSceneComponents(blueprint: Blueprint, observer?: CompileObserver) {
  const error = sceneDesignError(blueprint)
  if (error) throw new Error(error)
  const components = !resolveDesign && blueprint.geometry.components?.map(component => {
    if (component.type !== 'railing') return component
    const oldRailing = component as unknown as { infillType?: string; barSpacing?: number; barWidth?: number }
    if (oldRailing.infillType !== 'bars') return component

    // 发布版用密排立柱呈现旧蓝图里的竖向栅条，原图仍保留导出所需的参数。
    return {
      ...component,
      infillType: undefined,
      postSpacing: oldRailing.barSpacing ?? .11,
      postRadius: (oldRailing.barWidth ?? .016) / 2,
    }
  })
  const source = components ? { ...blueprint, geometry: { ...blueprint.geometry, components } } : blueprint
  const result = compiler.compileBlueprintComponents(source as unknown as CoreBlueprint, observer)
  return { ...result, resolvedBlueprint: 'resolvedBlueprint' in result ? result.resolvedBlueprint : blueprint }
}

/** 仅供测量、拾取、平面绘制读取。Patch、撤销和持久化始终使用源稿。 */
export function resolveSceneDesign(source: Blueprint) {
  if (resolveDesign && hasSceneDesign(source)) return resolveDesign(source)
  return { blueprint: source, elevations: {} as Record<string, number> }
}

import { compileBlueprintComponents } from 'wild-core/compiler'
import type { CompileObserver } from 'wild-core/profiler'
import type { Blueprint as CoreBlueprint } from 'wild-core/types'
import type { Blueprint } from '../types/blueprint'

export function compileSceneComponents(blueprint: Blueprint, observer?: CompileObserver) {
  const components = blueprint.geometry.components?.map(component => {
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
  return compileBlueprintComponents(source as unknown as CoreBlueprint, observer)
}

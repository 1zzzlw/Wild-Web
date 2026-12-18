import type { GeometrySection } from '../types/blueprint'
import { deepClone } from '../utils/common'

/** 把目录物品的模板实例展开为可写进编辑器的独立零件。 */
export function expandItemParts({ elements, templates, instances }: GeometrySection) {
  if (!instances?.length) return elements ?? []

  const parts = deepClone(elements ?? [])
  for (const [index, instance] of instances.entries()) {
    const template = templates && Object.hasOwn(templates, instance.ref) ? templates[instance.ref] : undefined
    if (!template) throw new Error(`实例引用的模板 "${instance.ref}" 不存在`)

    const id = instance.id || `${instance.ref}_${index}`
    if ((template.type !== 'primitive' && template.type !== 'solid') ||
        (template.type === 'solid' && template.kind === 'boolean') ||
        [template.position, template.rotation].some(value => Array.isArray(value) && value.some(axis => axis !== 0)) ||
        (Array.isArray(template.scale) && template.scale.some(axis => axis !== 1))) {
      throw new Error(`物品实例 ${id} 需要以局部原点定义的独立零件模板`)
    }

    const part = deepClone(template)
    part.id = id
    part.position = [...instance.position]
    if (instance.rotation) part.rotation = [...instance.rotation]
    if (instance.scale) part.scale = [...instance.scale]
    if (typeof part.material === 'string' && instance.materialOverride && Object.hasOwn(instance.materialOverride, part.material)) {
      part.material = instance.materialOverride[part.material] || part.material
    }
    parts.push(part)
  }
  return parts
}

import type {
  ComponentSpec,
  GeometryElement,
  Vec3,
  WallParams,
  CurveSegment,
} from 'wild-core/types'
import { Euler, Quaternion, Vector3 } from 'three'
import { resolveSpatialRelations } from 'wild-core/primitive'
import { createWallCoordinateFrame, getComponentCompiler, getRecipe, translateWallCoordinates, translateRoofAttachmentPoints } from 'wild-core/compiler'
import { buildGeometryRelationIndex, collectGeometryDependents, getGeometryReferences } from 'wild-core/relationships'
import type { Blueprint } from '../types/blueprint'
import type { SceneOperation } from '../types/scenePatch'
import { expandItemSelection, selectedItemGroup } from './itemGroups'
import { resolveSceneDesign } from './compileSceneComponents'

type WallAnchor = { offset?: number; normalOffset?: number; sillHeight: number } & (
  | { horizontal: 'start' | 'center' | 'end' }
  | { horizontal: 'ratio'; ratio: number }
  | { horizontal: 'alignTo'; alignTo: string }
)

export function getWallAnchor(item: ComponentSpec | GeometryElement | null | undefined) {
  return item && 'anchor' in item ? item.anchor as WallAnchor : undefined
}

/** 将视口中的世界坐标位移转换为组件蓝图字段更新。 */
export function createComponentTranslationChanges(
  component: ComponentSpec | GeometryElement,
  delta: Vec3,
  elements: readonly unknown[],
): Record<string, unknown> {
  if (component.type === 'solid' && component.kind === 'boolean') {
    throw new Error('布尔结果通过移动输入实体定位，请使用 createGeometryTranslationOperations')
  }
  const editing = getComponentCompiler(component.type)?.editing
  const reference = getGeometryReferences(component)[0]
  if (reference?.coordinates === 'wall' && 'from' in component && component.from) {
    const host = elements.find(item => isRecord(item) && item.id === reference.targetId) as WallParams | undefined
    if (component.type === 'opening' && host?.curve
      && (Array.isArray(host.curve) ? host.curve : [host.curve]).some(curve => curve.type !== 'line')) {
      throw new Error('原生曲墙开口暂不支持直接拖动；请编辑沿墙参数或移动宿主墙')
    }
    return { from: translateWallAttachment(component.from, reference.targetId, delta, elements) }
  }
  if (reference?.field === 'parentRoof') {
    const item = component as { path?: Vec3[]; position?: Vec3 }
    const points = item.path || [item.position || [0, 0, 0]]
    const translated = translateRoofAttachmentPoints(reference.targetId, points, delta, { elements: elements as GeometryElement[], components: [] })
    return item.path ? { path: translated } : { position: translated[0] }
  }
  if (editing?.translation === 'path' && 'path' in component) {
    return { path: component.path!.map(point => add(point, delta)) }
  }
  if (editing?.translation === 'fromTo' || ['wall', 'floor', 'beam', 'stair'].includes(component.type)) {
    const item = component as GeometryElement & { from: Vec3; to?: Vec3 }
    const curve = component.type === 'wall' ? component.curve : undefined
    return { from: add(item.from, delta), ...(item.to ? { to: add(item.to, delta) } : {}),
      ...(curve ? { curve: translateWallCurve(curve, delta) } : {}),
    }
  }
  if (component.type === 'column') return { base: add(component.base, delta) }
  if (component.type === 'fan') return { position: add(component.position, delta), controlPosition: add(component.controlPosition, delta) }
  if (component.type === 'dense_brick') return { origin: add(component.origin, delta) }
  if (editing?.translation === 'lightBody' && component.type === 'light' && component.body) {
    return { position: add(component.position, delta), body: component.body.map(part => ({
      ...part,
      ...(part.position ? { position: add(part.position, delta) } : {}),
      ...(part.shape === 'profile_sweep' && part.path ? { path: part.path.map(p => add(p, delta)) } : {}),
    })) }
  }
  let position = (component as { position?: Vec3 }).position
  if (component.type === 'roof' && !position) {
    const resolved = resolveSpatialRelations(JSON.parse(JSON.stringify(elements)))
      .find(element => element.id === component.id)
    position = (resolved as { position?: Vec3 } | undefined)?.position
  }
  return { position: add(position || [0, 0, 0], delta) }
}

/** 原生元素与组合构件共用一次可撤销修改；移动墙时保留附属门窗的局部坐标。 */
export function createGeometryTranslationOperations(
  blueprint: Blueprint,
  selectedIds: readonly string[],
  delta: Vec3,
): SceneOperation[] {
  const source = buildGeometryRelationIndex(blueprint.geometry)
  const { geometry } = resolveSceneDesign(blueprint).blueprint
  const components = geometry.components || []
  const elements = geometry.elements as unknown as GeometryElement[]
  const componentIds = new Set(components.map(item => item.id))
  const items = new Map<string, ComponentSpec | GeometryElement>([...elements, ...components].map(item => [item.id, item]))
  const affected = getGeometryTranslationIds(blueprint, selectedIds, source)
  const itemPartIds = new Set(selectedItemGroup(blueprint, expandItemSelection(blueprint, selectedIds))?.[1].elements || [])
  const operations = [...affected].filter(id => items.has(id)).flatMap(id => {
    const item = items.get(id)!
    const authored = source.items.get(id) as GeometryElement | ComponentSpec
    if (item.type === 'solid' && item.kind === 'boolean') return []
    const inherited = getGeometryReferences(item).find(ref => affected.has(ref.targetId))
    if (inherited?.coordinates === 'surface' || inherited?.field === 'parentFloor') return []
    if (authored.type === 'railing' && 'followHole' in authored && authored.followHole) {
      throw new Error('栏杆跟随楼板洞口，请调整洞口或栏杆偏移')
    }
    if ((authored.type === 'wall' || authored.type === 'floor') && 'level' in authored && authored.level && Math.abs(delta[1]) > 1e-7) {
      throw new Error('构件已绑定楼层，请在楼层菜单调整层高')
    }
    const anchor = getWallAnchor(authored)
    if (anchor && inherited?.coordinates === 'wall') return []
    const changes = itemPartIds.has(id)
      ? createItemPartTranslationChanges(item as GeometryElement, delta)
      : inherited?.coordinates === 'wall' && 'from' in item && item.from
      ? { from: [item.from[0], item.from[1] + delta[1], item.from[2]] }
      : createComponentTranslationChanges(item.type === 'wall' || anchor ? item : authored,
          inherited?.field === 'parentRoof' ? [0, 0, 0] : delta, elements)
    if (authored.type === 'wall' && 'level' in authored && authored.level && isVec3(changes.from) && isVec3(changes.to)) {
      return [{ op: 'update_element' as const, id, changes: wallPlanChanges(changes.from, changes.to, changes.curve) }]
    }
    if (!inherited && isWallOpening(item) && isVec3(changes.from)) {
      const wall = items.get(item.parentWall)
      if (wall?.type === 'wall') {
        const { length } = createWallCoordinateFrame(wall)
        const bottom = Math.min(wall.from[1], wall.to[1]), top = Math.max(wall.from[1], wall.to[1])
        const from: Vec3 = [Math.max(0, Math.min(length - item.width, changes.from[0])),
          Math.max(bottom, Math.min(top - item.height, changes.from[1])), item.from[2]]
        if (from.every((value, index) => Math.abs(value - item.from[index]!) < 1e-7)) return []
        changes.from = from
        if (anchor) {
          // 起边、终边和中心的正方向不同。目标窗随同移动时保留相对对齐量。
          const follows = anchor.horizontal === 'alignTo' && affected.has(anchor.alignTo)
          const along = follows ? 0 : (from[0] - item.from[0]) * (anchor.horizontal === 'end' ? -1 : 1)
          changes.anchor = { ...anchor, offset: (anchor.offset ?? 0) + along, sillHeight: from[1] - bottom }
        }
      }
    }
    return [{ op: componentIds.has(id) ? 'update_component' as const : 'update_element' as const, id, changes }]
  })
  const nextItems = new Map(items)
  for (const { id, changes } of operations) nextItems.set(id, { ...items.get(id)!, ...changes })
  for (const { id, changes } of operations) {
    const item = nextItems.get(id)
    if (isWallOpening(item) && !affected.has(item.parentWall)) assertUnoccupiedWallOpening(item, nextItems.values())
    if (changes.anchor) delete changes.from
  }
  return operations
}

function wallPlanChanges(from: Vec3, to: Vec3, curve?: unknown): Record<string, unknown> {
  return { start: [from[0], from[2]], end: [to[0], to[2]], ...(curve ? { curve } : {}) }
}

interface WallOpening {
  id: string
  type: 'door' | 'window' | 'bay_window' | 'opening'
  parentWall: string
  from: Vec3
  width: number
  height: number
}

function isWallOpening(item: unknown): item is WallOpening {
  if (!isRecord(item)) return false
  const { type, id, parentWall, from, width, height } = item
  return (type === 'door' || type === 'window' || type === 'bay_window' || type === 'opening')
    && typeof id === 'string' && typeof parentWall === 'string' && isVec3(from)
    && typeof width === 'number' && typeof height === 'number'
}

export function assertUnoccupiedWallOpening(opening: WallOpening, items: Iterable<unknown>) {
  if (findOverlappingWallOpening(opening, items)) throw new Error('门窗与墙上已有开口重叠')
}

export function findOverlappingWallOpening(opening: Omit<WallOpening, 'type'>, items: Iterable<unknown>) {
  const [left, sill] = opening.from
  for (const item of items) {
    if (!isWallOpening(item) || item.id === opening.id || item.parentWall !== opening.parentWall) continue
    if (left < item.from[0] + item.width - 1e-6 && left + opening.width > item.from[0] + 1e-6
      && sill < item.from[1] + item.height - 1e-6 && sill + opening.height > item.from[1] + 1e-6) {
      return item
    }
  }
}

/** Preview and commit share the same transitive affected set, even for unchanged local fields. */
export function getGeometryTranslationIds(blueprint: Blueprint, selectedIds: readonly string[],
  index = buildGeometryRelationIndex(blueprint.geometry)): Set<string> {
  const movable = expandItemSelection(blueprint, selectedIds).filter(id => {
    const item = index.items.get(id)
    return item && (item as { draggable?: boolean }).draggable !== false
  })
  const roots = new Set(movable)
  const queue = [...roots]
  for (let i = 0; i < queue.length; i++) {
    for (const ref of index.references.get(queue[i]!) || []) {
      if (ref.field === 'operands' && !roots.has(ref.targetId)) {
        roots.add(ref.targetId)
        queue.push(ref.targetId)
      }
    }
  }
  return collectGeometryDependents(index, roots)
}

function translateWallCurve(curve: NonNullable<WallParams['curve']>, delta: Vec3): NonNullable<WallParams['curve']> {
  const translate = (part: CurveSegment) => 'center' in part ? { ...part, center: add(part.center, delta) } : part
  return Array.isArray(curve) ? curve.map(translate) : translate(curve)
}

/** 绕构件自身中心水平旋转 90°，只改写 WILD 实际支持的朝向字段。 */
export function createGeometryRotationOperations(
  blueprint: Blueprint,
  selectedIds: readonly string[],
): SceneOperation[] {
  return planGeometryRotation(blueprint, selectedIds)?.operations ?? []
}

export function planGeometryRotation(
  blueprint: Blueprint,
  selectedIds: readonly string[],
): { operations: SceneOperation[]; ids: string[]; pivot?: Vec3 } | undefined {
  const itemGroup = selectedItemGroup(blueprint, expandItemSelection(blueprint, selectedIds))
  if (itemGroup) return createItemRotationOperations(blueprint, itemGroup[1].elements)
  if (selectedIds.length !== 1) return
  const id = selectedIds[0]
  const component = blueprint.geometry.components?.find(item => item.id === id)
  const element = blueprint.geometry.elements.find(item => item.id === id) as GeometryElement | undefined
  const item = component || element
  if (!item || (component && component.draggable === false)) return
  if (item.type === 'railing' && 'followHole' in item && item.followHole) return
  const relations = buildGeometryRelationIndex(blueprint.geometry)
  const attached = collectGeometryDependents(relations, [id])
  if (attached.size > 1 && (item.type === 'floor' || item.type === 'roof')) return
  if ([...attached].some(child => (relations.references.get(child) || []).some(ref => attached.has(ref.targetId) && ref.coordinates === 'world'))) return
  let changes: Record<string, unknown>
  let pivot: Vec3 | undefined
  if (item.type === 'primitive' || item.type === 'furniture' || item.type === 'solid' && item.kind !== 'boolean') {
    pivot = item.position ?? [0, 0, 0]
    const current = item.rotation || [0, 0, 0]
    changes = { rotation: rotateOrientation(current) }
  } else if (component && getRecipe(component.type)?.coordinates === 'local') {
    const { position, rotation } = component as unknown as Record<string, unknown>
    if (!isVec3(position)) return
    pivot = position
    changes = { rotation: rotateOrientation(isVec3(rotation) ? rotation : [0, 0, 0]) }
  } else if (item.type === 'roof') {
    pivot = item.position
    changes = {
      span: item.depth,
      depth: item.span,
      ...(item.roofType === 'gable'
        ? { ridgeAxis: item.ridgeAxis === 'x' ? 'z' : 'x' }
        : {}),
    }
  } else if (item.type === 'railing' || item.type === 'cornice') {
    if (!item.path.length) return
    const xs = item.path.map(point => point[0])
    const zs = item.path.map(point => point[2])
    const center: Vec3 = [(Math.min(...xs) + Math.max(...xs)) / 2, 0, (Math.min(...zs) + Math.max(...zs)) / 2]
    pivot = center
    changes = { path: item.path.map(point => rotateQuarter(point, center)) }
  } else if (item.type === 'wall' || item.type === 'beam' || item.type === 'stair'
    || item.type === 'floor' || item.type === 'ramp') {
    if (('curve' in item && item.curve && (Array.isArray(item.curve) || item.curve.type !== 'line'))
      || (item.type === 'floor' && (!item.to || item.shape === 'circle'))) return
    const wall = item.type === 'wall' && 'level' in item && item.level
      ? resolveSceneDesign(blueprint).blueprint.geometry.elements.find(element => element.id === id) as unknown as WallParams | undefined
      : undefined
    const from = wall?.from ?? item.from
    const to = wall?.to ?? item.to
    if (!from || !to) return
    const center: Vec3 = [(from[0] + to[0]) / 2, 0, (from[2] + to[2]) / 2]
    pivot = center
    const rotatedFrom = rotateQuarter(from, center)
    const rotatedTo = rotateQuarter(to, center)
    changes = wall ? wallPlanChanges(rotatedFrom, rotatedTo) : item.type === 'floor'
      ? {
          from: [Math.min(rotatedFrom[0], rotatedTo[0]), from[1], Math.min(rotatedFrom[2], rotatedTo[2])],
          to: [Math.max(rotatedFrom[0], rotatedTo[0]), to[1], Math.max(rotatedFrom[2], rotatedTo[2])],
        }
      : { from: rotatedFrom, to: rotatedTo }
  } else {
    return
  }
  return { operations: [{ op: component ? 'update_component' : 'update_element', id, changes }], ids: [...attached], pivot }
}

function createItemPartTranslationChanges(element: GeometryElement, delta: Vec3): Record<string, unknown> {
  const item = element as GeometryElement & { position?: Vec3; path?: Vec3[] }
  if (isVec3(item.position)) return { position: add(item.position, delta) }
  if (Array.isArray(item.path) && item.path.every(isVec3)) {
    return { path: item.path.map(point => add(point, delta)) }
  }
  // 非布尔 solid 的 position 可省略，语义等价于原点。
  if (item.type === 'solid') return { position: delta }
  return {}
}

function createItemRotationOperations(blueprint: Blueprint, ids: readonly string[]) {
  const selected = new Set(ids)
  const parts = (blueprint.geometry.elements as unknown as GeometryElement[])
    .filter(element => selected.has(element.id))
  const points = parts.flatMap(itemPoints)
  if (!points.length) return
  const center: Vec3 = [
    (Math.min(...points.map(point => point[0])) + Math.max(...points.map(point => point[0]))) / 2,
    0,
    (Math.min(...points.map(point => point[2])) + Math.max(...points.map(point => point[2]))) / 2,
  ]
  const operations = parts.flatMap((part): SceneOperation[] => {
    if (part.type === 'solid' && part.kind === 'boolean') return []
    const item = part as GeometryElement & { position?: Vec3; rotation?: Vec3; path?: Vec3[] }
    if (Array.isArray(item.path) && item.path.every(isVec3) && !isVec3(item.position)) {
      return [{ op: 'update_element', id: item.id, changes: { path: item.path.map(point => rotateQuarter(point, center)) } }]
    }
    const position = isVec3(item.position) ? item.position : [0, 0, 0] as Vec3
    const rotation = isVec3(item.rotation) ? item.rotation : [0, 0, 0] as Vec3
    return [{
      op: 'update_element',
      id: item.id,
      changes: {
        position: rotateQuarter(position, center),
        rotation: rotateOrientation(rotation),
      },
    }]
  })
  return { operations, ids: [...ids], pivot: center }
}

function itemPoints(element: GeometryElement): Vec3[] {
  const item = element as GeometryElement & { position?: Vec3; path?: Vec3[] }
  if (isVec3(item.position)) return [item.position]
  if (Array.isArray(item.path) && item.path.every(isVec3)) return item.path
  return element.type === 'solid' && element.kind !== 'boolean' ? [[0, 0, 0]] : []
}

function rotateQuarter(point: Vec3, center: Vec3): Vec3 {
  return [center[0] + point[2] - center[2], point[1], center[2] - point[0] + center[0]]
}

function rotateOrientation([x, y, z]: Vec3): Vec3 {
  if (x === 0) return [0, y + Math.PI / 2, z]
  const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)
  const result = new Euler().setFromQuaternion(new Quaternion().setFromEuler(new Euler(x, y, z)).premultiply(yaw))
  return [result.x, result.y, result.z]
}

function translateWallAttachment(
  from: Vec3,
  parentWall: string,
  delta: Vec3,
  elements: readonly unknown[],
): Vec3 {
  const wall = elements.find(element => (
    isRecord(element) && element.id === parentWall && element.type === 'wall'
  ))
  if (
    !isRecord(wall)
    || !isVec3(wall.from)
    || !isVec3(wall.to)
  ) return [from[0], from[1] + delta[1], from[2]]
  return translateWallCoordinates(wall as unknown as WallParams, from, delta)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isVec3(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
}

function add(left: Vec3, right: Vec3): Vec3 {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]]
}

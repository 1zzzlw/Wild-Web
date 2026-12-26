import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, shallowRef, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { useBlockPlacementStore } from './blockPlacementStore'
import { useSceneStore } from './sceneStore'
import { useSelectionStore } from './selectionStore'
import type { SceneOperation } from '../types/scenePatch'
import { generateId } from '../utils/common'
import { createBlockPlacement, planItemPlacement, type ItemPlacementPlan } from '../wild/blockPlacement'
import { createGeometryTranslationOperations } from '../wild/componentDrag'
import { createPlanLevelElevations, getResolvedFloorPlan, getResolvedFloorPlanLevels, planDistance, planRectangle, projectToPlanSegment,
  suggestNextPlanElevation, type FloorPlan, type PlanLevel, type PlanPoint } from '../wild/floorPlan'
import { createPatch } from '../wild/scenePatch'
import { arcFromThreePoints, buildToolOperations, makeWallToolDraft, pointToolOutline, type ToolGeometryContext } from '../wild/buildingToolGeometry'
import { buildingTool, toolWorkPlane, type PlanTool } from '../wild/buildingTools'

export type PlanView = '2d' | '3d'
export interface PlanInput {
  point: PlanPoint
  hostId?: string | null
  height?: number
  tolerance?: number
}
export interface PlanPreview {
  point: PlanPoint
  points: PlanPoint[]
  closed: boolean
  valid: boolean
  reason?: string
  hostId?: string
  item?: ItemPlacementPlan
  operations?: SceneOperation[]
  selectionIds?: string[]
  ready?: boolean
  bottom?: number
  height?: number
}
export interface PlanUnderlay {
  paths: { points: PlanPoint[]; closed?: boolean; layer?: string }[]
}

const EMPTY_PLAN: FloorPlan = { walls: [], openings: [], floors: [], items: [] }
const GRID_STEP = 0.1
const MIN_EDGE = 0.05

export const usePlanEditorStore = defineStore('planEditor', () => {
  const scene = useSceneStore()
  const selection = useSelectionStore()
  const placement = useBlockPlacementStore()
  const view = ref<PlanView>('3d')
  const tool = ref<PlanTool>('select')
  const activeTool = computed(() => buildingTool(tool.value))
  const baseY = ref(0)
  const wallHeight = ref(2.8)
  const wallThickness = ref(0.2)
  /** 当前工具的工作平面标高：天花板/屋顶/吊顶管线在墙顶（baseY + wallHeight），其余在楼面 baseY。 */
  const workPlaneY = computed(() => toolWorkPlane(tool.value, baseY.value, wallHeight.value))
  const points = shallowRef<PlanPoint[]>([])
  const underlays = shallowReactive(new Map<number, PlanUnderlay>())
  const underlay = computed({
    get: () => underlays.get(baseY.value) ?? null,
    set: (value: PlanUnderlay | null) => {
      if (value) underlays.set(baseY.value, value)
      else underlays.delete(baseY.value)
    },
  })
  const showUnderlay = ref(true)
  const showBelowLevel = ref(true)
  const derivedLevels = computed(() => scene.resolvedDesign ? getResolvedFloorPlanLevels(scene.resolvedDesign) : [])
  const activeLevel = computed<PlanLevel>(() => derivedLevels.value.find(level => level.elevation === baseY.value)
    ?? { elevation: baseY.value, label: `${baseY.value.toFixed(2)} m`, storey: false })
  const levels = computed(() => derivedLevels.value.includes(activeLevel.value) ? derivedLevels.value
    : [...derivedLevels.value, activeLevel.value].sort((a, b) => a.elevation - b.elevation))
  const plan = computed(() => scene.resolvedBlueprint ? getResolvedFloorPlan(scene.resolvedBlueprint, baseY.value, levels.value) : EMPTY_PLAN)
  const belowLevel = computed(() => levels.value.filter(level => level.storey && level.elevation < baseY.value).at(-1))
  const belowOutlines = computed(() => {
    const blueprint = scene.resolvedBlueprint
    if (view.value !== '2d' || !showBelowLevel.value || !blueprint || !belowLevel.value) return []
    const lower = getResolvedFloorPlan(blueprint, belowLevel.value.elevation, levels.value)
    const walls = new Set(plan.value.walls.map(wall => wall.id))
    return [
      ...lower.walls.filter(wall => !walls.has(wall.id)).map(wall => ({ points: wall.path, closed: false })),
      ...lower.floors.map(floor => ({ points: floor.points, closed: true })),
    ]
  })
  const suggestedElevation = computed(() => scene.document
    ? suggestNextPlanElevation(scene.document.blueprint, wallHeight.value, derivedLevels.value) : wallHeight.value)
  const canFinish = computed(() => activeTool.value.mode === 'polygon' && points.value.length >= 3)
  let gesture = 0

  function geometryContext(blueprint: ToolGeometryContext['blueprint']): ToolGeometryContext {
    return { blueprint, plan: plan.value, base: baseY.value, wallHeight: wallHeight.value, wallThickness: wallThickness.value,
      upperLevel: levels.value.find(level => level.storey && level.elevation > baseY.value)?.elevation,
      selection: selection.selectedIds,
    }
  }

  function activate(next: PlanTool) {
    if (next !== 'select' && !scene.canModifyManually) return
    placement.cancel()
    points.value = []
    tool.value = next
    gesture++
  }

  function cancelDraft(): boolean {
    const wasActive = tool.value !== 'select' || !!placement.request || !!placement.pendingItem
    activate('select')
    return wasActive
  }

  function setView(next: PlanView) {
    if (view.value === next) return
    cancelDraft()
    view.value = next
  }

  function setElevation(next: number) {
    if (!Number.isFinite(next) || next === baseY.value) return
    cancelDraft()
    if (view.value === '2d') selection.clearSelection()
    baseY.value = next
  }

  async function addLevel(elevation: number): Promise<boolean> {
    if (!scene.document || !scene.canModifyManually) return false
    // 这里新增的是绘制工具的工作标高，可以先登记，再绘制构件。
    const levelElevations = createPlanLevelElevations(scene.document.blueprint, elevation, derivedLevels.value)
    const applied = await commit([{ op: 'set_editor_meta', changes: { levelElevations } }], '新增楼层')
    if (applied) setElevation(Number(elevation.toFixed(4)))
    return applied
  }

  watch(() => scene.document?.id, () => {
    cancelDraft()
    underlays.clear()
    showUnderlay.value = true
    showBelowLevel.value = true
    const heights = derivedLevels.value.filter(level => level.storey).map(level => level.elevation)
    baseY.value = heights.find(value => value >= -0.3) ?? heights.at(-1) ?? 0
  }, { flush: 'sync' })
  watch(derivedLevels, (next, previous) => {
    const current = baseY.value
    const previousLevel = previous.find(level => level.elevation === current)
    if (!previousLevel) return
    const moved = previousLevel.id && next.find(level => level.id === previousLevel.id)
    if (moved) return setElevation(moved.elevation)
    if (next.some(level => level.elevation === current)) return
    const storeys = next.filter(level => level.storey)
    setElevation(storeys.filter(level => level.elevation < current).at(-1)?.elevation ?? storeys[0]?.elevation ?? 0)
  }, { flush: 'sync' })
  watch(() => placement.request, request => {
    if (!request) return
    tool.value = 'select'
    points.value = []
    gesture++
  }, { flush: 'sync' })

  function snap(input: PlanInput): PlanPoint {
    const tolerance = input.tolerance ?? 0.13
    let closest: PlanPoint | undefined
    let distance = tolerance
    function consider(point: PlanPoint) {
      const candidate = planDistance(point, input.point)
      if (candidate <= distance) {
        closest = point
        distance = candidate
      }
    }
    function considerOutlines(outlines: PlanUnderlay['paths']) {
      for (const outline of outlines) {
        for (let index = 0; index < outline.points.length; index++) {
          const point = outline.points[index]!
          const next = outline.points[index + 1] || (outline.closed ? outline.points[0] : undefined)
          consider(point)
          if (next) consider(projectToPlanSegment(input.point, point, next))
        }
      }
    }
    for (const wall of plan.value.walls) {
      consider(wall.start)
      consider(wall.end)
    }
    for (const point of points.value) consider(point)
    if (closest) return closest
    if (showUnderlay.value) considerOutlines(underlay.value?.paths ?? [])
    if (closest) return closest
    if (activeTool.value.walls || tool.value === 'floor') {
      for (const outline of belowOutlines.value) {
        const corners = outline.closed ? outline.points : [outline.points[0]!, outline.points.at(-1)!]
        for (const corner of corners) consider(corner)
      }
      if (closest) return closest
      considerOutlines(belowOutlines.value)
    }
    return closest || input.point.map(coordinate => Math.round(coordinate / GRID_STEP) / (1 / GRID_STEP)) as PlanPoint
  }

  function findHost(input: PlanInput): string | undefined {
    if (input.hostId !== undefined) return input.hostId || undefined
    let hostId: string | undefined
    let nearest = Infinity
    for (const wall of plan.value.walls) {
      const projected = projectToPlanSegment(input.point, wall.start, wall.end)
      const distance = planDistance(input.point, projected)
      if (distance <= wall.thickness / 2 + (input.tolerance ?? 0.13) && distance < nearest) {
        nearest = distance
        hostId = wall.id
      }
    }
    return hostId
  }

  function preview(input: PlanInput, id?: string): PlanPreview {
    const blueprint = scene.resolvedBlueprint
    const state: PlanPreview = { point: input.point, points: [], closed: false, valid: !!blueprint, bottom: workPlaneY.value }
    if (!blueprint) return state
    try {
      const request = placement.request
      if (tool.value === 'select' && request && view.value === '2d') {
        const point = request.kind === 'item' && request.asset.mount?.surface === 'wall' ? input.point : snap(input)
        const hostId = request.kind === 'item' && request.asset.footprint && !request.asset.mount ? undefined : findHost(input)
        const options = { useDefaultHeight: true, levelBase: baseY.value, wallSide: input.point }
        if (!id && request.kind === 'item') {
          const item = planItemPlacement(request, blueprint, [point[0], baseY.value, point[1]], hostId, options)
          return { ...state, point, hostId: item.hostId, item }
        }
        const result = createBlockPlacement(request, blueprint, [point[0], baseY.value, point[1]], hostId, options)
        return { ...state, point, hostId: result.hostId, operations: result.operations, selectionIds: result.selectionIds }
      }
      const mode = activeTool.value.mode
      if (mode === 'wall') {
        const hostId = findHost(input)
        if (!hostId) throw new Error('请指向要安装门窗的墙体')
        if (!plan.value.walls.some(wall => wall.id === hostId)) throw new Error('请选择当前楼层的直墙')
        return { ...state, ready: true, ...makeWallToolDraft(tool.value, input.point, hostId, input.height,
          id ?? 'plan_wall_mount_preview', geometryContext(blueprint)) }
      }
      state.point = snap(input)
      if (mode === 'select') return state
      if (mode === 'point') {
        state.points = pointToolOutline(state.point, tool.value)
        state.closed = state.ready = true
        if (id) state.operations = buildToolOperations(tool.value, [state.point], id, geometryContext(blueprint))
        return state
      }
      const start = points.value[0]
      if (!start) return state
      if (mode === 'polygon') {
        state.closed = canFinish.value && planDistance(state.point, start) < MIN_EDGE
        state.points = state.closed ? points.value : [...points.value, state.point]
        return state
      }
      state.closed = mode === 'rectangle'
      state.points = state.closed ? planRectangle(start, state.point) : [start, state.point]
      const next = state.points[1]!
      if (planDistance(start, next) < MIN_EDGE || (state.closed && Math.abs(start[1] - state.point[1]) < MIN_EDGE)) {
        throw new Error('两点之间至少相距 0.05 米')
      }
      if (activeTool.value.walls) state.height = wallHeight.value
      if (mode === 'arc' && points.value.length === 2) {
        state.points = arcFromThreePoints(start, points.value[1]!, state.point, baseY.value).path
      }
      state.ready = mode !== 'arc' || points.value.length === 2
      if (id && state.ready) {
        const locations = mode === 'arc' ? [...points.value, state.point] : state.points
        state.operations = buildToolOperations(tool.value, locations, id, geometryContext(blueprint))
      }
      return state
    } catch (error) {
      return { ...state, valid: false, reason: error instanceof Error ? error.message : String(error) }
    }
  }

  async function commit(operations: SceneOperation[], label: string, ids: string[] = []): Promise<boolean> {
    const documentId = scene.document?.id
    if (!scene.document || !scene.canModifyManually || !operations.length) return false
    const patch = createPatch(scene.document.revision, operations, 'user', false, label)
    const applied = await scene.applyPatch(patch)
    if (scene.document?.id !== documentId) return false
    if (applied && ids.length) selection.setSelection(ids)
    if (!applied) ElMessage.error('编辑未保存，请检查当前版本后重试')
    return applied
  }

  async function click(input: PlanInput): Promise<boolean> {
    if (!scene.canModifyManually) return false
    const activeTool = tool.value
    const mode = buildingTool(activeTool).mode
    const request = placement.request
    const currentGesture = gesture
    const result = preview(input, generateId(activeTool))
    if (!result.valid) {
      if (result.reason) ElMessage.warning(result.reason)
      return false
    }
    if (mode === 'polygon') {
      if (result.closed) return finish()
      const last = points.value[points.value.length - 1]
      if (last && planDistance(last, result.point) < MIN_EDGE) return false
      points.value = [...points.value, result.point]
      return true
    }
    if (result.operations?.length) {
      const selected = result.selectionIds || operationSelection(result.operations)
      const applied = await commit(result.operations, `添加${request?.label || buildingTool(activeTool).label}`, selected)
      if (applied && gesture === currentGesture) {
        if (request) placement.complete(request)
        points.value = activeTool === 'wall' ? [result.point] : []
      }
      return applied
    }
    if (mode === 'segment' || mode === 'rectangle' || mode === 'arc') {
      points.value = [...points.value, result.point]
      return true
    }
    return false
  }

  async function finish(): Promise<boolean> {
    if (tool.value === 'wall') {
      points.value = []
      gesture++
      return true
    }
    if (activeTool.value.mode !== 'polygon' || !scene.canModifyManually || !scene.resolvedBlueprint) return false
    const outline = points.value
    if (!isSimpleOutline(outline)) {
      ElMessage.warning('请绘制至少三个不同的点，轮廓边界需要闭合且不能自交')
      return false
    }
    const currentGesture = gesture
    try {
      const operations = buildToolOperations(tool.value, outline, generateId(tool.value), geometryContext(scene.resolvedBlueprint))
      const saved = await commit(operations, `绘制${activeTool.value.label}`, operationSelection(operations))
      if (saved && gesture === currentGesture) points.value = []
      return saved
    } catch (error) {
      ElMessage.warning(error instanceof Error ? error.message : String(error))
      return false
    }
  }

  async function moveSelection(delta: PlanPoint): Promise<boolean> {
    if (!scene.document || planDistance([0, 0], delta) < 0.001) return false
    try {
      const operations = createGeometryTranslationOperations(scene.document.blueprint, selection.selectedIds, [delta[0], 0, delta[1]])
      return await commit(operations, '移动平面构件')
    } catch (error) {
      ElMessage.warning(error instanceof Error ? error.message : String(error))
      return false
    }
  }

  return { view, tool, activeTool, canFinish, baseY, workPlaneY, wallHeight, wallThickness, points, plan, levels, activeLevel, underlay, showUnderlay,
    belowLevel, showBelowLevel, belowOutlines, suggestedElevation,
    preview, click, finish, cancelDraft, activate, setView, setElevation, addLevel, moveSelection, commit }
})

function operationSelection(operations: SceneOperation[]): string[] {
  return operations.flatMap(operation => {
    if (operation.op === 'add_element') return [operation.element.id]
    if (operation.op === 'add_component') return [operation.component.id]
    if (operation.op === 'update_element') return [operation.id]
    return []
  })
}

function isSimpleOutline(points: PlanPoint[]): boolean {
  if (points.length < 3) return false
  const edges = points.map((start, index) => [start, points[(index + 1) % points.length]!] as const)
  const area = edges.reduce((sum, [a, b]) => sum + a[0] * b[1] - b[0] * a[1], 0)
  if (Math.abs(area) < MIN_EDGE * MIN_EDGE || edges.some(([a, b]) => planDistance(a, b) < MIN_EDGE)) return false
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 2; j < edges.length; j++) {
      if (i === 0 && j === edges.length - 1) continue
      const [a, b] = edges[i]!, [c, d] = edges[j]!
      if (segmentsIntersect(a, b, c, d)) return false
    }
  }
  return true
}

function segmentsIntersect(a: PlanPoint, b: PlanPoint, c: PlanPoint, d: PlanPoint): boolean {
  const orientation = (p: PlanPoint, q: PlanPoint, r: PlanPoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  const touches = (p: PlanPoint, q: PlanPoint, r: PlanPoint) => planDistance(projectToPlanSegment(r, p, q), r) < 1e-8
  if (touches(a, b, c) || touches(a, b, d) || touches(c, d, a) || touches(c, d, b)) return true
  return orientation(a, b, c) * orientation(a, b, d) < 0 && orientation(c, d, a) * orientation(c, d, b) < 0
}

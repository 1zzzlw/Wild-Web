<template>
  <section ref="surface" class="floor-plan" :style="{ '--plan-sidebar': `${sidebarInset}px` }" aria-label="2D 平面视图">
    <svg ref="canvas" class="plan-canvas"
      :class="{ drawing, panning: !boxSelection.active.value && (panMode || gesture?.kind === 'pan'), 'box-selecting': boxSelection.active.value }"
      :viewBox="viewBox.join(' ')" tabindex="0" aria-label="平面绘图画布" @keydown="onKeydown" @contextmenu.prevent="exitPlan"
      @pointerdown="onPointerDown" @pointermove="onPointerMove" @pointerup="onPointerUp" @pointerleave="onPointerLeave"
      @pointercancel="cancelPointer" @lostpointercapture="cancelPointer" @wheel="onWheel">
      <defs v-memo="[gridSize, canvasRect, wallsWithOpenings, movement, selectedIds]">
        <pattern :id="`${svgId}-minor`" :width="gridSize / 5" :height="gridSize / 5" patternUnits="userSpaceOnUse">
          <path :d="`M ${gridSize / 5} 0 H 0 V ${gridSize / 5}`" class="grid-minor"
            vector-effect="non-scaling-stroke" />
        </pattern>
        <pattern :id="`${svgId}-major`" :width="gridSize" :height="gridSize" patternUnits="userSpaceOnUse">
          <rect :width="gridSize" :height="gridSize" :fill="`url(#${svgId}-minor)`" />
          <path :d="`M ${gridSize} 0 H 0 V ${gridSize}`" class="grid-major" vector-effect="non-scaling-stroke" />
        </pattern>
        <mask v-for="wall in wallsWithOpenings" :id="wall.maskId" :key="wall.id" maskUnits="userSpaceOnUse"
          v-bind="canvasRect">
          <rect v-bind="canvasRect" fill="white" />
          <path v-for="opening in wall.openings" :key="opening.id" :d="path([opening.start, opening.end])"
            stroke="black" :stroke-width="wall.thickness + 0.02" :transform="openingOffset(opening, false)" />
        </mask>
      </defs>
      <rect v-bind="canvasRect" :fill="`url(#${svgId}-major)`" />
      <g v-if="editor.showUnderlay" v-memo="[editor.underlay]" class="underlay" aria-hidden="true">
        <path v-for="(line, index) in editor.underlay?.paths || []" :key="index" :d="path(line.points, line.closed)" />
      </g>
      <g class="plan-floors" v-memo="[visiblePlan.floors, selectedIds, hovered, movement]">
        <path v-for="floor in visiblePlan.floors" :key="floor.id" :data-plan-id="floor.id"
          :d="[path(floor.points, true), ...floor.holes.map(hole => path(hole, true))].join(' ')"
          :transform="objectOffset(floor.id)" fill-rule="evenodd" :class="{ selected: isHighlighted(floor.id) }">
          <title>地板 · {{ floor.id }}</title>
        </path>
      </g>
      <g v-if="editor.belowOutlines.length" v-memo="[editor.belowOutlines]" class="below-reference" aria-hidden="true">
        <path v-for="(line, index) in editor.belowOutlines" :key="index" :d="path(line.points, line.closed)" />
      </g>
      <g class="plan-walls" v-memo="[drawnWalls, selectedIds, hovered, movement, pixelsPerMeter, draft?.hostId]">
        <g v-for="wall in drawnWalls" :key="wall.id" :data-plan-id="wall.id" :transform="objectOffset(wall.id)"
          :class="{ selected: isHighlighted(wall.id), host: draft?.hostId === wall.id }">
          <path :d="wall.d" class="wall-hit" :stroke-width="Math.max(wall.thickness, 12 / pixelsPerMeter)" />
          <path :d="wall.d" class="wall-body" :stroke-width="wall.thickness"
            :mask="wall.maskId ? `url(#${wall.maskId})` : undefined" />
          <title>墙 · {{ wall.id }}</title>
        </g>
      </g>
      <g class="plan-openings" v-memo="[drawnOpenings, selectedIds, hovered, movement]">
        <g v-for="opening in drawnOpenings" :key="opening.id" :data-plan-id="opening.id"
          :class="[opening.kind, { selected: isHighlighted(opening.id) }]" :transform="openingOffset(opening)">
          <path class="opening-hit" :d="opening.axis" />
          <path class="opening-symbol" :d="opening.symbol" />
          <title>{{ openingLabels[opening.kind] }} · {{ opening.id }}</title>
        </g>
      </g>
      <g class="plan-items" v-memo="[visiblePlan.items, selectedIds, hovered, movement]">
        <path v-for="item in visiblePlan.items" :key="item.id" :data-plan-id="item.selectionIds[0]"
          :d="path(item.points, true)" :transform="objectOffset(item.id)"
          :class="{ selected: item.selectionIds.some(isHighlighted) }">
          <title>物品 · {{ item.id }}</title>
        </path>
      </g>
      <g v-if="draft && !scene.editPreview" class="draft" :class="{ invalid: !draft.valid }" aria-hidden="true">
        <path v-if="draft.points.length > 1" :d="path(draft.points, draft.closed)" :class="{ closed: draft.closed }" />
        <path v-if="draft.item && itemOutline" :d="itemOutline" :transform="itemTransform" class="closed" />
        <path v-for="(shape, index) in placementOutlines" :key="index" :d="shape" class="closed" />
        <circle v-for="(anchor, index) in editor.points" :key="index" :cx="anchor[0]" :cy="anchor[1]"
          :r="3 / pixelsPerMeter" />
        <circle :cx="draft.point[0]" :cy="draft.point[1]" :r="4 / pixelsPerMeter" />
        <text v-if="draftMeasure" :x="draft.point[0] + 10 / pixelsPerMeter" :y="draft.point[1] - 10 / pixelsPerMeter"
          :font-size="13 / pixelsPerMeter">{{ draftMeasure }}</text>
      </g>
    </svg>
    <div v-if="boxSelection.style.value" class="viewport-selection-box" :style="boxSelection.style.value"
      aria-hidden="true"></div>

    <div class="plan-top-tools">
      <PlanLevelPicker v-if="active && scene.document" />
      <div class="plan-controls" role="group" aria-label="平面视图工具">
        <button type="button" aria-label="平移画布" title="平移画布，也可按住中键拖动" :aria-pressed="panMode"
          @click="panMode = !panMode">
          <Rank />
        </button>
        <button type="button" aria-label="缩小平面图" title="缩小" @click="zoom(1 / 1.25)">
          <Minus />
        </button>
        <button type="button" aria-label="放大平面图" title="放大" @click="zoom(1.25)">
          <Plus />
        </button>
        <button type="button" aria-label="适应平面图" title="适应平面图" @click="fitToPlan">
          <Aim />
        </button>
        <button v-if="editor.underlay" type="button" aria-label="显示 CAD 底图" title="切换 CAD 底图"
          :aria-pressed="editor.showUnderlay" @click="editor.showUnderlay = !editor.showUnderlay">
          <View />
        </button>
      </div>
    </div>

    <div class="plan-footer">
      <div class="plan-instructions" role="status">
        <span :class="{ 'error-text': draft?.reason && !draft.valid }">{{ instruction }}</span>
        <button v-if="editor.canFinish && !inputLocked" type="button" @click="editor.finish()">完成{{
          editor.activeTool.label }}</button>
      </div>
      <div class="scale-rule" aria-hidden="true">
        <span :style="{ width: `${gridSize * pixelsPerMeter}px` }" />{{ gridSize }} m
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, toRaw, useId, watch } from 'vue'
import { Aim, Minus, Plus, Rank, View } from '@element-plus/icons-vue'
import type { ComponentSpec } from 'wild-core/types'
import { useBlockPlacementStore } from '../../stores/blockPlacementStore'
import { usePlanEditorStore } from '../../stores/planEditorStore'
import { useSceneStore } from '../../stores/sceneStore'
import { useSelectionStore } from '../../stores/selectionStore'
import { useUIStore } from '../../stores/uiStore'
import type { Blueprint } from '../../types/blueprint'
import type { ItemPlacementPlan } from '../../wild/blockPlacement'
import { selectionAfterClickMany, type SelectionMode } from '../../wild/componentSelection'
import { getFloorPlan, getItemOutline, planDistance, type FloorPlan, type PlanPoint } from '../../wild/floorPlan'
import PlanLevelPicker from './PlanLevelPicker.vue'
import { containsBox, useBoxSelection } from './useBoxSelection'

type Opening = FloorPlan['openings'][number]
type Gesture = {
  kind: 'pan' | 'select' | 'draw'
  pointerId: number
  client: PlanPoint
  center: PlanPoint
  origin: PlanPoint
  target: string | null
  mode: SelectionMode
}

const props = withDefaults(defineProps<{ active: boolean; sidebarInset?: number; inputLocked?: boolean }>(), { sidebarInset: 0 })
const emit = defineEmits<{ exit: [] }>()
const editor = usePlanEditorStore()
const scene = useSceneStore()
const selection = useSelectionStore()
const selectedIds = computed(() => new Set(selection.selectedIds))
const ui = useUIStore()
const visibleBlueprint = computed(() => scene.editPreview?.blueprint ?? scene.document?.blueprint)
const visiblePlan = computed(() => props.active && scene.editPreview
  ? getFloorPlan(scene.editPreview.blueprint, editor.baseY, editor.levels)
  : editor.plan)
const placement = useBlockPlacementStore()
const surface = ref<HTMLElement>()
const canvas = ref<SVGSVGElement>()
const svgId = `plan-${useId()}`
const size = ref({ width: 1, height: 1 })
const center = ref<PlanPoint>([0, 0])
const pixelsPerMeter = ref(64)
const cursor = ref<PlanPoint | null>(null)
const gesture = ref<Gesture | null>(null)
const movement = ref<PlanPoint | null>(null)
const panMode = ref(false)
const hovered = ref<string | null>(null)
const boxSelection = useBoxSelection(selectInScreenBox)
let observer: ResizeObserver | undefined
let needsFit = true

const viewBox = computed(() => {
  const width = size.value.width / pixelsPerMeter.value
  const height = size.value.height / pixelsPerMeter.value
  return [center.value[0] - width / 2, center.value[1] - height / 2, width, height]
})
const canvasRect = computed(() => ({ x: viewBox.value[0], y: viewBox.value[1], width: viewBox.value[2], height: viewBox.value[3] }))
const gridSize = computed(() => {
  const wanted = 55 / pixelsPerMeter.value
  const factor = 10 ** Math.floor(Math.log10(wanted))
  return ([1, 2, 5, 10].find(step => step * factor >= wanted) || 10) * factor
})
const drawing = computed(() => editor.tool !== 'select' || !!placement.request)
const draft = computed(() => cursor.value && drawing.value && !panMode.value && gesture.value?.kind !== 'pan'
  ? editor.preview(draftInput(cursor.value)) : null)
// 与正式平面图一样先旋转零件再取包围框。沿同一墙面移动只更新 SVG 平移。
const itemAsset = computed(() => placement.request?.kind === 'item' ? placement.request.asset : null)
const itemYaw = computed<ItemPlacementPlan['yaw']>(previous => {
  const yaw = draft.value?.item?.yaw
  return previous && yaw?.equals(previous) ? previous : yaw
})
const itemOutline = computed(() => {
  const asset = itemAsset.value
  return asset ? path(getItemOutline(asset, editor.baseY, editor.levels, itemYaw.value), true) : ''
})
const itemTransform = computed(() => {
  const item = draft.value?.item
  if (!item) return
  return `translate(${item.anchor[0]},${item.anchor[2]})`
})
const placementOutlines = computed(() => {
  const operations = draft.value?.operations
  const blueprint = scene.resolvedBlueprint
  if (!placement.request || !operations?.length || !blueprint) return []

  const candidate: Blueprint = { meta: blueprint.meta, geometry: { elements: [], components: [] } }
  for (const operation of operations) {
    if (operation.op === 'add_element') candidate.geometry.elements.push(operation.element)
    if (operation.op === 'add_component') candidate.geometry.components!.push(operation.component)
    if (operation.op === 'set_editor_meta') candidate.editor = operation.changes
  }
  const hostId = draft.value?.hostId
  const host = hostId ? blueprint.geometry.elements.find(element => element.id === hostId) : undefined
  if (host) candidate.geometry.elements.push(host)
  const plan = getFloorPlan(candidate, editor.baseY, editor.levels)
  return [...plan.floors.map(floor => path(floor.points, true)), ...plan.items.map(item => path(item.points, true)),
  ...plan.walls.filter(wall => wall.id !== host?.id).map(wall => path(wall.path)),
  ...plan.openings.map(opening => path([opening.start, opening.end]))]
})
const draftMeasure = computed(() => {
  if (!draft.value || draft.value.points.length < 2) return ''
  const points = draft.value.points
  if (editor.activeTool.mode === 'rectangle' && points.length >= 4) {
    return `${planDistance(points[0]!, points[1]!).toFixed(2)} × ${planDistance(points[1]!, points[2]!).toFixed(2)} m`
  }
  return `${planDistance(points[points.length - 2]!, points[points.length - 1]!).toFixed(2)} m`
})
const openingLabels = { door: '门', window: '窗', bay_window: '飘窗', opening: '洞口' }
const byHost = computed(() => {
  const hosts = new Map<string, Opening[]>()
  for (const opening of visiblePlan.value.openings) {
    if (!hosts.has(opening.hostId)) hosts.set(opening.hostId, [])
    hosts.get(opening.hostId)!.push(opening)
  }
  return hosts
})
const drawnWalls = computed(() => visiblePlan.value.walls.map((wall, index) => {
  const openings = byHost.value.get(wall.id) || []
  return { ...wall, openings, d: path(wall.path), maskId: openings.length ? `${svgId}-wall-${index}` : undefined }
}))
const wallsWithOpenings = computed(() => drawnWalls.value.filter(wall => wall.maskId))
const wallsById = computed(() => new Map(visiblePlan.value.walls.map(wall => [wall.id, wall])))
const itemsById = computed(() => {
  const items = new Map<string, string[]>()
  for (const item of editor.plan.items) {
    items.set(item.id, item.selectionIds)
    for (const id of item.selectionIds) items.set(id, item.selectionIds)
  }
  return items
})
const doorById = computed(() => {
  const doors = (visibleBlueprint.value?.geometry.components || [])
    .filter((component): component is Extract<ComponentSpec, { type: 'door' }> => component.type === 'door')
  return new Map(doors.map(door => [door.id, door]))
})
const drawnOpenings = computed(() => visiblePlan.value.openings.map(opening => ({
  ...opening,
  axis: path([opening.start, opening.end]),
  symbol: openingSymbol(opening),
})))
const instruction = computed(() => {
  if (scene.isLoading) return '正在读取会话蓝图…'
  if (props.inputLocked) return '正在更新平面图…'
  if (draft.value?.reason && !draft.value.valid) return draft.value.reason
  if (panMode.value) return '拖动平移画布'
  if (placement.pendingItem) return '正在加载物品 · Esc 或右键取消'
  if (placement.request) return placement.repeat ? `连续摆放${placement.request.label} · Esc 或右键取消` : `点击放置${placement.request.label}`
  if (editor.canFinish) return `点击起点或按 Enter 完成${editor.activeTool.label}`
  if (editor.tool !== 'select') return `${editor.activeTool.instruction} · Esc 或右键取消`
  if (!editor.plan.walls.length && !editor.plan.floors.length && !editor.plan.items.length && scene.canModifyManually) {
    return `${editor.activeLevel.label} · 选择绘制工具开始建模`
  }
  return `${editor.activeLevel.label} · 滚轮缩放 · 中键平移`
})

function path(points: readonly PlanPoint[], closed = false): string {
  return points.length ? `M ${points.map(point => point.join(' ')).join(' L ')}${closed ? ' Z' : ''}` : ''
}

function openingSymbol(opening: Opening): string {
  const { start, end } = opening
  const span = planDistance(start, end)
  if (span < 1e-8) return ''
  const halfWidth = (wallsById.value.get(opening.hostId)?.thickness || 0.2) / 2
  const nx = -(end[1] - start[1]) / span
  const nz = (end[0] - start[0]) / span
  const shift = (point: PlanPoint, distance: number): PlanPoint => [point[0] + nx * distance, point[1] + nz * distance]
  const ends = path([shift(start, -halfWidth), shift(start, halfWidth)])
    + path([shift(end, -halfWidth), shift(end, halfWidth)])
  if (opening.kind === 'opening') return ends
  if (opening.kind === 'window' || opening.kind === 'bay_window') {
    return ends + [-halfWidth, 0, halfWidth].map(offset => path([shift(start, offset), shift(end, offset)])).join(' ')
  }
  const door = doorById.value.get(opening.id)
  if (door?.interaction === false || (door?.interaction && door.interaction.mode !== 'swing')) return ends + path([start, end])
  const angle = (door?.interaction?.openAngle ?? 90) * Math.PI / 180
  const mid: PlanPoint = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
  if (door?.doorStyle === 'double') return ends + doorSwing(start, mid, -angle) + doorSwing(end, mid, angle)
  return ends + (door?.interaction?.hingeSide === 'right' ? doorSwing(end, start, angle) : doorSwing(start, end, -angle))
}

function doorSwing(hinge: PlanPoint, closed: PlanPoint, angle: number): string {
  const dx = closed[0] - hinge[0], dz = closed[1] - hinge[1]
  const opened: PlanPoint = [hinge[0] + dx * Math.cos(angle) - dz * Math.sin(angle), hinge[1] + dx * Math.sin(angle) + dz * Math.cos(angle)]
  const radius = planDistance(hinge, closed)
  return `${path([hinge, opened])} M ${closed.join(' ')} A ${radius} ${radius} 0 ${Math.abs(angle) > Math.PI ? 1 : 0} ${angle > 0 ? 1 : 0} ${opened.join(' ')}`
}

function isHighlighted(id: string): boolean {
  return selectedIds.value.has(id) || hovered.value === id
}

function selectedIdsFor(id: string): readonly string[] {
  return itemsById.value.get(id) || [id]
}

function objectOffset(id: string): string | undefined {
  if (!movement.value || !selectedIdsFor(id).some(selected => selectedIds.value.has(selected))) return
  return `translate(${movement.value.join(' ')})`
}

function openingOffset(opening: Opening, includeHost = true): string | undefined {
  if (!movement.value) return
  if (selectedIds.value.has(opening.hostId)) return includeHost ? objectOffset(opening.hostId) : undefined
  if (!selectedIds.value.has(opening.id)) return
  // 平面上的门窗拖移沿墙轴预览，与提交时的墙局部坐标一致。
  const dx = opening.end[0] - opening.start[0], dz = opening.end[1] - opening.start[1]
  const span = dx * dx + dz * dz
  if (span < 1e-12) return
  const scale = (movement.value[0] * dx + movement.value[1] * dz) / span
  return `translate(${scale * dx} ${scale * dz})`
}

function toPlan(clientX: number, clientY: number): PlanPoint | null {
  const matrix = canvas.value?.getScreenCTM()
  if (!matrix) return null
  const point = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse())
  return Number.isFinite(point.x) && Number.isFinite(point.y) ? [point.x, point.y] : null
}

function draftInput(point: PlanPoint) {
  return { point, tolerance: 12 / pixelsPerMeter.value }
}

function clickTarget(event: PointerEvent): string | null {
  return event.target instanceof Element ? event.target.closest<SVGElement>('[data-plan-id]')?.dataset.planId || null : null
}

function changeSelection(target: string | null, mode: SelectionMode) {
  if (target) selection.setSelection(selectionAfterClickMany(selection.selectedIds, selectedIdsFor(target), mode))
  else if (mode === 'replace') selection.clearSelection()
}

function selectInScreenBox(rect: DOMRect) {
  const ids = new Set<string>()
  for (const shape of canvas.value?.querySelectorAll<SVGGraphicsElement>('[data-plan-id]') ?? []) {
    const bounds = shape.getBoundingClientRect()
    const id = shape.dataset.planId
    if (id && (bounds.width || bounds.height) && containsBox(rect, bounds)) {
      selectedIdsFor(id).forEach(selectedId => ids.add(selectedId))
    }
  }
  selection.setSelection([...ids])
}

function onPointerDown(event: PointerEvent) {
  if (!props.active || gesture.value || (event.button !== 0 && event.button !== 1)) return
  if (!props.inputLocked && !scene.isLoading && boxSelection.start(event)) {
    canvas.value?.focus({ preventScroll: true })
    cursor.value = null
    hovered.value = null
    return
  }
  const point = toPlan(event.clientX, event.clientY)
  if (!point) return
  const kind = event.button === 1 || panMode.value ? 'pan' : drawing.value ? 'draw' : 'select'
  if ((props.inputLocked || scene.isLoading) && kind !== 'pan') return
  const mode = event.ctrlKey || event.metaKey ? 'toggle' : event.shiftKey ? 'add' : 'replace'
  gesture.value = { kind, pointerId: event.pointerId, client: [event.clientX, event.clientY], center: center.value, origin: point, target: clickTarget(event), mode }
  canvas.value?.focus({ preventScroll: true })
  canvas.value?.setPointerCapture(event.pointerId)
  event.preventDefault()
}

function onPointerMove(event: PointerEvent) {
  const current = gesture.value
  if (current && event.pointerId !== current.pointerId) return
  if (current?.kind === 'pan') {
    center.value = [current.center[0] - (event.clientX - current.client[0]) / pixelsPerMeter.value,
    current.center[1] - (event.clientY - current.client[1]) / pixelsPerMeter.value]
    return
  }
  if (props.inputLocked) return
  const point = toPlan(event.clientX, event.clientY)
  if (!point) return
  cursor.value = point
  if (!current) hovered.value = drawing.value ? null : clickTarget(event)
  if (current?.kind === 'select' && current.target && current.mode === 'replace' && scene.canModifyManually
    && planDistance(current.client, [event.clientX, event.clientY]) >= 5) {
    if (!selection.selectedIds.includes(current.target)) changeSelection(current.target, current.mode)
    movement.value = [point[0] - current.origin[0], point[1] - current.origin[1]]
  } else if (movement.value) {
    movement.value = null
  }
}

async function onPointerUp(event: PointerEvent) {
  const current = gesture.value
  if (!current || current.pointerId !== event.pointerId) return
  const delta = movement.value
  const point = toPlan(event.clientX, event.clientY)
  clearGesture()
  const travel = planDistance(current.client, [event.clientX, event.clientY])
  if (current.kind === 'draw' && point && travel < 6) {
    await editor.click(draftInput(point))
  } else if (current.kind === 'select') {
    if (delta) await editor.moveSelection(delta)
    else if (travel < 5) changeSelection(current.target, current.mode)
  }
}

function onPointerLeave() {
  if (!gesture.value) cursor.value = null
  hovered.value = null
}

function cancelPointer(event: PointerEvent) {
  if (boxSelection.cancel(event)) return
  if (gesture.value?.pointerId !== event.pointerId) return
  if (gesture.value.kind === 'draw') editor.cancelDraft()
  cursor.value = null
  clearGesture()
}

function clearGesture() {
  boxSelection.cancel()
  const id = gesture.value?.pointerId
  gesture.value = null
  movement.value = null
  if (id !== undefined && canvas.value?.hasPointerCapture(id)) canvas.value.releasePointerCapture(id)
}

function zoom(factor: number, anchor = center.value) {
  const next = Math.min(900, Math.max(1, pixelsPerMeter.value * factor))
  const scale = pixelsPerMeter.value / next
  center.value = [anchor[0] + (center.value[0] - anchor[0]) * scale, anchor[1] + (center.value[1] - anchor[1]) * scale]
  pixelsPerMeter.value = next
}

function onWheel(event: WheelEvent) {
  if (boxSelection.active.value) { boxSelection.blockWheel(event); return }
  if (event.ctrlKey || event.metaKey || gesture.value) return
  event.preventDefault()
  const anchor = toPlan(event.clientX, event.clientY)
  if (anchor) zoom(Math.exp(-Math.max(-300, Math.min(300, event.deltaY)) * 0.002), anchor)
}

function fitToPlan() {
  const outlines = [
    ...editor.plan.walls.map(wall => wall.path),
    ...editor.plan.floors.map(floor => floor.points),
    ...editor.plan.items.map(item => item.points),
    ...(editor.showUnderlay ? editor.underlay?.paths.map(line => line.points) ?? [] : []),
  ]
  const min: PlanPoint = [Infinity, Infinity], max: PlanPoint = [-Infinity, -Infinity]
  for (const points of outlines.length ? outlines : editor.belowOutlines.map(line => line.points)) {
    for (const point of points) {
      min[0] = Math.min(min[0], point[0])
      min[1] = Math.min(min[1], point[1])
      max[0] = Math.max(max[0], point[0])
      max[1] = Math.max(max[1], point[1])
    }
  }
  if (!Number.isFinite(min[0])) {
    center.value = [0, 0]
    pixelsPerMeter.value = 64
    return
  }
  center.value = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2]
  pixelsPerMeter.value = Math.max(1, Math.min(160, size.value.width * 0.82 / Math.max(1, max[0] - min[0]),
    size.value.height * 0.82 / Math.max(1, max[1] - min[1])))
}

function onKeydown(event: KeyboardEvent) {
  if (props.inputLocked || event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    exitPlan()
    return
  }
  if (event.key === 'Enter' && editor.canFinish) {
    event.preventDefault()
    void editor.finish()
    return
  }
  const arrows: Record<string, PlanPoint> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
  const direction = arrows[event.key]
  if (!direction) return
  event.preventDefault()
  center.value = [center.value[0] + direction[0] * 44 / pixelsPerMeter.value, center.value[1] + direction[1] * 44 / pixelsPerMeter.value]
}

function exitPlan() {
  if (!props.active || props.inputLocked) return
  if (boxSelection.cancel()) return
  cursor.value = null
  if (gesture.value?.kind === 'draw') {
    editor.cancelDraft()
    clearGesture()
  } else if (gesture.value || panMode.value) {
    panMode.value = false
    clearGesture()
  } else {
    emit('exit')
  }
}

watch([() => editor.tool, () => placement.request, () => props.active], () => {
  cursor.value = null
  hovered.value = null
  panMode.value = false
  clearGesture()
})
watch(() => props.inputLocked, locked => {
  if (!locked) return
  cursor.value = null
  hovered.value = null
  clearGesture()
})
watch(() => scene.isLoading, loading => { if (loading) boxSelection.cancel() })
watch(() => scene.editPreview, (preview, previous) => {
  const edit = preview ?? previous
  const motion = edit?.motion
  if (!props.active || !canvas.value || !motion || !ui.animationsEnabled
    || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  if (!preview && previous && toRaw(scene.document?.blueprint) !== previous.blueprint) {
    canvas.value.getAnimations({ subtree: true }).forEach(animation => animation.cancel())
    return
  }
  const elapsed = performance.now() - edit.startedAt
  const duration = motion.kind === 'rotate' ? 280 : 320
  if (elapsed >= duration) return
  const ids = new Set(motion.ids)
  for (const shape of canvas.value.querySelectorAll<SVGGraphicsElement>('[data-plan-id]')) {
    if (!ids.has(shape.dataset.planId ?? '')) continue
    if (shape.getAnimations().length) {
      if (!preview) continue
      shape.getAnimations().forEach(animation => animation.cancel())
    }
    const origin = motion.pivot ? `${motion.pivot[0]}px ${motion.pivot[2]}px` : 'center'
    const transform = motion.kind === 'rotate' ? 'rotate(90deg)' : 'scale(.001)'
    const animation = shape.animate([{ transform, transformOrigin: origin },
    { transform: 'none', transformOrigin: origin }], { duration, easing: 'ease-out' })
    animation.currentTime = elapsed
  }
}, { flush: 'post' })
watch([() => scene.document?.id, () => editor.baseY, () => editor.underlay], () => {
  needsFit = true
  cursor.value = null
  hovered.value = null
  clearGesture()
  if (props.active && size.value.width > 1) {
    fitToPlan()
    needsFit = false
  }
}, { flush: 'post' })

onMounted(() => {
  observer = new ResizeObserver(([entry]) => {
    if (!entry || entry.contentRect.width <= 0 || entry.contentRect.height <= 0) return
    const { width, height } = entry.contentRect
    size.value = { width, height }
    if (needsFit) { fitToPlan(); needsFit = false }
  })
  if (surface.value) observer.observe(surface.value)
})
onUnmounted(() => { clearGesture(); observer?.disconnect() })
</script>

<style scoped>
.floor-plan {
  position: absolute;
  inset: var(--tools-top, 0) 0 0 var(--plan-sidebar);
  background: var(--studio-surface);
  color: var(--studio-text);
  overflow: hidden;
}

.plan-canvas {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
  user-select: none;
}

.plan-canvas:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}

.plan-canvas.drawing {
  cursor: crosshair;
}

.plan-canvas.panning {
  cursor: grab;
}

.plan-canvas.panning:active {
  cursor: grabbing;
}

.grid-minor,
.grid-major {
  fill: none;
  stroke-width: 1px;
}

.grid-minor {
  stroke: color-mix(in srgb, var(--studio-text) 8%, transparent);
}

.grid-major {
  stroke: color-mix(in srgb, var(--studio-text) 17%, transparent);
}

.underlay {
  pointer-events: none;
}

.underlay path {
  fill: none;
  stroke: var(--studio-muted);
  opacity: .55;
  stroke-width: 1px;
  vector-effect: non-scaling-stroke;
}

.below-reference {
  pointer-events: none;
}

.below-reference path {
  fill: none;
  stroke: var(--studio-accent);
  opacity: .47;
  stroke-width: 1.25px;
  stroke-dasharray: 5 4;
  vector-effect: non-scaling-stroke;
}

.plan-floors path,
.plan-items path {
  fill: color-mix(in srgb, var(--studio-accent) 8%, transparent);
  stroke: var(--studio-accent-border);
  stroke-width: 1px;
  vector-effect: non-scaling-stroke;
}

.plan-items path {
  fill: color-mix(in srgb, var(--studio-accent) 16%, var(--studio-surface));
  stroke: var(--studio-accent);
}

.plan-walls path,
.plan-openings path,
.draft path {
  fill: none;
}

.wall-hit,
.opening-hit {
  stroke: transparent;
  pointer-events: stroke;
}

.wall-body {
  stroke: var(--studio-text);
  stroke-linejoin: round;
  pointer-events: none;
}

.opening-hit {
  stroke-width: 12px;
  vector-effect: non-scaling-stroke;
}

.opening-symbol {
  stroke: var(--studio-text);
  stroke-width: 1.4px;
  vector-effect: non-scaling-stroke;
  pointer-events: stroke;
}

.window .opening-symbol,
.bay_window .opening-symbol {
  stroke: var(--studio-muted);
}

.plan-walls .selected .wall-body,
.plan-walls .host .wall-body,
.plan-openings .selected .opening-symbol {
  stroke: var(--studio-accent);
}

.plan-items .selected,
.plan-floors .selected {
  stroke: var(--studio-accent);
  stroke-width: 2px;
}

.draft {
  --draft-color: var(--studio-accent);
  pointer-events: none;
}

.draft.invalid {
  --draft-color: var(--studio-danger);
}

.draft path {
  stroke: var(--draft-color);
  stroke-width: 1.8px;
  stroke-dasharray: 5 3;
  vector-effect: non-scaling-stroke;
}

.draft .closed {
  fill: color-mix(in srgb, var(--draft-color) 10%, transparent);
}

.draft circle {
  fill: var(--studio-surface);
  stroke: var(--draft-color);
  stroke-width: 2px;
  vector-effect: non-scaling-stroke;
}

.draft text {
  fill: var(--draft-color);
  stroke: var(--studio-surface);
  stroke-width: 3px;
  paint-order: stroke;
  font-weight: 650;
  vector-effect: non-scaling-stroke;
}

.plan-top-tools {
  position: absolute;
  inset: 10px 14px auto;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px;
  pointer-events: none;
}

.plan-top-tools>* {
  pointer-events: auto;
}

.plan-controls,
.plan-footer {
  display: flex;
  align-items: center;
  gap: 5px;
}

.plan-controls {
  margin-left: auto;
  border: 1px solid var(--studio-border);
  border-radius: 9px;
  padding: 3px;
  background: var(--studio-glass-dense);
}

.plan-controls button,
.plan-instructions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--studio-text);
  cursor: pointer;
}

.plan-controls button {
  width: 36px;
  height: 36px;
}

.plan-controls button svg {
  width: 17px;
  height: 17px;
}

.plan-controls button:hover,
.plan-controls button[aria-pressed='true'],
.plan-instructions button:hover {
  background: var(--studio-hover);
  color: var(--studio-accent);
}

.plan-controls button:focus-visible,
.plan-instructions button:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}

.plan-footer {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 14px;
  justify-content: space-between;
  pointer-events: none;
}

.plan-instructions,
.scale-rule {
  padding: 6px 9px;
  border-radius: 6px;
  background: var(--studio-glass-dense);
  font-size: 12px;
}

.plan-instructions button {
  margin-left: 5px;
  padding: 4px 7px;
  color: var(--studio-accent);
  background: var(--studio-hover);
  pointer-events: auto;
}

.error-text {
  color: var(--studio-danger);
}

.scale-rule {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  white-space: nowrap;
}

.scale-rule span {
  display: inline-block;
  height: 6px;
  border: solid var(--studio-text);
  border-width: 0 1px 2px;
}

@media (max-width: 760px) {
  .floor-plan {
    left: 0;
  }

  .plan-top-tools {
    justify-content: flex-end;
  }

  .plan-controls {
    margin-left: 0;
  }
}
</style>

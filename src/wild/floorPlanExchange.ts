import { resolveOpeningInteractionSpec } from 'wild-core/compiler'
import type { Blueprint } from '../types/blueprint'
import { getFloorPlan, type PlanPoint } from './floorPlan'
import { writeFloorPlanDxf } from './floorPlanDxf'
import { writeFloorPlanPdf } from './floorPlanPdf'

export { parseFloorPlanDxf, type DxfFloorPlan, type DxfUnit } from './floorPlanDxf'
export { createDxfImportOperations } from './floorPlanDxfImport'

export type PlanDrawingLayer = 'FLOOR' | 'WALL' | 'DOOR' | 'WINDOW' | 'OPENING' | 'FURNITURE' | 'STRUCTURE' | 'DIMENSIONS'

export interface PlanDrawingPath {
  points: PlanPoint[]
  closed: boolean
  layer: PlanDrawingLayer
}

export interface PlanDrawingArc {
  center: PlanPoint
  radius: number
  start: number
  sweep: number
  layer: PlanDrawingLayer
}

export interface PlanDrawingText {
  at: PlanPoint
  text: string
  axis: 'x' | 'z'
}

export interface PlanDrawing {
  paths: PlanDrawingPath[]
  arcs: PlanDrawingArc[]
  labels: PlanDrawingText[]
}

export function exportFloorPlanPdf(blueprint: Blueprint, elevation: number): Blob {
  const drawing = createPlanDrawing(blueprint, elevation)
  return new Blob([writeFloorPlanPdf(drawing, drawingBounds(drawing))], { type: 'application/pdf' })
}

export function exportFloorPlanDxf(blueprint: Blueprint, elevation: number): Blob {
  const drawing = createPlanDrawing(blueprint, elevation)
  drawingBounds(drawing)
  return new Blob([writeFloorPlanDxf(drawing)], { type: 'application/dxf' })
}

function createPlanDrawing(blueprint: Blueprint, elevation: number): PlanDrawing {
  const plan = getFloorPlan(blueprint, elevation)
  const drawing: PlanDrawing = { paths: [], arcs: [], labels: [] }
  const addPath = (layer: PlanDrawingLayer, points: PlanPoint[], closed = false) => {
    if (points.length >= (closed ? 3 : 2)) drawing.paths.push({ layer, points, closed })
  }
  for (const floor of plan.floors) {
    addPath('FLOOR', floor.points, true)
    for (const hole of floor.holes) addPath('FLOOR', hole, true)
  }
  for (const item of plan.items) addPath(item.structure ? 'STRUCTURE' : 'FURNITURE', item.points, true)

  const openings = new Map<string, typeof plan.openings>()
  for (const opening of plan.openings) {
    const hosted = openings.get(opening.hostId) ?? []
    hosted.push(opening)
    openings.set(opening.hostId, hosted)
  }
  const doorSpecs = new Map((blueprint.geometry.components ?? []).filter(spec => spec.type === 'door').map(spec => [spec.id, spec]))
  for (const wall of plan.walls) {
    const walk = cumulativeDistances(wall.path)
    const length = walk[walk.length - 1] ?? 0
    if (length <= 1e-6) continue
    const hosted = (openings.get(wall.id) ?? []).map(opening => {
      const first = distanceAlong(wall.path, walk, opening.start)
      const last = distanceAlong(wall.path, walk, opening.end)
      return { ...opening, left: Math.min(first, last), right: Math.max(first, last) }
    }).sort((a, b) => a.left - b.left)
    let previous = 0
    for (const opening of hosted) {
      addPath('WALL', wallStrip(wall.path, walk, previous, opening.left, wall.thickness), true)
      previous = Math.max(previous, opening.right)
      const start = pointAtDistance(wall.path, walk, opening.left)
      const end = pointAtDistance(wall.path, walk, opening.right)
      const width = Math.hypot(end[0] - start[0], end[1] - start[1])
      if (width < 1e-6) continue
      const normal: PlanPoint = [-(end[1] - start[1]) / width, (end[0] - start[0]) / width]
      const layer = opening.kind === 'door' ? 'DOOR' : opening.kind === 'opening' ? 'OPENING' : 'WINDOW'
      addPath(layer, [offset(start, normal, -wall.thickness / 2), offset(end, normal, -wall.thickness / 2),
        offset(end, normal, wall.thickness / 2), offset(start, normal, wall.thickness / 2)], true)
      if (layer === 'WINDOW') addPath(layer, [start, end])
      if (layer === 'DOOR') {
        const spec = doorSpecs.get(opening.id)
        const interaction = resolveOpeningInteractionSpec('door', spec?.interaction)
        if (interaction?.mode !== 'swing') {
          addPath(layer, [start, end])
          continue
        }
        const angle = Math.min(180, Math.max(0, interaction.openAngle ?? 90)) * Math.PI / 180
        const leaves = spec?.doorStyle === 'double'
          ? [{ pivot: start, direction: 1, radius: width / 2 }, { pivot: end, direction: -1, radius: width / 2 }]
          : [{ pivot: interaction.hingeSide === 'right' ? end : start,
            direction: interaction.hingeSide === 'right' ? -1 : 1, radius: width }]
        for (const leaf of leaves) {
          const closed = Math.atan2(leaf.direction * (end[1] - start[1]), leaf.direction * (end[0] - start[0]))
          const sweep = -angle * leaf.direction
          const opened = closed + sweep
          addPath(layer, [leaf.pivot, [leaf.pivot[0] + leaf.radius * Math.cos(opened), leaf.pivot[1] + leaf.radius * Math.sin(opened)]])
          if (angle > 0) drawing.arcs.push({ layer, center: leaf.pivot, radius: leaf.radius, start: closed, sweep })
        }
      }
    }
    addPath('WALL', wallStrip(wall.path, walk, previous, length, wall.thickness), true)
  }
  addOverallDimensions(drawing)
  return drawing
}

function cumulativeDistances(path: PlanPoint[]): number[] {
  let total = 0
  return path.map((point, index) => {
    if (index) total += Math.hypot(point[0] - path[index - 1]![0], point[1] - path[index - 1]![1])
    return total
  })
}

function distanceAlong(path: PlanPoint[], walk: number[], point: PlanPoint): number {
  let nearest = Infinity
  let along = 0
  for (let index = 1; index < path.length; index++) {
    const a = path[index - 1]!
    const b = path[index]!
    const length = walk[index]! - walk[index - 1]!
    if (length <= 1e-9) continue
    const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * (b[0] - a[0]) + (point[1] - a[1]) * (b[1] - a[1])) / length ** 2))
    const distance = Math.hypot(point[0] - a[0] - (b[0] - a[0]) * t, point[1] - a[1] - (b[1] - a[1]) * t)
    if (distance < nearest) {
      nearest = distance
      along = walk[index - 1]! + length * t
    }
  }
  return along
}

function pointAtDistance(path: PlanPoint[], walk: number[], distance: number): PlanPoint {
  for (let index = 1; index < path.length; index++) {
    if (walk[index]! < distance || walk[index]! <= walk[index - 1]!) continue
    const t = (distance - walk[index - 1]!) / (walk[index]! - walk[index - 1]!)
    const a = path[index - 1]!
    const b = path[index]!
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
  }
  return path[path.length - 1]!
}

function wallStrip(path: PlanPoint[], walk: number[], start: number, end: number, thickness: number): PlanPoint[] {
  if (end - start < 1e-6) return []
  const center = [pointAtDistance(path, walk, start), ...path.filter((_, index) => walk[index]! > start && walk[index]! < end), pointAtDistance(path, walk, end)]
  const normals: PlanPoint[] = []
  for (let index = 1; index < center.length; index++) {
    const dx = center[index]![0] - center[index - 1]![0]
    const dz = center[index]![1] - center[index - 1]![1]
    const length = Math.hypot(dx, dz)
    normals.push(length > 0 ? [-dz / length, dx / length] : [0, 0])
  }
  const sides = center.map((point, index) => {
    const before = normals[Math.max(0, index - 1)]!
    const after = normals[Math.min(index, normals.length - 1)]!
    const denominator = Math.max(0.5, 1 + before[0] * after[0] + before[1] * after[1])
    const normal: PlanPoint = [(before[0] + after[0]) / denominator, (before[1] + after[1]) / denominator]
    return [offset(point, normal, thickness / 2), offset(point, normal, -thickness / 2)] as const
  })
  return [...sides.map(side => side[0]), ...sides.reverse().map(side => side[1])]
}

function offset(point: PlanPoint, normal: PlanPoint, distance: number): PlanPoint {
  return [point[0] + normal[0] * distance, point[1] + normal[1] * distance]
}

function drawingBounds(drawing: PlanDrawing) {
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  const include = ([x, z]: PlanPoint) => {
    minX = Math.min(minX, x)
    minZ = Math.min(minZ, z)
    maxX = Math.max(maxX, x)
    maxZ = Math.max(maxZ, z)
  }
  for (const path of drawing.paths) for (const point of path.points) include(point)
  for (const arc of drawing.arcs) {
    for (const angle of [arc.start, arc.start + arc.sweep]) {
      include([arc.center[0] + arc.radius * Math.cos(angle), arc.center[1] + arc.radius * Math.sin(angle)])
    }
    const low = Math.min(arc.start, arc.start + arc.sweep)
    const high = Math.max(arc.start, arc.start + arc.sweep)
    for (let angle = Math.ceil(low / (Math.PI / 2)) * Math.PI / 2; angle < high; angle += Math.PI / 2) {
      include([arc.center[0] + arc.radius * Math.cos(angle), arc.center[1] + arc.radius * Math.sin(angle)])
    }
  }
  if (!Number.isFinite(minX)) throw new Error('当前标高没有可导出的平面图元')
  return { minX, minZ, maxX, maxZ }
}

function addOverallDimensions(drawing: PlanDrawing) {
  const structure = drawing.paths.filter(path => path.layer === 'WALL' || path.layer === 'FLOOR')
  if (!structure.length) return
  const { minX, minZ, maxX, maxZ } = drawingBounds({ paths: structure, arcs: [], labels: [] })
  const margin = Math.max(0.18, Math.min(0.75, Math.max(maxX - minX, maxZ - minZ) * 0.05))
  const line = (from: PlanPoint, to: PlanPoint) => drawing.paths.push({ layer: 'DIMENSIONS', points: [from, to], closed: false })
  if (maxX - minX > 1e-6) {
    const z = maxZ + margin
    line([minX, z], [maxX, z])
    for (const x of [minX, maxX]) line([x, maxZ + margin * 0.2], [x, z + margin * 0.3])
    drawing.labels.push({ at: [(minX + maxX) / 2, z], text: String(Math.round((maxX - minX) * 1000)), axis: 'x' })
  }
  if (maxZ - minZ > 1e-6) {
    const x = minX - margin
    line([x, minZ], [x, maxZ])
    for (const z of [minZ, maxZ]) line([minX - margin * 0.2, z], [x - margin * 0.3, z])
    drawing.labels.push({ at: [x - margin * 0.3, (minZ + maxZ) / 2], text: String(Math.round((maxZ - minZ) * 1000)), axis: 'z' })
  }
}

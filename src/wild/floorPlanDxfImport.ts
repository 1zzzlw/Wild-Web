import type { Blueprint } from '../types/blueprint'
import type { SceneOperation } from '../types/scenePatch'
import { createPlanOpening, createPlanWall, getFloorPlan, type PlanPoint } from './floorPlan'
import type { DxfFloorPlan, DxfPlanPath } from './floorPlanDxf'
import { generateUniqueId } from './idFactory'
import { defaultWallTrim, wallTrimMaterialOperations } from './wallTrim'

type Segment = { start: PlanPoint; end: PlanPoint }
type WallRun = Segment & { thickness: number }
type DxfOpening = Segment & { kind: 'door' | 'window' }
type Frame = { length: number; x: number; z: number }

const WALL_LAYER = /^(?:a[-_ ]?)?walls?(?:[-_ ]|$)|墙/i
const DOOR_LAYER = /^(?:a[-_ ]?)?doors?(?:[-_ ]|$)|门/i
const WINDOW_LAYER = /^(?:a[-_ ]?)?(?:windows?|glaz)(?:[-_ ]|$)|窗/i
const MAX_RECOGNITION_LINES = 3500
const MAX_WALL_RUNS = 800

export function createDxfImportOperations(
  plan: DxfFloorPlan,
  blueprint: Blueprint,
  elevation: number,
): { operations: SceneOperation[]; skipped: number } {
  if (!plan.unit) throw new Error('识别户型前请确认 DXF 单位')
  const runs: WallRun[] = []
  const edges: Segment[] = []
  const openings: DxfOpening[] = []
  const openingLines: DxfOpening[] = []
  for (const path of plan.paths) {
    const kind = WINDOW_LAYER.test(path.layer) ? 'window' : DOOR_LAYER.test(path.layer) ? 'door' : null
    if (kind) {
      const strip = rectangleStrip(path)
      if (strip && span(strip) >= 0.25) openings.push({ ...strip, kind })
      else if (!path.closed && path.points.length === 2 && span({ start: path.points[0]!, end: path.points[1]! }) >= 0.25) {
        openingLines.push({ start: path.points[0]!, end: path.points[1]!, kind })
      }
    } else if (WALL_LAYER.test(path.layer)) {
      const strip = rectangleStrip(path)
      if (strip) {
        runs.push(strip)
      } else {
        const edgeCount = path.closed ? path.points.length : path.points.length - 1
        for (let index = 0; index < edgeCount; index++) {
          const start = path.points[index]!
          const end = path.points[(index + 1) % path.points.length]!
          if (span({ start, end }) > 0.3) edges.push({ start, end })
        }
      }
    }
  }
  if (edges.length > MAX_RECOGNITION_LINES || runs.length > MAX_WALL_RUNS || openings.length + openingLines.length > MAX_RECOGNITION_LINES) {
    throw new Error('用于识别的 CAD 图元过多，可先将文件作为底图或精简墙门窗图层')
  }
  for (const opening of openingLines) {
    if (openings.some(other => other.kind === opening.kind && sameOpeningArea(other, opening))) continue
    openings.push(opening)
  }
  const paired = pairWallEdges(edges)
  runs.push(...paired.walls)
  if (runs.length > MAX_WALL_RUNS) throw new Error('识别出的墙段过多，请先精简墙图层')
  mergeWallRuns(runs, openings)

  const existing = getFloorPlan(blueprint, elevation).walls
  const walls = runs.filter(run => !existing.some(wall => wall.path.length === 2 && sameWall(run, wall)))
    .map(run => ({ ...createPlanWall(generateUniqueId('wall'), run.start, run.end, elevation, 2.8, run.thickness), ...defaultWallTrim() }))
  const operations: SceneOperation[] = [
    ...wallTrimMaterialOperations(blueprint),
    ...walls.map((element): SceneOperation => ({ op: 'add_element', element })),
  ]
  const candidate: Blueprint = {
    ...blueprint,
    geometry: {
      ...blueprint.geometry,
      elements: [...blueprint.geometry.elements, ...walls],
      components: [...(blueprint.geometry.components ?? [])],
    },
  }
  const hosts = getFloorPlan(candidate, elevation).walls.filter(wall => wall.path.length === 2)
  let skipped = paired.skipped
  for (const opening of openings) {
    const width = span(opening)
    const center = midpoint(opening.start, opening.end)
    const matches: Array<{ wall: (typeof hosts)[number]; distance: number }> = []
    for (const wall of hosts) {
      const direction = frame(wall)
      const first = project(wall, direction, opening.start)
      const last = project(wall, direction, opening.end)
      const error = Math.max(Math.abs(first.normal), Math.abs(last.normal))
      if (error <= wall.thickness / 2 + 0.025 && Math.abs(first.along - last.along) >= width * 0.97
        && Math.min(first.along, last.along) >= -0.02 && Math.max(first.along, last.along) <= direction.length + 0.02) {
        matches.push({ wall, distance: error })
      }
    }
    matches.sort((a, b) => a.distance - b.distance)
    const host = matches[0]
    if (!host || (matches[1] && matches[1].distance - host.distance < 0.02)) {
      skipped++
      continue
    }
    try {
      const operation = createPlanOpening(candidate, opening.kind, host.wall.id, center, {
        id: generateUniqueId(opening.kind),
        width,
        baseY: elevation,
      })
      const component = operation.component
      if ((component.type !== 'door' && component.type !== 'window') || Math.abs(component.width - width) > 0.005) {
        skipped++
        continue
      }
      candidate.geometry.components!.push(component)
      operations.push(operation)
    } catch {
      skipped++
    }
  }
  return { operations, skipped }
}

function span(segment: Segment): number {
  return Math.hypot(segment.end[0] - segment.start[0], segment.end[1] - segment.start[1])
}

function midpoint(a: PlanPoint, b: PlanPoint): PlanPoint {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
}

function frame(segment: Segment): Frame {
  const length = span(segment)
  return { length, x: (segment.end[0] - segment.start[0]) / length, z: (segment.end[1] - segment.start[1]) / length }
}

function project(segment: Segment, direction: Frame, point: PlanPoint) {
  const x = point[0] - segment.start[0]
  const z = point[1] - segment.start[1]
  return { along: x * direction.x + z * direction.z, normal: z * direction.x - x * direction.z }
}

function pointOn(segment: Segment, direction: Frame, along: number, normal = 0): PlanPoint {
  return [segment.start[0] + direction.x * along - direction.z * normal, segment.start[1] + direction.z * along + direction.x * normal]
}

function rectangleStrip(path: DxfPlanPath): WallRun | null {
  if (!path.closed || path.points.length < 4 || path.points.length > 5) return null
  const [p0, p1, p2, p3, closing] = path.points
  if (closing && span({ start: p0!, end: closing }) > 0.001) return null
  const first = { start: p0!, end: p1! }
  const second = { start: p1!, end: p2! }
  const [a, b, c, d] = span(first) >= span(second) ? [p0!, p1!, p2!, p3!] : [p1!, p2!, p3!, p0!]
  const edge = { start: a, end: b }
  const direction = frame(edge)
  if (direction.length < 0.05) return null
  const oppositeEnd = project(edge, direction, c)
  const oppositeStart = project(edge, direction, d)
  const thickness = Math.abs((oppositeEnd.normal + oppositeStart.normal) / 2)
  if (thickness < 0.045 || thickness > 0.55 || Math.abs(oppositeEnd.normal - oppositeStart.normal) > 0.015
    || Math.abs(oppositeStart.along) > 0.035 || Math.abs(oppositeEnd.along - direction.length) > 0.035) return null
  return { start: midpoint(a, d), end: midpoint(b, c), thickness }
}

function pairWallEdges(edges: Segment[]): { walls: WallRun[]; skipped: number } {
  const used = new Set<number>()
  const walls: WallRun[] = []
  for (let index = 0; index < edges.length; index++) {
    if (used.has(index)) continue
    const edge = edges[index]!
    const direction = frame(edge)
    let nearest: { index: number; wall: WallRun; score: number } | undefined
    for (let next = index + 1; next < edges.length; next++) {
      if (used.has(next)) continue
      const other = edges[next]!
      const a = project(edge, direction, other.start)
      const b = project(edge, direction, other.end)
      const offset = (a.normal + b.normal) / 2
      const thickness = Math.abs(offset)
      const lo = Math.min(a.along, b.along)
      const hi = Math.max(a.along, b.along)
      if (thickness < 0.045 || thickness > 0.4 || Math.abs(a.normal - b.normal) > 0.02
        || Math.abs(lo) > Math.min(direction.length * 0.2, 0.42)
        || Math.abs(hi - direction.length) > Math.min(direction.length * 0.2, 0.42)) continue
      const score = Math.abs(lo) + Math.abs(hi - direction.length) + thickness * 0.15
      if (!nearest || score < nearest.score) {
        nearest = {
          index: next,
          score,
          wall: {
            start: pointOn(edge, direction, lo / 2, offset / 2),
            end: pointOn(edge, direction, (hi + direction.length) / 2, offset / 2),
            thickness,
          },
        }
      }
    }
    if (nearest) {
      used.add(index)
      used.add(nearest.index)
      walls.push(nearest.wall)
    }
  }
  return { walls, skipped: edges.length - used.size }
}

function mergeWallRuns(runs: WallRun[], openings: DxfOpening[]): void {
  for (let index = 0; index < runs.length; index++) {
    const main = runs[index]!
    for (let next = index + 1; next < runs.length; next++) {
      const other = runs[next]!
      if (Math.abs(main.thickness - other.thickness) > 0.015) continue
      const direction = frame(main)
      const a = project(main, direction, other.start)
      const b = project(main, direction, other.end)
      if (Math.max(Math.abs(a.normal), Math.abs(b.normal)) > 0.025) continue
      const lo = Math.min(a.along, b.along)
      const hi = Math.max(a.along, b.along)
      const gapStart = hi < 0 ? hi : direction.length
      const gapEnd = hi < 0 ? 0 : lo
      if (gapEnd - gapStart > 0.025) {
        if (gapEnd - gapStart > 5 || !openings.some(opening => fillsGap(main, direction, opening, gapStart, gapEnd))) continue
      }
      const start = pointOn(main, direction, Math.min(0, lo))
      const end = pointOn(main, direction, Math.max(direction.length, hi))
      main.start = start
      main.end = end
      runs.splice(next, 1)
      next = index
    }
  }
}

function fillsGap(wall: WallRun, direction: Frame, opening: DxfOpening, gapStart: number, gapEnd: number): boolean {
  const a = project(wall, direction, opening.start)
  const b = project(wall, direction, opening.end)
  return Math.max(Math.abs(a.normal), Math.abs(b.normal)) <= wall.thickness / 2 + 0.04
    && Math.abs(Math.min(a.along, b.along) - gapStart) < 0.08 && Math.abs(Math.max(a.along, b.along) - gapEnd) < 0.08
}

function sameOpeningArea(existing: DxfOpening, opening: DxfOpening): boolean {
  const direction = frame(existing)
  const center = project(existing, direction, midpoint(opening.start, opening.end))
  return center.along >= -0.04 && center.along <= direction.length + 0.04
    && Math.abs(center.normal) <= span(opening) / 2 + 0.04
}

function sameWall(a: WallRun, b: WallRun): boolean {
  const distance = (p: PlanPoint, q: PlanPoint) => span({ start: p, end: q })
  return Math.abs(a.thickness - b.thickness) < 0.02
    && (Math.max(distance(a.start, b.start), distance(a.end, b.end)) < 0.035
      || Math.max(distance(a.start, b.end), distance(a.end, b.start)) < 0.035)
}

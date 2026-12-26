import { createWallCoordinateFrame, exteriorSurfaceOffset, getRecipe, type ComponentCompileContext } from 'wild-core/compiler'
import type { BalconyComponent, CanopyComponent, GeometryElement as CoreElement, SolidParams, WallParams } from 'wild-core/types'
import { Euler, Vector3 } from 'three'
import type { Blueprint, GeometryElement } from '../types/blueprint'
import type { AddComponentOperation } from '../types/scenePatch'
import { createBlockPlacement, positionItemPart, type ItemPlacementAsset, type ItemPlacementPlan } from './blockPlacement'
import { resolveSceneDesign } from './compileSceneComponents'

export type PlanPoint = [number, number]

export interface PlanWall {
  id: string
  start: PlanPoint
  end: PlanPoint
  path: PlanPoint[]
  thickness: number
}

export interface PlanOpening {
  id: string
  hostId: string
  kind: 'door' | 'window' | 'bay_window' | 'opening'
  along: number
  bottom: number
  width: number
  projectionDepth?: number
  start: PlanPoint
  end: PlanPoint
  hingeSide?: 'left' | 'right'
}

export interface PlanLevel {
  id?: string
  elevation: number
  label: string
  storey: boolean
}

export interface FloorPlan {
  walls: PlanWall[]
  openings: PlanOpening[]
  floors: { id: string; points: PlanPoint[]; holes: PlanPoint[][] }[]
  items: { id: string; selectionIds: string[]; points: PlanPoint[]; structure?: boolean }[]
}

const ELEVATION_TOLERANCE = 0.05
const LEVEL_TOLERANCE = 0.3
const STOREY_WALL_HEIGHT = 1.8

export function isPlanPoint(value: unknown): value is PlanPoint {
  return Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
}

function isVec3(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
}

function xz(point: readonly number[]): PlanPoint { return [point[0]!, point[2]!] }

export function planDistance(a: PlanPoint, b: PlanPoint): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

export function projectToPlanSegment(point: PlanPoint, a: PlanPoint, b: PlanPoint): PlanPoint {
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const squared = dx * dx + dz * dz
  if (!squared) return a
  const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dz) / squared))
  return [a[0] + dx * t, a[1] + dz * t]
}

export function planRectangle(a: PlanPoint, b: PlanPoint): PlanPoint[] {
  return [a, [b[0], a[1]], b, [a[0], b[1]]]
}

function segmentFootprint(start: PlanPoint, end: PlanPoint, width: number): PlanPoint[] {
  const length = planDistance(start, end)
  if (!length) return []
  const x = -(end[1] - start[1]) * width / (2 * length)
  const z = (end[0] - start[0]) * width / (2 * length)
  return [[start[0] + x, start[1] + z], [end[0] + x, end[1] + z],
    [end[0] - x, end[1] - z], [start[0] - x, start[1] - z]]
}

export function wallSlabOutline(blueprint: Blueprint, host: ReturnType<typeof createWallCoordinateFrame>, component: CanopyComponent | BalconyComponent) {
  const { elements, components } = blueprint.geometry
  const context: ComponentCompileContext = { elements: elements as unknown as CoreElement[], components: components ?? [] }
  const [left, y, normal] = component.from
  const right = left + component.width
  const { exteriorSign, surfaceOffset } = exteriorSurfaceOffset(host, context, (left + right) / 2, normal)
  const outside = surfaceOffset + exteriorSign * component.depth
  return [host.pointAt(left, y, surfaceOffset), host.pointAt(right, y, surfaceOffset), host.pointAt(right, y, outside), host.pointAt(left, y, outside)].map(xz)
}

/** Prefer structural wall bases and keep standalone slab/split elevations available. */
export function getFloorPlanLevels(source: Blueprint): PlanLevel[] {
  return getResolvedFloorPlanLevels(resolveSceneDesign(source))
}

export function getResolvedFloorPlanLevels({ blueprint, elevations }: ReturnType<typeof resolveSceneDesign>): PlanLevel[] {
  const structuralBases: number[] = []
  const otherBases: number[] = []
  const slabTops: number[] = []
  for (const element of blueprint.geometry.elements || []) {
    if (element.type === 'wall' && isVec3(element.from) && isVec3(element.to)) {
      const base = Math.min(element.from[1], element.to[1])
      const height = Math.abs(element.to[1] - element.from[1])
      if (height >= STOREY_WALL_HEIGHT) structuralBases.push(base)
      else otherBases.push(base)
    } else if (element.type === 'floor' && isVec3(element.from)) {
      slabTops.push(floorTop(element, element.from[1]))
    } else if (element.type === 'roof' && isVec3(element.position)) {
      otherBases.push(element.position[1])
    }
  }

  const named = new Map<number, string>()
  for (const [id, value] of Object.entries(elevations)) {
    if (Number.isFinite(value)) named.set(Number(value.toFixed(4)), id)
  }
  const storeys = [...named.keys()]
  const declared = blueprint.editor?.levelElevations
  if (Array.isArray(declared)) addDistinctElevations(storeys, declared.filter(Number.isFinite))
  addDistinctElevations(storeys, structuralBases.length || storeys.length ? structuralBases : [...otherBases, ...slabTops])
  if (!storeys.length) storeys.push(0)
  storeys.sort((a, b) => a - b)
  const allLevels = [...storeys]
  addDistinctElevations(allLevels, slabTops)
  addDistinctElevations(allLevels, otherBases)
  const groundIndex = storeys.findIndex(elevation => elevation >= -LEVEL_TOLERANCE)
  const firstAboveGround = groundIndex === -1 ? storeys.length : groundIndex
  return allLevels.sort((a, b) => a - b).map(elevation => {
    const index = storeys.indexOf(elevation)
    const storeyName = index < firstAboveGround ? `地下 ${firstAboveGround - index} 层` : `${index - firstAboveGround + 1} 层`
    const id = named.get(elevation)
    const label = index === -1 ? `${elevation.toFixed(2)} m` : `${id ?? storeyName} · ${elevation.toFixed(2)} m`
    return { ...(id && { id }), elevation, label, storey: index !== -1 }
  })
}

export function createPlanLevelElevations(blueprint: Blueprint, elevation: number, levels?: PlanLevel[]): number[] {
  if (!Number.isFinite(elevation)) throw new Error('请输入有效的楼层标高')
  const y = Number(elevation.toFixed(4))
  const storeys = (levels ?? getFloorPlanLevels(blueprint)).filter(level => level.storey)
  if (storeys.some(level => Math.abs(level.elevation - y) <= LEVEL_TOLERANCE + 1e-8)) {
    throw new Error('该标高与已有楼层重合，请切换到已有楼层或输入其他标高')
  }
  return [...storeys.filter(level => !level.id).map(level => level.elevation), y].sort((a, b) => a - b)
}

export function suggestNextPlanElevation(blueprint: Blueprint, wallHeight: number, levels = getFloorPlanLevels(blueprint)): number {
  const storeys = levels.filter(level => level.storey)
  const top = storeys.at(-1)?.elevation ?? 0
  const topId = storeys.at(-1)?.id
  if (topId && blueprint.levels?.[topId]) return Number((top + blueprint.levels[topId].height).toFixed(4))
  const lower = storeys.at(-2)?.elevation
  const wallHeights: number[] = []
  const slabTops: number[] = []
  for (const element of blueprint.geometry.elements) {
    if (element.type === 'wall' && isVec3(element.from) && isVec3(element.to)) {
      const bottom = Math.min(element.from[1], element.to[1])
      const height = Math.abs(element.from[1] - element.to[1])
      if (Math.abs(bottom - top) <= LEVEL_TOLERANCE && height >= STOREY_WALL_HEIGHT) wallHeights.push(height)
    } else if (element.type === 'floor' && isVec3(element.from)) {
      slabTops.push(floorTop(element, element.from[1]))
    }
  }
  wallHeights.sort((a, b) => a - b)
  const rise = wallHeights[Math.floor((wallHeights.length - 1) / 2)]
    ?? (lower !== undefined && top - lower >= STOREY_WALL_HEIGHT ? top - lower : wallHeight)
  const target = top + (Number.isFinite(rise) && rise >= STOREY_WALL_HEIGHT ? rise : 2.8)
  const slab = closestLevel(slabTops.map(elevation => ({ elevation, label: '', storey: false })), target)
  return Number((slab?.elevation ?? target).toFixed(4))
}

function floorTop(element: GeometryElement, bottom: number): number {
  const thickness = typeof element.thickness === 'number' && Number.isFinite(element.thickness) ? element.thickness : 0
  return bottom + Math.max(0, thickness)
}

function addDistinctElevations(target: number[], candidates: number[]) {
  for (const y of candidates.sort((a, b) => a - b)) {
    if (!target.some(value => Math.abs(y - value) <= LEVEL_TOLERANCE + 1e-8)) target.push(Number(y.toFixed(4)))
  }
}

function closestLevel(levels: readonly PlanLevel[], y: number, tolerance = LEVEL_TOLERANCE): PlanLevel | undefined {
  let nearest: PlanLevel | undefined
  for (const level of levels) {
    const distance = Math.abs(level.elevation - y)
    if (distance <= tolerance + 1e-8 && (!nearest || distance < Math.abs(nearest.elevation - y))) nearest = level
  }
  return nearest
}

export function getFloorPlan(blueprint: Blueprint, baseY: number, levels?: PlanLevel[]): FloorPlan {
  const design = resolveSceneDesign(blueprint)
  return getResolvedFloorPlan(design.blueprint, baseY, levels ?? getResolvedFloorPlanLevels(design))
}

export function getResolvedFloorPlan(blueprint: Blueprint, baseY: number, levels: PlanLevel[]): FloorPlan {
  const { elements, components } = blueprint.geometry
  const activeLevel = closestLevel(levels, baseY)
  const elevation = activeLevel?.elevation ?? baseY
  const storeys = levels.filter(level => level.storey)
  const plan: FloorPlan = { walls: [], openings: [], floors: [], items: [] }
  const wallFrames = new Map<string, { frame: ReturnType<typeof createWallCoordinateFrame>; firstLevel: number }>()
  const footprints = new Map<string, PlanPoint[]>()
  const includesHeight = (y: number) => levelAtHeight(levels, y)?.elevation === elevation

  for (const element of elements || []) {
    if (element.type === 'wall' && isVec3(element.from) && isVec3(element.to)) {
      const bottom = Math.min(element.from[1], element.to[1])
      const top = Math.max(element.from[1], element.to[1])
      const firstLevel = closestLevel(levels, bottom)?.elevation ?? bottom
      const spansActiveStorey = activeLevel?.storey && elevation > firstLevel && top > elevation + ELEVATION_TOLERANCE
      if (firstLevel !== elevation && !spansActiveStorey) continue
      const wall = element as unknown as WallParams
      try {
        const frame = createWallCoordinateFrame(wall)
        if (!(frame.length > 0) || !(wall.thickness > 0)) continue
        const segments = wall.curve ? Math.max(12, Math.min(96, Math.ceil(frame.length / 0.2))) : 1
        const path = Array.from({ length: segments + 1 }, (_, index) => xz(frame.pointAt(frame.length * index / segments, elevation, 0)))
        if (!path.every(isPlanPoint)) continue
        wallFrames.set(wall.id, { frame, firstLevel })
        plan.walls.push({ id: wall.id, start: path[0]!, end: path[path.length - 1]!, path, thickness: wall.thickness })
      } catch { /* 不完整的旧构件继续由场景诊断显示。 */ }
      continue
    }
    if (element.type === 'floor' && isVec3(element.from)) {
      const top = floorTop(element, element.from[1])
      if ((closestLevel(levels, top)?.elevation ?? top) === elevation) {
        const outline = getFloorOutline(element, xz(element.from))
        if (outline) plan.floors.push(outline)
      }
      continue
    }
    if (element.type === 'furniture' || element.type === 'primitive' || element.type === 'solid') {
      const footprint = getItemFootprint(element, elevation, levels)
      if (footprint) footprints.set(element.id, footprint)
    }
    const structure = structureFootprint(element, elevation, includesHeight)
    if (structure.length) plan.items.push({ id: element.id, selectionIds: [element.id], points: structure, structure: true })
  }

  for (const opening of [...(components || []), ...(elements || [])]) {
    if (opening.type !== 'door' && opening.type !== 'window' && opening.type !== 'bay_window' && opening.type !== 'opening') continue
    if (typeof opening.parentWall !== 'string' || !isVec3(opening.from) || typeof opening.width !== 'number' || !(opening.width > 0)) continue
    const host = wallFrames.get(opening.parentWall)
    if (!host) continue
    const [along, bottom] = opening.from
    let openingElevation = host.firstLevel
    for (const level of storeys) {
      if (level.elevation > bottom + ELEVATION_TOLERANCE) break
      if (level.elevation > openingElevation) openingElevation = level.elevation
    }
    if (openingElevation !== elevation) continue
    const { frame } = host
    const start = xz(frame.pointAt(along, bottom, 0))
    const end = xz(frame.pointAt(along + opening.width, bottom, 0))
    const interaction = opening.interaction as { hingeSide?: 'left' | 'right' } | undefined
    const projectionDepth = opening.type === 'bay_window' && typeof opening.projectionDepth === 'number' ? opening.projectionDepth : undefined
    plan.openings.push({ id: opening.id, hostId: opening.parentWall, kind: opening.type, start, end, along, bottom,
      width: opening.width, projectionDepth, hingeSide: interaction?.hingeSide })
  }

  const grouped = new Set<string>()
  const byId = new Map((elements || []).map(element => [element.id, element]))
  for (const [id, group] of Object.entries(blueprint.editor?.groups || {})) {
    if (group.kind !== 'item') continue
    let points: PlanPoint[]
    const anchor = byId.get(group.elements[0] ?? '')?.position
    if (group.planeOffset !== undefined && isVec3(anchor)) {
      for (const elementId of group.elements) grouped.add(elementId)
      if (!includesHeight(anchor[1] + group.planeOffset)) continue
      points = group.elements.flatMap(elementId => {
        const element = byId.get(elementId)
        return element ? getItemFootprint(element) ?? [] : []
      })
    } else {
      points = group.elements.flatMap(elementId => footprints.get(elementId) || [])
    }
    if (!points.length) continue
    plan.items.push({ id, selectionIds: group.elements, points: outlineOfPoints(points) })
    for (const elementId of group.elements) grouped.add(elementId)
  }
  for (const element of elements || []) {
    const points = footprints.get(element.id)
    if (element.type === 'furniture' && points && !grouped.has(element.id)) {
      plan.items.push({ id: element.id, selectionIds: [element.id], points })
    } else if ((element.type === 'primitive' || element.type === 'solid') && points && !grouped.has(element.id)) {
      plan.items.push({ id: element.id, selectionIds: [element.id], points, structure: true })
    }
  }
  for (const component of components || []) {
    let points: PlanPoint[] = []
    if (component.type === 'chimney') {
      const [x, y, z] = component.position
      const roof = component.parentRoof ? byId.get(component.parentRoof) : undefined
      if (roof?.type === 'roof' && isVec3(roof.position) && includesHeight(roof.position[1])) {
        points = boxOutline([roof.position[0] + x, roof.position[2] + z], component.width, component.depth)
      } else if (!component.parentRoof && includesHeight(y)) {
        points = boxOutline([x, z], component.width, component.depth)
      }
    } else if (component.type === 'light' && !component.body && includesHeight(component.position[1])) {
      const radius = component.fixtureType === 'table_lamp' ? component.shadeRadius ?? .28 : component.bulbRadius ?? .16
      points = circleOutline(xz(component.position), radius)
    } else if (component.type === 'elevator') {
      const offsets = component.floorOffsets ?? Array.from({ length: component.floorCount }, (_, index) => index * component.floorHeight)
      const base = component.position[1] - (offsets[component.initialFloor ?? 0] ?? 0)
      if (offsets.some(offset => Math.abs(elevation - base - offset) <= LEVEL_TOLERANCE)) {
        const { width, depth } = component.dimensions
        const panoramic = component.shaftStyle === 'panoramic'
        points = boxOutline(xz(component.position), width + (panoramic ? .4 : 0), depth + (panoramic ? .45 : 0))
      }
    } else if (component.type === 'railing' && !component.parentFloor && component.path?.length >= 2 && includesHeight(component.path[0]![1])) {
      points = segmentFootprint(xz(component.path[0]!), xz(component.path.at(-1)!), .12)
    } else if (component.type === 'ramp' && !component.parentFloor && includesHeight(component.from[1])) {
      points = segmentFootprint(xz(component.from), xz(component.to), component.width)
    } else if ((component.type === 'canopy' || component.type === 'balcony') && includesHeight(component.from[1])) {
      const host = wallFrames.get(component.parentWall)?.frame
      if (host) points = wallSlabOutline(blueprint, host, component)
    }
    if (points.length) {
      plan.items.push({ id: component.id, selectionIds: [component.id], points, structure: true })
      continue
    }
    const recipe = getRecipe(component.type)
    if (recipe?.host !== 'position') continue
    const { position, rotation, ...parameters } = component as unknown as Record<string, unknown>
    if (!isVec3(position) || !includesHeight(position[1])) continue
    const radius = parameters.radius ?? recipe.params?.radius?.default
    if (typeof radius === 'number' && !recipe.params?.width) {
      plan.items.push({ id: component.id, selectionIds: [component.id], points: circleOutline(xz(position), radius) })
      continue
    }
    const depthField = recipe.params?.depth ? 'depth' : 'thickness'
    const width = parameters.width ?? recipe.params?.width?.default
    const depth = parameters[depthField] ?? recipe.params?.[depthField]?.default
    const height = parameters.height ?? recipe.params?.height?.default
    if (typeof width !== 'number' || typeof depth !== 'number' || typeof height !== 'number') continue
    const angles = new Euler(...(isVec3(rotation) ? rotation : [0, 0, 0] as const))
    const corners = boxOutline([0, 0], width, depth)
    const project = (y: number) => corners.map(([x, z]) => {
      const point = new Vector3(x, y, z).applyEuler(angles)
      return [position[0] + point.x, position[2] + point.z] as PlanPoint
    })
    points = angles.x || angles.z ? outlineOfPoints([...project(0), ...project(height)]) : project(0)
    plan.items.push({ id: component.id, selectionIds: [component.id], points })
  }
  return plan
}

function boxOutline([x, z]: PlanPoint, width: number, depth: number) {
  return planRectangle([x - width / 2, z - depth / 2], [x + width / 2, z + depth / 2])
}

export function circleOutline([x, z]: PlanPoint, radius: number, segments = 16): PlanPoint[] {
  return Array.from({ length: segments }, (_, i) => {
    const angle = i * Math.PI * 2 / segments
    return [x + radius * Math.cos(angle), z + radius * Math.sin(angle)]
  })
}

function structureFootprint(element: GeometryElement, elevation: number, includesHeight: (y: number) => boolean): PlanPoint[] {
  if (element.type === 'column' && isVec3(element.base) && typeof element.bottomRadius === 'number' && includesHeight(element.base[1])) {
    return circleOutline(xz(element.base), element.bottomRadius)
  }
  if ((element.type === 'beam' || element.type === 'stair') && isVec3(element.from) && isVec3(element.to) && typeof element.width === 'number') {
    const atLanding = element.type === 'stair' && Math.abs(element.to[1] - elevation) <= LEVEL_TOLERANCE
    if (includesHeight(element.from[1]) || atLanding) return segmentFootprint(xz(element.from), xz(element.to), element.width)
  }
  if (element.type === 'roof' && isVec3(element.position) && Math.abs(element.position[1] - elevation) < ELEVATION_TOLERANCE
    && typeof element.span === 'number' && typeof element.depth === 'number') {
    if (element.roofType === 'dome') {
      return circleOutline(xz(element.position), Math.min(element.span, element.depth) / 2, 32)
    }
    return boxOutline(xz(element.position), element.span, element.depth)
  }
  return []
}

function getFloorOutline(element: GeometryElement, origin: PlanPoint): FloorPlan['floors'][number] | undefined {
  const shift = (point: PlanPoint): PlanPoint => [origin[0] + point[0], origin[1] + point[1]]
  if (element.shape === 'polygon' && Array.isArray(element.polygon)) {
    const points = element.polygon.filter(isPlanPoint).map(shift)
    const holes = Array.isArray(element.holes) ? element.holes.filter(Array.isArray).map(hole => hole.filter(isPlanPoint).map(shift)) : []
    if (points.length >= 3) return { id: element.id, points, holes }
  }
  if (element.shape === 'circle' && typeof element.radius === 'number' && element.radius > 0) {
    return { id: element.id, points: circleOutline(origin, element.radius, 48), holes: [] }
  }
  if (isVec3(element.to)) return { id: element.id, points: planRectangle(origin, xz(element.to)), holes: [] }
}

function levelAtHeight(levels: PlanLevel[], y: number) {
  return closestLevel(levels, y) ?? levels.filter(level => level.storey && level.elevation < y).at(-1)
}

export function getItemOutline(asset: ItemPlacementAsset, baseY: number, levels: PlanLevel[], yaw?: ItemPlacementPlan['yaw']): PlanPoint[] {
  const points = asset.parts.flatMap(part => {
    const placed = positionItemPart({ ...part }, [0, baseY, 0], yaw)
    return (asset.mount ? getItemFootprint(placed) : getItemFootprint(placed, baseY, levels)) ?? []
  })
  return points.length ? outlineOfPoints(points) : []
}

function getItemFootprint(element: GeometryElement, baseY?: number, levels?: PlanLevel[]): PlanPoint[] | undefined {
  if (!isVec3(element.position)) return
  const [x, y, z] = element.position
  const level = levels && (element.label ? levelAtHeight(levels, y) : closestLevel(levels, y))
  const solid = element.type === 'solid' ? element as unknown as SolidParams : undefined
  const sizes = (solid?.kind === 'wedge' ? solid : element.dimensions) as { width?: number; depth?: number; height?: number } | undefined
  const size = isVec3(element.dimensions) ? element.dimensions : isVec3(element.size) ? element.size : undefined
  const radius = typeof element.radius === 'number' ? element.radius : 0
  const scale = isVec3(element.scale) ? element.scale : [1, 1, 1] as const
  const width = (sizes?.width ?? size?.[0] ?? radius * 2) * Math.abs(scale[0])
  const depth = (sizes?.depth ?? size?.[2] ?? radius * 2) * Math.abs(scale[2])
  const height = sizes?.height ?? size?.[1] ?? (typeof element.height === 'number' ? element.height : radius * 2)
  const groupedPart = element.type !== 'furniture'
  const tolerance = groupedPart ? Math.max(height / 2, 0.6) : ELEVATION_TOLERANCE
  if (baseY !== undefined && (level ? level.elevation !== baseY : Math.abs(y - baseY) > tolerance)) return
  const angle = isVec3(element.rotation) ? element.rotation[1] : 0
  const sin = Math.sin(angle), cos = Math.cos(angle)
  const project = ([px, pz]: PlanPoint): PlanPoint => [x + px * cos + pz * sin, z - px * sin + pz * cos]
  if (solid?.kind === 'extrude' && Array.isArray(solid.profile?.outer) && isVec3(solid.vector)) {
    const rotation = new Euler(...(isVec3(element.rotation) ? element.rotation : [0, 0, 0] as const))
    const [dx, dy, dz] = solid.vector
    const project3D = (u: number, v: number, w: number): PlanPoint => {
      const p = new Vector3(u * scale[0], v * scale[1], w * scale[2]).applyEuler(rotation)
      return [x + p.x, z + p.z]
    }
    const points = solid.profile.outer.filter(isPlanPoint).flatMap(([u, w]) => [project3D(u, 0, w), project3D(u + dx, dy, w + dz)])
    if (points.length) return outlineOfPoints(points)
  }
  if (solid?.kind === 'revolve' && Array.isArray(solid.section?.outer)) {
    // 对每个截面圆环投影，用旋转后的局部 X、Z 轴求水平包络。
    const rotation = new Euler(...(isVec3(element.rotation) ? element.rotation : [0, 0, 0] as const))
    const u = new Vector3(scale[0], 0, 0).applyEuler(rotation)
    const v = new Vector3(0, scale[1], 0).applyEuler(rotation)
    const w = new Vector3(0, 0, scale[2]).applyEuler(rotation)
    const rx = Math.hypot(u.x, w.x), rz = Math.hypot(u.z, w.z)
    const points = solid.section.outer.filter(isPlanPoint).flatMap(([r, h]) => [-r, r].map((offset): PlanPoint =>
      [x + v.x * h + offset * rx, z + v.z * h + offset * rz]))
    if (points.length) return outlineOfPoints(points)
  }
  if (element.type === 'primitive' && element.shape === 'surface' && Array.isArray(element.controlGrid)) {
    const points = element.controlGrid.flat().filter(isVec3).map(([px, , pz]) => project([px * scale[0], pz * scale[2]]))
    if (points.length >= 4) return outlineOfPoints(points)
  }
  if (element.type === 'solid' && element.kind === 'loft' && Array.isArray(element.sections)) {
    const points = element.sections.flatMap(section => {
      if (!Array.isArray(section?.profile?.outer)) return []
      const [u, v] = isPlanPoint(section.offset) ? section.offset : [0, 0]
      const twist = typeof section.twist === 'number' ? section.twist : 0
      const c = Math.cos(twist), s = Math.sin(twist)
      return section.profile.outer.filter(isPlanPoint).map(([px, pz]: PlanPoint) => project([(px * c + pz * s + u) * scale[0], (-px * s + pz * c + v) * scale[2]]))
    })
    if (points.length >= 3) return outlineOfPoints(points)
  }
  if (!(width > 0 && depth > 0)) return
  return planRectangle([-width / 2, -depth / 2], [width / 2, depth / 2]).map(project)
}

function outlineOfPoints(points: PlanPoint[]): PlanPoint[] {
  const xs = points.map(point => point[0]), zs = points.map(point => point[1])
  return planRectangle([Math.min(...xs), Math.min(...zs)], [Math.max(...xs), Math.max(...zs)])
}

export function createPlanWall(id: string, start: PlanPoint, end: PlanPoint, baseY: number, height: number, thickness: number): GeometryElement {
  return { id, type: 'wall', from: [start[0], baseY, start[1]], to: [end[0], baseY + height, end[1]], thickness }
}

export function createPlanOpening(
  blueprint: Blueprint,
  kind: 'door' | 'window',
  wallId: string,
  point: PlanPoint,
  options: { id?: string; height?: number; width?: number; openingHeight?: number; baseY?: number } = {},
): AddComponentOperation {
  const draft = createBlockPlacement(
    { kind: 'component', label: kind === 'door' ? '门' : '窗', type: kind, id: options.id || 'plan_opening_preview' },
    resolveSceneDesign(blueprint).blueprint, [point[0], options.height ?? 0, point[1]], wallId,
    { useDefaultHeight: options.height === undefined, width: options.width, height: options.openingHeight, levelBase: options.baseY },
  )
  return draft.operations[0] as AddComponentOperation
}

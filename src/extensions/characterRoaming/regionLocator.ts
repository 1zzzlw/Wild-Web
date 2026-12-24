import { Box3, Vector3, type Matrix4 } from 'three'
import type { Blueprint } from '../../types/blueprint'

/** 房间和室外区域使用同一结构，坐标相对于所属来源。 */
export interface RegionDefinition {
  /** 来源内唯一的区域键。 */
  key: string
  /** 展示文字；空字符串表示进入该区域时隐藏提示（如未命名房间）。 */
  label: string
  polygon?: [number, number][]
  bounds?: { minX: number; maxX: number; minZ: number; maxZ: number }
  minY?: number
  maxY?: number
  /** 优先级高者优先；同优先级时面积小者优先（更具体的区域覆盖大区域）。 */
  priority?: number
}

export interface RegionMatch {
  readonly key: string
  readonly label: string
}

interface CompiledRegion extends RegionMatch {
  polygon?: [number, number][]
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  minY: number
  maxY: number
  priority: number
  area: number
}

interface RegionSource {
  regions: CompiledRegion[]
  localFromWorld?: Matrix4
  worldBounds?: Box3
}

// 脚底相对房间楼面的允许高度差：向下覆盖台阶误差，向上覆盖跳跃高度（约 1m）。
const ROOM_FLOOR_TOLERANCE_BELOW = 0.4
const ROOM_FLOOR_TOLERANCE_ABOVE = 1.2
const ROOM_PRIORITY = 10

function pointInPolygon(x: number, z: number, polygon: [number, number][]) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, zi] = polygon[i]
    const [xj, zj] = polygon[j]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

function compileRegions(sourceId: string, regions: readonly RegionDefinition[], areaScale: number): CompiledRegion[] {
  const compiled: CompiledRegion[] = []
  for (const region of regions) {
    const polygon = region.polygon?.map(([x, z]): [number, number] => [x, z])
    let minX: number
    let maxX: number
    let minZ: number
    let maxZ: number
    let area: number
    if (polygon) {
      if (polygon.length < 3) continue
      minX = Infinity
      maxX = -Infinity
      minZ = Infinity
      maxZ = -Infinity
      let signedArea = 0
      const [originX, originZ] = polygon[0]!
      let [lastX, lastZ] = polygon[polygon.length - 1]!
      for (const [x, z] of polygon) {
        minX = Math.min(minX, x)
        maxX = Math.max(maxX, x)
        minZ = Math.min(minZ, z)
        maxZ = Math.max(maxZ, z)
        signedArea += (lastX - originX) * (z - originZ) - (x - originX) * (lastZ - originZ)
        lastX = x
        lastZ = z
      }
      area = Math.abs(signedArea) / 2
    } else if (region.bounds) {
      const bounds = region.bounds
      minX = bounds.minX
      maxX = bounds.maxX
      minZ = bounds.minZ
      maxZ = bounds.maxZ
      area = (maxX - minX) * (maxZ - minZ)
    } else {
      continue
    }
    const minY = region.minY ?? -Infinity
    const maxY = region.maxY ?? Infinity
    if (![minX, maxX, minZ, maxZ, area].every(Number.isFinite)
      || minX >= maxX || minZ >= maxZ || area <= 0 || !(minY <= maxY)) continue
    compiled.push({
      key: JSON.stringify([sourceId, region.key]),
      label: region.label,
      polygon,
      minX, maxX, minZ, maxZ, minY, maxY,
      priority: region.priority ?? 0,
      area: area * areaScale,
    })
  }
  return compiled
}

/** 已加载区域的索引。按建筑实例或场景区块注册，可单独更新和卸载。 */
export class RegionLocator {
  private readonly sources = new Map<string, RegionSource>()
  private readonly worldPoint = new Vector3()
  private readonly localPoint = new Vector3()
  private sourceRevision = 0

  get revision() { return this.sourceRevision }

  /** worldFromLocal 省略时，区域坐标即世界坐标。 */
  setSource(sourceId: string, regions: readonly RegionDefinition[], worldFromLocal?: Matrix4): void {
    if (worldFromLocal && (!worldFromLocal.elements.every(Number.isFinite) || worldFromLocal.determinant() === 0)) {
      this.removeSource(sourceId)
      return
    }
    const areaScale = worldFromLocal
      ? new Vector3().setFromMatrixColumn(worldFromLocal, 0)
        .cross(new Vector3().setFromMatrixColumn(worldFromLocal, 2)).length()
      : 1
    const compiled = compileRegions(sourceId, regions, areaScale)
    if (!compiled.length) {
      this.removeSource(sourceId)
      return
    }

    const bounds = new Box3()
    for (const region of compiled) {
      bounds.min.min(this.localPoint.set(region.minX, region.minY, region.minZ))
      bounds.max.max(this.localPoint.set(region.maxX, region.maxY, region.maxZ))
    }
    // 无高度限制的区域无法直接变换出有限 AABB，仍可在局部坐标中准确判断。
    let worldBounds: Box3 | undefined = bounds
    if (worldFromLocal) {
      worldBounds = Number.isFinite(bounds.min.y) && Number.isFinite(bounds.max.y)
        ? bounds.applyMatrix4(worldFromLocal)
        : undefined
    }
    this.sources.set(sourceId, { regions: compiled, localFromWorld: worldFromLocal?.clone().invert(), worldBounds })
    this.sourceRevision++
  }

  removeSource(sourceId: string): void {
    if (this.sources.delete(sourceId)) this.sourceRevision++
  }

  locate(x: number, y: number, z: number): RegionMatch | null {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    const worldPoint = this.worldPoint.set(x, y, z)
    let best: CompiledRegion | null = null
    for (const source of this.sources.values()) {
      if (source.worldBounds && !source.worldBounds.containsPoint(worldPoint)) continue
      const point = source.localFromWorld
        ? this.localPoint.copy(worldPoint).applyMatrix4(source.localFromWorld)
        : worldPoint
      for (const region of source.regions) {
        if (point.x < region.minX || point.x > region.maxX || point.z < region.minZ || point.z > region.maxZ) continue
        if (point.y < region.minY || point.y > region.maxY) continue
        if (region.polygon && !pointInPolygon(point.x, point.z, region.polygon)) continue
        if (!best || region.priority > best.priority
          || (region.priority === best.priority && region.area < best.area)) best = region
      }
    }
    return best
  }
}

/**
 * 把蓝图 rooms 转成区域定义。
 * 入参为 resolveSceneDesign 求解后的蓝图，房间多边形和楼板仍在蓝图坐标系中。
 */
export function createRoomRegions(
  blueprint: Blueprint | null | undefined,
): RegionDefinition[] {
  const rooms = blueprint?.geometry?.rooms
  if (!blueprint || !rooms?.length) return []
  const floors = new Map<string, number>()
  for (const element of blueprint.geometry.elements ?? []) {
    if (element.type !== 'floor') continue
    const from = element.from
    const thickness = element.thickness
    if (!Array.isArray(from) || typeof from[1] !== 'number' || typeof thickness !== 'number') continue
    floors.set(element.id, from[1] + thickness)
  }
  const regions: RegionDefinition[] = []
  for (const room of rooms) {
    const floorY = floors.get(room.floor)
    if (floorY === undefined || room.polygon.length < 3) continue
    regions.push({
      key: `room:${room.id}`,
      label: typeof room.name === 'string' ? room.name.trim() : '',
      polygon: room.polygon,
      minY: floorY - ROOM_FLOOR_TOLERANCE_BELOW,
      maxY: floorY + ROOM_FLOOR_TOLERANCE_ABOVE,
      priority: ROOM_PRIORITY,
    })
  }
  return regions
}

/** 将蓝图区域及房间一起注册到其所属实例。 */
export function createBlueprintRegions(blueprint: Blueprint | null | undefined): RegionDefinition[] {
  const areas = (blueprint?.geometry?.regions ?? []).map((region): RegionDefinition => ({
    key: `region:${region.id}`,
    label: typeof region.name === 'string' ? region.name.trim() : '',
    polygon: region.polygon,
    minY: region.minY,
    maxY: region.maxY,
  }))
  return [...areas, ...createRoomRegions(blueprint)]
}

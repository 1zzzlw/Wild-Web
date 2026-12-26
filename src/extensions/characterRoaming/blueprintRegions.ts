import type { Blueprint } from '../../types/blueprint'
import type { RegionDefinition } from './regionLocator'

// 覆盖台阶误差和跳跃高度，避免同一房间在人物短暂离地时丢失命中。
const ROOM_FLOOR_TOLERANCE_BELOW = 0.4
const ROOM_FLOOR_TOLERANCE_ABOVE = 1.2
const ROOM_PRIORITY = 10

function createRoomRegions(blueprint: Blueprint | null | undefined): RegionDefinition[] {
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

/** 从已求解的蓝图读取局部区域，实例变换由 RegionLocator 注册时传入。 */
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

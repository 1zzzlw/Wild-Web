import type { Blueprint, GeometryElement, MaterialDef } from '../types/blueprint'
import type { Vec3, WallParams } from 'wild-core/types'
import { Euler, Quaternion, Vector3 } from 'three'
import { SURFACE_MATERIAL_PRESETS } from './surfaceMaterialPresets'
import { projectWallFace } from './wallFacePlacement'

const mirrorPreset = SURFACE_MATERIAL_PRESETS.find(preset => preset.id === 'mirror_front')!.material

function upgradeMirror(
  itemId: string, parts: GeometryElement[], materials: Record<string, MaterialDef>, legacyName: string,
): boolean {
  if (itemId !== 'mirror_rect' && itemId !== 'mirror_round') return false
  const round = itemId === 'mirror_round'
  const glass = parts.find(part => part.type === 'primitive' && part.shape === (round ? 'cylinder' : 'box')
    && typeof part.material === 'string'
    && (part.material === legacyName || part.material.startsWith(`${legacyName}_`))
    && materials[part.material]?.materialClass === 'glass')
  if (typeof glass?.material !== 'string') return false
  const newName = `${glass.material}_reflective`
  materials[newName] = { ...mirrorPreset, planarReflection: round ? 'top' : 'front' }
  glass.material = newName
  if (round) {
    for (const part of parts) {
      if (part.shape !== 'cylinder') continue
      const rotation = Array.isArray(part.rotation) ? part.rotation as number[] : [0, 0, 0]
      if (Math.abs(rotation[0]!) < 1e-6 && Math.abs(rotation[2]!) < 1e-6) {
        part.rotation = [Math.PI / 2, 0, -rotation[1]!]
        if (Array.isArray(part.position)) {
          const [x, y, z] = part.position as number[]
          part.position = [x, y! + .267, z]
        }
      }
    }
  }
  return true
}

/** 兼容浏览器从尚未更新物品文件的服务读取的内置镜子。 */
export function upgradeCatalogMirror(itemId: string, parts: GeometryElement[], materials: Record<string, MaterialDef>): void {
  upgradeMirror(itemId, parts, materials, 'glass')
}

/** 已放下的物品保存的是自身的几何和材质副本。仅升级旧内置镜子使用的玻璃副本。 */
export function upgradePlacedCatalogMirrors(blueprint: Blueprint): Blueprint {
  const groups = Object.values(blueprint.editor?.groups || {}).filter(group =>
    group?.kind === 'item' && Array.isArray(group.elements)
    && (group.sourceItemId === 'mirror_rect' || group.sourceItemId === 'mirror_round'))
  if (!groups.length || !blueprint.materials || !Array.isArray(blueprint.geometry?.elements)) return blueprint
  const materials = { ...blueprint.materials }
  const replacements = new Map<string, GeometryElement>()
  const byId = new Map(blueprint.geometry.elements.map(element => [element.id, element]))
  const walls = blueprint.geometry.elements.filter(element => element?.type === 'wall'
    && Array.isArray(element.from) && Array.isArray(element.to)) as unknown as WallParams[]
  for (const group of groups) {
    const itemId = group.sourceItemId!
    const parts = group.elements.flatMap(id => byId.has(id) ? [{ ...byId.get(id)! }] : [])
    const upgraded = upgradeMirror(itemId, parts, materials, `item_${itemId}_glass`)
    const hasReflector = parts.some(part => typeof part.material === 'string' && materials[part.material]?.planarReflection)
    const repaired = hasReflector && repairWallFacing(parts, walls)
    if (upgraded || repaired) {
      repairWallFacing(parts, walls)
      for (const part of parts) replacements.set(part.id, part)
    }
  }
  if (!replacements.size) return blueprint
  return { ...blueprint, materials, geometry: { ...blueprint.geometry,
    elements: blueprint.geometry.elements.map(element => replacements.get(element.id) ?? element) } }
}

/** 旧放置直接使用墙上的命中点。仅在镜框仍贴着墙时恢复正面朝向。 */
function repairWallFacing(parts: GeometryElement[], walls: WallParams[]): boolean {
  const frame = parts.find(part => part.id.endsWith('_frame'))
  const glass = parts.find(part => part.id.endsWith('_glass'))
  if (!Array.isArray(frame?.position) || !Array.isArray(glass?.position)) return false
  const origin = frame.position as Vec3
  const [gx, , gz] = glass.position as Vec3
  const forwardX = gx - origin[0], forwardZ = gz - origin[2]
  const faces = walls.filter(wall => origin[1] >= Math.min(wall.from[1], wall.to[1])
    && origin[1] <= Math.max(wall.from[1], wall.to[1]))
    .map(wall => projectWallFace(wall, origin)).filter(face => face && face.distance < .025)
    .sort((a, b) => a!.distance - b!.distance)
  const face = faces[0]
  if (!face || forwardX * face.nx + forwardZ * face.nz > .015) return false
  const turn = Math.atan2(face.nx, face.nz) - Math.atan2(forwardX, forwardZ)
  const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), turn)
  const center = new Vector3(...origin)
  const mounted = new Vector3(face.cx + .03 * face.nx, origin[1], face.cz + .03 * face.nz)
  for (const part of parts) {
    if (!Array.isArray(part.position)) continue
    part.position = new Vector3(...part.position as Vec3).sub(center).applyQuaternion(yaw).add(mounted).toArray()
    const existing = new Euler(...(Array.isArray(part.rotation) ? part.rotation as Vec3 : [0, 0, 0] as Vec3))
    const rotated = new Euler().setFromQuaternion(new Quaternion().setFromEuler(existing).premultiply(yaw))
    part.rotation = [rotated.x, rotated.y, rotated.z]
  }
  return true
}

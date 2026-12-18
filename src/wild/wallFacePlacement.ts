import type { Vec3, WallParams } from 'wild-core/types'

export function projectWallFace(wall: WallParams, point: Vec3, sidePoint = [point[0], point[2]]) {
  if (!Array.isArray(wall.from) || !Array.isArray(wall.to)) return
  const curves = Array.isArray(wall.curve) ? wall.curve : wall.curve ? [wall.curve] : []
  if (curves.some(curve => curve.type !== 'line')) return
  const [x, , z] = wall.from
  const dx = wall.to[0] - x, dz = wall.to[2] - z
  const length = Math.hypot(dx, dz)
  if (!Number.isFinite(length) || length < 1e-6) return
  const projection = ((point[0] - x) * dx + (point[2] - z) * dz) / length
  const along = Math.max(0, Math.min(length, projection))
  const side = (sidePoint[0]! - x) * dz - (sidePoint[1]! - z) * dx < -1e-6 ? -1 : 1
  const nx = side * dz / length, nz = -side * dx / length
  const halfThickness = (wall.thickness ?? .2) / 2
  const cx = x + along * dx / length + halfThickness * nx
  const cz = z + along * dz / length + halfThickness * nz
  return { cx, cz, nx, nz, along, length, distance: Math.hypot(point[0] - cx, point[2] - cz) }
}

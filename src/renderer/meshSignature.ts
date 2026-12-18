import type { MeshData } from '../types/scene'

const typedArrayHashCache = new WeakMap<Float32Array | Uint32Array, number>()

/** 重建后的几何只读；Worker 和同步渲染入口使用相同的复用规则。 */
export function meshSignature(meshData: MeshData): string {
  if (meshData.renderSignature !== undefined) return meshData.renderSignature
  return [
    meshData.materialRef,
    meshData.visualOnly ? 1 : 0,
    meshData.geometry.length,
    meshData.indices?.length || 0,
    meshData.vertexColors ? 1 : 0,
    hashTypedArray(meshData.geometry),
    meshData.indices ? hashTypedArray(meshData.indices) : 0,
    meshData.normals ? hashTypedArray(meshData.normals) : 0,
    meshData.uvs ? hashTypedArray(meshData.uvs) : 0,
    meshData.vertexColors ? hashTypedArray(meshData.vertexColors) : 0,
    meshData.plantCoverLod?.indexCount ?? 0,
    meshData.plantCoverLod?.leafSize ?? 0,
  ].join(':')
}

function hashTypedArray(array: Float32Array | Uint32Array): number {
  const cached = typedArrayHashCache.get(array)
  if (cached !== undefined) return cached
  let hash = 2166136261
  // 按字节混合。按 32 位字混合会让偶数次浮点符号位差异抵消。
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength)
  for (let index = 0; index < bytes.length; index++) {
    hash ^= bytes[index]!
    hash = Math.imul(hash, 16777619)
  }
  const result = hash >>> 0
  typedArrayHashCache.set(array, result)
  return result
}

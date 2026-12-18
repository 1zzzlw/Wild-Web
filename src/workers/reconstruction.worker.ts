/// <reference lib="webworker" />

import type { Blueprint } from '../types/blueprint'
import { reconstructWildEntity } from '../renderer/wildCoreAdapter'
import { meshSignature } from '../renderer/meshSignature'
import { ElementGeometryCache } from 'wild-core/primitive'
import { createCompileProfiler } from 'wild-core/profiler'
import type { ReconstructionProfile } from '../renderer/performanceSession'

const geometryCache = new ElementGeometryCache()

interface ReconstructionRequest {
  requestId: number
  blueprintJson: string
  profile?: boolean
}

self.addEventListener('message', async (event: MessageEvent<ReconstructionRequest | { type: 'clear-cache' }>) => {
  if ('type' in event.data) {
    geometryCache.clear()
    return
  }
  const { requestId, blueprintJson, profile } = event.data
  try {
    const profiler = profile ? createCompileProfiler() : undefined
    const stopParsing = profiler?.observer.start('parse.validate')
    const blueprint = JSON.parse(blueprintJson) as Blueprint
    stopParsing?.()
    const entity = await reconstructWildEntity(blueprint, geometryCache, profiler?.observer)
    const compile = profiler?.finish(entity)
    // 几何不变的复用键需要逐个扫描顶点；在传输前计算，避免阻塞视口主线程。
    for (const mesh of entity.meshes) mesh.renderSignature = meshSignature(mesh)
    const transfers = collectTransferables(entity)
    const performance: ReconstructionProfile | undefined = compile ? {
      mode: 'worker',
      compile,
      workerInputBytes: new TextEncoder().encode(blueprintJson).byteLength,
      workerOutputBytes: transfers.reduce((total, buffer) => total + buffer.byteLength, 0),
    } : undefined
    self.postMessage({ requestId, entity, performance }, { transfer: transfers })
  } catch (error) {
    self.postMessage({
      requestId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
})

function collectTransferables(entity: Awaited<ReturnType<typeof reconstructWildEntity>>): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>()
  for (const mesh of entity.meshes) {
    for (const array of [mesh.geometry, mesh.indices, mesh.normals, mesh.uvs, mesh.vertexColors]) {
      if (array?.buffer instanceof ArrayBuffer) buffers.add(array.buffer)
    }
  }
  return [...buffers]
}

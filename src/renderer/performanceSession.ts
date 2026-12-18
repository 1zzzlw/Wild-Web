import { shallowReactive, shallowRef, toRaw } from 'vue'
import type { CompileProfile } from 'wild-core/profiler'
import type { ReconstructedEntity } from '../types/scene'

export type PerformanceSession = object
export const performanceSession = shallowRef<PerformanceSession | null>(null)

export interface ReconstructionProfile {
  mode: 'worker' | 'main' | 'cache'
  compile?: CompileProfile
  workerInputBytes?: number
  workerOutputBytes?: number
}

export interface AssemblyProfile {
  durationMs: number
  batches: number
  materials: number
}

export interface BlueprintTransfer {
  source: 'file' | 'http' | 'revalidated' | 'browser-cache'
  rawBytes: number | null
  encodedBytes: number | null
  transferBytes: number | null
  encoding: string | null
}

const reconstructionProfiles = shallowReactive(new WeakMap<ReconstructedEntity, {
  session: PerformanceSession
  reconstruction?: ReconstructionProfile
  assembly?: AssemblyProfile
}>())
const blueprintTransfers = new WeakMap<object, { session: PerformanceSession; transfer: BlueprintTransfer }>()

export function recordReconstruction(entity: ReconstructedEntity, session: PerformanceSession, reconstruction: ReconstructionProfile) {
  if (session !== performanceSession.value) return
  const assembly = getScenePerformance(entity)?.assembly
  reconstructionProfiles.set(entity, { session, reconstruction, assembly })
}

export function recordAssembly(entity: ReconstructedEntity, session: PerformanceSession, assembly: AssemblyProfile) {
  if (session !== performanceSession.value) return
  const reconstruction = getScenePerformance(entity)?.reconstruction
  reconstructionProfiles.set(entity, { session, reconstruction, assembly })
}

export function getScenePerformance(entity: ReconstructedEntity | null) {
  if (!entity || !performanceSession.value) return
  const profile = reconstructionProfiles.get(toRaw(entity))
  if (profile?.session === performanceSession.value) return profile
}

export function recordBlueprintTransfer(blueprint: object, session: PerformanceSession, transfer: BlueprintTransfer) {
  if (session === performanceSession.value) blueprintTransfers.set(toRaw(blueprint), { session, transfer })
}

export function getBlueprintTransfer(blueprint: object) {
  if (!performanceSession.value) return
  const profile = blueprintTransfers.get(toRaw(blueprint))
  if (profile?.session === performanceSession.value) return profile.transfer
}

export function readHttpTransfer(
  url: string, status: number, headers: Record<string, unknown>, startedAt: number,
): BlueprintTransfer {
  const target = new URL(url, location.href)
  const entries = performance.getEntriesByName(target.href, 'resource') as PerformanceResourceTiming[]
  const timing = entries.find(entry => entry.initiatorType === 'fetch' && entry.startTime >= startedAt)
  const revalidated = status === 304
  const length = headers['content-length']
  const contentLength = typeof length === 'string' && /^\d+$/.test(length) ? Number(length) : null
  const declaredEncoding = headers['content-encoding']
  const encoding = typeof declaredEncoding === 'string' ? declaredEncoding
    : target.origin === location.origin ? 'identity' : null
  const browserCache = timing?.transferSize === 0 && timing.encodedBodySize > 0
  return {
    source: revalidated ? 'revalidated' : browserCache ? 'browser-cache' : 'http',
    rawBytes: (timing?.decodedBodySize || null) ?? (!revalidated && encoding === 'identity' ? contentLength : null),
    encodedBytes: revalidated ? 0 : (timing?.encodedBodySize || null) ?? contentLength,
    transferBytes: timing && (timing.transferSize > 0 || browserCache) ? timing.transferSize : null,
    encoding: revalidated ? null : encoding,
  }
}

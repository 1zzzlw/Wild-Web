import type { Texture } from 'three'

export type TextureLoadState = 'loading' | 'loaded' | 'error'

export interface TextureLoadRecord {
  uri: string
  channel: string
  state: TextureLoadState
  detail?: string
  updatedAt: number
}

type Listener = (records: TextureLoadRecord[]) => void

const records = new Map<string, TextureLoadRecord>()
const listeners = new Set<Listener>()
const pendingTextures = new WeakMap<Texture, Promise<void>>()

/** 跟踪实际的 Texture 实例，覆盖 URL、内嵌图片和 KTX2 占位纹理。 */
export function trackTextureLoad(texture: Texture, settled: Promise<void>): void {
  pendingTextures.set(texture, settled)
  void settled.then(() => { pendingTextures.delete(texture) })
}

export async function waitForTextureLoads(textures: Iterable<Texture>, timeoutMs: number): Promise<void> {
  const pending = [...new Set(textures)].flatMap(texture => {
    const settled = pendingTextures.get(texture)
    return settled ? [settled] : []
  })
  if (!pending.length) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.all(pending),
      new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export function recordTextureLoad(
  uri: string,
  channel: string,
  state: TextureLoadState,
  detail?: string,
): void {
  records.set(`${channel}:${uri}`, { uri, channel, state, detail, updatedAt: Date.now() })
  const snapshot = getTextureLoadRecords()
  for (const listener of listeners) listener(snapshot)
}

export function getTextureLoadRecords(): TextureLoadRecord[] {
  return [...records.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

export function subscribeTextureLoads(listener: Listener): () => void {
  listeners.add(listener)
  listener(getTextureLoadRecords())
  return () => listeners.delete(listener)
}

export function clearTextureLoadRecords(): void {
  records.clear()
  for (const listener of listeners) listener([])
}

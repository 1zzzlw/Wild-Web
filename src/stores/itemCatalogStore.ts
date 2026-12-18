import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import type { Blueprint } from '../types/blueprint'
import { http } from '../services/http'
import type { Vec3 } from 'wild-core/types'
import type { CatalogItemMount, ItemPlacementAsset } from '../wild/blockPlacement'
import { upgradeCatalogMirror } from '../wild/catalogMirrorCompatibility'
import { expandItemParts } from '../wild/itemAssetParts'

/** 目录条目。字段与后端 `/api/item-catalog` 返回一致。 */
export interface CatalogEntry {
  id: string
  name: string
  category: string
  tags: string[]
  /** [宽, 高, 深]，米。来自生成时的几何实测。 */
  footprint: Vec3
  parts: number
  file: string
  source?: 'builtin' | 'imported'
  needsReview?: boolean
  issues?: string[]
  mount?: CatalogItemMount
}

export type CatalogAsset = ItemPlacementAsset

/**
 * 物品目录。
 *
 * 物品是数据不是引擎能力：这里拿到的 `parts` 就是一组 primitive/solid，
 * 放置时直接写进 `geometry.elements`，不经过任何构件注册表。
 */
export const useItemCatalogStore = defineStore('itemCatalog', () => {
  const items = ref<CatalogEntry[]>([])
  const pendingList = shallowRef<Promise<void>>()
  const loading = computed(() => !!pendingList.value)
  const error = ref('')
  const loaded = ref(false)
  const assetCache = new Map<string, Promise<CatalogAsset>>()

  async function load(force = false) {
    if (pendingList.value) {
      await pendingList.value
      if (!force) return
    }
    if (loaded.value && !force) return
    if (force) assetCache.clear()
    pendingList.value = readList()
    await pendingList.value
    pendingList.value = undefined
  }

  async function readList() {
    error.value = ''
    try {
      const { data: payload } = await http.get<{ items: CatalogEntry[] }>('/api/item-catalog')
      items.value = Array.isArray(payload.items) ? payload.items : []
      loaded.value = true
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : '物品库加载失败'
      loaded.value = false
      items.value = []
    }
  }

  async function assetOf(itemId: string): Promise<CatalogAsset> {
    const cached = assetCache.get(itemId)
    if (cached) return cached
    // 同一物品的预览与点击摆放共用读取任务，失败后允许重试。
    const pending = readAsset(itemId)
    assetCache.set(itemId, pending)
    try {
      return await pending
    } catch (error) {
      if (assetCache.get(itemId) === pending) assetCache.delete(itemId)
      throw error
    }
  }

  async function readAsset(itemId: string): Promise<CatalogAsset> {
    const { data: blueprint } = await http.get<Blueprint>(`/api/item-catalog/${encodeURIComponent(itemId)}`)
    const elements = blueprint?.geometry && expandItemParts(blueprint.geometry)
    if (!Array.isArray(elements) || elements.length === 0) throw new Error(`物品 ${itemId} 没有几何`)
    const entry = items.value.find(item => item.id === itemId)
    const asset: CatalogAsset = {
      itemId,
      parts: elements,
      materials: blueprint?.materials && typeof blueprint.materials === 'object'
        ? blueprint.materials
        : {},
      assets: blueprint?.assets && typeof blueprint.assets === 'object'
        ? blueprint.assets
        : {},
      ...(entry && { mount: entry.mount, footprint: entry.footprint }),
    }
    upgradeCatalogMirror(itemId, asset.parts, asset.materials)
    return asset
  }

  async function importFile(file: File): Promise<{ ok: boolean; issues: string[]; name: string }> {
    const form = new FormData()
    form.append('file', file)
    const { data: payload } = await http.post<{ ok: boolean; item?: CatalogEntry }>('/api/item-catalog/import', form)
    await load(true)
    return {
      ok: Boolean(payload.ok),
      issues: Array.isArray(payload.item?.issues) ? payload.item.issues : [],
      name: String(payload.item?.name ?? file.name),
    }
  }

  async function removeImported(itemId: string): Promise<void> {
    await http.delete(`/api/item-catalog/${encodeURIComponent(itemId)}`)
    await load(true)
  }

  const categoryLabels: Record<string, string> = {
    furniture: '家具',
    appliance: '电器',
    kitchen: '厨房',
    bathroom: '卫浴',
    outdoor: '户外',
    lighting: '灯具',
    decor: '陈设',
    imported: '导入',
  }

  return { items, categoryLabels, loading, error, loaded, load, assetOf, importFile, removeImported }
})

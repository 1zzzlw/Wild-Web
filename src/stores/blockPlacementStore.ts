import { defineStore } from 'pinia'
import { shallowRef } from 'vue'
import { generateId } from '../utils/common'
import type { BlockPlacementChoice, BlockPlacementRequest } from '../wild/blockPlacement'
import { useAuthStore } from './authStore'

/** 只保存待放置选择；预览不写入蓝图与撤销历史。 */
type PlacementRequest = BlockPlacementRequest & { roaming?: true }

export const useBlockPlacementStore = defineStore('blockPlacement', () => {
  const request = shallowRef<PlacementRequest | null>(null)
  const pendingItem = shallowRef<{ id: string; roaming?: true } | null>(null)
  const repeat = shallowRef(false)
  function begin(choice: BlockPlacementChoice, roaming?: true) {
    if (!useAuthStore().canEdit) return
    pendingItem.value = null
    const prefix = choice.kind === 'element'
      ? choice.defaults.type || 'element'
      : choice.kind === 'item'
        ? 'item'
        : choice.type
    request.value = { ...choice, id: generateId(prefix), ...(roaming && { roaming }) }
  }
  function cancel() {
    pendingItem.value = null
    request.value = null
  }
  function complete(placed: PlacementRequest) {
    // 异步提交期间可能已经更换工具。每次连续放置也要生成独立 ID 和撤销记录。
    if (request.value !== placed) return
    if ((placed.roaming || repeat.value) && useAuthStore().canEdit) begin(placed, placed.roaming)
    else cancel()
  }
  return { request, pendingItem, repeat, begin, cancel, complete }
})

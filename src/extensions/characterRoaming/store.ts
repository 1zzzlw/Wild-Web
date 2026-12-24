import { defineStore } from 'pinia'
import { ref, shallowRef, watch } from 'vue'
import { useAuthStore } from '../../stores/authStore'
import { useBlockPlacementStore } from '../../stores/blockPlacementStore'
import { useItemCatalogStore } from '../../stores/itemCatalogStore'
import { useSceneStore } from '../../stores/sceneStore'
import type { BlockPlacementChoice } from '../../wild/blockPlacement'
import type { RegionMatch } from './regionLocator'

export type CharacterView = 'first' | 'third'

export type RoamingSlot = { id: string; label: string; image?: string } & (
  { kind: 'item' } | { kind: 'preset'; choice: Exclude<BlockPlacementChoice, { kind: 'item' }> }
)
const SLOT_COUNT = 9

// 临时体验状态；不进入文档、撤销栈或持久化设置。
export const useCharacterRoamingStore = defineStore('characterRoaming', () => {
  const auth = useAuthStore()
  const placement = useBlockPlacementStore()
  const catalog = useItemCatalogStore()
  const scene = useSceneStore()
  const slots = shallowRef<(RoamingSlot | null)[]>(Array.from({ length: SLOT_COUNT }, () => null))
  const slotIndex = ref(0)
  const inventoryOpen = ref(false)
  const active = ref(false)
  const locked = ref(false)
  const flying = ref(false)
  const view = ref<CharacterView>('third')
  const interactionLabel = ref('')
  const region = shallowRef<RegionMatch | null>(null)
  const announcedRegionKeys = new Set<string>()
  const message = ref('')
  const captureNonce = ref(0)

  function start() { message.value = ''; flying.value = false; active.value = true }
  function stop() {
    cancelHeld()
    inventoryOpen.value = false
    active.value = false
    locked.value = false
    flying.value = false
    interactionLabel.value = ''
    region.value = null
    announcedRegionKeys.clear()
  }
  function tryAnnounceRegion(key: string): boolean {
    if (!active.value || announcedRegionKeys.has(key)) return false
    announcedRegionKeys.add(key)
    return true
  }
  function toggleView() { view.value = view.value === 'third' ? 'first' : 'third' }
  function capture() { captureNonce.value += 1 }

  function cancelHeld(): boolean {
    if (!placement.request?.roaming && !placement.pendingItem?.roaming) return false
    placement.cancel()
    return true
  }

  function openInventory() {
    if (!active.value || !auth.canEdit) return
    cancelHeld()
    inventoryOpen.value = true
  }

  function closeInventory() {
    inventoryOpen.value = false
    capture()
    void selectSlot(slotIndex.value)
  }

  function replaceSlot(entry: RoamingSlot | null) {
    if (!inventoryOpen.value || !auth.canEdit) return
    const next = [...slots.value]
    next[slotIndex.value] = entry
    slots.value = next
  }

  async function selectSlot(index: number) {
    if (!active.value || !auth.canEdit || index < 0 || index >= SLOT_COUNT) return
    slotIndex.value = index
    if (inventoryOpen.value) return
    cancelHeld()
    message.value = ''
    const entry = slots.value[index]
    const documentId = scene.document?.id
    if (!entry || !documentId || !scene.canModifyManually) return
    if (entry.kind === 'preset') {
      placement.begin(entry.choice, true)
      return
    }
    const pending = { id: entry.id, roaming: true } as const
    placement.pendingItem = pending
    try {
      const asset = await catalog.assetOf(entry.id)
      if (placement.pendingItem === pending && active.value && !inventoryOpen.value &&
          scene.document?.id === documentId && scene.canModifyManually) {
        placement.begin({ kind: 'item', label: entry.label, asset }, true)
      }
    } catch (error) {
      if (placement.pendingItem === pending) message.value = error instanceof Error ? error.message : '物品读取失败'
    } finally {
      if (placement.pendingItem === pending) placement.pendingItem = null
    }
  }

  function scrollSlots(direction: number) {
    void selectSlot((slotIndex.value + direction + SLOT_COUNT) % SLOT_COUNT)
  }

  watch(() => auth.user?.id, () => {
    stop()
    slots.value = slots.value.map(() => null)
    slotIndex.value = 0
  })

  return {
    active, locked, flying, view, interactionLabel, region, message, captureNonce, slots, slotIndex, inventoryOpen,
    start, stop, tryAnnounceRegion, toggleView, capture, cancelHeld, openInventory, closeInventory, replaceSlot, selectSlot, scrollSlots,
  }
})

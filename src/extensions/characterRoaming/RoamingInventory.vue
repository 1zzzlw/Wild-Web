<template>
  <dialog ref="dialog" class="inventory" aria-label="漫游背包" @cancel.prevent="returnToRoaming"
    @keydown="handleInventoryKey">
    <header class="inventory-header">
      <div>
        <h2>漫游背包</h2>
        <p>先选下方槽位，再点缩略图替换。</p>
      </div>
      <button type="button" class="button" aria-keyshortcuts="E Escape" @click="returnToRoaming">返回漫游</button>
    </header>
    <div v-if="roaming.inventoryOpen" class="inventory-body">
      <div class="inventory-controls">
        <div class="inventory-categories" role="group" aria-label="背包分类">
          <button type="button" class="button" :aria-pressed="section === 'presets'"
            @click="setSection('presets')">组件与形体</button>
          <button type="button" class="button" :aria-pressed="section === 'items'"
            @click="setSection('items')">家具与物品</button>
        </div>
        <input v-model="keyword" type="search" placeholder="搜索名称、关键词" aria-label="搜索背包" />
      </div>
      <div ref="results" class="inventory-results">
        <BuildingCatalog v-if="section === 'items'" :active="roaming.inventoryOpen" :matches="items" pick-for-slot
          @pick="assignItem" />
        <div v-else-if="components.length" class="inventory-grid">
          <button v-for="entry in components" :key="entry.id" type="button" class="inventory-card"
            :data-roaming-preset="entry.id" :title="entry.description"
            @click="roaming.replaceSlot({ kind: 'preset', id: entry.id, label: entry.choice.label, image: entry.image, choice: entry.choice })">
            <img :src="entry.image" alt="" width="84" height="84" loading="lazy" decoding="async" draggable="false" />
            <span>{{ entry.choice.label }}</span>
          </button>
        </div>
        <p v-else class="empty">没有匹配的组件</p>
      </div>
    </div>
    <footer class="inventory-footer">
      <div class="slot-description" role="status">
        <span>第 {{ roaming.slotIndex + 1 }} 格 · {{ selectedLabel }}</span>
        <button class="button" type="button" :disabled="!selected" @click="roaming.replaceSlot(null)">清空此格</button>
      </div>
      <div ref="inventorySlots"></div>
    </footer>
  </dialog>

  <div class="roaming-hotbar" :class="{ 'in-backpack': roaming.inventoryOpen }">
    <Teleport v-if="inventorySlots" :to="inventorySlots" :disabled="!roaming.inventoryOpen">
      <div class="slot-row" role="group" aria-label="快捷物品栏">
        <button v-for="(entry, index) in roaming.slots" :key="index" type="button" class="item-slot"
          :data-roaming-slot="index + 1" :aria-pressed="roaming.slotIndex === index"
          :aria-label="`${index + 1} 号槽位，${entry?.label ?? '空'}`" :title="entry?.label ?? '空槽位'"
          @click="roaming.selectSlot(index)">
          <kbd>{{ index + 1 }}</kbd>
          <img v-if="entry?.image" :src="entry.image" alt="" width="48" height="48" draggable="false" />
          <span v-else-if="entry" class="slot-fallback">{{ entry.label }}</span>
        </button>
      </div>
    </Teleport>
    <div v-if="!roaming.inventoryOpen" class="hotbar-caption">
      <span>{{ placement.pendingItem?.roaming ? '加载物品…' : placement.request?.roaming ? selectedLabel : '空手' }}</span>
      <button type="button" class="inventory-shortcut" aria-label="打开背包" aria-keyshortcuts="E"
        @click="roaming.openInventory()"><kbd>E</kbd> 背包</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import BuildingCatalog from '../../components/panels/BuildingCatalog.vue'
import { useBlockPlacementStore } from '../../stores/blockPlacementStore'
import { useItemCatalogStore, type CatalogEntry } from '../../stores/itemCatalogStore'
import { BUILDING_TOOLS } from '../../wild/buildingTools'
import { getModelingPresets } from '../../wild/modelingPresets'
import { useCharacterRoamingStore } from './store'

const roaming = useCharacterRoamingStore()
const placement = useBlockPlacementStore()
const catalog = useItemCatalogStore()
const dialog = ref<HTMLDialogElement>()
const inventorySlots = ref<HTMLDivElement>()
const results = ref<HTMLDivElement>()
const section = ref<'presets' | 'items'>('items')
const keyword = ref('')
const selected = computed(() => roaming.slots[roaming.slotIndex])
const selectedLabel = computed(() => selected.value?.label ?? '空槽位')
const presets = getModelingPresets(true).map(entry => {
  const directory = Object.hasOwn(BUILDING_TOOLS, entry.id) ? 'previews' : 'presets'
  const image = `${import.meta.env.BASE_URL}building-tools/${directory}/${entry.id}.webp`
  return { ...entry, image }
})
const terms = computed(() => keyword.value.trim().toLowerCase().split(/\s+/))
function matches(...fields: string[]) {
  const text = fields.join(' ').toLowerCase()
  return terms.value.every(term => text.includes(term))
}
const components = computed(() => presets.filter(entry => matches(entry.id, entry.choice.label, entry.description)))
const items = computed(() => catalog.items.filter(item =>
  matches(item.id, item.name, catalog.categoryLabels[item.category] ?? item.category, ...(item.tags ?? []))))

watch(() => roaming.inventoryOpen, open => {
  if (open) dialog.value?.showModal()
  else dialog.value?.close()
}, { flush: 'post' })
watch(keyword, () => results.value?.scrollTo(0, 0))

function setSection(next: typeof section.value) {
  section.value = next
  results.value?.scrollTo(0, 0)
}

function assignItem(item: CatalogEntry, image?: string) {
  roaming.replaceSlot({ kind: 'item', id: item.id, label: item.name, image })
}

function returnToRoaming() {
  dialog.value?.close()
  roaming.closeInventory()
}

function handleInventoryKey(event: KeyboardEvent) {
  if (event.code !== 'KeyE' || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
    event.target instanceof HTMLInputElement) return
  event.preventDefault()
  returnToRoaming()
}
</script>

<style scoped>
.roaming-hotbar {
  position: absolute;
  z-index: 47;
  left: 50%;
  bottom: calc(var(--chrome-gap) + env(safe-area-inset-bottom));
  width: min(512px, calc(100% - 24px));
  transform: translateX(-50%);
  color: var(--studio-text);
  font-size: 12px;
}

.roaming-hotbar.in-backpack {
  display: none;
}

.slot-row {
  display: grid;
  grid-template-columns: repeat(9, minmax(0, 1fr));
  gap: clamp(2px, 1vw, 5px);
  padding: 5px;
  border: 1px solid var(--studio-border);
  border-radius: 12px;
  background: var(--studio-glass-base);
}

.item-slot {
  position: relative;
  display: grid;
  place-items: center;
  min-width: 0;
  aspect-ratio: 1;
  border: 1px solid var(--studio-border);
  border-radius: 7px;
  background: var(--studio-input);
  color: var(--studio-text);
  cursor: pointer;
}

.item-slot[aria-pressed='true'] {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
  background: var(--studio-hover);
}

.item-slot kbd {
  position: absolute;
  top: 3px;
  left: 5px;
  color: var(--studio-muted);
  font: 600 11px/1 monospace;
}

.item-slot img {
  width: 90%;
  height: auto;
  object-fit: contain;
}

.slot-fallback {
  overflow: hidden;
  padding: 13px 2px 2px;
  font-size: 10px;
  max-height: 100%;
}

.hotbar-caption {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}

.hotbar-caption>span,
.inventory-shortcut {
  padding: 4px 8px;
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  color: inherit;
  background: var(--studio-glass-base);
  font: inherit;
}

.inventory-shortcut {
  cursor: pointer;
}

.inventory {
  position: fixed;
  inset: 0;
  width: min(740px, calc(100% - 24px));
  height: min(660px, calc(100dvh - 24px));
  margin: auto;
  padding: 16px;
  border: 1px solid var(--studio-border);
  border-radius: 14px;
  background: var(--studio-glass-base);
  color: var(--studio-text);
  box-shadow: var(--studio-glass-shadow);
  overflow: hidden;
  font-size: 13px;
}

.inventory[open] {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: 12px;
}

.inventory::backdrop {
  background: rgb(10 17 25 / 58%);
}

.inventory-header,
.inventory-controls,
.slot-description {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.inventory-header h2 {
  font-size: 18px;
}

.inventory-header p,
.empty {
  margin-top: 4px;
  color: var(--studio-muted);
}

.inventory-body {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  gap: 10px;
  min-height: 0;
}

.inventory-controls {
  flex-wrap: wrap;
}

.inventory-categories {
  display: flex;
  gap: 6px;
}

.button,
.inventory-controls input {
  min-height: 36px;
  padding: 5px 9px;
  border: 1px solid var(--studio-border);
  border-radius: 7px;
  background: var(--studio-surface);
  color: var(--studio-text);
  font: inherit;
}

.button {
  white-space: nowrap;
  cursor: pointer;
}

.button[aria-pressed='true'] {
  border-color: var(--studio-accent);
  color: var(--studio-accent);
  background: var(--studio-hover);
}

.button:disabled {
  opacity: .55;
  cursor: default;
}

.inventory-controls input {
  flex: 1;
  min-width: 145px;
  font-size: 16px;
}

.inventory-results {
  min-height: 0;
  height: 100%;
  min-width: 0;
  overflow: auto;
  padding: 2px;
  overscroll-behavior: contain;
}

.inventory-grid,
.inventory-results :deep(.item-grid) {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(91px, 100%), 1fr));
  gap: 7px;
}

.inventory-card {
  display: grid;
  justify-items: center;
  align-content: start;
  gap: 3px;
  padding: 5px;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  color: inherit;
  background: var(--studio-surface);
  font: inherit;
  cursor: pointer;
}

.inventory-card img {
  width: min(100%, 84px);
  height: auto;
  aspect-ratio: 1;
  object-fit: contain;
}

.inventory-results :deep(.item-preview) {
  height: 78px;
}

.inventory-results :deep(.item-choice) {
  justify-items: center;
  text-align: center;
}

.inventory-results :deep(.item-meta) {
  display: none;
}

.button:not(:disabled):hover,
.inventory-card:hover,
.item-slot:hover,
.inventory-shortcut:hover {
  border-color: var(--studio-accent-border);
  background: var(--studio-hover);
}

.inventory-footer {
  border-top: 1px solid var(--studio-border);
  padding-top: 8px;
}

.slot-description {
  margin-bottom: 6px;
}

button:focus-visible,
input:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: 2px;
}

@media (max-width: 550px) {
  .inventory {
    padding: 10px;
  }

  .roaming-hotbar {
    bottom: calc(56px + env(safe-area-inset-bottom));
  }

  .item-slot kbd {
    top: 2px;
    left: 3px;
    font-size: 10px;
  }
}
</style>

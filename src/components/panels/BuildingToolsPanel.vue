<template>
  <div ref="panel" class="building-tools" :class="{ enlarged }">
    <div class="tool-header">
      <div class="tool-modes" role="group" aria-label="建模方式">
        <button v-for="section in sections" :key="section.id" type="button" :data-modeling-section="section.id"
          :aria-pressed="current === section.id" @click="switchSection(section.id)">
          <el-icon aria-hidden="true">
            <component :is="section.icon" />
          </el-icon>{{ section.label }}
        </button>
      </div>
      <div class="search-row">
        <label class="tool-search">
          <el-icon aria-hidden="true">
            <Search />
          </el-icon>
          <input v-model="keyword" type="search" placeholder="搜索工具、构件、家具与物品" aria-label="搜索建模工具" spellcheck="false"
            @keydown.enter.stop="chooseResult" @keydown.esc="clearSearch" />
          <span v-if="query" role="status">{{ matchCount }} 项</span>
        </label>
        <button type="button" class="preview-size" aria-label="大图预览" :title="enlarged ? '恢复紧凑预览' : '大图预览'"
          :aria-pressed="enlarged" @click="toggleSize">
          <el-icon aria-hidden="true">
            <ZoomOut v-if="enlarged" />
            <ZoomIn v-else />
          </el-icon>
        </button>
      </div>
      <div v-if="placement.request" class="placement-guide">
        <strong>{{ placement.request.label }}</strong>
        <label><input v-model="placement.repeat" type="checkbox" @keydown.esc.stop="editor.cancelDraft()" />连续摆放</label>
        <button type="button" title="退出摆放 · Esc" @click="editor.cancelDraft()">退出</button>
      </div>
    </div>

    <div class="tool-context">
      <PlanLevelPicker v-if="active && scene.document" class="dock-level-picker"
        :class="{ 'in-plan': editor.view === '2d' }" />
      <button type="button" class="select-tool" data-modeling-tool="select" :aria-pressed="selectedId === 'select'"
        title="退出当前工具并选择对象 · Esc" @click="editor.cancelDraft()">
        <el-icon aria-hidden="true">
          <Pointer />
        </el-icon>选择
      </button>
    </div>

    <div v-if="query || current !== 'items'" class="section-body">
      <p v-if="activeEntry" class="tool-guide" role="status">
        <strong>{{ activeEntry.label }}</strong>{{ activeEntry.description }}
      </p>
      <div v-if="editor.activeTool.walls" class="wall-fields">
        <label>墙高（米）<input v-model.number="editor.wallHeight" type="number" min="0.1" step="0.1" /></label>
        <label>墙厚（米）<input v-model.number="editor.wallThickness" type="number" min="0.02" step="0.01" /></label>
      </div>
      <button v-if="editor.canFinish" class="finish" type="button" @click="editor.finish()">完成{{ editor.activeTool.label
        }}</button>

      <p v-if="query && !matchCount && !catalog.loading && !catalog.error" class="empty">没有匹配的工具或物品，请换个关键词。</p>
      <details v-for="group in filteredGroups" :key="group.title" v-show="query || current === group.section"
        :open="!!query || !group.collapsed || group.entries.some(entry => entry.id === selectedId)"
        class="modeling-group">
        <summary @keydown.enter.stop>{{ group.title }} <span>{{ group.entries.length }}</span></summary>
        <div class="tile-grid">
          <button v-for="entry in group.entries" :key="entry.id" class="tile" type="button"
            :data-modeling-tool="'tool' in entry ? entry.tool : undefined"
            :data-modeling-preset="'choice' in entry ? entry.id : undefined" :disabled="!scene.canModifyManually"
            :title="entry.description" :aria-pressed="selectedId === entry.id" @click="choose(entry)">
            <img :src="assetBase + entry.image" alt="" width="76" height="76" loading="lazy" decoding="async"
              draggable="false" />
            <span>{{ entry.label }}</span>
            <el-icon v-if="selectedId === entry.id" aria-hidden="true">
              <Check />
            </el-icon>
          </button>
        </div>
      </details>
    </div>

    <BuildingCatalog v-if="itemsVisited || query" v-show="showCatalog" :active="active && showCatalog"
      :matches="query ? matchingItems : undefined" :enlarged="enlarged" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { Box, Check, EditPen, House, OfficeBuilding, Pointer, Search, ZoomIn, ZoomOut } from '@element-plus/icons-vue'
import { useBlockPlacementStore } from '../../stores/blockPlacementStore'
import { usePlanEditorStore } from '../../stores/planEditorStore'
import { useSceneStore } from '../../stores/sceneStore'
import { BUILDING_TOOLS, BUILDING_TOOL_GROUPS } from '../../wild/buildingTools'
import { getModelingPresets } from '../../wild/modelingPresets'
import { useItemCatalogStore } from '../../stores/itemCatalogStore'
import BuildingCatalog from './BuildingCatalog.vue'
import PlanLevelPicker from '../viewport/PlanLevelPicker.vue'

defineProps<{ active: boolean }>()
const catalog = useItemCatalogStore()
const enlarged = ref(false)
const editor = usePlanEditorStore()
const scene = useSceneStore()
const placement = useBlockPlacementStore()
const panel = ref<HTMLElement>()
const sections = [
  { id: 'draw', label: '绘制工具', icon: EditPen },
  { id: 'structure', label: '建筑构件', icon: OfficeBuilding },
  { id: 'presets', label: '专业构件与形体', icon: Box },
  { id: 'items', label: '家具与物品', icon: House },
] as const
const current = ref<(typeof sections)[number]['id']>('draw')
const itemsVisited = ref(false)
const assetBase = import.meta.env.BASE_URL
const presets = getModelingPresets().map(({ id, description, choice }) => ({
  id, description, choice, label: choice.label, image: `building-tools/presets/${id}.webp`,
}))
const groups = [
  ...BUILDING_TOOL_GROUPS.map(group => ({
    section: group.section,
    title: group.title,
    collapsed: group.collapsed,
    entries: group.tools.filter(tool => tool !== 'select').map(tool => ({
      tool, id: tool, label: BUILDING_TOOLS[tool].label, description: BUILDING_TOOLS[tool].instruction,
      image: `building-tools/previews/${tool}.webp`,
    })),
  })),
  { section: 'presets' as const, title: '专业构件', collapsed: false, entries: presets.filter(entry => entry.choice.kind === 'component' || entry.id === 'sign') },
  { section: 'presets' as const, title: '基础形体', collapsed: false, entries: presets.filter(entry => entry.choice.kind === 'element' && entry.id !== 'sign') },
]
type Entry = (typeof groups)[number]['entries'][number]
const entries = groups.flatMap<Entry>(group => group.entries)
const keyword = ref('')
const query = computed(() => keyword.value.trim().toLowerCase())
const terms = computed(() => query.value.split(/\s+/))
function matches(...fields: string[]) {
  const text = fields.join(' ').toLowerCase()
  return terms.value.every(term => text.includes(term))
}
const matchingItems = computed(() => query.value ? catalog.items.filter(item =>
  matches(item.id, item.name, catalog.categoryLabels[item.category] ?? item.category, ...(item.tags ?? []),
    item.mount?.surface === 'wall' ? '壁挂' : item.mount?.surface === 'ceiling' ? '吊装' : '自由摆放')
) : [])
const showCatalog = computed(() => query.value
  ? matchingItems.value.length > 0 || catalog.loading || !!catalog.error
  : current.value === 'items')
const filteredGroups = computed(() => {
  if (!query.value) return groups
  return groups.map(group => ({
    ...group,
    entries: group.entries.filter(entry => matches(group.title, entry.label, entry.id, entry.description)),
  })).filter(group => group.entries.length)
})
const matchCount = computed(() => filteredGroups.value.reduce((count, group) => count + group.entries.length, matchingItems.value.length))
const selectedId = computed(() => {
  const request = placement.request
  if (!request) return editor.tool
  if (request.kind === 'item') return
  return presets.find(entry => entry.choice.kind === request.kind && entry.label === request.label)?.id
})
const activeEntry = computed(() => entries.find(entry => entry.id === selectedId.value))

watch(query, value => {
  if (value) void catalog.load()
  panel.value?.parentElement?.scrollTo(0, 0)
})
watch(() => placement.request, request => {
  if (request?.kind === 'item') {
    current.value = 'items'
    itemsVisited.value = true
  }
})
watch(() => editor.tool, tool => {
  if (tool === 'select') return
  const group = BUILDING_TOOL_GROUPS.find(entry => entry.tools.includes(tool))
  if (group) current.value = group.section
})

function switchSection(next: typeof current.value) {
  keyword.value = ''
  panel.value?.parentElement?.scrollTo(0, 0)
  if (current.value === next) return
  editor.cancelDraft()
  current.value = next
  if (next === 'items') itemsVisited.value = true
}

function choose(entry: Entry) {
  if ('tool' in entry) editor.activate(entry.tool)
  else {
    current.value = 'presets'
    placement.begin(entry.choice)
  }
}

async function toggleSize() {
  const dock = panel.value?.parentElement
  const header = panel.value?.querySelector('.tool-header')
  if (!dock || !header || !panel.value) return
  const top = header.getBoundingClientRect().bottom
  const bottom = dock.getBoundingClientRect().bottom
  const cards = panel.value.querySelectorAll<HTMLElement>('.tile, .item-choice')
  const anchor = Array.from(cards).find(card => {
    const rect = card.getBoundingClientRect()
    return rect.top >= top && rect.top < bottom
  })
  enlarged.value = !enlarged.value
  await nextTick()
  anchor?.scrollIntoView({ block: 'nearest' })
}

async function chooseResult(event: KeyboardEvent) {
  if (event.isComposing || !query.value) return
  if (catalog.loading) {
    const search = query.value
    await catalog.load()
    await nextTick()
    if (search !== query.value || document.activeElement !== event.target) return
  }
  const first = panel.value?.querySelector<HTMLButtonElement>('details[open] .tile:not(:disabled), .item-choice:not(:disabled)')
  first?.focus()
  if (matchCount.value === 1) first?.click()
}

function clearSearch(event: KeyboardEvent) {
  if (event.isComposing) return
  if (keyword.value) keyword.value = ''
  else if (!editor.cancelDraft()) return
  event.stopPropagation()
}
</script>

<style scoped>
.building-tools,
.section-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
}

.building-tools {
  --preview-light: radial-gradient(ellipse, color-mix(in srgb, var(--studio-text) 23%, transparent), transparent 76%);
  padding: 12px;
  container-type: inline-size;
}

.tool-header {
  position: sticky;
  top: 0;
  z-index: 2;
  display: grid;
  gap: 7px;
  margin: -6px -4px 0;
  padding: 6px 4px;
  background: var(--studio-glass-base);
  border-radius: 10px;
}

.search-row,
.placement-guide,
.placement-guide label {
  display: flex;
  gap: 6px;
  align-items: center;
}

.placement-guide {
  padding: 4px 6px;
  border-radius: 7px;
  background: var(--studio-hover);
  font-size: 13px;
  color: var(--studio-text);
}

.placement-guide strong {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.placement-guide label {
  cursor: pointer;
  min-height: 32px;
}

.placement-guide input {
  accent-color: var(--studio-accent);
}

.placement-guide button {
  padding: 7px;
  border: 0;
  color: var(--studio-accent);
  background: transparent;
  cursor: pointer;
}

.tool-modes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 4px;
  background: var(--studio-surface);
  border: 1px solid var(--studio-border);
  border-radius: 10px;
}

.preview-size,
.tool-modes button,
.select-tool {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 37px;
  padding: 4px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--studio-muted);
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
}

.preview-size {
  flex: none;
  width: 38px;
  font-size: 19px;
  border-color: var(--studio-border);
  background: var(--studio-surface);
}

.preview-size:hover,
.tool-modes button:hover,
.select-tool:hover {
  color: var(--studio-text);
  background: var(--studio-hover);
}

button[aria-pressed='true'] {
  color: var(--studio-accent);
  background: var(--studio-hover);
  border-color: var(--studio-accent-border);
}

.tool-context {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.select-tool {
  flex: none;
  padding-inline: 9px;
  border-color: var(--studio-border);
}

.tool-search {
  min-width: 0;
  flex: 1;
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 38px;
  padding: 0 10px;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: var(--studio-surface);
  color: var(--studio-muted);
}

.tool-search input {
  flex: 1;
  min-width: 0;
  padding: 8px 0;
  border: 0;
  outline: none;
  background: transparent;
  font-size: 13px;
  color: var(--studio-text);
}

.tool-search input::placeholder {
  color: var(--studio-muted);
  opacity: 1;
}

.tool-search span,
summary span {
  font-size: 12px;
  color: var(--studio-muted);
  font-variant-numeric: tabular-nums;
}

.tool-guide,
.empty {
  margin: 0;
  color: var(--studio-muted);
  font-size: 13px;
  line-height: 1.6;
}

.tool-guide strong {
  margin-right: 8px;
  color: var(--studio-accent);
}

.empty {
  padding: 14px 0;
  text-align: center;
}

.modeling-group {
  border-top: 1px solid var(--studio-border);
}

summary {
  cursor: pointer;
  padding: 9px 2px;
  color: var(--studio-text);
  font-size: 13px;
  font-weight: 650;
}

summary span {
  float: right;
  font-weight: 500;
}

summary::marker,
summary:hover {
  color: var(--studio-accent);
}

.wall-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.wall-fields label {
  display: grid;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  color: var(--studio-muted);
}

.wall-fields input {
  min-width: 0;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-surface);
  color: var(--studio-text);
}

.finish,
.tile {
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: var(--studio-surface);
  color: var(--studio-text);
  cursor: pointer;
}

.finish {
  min-height: 40px;
  font-size: 14px;
  font-weight: 600;
}

.tile-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 84px), 1fr));
  gap: 8px;
}

.tile-grid:has(> .tile:nth-child(4):last-child) {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.tile {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  place-items: center;
  align-content: start;
  gap: 4px;
  padding: 6px 4px;
  font-size: 13px;
  text-wrap: balance;
}

.tile img {
  display: block;
  width: min(100%, 76px);
  height: auto;
  aspect-ratio: 1;
  object-fit: contain;
  background: var(--preview-light);
}

.tile .el-icon {
  position: absolute;
  top: 6px;
  right: 6px;
  color: var(--studio-accent);
}

.tile:not(:disabled):hover,
.finish:hover {
  background: var(--studio-hover);
  border-color: var(--studio-accent-border);
}

.tile[aria-pressed='true'] {
  border-color: var(--studio-accent);
  font-weight: 650;
}

.tile:disabled {
  opacity: .55;
  cursor: not-allowed;
}

button:focus-visible,
summary:focus-visible,
.tool-search:focus-within {
  outline: 2px solid var(--studio-accent);
  outline-offset: 2px;
}

button,
input,
summary {
  scroll-margin-top: 207px;
}

.dock-level-picker.in-plan {
  display: none;
}

@container (max-width: 310px) {
  .dock-level-picker :deep(.add-level span) {
    display: none;
  }
}

@container (max-width: 267px) {

  .tool-modes button,
  .select-tool {
    padding-inline: 3px;
    font-size: 12px;
  }

  .tool-modes .el-icon,
  .select-tool .el-icon {
    display: none;
  }
}

@container (min-width: 302px) {
  .tile-grid:has(> .tile:nth-child(4):last-child) {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

@container (min-width: 540px) {
  .tool-modes {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}

.enlarged .tile-grid,
.enlarged .tile-grid:has(> .tile:nth-child(4):last-child) {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 125px), 1fr));
}

.enlarged .tile img {
  width: min(100%, 156px);
}

@media (max-height: 520px) {
  .tool-header {
    position: static;
  }
}

@media (max-width: 760px) {
  .dock-level-picker.in-plan {
    display: inline-flex;
  }
}

@media (pointer: coarse) {

  .preview-size,
  .tool-modes button,
  .select-tool,
  .finish,
  .tool-search input {
    min-height: 44px;
  }

  summary {
    padding-block: 14px;
  }
}
</style>

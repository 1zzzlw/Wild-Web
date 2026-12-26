<template>
  <div class="building-catalog">
    <div v-if="!matches" class="catalog-actions">
      <select v-model="activeSource" aria-label="物品来源" @change="resetCategory">
        <option v-for="source in sourceOptions" :key="source.key" :value="source.key">{{ source.label }}</option>
      </select>
      <select v-model="activeMount" aria-label="安装面" @change="changeMount">
        <option v-for="option in mountOptions" :key="option.key" :value="option.key">{{ option.label }}</option>
      </select>
      <button type="button" class="action refresh" :disabled="catalog.loading" aria-label="刷新物品目录" title="刷新物品目录"
        @click="catalog.load(true)">
        <el-icon aria-hidden="true">
          <Refresh />
        </el-icon>
      </button>
      <button type="button" class="action" :disabled="importing || !scene.canModifyManually"
        @click="fileInput?.click()">
        {{ importing ? '导入中' : '导入' }}
      </button>
      <input ref="fileInput" type="file" accept=".wild" hidden @change="onImport" />
    </div>
    <div v-if="!matches && categoryList.length" class="categories" role="group" aria-label="物品类型">
      <button v-for="entry in categoryList" :key="entry.key" type="button" class="category-filter"
        :data-item-type="entry.key" :aria-pressed="selectedCategory?.key === entry.key"
        @click="selectCategory(entry.key)">
        <span :key="entry.cover.id" v-imported-preview="entry.cover" class="category-art" aria-hidden="true">
          <img v-if="thumbnailOf(entry.cover)" :src="thumbnailOf(entry.cover)" alt="" width="48" height="48"
            decoding="async" @error="onThumbnailError(entry.cover, $event)" />
          <el-icon v-else>
            <Box />
          </el-icon>
        </span>
        <span>{{ entry.label }}</span>
      </button>
    </div>

    <div v-if="visibleItems.length" class="catalog-heading">
      <h2 aria-live="polite">{{ matches ? '家具与物品' : selectedCategory?.label ?? '全部物品' }} <span>{{ visibleItems.length }}
          件</span></h2>
      <button v-if="!matches && selectedCategory" type="button" class="action" @click="selectCategory('')">查看全部</button>
    </div>
    <div v-if="visibleItems.length" ref="grid" class="item-grid" :class="{ enlarged }" :aria-busy="catalog.loading">
      <article v-for="item in visibleItems" :key="item.id" v-imported-preview="item"
        v-memo="[item, thumbnailOf(item), scene.canModifyManually, pendingId === item.id, selectedId === item.id]"
        class="item-card" :class="{ review: item.needsReview }">
        <button type="button" class="item-choice" :disabled="!scene.canModifyManually" :data-catalog-item="item.id"
          :aria-pressed="selectedId === item.id" :aria-busy="pendingId === item.id" :title="cardTitle(item)"
          @click="placeItem(item)">
          <span class="item-preview" aria-hidden="true">
            <img v-if="thumbnailOf(item)" :src="thumbnailOf(item)" alt="" width="144" height="144" loading="lazy"
              decoding="async" @error="onThumbnailError(item, $event)" />
            <el-icon v-else>
              <Picture />
            </el-icon>
          </span>
          <span class="item-name">{{ item.name }}</span>
          <span class="item-meta">
            {{ pendingId === item.id ? '加载中…' : formatSize(item) }}
            <span v-if="item.mount" class="item-mount">{{ mountLabel(item) }}</span>
            <span v-if="item.needsReview"> · 待检查</span>
          </span>
        </button>
        <button v-if="!pickForSlot && item.source === 'imported'" type="button" class="remove-item"
          :disabled="!scene.canModifyManually" :aria-label="`删除${item.name}`" title="删除导入物品" @click="removeItem(item)">
          <el-icon aria-hidden="true">
            <Close />
          </el-icon>
        </button>
      </article>
    </div>
    <p v-else class="empty" role="status">{{ catalog.loading ? '正在读取物品…' : catalog.error ? `读取失败：${catalog.error}` :
      '没有匹配的物品' }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, type ObjectDirective } from 'vue'
import { Box, Close, Picture, Refresh } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useSceneStore } from '../../stores/sceneStore'
import { useBlockPlacementStore } from '../../stores/blockPlacementStore'
import { usePlanEditorStore } from '../../stores/planEditorStore'
import { useItemCatalogStore, type CatalogEntry } from '../../stores/itemCatalogStore'

const props = defineProps<{ active: boolean; matches?: CatalogEntry[]; enlarged?: boolean; pickForSlot?: boolean }>()
const emit = defineEmits<{ pick: [item: CatalogEntry, image: string | undefined] }>()
const scene = useSceneStore()
const placement = useBlockPlacementStore()
const pendingId = computed(() => placement.pendingItem?.id)
const selectedId = computed(() => placement.request?.kind === 'item' ? placement.request.asset.itemId : undefined)
const editor = usePlanEditorStore()
const catalog = useItemCatalogStore()
const assetBase = import.meta.env.BASE_URL

const activeCategory = ref('')
const activeSource = ref<'all' | 'builtin' | 'imported'>('all')
const grid = ref<HTMLElement>()
const fileInput = ref<HTMLInputElement | null>(null)
const importing = ref(false)
// 空字符串表示静态图不可用或重建失败，避免两个入口反复请求同一张坏图。
const generatedThumbnails = ref(new Map<string, string>())
const pendingPreviews = new Map<string, CatalogEntry>()
const previewItems = new Map<Element, CatalogEntry>()
let previewObserver: IntersectionObserver | undefined
let previewRenderer: ReturnType<typeof import('../../renderer/modelThumbnail').createModelThumbnailRenderer> | undefined
let previewQueue = Promise.resolve()

const vImportedPreview: ObjectDirective<HTMLElement, CatalogEntry> = {
  mounted(element, { value: item }) {
    if (item.source !== 'imported' || generatedThumbnails.value.has(item.id)) return
    previewItems.set(element, item)
    previewObserver ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        const visibleItem = previewItems.get(entry.target)
        if (!entry.isIntersecting || !visibleItem) continue
        previewObserver?.unobserve(entry.target)
        queuePreview(visibleItem)
      }
    }, { rootMargin: '100px' })
    previewObserver.observe(element)
  },
  unmounted(element) {
    previewObserver?.unobserve(element)
    previewItems.delete(element)
  },
}

const sourceOptions = [
  { key: 'all', label: '全部来源' },
  { key: 'builtin', label: '内置' },
  { key: 'imported', label: '我的导入' },
] as const
const mountOptions = [
  { key: 'all', label: '全部安装面' },
  { key: 'free', label: '自由摆放' },
  { key: 'wall', label: '壁挂' },
  { key: 'ceiling', label: '吊装' },
] as const
const activeMount = ref<(typeof mountOptions)[number]['key']>('all')
const furnitureTypes = [
  { key: 'bed', label: '床', cover: 'oak_platform_bed', tags: ['床', 'bed', '上下铺', 'bunk'] },
  { key: 'chair', label: '椅凳', cover: 'bentwood_chair', tags: ['椅子', 'chair', '休闲椅', '扶手椅', '长凳', '凳子', 'stool', 'bench'] },
  { key: 'sofa', label: '沙发', cover: 'linen_sectional_sofa', tags: ['沙发', 'sofa'] },
  { key: 'table', label: '桌几', cover: 'travertine_dining_table', tags: ['餐桌', '茶几', '边几', '办公桌', '书桌', '台球桌', 'table', 'desk'] },
  { key: 'storage', label: '柜架', cover: 'closet', tags: ['书架', '格子柜', '隔板', '衣柜', '衣架', '斗柜', '电视柜', 'bookshelf', 'cabinet', 'shelf', 'wardrobe'] },
]
const typeOptions = [
  ...furnitureTypes,
  { key: 'kitchen', label: catalog.categoryLabels.kitchen, cover: 'kitchen_cabinet' },
  { key: 'bathroom', label: catalog.categoryLabels.bathroom, cover: 'toilet' },
  { key: 'appliance', label: catalog.categoryLabels.appliance, cover: 'fridge' },
  { key: 'lighting', label: catalog.categoryLabels.lighting, cover: 'opal_globe_table_lamp' },
  { key: 'decor', label: catalog.categoryLabels.decor, cover: 'plant_large' },
  { key: 'outdoor', label: catalog.categoryLabels.outdoor, cover: 'patio_umbrella' },
  { key: 'furniture', label: '其他家具', cover: 'fireplace' },
  { key: 'imported', label: '未分类', cover: '' },
]
const sourceItems = computed(() => catalog.items.filter(item => (
  activeSource.value === 'all' || (item.source ?? 'builtin') === activeSource.value
) && (
    activeMount.value === 'all' || (item.mount?.surface ?? 'free') === activeMount.value
  )))
const categoryList = computed(() => {
  const groups = new Map<string, CatalogEntry[]>()
  for (const item of sourceItems.value) {
    const key = itemType(item)
    const items = groups.get(key)
    if (items) items.push(item)
    else groups.set(key, [item])
  }
  return typeOptions.flatMap(option => {
    const items = groups.get(option.key)
    if (!items) return []
    const cover = items.find(item => item.id === option.cover) ?? items.find(item => item.source !== 'imported') ?? items[0]!
    return [{ key: option.key, label: option.label ?? option.key, items, cover }]
  })
})
const selectedCategory = computed(() => categoryList.value.find(entry => entry.key === activeCategory.value))
const visibleItems = computed(() => {
  if (props.matches) return props.matches
  const category = selectedCategory.value
  return category?.cover ? [category.cover, ...category.items.filter(item => item !== category.cover)]
    : category?.items ?? sourceItems.value
})

watch(() => props.active, active => {
  if (active) void catalog.load()
  else if (!props.pickForSlot) cancelItemRead()
}, { immediate: true })
watch([() => props.matches, () => editor.view, () => editor.baseY, () => scene.document?.id], cancelItemRead)
onBeforeUnmount(() => {
  cancelItemRead()
  previewObserver?.disconnect()
  previewItems.clear()
  pendingPreviews.clear()
})

function thumbnailOf(item: CatalogEntry) {
  return generatedThumbnails.value.get(item.id) ?? (item.source === 'imported' ? undefined
    : `${assetBase}building-tools/items/${encodeURIComponent(item.id)}.webp`)
}

function onThumbnailError(item: CatalogEntry, event: Event) {
  if ((event.currentTarget as HTMLImageElement).src.startsWith('data:')) {
    generatedThumbnails.value.set(item.id, '')
  } else queuePreview(item)
}

function queuePreview(item: CatalogEntry) {
  const { id } = item
  if (pendingPreviews.has(id) || generatedThumbnails.value.has(id)) return
  if (item.source !== 'imported') generatedThumbnails.value.set(id, '')
  pendingPreviews.set(id, item)
  // 分类封面和物品卡共用一个任务。删除后即使同 ID 再次导入，旧任务也不能写回。
  const current = () => pendingPreviews.get(id) === item
  previewQueue = previewQueue.then(async () => {
    if (!current()) return
    if (item.source === 'imported' && !Array.from(previewItems.values()).some(entry => entry.id === id)) return
    const asset = await catalog.assetOf(id)
    if (!current()) return
    const { createModelThumbnailRenderer } = await import('../../renderer/modelThumbnail')
    if (!current()) return
    previewRenderer ??= createModelThumbnailRenderer()
    const image = await previewRenderer.render({
      meta: { version: '1.1', type: 'asset', name: item.name }, geometry: { elements: asset.parts },
      materials: asset.materials, assets: asset.assets,
    })
    if (current()) generatedThumbnails.value.set(id, image)
  }).catch(() => {
    if (current()) generatedThumbnails.value.set(id, '')
  }).finally(() => {
    if (current()) pendingPreviews.delete(id)
    if (!pendingPreviews.size) {
      previewRenderer?.dispose()
      previewRenderer = undefined
    }
  })
}

function cancelItemRead() {
  if (!props.pickForSlot && !placement.pendingItem?.roaming) placement.pendingItem = null
}

function itemType(item: CatalogEntry) {
  if (item.category === 'furniture' || item.category === 'imported') {
    const tags = item.tags?.map(tag => tag.trim().toLowerCase()) ?? []
    const type = furnitureTypes.find(entry => entry.tags.some(tag => tags.includes(tag)))
    if (type) return type.key
  }
  return typeOptions.some(option => option.key === item.category) ? item.category : 'imported'
}

async function selectCategory(key: string) {
  cancelItemRead()
  activeCategory.value = activeCategory.value === key ? '' : key
  await nextTick()
  grid.value?.firstElementChild?.scrollIntoView({ block: 'nearest' })
}

function resetCategory() {
  cancelItemRead()
  activeCategory.value = ''
}

function changeMount() {
  cancelItemRead()
  if (!categoryList.value.some(entry => entry.key === activeCategory.value)) activeCategory.value = ''
}

function mountLabel(item: CatalogEntry) {
  return mountOptions.find(option => option.key === item.mount?.surface)?.label
}

function formatSize(item: CatalogEntry) {
  const size = item.footprint
  return size?.length === 3 && size.every(value => Number.isFinite(value) && value > 0)
    ? size.map(value => value.toFixed(2)).join(' × ') + ' m'
    : ''
}

function cardTitle(item: CatalogEntry) {
  const placement = item.mount?.surface === 'wall' ? '点击直墙墙面安装'
    : item.mount?.surface === 'ceiling' ? '在 3D 视图点击水平顶面的下表面' : undefined
  return [item.name, formatSize(item), placement, ...(item.issues ?? []).slice(0, 3)].filter(Boolean).join('\n')
}

async function placeItem(item: CatalogEntry) {
  if (props.pickForSlot) {
    emit('pick', item, thumbnailOf(item))
    return
  }
  const document = scene.document
  if (!document || !scene.canModifyManually || pendingId.value === item.id) return
  editor.activate('select')
  const request = { id: item.id }
  placement.pendingItem = request
  try {
    const asset = await catalog.assetOf(item.id)
    if (props.active && request === placement.pendingItem && scene.document?.id === document.id && scene.canModifyManually && editor.tool === 'select' && !placement.request) {
      placement.begin({ kind: 'item', label: item.name, asset })
    }
  } catch (cause) {
    if (request === placement.pendingItem) ElMessage.error(cause instanceof Error ? cause.message : '物品读取失败')
  } finally {
    if (request === placement.pendingItem) cancelItemRead()
  }
}

async function onImport(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || importing.value) return
  importing.value = true
  try {
    const result = await catalog.importFile(file)
    activeMount.value = 'all'
    activeSource.value = 'imported'
    resetCategory()
    if (result.ok) ElMessage.success(`已导入「${result.name}」`)
    else ElMessage.warning(`「${result.name}」未通过校验：${result.issues[0] || '请检查文件'}`)
  } catch (cause) {
    ElMessage.error(cause instanceof Error ? cause.message : '导入失败')
  } finally {
    importing.value = false
  }
}

async function removeItem(item: CatalogEntry) {
  try {
    await ElMessageBox.confirm(`确定从物品目录删除「${item.name}」？已经放入场景的实例会保留。`, '删除导入物品', {
      type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消',
    })
    await catalog.removeImported(item.id)
    pendingPreviews.delete(item.id)
    generatedThumbnails.value.delete(item.id)
    if (pendingId.value === item.id) cancelItemRead()
    if (selectedId.value === item.id) placement.cancel()
    ElMessage.success(`已删除「${item.name}」`)
  } catch (cause) {
    if (cause !== 'cancel' && cause !== 'close') ElMessage.error(cause instanceof Error ? cause.message : '删除失败')
  }
}
</script>

<style scoped>
.building-catalog {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.empty {
  margin: 0;
  color: var(--studio-muted);
  font-size: 12px;
  line-height: 1.6;
}

.item-choice {
  width: 100%;
  min-width: 0;
  color: var(--studio-text);
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: var(--studio-surface);
  cursor: pointer;
}

.catalog-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.catalog-actions select {
  flex: 1;
  min-width: 90px;
  background: var(--studio-surface);
}

.categories {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(94px, 100%), 1fr));
  gap: 5px;
}

.action,
select,
.category-filter {
  min-height: 34px;
  padding: 3px 6px;
  color: var(--studio-muted);
  background: transparent;
  border: 1px solid var(--studio-border);
  border-radius: 7px;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}

.refresh {
  display: grid;
  place-items: center;
  min-width: 38px;
  font-size: 16px;
}

.category-filter {
  display: flex;
  align-items: center;
  gap: 3px;
  min-height: 43px;
  padding: 3px;
  background: var(--studio-surface);
  color: var(--studio-text);
}

.category-art {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  font-size: 22px;
}

.category-art img {
  display: block;
  width: 36px;
  height: 36px;
  object-fit: contain;
}

.catalog-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 32px;
  padding-top: 7px;
  border-top: 1px solid var(--studio-border);
}

.catalog-heading h2 {
  margin: 0;
  color: var(--studio-text);
  font-size: 14px;
  font-weight: 650;
}

.catalog-heading h2 span {
  margin-left: 4px;
  color: var(--studio-muted);
  font-size: 12px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.item-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(130px, 100%), 1fr));
  gap: 8px;
}

.item-card {
  position: relative;
  min-width: 0;
}

.enlarged {
  grid-template-columns: repeat(auto-fill, minmax(min(235px, 100%), 1fr));
}

.enlarged .item-preview {
  height: clamp(165px, 75cqi, 280px);
}

.enlarged .item-preview img {
  max-width: 320px;
}

.enlarged .item-choice {
  padding: 10px 14px;
}

.enlarged .item-name {
  font-size: 15px;
}

.enlarged .item-meta {
  font-size: 13px;
}

.item-choice {
  display: grid;
  grid-template-rows: auto 1fr auto;
  justify-items: start;
  gap: 2px;
  height: 100%;
  padding: 6px 8px 8px;
  text-align: left;
}

.item-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 108px;
  color: var(--studio-muted);
  font-size: 27px;
}

.item-preview img {
  display: block;
  width: 100%;
  height: 100%;
  max-width: 144px;
  object-fit: contain;
}

.item-preview img,
.category-art img {
  background: var(--preview-light);
}

.item-name {
  font-weight: 600;
  font-size: 13px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.item-meta {
  color: var(--studio-muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.item-mount {
  display: block;
}

.review .item-choice {
  border-style: dashed;
}

.remove-item {
  position: absolute;
  top: 5px;
  right: 5px;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-surface);
  color: var(--studio-muted);
  cursor: pointer;
}

.remove-item:not(:disabled):hover {
  color: var(--studio-danger);
}

button:not(:disabled):hover {
  background: var(--studio-hover);
}

button[aria-pressed='true'] {
  color: var(--studio-accent);
  border-color: var(--studio-accent);
  background: var(--studio-hover);
}

button:disabled {
  opacity: .55;
  cursor: not-allowed;
}

button,
select {
  scroll-margin-top: 205px;
}

button:focus-visible,
select:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: 2px;
}

@container (max-width: 296px) {
  .categories {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }

  .category-filter {
    flex-direction: column;
    justify-content: center;
    gap: 0;
    font-size: 11px;
  }

  .category-art,
  .category-art img {
    width: 32px;
    height: 32px;
  }

  .catalog-actions select {
    min-width: 80px;
    padding-inline: 2px;
  }
}

@media (pointer: coarse) {

  .action,
  select,
  .category-filter {
    min-height: 44px;
  }
}
</style>

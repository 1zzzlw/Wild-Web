<template>
  <div class="inspector">
    <div class="inspector-tabs" role="group" aria-label="材质来源">
      <button v-for="(label, key) in tabs" :key="key" type="button" :aria-pressed="tab === key" @click="tab = key">{{
        label }}</button>
    </div>

    <div v-show="tab === 'scene'" class="inspector-body">
      <div class="search-row">
        <label class="search">
          <el-icon>
            <Search />
          </el-icon>
          <input v-model="query" type="search" placeholder="搜索场景材质" aria-label="搜索场景材质" />
        </label>
        <button class="action filter" type="button" :disabled="!selection.hasSelection" :aria-pressed="onlySelected"
          title="只看已选构件使用的材质" @click="onlySelected = !onlySelected">
          <el-icon>
            <Aim />
          </el-icon>已选用材
        </button>
      </div>
      <div v-if="materials.length" ref="swatches" class="swatch-grid">
        <button v-for="[name, material] in materials" :key="name" type="button" class="swatch"
          :aria-pressed="active === name" :title="name" @click="active = name">
          <i :style="{ backgroundColor: colorHex(material.baseColor) }">
            <el-icon v-if="active === name">
              <Check />
            </el-icon>
          </i>
          <span>{{ name }}</span>
        </button>
      </div>
      <div v-else class="empty">
        <p>{{ emptyHint }}</p>
        <button v-if="onlySelected || query" class="action" type="button" @click="clearFilter">全部材质</button>
        <button v-else class="action primary" type="button" @click="tab = 'builtin'">浏览内置材质</button>
      </div>

      <section v-if="selected && sample" class="editor">
        <div class="overview">
          <MaterialPreview v-if="tab === 'scene' && visible" :name="active" :material="sample"
            :assets="scene.document?.blueprint.assets" :color="colorHex(sample.baseColor)" />
          <div class="summary">
            <h2 :title="active">{{ active }}</h2>
            <p class="note">{{ materialType }} · {{ referenceCount }} 个直接引用</p>
            <button class="quiet-action" type="button" :disabled="!scene.canModifyManually"
              :title="bindings.length ? '复制材质，只替换可匹配的已选构件' : '为当前材质创建独立副本'" @click="duplicate">
              <el-icon>
                <CopyDocument />
              </el-icon>{{ bindings.length ? '复制并应用到已选' : '复制材质' }}
            </button>
          </div>
        </div>
        <button v-if="selection.hasSelection" type="button" class="action primary apply"
          :disabled="!scene.canModifyManually || !bindings.length" @click="applySelected">
          <el-icon>
            <Brush />
          </el-icon>{{ applyLabel }}
        </button>
        <div class="color-row">
          <span>基础颜色</span>
          <input type="color" aria-label="材质基础颜色" :value="colorHex(sample.baseColor)"
            @input="previewColor('baseColor', $event)" @change="commitColor('baseColor', $event)" />
          <input class="hex" aria-label="基础颜色十六进制" maxlength="7" :value="colorHex(sample.baseColor)"
            @change="commitColor('baseColor', $event)" @keydown.enter.prevent="blur" />
        </div>
        <InspectorSlider v-for="field in basic" :key="field.key" :label="field.label" :value="field.value"
          @preview="preview({ [field.key]: $event })" @change="commit({ [field.key]: $event })" />

        <details class="advanced" :key="active">
          <summary>涂层、透射与发光<el-icon>
              <ArrowDown />
            </el-icon></summary>
          <InspectorSlider v-for="field in advanced" :key="field.key" :label="field.label" :value="field.value"
            :min="field.min" :max="field.max" :step="field.step" @preview="preview({ [field.key]: $event })"
            @change="commit({ [field.key]: $event })" />
          <div class="color-row">
            <span>自发光色</span>
            <input type="color" aria-label="自发光色" :value="colorHex(sample.emissive)"
              @input="previewColor('emissive', $event)" @change="commitColor('emissive', $event)" />
            <input class="hex" aria-label="自发光色十六进制" maxlength="7" :value="colorHex(sample.emissive)"
              @change="commitColor('emissive', $event)" @keydown.enter.prevent="blur" />
          </div>
          <InspectorSlider v-if="selected.emissive?.some(channel => channel > 0)" label="发光强度"
            :value="selected.emissiveIntensity ?? 1" :step="0.05" :max="Math.max(5, selected.emissiveIntensity ?? 1)"
            @preview="preview({ emissiveIntensity: $event })" @change="commit({ emissiveIntensity: $event })" />
        </details>
        <p class="note">修改会影响所有引用此材质的构件，可撤销。只改局部时，请先选中构件并复制材质。</p>
      </section>
    </div>

    <div v-show="tab === 'builtin'" class="inspector-body">
      <label class="search">
        <el-icon>
          <Search />
        </el-icon>
        <input v-model="presetQuery" type="search" placeholder="搜索名称、纹理或用途" aria-label="搜索内置材质" />
      </label>
      <p class="note preset-tip">{{ selection.hasSelection ? '点击材质可直接应用到匹配的已选构件。' : '点击材质即可添加到场景并编辑。' }}</p>
      <div class="preset-grid">
        <button v-for="preset in presets" :key="preset.id" type="button" class="preset"
          :disabled="!scene.canModifyManually" :title="preset.description" @click="addPreset(preset)">
          <div class="thumbnail">
            <img v-if="previews[preset.id]" :src="previews[preset.id]" alt="" />
            <i v-else :style="{ background: colorHex(preset.material.baseColor) }"></i>
          </div>
          <span>{{ preset.name }}<el-icon>
              <Plus />
            </el-icon></span>
        </button>
      </div>
      <div v-if="!presets.length" class="empty">
        <p>未找到匹配的内置材质</p>
        <button class="action" type="button" @click="presetQuery = ''">清除搜索</button>
      </div>
    </div>
    <div v-show="tab === 'library'" class="inspector-body">
      <PBRAssetPanel v-if="libraryVisited" />
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { Aim, ArrowDown, Brush, Check, CopyDocument, Plus, Search } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { isWaterMaterial } from 'wild-core/materials'
import { useSceneStore } from '../../stores/sceneStore'
import { useSelectionStore } from '../../stores/selectionStore'
import { useUIStore } from '../../stores/uiStore'
import { createPatch } from '../../wild/scenePatch'
import { createSelectedMaterialBindings } from '../../wild/materialBindings'
import { SURFACE_MATERIAL_PRESETS } from '../../wild/surfaceMaterialPresets'
import { getMaterialThumbnails } from '../../renderer/materialThumbnails'
import type { MaterialDef } from '../../types/blueprint'
import InspectorSlider from './InspectorSlider.vue'
import MaterialPreview from './MaterialPreview.vue'
import PBRAssetPanel from './PBRAssetPanel.vue'

const scene = useSceneStore()
const selection = useSelectionStore()
const ui = useUIStore()
const visible = computed(() => ui.activePanel === 'assets' && ui.panelOpen && !ui.sidebarHidden)
const tabs = { scene: '场景材质', builtin: '内置材质', library: '素材库' }
const tab = ref<keyof typeof tabs>('scene')
const libraryVisited = ref(false)
const query = ref('')
const presetQuery = ref('')
const onlySelected = ref(false)
const active = ref('')
const swatches = ref<HTMLElement>()
const previews = shallowRef<Record<string, string>>({})
const draft = shallowRef<MaterialDef>()
const catalog = computed(() => scene.document?.blueprint.materials ?? {})
const presets = computed(() => {
  const term = presetQuery.value.trim().toLowerCase()
  return SURFACE_MATERIAL_PRESETS.filter(item =>
    [item.name, item.id, item.description, ...item.recommendedRoles].some(text => text.toLowerCase().includes(term)))
})

watch([tab, visible], async ([current, open]) => {
  if (!open) return
  if (current === 'library') libraryVisited.value = true
  if (current !== 'builtin') return
  try {
    previews.value = await getMaterialThumbnails()
  } catch (error) {
    console.warn('内置材质预览生成失败', error)
  }
})

// 仅统计蓝图里直接声明材质的对象，门窗等构件可有多个用材部位。
const usage = computed(() => {
  const byName = new Map<string, Set<string>>()
  const geometry = scene.document?.blueprint.geometry
  if (!geometry) return byName
  for (const item of [...geometry.elements, ...(geometry.components ?? [])]) {
    for (const [key, name] of Object.entries(item)) {
      if (!(key === 'material' || key.endsWith('Material')) || typeof name !== 'string') continue
      if (!byName.has(name)) byName.set(name, new Set())
      byName.get(name)!.add(item.id)
    }
  }
  return byName
})
const materials = computed(() => {
  const term = query.value.trim().toLowerCase()
  return Object.entries(catalog.value).filter(([name]) => {
    if (!name.toLowerCase().includes(term)) return false
    return !onlySelected.value || selection.selectedIds.some(id => usage.value.get(name)?.has(id))
  })
})
const emptyHint = computed(() => {
  if (query.value) return '未找到匹配的场景材质'
  if (onlySelected.value) return '已选构件没有直接引用场景材质'
  return '当前场景还没有材质'
})
const selected = computed(() => catalog.value[active.value])
const sample = computed(() => draft.value ?? selected.value)
const referenceCount = computed(() => usage.value.get(active.value)?.size ?? 0)
const materialType = computed(() => {
  const material = selected.value
  if (!material) return ''
  if (isWaterMaterial(material, active.value)) return '水面'
  if (material.textureSet || material.textures) return '贴图材质'
  if (material.procedural) return '程序化材质'
  return { glass: '玻璃', fabric: '织物', clearcoat: '清漆', standard: '标准材质' }[material.materialClass ?? 'standard']
})
const bindings = computed(() => {
  if (!scene.document || !selected.value || !selection.hasSelection) return []
  return createSelectedMaterialBindings(scene.document.blueprint, selection.selectedIds, active.value)
})
const applyLabel = computed(() => {
  const count = bindings.value.length
  if (!count) return '已选构件与材质不匹配'
  if (count < selection.selectedIds.length) return '应用到 ' + count + ' / ' + selection.selectedIds.length + ' 个构件'
  return '应用到已选的 ' + count + ' 个构件'
})

function clearFilter() {
  query.value = ''
  onlySelected.value = false
}
watch(() => scene.document?.id, () => {
  clearFilter()
  active.value = ''
  tab.value = Object.keys(catalog.value).length ? 'scene' : 'builtin'
}, { immediate: true })
watch(() => selection.hasSelection, hasSelection => {
  if (!hasSelection) onlySelected.value = false
})
watch(materials, list => {
  if (!list.some(([name]) => name === active.value)) active.value = list[0]?.[0] ?? ''
}, { immediate: true })
watch([active, selected], () => { draft.value = undefined })
function revealSwatch() {
  const grid = swatches.value
  const item = grid?.querySelector<HTMLElement>('[aria-pressed=true]')
  if (!grid || !item || !grid.clientHeight) return
  const bottom = item.offsetTop + item.offsetHeight
  if (item.offsetTop < grid.scrollTop) grid.scrollTop = item.offsetTop
  else if (bottom > grid.scrollTop + grid.clientHeight) grid.scrollTop = bottom - grid.clientHeight
}
watch([active, query, onlySelected], revealSwatch, { flush: 'post' })
watch(swatches, (grid, _, onCleanup) => {
  if (!grid) return
  const observer = new ResizeObserver(revealSwatch)
  observer.observe(grid)
  onCleanup(() => observer.disconnect())
})

const transmission = computed(() => {
  const material = selected.value
  if (!material) return 0
  return material.transmission ?? (isWaterMaterial(material, active.value) ? 0.96 : 0)
})
const basic = computed(() => {
  const material = selected.value
  if (!material) return []
  const fields = [
    { key: 'roughness', label: '粗糙度', value: material.roughness ?? (isWaterMaterial(material, active.value) ? 0.06 : 0.8) },
    { key: 'metallic', label: '金属度', value: material.metallic ?? 0 },
    { key: 'albedo', label: '反照率', value: material.albedo ?? 1 },
  ]
  if (!transmission.value) fields.push({ key: 'opacity', label: '不透明度', value: material.opacity ?? 1 })
  return fields
})
const advanced = computed(() => {
  const material = selected.value
  if (!material) return []
  const fields = [
    { key: 'clearcoat', label: '清漆强度', value: material.clearcoat ?? 0, min: 0, max: 1, step: 0.01 },
    { key: 'sheen', label: '织物光泽', value: material.sheen ?? 0, min: 0, max: 1, step: 0.01 },
    { key: 'transmission', label: '透射率', value: transmission.value, min: 0, max: 1, step: 0.01 },
  ]
  if (material.clearcoat) fields.splice(1, 0, {
    key: 'clearcoatRoughness', label: '清漆粗糙度', value: material.clearcoatRoughness ?? 0, min: 0, max: 1, step: 0.01,
  })
  if (transmission.value > 0) fields.push({
    key: 'ior', label: '折射率', value: material.ior ?? (isWaterMaterial(material, active.value) ? 1.333 : 1.5),
    min: 1, max: 2.333, step: 0.001,
  })
  return fields
})

function colorHex(value?: MaterialDef['baseColor']) {
  return '#' + (value ?? [0, 0, 0]).map(channel =>
    Math.round(Math.max(0, Math.min(1, channel)) * 255).toString(16).padStart(2, '0')).join('')
}

function readColor(input: HTMLInputElement): MaterialDef['baseColor'] | undefined {
  const hex = input.value.trim().replace(/^#/, '')
  if (!/^[\da-f]{6}$/i.test(hex)) return
  const rgb = Number.parseInt(hex, 16)
  return [(rgb >> 16) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255]
}

function previewColor(key: 'baseColor' | 'emissive', event: Event) {
  const color = readColor(event.target as HTMLInputElement)
  if (color) preview({ [key]: color })
}

function blur(event: Event) {
  (event.target as HTMLInputElement).blur()
}

function commitColor(key: 'baseColor' | 'emissive', event: Event) {
  const input = event.target as HTMLInputElement
  const color = readColor(input)
  input.value = colorHex(selected.value?.[key])
  if (!color) {
    ElMessage.warning('请填写六位十六进制颜色，例如 #C49A72')
    return
  }
  if (colorHex(color) === input.value) {
    draft.value = undefined
    return
  }
  void commit({ [key]: color })
}

function preview(changes: Partial<MaterialDef>) {
  if (selected.value) draft.value = { ...selected.value, ...changes }
}

async function commit(changes: Partial<MaterialDef>) {
  const doc = scene.document
  const material = selected.value
  if (!doc || !material || !scene.canModifyManually) return
  if (Object.entries(changes).every(([key, value]) => material[key] === value)) {
    draft.value = undefined
    return
  }
  const name = active.value
  const patch = createPatch(doc.revision, [
    { op: 'upsert_material', name, material: { ...material, ...changes } },
  ], 'user', false, '修改材质 ' + name)
  const saved = await scene.applyPatch(patch)
  draft.value = undefined
  if (!saved && doc === scene.document) ElMessage.warning('材质修改未能应用，请重试')
}

async function addPreset(preset: typeof SURFACE_MATERIAL_PRESETS[number]) {
  let name = preset.id
  let suffix = 2
  while (catalog.value[name] && JSON.stringify(catalog.value[name]) !== JSON.stringify(preset.material)) {
    name = preset.id + '_' + suffix++
  }
  await addMaterial(name, preset.material, '添加' + preset.name)
}

async function duplicate() {
  if (!selected.value) return
  let name = active.value + '_copy'
  let suffix = 2
  while (catalog.value[name]) name = active.value + '_copy' + suffix++
  await addMaterial(name, selected.value, '复制材质 ' + active.value)
}

async function addMaterial(name: string, material: MaterialDef, summary: string) {
  const doc = scene.document
  if (!doc || !scene.canModifyManually) return
  const operations = createSelectedMaterialBindings(doc.blueprint, selection.selectedIds, name, material)
  if (!catalog.value[name]) operations.unshift({ op: 'upsert_material', name, material: JSON.parse(JSON.stringify(material)) })
  if (operations.length && !await scene.applyPatch(createPatch(doc.revision, operations, 'user', false, summary))) {
    ElMessage.warning('材质添加失败，请检查场景')
    return
  }
  if (doc !== scene.document) return
  clearFilter()
  active.value = name
  tab.value = 'scene'
}

async function applySelected() {
  const doc = scene.document
  if (!doc || !bindings.value.length || !scene.canModifyManually) return
  const patch = createPatch(doc.revision, bindings.value, 'user', false, '应用材质 ' + active.value)
  if (await scene.applyPatch(patch)) ElMessage.success('材质已应用到选中构件')
}
</script>
<style scoped src="./inspector.css"></style>
<style scoped>
.search-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.search {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--studio-input);
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  padding: 0 10px;
  color: var(--studio-muted);
  flex: 1;
  min-width: 0;
}

.search:focus-within {
  border-color: var(--studio-accent);
}

.inspector .search input {
  min-width: 0;
  width: 100%;
  height: 34px;
  border: none;
  outline: none;
  background: none;
}

.inspector .search input::placeholder {
  color: var(--studio-muted);
}

.inspector .filter {
  flex: none;
  padding-inline: 8px;
}

.inspector .filter[aria-pressed=true] {
  background: var(--studio-hover);
  border-color: var(--studio-accent);
}

.swatch-grid,
.preset-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(66px, 1fr));
  gap: 8px;
}

.swatch-grid {
  position: relative;
  margin: 12px -2px;
  max-height: 142px;
  overflow-y: auto;
  padding: 2px;
}

.inspector .swatch {
  min-width: 0;
  padding: 3px;
  color: var(--studio-muted);
}

.swatch i {
  display: block;
  height: 36px;
  border-radius: 5px;
  border: 1px solid var(--studio-border);
  position: relative;
}

.swatch span {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin: 3px 1px 0;
}

.swatch .el-icon {
  position: absolute;
  top: 4px;
  right: 4px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--studio-surface);
  color: var(--studio-accent);
  border: none;
}

.inspector .swatch:hover,
.inspector .preset:hover {
  border-color: var(--studio-accent-border);
  background: var(--studio-hover);
}

.inspector .swatch[aria-pressed=true] {
  border-color: var(--studio-accent);
  color: var(--studio-accent);
  font-weight: 600;
}

.empty {
  text-align: center;
  padding: 32px 0;
  color: var(--studio-muted);
}

.empty p {
  margin-bottom: 12px;
}

.editor {
  padding-top: 14px;
  border-top: 1px solid var(--studio-border);
}

.overview {
  display: grid;
  grid-template-columns: clamp(86px, 29cqi, 124px) minmax(0, 1fr);
  align-items: center;
  gap: 14px;
  margin-bottom: 12px;
}

.summary {
  min-width: 0;
}

.summary h2 {
  margin-bottom: 4px;
  font-size: 15px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.summary .quiet-action {
  margin-top: 6px;
  padding-left: 0;
}

.color-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
}

.color-row span {
  width: 5em;
}

.color-row input {
  height: 30px;
  background: var(--studio-input);
  border: 1px solid var(--studio-border);
  border-radius: 7px;
}

.color-row input[type=color] {
  flex: 1;
  min-width: 0;
  padding: 2px;
  cursor: pointer;
}

.color-row input[type=color]::-webkit-color-swatch-wrapper {
  padding: 0;
}

.color-row input[type=color]::-webkit-color-swatch {
  border: 0;
  border-radius: 4px;
}

.inspector .hex {
  width: 82px;
  font: 12px ui-monospace, monospace;
  text-align: center;
  text-transform: uppercase;
}

.advanced {
  margin: 8px 0 12px;
  border-block: 1px solid var(--studio-border);
}

.advanced[open] {
  padding-bottom: 10px;
}

.advanced summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 42px;
  cursor: pointer;
  font-weight: 600;
}

.advanced[open] summary .el-icon {
  transform: rotate(180deg);
}

.apply {
  width: 100%;
  margin-bottom: 10px;
}

.preset-tip {
  margin: 10px 0 14px;
}

.preset-grid {
  grid-template-columns: repeat(auto-fill, minmax(113px, 1fr));
  gap: 12px;
}

.inspector .preset {
  padding: 0;
  overflow: hidden;
  background: var(--studio-surface);
  border: 1px solid var(--studio-border);
}

.thumbnail {
  display: grid;
  place-items: center;
  aspect-ratio: 1.5;
  background: linear-gradient(135deg, #c3ccd2, #858c94);
}

.thumbnail img {
  display: block;
  width: 100%;
  height: 100%;
}

.thumbnail i {
  width: 60%;
  height: 64%;
  border-radius: 6px;
}

.preset span {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px;
}

.preset .el-icon {
  color: var(--studio-accent);
}
</style>

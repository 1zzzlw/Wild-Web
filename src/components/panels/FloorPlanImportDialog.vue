<template>
  <el-dialog :model-value="true" title="导入 DXF 平面图" width="min(560px, calc(100vw - 24px))" append-to-body
    :close-on-click-modal="false" :show-close="!committing" :close-on-press-escape="!committing" @close="emit('close')">
    <div class="import-form">
      <label class="field">DXF 文件<input type="file" accept=".dxf" :disabled="committing" @change="readFile" /></label>
      <label class="field">图纸单位
        <select v-model="unit" :disabled="committing">
          <option value="">按文件设置</option>
          <option value="mm">毫米</option>
          <option value="cm">厘米</option>
          <option value="m">米</option>
          <option value="in">英寸</option>
          <option value="ft">英尺</option>
        </select>
      </label>
      <p v-if="problem || recognition?.error" class="import-error" role="alert">{{ problem || recognition?.error }}</p>
      <template v-if="drawing">
        <p role="status">{{ drawing.paths.length }} 条轮廓，{{ drawing.layers.length }} 个图层<span
            v-if="drawing.unsupported">，{{ drawing.unsupported }} 个图元略过</span></p>
        <p v-if="!drawing.unit" class="import-error" role="status">文件未声明单位，请选择实际图纸单位。</p>
        <details v-if="drawing.layers.length > 1">
          <summary>选择图层（{{ layers.length }} / {{ drawing.layers.length }}）</summary>
          <div class="layers" aria-label="导入图层">
            <label v-for="layer in drawing.layers" :key="layer"><input v-model="layers" type="checkbox" :value="layer"
                :disabled="committing" /> {{ layer }}</label>
          </div>
        </details>
        <fieldset :disabled="committing">
          <legend>导入方式</legend>
          <label><input v-model="mode" type="radio" value="underlay" /> 作为底图临摹</label>
          <label><input v-model="mode" type="radio" value="editable" /> 识别并生成户型</label>
        </fieldset>
        <p v-if="mode === 'underlay'">底图用于本次编辑，可在平面视口中切换显示。</p>
        <p v-if="mode === 'editable' && candidate" role="status">将在当前标高新增 {{ candidate.operations.length }} 个构件<span
            v-if="candidate.skipped">，{{ candidate.skipped }} 个候选略过</span>。生成后可在属性面板核对墙高与门窗尺寸。</p>
        <p v-if="mode === 'editable' && candidate && !candidate.operations.length" role="status">可以选择具有墙和门窗的图层，或切换为底图临摹。
        </p>
      </template>
    </div>
    <template #footer>
      <el-button :disabled="committing" @click="emit('close')">取消</el-button>
      <el-button type="primary" :disabled="!canImport" :loading="committing" @click="apply">导入</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { ElDialog, ElMessage } from 'element-plus'
import 'element-plus/es/components/dialog/style/css'
import { usePlanEditorStore } from '../../stores/planEditorStore'
import { useSceneStore } from '../../stores/sceneStore'
import { createDxfImportOperations, parseFloorPlanDxf, type DxfFloorPlan, type DxfUnit } from '../../wild/floorPlanExchange'

const emit = defineEmits<{ close: [] }>()
const scene = useSceneStore()
const editor = usePlanEditorStore()
const documentId = scene.document?.id
const unit = ref<DxfUnit | ''>('')
const mode = ref<'underlay' | 'editable'>('underlay')
const source = shallowRef('')
const drawing = shallowRef<DxfFloorPlan>()
const layers = ref<string[]>([])
const problem = ref('')
const committing = ref(false)
let readRequest = 0

const filtered = computed(() => {
  if (!drawing.value) return
  const allowed = new Set(layers.value)
  return { ...drawing.value, paths: drawing.value.paths.filter(path => allowed.has(path.layer)), layers: layers.value }
})
const recognition = computed(() => {
  if (mode.value !== 'editable' || !filtered.value?.unit || !scene.document) return
  try {
    return { candidate: createDxfImportOperations(filtered.value, scene.document.blueprint, editor.baseY), error: '' }
  } catch (error) {
    return { candidate: undefined, error: error instanceof Error ? error.message : '识别户型失败' }
  }
})
const candidate = computed(() => recognition.value?.candidate)
const canImport = computed(() => scene.canModifyManually && !!filtered.value?.unit && !!filtered.value.paths.length
  && (mode.value === 'underlay' || !!candidate.value?.operations.length))

watch(() => scene.document?.id, currentId => { if (currentId !== documentId) emit('close') })
watch(unit, () => decode(false))

function decode(resetLayers: boolean) {
  if (!source.value) return
  problem.value = ''
  try {
    const next = parseFloorPlanDxf(source.value, unit.value || undefined)
    drawing.value = next
    if (resetLayers) layers.value = next.layers
    if (!next.paths.length) problem.value = '模型空间内没有可显示的平面图元'
  } catch (error) {
    drawing.value = undefined
    problem.value = error instanceof Error ? error.message : '读取 DXF 文件失败'
  }
}

async function readFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  const request = ++readRequest
  source.value = ''
  drawing.value = undefined
  layers.value = []
  problem.value = ''
  if (!file) return
  if (file.size > 10 * 1024 * 1024) {
    problem.value = '请将待导入的平面图精简到 10 MB 以内'
    return
  }
  try {
    const buffer = await file.arrayBuffer()
    if (request !== readRequest) return
    source.value = decodeDrawingText(buffer)
    decode(true)
  } catch {
    if (request === readRequest) problem.value = '无法读取所选文件'
  }
}

function decodeDrawingText(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    const header = new TextDecoder().decode(buffer.slice(0, 32 * 1024))
    const codePage = /\$DWGCODEPAGE\s+3\s+(ANSI_\d+|DOS\d+)/i.exec(header)?.[1]?.toUpperCase()
    const encodings: Record<string, string> = { ANSI_936: 'gbk', ANSI_950: 'big5', ANSI_1252: 'windows-1252' }
    return new TextDecoder(codePage ? encodings[codePage] : undefined).decode(buffer)
  }
}

async function apply() {
  const result = filtered.value
  if (!result || !canImport.value || scene.document?.id !== documentId) return
  if (mode.value === 'underlay') {
    editor.cancelDraft()
    editor.underlay = { paths: result.paths }
    editor.showUnderlay = true
  } else if (candidate.value) {
    committing.value = true
    try {
      editor.cancelDraft()
      if (!await editor.commit(candidate.value.operations, '从 DXF 生成户型')) return
    } finally {
      committing.value = false
    }
  }
  ElMessage.success(mode.value === 'underlay' ? '已载入 CAD 底图' : '已生成可编辑户型')
  emit('close')
}
</script>

<style scoped>
.import-form,
.field {
  display: grid;
  gap: 8px;
}

.import-form {
  gap: 14px;
}

.import-form p {
  margin: 0;
}

.field select,
.field input {
  width: 100%;
  min-width: 0;
  font: inherit;
}

.import-error {
  color: var(--el-color-danger);
}

.layers {
  display: grid;
  gap: 4px;
  max-height: 150px;
  overflow: auto;
  padding: 8px 2px;
}

fieldset {
  display: flex;
  gap: 16px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  padding: 8px;
}
</style>

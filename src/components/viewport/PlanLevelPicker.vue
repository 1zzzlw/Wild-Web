<template>
  <div class="level-picker" role="group" aria-label="楼层工具">
    <ElPopover ref="popover" role="dialog" trigger="click" placement="bottom-start" :width="254" :offset="8"
      :show-arrow="false" :persistent="false" popper-class="plan-level-popover" @before-enter="open = true"
      @after-enter="focusCurrent" @before-leave="open = false">
      <template #reference>
        <button ref="trigger" type="button" class="level-trigger" aria-haspopup="dialog" :aria-expanded="open"
          :aria-label="`切换楼层，当前 ${editor.activeLevel.label}`" title="切换楼层">
          <el-icon aria-hidden="true">
            <OfficeBuilding />
          </el-icon>
          <span>{{ editor.activeLevel.label }}</span>
          <el-icon class="chevron" aria-hidden="true">
            <ArrowDown />
          </el-icon>
        </button>
      </template>
      <section ref="panel" class="level-list" aria-label="切换楼层" @keydown.esc.stop.prevent="closePicker">
        <h2>楼层</h2>
        <button v-for="level in storeys" :key="level.elevation" type="button" class="level-option"
          :aria-current="level.elevation === editor.baseY ? 'true' : undefined" @click="selectLevel(level.elevation)">
          <span>{{ level.label }}</span><el-icon v-if="level.elevation === editor.baseY" aria-hidden="true">
            <Check />
          </el-icon>
        </button>
        <form v-if="auth.canEdit && level" class="level-form" @submit.prevent="changeHeight">
          <label>当前层高（米）
            <input v-model="height" type="number" min="0.001" step="any" required
              :disabled="!scene.canModifyManually" />
          </label>
          <div v-if="height !== level.height" class="level-actions">
            <button type="button" @click="height = level.height">取消</button>
            <button type="submit" class="confirm-level" :disabled="!scene.canModifyManually">修改层高</button>
          </div>
        </form>
        <details v-if="otherElevations.length" class="other-elevations" :open="!editor.activeLevel.storey">
          <summary>其他标高</summary>
          <button v-for="level in otherElevations" :key="level.elevation" type="button" class="level-option"
            :aria-current="level.elevation === editor.baseY ? 'true' : undefined" @click="selectLevel(level.elevation)">
            {{ level.label }}
          </button>
        </details>
        <label v-if="editor.view === '2d' && editor.belowLevel" class="reference-toggle">
          <input v-model="editor.showBelowLevel" type="checkbox" />
          显示下层参考
        </label>
      </section>
    </ElPopover>
    <button v-if="auth.canEdit" type="button" class="add-level" aria-label="新增楼层" title="新增楼层"
      :disabled="!scene.canModifyManually" @click="openAdd">
      <el-icon aria-hidden="true">
        <Plus />
      </el-icon><span>新增楼层</span>
    </button>
    <ElDialog v-model="showAdd" title="新增楼层" width="min(360px, calc(100vw - 28px))" append-to-body destroy-on-close
      :show-close="!saving" :close-on-click-modal="!saving" :close-on-press-escape="!saving"
      @opened="elevationInput?.focus()" @closed="trigger?.focus()">
      <form class="level-form" @submit.prevent="submit">
        <label>楼层标高（米）
          <input ref="elevationInput" v-model="elevation" type="number" step="any" required :disabled="saving"
            :aria-invalid="error ? 'true' : undefined" @input="error = ''" />
        </label>
        <p v-if="error" class="level-error" role="alert">{{ error }}</p>
        <div class="level-actions">
          <button type="button" :disabled="saving" @click="showAdd = false">取消</button>
          <button type="submit" class="confirm-level" :disabled="saving || !scene.canModifyManually">
            {{ saving ? '创建中…' : '创建并切换' }}
          </button>
        </div>
      </form>
    </ElDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowDown, Check, OfficeBuilding, Plus } from '@element-plus/icons-vue'
import { ElDialog, ElPopover } from 'element-plus'
import { useAuthStore } from '../../stores/authStore'
import { usePlanEditorStore } from '../../stores/planEditorStore'
import { useSceneStore } from '../../stores/sceneStore'

const editor = usePlanEditorStore()
const scene = useSceneStore()
const auth = useAuthStore()
const popover = ref<{ hide(): void }>()
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const elevationInput = ref<HTMLInputElement>()
const open = ref(false)
const showAdd = ref(false)
const elevation = ref<number | string>('')
const error = ref('')
const saving = ref(false)
const storeys = computed(() => editor.levels.filter(level => level.storey).reverse())
const otherElevations = computed(() => editor.levels.filter(level => !level.storey).reverse())
const level = computed(() => editor.activeLevel.id ? scene.document?.blueprint.levels?.[editor.activeLevel.id] : undefined)
const height = ref<number | string>('')
watch([open, level], () => { height.value = level.value?.height ?? '' }, { immediate: true })

async function changeHeight() {
  const id = editor.activeLevel.id
  if (!id || !scene.canModifyManually || !level.value || height.value === level.value.height) return
  if (await editor.commit([{ op: 'update_level', id, height: Number(height.value) }], '修改层高')) closePicker()
}

function focusCurrent() {
  if (document.activeElement !== trigger.value) return
  const button = panel.value?.querySelector<HTMLButtonElement>('button[aria-current="true"]')
    ?? panel.value?.querySelector<HTMLButtonElement>('button')
  button?.focus()
}

function closePicker() {
  popover.value?.hide()
  trigger.value?.focus()
}

function selectLevel(next: number) {
  editor.setElevation(next)
  closePicker()
}

function openAdd() {
  popover.value?.hide()
  elevation.value = editor.suggestedElevation
  error.value = ''
  showAdd.value = true
}

async function submit() {
  if (!scene.canModifyManually || saving.value) return
  saving.value = true
  try {
    if (await editor.addLevel(elevation.value === '' ? NaN : Number(elevation.value))) showAdd.value = false
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : '新增楼层失败'
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.level-picker {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  width: fit-content;
  max-width: 100%;
  padding: 3px;
  border: 1px solid var(--studio-border);
  border-radius: 9px;
  background: var(--studio-glass-dense);
}

.level-trigger,
.add-level,
.level-option,
.level-actions button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 36px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-text);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}

.level-trigger {
  min-width: 0;
  text-align: left;
  font-weight: 650;
}

.level-trigger>span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.level-trigger .el-icon,
.add-level .el-icon {
  flex: none;
  font-size: 16px;
}

.level-trigger .chevron {
  font-size: 11px;
  color: var(--studio-muted);
}

.add-level {
  flex: none;
  border-left-color: var(--studio-border);
  color: var(--studio-accent);
}

.level-picker button:not(:disabled):hover,
.level-trigger[aria-expanded='true'],
.level-option:hover,
.level-option[aria-current='true'],
.level-actions button:not(:disabled):hover {
  background: var(--studio-hover);
}

.level-picker button:disabled,
.level-actions button:disabled {
  opacity: .45;
  cursor: not-allowed;
}

button:focus-visible,
summary:focus-visible,
input:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: -2px;
}

:global(.el-popover.el-popper.plan-level-popover) {
  max-width: calc(100vw - 24px);
  max-height: min(440px, calc(100dvh - 130px));
  overflow: auto;
  padding: 10px;
}

.level-list {
  display: grid;
  gap: 4px;
  color: var(--studio-text);
}

.level-list h2 {
  margin: 1px 7px 5px;
  font-size: 14px;
  font-weight: 650;
}

.level-option {
  width: 100%;
  justify-content: space-between;
  font-variant-numeric: tabular-nums;
}

.level-option[aria-current='true'] {
  border-color: var(--studio-accent-border);
  color: var(--studio-accent);
  font-weight: 650;
}

.other-elevations summary {
  cursor: pointer;
  padding: 7px;
  color: var(--studio-muted);
  font-size: 12px;
}

.reference-toggle {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 34px;
  padding: 4px 6px 0;
  margin-top: 3px;
  border-top: 1px solid var(--studio-border);
  font-size: 13px;
  cursor: pointer;
}

.reference-toggle input {
  width: 16px;
  height: 16px;
  accent-color: var(--studio-accent);
}

.level-form,
.level-form label {
  display: grid;
  gap: 9px;
}

.level-form label {
  color: var(--studio-text);
}

.level-form label input {
  padding: 9px 10px;
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-input);
  color: var(--studio-text);
  font: inherit;
}

.level-error {
  margin: 0;
  color: var(--studio-danger);
}

.level-actions {
  display: flex;
  justify-content: flex-end;
  gap: 7px;
  margin-top: 8px;
}

.level-actions button {
  min-height: 38px;
  border-color: var(--studio-border);
}

.level-actions .confirm-level {
  padding-inline: 12px;
  border-color: var(--studio-accent-border);
  background: var(--studio-hover);
  color: var(--studio-accent);
  font-weight: 650;
}
</style>

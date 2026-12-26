<template>
  <div ref="dock" class="viewport-tool-dock" @keydown.esc="dismiss">
    <nav class="viewport-tools" aria-label="视口工具">
      <button class="dock-tool" :class="{ selected: active === 'viewport' }" type="button" aria-label="视口"
        title="相机、环境与光照" :aria-expanded="active === 'viewport'" @click="toggle('viewport')">
        <el-icon>
          <Camera />
        </el-icon>
      </button>
      <button class="dock-tool render-tool" :class="{ selected: active === 'render' }" type="button" aria-label="渲染面板"
        :title="'渲染工具 · ' + (render.stats.fps || '—') + ' FPS'" :aria-expanded="active === 'render'"
        @click="toggle('render')">
        <el-icon>
          <Setting />
        </el-icon><span :class="['fps-number', fpsTier]">{{ render.stats.fps || '—' }}</span>
      </button>
      <button class="dock-tool" :class="{ selected: active === 'section' || render.sectionEnabled }" type="button"
        aria-label="剖切预览" title="剖切预览" :aria-expanded="active === 'section'" @click="toggle('section')">
        <el-icon>
          <Crop />
        </el-icon>
      </button>
      <button class="dock-tool" type="button" :aria-label="'切换视角：' + cameraLabel" :title="'切换视角 · 当前' + cameraLabel"
        @click="render.requestNextCamera()"><el-icon>
          <Aim />
        </el-icon></button>
    </nav>

    <section v-if="active" class="tool-panel" :class="{ 'render-options': active === 'render' }"
      :aria-label="active === 'viewport' ? '视口设置' : active === 'render' ? '渲染快捷工具' : '剖切工具'">
      <header class="tool-panel-heading">
        <strong>{{ active === 'viewport' ? '视口设置' : active === 'render' ? '渲染工具' : '剖切预览' }}</strong>
        <button class="dock-tool close-tool" type="button" aria-label="收起视口工具" @click="dismiss"><el-icon>
            <Close />
          </el-icon></button>
      </header>
      <template v-if="active === 'viewport'">
        <div class="tool-grid">
          <button v-for="category in categories" :key="category.type" type="button" class="tool-option"
            :aria-label="category.label" :aria-expanded="branch === category.type"
            @click="branch = branch === category.type ? null : category.type">
            <el-icon>
              <EnvironmentIcon v-if="category.type === 'environment'"
                :preset="render.presets.environment as EnvironmentPresetId" />
              <component v-else :is="category.icon" />
            </el-icon>{{ category.label }}
          </button>
        </div>
        <div v-if="branch" class="tool-grid tool-choices" role="group" :aria-label="branchLabel">
          <button v-for="option in choices" :key="option.value" type="button" class="tool-option"
            :aria-label="branchLabel + '：' + option.label" :aria-pressed="render.presets[branch] === option.value"
            @click="choose(option.value)">
            <el-icon>
              <EnvironmentIcon v-if="branch === 'environment'" :preset="option.value as EnvironmentPresetId" />
              <component v-else :is="option.icon" />
            </el-icon>{{ option.label }}
          </button>
        </div>
      </template>
      <template v-else-if="active === 'render'">
        <div class="tool-grid">
          <button v-for="action in renderActions" :key="action.id" type="button" class="tool-option"
            :aria-label="action.label" :aria-expanded="action.id === 'stats' ? action.selected : undefined"
            :aria-pressed="['edges', 'grid', 'rotate'].includes(action.id) ? action.selected : undefined"
            @click="action.run()">
            <el-icon>
              <component :is="action.icon" />
            </el-icon>{{ action.label }}
          </button>
          <button type="button" class="tool-option" aria-keyshortcuts="F" title="聚焦对象 · F"
            @click="render.requestFrameSelection()">
            <el-icon>
              <Aim />
            </el-icon>聚焦对象
          </button>
        </div>
        <RenderControlPanel v-if="showStats" embedded />
      </template>
      <template v-else>
        <button type="button" class="tool-option" aria-label="切换水平剖切" :aria-pressed="render.sectionEnabled"
          @click="render.sectionEnabled = !render.sectionEnabled"><el-icon>
            <Crop />
          </el-icon>水平剖切</button>
        <div class="section-controls">
          <button class="dock-tool" type="button" aria-label="降低剖切面" title="降低 0.5 米"
            @click="render.sectionHeight -= .5"><el-icon>
              <Bottom />
            </el-icon></button>
          <output aria-live="polite">{{ render.sectionHeight.toFixed(1) }} m</output>
          <button class="dock-tool" type="button" aria-label="升高剖切面" title="升高 0.5 米"
            @click="render.sectionHeight += .5"><el-icon>
              <Top />
            </el-icon></button>
        </div>
      </template>
    </section>
  </div>
</template>
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Camera, Crop, Aim, Setting, Sunny, Sunset, Moon, User, Position, OfficeBuilding, Coordinate, Odometer, Cpu, MagicStick, View, Edit, Grid, Refresh, RefreshLeft, Download, InfoFilled, Top, Bottom, Close } from '@element-plus/icons-vue'
import { useRenderPanelStore, type RenderPresetRequest } from '../../stores/renderPanelStore'
import { useAuthStore } from '../../stores/authStore'
import { CAMERA_PRESETS, ENVIRONMENT_PRESETS, TIME_PRESETS, QUALITY_PRESETS, type EnvironmentPresetId } from '../../renderer/defaultWorldLook'
import EnvironmentIcon from './EnvironmentIcon.vue'
import RenderControlPanel from './RenderControlPanel.vue'
const render = useRenderPanelStore()
const auth = useAuthStore()
const dock = ref<HTMLElement>()
const active = ref<'viewport' | 'render' | 'section' | null>(null)
const branch = ref<RenderPresetRequest['type'] | null>(null)
const showStats = ref(false)
const categories = [
  { type: 'camera' as const, label: '相机机位', icon: Camera },
  { type: 'environment' as const, label: '场景环境', icon: EnvironmentIcon },
  { type: 'time' as const, label: '光照时段', icon: Sunny },
  { type: 'quality' as const, label: '渲染质量', icon: MagicStick },
  { type: 'view' as const, label: '视图模式', icon: View },
]
const branchLabel = computed(() => categories.find(category => category.type === branch.value)?.label || '')
const choiceSets = {
  camera: Object.entries(CAMERA_PRESETS).map(([value, row]) => ({ value, label: row.label, icon: { corner: Coordinate, human: User, bird: Position, front: OfficeBuilding }[value] })),
  environment: Object.entries(ENVIRONMENT_PRESETS).map(([value, row]) => ({ value, label: row.label, icon: EnvironmentIcon })),
  time: Object.entries(TIME_PRESETS).map(([value, row]) => ({ value, label: row.label, icon: { dawn: Sunset, day: Sunny, sunset: Sunset, night: Moon }[value] })),
  quality: Object.entries(QUALITY_PRESETS).map(([value, row]) => ({ value, label: row.label, icon: { low: Cpu, medium: Odometer, high: MagicStick }[value] })),
  view: [{ value: 'editor', label: '编辑', icon: Edit }, { value: 'presentation', label: '展示', icon: View }],
}
const choices = computed(() => branch.value ? choiceSets[branch.value] : [])
const cameraLabel = computed(() => CAMERA_PRESETS[render.presets.camera as keyof typeof CAMERA_PRESETS]?.label || '')
const fpsTier = computed(() => {
  const fps = render.stats.fps
  if (!fps) return ''
  return fps >= 50 ? 'good' : fps >= 30 ? 'ok' : 'bad'
})
const renderActions = computed(() => [
  { id: 'stats', label: '渲染信息', icon: InfoFilled, selected: showStats.value, run: () => { showStats.value = !showStats.value } },
  { id: 'edges', label: '建筑线条', icon: View, selected: render.showEdges, run: () => { render.showEdges = !render.showEdges } },
  { id: 'grid', label: '网格地面', icon: Grid, selected: render.showGrid, run: () => { render.showGrid = !render.showGrid } },
  { id: 'rotate', label: '自动旋转', icon: Refresh, selected: render.autoRotate, run: () => { render.autoRotate = !render.autoRotate } },
  { id: 'reset', label: '重置视角', icon: RefreshLeft, selected: false, run: () => render.requestResetView() },
  ...(auth.canEdit ? [{ id: 'screenshot', label: '保存截图', icon: Download, selected: false, run: () => render.requestScreenshot() }] : []),
])
function choose(value: string) { if (branch.value) render.requestPreset({ type: branch.value, value } as RenderPresetRequest) }
function close() { active.value = null; branch.value = null; showStats.value = false }
function toggle(tool: NonNullable<typeof active.value>) { const next = active.value === tool ? null : tool; close(); active.value = next }
function dismiss(event: Event) {
  if (!active.value) return
  event.stopPropagation()
  dock.value?.querySelector<HTMLButtonElement>('.dock-tool[aria-expanded="true"]')?.focus()
  close()
}
function closeOutside(event: PointerEvent) { if (!dock.value?.contains(event.target as Node)) close() }
onMounted(() => window.addEventListener('pointerdown', closeOutside))
onUnmounted(() => window.removeEventListener('pointerdown', closeOutside))
</script>
<style scoped>
.viewport-tool-dock {
  position: absolute;
  top: var(--tools-top);
  right: var(--chrome-gap);
  z-index: 45;
}

.viewport-tools,
.tool-panel {
  border: 1px solid var(--studio-border);
  border-radius: 12px;
  background: var(--studio-glass-dense);
  backdrop-filter: var(--glass-filter);
  box-shadow: var(--studio-glass-shadow);
}

.viewport-tools {
  display: inline-flex;
  gap: 3px;
  padding: 4px;
}

.dock-tool,
.tool-option {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-width: 36px;
  min-height: 36px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-text);
  font: inherit;
  cursor: pointer;
}

.dock-tool .el-icon {
  font-size: 17px;
}

.dock-tool:hover,
.tool-option:hover {
  background: var(--studio-hover);
}

.dock-tool.selected,
.tool-option[aria-pressed="true"],
.tool-option[aria-expanded="true"] {
  background: var(--studio-hover);
  color: var(--studio-accent);
}

.render-tool {
  flex-direction: column;
  gap: 1px;
}

.render-tool .el-icon {
  font-size: 15px;
}

.fps-number {
  min-width: 3ch;
  text-align: center;
  font: 10px/11px ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
}

.good {
  color: var(--studio-accent);
}

.ok {
  color: var(--studio-orange);
}

.bad {
  color: var(--studio-danger);
}

.tool-panel {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  width: 264px;
  max-height: calc(100dvh - var(--tools-top) - 118px);
  padding: 8px;
  overflow: auto;
  overscroll-behavior: contain;
}

.tool-panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 2px 5px 7px;
  color: var(--studio-text);
  font-size: 12px;
}

.close-tool {
  min-height: 28px;
  min-width: 28px;
  color: var(--studio-muted);
}

.tool-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
}

.tool-option {
  min-height: 34px;
  justify-content: flex-start;
  font-size: 12px;
  white-space: nowrap;
}

.tool-option .el-icon {
  font-size: 15px;
}

.tool-choices,
.section-controls {
  border-top: 1px solid var(--studio-border);
  margin-top: 6px;
  padding-top: 6px;
}

.section-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--studio-muted);
  font: 12px ui-monospace, monospace;
}

.tool-panel :deep(.render-control-root.embedded) {
  margin-top: 6px;
}

.tool-panel.render-options {
  width: min(292px, calc(100vw - 83px));
}

.tool-panel :deep(.rc-header) {
  display: none;
}

@media (max-width: 760px) {

  .dock-tool {
    min-height: 38px;
  }

  .tool-option {
    min-height: 40px;
  }

  .tool-panel {
    width: min(264px, calc(100vw - 83px));
  }
}

@media (pointer: coarse) {

  .tool-panel .tool-option,
  .close-tool {
    min-height: 44px;
  }

  .close-tool {
    min-width: 44px;
  }
}
</style>

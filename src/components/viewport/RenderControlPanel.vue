<template>
  <div :class="['render-control-root', { embedded }]">
    <!-- 收起态：一个小圆钮，悬浮在工具栏下方，几乎不占画布空间 -->
    <button v-if="store.collapsed && !embedded" type="button" class="rc-fab" :class="fpsTier"
      :title="`展开渲染面板（FPS ${store.stats.fps || '—'}）`" aria-label="展开渲染面板" @click="store.collapsed = false">
      <span class="rc-fab-icon" aria-hidden="true">⚙</span>
      <span class="rc-fab-fps">{{ store.stats.fps || '—' }}</span>
    </button>

    <!-- 展开态：毛玻璃控制面板 -->
    <section v-else class="rc-panel" role="region" aria-label="渲染控制面板">
      <header class="rc-header">
        <span class="rc-title">渲染面板</span>
        <button v-if="!embedded" type="button" class="rc-collapse" title="收起面板" aria-label="收起渲染面板"
          @click="store.collapsed = true">
          <span aria-hidden="true">−</span>
        </button>
      </header>

      <!-- 渲染信息 -->
      <div class="rc-section">
        <div class="rc-section-title">
          渲染信息
          <span>{{ store.presets.quality === 'high' ? '精细 · GTAO' : store.presets.quality === 'medium' ? '均衡 · SSAO' :
            '流畅' }}</span>
        </div>
        <dl class="rc-metrics">
          <div title="最近连续绘制时的平滑帧率">
            <dt>帧率 FPS</dt>
            <dd :class="fpsTier">{{ store.stats.fps || '—' }}</dd>
          </div>
          <div>
            <dt>绘制调用</dt>
            <dd>{{ store.stats.drawCalls }}</dd>
          </div>
          <div>
            <dt>CPU 提交</dt>
            <dd>{{ store.stats.renderSubmitMs.toFixed(1) }} <small>ms</small></dd>
          </div>
        </dl>
        <dl class="rc-stats">
          <dt>每帧三角面</dt>
          <dd>{{ formatCount(store.stats.triangles) }}</dd>
          <dt>几何体 / 纹理</dt>
          <dd>{{ store.stats.geometries }} / {{ store.stats.textures }}</dd>
          <dt>局部照明 / 投影</dt>
          <dd>{{ store.stats.activeLights }} / {{ store.stats.shadowLights }}</dd>
          <dt>视口 / 像素比</dt>
          <dd>{{ resolutionLabel }}</dd>
          <dt>场景占地</dt>
          <dd aria-label="场景占地尺寸">{{ footprintLabel }}</dd>
          <dt>地面网格</dt>
          <dd aria-label="地面网格尺寸">{{ gridLabel }}</dd>
        </dl>
      </div>

      <div class="rc-section">
        <RenderPerformancePanel />
      </div>

      <!-- 显示开关 -->
      <div class="rc-section">
        <div class="rc-section-title">显示</div>
        <label class="rc-toggle" title="使用分级漫反射和更干净的默认表面；保留材质贴图、阴影和发光">
          <span>动画明暗</span>
          <input v-model="toonShading" type="checkbox" />
        </label>
        <label v-if="!embedded" class="rc-toggle">
          <span>建筑线条</span>
          <input v-model="store.showEdges" type="checkbox" />
        </label>
        <label v-if="!embedded" class="rc-toggle">
          <span>网格地面</span>
          <input v-model="store.showGrid" type="checkbox" />
        </label>
        <label v-if="!embedded" class="rc-toggle">
          <span>自动旋转</span>
          <input v-model="store.autoRotate" type="checkbox" />
        </label>
        <label v-if="store.autoRotate" class="rc-slider-row">
          <span class="rc-slider-label">旋转速度</span>
          <input v-model.number="store.autoRotateSpeed" type="range" min="0.2" max="4" step="0.2" class="rc-slider" />
          <span class="rc-slider-value" aria-hidden="true">{{ store.autoRotateSpeed.toFixed(1) }}</span>
        </label>
        <label class="rc-toggle" title="载入建筑时从下往上组装；关闭后立即显示完整建筑">
          <span>组装入场</span>
          <input v-model="store.entranceEnabled" type="checkbox" />
        </label>
      </div>

      <!-- 操作 -->
      <div class="rc-section">
        <div v-if="!embedded" class="rc-section-title">操作</div>
        <div class="rc-actions">
          <button type="button" class="rc-button rc-replay" :disabled="!store.entranceEnabled"
            @click="store.requestReplayEntrance()">
            <span aria-hidden="true">↻</span> 重新播放组装
          </button>
          <button v-if="!embedded" type="button" class="rc-button" @click="store.requestResetView()">
            <span aria-hidden="true">⌖</span> 重置视角
          </button>
          <button v-if="!embedded && auth.canEdit" type="button" class="rc-button" @click="store.requestScreenshot()">
            <span aria-hidden="true">⤓</span> 保存截图
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRenderPanelStore } from '../../stores/renderPanelStore'
import { useAuthStore } from '../../stores/authStore'
import { useWorldPackageStore } from '../../stores/worldPackageStore'
import RenderPerformancePanel from './RenderPerformancePanel.vue'

/**
 * 渲染控制面板（毛玻璃、可收起）。
 *
 * 只读 store 里的渲染统计、只写开关；three.js 的执行全部在
 * CanvasViewport 里（保持"面板无 three 依赖"的边界）。
 */
const store = useRenderPanelStore()
const auth = useAuthStore()
const worldStore = useWorldPackageStore()
const toonShading = computed({
  get: () => worldStore.rendering.toonShading,
  set: (value: boolean) => worldStore.setRendering({ toonShading: value }),
})
defineProps<{ embedded?: boolean }>()

const fpsTier = computed(() => {
  const fps = store.stats.fps
  if (!fps) return ''
  return fps >= 50 ? 'good' : fps >= 30 ? 'ok' : 'bad'
})

const resolutionLabel = computed(() => {
  const { renderWidth, renderHeight, pixelRatio } = store.stats
  if (!renderWidth || !renderHeight) return '—'
  return `${renderWidth}×${renderHeight} @${pixelRatio.toFixed(2)}x`
})

const footprintLabel = computed(() => {
  const { width, depth } = store.sceneDimensions
  return width || depth ? `${Number(width.toFixed(2))}×${Number(depth.toFixed(2))} m` : '—'
})
const gridLabel = computed(() => {
  const { gridSize, gridStep } = store.sceneDimensions
  return `${gridSize}×${gridSize} m · ${gridStep} m/格`
})

function formatCount(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(value)
}
</script>

<style scoped>
.render-control-root.embedded {
  position: static;
  width: 100%;
  margin-top: 16px;
  align-items: stretch;
}

.embedded .rc-panel {
  width: 100%;
  padding: 0 6px;
  background: transparent;
  box-shadow: none;
  border: 0;
  backdrop-filter: none;
}

.render-control-root {
  position: absolute;
  top: 56px;
  right: 12px;
  z-index: 30;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  pointer-events: none;
  /* 根节点不拦截画布事件；只有面板/按钮自身接管 */
}

/* ── 收起态小圆钮 ── */
.rc-fab {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 6px 10px;
  border: 1px solid var(--studio-border);
  border-radius: 999px;
  background: var(--studio-bg);
  backdrop-filter: var(--glass-filter);
  color: var(--studio-text);
  font-size: 12px;
  font-family: monospace;
  cursor: pointer;
  transition: background 0.2s ease, transform 0.15s ease;
}

.rc-fab:hover {
  background: var(--studio-surface);
  transform: translateY(-1px);
}

.rc-fab-icon {
  font-size: 13px;
  line-height: 1;
}

.rc-fab-fps.good {
  color: var(--studio-accent);
}

.rc-fab-fps.ok {
  color: var(--studio-orange);
}

.rc-fab-fps.bad {
  color: var(--studio-danger);
}

/* ── 毛玻璃面板 ── */
.rc-panel {
  pointer-events: auto;
  width: 232px;
  padding: 12px 14px 14px;
  border: 1px solid var(--studio-border);
  border-radius: 14px;
  background: var(--studio-bg);
  backdrop-filter: var(--glass-filter);
  box-shadow: var(--studio-glass-shadow);
  color: var(--studio-text);
  font-size: 12px;
  user-select: none;
}

.rc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.rc-title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.rc-collapse {
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--studio-border);
  border-radius: 7px;
  background: var(--studio-hover);
  color: var(--studio-text);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.15s ease;
}

.rc-collapse:hover {
  background: var(--studio-hover);
}

.rc-section {
  padding: 8px 0;
  border-top: 1px solid var(--studio-border);
}

.render-control-root:not(.embedded) .rc-section:first-of-type {
  border-top: none;
}

.rc-section-title {
  display: flex;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--studio-text);
  letter-spacing: 0.08em;
}

.rc-section-title span {
  color: var(--studio-accent);
  letter-spacing: normal;
}

/* ── 渲染信息 ── */
.rc-metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  padding: 8px 0;
  margin-bottom: 8px;
  background: var(--studio-surface);
  border-radius: 8px;
  text-align: center;
}

.rc-metrics div+div {
  border-left: 1px solid var(--studio-border);
}

.rc-metrics dd {
  margin: 2px 0 0;
  font-weight: 600;
  font-size: 15px;
}

.rc-metrics small {
  font-weight: 400;
  font-size: 12px;
}

.rc-metrics .good {
  color: var(--studio-success);
}

.rc-metrics .ok {
  color: var(--studio-orange);
}

.rc-metrics .bad {
  color: var(--studio-danger);
}

.rc-stats {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 5px 8px;
}

.rc-stats dd {
  text-align: right;
  margin: 0;
}

dt {
  color: var(--studio-muted);
}

dd {
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

/* ── 开关 ── */
.rc-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 30px;
  cursor: pointer;
}

@media (forced-colors: none) {
  .rc-panel :deep(input[type="checkbox"]) {
    appearance: none;
    width: 34px;
    height: 20px;
    padding: 3px;
    border: 0;
    border-radius: 10px;
    background: var(--studio-muted);
    cursor: pointer;
  }

  .rc-panel :deep(input[type="checkbox"]::before) {
    content: '';
    display: block;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--studio-surface);
    transition: transform .15s ease;
  }

  .rc-panel :deep(input[type="checkbox"]:checked) {
    background: var(--studio-success);
  }

  .rc-panel :deep(input[type="checkbox"]:checked::before) {
    transform: translateX(14px);
  }
}

/* ── 速度滑杆 ── */
.rc-slider-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
}

.rc-slider-label {
  color: var(--studio-text);
}

.rc-slider {
  flex: 1;
  min-width: 0;
  accent-color: var(--studio-accent);
}

.rc-slider-value {
  font-family: monospace;
  min-width: 26px;
  text-align: right;
}

/* ── 操作按钮 ── */
.rc-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.rc-button.rc-replay {
  flex-basis: 100%;
}

.rc-button:disabled {
  opacity: 0.45;
  cursor: default;
}

.rc-button {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 6px 8px;
  border: 1px solid var(--studio-border);
  border-radius: 9px;
  background: var(--studio-hover);
  color: var(--studio-text);
  font-size: 12px;
  cursor: pointer;
  transition: background 0.15s ease;
}

.rc-button:hover:enabled {
  border-color: var(--studio-accent);
}

@media (pointer: coarse) {

  .rc-toggle,
  .rc-slider-row,
  .rc-button {
    min-height: 44px;
  }
}
</style>

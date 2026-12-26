<template>
  <div class="perf">
    <label class="perf-toggle">
      <span>性能检测</span>
      <input type="checkbox" :checked="Boolean(performanceSession)" @change="togglePerformance" />
    </label>

    <template v-if="performanceSession">
      <div class="perf-actions">
        <p class="perf-status" role="status">{{ compileStatus }}</p>
        <button type="button" class="perf-button" aria-label="重新编译当前场景" :disabled="!canRecompile"
          @click="scene.reconstruct(true)">
          重新编译
        </button>
      </div>
      <p v-if="!compile && canRecompile" class="perf-hint">重新编译后可查看各阶段耗时。</p>
      <dl v-if="compile" class="perf-grid">
        <dt>编译总耗时</dt>
        <dd>{{ ms(compile.totalMs) }}</dd>
        <dt>网格 → 批次</dt>
        <dd>{{ count(compile.meshes) }} → {{ count(assembly?.batches) }}</dd>
        <dt>材质数 / 批次缩减</dt>
        <dd>{{ count(assembly?.materials) }} / {{ reduction }}</dd>
        <dt>顶点 / 三角面</dt>
        <dd>{{ count(compile.vertices) }} / {{ count(compile.triangles) }}</dd>
        <dt>每顶点属性</dt>
        <dd>{{ compile.bytesPerVertex != null ? `${compile.bytesPerVertex.toFixed(1)} B` : '—' }}</dd>
      </dl>
      <dl v-if="frame?.sampleCount" class="perf-grid">
        <dt>FPS P95 / 最低</dt>
        <dd>{{ decimal(frame.fpsP95) }} / {{ decimal(frame.minFps) }}</dd>
        <dt>帧间隔 P95</dt>
        <dd>{{ ms(frame.frameP95Ms) }}</dd>
        <dt>活动帧间隔样本</dt>
        <dd>{{ count(frame.sampleCount) }}</dd>
      </dl>
      <p v-else-if="!busy" class="perf-hint">转动视角即可采集连续帧数据。</p>

      <details v-show="compile || transfer || assembly" class="perf-details">
        <summary>编译与传输明细</summary>
        <dl v-if="compile" class="perf-grid perf-stages" aria-label="各阶段占编译总耗时的比例">
          <template v-for="(label, key) in stageLabels" :key="key">
            <dt>{{ label }}</dt>
            <dd>
              <span v-if="compile.totalMs && compile.stages[key] != null" class="perf-track" aria-hidden="true">
                <span :style="{ width: percent(compile.stages[key] / compile.totalMs) }"></span>
              </span>
              <span class="perf-time">{{ compile.stages[key] == null ? '未执行' : ms(compile.stages[key]) }}</span>
            </dd>
          </template>
        </dl>
        <dl class="perf-grid">
          <template v-if="assembly">
            <dt>视口装配</dt>
            <dd>{{ ms(assembly.durationMs) }}</dd>
          </template>
          <template v-if="compile">
            <dt>源元素 / 构件</dt>
            <dd>{{ count(compile.elements?.sourceElements) }} / {{ count(compile.elements?.sourceComponents) }}</dd>
            <dt>构件展开后元素</dt>
            <dd>{{ count(compile.elements?.expandedElements) }}</dd>
            <dt>Core 材质引用</dt>
            <dd>{{ count(compile.materialReferences) }}</dd>
            <dt>索引缓冲区</dt>
            <dd>{{ bytes(compile.indexBytes) }}</dd>
          </template>
          <template v-if="transfer">
            <dt>蓝图来源</dt>
            <dd>{{ sources[transfer.source] }}</dd>
            <dt>原始蓝图</dt>
            <dd>{{ bytes(transfer.rawBytes) }}</dd>
            <template v-if="transfer.source !== 'file'">
              <dt>HTTP 编码</dt>
              <dd>{{ transfer.encoding ?? '—' }}</dd>
              <dt>HTTP 传输</dt>
              <dd>{{ bytes(transfer.transferBytes) }}</dd>
              <dt>编码载荷</dt>
              <dd>{{ bytes(transfer.encodedBytes) }}</dd>
            </template>
          </template>
          <template v-if="reconstruction?.mode === 'worker'">
            <dt>Worker 入参 · UTF-8</dt>
            <dd>{{ bytes(reconstruction.workerInputBytes) }}</dd>
            <dt>Worker 回传缓冲区</dt>
            <dd>{{ bytes(reconstruction.workerOutputBytes) }}</dd>
          </template>
        </dl>
      </details>

      <details v-show="frame" class="perf-details">
        <summary>渲染开销明细</summary>
        <dl class="perf-grid">
          <dt>绘制调用</dt>
          <dd>{{ count(frame?.drawCalls) }}</dd>
          <dt>分辨率缩放</dt>
          <dd>{{ frame ? `${percent(frame.resolutionScale)} · DPR ${frame.pixelRatio.toFixed(2)}` : '—' }}</dd>
          <dt>Shader 程序</dt>
          <dd>{{ count(frame?.shaderPrograms) }}</dd>
          <dt>合成缓冲 / MSAA</dt>
          <dd>{{ frame?.postProcessing ? `${resolution(frame.postProcessing.target)} /
            ${frame.postProcessing.target.samples}×` : '—' }}</dd>
          <dt class="perf-row">后期处理顺序</dt>
          <dd class="perf-row perf-pass-list">{{ frame?.postProcessing?.enabledPasses.join(' · ') || '—' }}</dd>
          <dt>AO 缓冲</dt>
          <dd>{{ resolution(frame?.postProcessing?.aoTarget) }}</dd>
          <dt>主光源阴影缓冲</dt>
          <dd>{{ resolution(frame?.shadowTarget) }}</dd>
          <dt>每帧提交三角面</dt>
          <dd>{{ count(frame?.triangles) }}</dd>
          <dt>本轮绘制帧</dt>
          <dd>{{ count(frame?.renderedFrames) }}</dd>
          <dt>水面 / 镜面捕获</dt>
          <dd>{{ count(frame?.waterCaptures) }} / {{ count(frame?.mirrorCaptures) }}</dd>
          <dt>阴影刷新帧</dt>
          <dd>{{ count(frame?.shadowRefreshFrames) }}</dd>
        </dl>
      </details>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { getBlueprintTransfer, getScenePerformance, performanceSession } from '../../renderer/performanceSession'
import { useRenderPanelStore } from '../../stores/renderPanelStore'
import { useSceneStore } from '../../stores/sceneStore'

const scene = useSceneStore()
const render = useRenderPanelStore()
const busy = computed(() => scene.isLoading || scene.isReconstructing)
const profile = computed(() => busy.value ? undefined : getScenePerformance(scene.reconstructed))
const transfer = computed(() => !busy.value && scene.document ? getBlueprintTransfer(scene.document.blueprint) : undefined)
const reconstruction = computed(() => profile.value?.reconstruction)
const assembly = computed(() => profile.value?.assembly)
const compile = computed(() => reconstruction.value?.compile)
const frame = computed(() => busy.value ? null : render.performanceFrame)
const canRecompile = computed(() => scene.document && !busy.value && !scene.isCommitting)

const sources = { file: '本地文件', http: 'HTTP', revalidated: 'ETag 缓存复用', 'browser-cache': '浏览器缓存' }
const stageLabels = { 'components.expand': '构件展开', 'parse.validate': '解析与校验', geometry: '几何重建', merge: 'Core 网格合并' }
const compileStatus = computed(() => {
  if (scene.isReconstructing) return '正在编译…'
  if (scene.isLoading) return '正在读取蓝图…'
  if (!scene.document) return '等待载入蓝图'
  if (reconstruction.value?.mode === 'cache') return '复用了重建缓存'
  if (reconstruction.value?.mode === 'worker') return '已采集 Worker 编译'
  if (reconstruction.value?.mode === 'main') return '已采集主线程编译'
  return '等待编译'
})

const reduction = computed(() => {
  const batches = assembly.value?.batches
  const meshes = compile.value?.meshes
  return meshes && batches !== undefined ? percent(1 - batches / meshes) : '—'
})

const number = new Intl.NumberFormat('zh-CN')
function togglePerformance(event: Event) {
  performanceSession.value = (event.target as HTMLInputElement).checked ? {} : null
}
function count(value?: number | null) { return value == null ? '—' : number.format(value) }
function decimal(value?: number | null) { return value == null ? '—' : value.toFixed(1) }
function ms(value?: number | null) { return value == null ? '—' : `${value.toFixed(2)} ms` }
function percent(value: number) { return `${(value * 100).toFixed(1)}%` }
function resolution(target?: { width: number; height: number } | null) {
  return target ? `${target.width} × ${target.height}` : '—'
}
function bytes(value?: number | null) {
  if (value == null) return '—'
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(2)} MiB`
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KiB`
  return `${value} B`
}
</script>

<style scoped>
.perf-toggle,
.perf-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  min-height: 30px;
}

.perf-toggle {
  cursor: pointer;
  font-weight: 600;
}

.perf-actions {
  margin: 4px 0 8px;
}

.perf-status {
  margin: 0;
}

.perf-hint {
  color: var(--studio-muted);
  margin: 6px 0;
  line-height: 1.5;
}

.perf-button {
  flex: none;
  font: inherit;
  color: inherit;
  padding: 6px 9px;
  background: var(--studio-hover);
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  cursor: pointer;
}

.perf-button:hover:enabled {
  border-color: var(--studio-accent);
}

.perf-button:disabled {
  opacity: 0.55;
  cursor: default;
}

.perf-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) fit-content(60%);
  align-items: baseline;
  gap: 6px 8px;
  margin: 8px 0;
}

.perf-grid dt {
  color: var(--studio-muted);
  text-wrap: balance;
}

.perf-grid dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
  text-align: right;
  overflow-wrap: anywhere;
}

.perf-stages {
  grid-template-columns: max-content minmax(0, 1fr);
}

.perf-stages dd {
  display: grid;
  grid-template-columns: 1fr minmax(9ch, max-content);
  align-items: center;
  gap: 4px;
}

.perf-time {
  grid-column: 2;
}

.perf-track {
  height: 5px;
  border-radius: 3px;
  background: var(--studio-border);
  overflow: hidden;
}

.perf-track span {
  display: block;
  height: 100%;
  background: var(--studio-accent);
}

.perf-row {
  grid-column: 1 / -1;
}

.perf-grid .perf-pass-list {
  text-align: left;
  line-height: 1.6;
}

.perf-details {
  border-top: 1px solid var(--studio-border);
}

.perf-details summary {
  cursor: pointer;
  padding: 8px 0;
  font-weight: 600;
}

.perf-details summary:hover,
.perf-details summary::marker {
  color: var(--studio-accent);
}

.perf-details summary:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: 2px;
}

@media (pointer: coarse) {

  .perf-toggle,
  .perf-button {
    min-height: 44px;
  }

  .perf-details summary {
    padding: 14px 0;
  }
}
</style>

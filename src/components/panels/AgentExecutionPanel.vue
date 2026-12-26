<template>
  <details class="execution-panel" :open="turn.status === 'running' || turn.status === 'waiting_review'">
    <summary class="execution-summary">
      <span :class="['status-mark', `status-${turn.status}`]">
        <span v-if="turn.status === 'running'" class="spinner"></span>
        <span v-else-if="turn.status === 'waiting_review'">?</span>
        <span v-else-if="turn.status === 'completed'">✓</span>
        <span v-else>!</span>
      </span>
      <span class="summary-title">{{ summaryTitle }}</span>
      <span class="summary-meta">{{ summaryMeta }}</span>
      <button v-if="turn.plan" type="button" class="plan-window-toggle"
        @click.prevent.stop="planWindowOpen = !planWindowOpen">{{ planWindowOpen ? '收起计划' : '查看计划' }}</button>
      <span class="summary-chevron">›</span>
    </summary>

    <div class="execution-body">
      <div v-if="turn.interruption_reason" class="interruption-notice">
        {{ turn.interruption_reason }}
      </div>
      <section v-if="turn.design_document" class="design-review">
        <div class="execution-plan-header">
          <strong>{{ architectureDecisions ? '建筑设计' : '物件方案' }} r{{ turn.design_document.revision }}</strong>
          <span>{{ designStatusLabel(turn.design_document.status) }}</span>
        </div>
        <div class="design-concept">{{ turn.design_document.decisions.concept }}</div>
        <details v-if="architectureDecisions?.design_intent" class="design-details" open>
          <summary>设计目标与方案组织</summary>
          <div v-for="(goal, index) in architectureDecisions.design_intent.goals" :key="`goal-${index}`">{{ goal }}
          </div>
          <div v-if="architectureDecisions.design_intent.spatial_strategy">{{
            architectureDecisions.design_intent.spatial_strategy }}</div>
          <div v-if="architectureDecisions.design_intent.composition">{{ architectureDecisions.design_intent.composition
            }}</div>
          <div v-if="architectureDecisions.design_intent.material_strategy">{{
            architectureDecisions.design_intent.material_strategy }}</div>
          <div v-for="(assumption, index) in architectureDecisions.design_intent.assumptions"
            :key="`assumption-${index}`">设计假设：{{ assumption }}</div>
        </details>
        <details v-if="turn.design_document.decisions.design_rationale?.length" class="design-details">
          <summary>设计依据与表达限制</summary>
          <div v-for="(reason, index) in turn.design_document.decisions.design_rationale" :key="`reason-${index}`">{{
            reason }}</div>
        </details>
        <!-- 建筑与物件是 decisions 带标签联合的两支，字段不重叠：
             模板必须按 kind 收窄后再读，否则读 massing 会直接抛异常。 -->
        <div v-if="architectureDecisions" class="design-facts">
          <span>{{ architectureDecisions.massing.width }} × {{ architectureDecisions.massing.depth }}m</span>
          <span>{{ architectureDecisions.massing.floors }} 层</span>
          <span>{{ architectureDecisions.volumes.length }} 个体量</span>
          <span>{{ architectureDecisions.envelope.system }}</span>
          <span>{{architectureDecisions.roofs?.length ? architectureDecisions.roofs.map(roof =>
            roof.geometry.type).join('、') : architectureDecisions.roof.type }} 屋顶</span>
          <span v-if="designMaterialConcept">{{ designMaterialConcept }}</span>
        </div>
        <div v-else-if="objectDecisions" class="design-facts">
          <span>{{ objectDecisions.objects.length }} 类物件</span>
          <span>共 {{ objectCount }} 件</span>
          <span v-if="designMaterialConcept">{{ designMaterialConcept }}</span>
        </div>
        <div v-if="objectDecisions" class="design-objects">
          <div v-for="(item, index) in objectDecisions.objects" :key="`${item.kind}-${item.subtype}-${index}`"
            class="design-object">
            <span class="object-name">{{ item.subtype || item.kind }} × {{ item.count }}</span>
            <span class="object-size">
              {{ item.width.toFixed(2) }} × {{ item.depth.toFixed(2) }} × {{ item.height.toFixed(2) }}m
            </span>
            <span v-if="item.placement" class="object-placement">{{ item.placement }}</span>
          </div>
        </div>
        <details v-if="architectureDecisions && turn.resolved_design?.component_markers?.length" class="design-details">
          <summary>图纸构件标记（{{ turn.resolved_design.component_markers.length }}）</summary>
          <div v-for="marker in turn.resolved_design.component_markers" :key="marker.id">
            {{ marker.type }} · {{ marker.id }}<span v-if="marker.host"> · 宿主 {{ marker.host }}</span>
          </div>
        </details>
        <details v-if="turn.resolved_design?.warnings?.length" class="design-details" open>
          <summary>设计待解决问题（{{ turn.resolved_design.warnings.length }}）</summary>
          <div v-for="(warning, index) in turn.resolved_design.warnings" :key="index">
            {{ warning }}
          </div>
        </details>
        <details class="design-details">
          <summary>设计约束与构件计划</summary>
          <div v-for="constraint in turn.design_document.constraints" :key="constraint.id">
            <strong>{{ constraint.kind }}</strong> · {{ constraint.expression }}
          </div>
          <div v-if="objectDecisions" class="design-quota">
            <span v-for="(item, index) in objectDecisions.objects"
              :key="`quota-${item.kind}-${item.subtype}-${index}`">{{ item.subtype || item.kind }} × {{ item.count
              }}</span>
          </div>
        </details>
      </section>
      <details v-for="step in turn.steps.filter(step => !step.node.startsWith('plan:'))" :key="step.node"
        :id="`agent-step-${turn.turn_id}-${step.node}`" class="execution-step" :open="step.status === 'running'">
        <summary class="step-summary">
          <span :class="['step-dot', `status-${step.status}`]"></span>
          <span class="step-label">{{ step.label }}</span>
          <span class="step-detail">{{ step.detail }}</span>
          <span class="step-state">{{ statusLabel(step.status) }}</span>
        </summary>
        <div v-if="step.thinking" class="step-thinking">
          <div class="thinking-label">执行说明</div>
          <div class="thinking-content" v-html="renderMarkdown(step.thinking)"></div>
        </div>
        <details v-if="step.reasoning" class="step-thinking step-reasoning" :open="step.status === 'running'">
          <summary class="thinking-label">模型思考</summary>
          <div class="thinking-content" v-html="renderMarkdown(step.reasoning)"></div>
        </details>
        <div v-if="step.diagnostic" class="step-diagnostics">
          <span v-if="step.diagnostic.rag_chars">RAG {{ step.diagnostic.rag_chars }} 字</span>
          <span v-if="step.diagnostic.llm_ms">LLM {{ formatDuration(step.diagnostic.llm_ms) }}</span>
          <span v-if="step.diagnostic.fragment_count !== undefined">
            {{ step.diagnostic.fragment_count }} 个结果
          </span>
          <span v-if="step.diagnostic.token_usage">
            {{ step.diagnostic.token_usage.total }} tokens
          </span>
          <details v-if="step.diagnostic.rag_hits?.length" class="rag-trace">
            <summary>命中 {{ step.diagnostic.rag_hits.length }} 条知识</summary>
            <div v-for="(hit, index) in step.diagnostic.rag_hits" :key="`${hit.source}:${hit.heading}:${index}`"
              class="rag-hit">
              <span>{{ hit.heading || '未命名片段' }}</span>
              <span>{{ hit.source }}</span>
            </div>
          </details>
        </div>
      </details>

      <div v-if="turn.status === 'running' && turn.steps.length === 0" class="execution-empty">{{ pendingProgress }}
      </div>

      <details v-if="turn.validation_steps.length" class="validation-details">
        <summary>
          校验 {{ turn.validation_steps.length }} 步
          <span v-if="validationErrorCount" class="validation-error">
            · {{ validationErrorCount }} 个错误
          </span>
        </summary>
        <div v-for="(step, index) in turn.validation_steps" :key="`${index}-${step.label}`"
          :class="['validation-line', `status-${step.status}`]">
          {{ step.label }}
        </div>
      </details>

      <details v-if="turn.metrics" class="developer-details">
        <summary>运行诊断</summary>
        <div class="metrics-grid">
          <span>节点 {{ turn.metrics.active_nodes }}/{{ turn.metrics.node_count }}</span>
          <span>RAG {{ formatDuration(turn.metrics.total_rag_ms) }}</span>
          <span>LLM {{ formatDuration(turn.metrics.total_llm_ms) }}</span>
          <span>Token {{ turn.metrics.total_tokens?.total || 0 }}</span>
          <span>校验错误 {{ turn.metrics.validation_errors }}</span>
          <span v-if="turn.metrics.retry_count !== undefined">
            修复轮次 {{ turn.metrics.retry_count }}（每目标最多 {{ turn.metrics.max_retries || 3 }} 次）
          </span>
        </div>
      </details>
    </div>

    <Teleport to="body">
      <aside v-if="turn.plan && planWindowOpen" class="plan-floating-window" role="dialog" aria-label="执行计划">
        <header class="plan-floating-header">
          <div>
            <strong>执行计划</strong>
            <span>已结束 {{ planCounts.ended }}/{{ planCounts.total }} 个任务</span>
            <span v-if="markerCounts.total">已落实 {{ markerCounts.implemented }}/{{ markerCounts.total }} 个标记<span
                v-if="markerCounts.abandoned"> · 舍弃 {{ markerCounts.abandoned }}</span></span>
          </div>
          <div class="plan-floating-actions">
            <button type="button" @click="planWindowMinimized = !planWindowMinimized">
              {{ planWindowMinimized ? '展开' : '最小化' }}
            </button>
            <button type="button" aria-label="关闭执行计划" @click="planWindowOpen = false">×</button>
          </div>
        </header>
        <template v-if="!planWindowMinimized">
          <div class="plan-floating-meta">
            <span>粒度：{{BUILDING_DETAIL_LEVELS.find(level => level.value === turn.plan?.detail_level)?.label || '低'
              }}</span>
            <span>第 {{ turn.plan.iterations || 0 }} 轮</span>
            <span>{{ planBatchCount }} 个生成批次</span>
            <span v-if="planParallelGroups">{{ planParallelGroups }} 个并发组</span>
          </div>
          <div v-if="planShortfall.length" class="plan-change-summary">
            <strong>待处理 {{ planShortfall.length }} 条</strong>
          </div>
          <div class="dynamic-plan-tasks plan-floating-tasks">
            <div v-for="item in turn.plan.items" :key="item.id"
              :class="['dynamic-plan-task', `plan-${planItemState(item)}`, { 'plan-running': itemStep(item)?.status === 'running' }]">
              <span class="plan-step-mark">{{ itemStep(item)?.status === 'running' ? '⟳' :
                planItemMark(planItemState(item)) }}</span>
              <span class="plan-step-main">
                <strong>{{ item.label || item.id }}</strong>
                <small>{{ planItemDetail(item) }}</small>
                <small v-if="planExecutionLabel(item)" class="plan-execution-mode">
                  {{ planExecutionLabel(item) }}
                </small>
              </span>
              <span class="plan-phase">{{ item.op }}</span>
              <details v-if="itemStep(item)" class="plan-item-thinking" :open="itemStep(item)?.status === 'running'">
                <summary>执行过程与模型思考</summary>
                <div v-if="itemStep(item)?.thinking" class="thinking-content"
                  v-html="renderMarkdown(itemStep(item)?.thinking || '')"></div>
                <div v-if="itemStep(item)?.reasoning" class="thinking-content plan-item-reasoning"
                  v-html="renderMarkdown(itemStep(item)?.reasoning || '')"></div>
                <small v-else>{{ itemStep(item)?.status === 'running' ? '等待模型返回思考内容…' : '本条目没有模型返回的思考内容。' }}</small>
              </details>
            </div>
          </div>
        </template>
      </aside>
    </Teleport>
  </details>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import type { AgentTurn, PlanItem } from '../../types/agent'
import { BUILDING_DETAIL_LEVELS } from '../../types/agent'
import { useAgentStore } from '../../stores/agentStore'

const props = defineProps<{ turn: AgentTurn }>()
const agentStore = useAgentStore()
const pendingProgress = computed(() => {
  if (agentStore.connectionStatus !== 'connected') return '等待连接恢复后查询任务…'
  return (props.turn.session_id === agentStore.currentSessionId
    && agentStore.isProcessing && agentStore.currentStep) || '正在确认 Agent 请求…'
})
const clock = ref(Date.now())
const planWindowOpen = ref(false)
const planWindowMinimized = ref(false)
const planAutoOpenedForRequest = ref('')
let timer: number | undefined

const md = new MarkdownIt({ html: false, breaks: true, linkify: false })

const durationMs = computed(() => {
  const end = props.turn.completed_at || clock.value
  return Math.max(0, end - props.turn.started_at)
})

const summaryTitle = computed(() => {
  if (props.turn.status === 'running') return '正在处理'
  if (props.turn.status === 'stopped') return '已停止'
  if (props.turn.status === 'waiting_review') return '等待用户确认'
  if (props.turn.status === 'error') return '处理未完成'
  return '处理完成'
})

const summaryMeta = computed(() => {
  const completed = props.turn.steps.filter(step => step.status === 'done').length
  const total = props.turn.steps.length
  const duration = formatDuration(durationMs.value)
  if (total) return `${completed}/${total} 步 · ${duration}`
  return props.turn.status === 'running' ? `准备中 · ${duration}` : duration
})

const validationErrorCount = computed(() =>
  props.turn.validation_steps.filter(step => step.status === 'error').length,
)

const designMaterialConcept = computed(() => {
  const plan = props.turn.design_document?.decisions.materials.resolved_plan
  return typeof plan?.concept === 'string' ? plan.concept : ''
})

// decisions 是带标签联合：模板必须先按 kind 收窄再读字段。
// 直接读 decisions.massing 在物件方案上会抛异常（那支根本没有 massing）。
const architectureDecisions = computed(() => {
  const decisions = props.turn.design_document?.decisions
  return decisions?.kind === 'architecture' ? decisions : null
})

const objectDecisions = computed(() => {
  const decisions = props.turn.design_document?.decisions
  return decisions?.kind === 'object' ? decisions : null
})

const objectCount = computed(() =>
  (objectDecisions.value?.objects ?? []).reduce((total, item) => total + (item.count ?? 0), 0),
)

watch(
  () => props.turn.plan,
  (plan) => {
    if (
      plan
      && props.turn.status === 'running'
      && planAutoOpenedForRequest.value !== props.turn.request_id
    ) {
      planWindowOpen.value = true
      planAutoOpenedForRequest.value = props.turn.request_id
    }
  },
  { immediate: true },
)

function designStatusLabel(status: string): string {
  return ({ draft: '草案', approved: '已确定', compiled: '已编译' } as Record<string, string>)[status] || status
}

const planCounts = computed(() => {
  const items = props.turn.plan?.items || []
  return {
    total: items.length,
    ended: items.filter(item => isPlanItemEnded(item)).length,
  }
})

const markerCounts = computed(() => {
  const items = (props.turn.plan?.items || []).filter(item => item.params?.design_markers)
  return {
    total: items.reduce((sum, item) => sum + (item.params?.implementation_summary?.total ?? item.target?.marker_ids?.length ?? 0), 0),
    implemented: items.reduce((sum, item) => sum + (item.params?.implementation_summary?.implemented ?? 0), 0),
    abandoned: items.reduce((sum, item) => sum + (item.params?.implementation_summary?.abandoned ?? 0), 0),
  }
})

function isPlanItemEnded(item: PlanItem): boolean {
  return ['done', 'abandoned', 'skipped', 'unsupported'].includes(item.status)
}

function planItemState(item: PlanItem): string {
  return item.params?.implementation_summary?.abandoned ? 'abandoned' : item.status
}

const planShortfall = computed(() =>
  (props.turn.plan?.items || []).filter(item => !isPlanItemEnded(item)),
)

const planBatchCount = computed(() =>
  (props.turn.plan?.items || []).filter(item => item.op === 'generate').length,
)

const planParallelGroups = computed(() => new Set(
  (props.turn.plan?.items || [])
    .map(item => item.params?.parallel_group)
    .filter((group): group is string => Boolean(group)),
).size)

function planItemMark(status: string): string {
  return ({
    pending: '·',
    ready: '·',
    blocked: '·',
    done: '✓',
    abandoned: '!',
    skipped: '–',
    unsupported: '?',
  } as Record<string, string>)[status] || '·'
}

function itemStep(item: PlanItem) {
  return props.turn.steps.find(step => step.node === `plan:${item.id}`)
}

function planItemDetail(item: PlanItem): string {
  const evidence = item.run?.evidence || ''
  const attempts = item.run?.attempts ? `（已尝试 ${item.run.attempts} 次）` : ''
  const strategy = String(item.params?.batch_reason || item.params?.reason || '')
  if (props.turn.status === 'stopped' && item.status !== 'done') return evidence || '任务已停止，未继续执行'
  return evidence || `${strategy}${attempts}` || attempts || '等待执行'
}

function planExecutionLabel(item: PlanItem): string {
  if (item.op !== 'generate') return ''
  const batchSize = Number(item.target?.batch_size || 1)
  const batch = batchSize > 1 ? `一次批量 ${batchSize} 个` : '单批次生成'
  const group = item.params?.parallel_group
  if (group && item.params?.design_markers) return `${batch} · 最多 3 项并发`
  return group ? `${batch} · 并发组 ${group}` : `${batch} · 串行`
}

function renderMarkdown(content: string): string {
  return md.render(content)
}

function statusLabel(status: string): string {
  return ({ running: '进行中', done: '完成', skipped: '跳过', error: '失败', stopped: '已停止' } as Record<string, string>)[status] || status
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
}

onMounted(() => {
  timer = window.setInterval(() => { clock.value = Date.now() }, 1000)
})

onUnmounted(() => {
  if (timer !== undefined) window.clearInterval(timer)
})
</script>

<style scoped>
.execution-panel {
  width: min(88%, 760px);
  margin: -8px 0 2px;
  color: var(--studio-text);
  border-left: 2px solid var(--studio-accent-border);
}

.execution-summary,
.step-summary {
  list-style: none;
  cursor: pointer;
  user-select: none;
}

.execution-summary::-webkit-details-marker,
.step-summary::-webkit-details-marker {
  display: none;
}

.execution-summary {
  min-height: 34px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  font-size: 12px;
  border-radius: 0 8px 8px 0;
  background: var(--studio-hover);
}

.execution-summary:hover {
  background: var(--studio-hover);
}

.status-mark {
  width: 18px;
  height: 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--studio-accent);
  font-weight: 700;
}

.status-mark.status-error {
  color: var(--studio-danger);
}

.status-mark.status-waiting_review {
  color: var(--studio-orange);
}

.summary-title {
  color: var(--studio-text);
  font-weight: 600;
}

.summary-meta {
  color: var(--studio-muted);
}

.plan-window-toggle {
  margin-left: auto;
  padding: 2px 7px;
  color: var(--studio-accent);
  border: 1px solid var(--studio-accent-border);
  border-radius: 5px;
  background: var(--studio-hover);
  font-size: 10px;
  cursor: pointer;
}

.plan-window-toggle:hover {
  background: var(--studio-hover);
}

.summary-chevron {
  margin-left: auto;
  color: var(--studio-muted);
  transition: transform .18s;
}

.plan-window-toggle+.summary-chevron {
  margin-left: 0;
}

.execution-panel[open]>.execution-summary .summary-chevron {
  transform: rotate(90deg);
}

.spinner {
  width: 12px;
  height: 12px;
  border: 2px solid var(--studio-accent-border);
  border-top-color: var(--studio-accent-border);
  border-radius: 50%;
  animation: spin .8s linear infinite;
}

.execution-body {
  padding: 5px 8px 8px 16px;
}

.execution-plan-review {
  display: grid;
  gap: 8px;
  margin: 4px 0 10px;
  padding: 10px;
  border: 1px solid var(--studio-accent-border);
  border-radius: 7px;
  background: var(--studio-hover);
}

.plan-floating-window {
  position: fixed;
  z-index: 2400;
  right: 22px;
  bottom: 86px;
  width: min(420px, calc(100vw - 32px));
  max-height: min(68vh, 720px);
  overflow: hidden;
  color: var(--studio-text);
  border: 1px solid var(--studio-accent-border);
  border-radius: 12px;
  background: var(--studio-glass-dense);
  box-shadow: var(--studio-glass-shadow);
  backdrop-filter: var(--glass-filter);
}

.plan-floating-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 12px;
  border-bottom: 1px solid var(--studio-border);
  background: linear-gradient(135deg, var(--studio-hover), var(--studio-hover));
}

.plan-floating-header>div:first-child {
  display: grid;
  gap: 2px;
}

.plan-floating-header strong {
  color: var(--studio-text);
  font-size: 13px;
}

.plan-floating-header span {
  color: var(--studio-accent);
  font-size: 10px;
}

.plan-floating-actions {
  display: flex;
  gap: 5px;
}

.plan-floating-actions button {
  min-height: 24px;
  padding: 2px 7px;
  color: var(--studio-muted);
  border: 1px solid var(--studio-border);
  border-radius: 5px;
  background: var(--studio-hover);
  font-size: 10px;
  cursor: pointer;
}

.plan-floating-actions button:hover {
  background: var(--studio-hover);
}

.plan-floating-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  padding: 9px 11px 3px;
}

.plan-floating-meta span {
  padding: 2px 6px;
  color: var(--studio-accent);
  border-radius: 4px;
  background: var(--studio-hover);
  font-size: 9.5px;
}

.plan-floating-window>.plan-change-summary {
  padding: 6px 11px 0;
}

.plan-floating-tasks {
  max-height: calc(min(68vh, 720px) - 104px);
  overflow-y: auto;
  padding: 7px 10px 11px;
  scrollbar-width: thin;
}

.plan-execution-mode {
  color: var(--studio-accent) !important;
}

@media (max-width: 720px) {
  .plan-floating-window {
    right: 8px;
    bottom: 76px;
    width: calc(100vw - 16px);
    max-height: 62vh;
  }
}

.design-review {
  display: grid;
  gap: 8px;
  margin: 4px 0 10px;
  padding: 10px;
  border: 1px solid var(--studio-accent-border);
  border-radius: 7px;
  background: var(--studio-hover);
}

.design-concept {
  color: var(--studio-text);
  font-size: 11px;
  line-height: 1.5;
}

.design-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.design-facts span,
.design-quota span {
  padding: 2px 6px;
  color: var(--studio-muted);
  border-radius: 4px;
  background: var(--studio-hover);
  font-size: 10px;
}

.design-details {
  color: var(--studio-muted);
  font-size: 10.5px;
}

.design-details>summary {
  cursor: pointer;
  color: var(--studio-muted);
}

.design-details>div {
  padding-top: 4px;
}

.design-details strong {
  color: var(--studio-accent);
  font-size: 9.5px;
}

.design-quota {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

/* 物件方案：逐件列出"做几个、多大、怎么摆"——审核要看的正是这三件事。 */
.design-objects {
  display: grid;
  gap: 3px;
}

.design-object {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--studio-hover);
}

.object-name {
  color: var(--studio-text);
  font-size: 10.5px;
}

.object-size {
  color: var(--studio-muted);
  font-size: 10px;
}

.object-placement {
  color: var(--studio-muted);
  font-size: 10px;
}

.execution-plan-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.execution-plan-header strong {
  color: var(--studio-text);
  font-size: 12px;
}

.execution-plan-header span {
  color: var(--studio-muted);
  font-size: 10.5px;
}

/* 条目状态配色与后端 PlanStatus 一一对应（§2.6 计划态） */
.plan-change-summary {
  display: grid;
  gap: 2px;
  color: var(--studio-muted);
  font-size: 10px;
}

.plan-change-summary strong {
  color: var(--studio-text);
  font-size: 10.5px;
}

.dynamic-plan-tasks {
  display: grid;
  gap: 5px;
}

.dynamic-plan-task {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  gap: 7px;
  align-items: start;
  padding: 8px;
  border: 1px solid var(--studio-accent-border);
  border-radius: 6px;
  background: var(--studio-hover);
}

.dynamic-plan-task.plan-ready {
  border-color: var(--studio-accent-border);
  background: var(--studio-hover);
}

.dynamic-plan-task.plan-running {
  border-color: var(--studio-accent-border);
}

.plan-item-thinking {
  grid-column: 1 / -1;
  min-width: 0;
  color: var(--studio-muted);
  font-size: 11px;
}

.plan-item-thinking>summary {
  cursor: pointer;
  padding: 3px 0;
}

.plan-item-thinking .thinking-content {
  max-height: 240px;
  overflow-y: auto;
  overflow-wrap: anywhere;
  padding: 5px 0;
}

.plan-item-reasoning {
  border-top: 1px solid var(--studio-border);
}

.dynamic-plan-task.plan-done .plan-step-mark {
  color: var(--studio-accent);
}

.dynamic-plan-task.plan-abandoned .plan-step-mark {
  color: var(--studio-danger);
}

.dynamic-plan-task.plan-unsupported .plan-step-mark {
  color: var(--studio-orange);
}

.dynamic-plan-task .plan-step-main small {
  white-space: normal;
}

.plan-phase {
  color: var(--studio-accent);
  font-size: 9.5px;
  white-space: nowrap;
}

.plan-step-mark {
  color: var(--studio-accent);
  font-weight: 700;
}

.plan-step-main {
  display: grid;
  min-width: 0;
  gap: 2px;
}

.plan-step-main strong {
  color: var(--studio-text);
  font-size: 11px;
}

.plan-step-main small {
  overflow: hidden;
  color: var(--studio-muted);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.interruption-notice {
  margin: 4px 0 8px;
  padding: 7px 9px;
  color: var(--studio-danger);
  background: rgba(166, 78, 60, 0.08);
  border-radius: 6px;
  font-size: 11px;
}

.execution-step {
  border-bottom: 1px solid var(--studio-border);
}

.step-summary {
  min-height: 32px;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.step-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--studio-surface);
}

.step-dot.status-running {
  background: var(--studio-hover);
  box-shadow: 0 0 0 3px rgba(41, 76, 61, 0.12);
}

.step-dot.status-done {
  background: var(--studio-hover);
}

.step-dot.status-error {
  background: rgba(166, 78, 60, 0.08);
}

.step-dot.status-stopped {
  background: var(--studio-surface);
}

.step-dot.status-skipped {
  background: var(--studio-hover);
}

.step-label {
  color: var(--studio-text);
  font-weight: 550;
  white-space: nowrap;
}

.step-detail {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--studio-muted);
}

.step-state {
  margin-left: auto;
  color: var(--studio-muted);
  font-size: 10.5px;
  white-space: nowrap;
}

.step-thinking {
  margin: 0 0 8px 14px;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--studio-hover);
  color: var(--studio-muted);
}

.thinking-label {
  margin-bottom: 5px;
  color: var(--studio-muted);
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: .06em;
}

.thinking-content {
  font-size: 11.5px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.thinking-content :deep(p) {
  margin: 3px 0;
}

.thinking-content :deep(ul),
.thinking-content :deep(ol) {
  margin: 4px 0;
  padding-left: 18px;
}

.thinking-content :deep(code) {
  color: var(--studio-orange);
  font-family: Consolas, monospace;
}

.step-diagnostics,
.metrics-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin: 0 0 8px 14px;
  color: var(--studio-muted);
  font-size: 10.5px;
}

.rag-trace {
  flex-basis: 100%;
}

.rag-trace>summary {
  cursor: pointer;
  color: var(--studio-muted);
}

.rag-hit {
  display: grid;
  grid-template-columns: minmax(100px, 1fr) minmax(120px, 1.4fr);
  gap: 8px;
  padding: 3px 0 0 10px;
}

.rag-hit span:last-child {
  overflow: hidden;
  color: var(--studio-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.validation-details,
.developer-details {
  margin-top: 7px;
  padding-top: 7px;
  border-top: 1px solid var(--studio-border);
  color: var(--studio-muted);
  font-size: 11px;
}

.validation-details>summary,
.developer-details>summary {
  cursor: pointer;
}

.validation-error,
.validation-line.status-error {
  color: var(--studio-danger);
}

.validation-line {
  padding: 3px 0 0 12px;
  color: var(--studio-muted);
}

.validation-line.status-warn {
  color: var(--studio-orange);
}

.validation-line.status-ok {
  color: var(--studio-accent);
}

.execution-empty {
  padding: 8px 0;
  color: var(--studio-muted);
  font-size: 11px;
}

.metrics-grid {
  margin: 7px 0 0 12px;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>

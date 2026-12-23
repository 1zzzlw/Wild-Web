<template>
  <div class="ai-chat-panel">
    <div class="content-toolbar">
      <div class="content-filters" role="group" aria-label="对话内容筛选">
        <button
          v-for="filter in contentFilters"
          :key="filter.value"
          type="button"
          :class="['content-filter', { active: contentFilter === filter.value }]"
          :aria-pressed="contentFilter === filter.value"
          @click="contentFilter = filter.value"
        >{{ filter.label }}</button>
      </div>
      <div class="content-locators">
        <select
          v-if="importantTurn?.steps.length"
          v-model="selectedStepNode"
          class="step-selector"
          aria-label="跳转到执行节点"
          @change="jumpToSelectedStep"
        >
          <option value="">跳转节点…</option>
          <option v-for="step in importantTurn.steps" :key="step.node" :value="step.node">
            {{ step.status === 'error' ? '! ' : step.status === 'running' ? '→ ' : '' }}{{ step.label }}
          </option>
        </select>
        <button
          v-if="importantTurn"
          type="button"
          class="locate-turn-button"
          :title="`定位到${importantTurnLabel}`"
          @click="jumpToImportantTurn"
        >定位：{{ importantTurnLabel }}</button>
      </div>
    </div>

    <div class="messages-container" ref="messagesRef">
      <div class="messages-timeline" ref="timelineRef">
      <!-- 所有模式共用同一条时间线；执行过程绑定到发起它的用户消息。 -->
      <template v-for="message in agentStore.session.messages" :key="message.id">
        <div v-if="shouldShowMessage()" :class="['message', message.role]">
          <div class="message-header">
            <span class="message-role">{{ getRoleLabel(message.role) }}</span>
            <span class="message-time">{{ formatTime(message.timestamp) }}</span>
          </div>
          <div class="message-content" v-html="renderMarkdown(message)"></div>
          <div
            v-if="message.role === 'agent' && (message.cited_chunk_ids?.length || message.evidence_status === 'insufficient')"
            class="rag-evidence"
          >
            <span class="rag-evidence-title">
              {{ message.evidence_status === 'insufficient' ? '知识库证据不足' : '知识库引用' }}
            </span>
            <code
              v-for="chunkId in message.cited_chunk_ids || []"
              :key="chunkId"
              class="rag-chunk-id"
              :title="chunkId"
            >{{ chunkId }}</code>
          </div>
          <div v-if="agentEnabled && message.role === 'agent' && message.request_id && !message.patch" class="rag-feedback">
            <span>这个回答有帮助吗？</span>
            <button
              type="button"
              class="feedback-button"
              :class="{ active: message.feedback_rating === 'up' }"
              :disabled="message.feedback_pending || Boolean(message.feedback_rating)"
              title="有帮助"
              @click="handleRagFeedback(message, 'up')"
            >👍</button>
            <button
              type="button"
              class="feedback-button"
              :class="{ active: message.feedback_rating === 'down' }"
              :disabled="message.feedback_pending || Boolean(message.feedback_rating)"
              title="没有帮助"
              @click="handleRagFeedback(message, 'down')"
            >👎</button>
            <span v-if="message.feedback_pending" class="feedback-status">提交中…</span>
            <span v-else-if="message.feedback_error" class="feedback-error">{{ message.feedback_error }}</span>
          </div>
          <div v-if="message.patch" class="message-patch">
            <div class="patch-summary">{{ message.patch.summary }}</div>
            <div v-if="getMaterialTunings(message).length" class="material-tuning-list">
              <div v-for="tuning in getMaterialTunings(message)" :key="`${tuning.id}:${tuning.newName}`" class="material-tuning-item">
                <div class="material-tuning-title">
                  {{ tuning.id }} · {{ tuning.field }} · {{ tuning.sourceName || '当前材质' }} → {{ tuning.newName }}
                </div>
                <div class="material-tuning-values">{{ tuning.values }}</div>
                <div v-if="tuning.rationale" class="material-tuning-reason">{{ tuning.rationale }}</div>
              </div>
            </div>
            <div class="patch-actions">
              <el-button
                class="patch-btn"
                size="small"
                :disabled="getPatchStatus(message) !== 'pending'"
                :loading="getPatchStatus(message) === 'applying'"
                @click="handleApplyPatch(message)"
              >
                {{ getPatchActionLabel(message) }}
              </el-button>
              <el-button
                v-if="message.patch.requires_confirmation && getPatchStatus(message) === 'pending'"
                class="patch-btn reject-btn"
                size="small"
                @click="handleRejectPatch(message)"
              >
                拒绝
              </el-button>
              </div>
            </div>
        </div>
        <AgentExecutionPanel
          v-if="message.role === 'user' && agentStore.getTurnForMessage(message)?.user_message_id === message.id"
          v-show="shouldShowExecution(agentStore.getTurnForMessage(message)!)"
          :id="turnDomId(agentStore.getTurnForMessage(message)!)"
          :turn="agentStore.getTurnForMessage(message)!"
        />
      </template>

      <div v-if="visibleContentCount === 0" class="content-empty">
        {{ agentStore.currentSessionId ? '当前筛选条件下没有内容' : '描述你想设计的建筑，发送消息后将自动创建会话。' }}
      </div>

      <!-- 兼容没有 request_id 的旧后端事件。 -->
      <div v-if="agentStore.isProcessing && !hasRunningTurn" class="processing">
        <el-icon class="processing-icon is-loading">
          <Loading />
        </el-icon>
        <span>{{ agentStore.currentStep || '处理中...' }}</span>
      </div>

      <!-- Blueprint 加载成功 -->
      <div v-if="agentStore.blueprintLoaded" class="success-indicator">
        <el-icon class="success-icon">
          <CircleCheckFilled />
        </el-icon>
        <span>Blueprint 已加载到场景</span>
      </div>
      </div>
    </div>

    <button v-if="isUserScrolling" class="jump-latest" type="button" @click="resumeAutoScroll">
      回到最新
    </button>

    <!-- 连接状态栏 -->
    <div class="connection-bar" :class="connectionStatusClass">
      <el-icon v-if="connectionIcon" class="connection-icon">
        <component :is="connectionIcon" />
      </el-icon>
      <span class="connection-text">{{ connectionStatusText }}</span>
      <div class="detail-level-control">
        <span>粒度</span>
        <el-select :key="agentStore.detailLevel" :model-value="agentStore.detailLevel" size="small"
          aria-label="建筑设计粒度" popper-class="agent-detail-level-dropdown"
          :offset="6"
          :disabled="agentStore.isProcessing" @change="handleDetailLevelChange">
          <el-option v-for="level in BUILDING_DETAIL_LEVELS" :key="level.value"
            :value="level.value" :label="level.label" />
        </el-select>
      </div>
      <div class="thinking-toggle" title="默认关闭；只控制建筑图纸和物件方案设计，规划、构件实现与修复均关闭思考">
        <span>设计思考</span>
        <el-switch :model-value="agentStore.thinkingMode" size="small" aria-label="设计节点思考"
          :disabled="agentStore.isProcessing" @change="handleThinkingModeChange" />
      </div>
      <div class="shader-toggle"
        :title="agentStore.proceduralMaterialsEnabled ? '已允许 AI 自动生成程序化纹理 Shader' : '默认关闭；开启后 AI 才能自动生成程序化纹理 Shader'">
        <span>Shader</span>
        <el-switch :model-value="agentStore.proceduralMaterialsEnabled" size="small"
          :disabled="agentStore.isProcessing" @change="handleProceduralMaterialsChange" />
      </div>
      <el-button v-if="agentEnabled && auth.canEdit && agentStore.connectionStatus === 'disconnected'"
        text size="small" class="reconnect-btn"
        @click="handleReconnect">
        重新连接
      </el-button>
    </div>

    <!-- 输入框 -->
    <div class="input-container">
      <el-input v-model="inputText" type="textarea" :placeholder="inputPlaceholder" :rows="3" resize="none"
        :disabled="!agentEnabled"
        @keydown.enter.ctrl="handleSend" />
      <el-button class="send-btn" :class="{ 'stop-btn': activeTurn }"
        @click="activeTurn ? handleStop() : handleSend()"
        :disabled="activeTurn ? !canStop : !canSend" :title="sendButtonTitle">
        <el-icon v-if="activeTurn?.stop_requested" class="is-loading">
          <Loading />
        </el-icon>
        <span v-else-if="activeTurn" class="stop-icon" aria-hidden="true" />
        <el-icon v-else>
          <Promotion />
        </el-icon>
        <span>{{ activeTurn ? (activeTurn.stop_requested ? '停止中…' : '停止') : '发送' }}</span>
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { ElNotification } from 'element-plus'
import MarkdownIt from 'markdown-it'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import css from 'highlight.js/lib/languages/css'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import 'highlight.js/styles/vs2015.css'
import {
  Loading, Promotion, Connection, Link, WarningFilled, CircleCheckFilled,
} from '@element-plus/icons-vue'
import { useAgentStore } from '../../stores/agentStore'
import { useAuthStore } from '../../stores/authStore'
import { useSceneStore } from '../../stores/sceneStore'
import { agentBridge } from '../../agent/agentBridge'
import { agentEnabled, submitRagFeedback } from '../../services/agentApi'
import AgentExecutionPanel from './AgentExecutionPanel.vue'
import type { AgentTurn, BuildingDetailLevel, ChatMessage } from '../../types/agent'
import { BUILDING_DETAIL_LEVELS } from '../../types/agent'

function handleDetailLevelChange(value: BuildingDetailLevel) {
  agentStore.setDetailLevel(value)
}

hljs.registerLanguage('bash', bash)
hljs.registerLanguage('css', css)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('json', json)
hljs.registerLanguage('markdown', markdown)
hljs.registerLanguage('python', python)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('xml', xml)

// ── Markdown 渲染 ──
const md = new MarkdownIt({
  html: false,
  breaks: true,
  linkify: true,
  highlight(str: string, lang: string): string {
    if (lang && hljs.getLanguage(lang)) {
      try {
        return `<pre class="hljs"><code>${hljs.highlight(str, { language: lang, ignoreIllegals: true }).value}</code></pre>`
      } catch { /* fallthrough */ }
    }
    return `<pre class="hljs"><code>${md.utils.escapeHtml(str)}</code></pre>`
  },
})

// 每条消息只保留当前文本的解析结果；消息离开会话后可以连同缓存一起回收。
let markdownCache = new WeakMap<ChatMessage, { content: string; html: string }>()

function renderMarkdown(message: ChatMessage): string {
  const cached = markdownCache.get(message)
  if (cached?.content === message.content) return cached.html
  const html = md.render(message.content)
  markdownCache.set(message, { content: message.content, html })
  return html
}

function clearMarkdownCache(): void {
  markdownCache = new WeakMap()
}

const agentStore = useAgentStore()
watch(() => agentStore.currentSessionId, () => {
  clearMarkdownCache()
  resumeAutoScroll()
})
const auth = useAuthStore()
const sceneStore = useSceneStore()
const inputText = ref('')
const messagesRef = ref<HTMLElement | null>(null)
const timelineRef = ref<HTMLElement | null>(null)
const sessionHint = ref('')
const selectedStepNode = ref('')
type ContentFilter = 'all' | 'conversation' | 'execution' | 'review' | 'errors'
const contentFilter = ref<ContentFilter>('all')
const contentFilters: Array<{ value: ContentFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'conversation', label: '对话' },
  { value: 'execution', label: '执行' },
  { value: 'review', label: '待审核' },
  { value: 'errors', label: '错误' },
]

function hasTurnError(turn: AgentTurn): boolean {
  return turn.status === 'error'
    || (turn.steps || []).some(step => step.status === 'error')
    || (turn.validation_steps || []).some(step => step.status === 'error')
}

function shouldShowMessage(): boolean {
  return contentFilter.value === 'all' || contentFilter.value === 'conversation'
}

function shouldShowExecution(turn: AgentTurn): boolean {
  if (contentFilter.value === 'all' || contentFilter.value === 'execution') return true
  if (contentFilter.value === 'review') return turn.status === 'waiting_review'
  if (contentFilter.value === 'errors') return hasTurnError(turn)
  return false
}

const visibleContentCount = computed(() => {
  const messageCount = shouldShowMessage() ? agentStore.session.messages.length : 0
  const turnCount = agentStore.currentTurns.filter(shouldShowExecution).length
  return messageCount + turnCount
})

const importantTurn = computed(() => {
  const turns = [...agentStore.currentTurns].reverse()
  return turns.find(turn => turn.status === 'waiting_review')
    || turns.find(turn => turn.status === 'error')
    || turns.find(turn => turn.status === 'running')
    || turns[0]
})

const importantTurnLabel = computed(() => {
  if (importantTurn.value?.status === 'waiting_review') return '待审核任务'
  if (importantTurn.value?.status === 'error') return '失败任务'
  if (importantTurn.value?.status === 'running') return '当前任务'
  return '最近任务'
})

function turnDomId(turn: AgentTurn): string {
  return `agent-turn-${turn.turn_id}`
}

function stepDomId(turn: AgentTurn, node: string): string {
  return `agent-step-${turn.turn_id}-${node}`
}

function revealTimelineTarget(target: HTMLElement | null) {
  if (!target) return
  target.closest('details.execution-panel')?.setAttribute('open', '')
  if (target.matches('details')) target.setAttribute('open', '')
  target.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function jumpToImportantTurn() {
  const turn = importantTurn.value
  if (!turn) return
  contentFilter.value = 'all'
  isUserScrolling.value = true
  void nextTick(() => {
    revealTimelineTarget(document.getElementById(turnDomId(turn)))
  })
}

function jumpToSelectedStep() {
  const turn = importantTurn.value
  const node = selectedStepNode.value
  if (!turn || !node) return
  contentFilter.value = 'all'
  isUserScrolling.value = true
  void nextTick(() => {
    revealTimelineTarget(document.getElementById(stepDomId(turn, node)))
    selectedStepNode.value = ''
  })
}

// 用户滚动检测
const isUserScrolling = ref(false)
const activeTurn = computed(() =>
  [...agentStore.currentTurns].reverse().find(turn => turn.status === 'running')
)
const hasRunningTurn = computed(() => Boolean(activeTurn.value))
const canStop = computed(() => agentEnabled && Boolean(activeTurn.value && !activeTurn.value.stop_requested)
  && agentStore.connectionStatus === 'connected')
const inputPlaceholder = computed(() => {
  if (!agentEnabled) return 'Agent 功能已关闭'
  return auth.hasQuota('ai') ? '输入您的建筑需求...' : '今日 AI 次数已用完，明日北京时间零点恢复'
})

let scrollFrame: number | null = null
let timelineResizeObserver: ResizeObserver | null = null

// 所有流式内容只使用主消息区这一层滚动。等 DOM 和 Markdown 完成布局后再贴底，
// 避免连续 thinking_delta 到达时 scrollHeight 仍是上一帧的值。
function scrollToBottom(force = false) {
  if (!force && isUserScrolling.value) return

  void nextTick().then(() => {
    if (!force && isUserScrolling.value) return
    if (scrollFrame !== null) window.cancelAnimationFrame(scrollFrame)
    scrollFrame = window.requestAnimationFrame(() => {
      scrollFrame = null
      const container = messagesRef.value
      if (!container || (!force && isUserScrolling.value)) return
      container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
    })
  })
}

// 检测用户是否在滚动
function handleUserScroll() {
  if (!messagesRef.value) return

  const container = messagesRef.value
  const isAtBottom = container.scrollHeight - container.scrollTop - container.clientHeight <= 80

  isUserScrolling.value = !isAtBottom
}

function resumeAutoScroll() {
  isUserScrolling.value = false
  scrollToBottom(true)
}

// 消息或流水线步骤有变化时自动滚动（只在必要时触发）
watch(() => agentStore.session.messages.length, () => scrollToBottom(), { flush: 'post' })
watch(() => agentStore.blueprintLoaded, () => scrollToBottom(), { flush: 'post' })
watch(
  () => agentStore.currentTurns.map(turn =>
    `${turn.turn_id}:${turn.status}:${turn.steps.length}:${turn.steps.map(step => step.thinking.length + ':' + (step.reasoning || '').length).join(',')}`
  ).join('|'),
  () => scrollToBottom(),
  { flush: 'post' },
)

// ---------- 发送 ----------
const canSend = computed(() =>
  agentEnabled && inputText.value.trim().length > 0
  && agentStore.connectionStatus === 'connected'
  && !hasRunningTurn.value
  && auth.hasQuota('ai')
  && !!sceneStore.document && !sceneStore.isLoading && !sceneStore.isCommitting && !sceneStore.isReconstructing
)

const sendButtonTitle = computed(() => {
  if (!agentEnabled) return 'Agent 功能已关闭'
  if (agentStore.connectionStatus !== 'connected') return '未连接到 Agent 服务'
  if (activeTurn.value?.stop_requested) return '正在停止并保存已有记录…'
  if (activeTurn.value) return '停止当前任务并保存已有记录'
  if (!auth.hasQuota('ai')) return '今日 AI 次数已用完，明日北京时间零点恢复'
  return '发送 (Ctrl+Enter)'
})

function handleSend() {
  if (!canSend.value) return
  const message = inputText.value.trim()
  resumeAutoScroll()
  const requestId = agentBridge.sendUserMessage(message)
  if (requestId) inputText.value = ''
}

function handleStop() {
  if (canStop.value) agentBridge.stopCurrentGeneration()
}

function handleReconnect() {
  agentBridge.connect()
}

function handleProceduralMaterialsChange(value: boolean | string | number) {
  agentStore.setProceduralMaterialsEnabled(Boolean(value))
}

function handleThinkingModeChange(value: boolean | string | number) {
  agentStore.setThinkingMode(Boolean(value))
}

// ---------- 连接状态 ----------
const connectionIcon = computed(() => {
  switch (agentStore.connectionStatus) {
    case 'connected': return CircleCheckFilled
    case 'connecting':
    case 'reconnecting': return Connection
    case 'disconnected': return WarningFilled
    default: return Link
  }
})

const connectionStatusClass = computed(() => `status-${agentStore.connectionStatus}`)

const connectionStatusText = computed(() => {
  if (!agentEnabled) return 'Agent 功能已关闭'
  if (!auth.canEdit) return '登录后可使用 Agent'
  switch (agentStore.connectionStatus) {
    case 'connecting': return '正在连接 Agent 服务...'
    case 'connected': return 'Agent 服务已连接'
    case 'reconnecting': return '连接断开，正在重新连接...'
    case 'disconnected': return agentStore.networkError || '未连接到 Agent 服务'
    default: return '未知状态'
  }
})

// ---------- 通知 ----------
let previousStatus = agentStore.connectionStatus

watch(() => agentStore.connectionStatus, (newStatus) => {
  if (newStatus === previousStatus) return
  previousStatus = newStatus
  switch (newStatus) {
    case 'connected':
      ElNotification({ title: '已连接', message: 'Agent 服务连接成功', type: 'success', duration: 3000, offset: 64 })
      break
    case 'disconnected':
      if (agentStore.networkError)
        ElNotification({ title: '连接断开', message: agentStore.networkError, type: 'error', duration: 6000, offset: 64 })
      break
    case 'reconnecting':
      ElNotification({ title: '连接中断', message: '正在尝试重新连接...', type: 'warning', duration: 4000, offset: 64 })
      break
  }
})

watch(() => agentStore.networkError, (error) => {
  if (error)
    ElNotification({ title: '网络异常', message: error, type: 'error', duration: 8000, offset: 64 })
})

// 监听滚动事件
onMounted(() => {
  if (messagesRef.value) {
    messagesRef.value.addEventListener('scroll', handleUserScroll)
  }
  if (timelineRef.value && typeof ResizeObserver !== 'undefined') {
    timelineResizeObserver = new ResizeObserver(() => scrollToBottom())
    timelineResizeObserver.observe(timelineRef.value)
  }
  resumeAutoScroll()
})

onUnmounted(() => {
  clearMarkdownCache()
  if (messagesRef.value) {
    messagesRef.value.removeEventListener('scroll', handleUserScroll)
  }
  timelineResizeObserver?.disconnect()
  if (scrollFrame !== null) window.cancelAnimationFrame(scrollFrame)
})

watch(() => agentStore.blueprintLoaded, (loaded) => {
  if (loaded) setTimeout(() => agentStore.clearBlueprintLoaded(), 5000)
})

// ---------- 工具 ----------
function getRoleLabel(role: string) {
  return ({ user: '用户', agent: 'AI', system: '系统' } as Record<string, string>)[role] ?? role
}

function formatTime(ts: number) {
  return new Date(ts).toLocaleTimeString('zh-CN')
}

function getPatchStatus(message: ChatMessage): NonNullable<ChatMessage['patch_status']> {
  if (message.patch_status) return message.patch_status
  return agentStore.pendingPatch?.patch_id === message.patch?.patch_id
    ? 'pending'
    : 'expired'
}

function getPatchActionLabel(message: ChatMessage): string {
  return ({
    pending: '应用修改',
    applying: '正在应用',
    applied: '已应用',
    rejected: '已拒绝',
    expired: '已失效',
  } as const)[getPatchStatus(message)]
}

function getMaterialTunings(message: ChatMessage) {
  const labels: Record<string, string> = {
    baseColor: '基础色', roughness: '粗糙度', metallic: '金属度', albedo: '反照率',
    emissive: '自发光', opacity: '透明度', normalScale: '法线强度', uvScale: '纹理比例',
  }
  return (message.patch?.operations || [])
    .filter(operation => operation.op === 'tune_material')
    .map(operation => ({
      id: operation.id,
      field: operation.material_field || 'material',
      sourceName: operation.source_name,
      newName: operation.new_name,
      rationale: operation.rationale,
      values: Object.entries(operation.changes)
        .map(([key, value]) => {
          const format = (item: unknown) => Array.isArray(item) ? item.join(' × ') : String(item)
          const before = operation.before?.[key]
          return `${labels[key] || key}: ${before === undefined ? '' : `${format(before)} → `}${format(value)}`
        })
        .join('；'),
    }))
}

function setPatchStatus(
  message: ChatMessage,
  status: NonNullable<ChatMessage['patch_status']>,
) {
  // 兼容本次开发热更新前已经创建的旧 Pinia Store 实例。
  // 新实例通过 action 同步 localStorage；旧实例至少能立即更新按钮状态并避免运行时异常。
  if (typeof agentStore.setPatchMessageStatus === 'function' && message.patch) {
    agentStore.setPatchMessageStatus(message.patch.patch_id, status)
    return
  }
  message.patch_status = status
}

async function handleApplyPatch(message: ChatMessage) {
  const patch = message.patch
  if (!patch || getPatchStatus(message) !== 'pending') return
  setPatchStatus(message, 'applying')
  const ok = await sceneStore.applyPatch(patch)
  if (ok) {
    setPatchStatus(message, 'applied')
    agentStore.addSystemMessage('✅ 修改已应用到本地草稿，点击「保存」可更新服务器蓝图')
    agentStore.confirmPatch(patch.patch_id)
  } else {
    setPatchStatus(message, 'pending')
    agentStore.addSystemMessage('❌ 应用修改失败，可能版本已过期')
  }
}

function handleRejectPatch(message: ChatMessage) {
  const patch = message.patch
  if (!patch || getPatchStatus(message) !== 'pending') return
  setPatchStatus(message, 'rejected')
  agentStore.rejectPatch(patch.patch_id)
  agentStore.addSystemMessage('🚫 已拒绝该修改建议')
}

async function handleRagFeedback(message: ChatMessage, rating: 'up' | 'down') {
  if (!message.request_id || message.feedback_pending || message.feedback_rating) return
  const sessionId = agentStore.currentSessionId
  agentStore.setMessageFeedback(sessionId, message.id, {
    feedback_pending: true,
    feedback_error: undefined,
  })
  const ok = await submitRagFeedback(sessionId, message.request_id, rating)
  agentStore.setMessageFeedback(sessionId, message.id, ok
    ? { feedback_pending: false, feedback_rating: rating, feedback_error: undefined }
    : { feedback_pending: false, feedback_error: '提交失败，请稍后重试' })
  if (!ok) {
    ElNotification({
      title: '反馈提交失败',
      message: '没有找到对应的 RAG 追踪记录，请稍后重试。',
      type: 'warning',
      duration: 4000,
    })
  }
}

</script>

<style scoped>
/* ── 基础变量 ── */
.ai-chat-panel {
  --bg-primary: color-mix(in srgb, var(--studio-surface) 50%, transparent);
  --bg-secondary: var(--studio-surface);
  --bg-tertiary: var(--studio-surface);
  --bg-hover: var(--studio-hover);
  --border: var(--studio-border);
  --border-strong: var(--studio-border);
  --text-primary: var(--studio-text);
  --text-secondary: var(--studio-muted);
  --text-muted: var(--studio-muted);
  --accent: var(--studio-accent);
  --accent-soft: var(--studio-hover);
  --accent-border: var(--studio-accent-border);
  --success: var(--studio-success);
  --warn: var(--studio-orange);
  --error: var(--studio-danger);
  --user-bubble: var(--studio-hover);

  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  position: relative;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial,
    "Noto Sans", "PingFang SC", "Microsoft YaHei", sans-serif;
  line-height: 1.5;
}

/* ── 长内容导航：筛选对话、执行、审核和错误，不复制任何会话状态 ── */
.content-toolbar {
  min-height: 38px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-secondary);
}

.content-filters {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 3px;
  overflow-x: auto;
  scrollbar-width: none;
}

.content-filters::-webkit-scrollbar {
  display: none;
}

.content-locators {
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
}

.content-filter,
.locate-turn-button {
  height: 26px;
  flex-shrink: 0;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 11px;
  white-space: nowrap;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.content-filter {
  padding: 0 9px;
}

.content-filter:hover,
.locate-turn-button:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.content-filter.active {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--studio-accent);
}

.locate-turn-button {
  padding: 0 8px;
  border-color: var(--border-strong);
  color: var(--text-secondary);
}

.step-selector {
  width: min(150px, 24vw);
  height: 26px;
  padding: 0 24px 0 8px;
  overflow: hidden;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  outline: none;
  background: var(--bg-tertiary);
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.step-selector:focus-visible {
  border-color: var(--accent);
  outline: 1px solid var(--accent);
}

.content-filter:focus-visible,
.locate-turn-button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

@media (max-width: 720px) {
  .locate-turn-button {
    display: none;
  }

  .step-selector {
    width: 112px;
  }
}

/* ── Messages Container ── */
.messages-container {
  flex: 1;
  overflow-y: auto;
  padding: 24px 20px;
  min-height: 0;
  overflow-anchor: none;
}

.messages-timeline {
  min-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

/* 底部锚定：内容少时对话贴底（输入上方），避免下方大片空白；
   内容溢出时该占位 flex 收缩为 0，正常滚动。 */
.messages-timeline::before {
  content: '';
  flex: 1 1 auto;
  min-height: 0;
}

.content-empty {
  align-self: center;
  padding: 18px;
  color: var(--text-muted);
  font-size: 12px;
}

/* ── Message Bubbles ── */
.message {
  padding: 12px 16px;
  border-radius: 12px;
  max-width: 85%;
  animation: msgIn 0.2s ease-out;
  line-height: 1.6;
}

.message.user {
  align-self: flex-end;
  background: var(--user-bubble);
  border: 1px solid var(--accent-border);
  border-bottom-right-radius: 4px;
}

.message.agent {
  align-self: flex-start;
  background: var(--bg-tertiary);
  border-bottom-left-radius: 4px;
}

/* ── System Message: 居中、降权、克制 ── */
.message.system {
  align-self: center;
  background: transparent;
  font-size: 11.5px;
  max-width: 70%;
  color: var(--text-muted);
  text-align: center;
  padding: 6px 16px;
  line-height: 1.5;
  display: flex;
  align-items: center;
  gap: 6px;
  animation: msgIn 0.25s ease-out;
}

.message.system .message-header {
  display: none;
}

.message.system::before {
  content: "✦";
  font-size: 9px;
  color: var(--studio-orange);
  flex-shrink: 0;
}

.message-header {
  display: flex;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 11px;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}

.message-role {
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-secondary);
}

.message-time {
  font-size: 10.5px;
  color: var(--text-muted);
}

.message-content {
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--text-primary);
}

.rag-evidence {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px dashed var(--border);
  font-size: 11px;
}

.rag-evidence-title {
  color: var(--text-muted);
}

.rag-chunk-id {
  max-width: 100%;
  overflow: hidden;
  padding: 2px 5px;
  border-radius: 3px;
  background: var(--studio-hover);
  color: var(--accent);
  font-family: 'JetBrains Mono', 'Consolas', monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rag-feedback {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 7px;
  font-size: 11px;
  color: var(--text-muted);
}

.feedback-button {
  padding: 1px 4px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  cursor: pointer;
  filter: grayscale(1);
  opacity: 0.65;
}

.feedback-button:hover:not(:disabled),
.feedback-button.active {
  border-color: var(--border-strong);
  background: var(--studio-hover);
  filter: none;
  opacity: 1;
}

.feedback-button:disabled {
  cursor: default;
}

.feedback-status {
  color: var(--text-secondary);
}

.feedback-error {
  color: var(--error);
}

@keyframes msgIn {
  from {
    opacity: 0;
    transform: translateY(6px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* ── Markdown ── */
.message-content :deep(h1),
.message-content :deep(h2),
.message-content :deep(h3),
.message-content :deep(h4) {
  margin: 12px 0 6px;
  font-weight: 600;
  line-height: 1.3;
}

.message-content :deep(h1) {
  font-size: 1.4em;
}

.message-content :deep(h2) {
  font-size: 1.25em;
  border-bottom: 1px solid var(--border);
  padding-bottom: 4px;
}

.message-content :deep(h3) {
  font-size: 1.1em;
}

.message-content :deep(h4) {
  font-size: 1em;
  color: var(--text-secondary);
}

.message-content :deep(p) {
  margin: 4px 0;
}

.message-content :deep(ul),
.message-content :deep(ol) {
  margin: 4px 0;
  padding-left: 20px;
}

.message-content :deep(li) {
  margin: 2px 0;
}

.message-content :deep(blockquote) {
  margin: 8px 0;
  padding: 4px 12px;
  border-left: 3px solid var(--accent);
  background: var(--studio-hover);
  color: var(--text-secondary);
}

.message-content :deep(code) {
  font-family: 'JetBrains Mono', 'Consolas', 'Menlo', monospace;
  font-size: 12px;
  background: var(--studio-hover);
  padding: 1px 5px;
  border-radius: 3px;
  color: var(--studio-danger);
}

.message-content :deep(pre.hljs) {
  margin: 8px 0;
  padding: 12px;
  background: var(--studio-bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  overflow-x: auto;
  font-size: 12px;
  line-height: 1.5;
}

.message-content :deep(pre.hljs code) {
  background: transparent;
  padding: 0;
  color: inherit;
}

.message-content :deep(table) {
  margin: 8px 0;
  border-collapse: collapse;
  font-size: 12px;
  width: 100%;
}

.message-content :deep(th),
.message-content :deep(td) {
  border: 1px solid var(--border);
  padding: 4px 8px;
  text-align: left;
}

.message-content :deep(th) {
  background: var(--bg-tertiary);
  font-weight: 600;
}

.message-content :deep(a) {
  color: var(--accent);
  text-decoration: none;
}

.message-content :deep(a:hover) {
  text-decoration: underline;
}

.message-content :deep(hr) {
  margin: 12px 0;
  border: none;
  border-top: 1px solid var(--border);
}

.message-content :deep(strong) {
  font-weight: 600;
  color: var(--text-primary);
}

.message-content :deep(em) {
  font-style: italic;
}

/* ── Patch ── */
.message-patch {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}

.patch-summary {
  font-size: 12px;
  color: var(--success);
  margin-bottom: 8px;
}

.material-tuning-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 8px;
}

.material-tuning-item {
  padding: 7px 8px;
  border-left: 2px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--studio-hover);
  font-size: 11px;
}

.material-tuning-title { color: var(--text-primary); }
.material-tuning-values { margin-top: 3px; color: var(--text-secondary); line-height: 1.5; }
.material-tuning-reason { margin-top: 3px; color: var(--text-muted); }

.patch-btn {
  padding: 4px 12px;
  font-size: 12px;
  border-radius: var(--radius-sm);
  background: var(--accent-soft);
  border: 1px solid var(--studio-accent-border);
  color: var(--accent);
  cursor: pointer;
  transition: all 0.15s;
}

.patch-btn:hover {
  background: var(--studio-hover);
}

.patch-actions {
  display: flex;
  gap: 8px;
}

.reject-btn {
  background: transparent;
  border: 1px solid var(--border-strong);
  color: var(--text-muted);
}

.reject-btn:hover {
  background: rgba(166, 78, 60, 0.08);
  color: var(--error);
  border-color: var(--studio-orange);
}

/* ── Processing ── */
.processing {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  background: var(--bg-tertiary);
  border-radius: 12px;
  font-size: 13px;
  color: var(--text-secondary);
  align-self: flex-start;
  border-bottom-left-radius: 4px;
}

.processing-icon {
  font-size: 15px;
  color: var(--accent);
}

/* ── Pipeline Stream ── */
.pipeline-stream {
  align-self: stretch;
  background: var(--bg-tertiary);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px 14px;
  font-size: 12px;
  font-family: 'JetBrains Mono', 'Consolas', monospace;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pipeline-stream-title {
  font-size: 10px;
  color: var(--text-muted);
  margin-bottom: 4px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.pipeline-line {
  line-height: 1.6;
  word-break: break-all;
  animation: fadeIn 0.2s ease-out;
}

.pipeline-line.status-ok {
  color: var(--success);
}

.pipeline-line.status-warn {
  color: var(--warn);
}

.pipeline-line.status-error {
  color: var(--error);
}

.pipeline-line.status-skip {
  color: var(--text-muted);
}

/* ── Thinking Stream ── */
.thinking-stream {
  align-self: stretch;
  background: var(--studio-hover);
  border: 1px solid var(--studio-accent-border);
  border-radius: 8px;
  padding: 12px 14px;
  font-size: 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.thinking-stream-title {
  color: var(--accent);
  font-size: 11px;
  letter-spacing: 0.04em;
  display: flex;
  justify-content: space-between;
}

.thinking-content {
  color: var(--text-secondary);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}

.thinking-notice {
  color: var(--warn);
}

.thinking-status.status-thinking {
  color: var(--accent);
}

.thinking-status.status-completed {
  color: var(--success);
}

.thinking-status.status-unsupported,
.thinking-status.status-error {
  color: var(--error);
}

@keyframes fadeIn {
  from {
    opacity: 0;
    transform: translateX(-4px);
  }

  to {
    opacity: 1;
    transform: translateX(0);
  }
}

/* ── Success Indicator ── */
.success-indicator {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  background: var(--studio-hover);
  border: 1px solid var(--studio-accent-border);
  border-radius: 8px;
  font-size: 13px;
  color: var(--success);
  align-self: stretch;
  animation: fadeInUp 0.35s ease-out;
}

.success-icon {
  font-size: 18px;
  flex-shrink: 0;
}

@keyframes fadeInUp {
  from {
    opacity: 0;
    transform: translateY(8px);
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* ── Connection Bar ── */
.connection-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 7px 16px;
  font-size: 11px;
  background: var(--bg-primary);
  flex-shrink: 0;
  border-top: 1px solid var(--border);
}

.connection-icon {
  font-size: 12px;
  flex-shrink: 0;
}

.connection-text {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-secondary);
}

.detail-level-control,
.thinking-toggle,
.shader-toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--text-muted);
  flex-shrink: 0;
  font-size: 11px;
  letter-spacing: 0.02em;
}

.detail-level-control :deep(.el-select) { width: 72px; }

.detail-level-control :deep(.el-select__wrapper) {
  background: var(--bg-secondary);
  box-shadow: 0 0 0 1px var(--border) inset;
  border-radius: 6px;
  font-size: 11px;
}

.detail-level-control :deep(.el-select__selected-item) { color: var(--text-primary); }
.detail-level-control :deep(.el-select__caret) { color: var(--text-muted); }
.detail-level-control :deep(.el-select__wrapper.is-focused) {
  box-shadow: 0 0 0 1px var(--accent) inset;
}

:global(.agent-detail-level-dropdown.el-popper) {
  --bg-secondary: var(--studio-surface);
  --bg-tertiary: var(--studio-surface);
  --border: var(--studio-border);
  --text-secondary: var(--studio-muted);
  --accent: var(--studio-accent);
  --el-bg-color-overlay: var(--bg-secondary);
  --el-border-color-light: var(--border);
  background: var(--bg-secondary);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 6px 20px rgba(41, 76, 61, 0.12);
  min-width: 72px;
}

:global(.agent-detail-level-dropdown.el-popper .el-popper__arrow::before) {
  background: var(--bg-secondary);
}

:global(.agent-detail-level-dropdown .el-select-dropdown__item) {
  color: var(--text-secondary);
  font-size: 12px;
  padding: 0 14px;
}

:global(.agent-detail-level-dropdown .el-select-dropdown__item.is-hovering) {
  background: var(--bg-tertiary);
}

:global(.agent-detail-level-dropdown .el-select-dropdown__item.is-selected) {
  color: var(--accent);
  background: var(--bg-tertiary);
}

.shader-toggle :deep(.el-switch.is-checked .el-switch__core),
.thinking-toggle :deep(.el-switch.is-checked .el-switch__core) {
  background: var(--accent);
  border-color: var(--accent);
}

.reconnect-btn {
  flex-shrink: 0;
  color: var(--accent);
  font-size: 11px;
  padding: 0 6px;
  height: auto;
}

.connection-bar.status-connected {
  color: var(--success);
}

.connection-bar.status-connecting,
.connection-bar.status-reconnecting {
  color: var(--warn);
}

.connection-bar.status-disconnected {
  color: var(--error);
}

/* ── Input ── */
.input-container {
  padding: 14px 16px;
  background: var(--bg-primary);
  border-top: 1px solid var(--border);
  display: flex;
  gap: 10px;
  flex-shrink: 0;
}

.input-container :deep(.el-textarea) {
  flex: 1;
}

.input-container :deep(.el-textarea__inner) {
  min-height: 76px;
  padding: 10px 14px;
  background: var(--bg-tertiary);
  border: 1px solid var(--border);
  color: var(--text-primary);
  font-size: 13.5px;
  font-family: inherit;
  border-radius: 8px;
  resize: none;
  line-height: 1.6;
  transition: border-color 0.15s;
}

.input-container :deep(.el-textarea__inner):focus {
  outline: none;
  border-color: var(--accent-border);
}

.input-container :deep(.el-textarea__inner)::placeholder {
  color: var(--text-muted);
}

.send-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 22px;
  background: var(--accent);
  border: none;
  color: var(--studio-bg);
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
  border-radius: 8px;
  transition: opacity 0.15s, transform 0.1s;
  flex-shrink: 0;
  letter-spacing: 0.01em;
}

.send-btn:hover:not(:disabled) {
  opacity: 0.88;
  transform: scale(1.01);
}

.send-btn.stop-btn {
  background: rgba(166, 78, 60, 0.08);
}

.stop-icon {
  width: 11px;
  height: 11px;
  border-radius: 2px;
  background: currentColor;
}

.send-btn:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}


.jump-latest {
  position: absolute;
  right: 18px;
  bottom: 128px;
  z-index: 8;
  padding: 7px 12px;
  color: var(--text-primary);
  background: var(--studio-surface);
  border: 1px solid var(--accent-border);
  border-radius: 999px;
  box-shadow: 0 6px 18px rgba(41, 76, 61, 0.12);
  cursor: pointer;
  font-size: 12px;
}

.jump-latest:hover {
  border-color: var(--accent);
}

</style>

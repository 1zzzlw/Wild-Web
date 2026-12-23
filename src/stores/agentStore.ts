/**
 * Agent 对话状态管理 Store
 *
 * 管理 AI Agent 会话和消息：
 * - session: 会话信息（session_id, messages, connected）
 * - sessions: 从后端数据库恢复的可访问会话列表
 * - connectionStatus: 详细连接状态
 * - pendingPatch: 待用户确认的 Patch
 * - isProcessing: Agent 是否正在处理
 * - currentStep: 当前执行步骤（用于显示进度）
 * - networkError: 最近一次网络错误信息
 *
 * 消息持久化：
 * - 每次 addMessage 写入当前账号的 localStorage 缓存
 * - switchToSession 时自动从 localStorage 恢复消息
 * - 草稿、消息、轮次和最近会话按账号 ID 隔离
 *
 * 核心方法：
 * - addUserMessage() / addAgentMessage() / addSystemMessage(): 添加消息
 * - setPendingPatch(): 设置待确认的 Patch
 * - createSession() / switchToSession() / removeSession(): 会话管理
 * - updateSessionInfo(): 从 blueprint 更新会话元数据
 *
 * 用于：
 * - 底部 AI 对话面板
 * - 会话切换
 * - 显示用户和 Agent 的对话历史
 * - 显示 Agent 执行进度
 * - 处理需要用户确认的 Patch
 */

import { acceptHMRUpdate, defineStore } from 'pinia'
import { ref, computed } from 'vue'
import type {
  ChatMessage,
  AgentSession,
  ConnectionStatus,
  SessionInfo,
  GeneratingNode,
  NodeDiagnostic,
  ErrorDiagnostic,
  SessionMetrics,
  AgentTurn,
  AgentTurnStep,
  PlanDocument,
  PlanItemUpdate,
  BuildingDetailLevel,
} from '../types/agent'
import { BUILDING_DETAIL_LEVELS } from '../types/agent'
import type { ScenePatch } from '../types/scenePatch'
import { useAuthStore } from './authStore'

type ThinkingStatus = 'idle' | 'thinking' | 'completed' | 'unsupported' | 'error'

const STORAGE_KEY_DETAIL_LEVEL = 'wild_detail_level'
const STORAGE_KEY_THINKING_MODE = 'wild_graph_thinking_mode'
const STORAGE_KEY_PROCEDURAL_MATERIALS = 'wild_procedural_materials_enabled'
const STORAGE_KEY_LAST_SESSION = 'wild_last_session'
const STORAGE_KEY_DRAFT_SESSIONS = 'wild_draft_sessions'
const MSG_STORAGE_PREFIX = 'wild_msgs_'
const TURN_STORAGE_PREFIX = 'wild_turns_'

function accountStorageKey(key: string): string {
  return `${key}:${useAuthStore().user?.id || 'guest'}`
}

function newSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return 'session_' + Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
}

export function compactSessionTitle(name: string, maxLength = 16): string {
  const normalized = String(name || '').replace(/\s+/g, '')
  if (!normalized) return '未命名建筑'
  const firstClause = normalized.split(/[：:，,；;。\n]/).find(Boolean) || normalized
  return firstClause.length <= maxLength
    ? firstClause
    : `${firstClause.slice(0, maxLength)}…`
}

function loadAgentPreference(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

function saveAgentPreference(key: string, value: string) {
  try { localStorage.setItem(key, value) } catch { /* 当前页面继续使用内存里的设置。 */ }
}

function loadDetailLevel(): BuildingDetailLevel {
  const saved = loadAgentPreference(STORAGE_KEY_DETAIL_LEVEL)
  return BUILDING_DETAIL_LEVELS.find(level => level.value === saved)?.value || 'minimal'
}

// ── 消息持久化工具 ──

function saveMessagesToLocal(sessionId: string, messages: ChatMessage[]) {
  try {
    localStorage.setItem(accountStorageKey(MSG_STORAGE_PREFIX + sessionId), JSON.stringify(messages))
  } catch { /* localStorage 满或不可用，静默失败 */ }
}

function loadMessagesFromLocal(sessionId: string): ChatMessage[] {
  try {
    const raw = localStorage.getItem(accountStorageKey(MSG_STORAGE_PREFIX + sessionId))
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

function removeMessagesFromLocal(sessionId: string) {
  try {
    localStorage.removeItem(accountStorageKey(MSG_STORAGE_PREFIX + sessionId))
  } catch { /* ignore */ }
}

function saveTurnsToLocal(sessionId: string, turns: AgentTurn[]) {
  try {
    localStorage.setItem(accountStorageKey(TURN_STORAGE_PREFIX + sessionId), JSON.stringify(turns))
  } catch { /* ignore */ }
}

function loadTurnsFromLocal(sessionId: string): AgentTurn[] {
  try {
    const raw = localStorage.getItem(accountStorageKey(TURN_STORAGE_PREFIX + sessionId))
    return normalizeLoadedTurns(raw ? JSON.parse(raw) : [])
  } catch {
    return []
  }
}

function normalizeLoadedTurns(value: unknown, interruptRunning = true): AgentTurn[] {
  if (!Array.isArray(value)) return []
  const now = Date.now()
  return value
    .filter((turn): turn is AgentTurn => Boolean(
      turn && typeof turn === 'object' && typeof turn.request_id === 'string',
    ))
    .map(turn => {
      if (!interruptRunning || turn.status !== 'running') return turn
      return {
        ...turn,
        status: 'error' as const,
        completed_at: now,
        interruption_reason: '页面刷新或连接中断，任务状态无法继续恢复',
        thinking_status: 'error' as const,
        steps: (turn.steps || []).map(step => ({
          ...step,
          status: step.status === 'running' ? 'error' as const : step.status,
        })),
      }
    })
}

function removeTurnsFromLocal(sessionId: string) {
  try { localStorage.removeItem(accountStorageKey(TURN_STORAGE_PREFIX + sessionId)) } catch { /* ignore */ }
}

function saveDraftSessions(sessions: SessionInfo[]) {
  try {
    const drafts = sessions.filter(s => s.status === 'draft')
    localStorage.setItem(accountStorageKey(STORAGE_KEY_DRAFT_SESSIONS), JSON.stringify(drafts))
  } catch { /* ignore */ }
}

function loadDraftSessions(): SessionInfo[] {
  try {
    const raw = localStorage.getItem(accountStorageKey(STORAGE_KEY_DRAFT_SESSIONS))
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

function saveLastSession(sessionId: string) {
  try { localStorage.setItem(accountStorageKey(STORAGE_KEY_LAST_SESSION), sessionId) } catch { /* ignore */ }
}

function loadLastSession(): string | null {
  try { return localStorage.getItem(accountStorageKey(STORAGE_KEY_LAST_SESSION)) } catch { return null }
}

/** 相对时间格式化（"刚刚" / "5分钟前" / "2小时前" / "3天前"） */
export function formatRelativeTime(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}分钟前`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}小时前`
  if (diff < 604800_000) return `${Math.floor(diff / 86400_000)}天前`
  return new Date(ts).toLocaleDateString('zh-CN')
}

export const useAgentStore = defineStore('agent', () => {
  // ── 会话列表（页面启动后由后端数据库填充）──
  const sessions = ref<SessionInfo[]>([])
  const currentSessionId = ref<string>('')
  /** 每个会话独立保存执行轮次；运行事件不再依附于全局浮动面板。 */
  const turnsBySession = ref<Record<string, AgentTurn[]>>({})
  const currentTurns = computed(() => turnsBySession.value[currentSessionId.value] || [])

  // ── 当前会话 ──
  const session = ref<AgentSession>({
    session_id: '',
    messages: [],
    connected: false
  })

  /** 详细连接状态 */
  const connectionStatus = ref<ConnectionStatus>('disconnected')

  /** 最近一次网络错误信息，null 表示无错误 */
  const networkError = ref<string | null>(null)

  const pendingPatch = ref<ScenePatch | null>(null)
  const isProcessing = ref(false)
  const currentStep = ref<string>('')

  /** 模型接口实际返回的思考内容 */
  const detailLevel = ref<BuildingDetailLevel>(loadDetailLevel())
  const thinkingMode = ref(loadAgentPreference(STORAGE_KEY_THINKING_MODE) === 'true')
  const thinkingContent = ref('')
  const thinkingStatus = ref<ThinkingStatus>('idle')
  const thinkingNotice = ref('')

  /** 按节点分组的思考内容 */
  interface NodeThinking {
    node: string
    content: string
    status: 'thinking' | 'completed'
  }
  const nodeThinkingMap = ref<Map<string, NodeThinking>>(new Map())

  /** 校验流水线步骤列表（每次生成任务独立一组） */
  interface PipelineStep {
    label: string
    status: 'ok' | 'warn' | 'error' | 'skip'
  }
  const pipelineSteps = ref<PipelineStep[]>([])

  /** Blueprint 加载成功标记（用于 AIChatPanel 显示成功动画，5 秒后自动清除） */
  const blueprintLoaded = ref(false)
  const lastBlueprintPath = ref<string>('')

  /** AI 是否允许自动选择程序化 Shader；默认关闭，由用户显式开启。 */
  const proceduralMaterialsEnabled = ref(loadAgentPreference(STORAGE_KEY_PROCEDURAL_MATERIALS) === 'true')

  /** 节点生成进度列表 */
  const generatingNodes = ref<GeneratingNode[]>([])

  /** 调试日志（节点诊断 RAG/LLM 数据） */
  const debugLogs = ref<Array<{ category: string; data: NodeDiagnostic | ErrorDiagnostic }>>([])

  /** 最终性能汇总 */
  const sessionMetrics = ref<SessionMetrics | null>(null)

  const hasMessages = computed(() => session.value.messages.length > 0)
  const hasPendingPatch = computed(() => pendingPatch.value !== null)
  const isConnected = computed(() => connectionStatus.value === 'connected')

  // ── 消息管理 ──

  function addMessage(message: ChatMessage) {
    if (session.value.messages.some(existing => existing.id === message.id)) return
    session.value.messages.push(message)
    // 未选择会话时，连接提示仅显示在当前面板。
    if (currentSessionId.value) saveMessagesToLocal(currentSessionId.value, session.value.messages)
  }

  function addMessageToSession(sessionId: string, message: ChatMessage) {
    if (sessionId === currentSessionId.value) {
      addMessage(message)
    } else {
      const messages = loadMessagesFromLocal(sessionId)
      if (!messages.some(existing => existing.id === message.id)) {
        messages.push(message)
        saveMessagesToLocal(sessionId, messages)
      }
    }

    const info = sessions.value.find(item => item.session_id === sessionId)
    if (info) {
      info.message_count = (info.message_count || 0) + 1
      info.updated_at = Date.now()
    }
  }

  function getMessagesForSession(sessionId: string): ChatMessage[] {
    return sessionId === currentSessionId.value
      ? session.value.messages
      : loadMessagesFromLocal(sessionId)
  }

  function mergeMessagesForSession(sessionId: string, serverMessages: ChatMessage[]) {
    const localMessages = getMessagesForSession(sessionId)
    const merged = new Map<string, ChatMessage>()
    for (const message of [...serverMessages, ...localMessages]) {
      if (message?.id) merged.set(message.id, message)
    }
    const messages = [...merged.values()].sort((a, b) => a.timestamp - b.timestamp)
    saveMessagesToLocal(sessionId, messages)
    if (sessionId === currentSessionId.value) session.value.messages = messages
  }

  function ensureTurns(sessionId: string): AgentTurn[] {
    if (!turnsBySession.value[sessionId]) {
      turnsBySession.value = {
        ...turnsBySession.value,
        [sessionId]: loadTurnsFromLocal(sessionId),
      }
    }
    return turnsBySession.value[sessionId]
  }

  function getTurnsForSession(sessionId: string): AgentTurn[] {
    return ensureTurns(sessionId)
  }

  function mergeTurnsForSession(sessionId: string, serverTurns: AgentTurn[]) {
    const merged = new Map<string, AgentTurn>()
    for (const turn of [...normalizeLoadedTurns(serverTurns, false), ...ensureTurns(sessionId)]) {
      merged.set(turn.request_id, turn)
    }
    const turns = [...merged.values()].sort((a, b) => a.started_at - b.started_at)
    turnsBySession.value = { ...turnsBySession.value, [sessionId]: turns }
    saveTurnsToLocal(sessionId, turns)
  }

  function persistTurns(sessionId: string) {
    saveTurnsToLocal(sessionId, ensureTurns(sessionId))
  }

  function findTurn(sessionId: string, requestId: string): AgentTurn | undefined {
    return ensureTurns(sessionId).find(turn => turn.request_id === requestId)
  }

  function startTurn(
    requestId: string,
    sessionId: string,
    content: string,
  ): AgentTurn {
    const message: ChatMessage = {
      id: `msg_${requestId}_user`,
      role: 'user',
      content,
      timestamp: Date.now(),
      request_id: requestId,
      turn_id: requestId,
    }
    addMessageToSession(sessionId, message)

    const turn: AgentTurn = {
      turn_id: requestId,
      request_id: requestId,
      session_id: sessionId,
      user_message_id: message.id,
      status: 'running',
      started_at: Date.now(),
      steps: [],
      validation_steps: [],
    }
    const turns = ensureTurns(sessionId)
    const existingIndex = turns.findIndex(item => item.request_id === requestId)
    if (existingIndex >= 0) turns.splice(existingIndex, 1, turn)
    else turns.push(turn)
    persistTurns(sessionId)
    return turn
  }

  function addAgentMessageForTurn(
    sessionId: string,
    requestId: string,
    content: string,
    patch?: ScenePatch,
    ragEvidence?: Pick<ChatMessage, 'cited_chunk_ids' | 'evidence_status'>,
  ) {
    addMessageToSession(sessionId, {
      id: `msg_${requestId}_${patch ? 'artifact' : 'agent'}`,
      role: 'agent',
      content,
      timestamp: Date.now(),
      patch,
      patch_status: patch ? 'pending' : undefined,
      request_id: requestId,
      turn_id: requestId,
      cited_chunk_ids: ragEvidence?.cited_chunk_ids,
      evidence_status: ragEvidence?.evidence_status,
    })
  }

  /** 更新一条回答的反馈状态，并立即写入本地会话快照。 */
  function setMessageFeedback(
    sessionId: string,
    messageId: string,
    state: Pick<ChatMessage, 'feedback_rating' | 'feedback_pending' | 'feedback_error'>,
  ) {
    const messages = getMessagesForSession(sessionId)
    const message = messages.find(item => item.id === messageId)
    if (!message) return
    Object.assign(message, state)
    saveMessagesToLocal(sessionId, messages)
  }

  function addSystemMessageForTurn(sessionId: string, requestId: string, content: string) {
    addMessageToSession(sessionId, {
      id: `msg_${requestId}_system_${Date.now()}`,
      role: 'system',
      content,
      timestamp: Date.now(),
      request_id: requestId,
      turn_id: requestId,
    })
  }

  function updateTurnStep(
    sessionId: string,
    requestId: string,
    step: Omit<AgentTurnStep, 'thinking'> & { thinking?: string },
  ) {
    const turn = findTurn(sessionId, requestId)
    if (!turn) return
    const existing = turn.steps.find(item => item.node === step.node)
    if (existing) {
      Object.assign(existing, step)
      // 同一个节点可能在执行循环中重跑。重跑是全新一次，
      // 思考缓冲必须清空 —— 否则新一次的 CoT 会接在上一次后面，用户看到的是"同一个节点反复
      // 自我推翻"，像卡进了循环。
      if (step.stage === 'generating' && step.status === 'running') {
        existing.thinking = ''
        existing.reasoning = ''
      }
    } else {
      turn.steps.push({ ...step, thinking: step.thinking || '', reasoning: step.reasoning || '' })
    }
    turn.status = step.status === 'error' ? 'error' : turn.status
  }

  //: 单条思考缓冲上限（字符）。只保留尾部 —— 用户看的是"现在在做什么"，不是归档。
  const _THINKING_BUFFER_LIMIT = 20000

  function appendTurnThinking(
    sessionId: string,
    requestId: string,
    node: string,
    delta: string,
    channel: 'reasoning' | 'progress' = 'reasoning',
  ) {
    const turn = findTurn(sessionId, requestId)
    if (!turn) return
    let step = turn.steps.find(item => item.node === node)
    if (!step) {
      step = {
        node,
        label: turn.plan?.items.find(item => node === `plan:${item.id}`)?.label || _resolveLabel(node),
        stage: 'generating',
        status: 'running',
        detail: '',
        thinking: '',
      }
      turn.steps.push(step)
    }
    //  两条通道分开存：「执行说明」是代码写的进度句，「模型过程」是模型的原始思考。
    // 混在一条缓冲里既分不开（标签只能取最后一次的通道），重跑时还会串在一起。
    if (channel === 'progress') {
      step.thinking += delta
    } else {
      step.reasoning = (step.reasoning || '') + delta
      if (step.reasoning.length > _THINKING_BUFFER_LIMIT) {
        step.reasoning = step.reasoning.slice(-_THINKING_BUFFER_LIMIT)
      }
    }
    step.thinking_channel = channel
  }

  function addTurnValidationStep(
    sessionId: string,
    requestId: string,
    label: string,
    status: 'ok' | 'warn' | 'error' | 'skip',
  ) {
    const turn = findTurn(sessionId, requestId)
    if (turn) turn.validation_steps.push({ label, status })
  }

  function clearTurnValidationSteps(sessionId: string, requestId: string) {
    const turn = findTurn(sessionId, requestId)
    if (turn) turn.validation_steps = []
  }

  function setTurnDiagnostic(
    sessionId: string,
    requestId: string,
    diagnostic: NodeDiagnostic,
  ) {
    const turn = findTurn(sessionId, requestId)
    if (!turn) return
    const node = diagnostic.node
    let step = turn.steps.find(item => item.node === node)
    if (!step) {
      step = {
        node,
        label: diagnostic.label || _resolveLabel(node),
        stage: 'generating',
        status: diagnostic.error ? 'error' : 'done',
        detail: '',
        thinking: '',
      }
      turn.steps.push(step)
    }
    step.diagnostic = diagnostic
  }

  /** 展开后的整份计划（plan 节点首次推送）。plan 不审核，只显示进度。 */
  function setTurnPlan(sessionId: string, requestId: string, plan: PlanDocument) {
    const turn = findTurn(sessionId, requestId)
    if (!turn) return
    turn.plan = plan
    persistTurns(sessionId)
  }

  /** 条目状态增量：前端自己累加，只按 item_id 覆盖对应条目。 */
  function applyPlanItemUpdate(sessionId: string, requestId: string, update: PlanItemUpdate) {
    const turn = findTurn(sessionId, requestId)
    if (!turn) return
    const plan = turn.plan
    if (!plan) return
    const index = plan.items.findIndex(item => item.id === update.item_id)
    const merged = {
      ...(index >= 0 ? plan.items[index] : { id: update.item_id, op: update.op, kind: update.kind }),
      id: update.item_id,
      op: update.op,
      kind: update.kind,
      label: update.label,
      status: update.status,
      run: {
        ...(index >= 0 ? plan.items[index].run : {}),
        evidence: update.evidence ?? '',
        elapsed_ms: update.elapsed_ms ?? null,
      },
    }
    const items = [...plan.items]
    if (index >= 0) items.splice(index, 1, merged)
    else items.push(merged)
    turn.plan = { ...plan, items }
    persistTurns(sessionId)
  }

  function setTurnMetrics(sessionId: string, requestId: string, metrics: SessionMetrics) {
    const turn = findTurn(sessionId, requestId)
    if (turn) turn.metrics = metrics
  }

  function setTurnThinkingStatus(
    sessionId: string,
    requestId: string,
    status: 'thinking' | 'completed' | 'unsupported' | 'error',
    notice = '',
  ) {
    const turn = findTurn(sessionId, requestId)
    if (!turn) return
    turn.thinking_status = status
    turn.thinking_notice = notice
    if (status === 'error') turn.status = 'error'
    if (status !== 'thinking') persistTurns(sessionId)
  }

  function setTurnStopRequested(sessionId: string, requestId: string, requested: boolean) {
    const turn = findTurn(sessionId, requestId)
    if (!turn) return
    turn.stop_requested = requested
    persistTurns(sessionId)
  }

  function completeTurn(
    sessionId: string,
    requestId: string,
    status: 'completed' | 'error' | 'stopped' = 'completed',
    interruptionReason?: string,
  ) {
    const turn = findTurn(sessionId, requestId)
    if (!turn) return
    const wasStopped = turn.status === 'stopped'
    turn.status = status
    turn.stop_requested = false
    turn.completed_at = wasStopped && status === 'stopped' ? turn.completed_at ?? Date.now() : Date.now()
    if (interruptionReason) turn.interruption_reason = interruptionReason
    turn.steps.forEach(step => {
      if (step.status === 'running') step.status = status === 'completed' ? 'done' : status
    })
    if (status === 'stopped') {
      turn.thinking_status = 'completed'
      turn.thinking_notice = '已停止'
      for (const item of turn.plan?.items || []) {
        if (item.run?.state === 'running') {
          item.run.state = 'aborted'
          item.run.evidence = '用户停止，保留已有执行记录'
        }
      }
    }
    persistTurns(sessionId)
  }

  function getTurnForMessage(message: ChatMessage): AgentTurn | undefined {
    if (!message.turn_id) return undefined
    return currentTurns.value.find(turn => turn.turn_id === message.turn_id)
  }

  function addUserMessage(content: string) {
    addMessage({
      id: `msg_${Date.now()}`,
      role: 'user',
      content,
      timestamp: Date.now()
    })
  }

  function addAgentMessage(content: string, patch?: ScenePatch) {
    addMessage({
      id: `msg_${Date.now()}`,
      role: 'agent',
      content,
      timestamp: Date.now(),
      patch,
      patch_status: patch ? 'pending' : undefined,
    })
  }

  function addSystemMessage(content: string) {
    addMessage({
      id: `msg_${Date.now()}`,
      role: 'system',
      content,
      timestamp: Date.now()
    })
  }

  function setProcessing(processing: boolean, step?: string) {
    isProcessing.value = processing
    if (step !== undefined) {
      currentStep.value = step
    }
    if (processing && !step) {
      pipelineSteps.value = []
    }
  }

  function addPipelineStep(label: string, status: 'ok' | 'warn' | 'error' | 'skip') {
    pipelineSteps.value.push({ label, status })
  }

  function clearPipelineSteps() {
    pipelineSteps.value = []
  }

  function setDetailLevel(level: BuildingDetailLevel) {
    detailLevel.value = level
    saveAgentPreference(STORAGE_KEY_DETAIL_LEVEL, level)
  }

  function setThinkingMode(enabled: boolean) {
    thinkingMode.value = enabled
    saveAgentPreference(STORAGE_KEY_THINKING_MODE, String(enabled))
  }

  function appendThinkingContent(delta: string, nodeName?: string) {
    if (nodeName) {
      const existing = nodeThinkingMap.value.get(nodeName)
      if (existing) {
        existing.content += delta
        existing.status = 'thinking'
      } else {
        nodeThinkingMap.value.set(nodeName, {
          node: nodeName,
          content: delta,
          status: 'thinking'
        })
      }
      // 触发响应式更新
      nodeThinkingMap.value = new Map(nodeThinkingMap.value)
    } else {
      thinkingContent.value += delta
    }
  }

  function completeNodeThinking(nodeName: string) {
    const thinking = nodeThinkingMap.value.get(nodeName)
    if (thinking) {
      thinking.status = 'completed'
      nodeThinkingMap.value = new Map(nodeThinkingMap.value)
    }
  }

  function completeAllGeneratingNodes() {
    generatingNodes.value = generatingNodes.value.map(node => {
      if (node.status === 'running') {
        return { ...node, status: 'done' }
      }
      return node
    })
    nodeThinkingMap.value.forEach((thinking, node) => {
      if (thinking.status === 'thinking') {
        thinking.status = 'completed'
      }
    })
    nodeThinkingMap.value = new Map(nodeThinkingMap.value)
  }

  function setThinkingStatus(status: Exclude<ThinkingStatus, 'idle'>, content = '') {
    thinkingStatus.value = status
    thinkingNotice.value = content
  }

  function clearThinkingState() {
    thinkingContent.value = ''
    thinkingStatus.value = 'idle'
    thinkingNotice.value = ''
    nodeThinkingMap.value.clear()
  }

  function setPatchMessageStatus(
    patchId: string,
    status: NonNullable<ChatMessage['patch_status']>,
  ) {
    const message = session.value.messages.find(
      item => item.patch?.patch_id === patchId,
    )
    if (!message) return
    message.patch_status = status
    saveMessagesToLocal(currentSessionId.value, session.value.messages)
  }

  function setPendingPatch(patch: ScenePatch | null) {
    if (
      pendingPatch.value
      && pendingPatch.value.patch_id !== patch?.patch_id
    ) {
      setPatchMessageStatus(pendingPatch.value.patch_id, 'expired')
    }
    pendingPatch.value = patch
  }

  function confirmPatch(patchId: string) {
    setPatchMessageStatus(patchId, 'applied')
    if (pendingPatch.value?.patch_id === patchId) pendingPatch.value = null
  }

  function rejectPatch(patchId: string) {
    setPatchMessageStatus(patchId, 'rejected')
    if (pendingPatch.value?.patch_id === patchId) pendingPatch.value = null
  }

  function setConnectionStatus(status: ConnectionStatus) {
    connectionStatus.value = status
    session.value.connected = status === 'connected'
  }

  function setNetworkError(error: string | null) {
    networkError.value = error
  }

  function clearNetworkError() {
    networkError.value = null
  }

  function clearMessages() {
    session.value.messages = []
    saveMessagesToLocal(currentSessionId.value, [])
    turnsBySession.value = { ...turnsBySession.value, [currentSessionId.value]: [] }
    saveTurnsToLocal(currentSessionId.value, [])
  }

  // ── 会话扩展操作 ──

  function renameSession(sessionId: string, newName: string) {
    const info = sessions.value.find(s => s.session_id === sessionId)
    if (info) {
      info.name = newName
      info.updated_at = Date.now()
      if (info.status === 'draft') saveDraftSessions(sessions.value)
    }
  }

  function setSessionGenerating(sessionId: string) {
    const info = sessions.value.find(s => s.session_id === sessionId)
    if (info) {
      info.status = 'generating'
    }
  }

  function setSessionSaved(sessionId: string) {
    const info = sessions.value.find(s => s.session_id === sessionId)
    if (info) {
      info.status = 'saved'
      saveDraftSessions(sessions.value)
    }
  }

  /** 用服务器场景文件摘要整体替换会话列表（保留本地草稿）。 */
  function replaceSessions(serverSessions: SessionInfo[]) {
    // 保留本地草稿（未同步到服务端的会话）
    const localDrafts = new Map([...loadDraftSessions(), ...sessions.value.filter(session => session.status === 'draft')]
      .map(session => [session.session_id, session]))
    for (const session of serverSessions) localDrafts.delete(session.session_id)
    sessions.value = [...serverSessions, ...localDrafts.values()]
    saveDraftSessions(sessions.value)
  }

  // ── 会话管理 ──

  function createSession(name?: string): string {
    const id = newSessionId()
    const info: SessionInfo = {
      session_id: id,
      name: name || '新建筑',
      created_at: Date.now(),
      updated_at: Date.now(),
      elements_count: 0,
      status: 'draft',
    }
    sessions.value.unshift(info)
    saveDraftSessions(sessions.value)
    return id
  }

  function switchToSession(sessionId: string) {
    // 1. 保存当前会话消息到 localStorage（防止丢失）
    if (currentSessionId.value) {
      saveMessagesToLocal(currentSessionId.value, session.value.messages)
    }

    // 2. 找到或创建会话记录
    let info = sessions.value.find(s => s.session_id === sessionId)
    if (!info) {
      info = {
        session_id: sessionId,
        name: '未命名建筑',
        created_at: Date.now(),
        updated_at: Date.now(),
        elements_count: 0,
        status: 'draft',
      }
      sessions.value.unshift(info)
    }

    // 3. 切换 session_id
    currentSessionId.value = sessionId
    saveLastSession(sessionId)
    ensureTurns(sessionId)

    // 4. 从 localStorage 恢复目标会话消息（而不是丢弃！）
    const savedMessages = loadMessagesFromLocal(sessionId)
    session.value = {
      session_id: sessionId,
      messages: savedMessages,
      connected: session.value.connected,
    }

    // 5. 清除运行时状态（思考/进度——这些不应持久化）
    pendingPatch.value = null
    pipelineSteps.value = []
    clearThinkingState()
    clearExecutionState()
    blueprintLoaded.value = false
  }

  function updateSessionInfo(sessionId: string, name: string, elementsCount: number, componentsCount?: number, buildingType?: string) {
    const displayName = compactSessionTitle(name)
    const info = sessions.value.find(s => s.session_id === sessionId)
    if (info) {
      info.name = displayName
      info.elements_count = elementsCount
      if (componentsCount !== undefined) info.components_count = componentsCount
      if (buildingType) info.building_type = buildingType
      info.updated_at = Date.now()
      // 有蓝图保存后标记为已保存
      if (elementsCount > 0) info.status = 'saved'
    } else {
      sessions.value.unshift({
        session_id: sessionId,
        name: displayName,
        created_at: Date.now(),
        updated_at: Date.now(),
        elements_count: elementsCount,
        components_count: componentsCount,
        building_type: buildingType,
        status: elementsCount > 0 ? 'saved' : 'draft',
      })
    }
  }

  function removeSession(sessionId: string) {
    const nextTurns = { ...turnsBySession.value }
    delete nextTurns[sessionId]
    turnsBySession.value = nextTurns

    sessions.value = sessions.value.filter(s => s.session_id !== sessionId)
    saveDraftSessions(sessions.value)

    if (currentSessionId.value === sessionId) {
      // 优先跳转到最近使用的会话，否则第一个，否则新建
      const lastId = loadLastSession()
      const next = sessions.value.find(s => s.session_id === lastId && s.session_id !== sessionId)
        || sessions.value[0]
      if (next) {
        switchToSession(next.session_id)
      } else {
        const newId = createSession()
        switchToSession(newId)
      }
    }
    // 切换会话会保存上一会话消息，须在切换后清理被删除会话的缓存。
    removeMessagesFromLocal(sessionId)
    removeTurnsFromLocal(sessionId)
  }

  function resetSession() {
    currentSessionId.value = ''
    session.value = {
      session_id: '',
      messages: [],
      connected: false
    }
    connectionStatus.value = 'disconnected'
    networkError.value = null
    pendingPatch.value = null
    isProcessing.value = false
    currentStep.value = ''
    turnsBySession.value = {}
    clearThinkingState()
    clearExecutionState()
    pipelineSteps.value = []
    blueprintLoaded.value = false
    lastBlueprintPath.value = ''
  }

  function setBlueprintLoaded(path: string) {
    lastBlueprintPath.value = path
    blueprintLoaded.value = true
  }

  function clearBlueprintLoaded() {
    blueprintLoaded.value = false
  }

  // ── 节点执行状态 ──

  function setProceduralMaterialsEnabled(enabled: boolean) {
    proceduralMaterialsEnabled.value = enabled
    saveAgentPreference(STORAGE_KEY_PROCEDURAL_MATERIALS, String(enabled))
  }

  function updateGeneratingNode(
    nodeName: string,
    status: GeneratingNode['status'],
    detail: string,
    label = _resolveLabel(nodeName),
  ) {

    const existing = generatingNodes.value.find(n => n.name === nodeName)
    if (existing) {
      existing.status = status
      existing.detail = detail
      existing.label = label
    } else {
      generatingNodes.value.push({ name: nodeName, label, status, detail })
    }
  }

  // 节点名→中文标签（与后端 ws_agent._NODE_LABELS 对应；正常路径后端事件自带 label，
  // 此表是兜底——后端加节点时两张表要同批改。
  const _COMP_LABELS: Record<string, string> = {
    door: '门', window: '窗', roof: '屋顶',
    railing: '栏杆', canopy: '雨棚', balcony: '阳台',
    light: '灯具', ramp: '坡道', bay_window: '凸窗',
    cornice: '檐口', chimney: '烟囱',
  }
  const _NODE_LABELS: Record<string, string> = {
    classifier: '意图分类',
    chat: '知识问答',
    patch: '场景修改',
    architecture: '设计图纸',
    design_convergence: '设计收敛',
    compile: '最终编译',
    planning_research: '计划研究',
    planner: '执行计划',
    plan_validator: '计划校验',
    plan_review: '计划审核',
    plan: '执行计划',
    execute: '执行计划条目',
    replanner: '计划对账',
    merge: '合并', final_validate: '最终校验', callback: '修正',
  }
  function _resolveLabel(nodeName: string): string {
    if (_NODE_LABELS[nodeName]) return _NODE_LABELS[nodeName]
    for (const [ct, cl] of Object.entries(_COMP_LABELS)) {
      if (nodeName === `${ct}_gen`) return `${cl}·生成`
      if (nodeName === `${ct}_val`) return `${cl}·校验`
    }
    return nodeName
  }

  function addDebugLog(category: string, data: any) {
    debugLogs.value.push({ category, data })
  }

  function setSessionMetrics(metrics: SessionMetrics) {
    sessionMetrics.value = metrics
  }

  function clearExecutionState() {
    generatingNodes.value = []
    nodeThinkingMap.value.clear()
    debugLogs.value = []
    sessionMetrics.value = null
  }

  function clearDebugLogs() {
    debugLogs.value = []
    sessionMetrics.value = null
  }

  return {
    getLastSessionId: loadLastSession,
    // 会话列表
    sessions,
    currentSessionId,
    turnsBySession,
    currentTurns,
    replaceSessions,
    createSession,
    switchToSession,
    updateSessionInfo,
    removeSession,
    renameSession,
    setSessionGenerating,
    setSessionSaved,
    // 原有
    session,
    connectionStatus,
    networkError,
    pendingPatch,
    isProcessing,
    currentStep,
    hasMessages,
    hasPendingPatch,
    isConnected,
    addMessage,
    addMessageToSession,
    getMessagesForSession,
    getTurnsForSession,
    mergeMessagesForSession,
    mergeTurnsForSession,
    addUserMessage,
    addAgentMessage,
    addSystemMessage,
    startTurn,
    addAgentMessageForTurn,
    setMessageFeedback,
    addSystemMessageForTurn,
    updateTurnStep,
    appendTurnThinking,
    addTurnValidationStep,
    clearTurnValidationSteps,
    setTurnDiagnostic,
    setTurnPlan,
    applyPlanItemUpdate,
    setTurnMetrics,
    setTurnThinkingStatus,
    setTurnStopRequested,
    completeTurn,
    getTurnForMessage,
    setProcessing,
    setPatchMessageStatus,
    setPendingPatch,
    confirmPatch,
    rejectPatch,
    setConnectionStatus,
    setNetworkError,
    clearNetworkError,
    clearMessages,
    resetSession,
    blueprintLoaded,
    lastBlueprintPath,
    setBlueprintLoaded,
    clearBlueprintLoaded,
    pipelineSteps,
    addPipelineStep,
    clearPipelineSteps,
    detailLevel,
    setDetailLevel,
    thinkingMode,
    setThinkingMode,
    thinkingContent,
    thinkingStatus,
    thinkingNotice,
    nodeThinkingMap,
    appendThinkingContent,
    completeNodeThinking,
    completeAllGeneratingNodes,
    setThinkingStatus,
    clearThinkingState,
    // 节点执行状态
    generatingNodes,
    debugLogs,
    sessionMetrics,
    proceduralMaterialsEnabled,
    setProceduralMaterialsEnabled,
    updateGeneratingNode,
    addDebugLog,
    setSessionMetrics,
    clearExecutionState,
    clearDebugLogs,
  }
})

if (import.meta.hot) {
  import.meta.hot.accept(acceptHMRUpdate(useAgentStore, import.meta.hot))
}

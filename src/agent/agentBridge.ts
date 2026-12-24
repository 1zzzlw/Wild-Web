/**
 * Agent WebSocket 通信桥接
 *
 * 管理前后端 WebSocket 连接和消息收发：
 *
 * 核心功能：
 * - connect(): 连接到 Agent WebSocket 服务
 * - disconnect(): 断开连接
 * - sendUserMessage(): 发送用户消息 + 场景上下文
 * - handleMessage(): 处理后端返回的消息
 *
 * 重连机制：
 * - 指数退避（1s → 2s → 4s → 8s → 16s → 30s 上限）
 * - ±25% 随机抖动避免惊群效应
 * - 断开后持续退避重连
 * - 连接成功后重置重试计数
 *
 * 心跳机制：
 * - 每 15 秒发送 ping
 * - 心跳由共用 WebSocketConnection 维护，超时后重新建连
 * - 主动关闭并触发重连
 * - 页面恢复可见时立即检测连接状态
 *
 * 连接状态：
 * - connecting / connected / disconnected / reconnecting
 * - 通过 agentStore 暴露给 UI 层
 *
 * 消息处理：
 * - agent_step: 更新执行步骤显示
 * - thinking_delta / thinking_status: 追加模型真实思考内容并更新状态
 * - patch_proposal: 设置待确认 Patch
 * - agent_reply: 添加 Agent 回复消息
 * - error: 显示错误信息
 * - network_error: 后端心跳超时通知 → 显示网络错误提示
 *
 * 用于：
 * - AI 对话面板的实时通信
 * - Agent 流式响应显示
 * - Patch 提案推送
 * 
 */

import { compactSessionTitle, useAgentStore } from '../stores/agentStore'
import { ElMessage } from 'element-plus'
import { useSceneStore } from '../stores/sceneStore'
import { useSelectionStore } from '../stores/selectionStore'
import { useAuthStore } from '../stores/authStore'
import { agentEnabled, fetchGeneratedBlueprint } from '../services/agentApi'
import { workspaceApi } from '../services/workspaceApi'
import { WebSocketConnection, sameOriginWebSocketUrl } from '../services/websocketConnection'
import { generateSceneSummary } from '../wild/sceneSummary'
import { pickSessionBlueprintMeta } from '../wild/blueprintMeta'
import { AGENT_PROTOCOL_VERSION, createUserMessageRequest } from './protocol'
import type { AgentMessage, AgentReplyResponse, BlueprintGeneratedResponse, StopGenerationRequest } from '../types/agent'
import type { Blueprint } from '../types/blueprint'

const SUBMISSION_CHECK_INTERVAL = 30_000

export class AgentBridge {
  private readonly connection: WebSocketConnection<AgentMessage>
  private accountId: string | undefined

  /** 将迟到事件路由回发起请求的会话，避免切换会话后串消息。 */
  private requestContexts = new Map<string, {
    sessionId: string
    turnId: string
    durable: boolean
    submission?: { payload?: string; accountId: string; checkedAt: number }
  }>()
  /** 每个持久化请求最后处理的关键事件序号，用于补发去重。 */
  private lastEventSequences = new Map<string, number>()
  /** 产物加载与正式回复可能紧邻到达；回复必须等产物处理完再落盘。 */
  private artifactTasks = new Map<string, Promise<boolean>>()
  private deletedSessions = new Set<string>()
  private deletedRequests = new Set<string>()
  constructor(url?: string) {
    this.connection = new WebSocketConnection<AgentMessage>({
      url: () => url ?? sameOriginWebSocketUrl('/ws/agent'),
      canConnect: () => agentEnabled && useAuthStore().canEdit,
      onStatus: status => {
        const store = useAgentStore()
        store.setConnectionStatus(status)
        if (status === 'connected') store.clearNetworkError()
      },
      onOpen: () => this.resumeActiveGenerations(),
      onMessage: message => this.receive(message),
      onClose: event => {
        const store = useAgentStore()
        if (!store.networkError) store.setNetworkError('未连接到 Agent 服务，正在自动重连')
        this.interruptNonDurableTurns('Agent 连接中断，请重新发送请求')
        if (event.code === 1008) void useAuthStore().refresh().catch(() => {})
      },
    })
  }

  private get ws() {
    return this.connection.socket
  }

  /** 登录后连接 Python Agent，成功握手时恢复后台任务。 */
  connect() {
    const auth = useAuthStore()
    if (!agentEnabled || !auth.canEdit) return
    if (this.accountId !== auth.user?.id) {
      this.requestContexts.clear()
      this.lastEventSequences.clear()
      this.artifactTasks.clear()
      this.deletedSessions.clear()
      this.deletedRequests.clear()
      this.accountId = auth.user?.id
    }
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.resumeActiveGenerations()
      return
    }
    this.connection.connect()
  }

  forgetSession(sessionId: string) {
    this.deletedSessions.add(sessionId)
    for (const turn of useAgentStore().getTurnsForSession(sessionId)) {
      this.deletedRequests.add(turn.request_id)
      this.lastEventSequences.delete(turn.request_id)
      this.artifactTasks.delete(turn.request_id)
    }
    for (const [requestId, context] of this.requestContexts) {
      if (context.sessionId !== sessionId) continue
      this.deletedRequests.add(requestId)
      this.lastEventSequences.delete(requestId)
      this.artifactTasks.delete(requestId)
      this.requestContexts.delete(requestId)
    }
  }

  private receive(message: AgentMessage) {
    if ('session_id' in message && message.session_id && this.deletedSessions.has(message.session_id)) return
    if ('request_id' in message && message.request_id && this.deletedRequests.has(message.request_id)) return
    const agentStore = useAgentStore()
    if (message.protocol_version !== AGENT_PROTOCOL_VERSION) {
      agentStore.addSystemMessage(
        `Agent 协议版本不兼容：收到 ${message.protocol_version || 'unknown'}，当前为 ${AGENT_PROTOCOL_VERSION}`,
      )
      return
    }
    if (message.type === 'pong') {
      this.handlePong()
      return
    }
    if (message.type === 'network_error') {
      this.handleNetworkError(message.error)
      return
    }
    if ('request_id' in message && typeof message.request_id === 'string'
      && typeof message.event_seq === 'number') {
      const lastSequence = this.lastEventSequences.get(message.request_id) || 0
      if (message.event_seq <= lastSequence) return
      if (message.event_seq !== lastSequence + 1) {
        // 保留最后连续事件序号，重连后请求缺失事件。
        this.ws?.close()
        return
      }
      this.lastEventSequences.set(message.request_id, message.event_seq)
    }
    this.handleMessage(message)
  }

  disconnect() {
    this.connection.disconnect()
    for (const context of this.requestContexts.values()) delete context.submission
    useAgentStore().clearNetworkError()
  }

  /** 发送用户消息 */
  sendUserMessage(message: string): string | null {
    if (!agentEnabled) return null
    const authStore = useAuthStore()
    const accountId = authStore.user?.id
    if (!authStore.canEdit || !accountId) return null
    if (!authStore.hasQuota('ai')) {
      ElMessage.warning('今日 AI 次数已用完，明日北京时间零点恢复')
      return null
    }
    const agentStore = useAgentStore()
    const sceneStore = useSceneStore()
    const selectionStore = useSelectionStore()

    if (!agentStore.isConnected || this.ws?.readyState !== WebSocket.OPEN) {
      agentStore.addSystemMessage('未连接到 Agent 服务')
      return null
    }

    if (!sceneStore.document) {
      agentStore.addSystemMessage('无场景文档')
      return null
    }

    if (!message.trim() || sceneStore.isLoading || sceneStore.isCommitting || sceneStore.isReconstructing) return null
    if (!agentStore.currentSessionId) {
      agentStore.switchToSession(agentStore.createSession(compactSessionTitle(message)))
    }

    const sceneSummary = generateSceneSummary(sceneStore.document.blueprint)
    const selection = [...selectionStore.selectedIds]
    const recentMessages: Array<{ role: 'user' | 'assistant'; content: string }> = agentStore
      .getMessagesForSession(agentStore.session.session_id)
      .filter(item => item.role === 'user' || item.role === 'agent')
      .slice(-4)
      .map(item => ({
        role: item.role === 'agent' ? 'assistant' : 'user',
        content: item.content.slice(0, 500),
      }))

    const request = createUserMessageRequest(
      message,
      agentStore.session.session_id,
      sceneStore.document.id,
      sceneStore.document.revision,
      sceneSummary,
      selection,
      sceneStore.document.blueprint as Record<string, unknown>,
      agentStore.proceduralMaterialsEnabled,
      recentMessages,
      agentStore.detailLevel,
      agentStore.thinkingMode,
    )

    let payload: string
    try {
      payload = JSON.stringify(request)
      // 先发送请求。创建 Turn 会同步触发在线状态上报。
      this.ws.send(payload)
    } catch (error) {
      console.error('[AgentBridge] 发送 Agent 请求失败', error)
      agentStore.addSystemMessage('Agent 请求发送失败，请重新发送。')
      return null
    }

    agentStore.clearPipelineSteps()
    agentStore.clearThinkingState()
    agentStore.clearExecutionState()
    this.requestContexts.set(request.request_id, {
      sessionId: request.session_id,
      turnId: request.request_id,
      // 服务端持久图托管任务，断线后恢复执行状态。
      durable: true,
      submission: { payload, accountId, checkedAt: Date.now() },
    })
    this.lastEventSequences.set(request.request_id, 0)
    agentStore.startTurn(
      request.request_id,
      request.session_id,
      message,
    )
    void workspaceApi.syncTurnsToServer(
      request.session_id,
      agentStore.getTurnsForSession(request.session_id),
    )
    agentStore.setProcessing(true, '正在提交 Agent 请求…')
    return request.request_id
  }

  stopCurrentGeneration(): boolean {
    if (!agentEnabled) return false
    if (!useAuthStore().canEdit) return false
    const agentStore = useAgentStore()
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false
    const turn = [...agentStore.currentTurns].reverse().find(item => item.status === 'running')
    if (!turn || turn.stop_requested) return false
    const request: StopGenerationRequest = {
      protocol_version: AGENT_PROTOCOL_VERSION, type: 'stop_generation',
      request_id: turn.request_id, session_id: turn.session_id,
    }
    const context = this.requestContexts.get(turn.request_id)
    if (context) delete context.submission
    agentStore.setTurnStopRequested(turn.session_id, turn.request_id, true)
    this.ws.send(JSON.stringify(request))
    void this.syncConversationState(turn.session_id)
    return true
  }

  /** 处理后端返回的业务消息 */
  private handleMessage(message: AgentMessage) {
    const agentStore = useAgentStore()
    if ('request_id' in message && message.request_id
      && !(message.type === 'error' && message.code === 'generation_not_found')) {
      const context = this.requestContexts.get(message.request_id)
      if (context) delete context.submission
    }
    if (['agent_reply', 'error', 'blueprint_generated', 'patch_proposal'].includes(message.type)) {
      void useAuthStore().refresh().catch(() => {})
    }

    switch (message.type) {
      case 'generation_accepted': {
        const turn = agentStore.getTurnsForSession(message.session_id)
          .find(item => item.request_id === message.request_id)
        if (turn?.status === 'running' && turn.steps.length === 0
          && message.session_id === agentStore.currentSessionId) {
          agentStore.setProcessing(true, 'Agent 已接收，正在准备执行…')
        }
        break
      }

      case 'generation_resumed':
        this.requestContexts.set(message.request_id, {
          sessionId: message.session_id,
          turnId: message.request_id,
          durable: true,
        })
        if (
          message.status === 'running'
          && message.session_id === agentStore.currentSessionId
        ) {
          agentStore.setProcessing(true, '正在恢复后台生成任务...')
        }
        if (message.status === 'stopped') {
          agentStore.completeTurn(message.session_id, message.request_id, 'stopped', '用户停止')
          if (message.session_id === agentStore.currentSessionId) agentStore.setProcessing(false)
          this.requestContexts.delete(message.request_id)
        }
        break

      case 'generation_stopped':
        {
          const turn = agentStore.getTurnsForSession(message.session_id).find(t => t.request_id === message.request_id)
          const status = message.status === 'failed' ? 'error' : message.status
          if (turn?.status !== status) {
            agentStore.addSystemMessageForTurn(message.session_id, message.request_id, message.content)
          }
          agentStore.completeTurn(message.session_id, message.request_id, status,
            message.status === 'stopped' ? '用户停止' : undefined)
          if (message.session_id === agentStore.currentSessionId) agentStore.setProcessing(false)
          void this.syncConversationState(message.session_id)
          this.requestContexts.delete(message.request_id)
        }
        break

      case 'agent_step':
        {
        const context = this.requestContexts.get(message.request_id)
        const sessionId = message.session_id || context?.sessionId || agentStore.currentSessionId
        if (sessionId === agentStore.currentSessionId) agentStore.setProcessing(true, message.content)
        const nodeName = message.node || message.step_id || message.stage
        const nodeStatus = message.status || (message.stage === 'finished' ? 'done' : 'running')
        const detail = message.detail || message.content
        const label = message.label || this.stageLabel(message.stage)

        // callback 后会再次进入 final_validate；每轮以最新完整结果替换上一轮，
        // 避免把 18 步重复累计成 36/54/72 步和多个相同错误。
        if (message.stage === 'generating' && nodeName === 'final_validate') {
          agentStore.clearPipelineSteps()
          agentStore.clearTurnValidationSteps(sessionId, message.request_id)
        }

        // validating 阶段的步骤单独存入流水线列表。
        if (message.stage === 'validating') {
          const validationStatus = nodeStatus === 'error' ? 'error'
            : nodeStatus === 'skipped' ? 'skip'
              : detail.startsWith('警告') || detail.includes('⚠️') ? 'warn'
                : 'ok'
          agentStore.addPipelineStep(`${label}: ${detail}`, validationStatus)
          agentStore.addTurnValidationStep(
            sessionId,
            message.request_id,
            `${label}: ${detail}`,
            validationStatus,
          )
        }

        if (message.stage === 'generating') {
          agentStore.updateGeneratingNode(nodeName, nodeStatus, detail, label)
          if (nodeStatus !== 'running') agentStore.completeNodeThinking(nodeName)
        }
        agentStore.updateTurnStep(sessionId, message.request_id, {
          node: nodeName,
          label,
          stage: message.stage,
          status: nodeStatus,
          detail,
        })
        if (message.stage === 'finished') {
          agentStore.completeTurn(
            sessionId,
            message.request_id,
            message.status === 'error' ? 'error' : 'completed',
          )
          if (sessionId === agentStore.currentSessionId) agentStore.setProcessing(false)
          void workspaceApi.syncTurnsToServer(
            sessionId,
            agentStore.getTurnsForSession(sessionId),
          )
        }
        break
        }

      case 'debug_log':
        {
        const context = this.requestContexts.get(message.request_id)
        const sessionId = message.session_id || context?.sessionId || agentStore.currentSessionId
        if (message.category === 'session_metrics') {
          agentStore.setSessionMetrics(message.data as any)
          agentStore.setTurnMetrics(sessionId, message.request_id, message.data as any)
        } else {
          agentStore.addDebugLog(message.category, message.data)
          if (message.category === 'node') {
            agentStore.setTurnDiagnostic(sessionId, message.request_id, message.data as any)
          }
        }
        break
        }

      // plan 不进审核：后端每个产出 plan 的节点都会推一次全量计划，这里整份替换，
      // 所以 replanner 追加的条目也能到齐；plan_item_updated 只是状态变化的增量提示。
      case 'plan_ready':
        agentStore.setTurnPlan(message.session_id, message.request_id, message.plan)
        break

      case 'plan_item_updated':
        agentStore.applyPlanItemUpdate(message.session_id, message.request_id, message.item)
        break

      case 'thinking_delta':
        {
        const context = this.requestContexts.get(message.request_id)
        const sessionId = message.session_id || context?.sessionId || agentStore.currentSessionId
        agentStore.appendThinkingContent(message.delta, message.node)
        agentStore.appendTurnThinking(
          sessionId,
          message.request_id,
          message.node || 'reasoning',
          message.delta,
          message.channel || 'reasoning',
        )
        break
        }

      case 'thinking_status':
        {
        const context = this.requestContexts.get(message.request_id)
        const sessionId = message.session_id || context?.sessionId || agentStore.currentSessionId
        agentStore.setThinkingStatus(message.status, message.content || '')
        agentStore.setTurnThinkingStatus(
          sessionId,
          message.request_id,
          message.status,
          message.content || '',
        )
        if (message.status === 'completed') {
          agentStore.completeAllGeneratingNodes()
        }
        if (message.status === 'error' || message.status === 'unsupported') {
          agentStore.setProcessing(false)
        }
        break
        }

      case 'patch_proposal':
        {
        const context = this.requestContexts.get(message.request_id)
        const sessionId = message.session_id || context?.sessionId || agentStore.currentSessionId
        agentStore.addAgentMessageForTurn(
          sessionId,
          message.request_id,
          message.patch.summary || 'AI 提出了修改建议',
          message.patch
        )
        if (sessionId === agentStore.currentSessionId) {
          agentStore.setPendingPatch(message.patch)
          agentStore.setProcessing(false)
        }
        agentStore.completeTurn(sessionId, message.request_id)
        void this.syncConversationState(sessionId)
        this.requestContexts.delete(message.request_id)
        break
        }

      case 'blueprint_generated':
        {
          const task = this.handleBlueprintGenerated(message)
          this.artifactTasks.set(message.request_id, task)
        }
        break

      case 'agent_reply':
        void this.handleAgentReply(message)
        break

      case 'error':
        {
        const context = this.requestContexts.get(message.request_id)
        const sessionId = message.session_id || context?.sessionId || agentStore.currentSessionId
        if (message.code === 'generation_stop_rejected') {
          agentStore.setTurnStopRequested(sessionId, message.request_id, false)
          agentStore.addSystemMessageForTurn(sessionId, message.request_id, `停止未成功：${message.error}`)
          void this.syncConversationState(sessionId)
          break
        }
        if (message.code === 'generation_not_found') {
          const turn = agentStore.getTurnsForSession(sessionId).find(item => item.request_id === message.request_id)
          const submission = context?.submission
          if (context?.sessionId === sessionId && turn?.status === 'running' && !turn.stop_requested
            && submission?.payload && submission.accountId === useAuthStore().user?.id
            && this.ws?.readyState === WebSocket.OPEN) {
            // 服务端确认没有任务后，用原 request_id 重发一次。
            const payload = submission.payload
            delete submission.payload
            submission.checkedAt = Date.now()
            this.ws.send(payload)
            if (sessionId === agentStore.currentSessionId) {
              agentStore.setProcessing(true, '正在重新提交 Agent 请求…')
            }
            break
          }
          if (turn?.status !== 'running' && turn?.status !== 'waiting_review') {
            this.requestContexts.delete(message.request_id)
            break
          }
        }
        if (message.code === 'model_service_error') {
          agentStore.addSystemMessageForTurn(
            sessionId,
            message.request_id,
            `模型调用失败：${message.error}`,
          )
          agentStore.completeTurn(sessionId, message.request_id, 'error')
          if (sessionId === agentStore.currentSessionId) agentStore.setProcessing(false)
          void this.syncConversationState(sessionId)
          this.requestContexts.delete(message.request_id)
          break
        }
        agentStore.addSystemMessageForTurn(sessionId, message.request_id, `错误: ${message.error}`)
        agentStore.completeTurn(sessionId, message.request_id, 'error', message.error)
        if (sessionId === agentStore.currentSessionId) agentStore.setProcessing(false)
        void this.syncConversationState(sessionId)
        this.requestContexts.delete(message.request_id)
        break
        }
    }
  }

  private stageLabel(stage: string): string {
    return ({
      analyzing: '理解需求',
      generating: '生成方案',
      validating: '校验结果',
      saving: '保存蓝图',
      finished: '处理完成',
    } as Record<string, string>)[stage] || stage
  }

  private interruptNonDurableTurns(reason: string) {
    if (this.requestContexts.size === 0) return
    const agentStore = useAgentStore()
    const affectedSessions = new Set<string>()
    for (const [requestId, context] of this.requestContexts) {
      if (context.durable) continue
      agentStore.addSystemMessageForTurn(context.sessionId, requestId, `错误: ${reason}`)
      agentStore.completeTurn(context.sessionId, requestId, 'error', reason)
      affectedSessions.add(context.sessionId)
      this.requestContexts.delete(requestId)
      this.artifactTasks.delete(requestId)
    }
    if (![...this.requestContexts.values()].some(context => context.durable)) {
      agentStore.setProcessing(false)
    }
    for (const sessionId of affectedSessions) void this.syncConversationState(sessionId)
  }

  /** 重连后重新附着后台任务，并从最后已处理序号继续补发关键事件。 */
  private resumeActiveGenerations() {
    if (!agentEnabled) return
    if (!useAuthStore().canEdit) return
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return

    const agentStore = useAgentStore()
    const targets = new Map<string, { requestId?: string; lastEventSeq: number }>()
    for (const [requestId, context] of this.requestContexts) {
      if (!context.durable) continue
      targets.set(context.sessionId, {
        requestId,
        lastEventSeq: this.lastEventSequences.get(requestId) || 0,
      })
    }
    if (agentStore.currentSessionId && !targets.has(agentStore.currentSessionId)) {
      // 页面刷新后从持久化 Turn 找回 request_id；即使服务端已经完成，也能精确补发。
      const runningTurn = [...agentStore.getTurnsForSession(agentStore.currentSessionId)]
        .reverse()
        .find(turn => turn.status === 'running' || turn.status === 'waiting_review')
      targets.set(agentStore.currentSessionId, {
        requestId: runningTurn?.request_id,
        lastEventSeq: 0,
      })
    }

    for (const [sessionId, target] of targets) {
      if (!sessionId) continue
      this.requestGenerationState(sessionId, target.requestId, target.lastEventSeq)
      const turn = agentStore.getTurnsForSession(sessionId).find(t => t.request_id === target.requestId)
      if (turn?.stop_requested) {
        this.ws.send(JSON.stringify({
          protocol_version: AGENT_PROTOCOL_VERSION, type: 'stop_generation',
          request_id: turn.request_id, session_id: sessionId,
        } satisfies StopGenerationRequest))
      }
    }
  }

  private requestGenerationState(sessionId: string, requestId?: string, lastEventSeq = 0) {
    if (this.ws?.readyState !== WebSocket.OPEN) return
    this.ws.send(JSON.stringify({
      protocol_version: AGENT_PROTOCOL_VERSION,
      type: 'resume_generation',
      request_id: requestId,
      session_id: sessionId,
      last_event_seq: lastEventSeq,
    }))
  }

  /** 处理后端推送的网络错误（心跳超时等） */
  private handleNetworkError(error: string) {
    console.warn('[AgentBridge] 收到网络错误:', error)
    const agentStore = useAgentStore()
    agentStore.setNetworkError(error)
    this.ws?.close()
    agentStore.addSystemMessage(`⚠️ 网络异常: ${error}`)
  }

  /** 处理 AI 正式回复；Blueprint/ScenePatch 只通过独立产物事件处理。 */
  private async handleAgentReply(message: AgentReplyResponse) {
    const agentStore = useAgentStore()
    const context = this.requestContexts.get(message.request_id)
    const sessionId = message.session_id || context?.sessionId || agentStore.currentSessionId
    const artifactSucceeded = await (this.artifactTasks.get(message.request_id) || Promise.resolve(true))
    if (this.deletedSessions.has(sessionId)) return
    agentStore.addAgentMessageForTurn(
      sessionId,
      message.request_id,
      message.content,
      undefined,
      {
        cited_chunk_ids: message.cited_chunk_ids,
        evidence_status: message.evidence_status,
      },
    )
    agentStore.completeTurn(sessionId, message.request_id,
      artifactSucceeded && message.validation_passed !== false ? 'completed' : 'error')
    if (sessionId === agentStore.currentSessionId) agentStore.setProcessing(false)
    await this.syncConversationState(sessionId)
    this.artifactTasks.delete(message.request_id)
    this.requestContexts.delete(message.request_id)
  }

  /** 处理 AI 生成的 Blueprint：绕过缓存读取服务端文件并等待重建完成。 */
  private async handleBlueprintGenerated(message: BlueprintGeneratedResponse): Promise<boolean> {
    const sceneStore = useSceneStore()
    const agentStore = useAgentStore()
    const { filename, file_url: fileUrl } = message
    // session_id 优先取消息里的字段，回退时从 filename basename 里精确提取
    const basename = filename.split('/').pop()?.replace(/\.wild$/, '') ?? ''
    const match = basename.match(/^(session_\d+)/)
    const targetSessionId = message.session_id || (match ? match[1] : basename)

    if (!fileUrl) {
      agentStore.addSystemMessageForTurn(targetSessionId, message.request_id, '错误: 未收到蓝图文件地址')
      if (targetSessionId === agentStore.currentSessionId) agentStore.setProcessing(false)
      return false
    }

    let fileLoaded = false
    try {
      const blueprint = await fetchGeneratedBlueprint(fileUrl, message.request_id)
      if (this.deletedSessions.has(targetSessionId)) return false

      if (!blueprint || typeof blueprint !== 'object' || Array.isArray(blueprint)) {
        throw new Error('响应不是蓝图 JSON 对象')
      }
      fileLoaded = true

      const typedBlueprint = blueprint as unknown as Blueprint
      const name = typeof typedBlueprint.meta?.name === 'string'
        ? `AI 生成 - ${typedBlueprint.meta.name}`
        : 'AI 生成'

      // 更新会话信息（含组件数和建筑类型）
      const elementsCount = (typedBlueprint.geometry?.elements?.length || 0)
      const componentsCount = (typedBlueprint.geometry?.components?.length || 0)
      const displayName = typeof typedBlueprint.meta?.name === 'string' ? typedBlueprint.meta.name : '未命名建筑'
      agentStore.updateSessionInfo(targetSessionId, displayName, elementsCount + componentsCount, componentsCount)
      agentStore.setSessionSaved(targetSessionId)
      const sessionInfo = agentStore.sessions.find(session => session.session_id === targetSessionId)
      if (sessionInfo) {
        sessionInfo.filename = filename
        Object.assign(sessionInfo, pickSessionBlueprintMeta(typedBlueprint.meta))
      }

      // 用户在生成期间切换了会话时，不允许迟到结果覆盖当前画布。
      if (targetSessionId !== agentStore.currentSessionId) {
        agentStore.addSystemMessageForTurn(
          targetSessionId,
          message.request_id,
          `${message.validation_passed === false ? '⚠️' : '✅'} ${displayName} 已生成${message.validation_passed === false ? '，校验未通过' : ''}；切换到该会话后查看`,
        )
        return true
      }

      agentStore.setBlueprintLoaded(filename)
      if (sceneStore.document?.dirty || sceneStore.isCommitting) {
        agentStore.addSystemMessageForTurn(
          targetSessionId, message.request_id, 'AI 蓝图已生成，当前画布保留你的本地草稿。',
        )
        return true
      }
      const reconstructed = await sceneStore.loadBlueprint(
        typedBlueprint, name)
      if (this.deletedSessions.has(targetSessionId)) return false
      if (!reconstructed) {
        const entity = sceneStore.reconstructed
        const reconstructionErrors = entity?.diagnostics.filter(item => item.level === 'error') || []
        if (entity?.meshes.length && reconstructionErrors.length) {
          const details = reconstructionErrors
            .map(item => item.elementId ? `${item.elementId}: ${item.message}` : item.message)
            .join('；')
          agentStore.addSystemMessageForTurn(
            targetSessionId,
            message.request_id,
            `⚠️ Blueprint 已部分加载：${reconstructionErrors.length} 个构件重建失败（${details}）`,
          )
          agentStore.setBlueprintLoaded(filename)
          return true
        }
        throw new Error('Blueprint 已读取，但场景重建失败')
      }

      agentStore.addSystemMessageForTurn(
        targetSessionId,
        message.request_id,
        `${message.validation_passed === false ? '⚠️ 已加载现有建筑，校验未通过' : '✅ Blueprint 已加载'}（${filename}）`,
      )
      agentStore.setBlueprintLoaded(filename)
      return true
    } catch (err) {
      if (this.deletedSessions.has(targetSessionId)) return false
      console.error('[AgentBridge] 拉取蓝图失败:', err)
      agentStore.addSystemMessageForTurn(
        targetSessionId,
        message.request_id,
        fileLoaded ? `⚠️ 蓝图文件已保留，可继续编辑；显示失败：${String(err)}（${filename}）`
          : `❌ 加载蓝图失败: ${filename}`,
      )
      return false
    } finally {
      if (targetSessionId === agentStore.currentSessionId) agentStore.setProcessing(false)
    }
  }

  private async syncConversationState(sessionId: string): Promise<void> {
    if (this.deletedSessions.has(sessionId)) return
    const agentStore = useAgentStore()
    await Promise.all([
      workspaceApi.syncMessagesToServer(sessionId, agentStore.getMessagesForSession(sessionId)),
      workspaceApi.syncTurnsToServer(sessionId, agentStore.getTurnsForSession(sessionId)),
    ])
  }

  /** 处理 pong 响应 */
  private handlePong() {
    if (!useAgentStore().isConnected) return
    const now = Date.now()
    const accountId = useAuthStore().user?.id
    for (const [requestId, context] of this.requestContexts) {
      const submission = context.submission
      if (!submission || submission.accountId !== accountId
        || now - submission.checkedAt < SUBMISSION_CHECK_INTERVAL) continue
      submission.checkedAt = now
      this.requestGenerationState(context.sessionId, requestId)
    }
  }
}

/** 全局单例 */
export const agentBridge = new AgentBridge()

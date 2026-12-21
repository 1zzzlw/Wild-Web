import { ElMessage } from 'element-plus'
import { useAgentStore } from '../stores/agentStore'
import { useAuthStore, type AccountUsage } from '../stores/authStore'
import { compactSceneName, useSceneStore } from '../stores/sceneStore'
import { performanceSession, readHttpTransfer, recordBlueprintTransfer } from '../renderer/performanceSession'
import type { AgentTurn, ChatMessage, SessionInfo, SessionPage } from '../types/agent'
import type { Blueprint } from '../types/blueprint'
import { HttpError, http, sceneUrl } from './http'

type BlueprintImportTarget = SessionInfo & { filename: string }
type SessionChanges = { name?: string; building_type?: string; category_id?: number | null }
type BlueprintSaveTarget = {
  sessionId: string
  revision: number
  operationId?: string
  label?: string
  baseRevision?: number
  categoryId?: number
}

const turnSyncQueues = new Map<string, Promise<boolean>>()
const messageSyncQueues = new Map<string, Promise<boolean>>()
const BLUEPRINT_CACHE_MAX_ENTRIES = 3
const BLUEPRINT_CACHE_MAX_CHARS = 32 * 1024 * 1024
const blueprintCache = new Map<string, { etag: string; text: string }>()
let blueprintCacheAccount = ''

function sessionUrl(sessionId: string) {
  return '/api/sessions/' + encodeURIComponent(sessionId)
}

function buildSceneRelPath(sessionId: string, blueprint: Record<string, unknown>): string {
  // 以浏览器本地日期生成路径，保持与旧文件名规则兼容。
  const now = new Date()
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-')
  const meta = blueprint.meta as Record<string, unknown> | undefined
  const name = typeof meta?.name === 'string' ? meta.name : ''
  const slug = name.replace(/[^\w\u4e00-\u9fff]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40)
  return today + '/' + sessionId + (slug ? '_' + slug : '') + '.wild'
}

async function findBlueprintImportCandidates(filename: string, blueprint: Blueprint): Promise<BlueprintImportTarget[]> {
  let scenes: BlueprintImportTarget[]
  try {
    scenes = (await http.get<BlueprintImportTarget[]>('/api/scenes')).data
  } catch {
    throw new Error('无法查询已有蓝图，请检查连接后重试')
  }
  const sourceSessionId = filename.match(/^(session_[^_]+)(?:_|\.)/)?.[1]
  const name = blueprint.meta.name ? compactSceneName(blueprint.meta.name) : ''
  const matches = scenes.filter(item => item.filename?.split('/').pop() === filename
    || Boolean(sourceSessionId && item.session_id === sourceSessionId)
    || Boolean(name && compactSceneName(item.name) === name))
  if (matches.some(item => !item.session_id)) throw new Error('已有蓝图缺少关联会话，请先修复该记录')
  return matches.map(item => ({ ...item, status: 'saved' as const }))
}

async function syncBlueprintToBackend(
  blueprint: Record<string, unknown>,
  target?: BlueprintSaveTarget,
): Promise<boolean> {
  const auth = useAuthStore()
  if (!auth.canEdit) return false
  const accountId = auth.user?.id
  const agent = useAgentStore()
  const sessionId = target?.sessionId || agent.currentSessionId
  if (!sessionId) return false

  const session = agent.sessions.find(item => item.session_id === sessionId)
  const payload = { ...blueprint }
  const editor = payload.editor && typeof payload.editor === 'object' ? { ...payload.editor } : {}
  payload.editor = { ...editor, revision: target?.revision ?? useSceneStore().document?.revision ?? 1 }
  const relPath = session?.filename || buildSceneRelPath(sessionId, payload)
  try {
    const { data } = await http.put<{ usage?: AccountUsage }>(sceneUrl(relPath), payload, {
      headers: {
        ...(target?.operationId ? { 'X-Operation-Id': target.operationId } : {}),
        ...(target?.label ? { 'X-Operation-Label': encodeURIComponent(target.label.slice(0, 200)) } : {}),
        ...(target?.baseRevision !== undefined ? { 'X-Base-Revision': String(target.baseRevision) } : {}),
        ...(target?.categoryId !== undefined ? { 'X-Building-Category': String(target.categoryId) } : {}),
      },
    })
    if (session) session.filename = relPath
    if (accountId && data.usage) auth.updateUsage(accountId, data.usage)
    else void auth.refresh().catch(() => {})
    return true
  } catch (error) {
    const status = error instanceof HttpError ? error.status : undefined
    const message = status === 409 ? '服务器蓝图已更新，当前草稿仍保留在本地'
      : status && error instanceof HttpError ? error.message
        : '无法连接服务器，当前草稿仍保留在本地'
    ElMessage.error({ offset: 72, message })
    if (status === 423 && session) session.locked = true
    if (status) void auth.refresh().catch(() => {})
    return false
  }
}

async function getSessionInfo(sessionId: string, signal?: AbortSignal): Promise<SessionInfo> {
  return (await http.get<SessionInfo>(sessionUrl(sessionId), { signal })).data
}

async function loadSessionBlueprint(sessionId: string, signal?: AbortSignal, filename?: string): Promise<Record<string, unknown> | null> {
  const profileSession = performanceSession.value
  const auth = useAuthStore()
  const account = auth.user?.id || 'guest'
  if (account !== blueprintCacheAccount) {
    blueprintCache.clear()
    blueprintCacheAccount = account
  }
  const session = useAgentStore().sessions.find(item => item.session_id === sessionId)
  let relPath = filename || session?.filename
  if (!relPath && session?.status === 'draft') return null
  let cacheKey: string | undefined
  try {
    relPath ||= (await getSessionInfo(sessionId, signal)).filename ?? undefined
    if (!relPath || signal?.aborted || (auth.user?.id || 'guest') !== account) return null
    cacheKey = sceneUrl(relPath)
    const cached = blueprintCache.get(cacheKey)
    const startedAt = profileSession ? performance.now() : 0
    const response = await http.get<string>(cacheKey, {
      signal,
      responseType: 'text',
      headers: cached ? { 'If-None-Match': cached.etag } : undefined,
      validateStatus: status => (status >= 200 && status < 300) || status === 304,
    })
    if (signal?.aborted || (auth.user?.id || 'guest') !== account) return null
    const reused = response.status === 304
    const text = reused ? cached?.text : response.data
    if (text === undefined) return null
    const blueprint = JSON.parse(text)
    if (profileSession && profileSession === performanceSession.value && blueprint && typeof blueprint === 'object') {
      const transfer = readHttpTransfer(cacheKey, response.status, response.headers, startedAt)
      recordBlueprintTransfer(blueprint, profileSession, reused ? {
        ...transfer,
        rawBytes: new TextEncoder().encode(text).byteLength,
      } : transfer)
    }
    blueprintCache.delete(cacheKey)
    // 按总空间保留近期蓝图，单份大蓝图可以占用原本闲置的空间。
    const etag = reused ? cached?.etag : response.headers.etag
    if (typeof etag === 'string' && etag && text.length <= BLUEPRINT_CACHE_MAX_CHARS) {
      let cachedChars = [...blueprintCache.values()].reduce((total, entry) => total + entry.text.length, text.length)
      for (const [url, entry] of blueprintCache) {
        if (blueprintCache.size < BLUEPRINT_CACHE_MAX_ENTRIES && cachedChars <= BLUEPRINT_CACHE_MAX_CHARS) break
        blueprintCache.delete(url)
        cachedChars -= entry.text.length
      }
      blueprintCache.set(cacheKey, { etag, text })
    }
    return blueprint
  } catch (error) {
    if (cacheKey && error instanceof HttpError && [401, 403, 404].includes(error.status ?? 0)) {
      blueprintCache.delete(cacheKey)
    }
    if (!signal?.aborted && !(error instanceof HttpError && error.status)) {
      console.error('[WorkspaceAPI] 加载会话蓝图失败:', error)
    }
    return null
  }
}

async function deleteSession(sessionId: string): Promise<{ ok: boolean; error?: string }> {
  const auth = useAuthStore()
  if (!auth.canEdit) return { ok: false, error: '请使用账号密码登录后操作' }
  const target = useAgentStore().sessions.find(item => item.session_id === sessionId)
  if (target?.locked) return { ok: false, error: '蓝图已锁定，请先由管理员解锁' }
  if (target?.filename && !auth.isAdmin) return { ok: false, error: '删除蓝图需要管理员权限' }
  const accountId = auth.user?.id
  try {
    // 等待在途写入，防止删除后的迟到写入重新创建会话。
    await Promise.all([turnSyncQueues.get(sessionId), messageSyncQueues.get(sessionId)])
    if (!auth.canEdit || auth.user?.id !== accountId) return { ok: false, error: '登录状态已改变，请重试' }
    await http.delete(sessionUrl(sessionId))
    return { ok: true }
  } catch (error) {
    if (error instanceof HttpError && error.status === 404) return { ok: true }
    return { ok: false, error: error instanceof HttpError && error.status
      ? error.message : '无法连接服务器，会话仍然保留' }
  }
}

async function fetchSessionList(
  options: { cursor?: string; search: string; category: number; resume?: string },
  signal: AbortSignal,
): Promise<SessionPage | null> {
  try {
    const { data } = await http.get<SessionPage>('/api/sessions', {
      signal,
      params: {
        limit: 20,
        cursor: options.cursor,
        search: options.search || undefined,
        category_id: options.category >= 0 ? options.category : undefined,
        resume: options.resume,
      },
    })
    return Array.isArray(data.items) ? data : null
  } catch (error) {
    if (!signal.aborted) console.error('[WorkspaceAPI] 获取会话列表失败:', error)
    return null
  }
}

async function fetchSessionHistory<T>(sessionId: string, type: 'messages' | 'turns', signal?: AbortSignal): Promise<T[] | null> {
  try {
    return (await http.get<T[]>(sessionUrl(sessionId) + '/' + type, { signal })).data
  } catch (error) {
    if (!signal?.aborted) console.error('[WorkspaceAPI] 获取会话历史失败:', error)
    return null
  }
}

async function syncHistory(sessionId: string, type: 'messages' | 'turns', data: unknown): Promise<boolean> {
  const auth = useAuthStore()
  if (!auth.canEdit) return false
  const accountId = auth.user?.id
  const body = JSON.stringify(data)
  const queues = type === 'messages' ? messageSyncQueues : turnSyncQueues
  const previous = queues.get(sessionId) ?? Promise.resolve(true)
  const pending = previous.then(async () => {
    if (!auth.canEdit || auth.user?.id !== accountId) return false
    try {
      await http.request({
        url: sessionUrl(sessionId) + '/' + type,
        method: type === 'messages' ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        data: body,
      })
      return true
    } catch (error) {
      console.error('[WorkspaceAPI] 同步会话历史失败:', error)
      return false
    }
  })
  queues.set(sessionId, pending)
  try {
    return await pending
  } finally {
    if (queues.get(sessionId) === pending) queues.delete(sessionId)
  }
}

async function updateSessionMeta(sessionId: string, updates: SessionChanges): Promise<boolean> {
  if (!useAuthStore().canEdit) return false
  try {
    await http.put(sessionUrl(sessionId), updates)
    return true
  } catch (error) {
    if ('category_id' in updates && error instanceof HttpError && error.status) ElMessage.error(error.message)
    return false
  }
}

export const workspaceApi = {
  findBlueprintImportCandidates,
  syncBlueprintToBackend,
  getSessionInfo,
  loadSessionBlueprint,
  deleteSession,
  fetchSessionList,
  fetchSessionMessages: (id: string, signal?: AbortSignal) => fetchSessionHistory<ChatMessage>(id, 'messages', signal),
  fetchSessionTurns: (id: string, signal?: AbortSignal) => fetchSessionHistory<AgentTurn>(id, 'turns', signal),
  syncMessagesToServer: (id: string, messages: ChatMessage[]) => syncHistory(id, 'messages', messages),
  syncTurnsToServer: (id: string, turns: AgentTurn[]) => syncHistory(id, 'turns', { turns }),
  updateSessionMeta,
}

import { useAuthStore } from '../stores/authStore'
import { HttpError, http } from './http'

export const agentEnabled = import.meta.env.VITE_AGENT_ENABLED === undefined
  ? import.meta.env.PROD
  : import.meta.env.VITE_AGENT_ENABLED === 'true'

export async function fetchGeneratedBlueprint(path: string, requestId: string): Promise<unknown> {
  if (!path.startsWith('/api/scenes/')) throw new Error('蓝图文件地址无效')
  return (await http.get<unknown>(path, { params: { request_id: requestId } })).data
}

/** Trace 与回复事件可能先后落盘，收到 404 时短暂等待后重试。 */
export async function submitRagFeedback(sessionId: string, requestId: string, rating: 'up' | 'down'): Promise<boolean> {
  if (!agentEnabled || !useAuthStore().canEdit) return false
  for (const delay of [0, 150, 400]) {
    if (delay > 0) await new Promise(resolve => window.setTimeout(resolve, delay))
    try {
      await http.post('/api/rag/feedback', { session_id: sessionId, request_id: requestId, rating })
      return true
    } catch (error) {
      if (!(error instanceof HttpError && error.status === 404)) return false
    }
  }
  return false
}

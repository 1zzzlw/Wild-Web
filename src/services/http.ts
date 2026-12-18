import axios from 'axios'

export class HttpError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

function detailMessage(detail: unknown): string {
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    return detail.map(item => typeof item?.msg === 'string' ? item.msg : '').filter(Boolean).join('；')
  }
  if (detail && typeof detail === 'object' && 'message' in detail && typeof detail.message === 'string') {
    const issue = 'issues' in detail && Array.isArray(detail.issues) && typeof detail.issues[0] === 'string'
      ? detail.issues[0]
      : ''
    return issue ? detail.message + '：' + issue : detail.message
  }
  return ''
}

export const http = axios.create({
  adapter: 'fetch',
  withCredentials: true,
  fetchOptions: { cache: 'no-store' },
})

http.interceptors.response.use(undefined, error => {
  if (axios.isCancel(error) || !axios.isAxiosError(error)) return Promise.reject(error)

  const detail = error.response?.data?.detail
  // 让 UI 保留后端提示与状态码，日志中的错误对象不包含请求体或凭据。
  return Promise.reject(new HttpError(
    detailMessage(detail) || (error.response ? '请求失败，请稍后重试' : '无法连接服务器'),
    error.response?.status,
  ))
})

export async function apiRequest<T>(url: string, method = 'GET', data?: unknown, signal?: AbortSignal): Promise<T> {
  return (await http.request<T>({ url, method, data, signal })).data
}

export function sceneUrl(filename: string) {
  return '/api/scenes/' + filename.split('/').map(encodeURIComponent).join('/')
}

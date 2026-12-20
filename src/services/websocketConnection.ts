/** 两条 WebSocket 共用连接生命周期、心跳和退避重连策略。 */
export const WEBSOCKET_PROTOCOL_VERSION = '1.0' as const
export type WebSocketConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting'

const PING_INTERVAL = 15_000
const PONG_TIMEOUT = 30_000
const MAX_RETRY_DELAY = 30_000

export function sameOriginWebSocketUrl(path: string): string {
  if (typeof window === 'undefined') return `ws://localhost${path}`
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}${path}`
}

interface SocketHandlers<T> {
  url: () => string
  canConnect?: () => boolean
  onStatus: (status: WebSocketConnectionStatus) => void
  onOpen?: () => void
  onMessage: (message: T) => void
  onClose?: (event: CloseEvent) => void
  onPing?: () => void
}

export class WebSocketConnection<T> {
  private readonly handlers: SocketHandlers<T>
  private ws: WebSocket | null = null
  private active = false
  private retryDelay = 1000
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  private lastReceivedAt = 0

  constructor(handlers: SocketHandlers<T>) {
    this.handlers = handlers
  }

  get socket(): WebSocket | null {
    return this.ws
  }

  connect() {
    if (this.ws || this.handlers.canConnect?.() === false) return
    this.active = true
    this.cancelRetry()
    this.retryDelay = 1000
    document.addEventListener('visibilitychange', this.onVisibility)
    this.open()
  }

  disconnect() {
    this.active = false
    this.cancelRetry()
    this.stopTimers()
    document.removeEventListener('visibilitychange', this.onVisibility)
    const socket = this.ws
    this.ws = null
    socket?.close()
    this.handlers.onStatus('disconnected')
  }

  send(message: object) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message))
    }
  }

  private open(retrying = false) {
    if (!this.active || this.ws || this.handlers.canConnect?.() === false) return
    this.handlers.onStatus(retrying ? 'reconnecting' : 'connecting')
    let socket: WebSocket
    try {
      socket = new WebSocket(this.handlers.url())
    } catch {
      this.scheduleRetry()
      return
    }
    this.ws = socket
    this.connectTimer = setTimeout(() => socket.close(), 10_000)

    socket.onopen = () => {
      if (this.ws !== socket) return
      this.stopTimers()
      this.retryDelay = 1000
      this.lastReceivedAt = Date.now()
      this.handlers.onStatus('connected')
      this.heartbeatTimer = setInterval(() => {
        if (Date.now() - this.lastReceivedAt >= PING_INTERVAL + PONG_TIMEOUT) {
          socket.close()
        } else {
          this.ping()
        }
      }, PING_INTERVAL)
      this.handlers.onOpen?.()
    }

    socket.onmessage = (event) => {
      if (this.ws !== socket) return
      try {
        const message: T = JSON.parse(event.data)
        this.lastReceivedAt = Date.now()
        this.handlers.onMessage(message)
      } catch (error) {
        console.error('[WebSocket] 消息处理失败', error)
      }
    }

    socket.onerror = () => socket.close()
    socket.onclose = (event) => {
      if (this.ws !== socket) return
      this.ws = null
      this.stopTimers()
      this.handlers.onClose?.(event)
      this.scheduleRetry()
    }
  }

  private ping() {
    this.send({ type: 'ping', protocol_version: WEBSOCKET_PROTOCOL_VERSION, timestamp: Date.now() })
    this.handlers.onPing?.()
  }

  private onVisibility = () => {
    if (document.hidden || !this.active) return
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.lastReceivedAt = Date.now()
      this.ping()
    } else if (!this.ws) {
      this.cancelRetry()
      this.open(true)
    }
  }

  private scheduleRetry() {
    this.handlers.onStatus('disconnected')
    if (!this.active || this.retryTimer || this.handlers.canConnect?.() === false) return
    const delay = Math.round(this.retryDelay * (0.75 + Math.random() * 0.5))
    this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_DELAY)
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.open(true)
    }, delay)
  }

  private cancelRetry() {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  private stopTimers() {
    if (this.connectTimer !== null) clearTimeout(this.connectTimer)
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer)
    this.connectTimer = null
    this.heartbeatTimer = null
  }
}

import { WebSocketConnection, WEBSOCKET_PROTOCOL_VERSION, sameOriginWebSocketUrl } from '../../services/websocketConnection'
import { trackSessionActivity } from './activity'
import { usePresenceStore } from './store'
import { PRESENCE_VISITOR_NAME_CHANGED_EVENT } from './types'
import type { PresenceUpdateResponse } from './types'

type PresenceMessage = PresenceUpdateResponse | {
  type: 'pong' | 'network_error' | 'error'
  protocol_version: string
}

class PresenceConnection {
  private activity: ReturnType<typeof trackSessionActivity> | null = null
  private readonly connection = new WebSocketConnection<PresenceMessage>({
    url: () => {
      const name = usePresenceStore().visitorName
      const url = sameOriginWebSocketUrl('/ws/presence')
      return name ? `${url}?visitor_name=${encodeURIComponent(name)}` : url
    },
    onStatus: status => usePresenceStore().setConnectionStatus(status),
    onOpen: () => {
      this.activity?.dispose()
      this.activity = trackSessionActivity(state => this.connection.send({
        type: 'presence_activity', protocol_version: WEBSOCKET_PROTOCOL_VERSION, ...state,
      }))
    },
    onMessage: message => {
      if (message.protocol_version !== WEBSOCKET_PROTOCOL_VERSION) return
      if (message.type === 'presence_update') {
        usePresenceStore().updatePresence(message.online_count, message.clients, message.session_activity_supported)
      } else if (message.type === 'network_error') {
        this.connection.socket?.close()
      }
    },
    onClose: () => this.stopActivity(),
    onPing: () => this.activity?.publish(),
  })

  private onNameChange = (event: Event) => {
    const name = (event as CustomEvent<unknown>).detail
    if (typeof name === 'string') {
      this.connection.send({
        type: 'presence_identify', protocol_version: WEBSOCKET_PROTOCOL_VERSION, display_name: name,
      })
    }
  }

  connect() {
    window.addEventListener(PRESENCE_VISITOR_NAME_CHANGED_EVENT, this.onNameChange)
    this.connection.connect()
  }

  disconnect() {
    window.removeEventListener(PRESENCE_VISITOR_NAME_CHANGED_EVENT, this.onNameChange)
    this.stopActivity()
    this.connection.disconnect()
  }

  private stopActivity() {
    this.activity?.dispose()
    this.activity = null
  }
}

export const presenceConnection = new PresenceConnection()

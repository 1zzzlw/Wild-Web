import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { HttpError, http } from '../services/http'

export type UsageKind = 'operations' | 'ai'
export type AccountUsage = Record<UsageKind, {
  remaining: number | null; used: number; daily_limit: number | null; resets_at: number
}>
export interface LoginUser {
  id?: string
  username: string
  email?: string
  identity?: 1 | 2
  role: 'editor' | 'guest'
  is_admin?: boolean
  usage?: AccountUsage
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<LoginUser | null>(null)
  const initialized = ref(false)
  const canEdit = computed(() => user.value?.role === 'editor')
  const isGuest = computed(() => user.value?.role === 'guest')
  const isAdmin = computed(() => canEdit.value && user.value?.identity === 2)
  let refreshRequest: Promise<void> | null = null
  let stateRevision = 0

  function adoptUser(value: LoginUser | null) { stateRevision++; user.value = value }

  function updateUsage(accountId: string, usage: AccountUsage) {
    if (user.value?.id === accountId) adoptUser({ ...user.value, usage })
  }

  function hasQuota(kind: UsageKind) {
    return canEdit.value && (isAdmin.value || (user.value?.usage?.[kind]?.remaining ?? 0) > 0)
  }

  async function refresh() {
    if (refreshRequest) return refreshRequest
    refreshRequest = (async () => {
      const revision = stateRevision
      try {
        const { data } = await http.get<LoginUser | null>('/api/auth/session')
        if (revision === stateRevision) adoptUser(data)
      } catch (error) {
        if (!(error instanceof HttpError && error.status)) throw error
      } finally { refreshRequest = null }
    })()
    return refreshRequest
  }

  async function login(email?: string, password?: string) {
    const { data } = email === undefined
      ? await http.post<LoginUser>('/api/auth/guest')
      : await http.post<LoginUser>('/api/auth/login', { email, password })
    adoptUser(data)
    initialized.value = true
  }

  async function sendEmailCode(email: string): Promise<{ resend_after: number; expires_in: number }> {
    return (await http.post<{ resend_after: number; expires_in: number }>('/api/auth/email-code', { email })).data
  }

  async function sendPasswordResetCode(email: string) {
    return (await http.post<{ resend_after: number; expires_in: number }>(
      '/api/auth/password-reset/email-code', { email },
    )).data
  }

  async function verifyPasswordResetCode(email: string, code: string) {
    return (await http.post<{ reset_token: string; expires_in: number }>(
      '/api/auth/password-reset/verify', { email, code },
    )).data
  }

  async function resetPassword(body: { email: string; reset_token: string; password: string; confirm_password: string }) {
    await http.post('/api/auth/password-reset', body)
    adoptUser(null)
  }

  async function register(body: { username: string; email: string; password: string; confirm_password: string; code: string }) {
    adoptUser((await http.post<LoginUser>('/api/auth/register', body)).data)
    initialized.value = true
  }

  async function restore() {
    const revision = stateRevision
    try {
      const { data } = await http.get<LoginUser | null>('/api/auth/session')
      if (revision === stateRevision) adoptUser(data)
    } catch { if (revision === stateRevision) adoptUser(null) }
    initialized.value = true
  }

  async function logout() {
    await http.post('/api/auth/logout')
    adoptUser(null)
  }

  return { user, initialized, canEdit, isGuest, isAdmin, hasQuota, updateUsage, refresh, login, sendEmailCode, register, sendPasswordResetCode, verifyPasswordResetCode, resetPassword, restore, logout }
})

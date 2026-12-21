/**
 * 通用工具函数
 * 
 * 提供项目中常用的工具函数：
 * 
 * - deepClone(): 深拷贝对象
 *   - 用于 Patch 应用前复制 Blueprint
 *   - 避免直接修改原对象
 * 
 * - generateId(): 生成唯一 ID
 *   - 格式：prefix_timestamp_random
 *   - 用于生成 patch_id、session_id 等
 * 
 * - debounce(): 防抖函数
 *   - 用于输入框、窗口 resize 等高频事件
 *   - 避免频繁触发重建和渲染
 */

export function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj))
}

export function generateId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
}

/** 在 HTTP 和 HTTPS 环境中生成标准的随机 UUID v4。 */
export function generateUuid(): string {
  const crypto = globalThis.crypto
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }

  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function debounce<T extends (...args: any[]) => void>(
  fn: T,
  delay: number
): (...args: Parameters<T>) => void {
  let timeoutId: ReturnType<typeof setTimeout> | null = null
  return (...args: Parameters<T>) => {
    if (timeoutId) clearTimeout(timeoutId)
    timeoutId = setTimeout(() => fn(...args), delay)
  }
}

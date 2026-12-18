import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref, watchEffect } from 'vue'

type Mode = 'light' | 'dark' | 'system'
const MODE_KEY = 'wild_editor_theme'
const GLASS_KEY = 'wild_editor_appearance'
export const opacityRange = { min: 72, max: 100, initial: 84 }
export const blurRange = { min: 0, max: 32, initial: 18 }
export const accentColors = ['#A6B9ED', '#83CBDF', '#91D2B2', '#DBB784', '#DDA0B2', '#99623F']

function within(value: unknown, range: typeof blurRange) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(range.min, Math.min(range.max, Math.round(value))) : range.initial
}

// 自选颜色保留在色板中。用于文字和控件时，根据玻璃面板在亮/暗背景上的亮度调整对比。
function readableAccent(hex: string, dark: boolean) {
  const rgb = [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16))
  const weights = [0.2126, 0.7152, 0.0722]
  for (let step = 0; step <= 10; step++) {
    const channels = rgb.map(value => Math.round(value + ((dark ? 255 : 0) - value) * step / 10))
    const luminance = channels.reduce((sum, value, i) => {
      const s = value / 255
      return sum + weights[i]! * (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4)
    }, 0)
    if (dark ? luminance >= .52 : luminance <= .095) {
      return '#' + channels.map(value => value.toString(16).padStart(2, '0')).join('')
    }
  }
  return dark ? '#ffffff' : '#000000'
}

export const useThemeStore = defineStore('theme', () => {
  let savedMode: string | null = null
  let saved: { accent?: string; opacity?: number; blur?: number } = {}
  try {
    savedMode = localStorage.getItem(MODE_KEY)
    saved = JSON.parse(localStorage.getItem(GLASS_KEY) || '{}') || {}
  } catch { /* 隐私模式或旧缓存使用默认外观。 */ }
  const mode = ref<Mode>(savedMode === 'system' || savedMode === 'light' ? savedMode : 'dark')
  const accent = ref(/^#[\da-f]{6}$/i.test(saved.accent ?? '') ? saved.accent! : '')
  const opacity = ref(within(saved.opacity, opacityRange))
  const blur = ref(within(saved.blur, blurRange))
  const media = window.matchMedia('(prefers-color-scheme: dark)')
  const systemDark = ref(media.matches)
  const syncSystem = () => { systemDark.value = media.matches }
  media.addEventListener('change', syncSystem)
  onScopeDispose(() => media.removeEventListener('change', syncSystem))
  const isDark = computed(() => mode.value === 'system' ? systemDark.value : mode.value === 'dark')
  const selectedAccent = computed(() => accent.value || (isDark.value ? accentColors[0]! : accentColors[5]!))
  const ink = computed(() => readableAccent(selectedAccent.value, isDark.value))

  watchEffect(() => {
    const root = document.documentElement
    root.dataset.theme = isDark.value ? 'dark' : 'light'
    root.style.setProperty('--studio-accent', ink.value)
    root.style.setProperty('--glass-opacity', opacity.value + '%')
    root.style.setProperty('--glass-filter', blur.value && opacity.value < 100 ? 'blur(' + blur.value + 'px)' : 'none')
    try {
      localStorage.setItem(MODE_KEY, mode.value)
      localStorage.setItem(GLASS_KEY, JSON.stringify({ accent: accent.value, opacity: opacity.value, blur: blur.value }))
    } catch { /* 本页仍应用修改。 */ }
  }, { flush: 'sync' })

  function toggle() { mode.value = isDark.value ? 'light' : 'dark' }
  function reset() {
    mode.value = 'dark'
    accent.value = ''
    opacity.value = opacityRange.initial
    blur.value = blurRange.initial
  }
  return { mode, isDark, accent, selectedAccent, opacity, blur, toggle, reset }
})

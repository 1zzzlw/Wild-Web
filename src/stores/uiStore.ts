import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { useAuthStore } from './authStore'

export type PanelType = 'sceneTree' | 'properties' | 'validation' | 'assets' | 'look' | 'aiChat' | 'sessions' | 'building'
// 保留其余工作台面板的快捷键编号。
export const PANEL_SHORTCUTS: readonly (PanelType | undefined)[] = ['sceneTree', undefined, 'properties', 'validation', 'assets', 'look', 'aiChat', 'sessions', 'building']
export function isGuestPanel(panel: PanelType) {
  return panel === 'sceneTree' || panel === 'validation' || panel === 'sessions'
}
const STORAGE_KEY = 'wild_editor_layout_v2'
function readPreferences() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {} } catch { return {} }
}
export const useUIStore = defineStore('ui', () => {
  const preferences = readPreferences()
  const savedPanel = preferences.panel === 'library' ? 'building' : preferences.panel
  const activePanel = ref<PanelType>(savedPanel && PANEL_SHORTCUTS.includes(savedPanel) ? savedPanel : 'sceneTree')
  const narrowScreen = typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches
  const panelOpen = ref(typeof preferences.open === 'boolean' ? preferences.open : !narrowScreen)
  const sidebarHidden = ref(false)
  const panelWidth = ref(Number.isFinite(preferences.width) ? Math.min(760, Math.max(300, preferences.width)) : 360)
  const viewportFocused = ref(false)
  const flightCameraActive = ref(false)
  const shortcutsVisible = ref(false)
  const animationsEnabled = true
  const soundsEnabled = true
  function openPanel(panel: PanelType) {
    if (!useAuthStore().canEdit && !isGuestPanel(panel)) return
    activePanel.value = panel
    sidebarHidden.value = false
    panelOpen.value = true
    viewportFocused.value = false
  }
  function selectPanel(panel: PanelType) {
    if (panel === activePanel.value) panelOpen.value = !panelOpen.value
    else openPanel(panel)
  }
  function setPanelWidth(width: number) { panelWidth.value = Math.max(300, Math.min(760, width)) }
  watch([activePanel, panelOpen, panelWidth], ([panel, open, width]) => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ panel, open, width })) } catch { /* 偏好存储不可用。 */ }
  })
  return { activePanel, panelOpen, panelWidth, sidebarHidden, viewportFocused, flightCameraActive, shortcutsVisible,
    animationsEnabled, soundsEnabled, openPanel, selectPanel, setPanelWidth }
})

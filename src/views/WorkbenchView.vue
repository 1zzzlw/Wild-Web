<template>
  <LoginGate v-if="!auth.user || !editorReady" :checking="!auth.initialized" />
  <div v-else :class="['wild-editor', { 'viewport-focused': ui.viewportFocused, 'reduce-motion': !ui.animationsEnabled }]" @click.capture="handleClickSound">
    <EditorTopBar v-show="!ui.viewportFocused" />
    <div class="editor-main">
      <LeftPanel ref="leftPanel" v-show="sidebarVisible" />
      <main ref="viewportRef" class="viewport-container" :aria-label="editor.view === '2d' ? '建筑平面视口' : '建筑渲染视口'">
        <FloorPlanViewport v-show="editor.view === '2d'" :active="editor.view === '2d'" :sidebar-inset="sidebarInset"
          :input-locked="scene.isCommitting" @exit="exitViewport" />
        <CanvasViewport v-show="editor.view === '3d'" :active="editor.view === '3d'"
          :input-locked="scene.isCommitting" @exit="exitViewport" />
        <ViewportToolDock v-show="editor.view === '3d' && !roaming.active" />
        <button v-if="ui.sidebarHidden && !ui.viewportFocused && !roaming.active && !ui.flightCameraActive" class="restore-sidebar" type="button"
          aria-label="显示侧栏" title="显示侧栏" @click="ui.sidebarHidden = false"><el-icon><DArrowRight /></el-icon></button>
        <CharacterRoamingPanel v-if="editor.view === '3d'">
          <button class="flight-camera-toggle" type="button" aria-label="摄像机模式" :aria-pressed="ui.flightCameraActive"
            title="W/A/S/D 移动 · 空格上升 · Shift 下降 · 右键拖动转向 · Esc 退出"
            @click="ui.flightCameraActive = !ui.flightCameraActive">
            <el-icon><VideoCamera /></el-icon><span>摄像机</span>
          </button>
          <button class="viewport-expand" type="button" :aria-label="ui.viewportFocused ? '退出渲染全屏' : '渲染界面全屏'"
            :aria-pressed="ui.viewportFocused" aria-keyshortcuts="Shift+F" :title="ui.viewportFocused ? '退出全屏 · Esc' : '渲染界面全屏 · Shift+F'"
            @click="ui.viewportFocused = !ui.viewportFocused">
            <el-icon><FullScreen /></el-icon><span>{{ ui.viewportFocused ? '退出全屏' : '全屏' }}</span>
          </button>
        </CharacterRoamingPanel>
        <p v-if="ui.flightCameraActive" class="camera-controls" role="status">W/A/S/D 移动 · 空格上升 · Shift 下降 · 右键拖动转向 · Esc 退出</p>
      </main>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { DArrowRight, FullScreen, VideoCamera } from '@element-plus/icons-vue'
import { agentBridge } from '../agent/agentBridge'
import LoginGate from '../components/auth/LoginGate.vue'
import { useAuthStore } from '../stores/authStore'
import { usePresenceStore } from '../extensions/presence/store'
import { presenceConnection } from '../extensions/presence/connection'
import { isGuestPanel, useUIStore, PANEL_SHORTCUTS } from '../stores/uiStore'
import { useSceneStore } from '../stores/sceneStore'
import { useHistoryStore } from '../stores/historyStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { useRenderPanelStore } from '../stores/renderPanelStore'
import { usePlanEditorStore } from '../stores/planEditorStore'
import { playUISound } from '../utils/uiSound'
import EditorTopBar from '../components/layout/EditorTopBar.vue'
import LeftPanel from '../components/layout/LeftPanel.vue'
import CanvasViewport from '../components/viewport/CanvasViewport.vue'
import FloorPlanViewport from '../components/viewport/FloorPlanViewport.vue'
import ViewportToolDock from '../components/viewport/ViewportToolDock.vue'
import CharacterRoamingPanel from '../extensions/characterRoaming/CharacterRoamingPanel.vue'
import { useCharacterRoamingStore } from '../extensions/characterRoaming/store'
const ui = useUIStore()
defineOptions({ name: 'WorkbenchView' })
let workbenchActive = true
let workbenchDisposed = false
const scene = useSceneStore()
const history = useHistoryStore()
const workspace = useWorkspaceStore()
const render = useRenderPanelStore()
const editor = usePlanEditorStore()
const presence = usePresenceStore()
const auth = useAuthStore()
const roaming = useCharacterRoamingStore()
const sidebarVisible = computed(() => !ui.viewportFocused && !ui.sidebarHidden && !roaming.active && !ui.flightCameraActive)
const editorReady = ref(false)
const viewportRef = ref<HTMLElement>()
const leftPanel = ref<InstanceType<typeof LeftPanel>>()
const sidebarInset = ref(0)
let nativeFullscreen = false
watch(leftPanel, (component, _, onCleanup) => {
  if (!component) { sidebarInset.value = 0; return }
  const root = component.$el as HTMLElement
  const measure = () => { sidebarInset.value = root.offsetWidth ? root.offsetLeft + root.offsetWidth : 0 }
  const observer = new ResizeObserver(measure)
  observer.observe(root)
  measure()
  onCleanup(() => observer.disconnect())
})
watch(() => editor.view, view => {
  if (view !== '2d') return
  roaming.stop()
  ui.flightCameraActive = false
})
function enterEditor() {
  if (editorReady.value || !auth.user) return
  editorReady.value = true
  presence.setVisitorName(auth.user.username)
  if (!auth.canEdit && !isGuestPanel(ui.activePanel)) {
    const wasOpen = ui.panelOpen
    ui.openPanel('sceneTree')
    ui.panelOpen = wasOpen
  }
  scene.document = scene.createEmptyDocument()
  const accountId = auth.user.id
  presenceConnection.disconnect()
  presenceConnection.connect()
  agentBridge.disconnect()
  if (auth.canEdit) agentBridge.connect()
  void workspace.restoreSessions().catch(error => console.error('恢复会话失败', error)).then(() => {
    if (!workbenchDisposed && auth.canEdit && auth.user?.id === accountId) agentBridge.connect()
  })
}
watch(() => auth.user, (user, previous) => {
  if (user) {
    if (editorReady.value && (user.id !== previous?.id || user.role !== previous?.role)) {
      presence.setVisitorName(user.username)
      presenceConnection.disconnect()
      presenceConnection.connect()
      agentBridge.disconnect()
      if (auth.canEdit) agentBridge.connect()
    } else {
      enterEditor()
    }
  } else if (editorReady.value) {
    editorReady.value = false
    agentBridge.disconnect()
    presenceConnection.disconnect()
    presenceConnection.connect()
  }
}, { flush: 'sync' })
watch(() => ui.viewportFocused, async focused => {
  await nextTick()
  if (focused && viewportRef.value?.requestFullscreen) {
    try { await viewportRef.value.requestFullscreen(); nativeFullscreen = true } catch { /* 保持页面内全屏。 */ }
  } else if (!focused && document.fullscreenElement === viewportRef.value) await document.exitFullscreen()
})
function syncFullscreen() {
  if (nativeFullscreen && !document.fullscreenElement) { nativeFullscreen = false; ui.viewportFocused = false }
}
function handleClickSound(event: MouseEvent) {
  if (ui.soundsEnabled && (event.target as HTMLElement).closest('button')) playUISound()
}
function exitViewport(allowDraftCancel = true): boolean {
  if (ui.flightCameraActive) {
    ui.flightCameraActive = false
    return true
  }
  if (allowDraftCancel && editor.cancelDraft()) return true
  if (!ui.viewportFocused) return false
  ui.viewportFocused = false
  return true
}
async function handleKeydown(event: KeyboardEvent) {
  if (!editorReady.value || !workbenchActive) return
  const target = event.target as HTMLElement
  const typing = target.matches('input,textarea,select') || target.isContentEditable
  const modifier = event.ctrlKey || event.metaKey
  if (modifier && event.key.toLowerCase() === 's') { event.preventDefault(); if (!workspace.isImporting) await workspace.saveScene(); return }
  if (scene.isCommitting) return
  if (roaming.active && roaming.locked) return
  if (event.key === 'Escape') { if (!event.defaultPrevented && exitViewport(!typing)) event.preventDefault(); return }
  if (typing) return
  if (event.defaultPrevented) return
  if (event.key === 'Enter' && !target.closest('button,a') && (editor.canFinish || editor.tool === 'wall')) {
    event.preventDefault()
    await editor.finish()
    return
  }
  if (modifier && event.key.toLowerCase() === 'b') {
    event.preventDefault()
    if (ui.sidebarHidden) ui.sidebarHidden = false
    else ui.panelOpen = !ui.panelOpen
    return
  }
  if (modifier && ['z', 'y'].includes(event.key.toLowerCase())) {
    event.preventDefault()
    if (!scene.canModifyManually) return
    editor.cancelDraft()
    const redo = event.key.toLowerCase() === 'y' || event.shiftKey
    const previousIndex = history.currentIndex
    const entry = redo ? history.redo() : history.undo()
    if (entry && !await scene.restoreBlueprint(redo ? entry.after : entry.before)) history.currentIndex = previousIndex
    return
  }
  if (event.altKey && /^[1-9]$/.test(event.key)) {
    const panel = PANEL_SHORTCUTS[Number(event.key) - 1]
    if (panel) { event.preventDefault(); ui.openPanel(panel) }
    return
  }
  if (!modifier && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    if (event.shiftKey) ui.viewportFocused = !ui.viewportFocused
    else if (editor.view === '3d') render.requestFrameSelection()
  }
  if (event.key === '?') ui.shortcutsVisible = true
}
onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  document.addEventListener('fullscreenchange', syncFullscreen)
  await auth.restore()
  if (workbenchDisposed) return
  if (auth.user) enterEditor()
  else presenceConnection.connect()
})
onActivated(() => { workbenchActive = true; presence.workspaceActive = true })
onDeactivated(() => {
  workbenchActive = false
  presence.workspaceActive = false
  roaming.stop()
  editor.cancelDraft()
  ui.viewportFocused = false
  if (document.pointerLockElement) document.exitPointerLock()
})
onUnmounted(() => {
  workbenchDisposed = true
  presence.workspaceActive = false
  agentBridge.disconnect()
  presenceConnection.disconnect()
  window.removeEventListener('keydown', handleKeydown)
  document.removeEventListener('fullscreenchange', syncFullscreen)
})
</script>
<style scoped>
.wild-editor {
  --chrome-gap: 12px;
  --header-height: 54px;
  --tools-top: calc(var(--header-height) + 2 * var(--chrome-gap));
  position: relative; isolation: isolate; display: grid; grid-template-rows: auto minmax(0, 1fr);
  gap: var(--chrome-gap); padding: var(--chrome-gap); width: 100%; height: 100dvh;
  overflow: hidden; color: var(--studio-text); background: var(--studio-bg);
}
.editor-main { grid-row: 2; display: flex; min-height: 0; min-width: 0; pointer-events: none; }
.viewport-container { position: absolute; inset: 0; z-index: 0; overflow: hidden; pointer-events: auto; background: var(--studio-surface); }
.viewport-focused { --tools-top: var(--chrome-gap); }
.viewport-container:fullscreen { width: 100vw; height: 100dvh; }
.restore-sidebar { position: absolute; left: 16px; bottom: 16px; z-index: 45; display: grid; place-items: center; width: 38px; height: 38px; border: 1px solid var(--studio-border); border-radius: 8px; color: var(--studio-text); background: var(--studio-glass); cursor: pointer; }
.restore-sidebar:hover { background: var(--studio-hover); }
.camera-controls { position: absolute; bottom: 20px; left: 50%; transform: translateX(-50%); width: max-content; max-width: calc(100% - 24px); padding: 8px 12px; border-radius: 8px; background: var(--studio-glass); color: var(--studio-text); font-size: 12px; text-align: center; pointer-events: none; }
@media (max-width: 800px) { .wild-editor { --header-height: 94px; --chrome-gap: 6px; } }
@media (max-width: 600px) {
  .camera-controls { bottom: 62px; }
}
</style>

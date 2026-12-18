/**
 * 渲染控制面板状态（毛玻璃面板的唯一事实源）。
 *
 * 面板组件（RenderControlPanel.vue）只负责展示与开关；
 * CanvasViewport 是这些开关的**唯一执行者**——它把状态落到
 * OrbitControls / 线条叠加层 / GridHelper 上。统计数字只由
 * 渲染循环回写（节流 ~2Hz），面板侧只读。
 */

import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import type { ThreeFrameProfile } from '../renderer/threeFrameProfiler'
import type { WorldPostProcessingRuntime } from '../renderer/postProcessingRuntime'
import { useAuthStore } from './authStore'
import { CAMERA_ORDER, type CameraPresetId, type EnvironmentPresetId, type QualityLevel, type TimeOfDay, type ViewMode } from '../renderer/defaultWorldLook'

export type RenderPresetRequest =
  | { type: 'camera'; value: CameraPresetId }
  | { type: 'environment'; value: EnvironmentPresetId }
  | { type: 'quality'; value: QualityLevel }
  | { type: 'time'; value: TimeOfDay }
  | { type: 'view'; value: ViewMode }

export interface RenderStats {
  /** 平滑后的实时帧率（由渲染循环写入）。 */
  fps: number
  /** 最近一次渲染的 draw call 数（renderer.info.render.calls）。 */
  drawCalls: number
  /** 最近一次渲染的三角面数（renderer.info.render.triangles）。 */
  triangles: number
  /** 显存中的几何体数量（renderer.info.memory.geometries）。 */
  geometries: number
  /** 显存中的纹理数量（renderer.info.memory.textures）。 */
  textures: number
  /** 当前渲染分辨率（CSS 像素 × pixelRatio）。 */
  renderWidth: number
  renderHeight: number
  pixelRatio: number
  /** CPU 提交整条渲染链所用时间，不冒充 GPU 执行时间。 */
  renderSubmitMs: number
  activeLights: number
  shadowLights: number
  waterReflection: boolean
}

function emptyStats(): RenderStats {
  return {
    fps: 0,
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    renderWidth: 0,
    renderHeight: 0,
    pixelRatio: 1,
    renderSubmitMs: 0,
    activeLights: 0,
    shadowLights: 0,
    waterReflection: false,
  }
}

export const useRenderPanelStore = defineStore('renderPanel', () => {
  /** 面板是否收起。收起后只剩一个小圆钮，不遮挡渲染画布。 */
  const collapsed = ref(false)

  // ── 显示开关 ──
  /** 建筑线条：按相邻面夹角 > 30° 提取 EdgesGeometry 叠加层。 */
  const showEdges = ref(false)
  /** 网格地面（编辑器模式下的 gridHelper；展示模式恒隐藏）。 */
  const showGrid = ref(true)
  const sceneDimensions = ref({ width: 0, depth: 0, gridSize: 16, gridStep: 1 })
  /** 相机自动旋转（OrbitControls.autoRotate）。 */
  const autoRotate = ref(false)
  /** 自动旋转速度（OrbitControls.autoRotateSpeed，2.0 = 30 秒一圈）。 */
  const autoRotateSpeed = ref(1.2)
  /** 通用建筑组装入场；只影响显示，不写入蓝图。 */
  const entranceEnabled = ref(true)

  // ── 一次性动作（视口用 nonce 侦听，避免面板直接持有 three 对象）──
  /** 递增一次 = 请求重置视角（回到当前相机机位预设）。 */
  const resetViewNonce = ref(0)
  /** 递增一次 = 请求把当前画布保存为 PNG 截图。 */
  const screenshotNonce = ref(0)
  const glbExportNonce = ref(0)
  const exportingGlb = ref(false)
  const frameSelectionNonce = ref(0)
  const replayEntranceNonce = ref(0)
  const presetRequest = ref<RenderPresetRequest | null>(null)
  const presets = ref({ camera: 'front', environment: 'minimal', quality: 'medium', time: 'day', view: 'editor' })
  const sectionEnabled = ref(false)
  const sectionHeight = ref(3.5)

  function requestNextCamera() {
    const index = CAMERA_ORDER.indexOf(presets.value.camera as CameraPresetId)
    const value = CAMERA_ORDER[(index + 1) % CAMERA_ORDER.length]!
    presets.value.camera = value
    requestPreset({ type: 'camera', value })
  }
  function requestFrameSelection() { frameSelectionNonce.value += 1 }
  function requestReplayEntrance() { replayEntranceNonce.value += 1 }
  function requestPreset(request: RenderPresetRequest) { presetRequest.value = { ...request } }

  // ── 渲染统计（视口渲染循环写入，面板只读）──
  const stats = ref<RenderStats>(emptyStats())
  const performanceFrame = shallowRef<(ThreeFrameProfile & {
    postProcessing: ReturnType<WorldPostProcessingRuntime['getPerformanceDetails']> | null
    shadowTarget: { width: number; height: number } | null
  }) | null>(null)

  function requestResetView() {
    resetViewNonce.value += 1
  }

  function requestScreenshot() {
    if (!useAuthStore().canEdit) return
    screenshotNonce.value += 1
  }

  function requestGlbExport() {
    if (!exportingGlb.value) glbExportNonce.value += 1
  }

  return {
    collapsed,
    showEdges,
    showGrid,
    sceneDimensions,
    autoRotate,
    autoRotateSpeed,
    entranceEnabled,
    resetViewNonce,
    screenshotNonce,
    glbExportNonce,
    exportingGlb,
    frameSelectionNonce,
    replayEntranceNonce,
    presetRequest,
    presets,
    sectionEnabled,
    sectionHeight,
    requestFrameSelection,
    requestReplayEntrance,
    requestNextCamera,
    requestPreset,
    stats,
    performanceFrame,
    requestResetView,
    requestScreenshot,
    requestGlbExport,
  }
})

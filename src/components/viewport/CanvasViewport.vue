<template>
  <div class="canvas-viewport" ref="containerRef">
    <!-- 展示3D视图的区域 -->
    <canvas ref="canvasRef" :class="{ 'box-selecting': boxSelection.active.value }"
      @lostpointercapture="boxSelection.cancel" @wheel.capture="boxSelection.blockWheel"></canvas>
    <div v-if="boxSelection.style.value" class="viewport-selection-box" :style="boxSelection.style.value" aria-hidden="true"></div>
    <div v-if="!roaming.active" class="viewport-overlay">
      <div v-if="busyMessage" class="placement-hint busy" role="status">
        {{ busyMessage }}
      </div>
      <div v-else-if="placement.request" class="placement-hint" role="status">
        {{ placement.repeat ? '连续摆放' : '正在放置' }}：{{ placement.request.label }} · {{ placementMessage }}
      </div>
      <div v-else-if="placement.pendingItem" class="placement-hint" role="status">正在加载物品 · Esc 或右键取消</div>
      <div v-else-if="planDrawing" class="placement-hint" role="status">{{ planMessage }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onActivated, onDeactivated, onMounted, onUnmounted, toRaw, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useSceneStore } from '../../stores/sceneStore'
import { useSelectionStore } from '../../stores/selectionStore'
import { useBlockPlacementStore } from '../../stores/blockPlacementStore'
import { usePlanEditorStore } from '../../stores/planEditorStore'
import { useUIStore } from '../../stores/uiStore'
import { FlightCamera } from '../../renderer/flightCamera'
import { useWorldPackageStore } from '../../stores/worldPackageStore'
import { useRenderPanelStore } from '../../stores/renderPanelStore'
import { performanceSession, recordAssembly } from '../../renderer/performanceSession'
import { createThreeFrameProfiler } from '../../renderer/threeFrameProfiler'
import { useAuthStore } from '../../stores/authStore'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js'
import { Sky } from 'three/examples/jsm/objects/Sky.js'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js'
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js'
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js'
import {
  configureKtx2Rendering,
  configureMaterialRendering,
  disposeKtx2Rendering,
  MaterialCache,
} from '../../renderer/materialAdapter'
import {
  clearSceneObjectResources,
  toggleRuntimeInteraction,
} from '../../renderer/renderEntity'
import { WorldRuntime } from '../../renderer/worldRuntime'
import { exportBuildingGlb } from '../../renderer/glbExport'
import {
  createEditorWorldDocument,
  saveWorldDocument,
} from '../../renderer/worldDocumentPersistence'
import { worldLookRuntime } from '../../renderer/worldLookRuntime'
import {
  getWorldEnvironmentState,
  getWorldRenderingState,
  subscribeWorldEnvironment,
  subscribeWorldRendering,
  LIGHT_CONTROLS,
  updateWorldRenderingState,
} from '../../renderer/worldEnvironmentRuntime'
import {
  deriveWorldAtmosphere,
  WorldWeatherVisuals,
  type WorldAtmosphereAppearance,
} from '../../renderer/worldWeatherRuntime'
import {
  getActiveWorldEffects,
  getWorldEffectUniforms,
  setWorldEffectTime,
  subscribeWorldEffects,
} from '../../renderer/worldEffectRuntime'
import { WorldCloudLayer } from '../../renderer/worldCloudLayer'
import { applyGroundWeatherMaterial, setGroundEnvironmentPreset } from '../../renderer/groundWeatherMaterial'
import { populateScenicEnvironment } from '../../renderer/scenicEnvironment'
import { setWaterSurfaceTime, setWaterSurfaceAnimated, setWaterSurfaceAppearance } from '../../renderer/waterSurfaceMaterial'
import {
  createCelestialBody,
  syncSkyPreset,
  WorldEnvironmentMapRuntime,
} from '../../renderer/environmentRuntime'
import { WorldLightingRig } from '../../renderer/lightingRuntime'
import { WorldPostProcessingRuntime } from '../../renderer/postProcessingRuntime'
import { roundGroundGrid, softenGroundEdge } from '../../renderer/circularWorldGround'
import { applyWorldRenderQuality, configureWorldRenderer, resolveWorldIllumination, resolveWorldEnvironmentColor } from '../../renderer/worldRenderSettings'
import { FixtureLightingRuntime } from '../../renderer/fixtureLightingRuntime'
import { resolveBuildingApproach, type BuildingApproach } from '../../renderer/buildingApproach'
import { isMechanismControl, tickMechanisms } from '../../renderer/mechanismRuntime'
import { configureElementBehaviorRendering, tickElementBehaviors } from '../../renderer/elementBehaviorRuntime'
import { WaterReflectionRuntime } from '../../renderer/waterReflectionRuntime'
import { StaticRenderBatches } from '../../renderer/staticRenderBatches'
import {
  CAMERA_PRESETS,
  ENVIRONMENT_PRESETS,
  QUALITY_PRESETS,
  TIME_PRESETS,
  type CameraPresetId,
  type EnvironmentPresetId,
  type QualityLevel,
  type TimeOfDay,
  type TimePreset,
  type ViewMode,
} from '../../renderer/defaultWorldLook'
import {
  getRenderedElementIds,
  resolveSelectableId,
  selectionAfterClickMany,
  type SelectionMode,
} from '../../wild/componentSelection'
import { createGeometryTranslationOperations, getGeometryTranslationIds } from '../../wild/componentDrag'
import { expandItemSelection, isItemGroup } from '../../wild/itemGroups'
import { createPatch } from '../../wild/scenePatch'
import { createBlockPlacement, planItemPlacement, type BlockPlacementDraft, type BlockPlacementOptions, type ItemPlacementPlan } from '../../wild/blockPlacement'
import { BlockPlacementPreview } from '../../renderer/blockPlacementPreview'
import { BlueprintAssemblyRuntime } from '../../renderer/blueprintAssemblyRuntime'
import type { SceneEditPreview } from '../../types/scene'
import { CharacterRoamingRuntime } from '../../extensions/characterRoaming/CharacterRoamingRuntime'
import { RoamingCollisionWorld } from '../../extensions/characterRoaming/RoamingCollisionWorld'
import { createBlueprintRegions, RegionLocator } from '../../extensions/characterRoaming/regionLocator'
import { useCharacterRoamingStore } from '../../extensions/characterRoaming/store'
import type { PlanPoint } from '../../wild/floorPlan'
import { useBoxSelection } from './useBoxSelection'

const props = withDefaults(defineProps<{ active?: boolean; inputLocked?: boolean }>(), { active: true })
const staticRenderBatches = new StaticRenderBatches()
const emit = defineEmits<{ exit: [] }>()
const containerRef = ref<HTMLDivElement>()
const canvasRef = ref<HTMLCanvasElement>()
const sceneStore = useSceneStore()
const compilingMaterials = ref(false)
const busyMessage = computed(() => {
  if (sceneStore.isReconstructing) return '正在重建场景…'
  if (sceneStore.isLoading) return '正在读取会话蓝图…'
  if (compilingMaterials.value) return '正在编译场景材质…'
  return props.inputLocked ? '正在更新模型…' : ''
})
const selectionStore = useSelectionStore()
const placement = useBlockPlacementStore()
const planEditor = usePlanEditorStore()
type PlanPointerInput = Parameters<typeof planEditor.preview>[0]
const planMessage = ref('在工作平面单击起点')
let planPreview: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | null = null
const planPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0))
let workbenchActive = true
let sceneNeedsUpdate = true
let preserveCameraOnRefresh = false
let activePointerId: number | null = null
const placementMessage = ref('移动鼠标预览，单击放置；Esc 或右键取消')
let placementPreview: BlockPlacementPreview | null = null
let placementPending = false
let placementDraft: BlockPlacementDraft | ItemPlacementPlan | null = null
let placementPointer: { clientX: number; clientY: number } | null = null
let placementUpdate = 0
let placementCommitting = false
let keepPlacementView = false
const uiStore = useUIStore()
const worldPackageStore = useWorldPackageStore()
const renderPanel = useRenderPanelStore()
const auth = useAuthStore()
const roaming = useCharacterRoamingStore()
const boxSelection = useBoxSelection(selectInScreenBox)
let flightCamera: FlightCamera | null = null
let characterRoaming: CharacterRoamingRuntime | null = null
let roamingCollision: RoamingCollisionWorld | null = null
const roamingRegions = new RegionLocator()
let roamingDocumentId: string | undefined
const ROAMING_REACH = 8
let roamingControlState: { orbitEnabled: boolean; transformEnabled: boolean } | null = null

const timeOfDay = ref<TimeOfDay>('day')
const viewMode = ref<ViewMode>('editor')
const planDrawing = computed(() => props.active && planEditor.tool !== 'select' && !placement.request
  && viewMode.value === 'editor' && !renderPanel.showEdges && !roaming.active && !uiStore.flightCameraActive)
const canBoxSelect = computed(() => props.active && !props.inputLocked && !sceneStore.isLoading
  && !sceneStore.isReconstructing && !sceneStore.isCommitting && viewMode.value === 'editor'
  && !renderPanel.showEdges && !roaming.active && !uiStore.flightCameraActive)
const qualityLevel = ref<QualityLevel>('medium')
const cameraPresetId = ref<CameraPresetId>('front')
const environmentPresetId = ref<EnvironmentPresetId>('minimal')
const fps = ref(0)

let renderer: THREE.WebGLRenderer | null = null
let scene: THREE.Scene
let camera: THREE.PerspectiveCamera | null = null
let controls: OrbitControls | null = null
let transformControls: TransformControls | null = null
let animationFrameId: number | null = null
let renderLoopActive = false
let resizeObserver: ResizeObserver | null = null
let sceneGroup: THREE.Group | null = null
let buildingApproach: BuildingApproach | null = null
const sectionPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 3.5)
let materialCache: MaterialCache | null = null
let worldRuntime: WorldRuntime | null = null
let entrancePending: number | undefined
let rotation: BlueprintAssemblyRuntime | undefined
let committedPlacement: SceneEditPreview | undefined
const placementDuration = .32
let gridHelper: THREE.GridHelper | null = null
let environmentRuntime: WorldEnvironmentMapRuntime | null = null
let lightingRig: WorldLightingRig | null = null
let sky: Sky | null = null
let sunBody: THREE.Sprite | null = null
let moonBody: THREE.Sprite | null = null
let weatherVisuals: WorldWeatherVisuals | null = null
let cloudLayer: WorldCloudLayer | null = null
let hemisphereLight: THREE.HemisphereLight | null = null
let directionalLight: THREE.DirectionalLight | null = null
let shadowGround: THREE.Mesh<THREE.CircleGeometry, THREE.ShadowMaterial> | null = null
let presentationGround: THREE.Mesh<THREE.CircleGeometry, THREE.MeshStandardMaterial> | null = null
let builtInEnvironment: THREE.Group | null = null
let scenicGroundMaterial: THREE.MeshStandardMaterial | null = null
let builtInEnvironmentSignature = ''
let postProcessing: WorldPostProcessingRuntime | null = null
const fixtureLighting = new FixtureLightingRuntime()
let waterReflection: WaterReflectionRuntime | null = null
let renderSubmitMs = 0
let continuousFrame = false
let frameProfiler: ReturnType<typeof createThreeFrameProfiler> | undefined
let lastStatsPublishAt = 0
// 后期资源的构造/尺寸/采样数/释放由引擎运行时持有。
let composer: EffectComposer | null = null
let bloomPass: UnrealBloomPass | null = null
// 合成链路始终保持用户所选画质，不随交互帧率降低采样数。
const DEFAULT_MSAA_SAMPLES = 4
const sunDirection = new THREE.Vector3()
// 主光（定向光 + 阴影相机）实际使用的方向。与 sunDirection 的区别只在夜晚：
// night 档 sunPhi = 108° > 90° ⇒ sunDirection.y < 0（太阳落到地平线之下），
// 若直接拿它当主光方向，主光会被放到地面之下面朝上打光，等于整晚没有有效方向光。
// 此时主光应取月亮方向 —— 与 moonBody（= center − sunDirection × r）一致。
// 天空 uniform 与日月实体继续用 sunDirection，不受影响。
const keyLightDirection = new THREE.Vector3(0, 1, 0)
const weatherClock = new THREE.Clock()
const lightingCenter = new THREE.Vector3()
const sceneBoundsCenter = new THREE.Vector3()
const sceneBoundsSize = new THREE.Vector3(8, 4, 8)
const renderSize = new THREE.Vector2()
const raycaster = new THREE.Raycaster()
const pointer = new THREE.Vector2()
const instanceMatrix = new THREE.Matrix4()
const instanceWorldMatrix = new THREE.Matrix4()
// 场景尺度参照：内置环境半径、日月大小、天气层范围、雾都以它为准。
// 刻意【不随太阳高度角变化】，否则切换时段时山体/远树会整体跳位。
let lightingExtent = 8
// 阴影正交框半宽：必须随太阳高度角放大（低角度下落影行程会指数级增长）。
let shadowExtent = 8
let environmentGroundY = 0
let hasSceneBounds = false
let hasFramedScene = false
let hasNavigatedScene = false
let needsRender = true
let pointerDownPosition: { x: number; y: number } | null = null
let lastPointerSelectionId: string | null = null
let selectionHelpers: THREE.Group[] = []
let selectionStyle: { geometry: LineSegmentsGeometry; glow: LineMaterial; stroke: LineMaterial } | undefined
let componentTransformEnabled = false
let dragAnchor: THREE.Object3D | null = null
let dragStartPosition: THREE.Vector3 | null = null
let dragSelectedIds: string[] = []
let dragTargetPositions = new Map<THREE.Object3D, THREE.Vector3>()
let dragTargetInstances = new Map<THREE.InstancedMesh, Map<number, THREE.Matrix4>>()
let suppressSelectionClick = false
let unsubscribeWorldLook: (() => void) | null = null
// 建筑线条叠加层（渲染面板开关）：按相邻面夹角 > 30° 提取 EdgesGeometry。
// 挂在 scene 根上而不是 sceneGroup——clearSceneObjectResources 会清空 sceneGroup，
// 线条层要在场景重建之后按需重画，生命周期由本组件自己持有。
let edgesGroup: THREE.Group | null = null
let unsubscribeWorldEnvironment: (() => void) | null = null
let unsubscribeWorldRendering: (() => void) | null = null
let unsubscribeWorldEffects: (() => void) | null = null
let effectClock = 0
let fpsSmoothed = 60
let lastShadowDirtyTime = 0
let shadowRefreshPending = false
let sceneShadowsPending = false
const previousAvatarBounds = new THREE.Box3()
const avatarBounds = new THREE.Box3()
const avatarShadowRegion = new THREE.Box3()
const SHADOW_DIRTY_THROTTLE_MS = 120
// 拖动结束时补一次阴影刷新用的尾沿定时器。
let trailingShadowDirtyTimer: ReturnType<typeof setTimeout> | null = null
// 环境贴图（PMREM）的去重、节流与生命周期全部由 engine 侧的
// WorldEnvironmentMapRuntime 持有，组件只负责"什么时候用什么预设"。
// 阴影贴花的亮度比（线性空间）：等价于原先 0x26352d 在极简地面 0x747b73 上的关系。
const SHADOW_DECAL_LUMA_RATIO = 0.162

onMounted(() => {
  document.addEventListener('visibilitychange', onRenderVisibilityChange)
  unsubscribeWorldLook = worldLookRuntime.subscribe(() => {
    // WILD 光影 profile 切换是离散动作，环境贴图必须立即重建。
    applyTimePreset(true)
    applyQualityPreset()
  })
  unsubscribeWorldEnvironment = subscribeWorldEnvironment(() => {
    // 时段切换同样走这条通道，但它属于离散动作；天气滑杆则是连续输入。
    const timeChanged = syncTimePresetFromWorldEnvironment()
    applyTimePreset(timeChanged)
    markNeedsRender()
  })
  let previous = { ...getWorldRenderingState() }
  unsubscribeWorldRendering = subscribeWorldRendering(rendering => {
    const weatherChanged = rendering.weatherEnabled !== previous.weatherEnabled
    if (weatherChanged || rendering.azimuthOffset !== previous.azimuthOffset) {
      applyTimePreset(weatherChanged)
    } else if (renderer && LIGHT_CONTROLS.some(({ key }) => rendering[key] !== previous[key])) {
      // 只改亮度时复用天空、环境贴图和阴影投影。
      const light = resolveWorldIllumination(timeOfDay.value, environmentPresetId.value)
      renderer.toneMappingExposure = light.exposure
      lightingRig?.applyAppearance(light.lighting)
    }
    previous = { ...rendering }
    refreshSurfaceAppearance()
  })
  unsubscribeWorldEffects = subscribeWorldEffects(() => {
    cloudLayer?.setVisible(getActiveWorldEffects().clouds)
    weatherVisuals?.setEnvironment(getWorldEnvironmentState(), getWorldRenderingState().weatherEnabled)
    configureSceneFog()
    applyGroundVisibility()
    refreshSurfaceAppearance()
  })
  syncTimePresetFromWorldEnvironment()
  resumeViewport()
  void worldPackageStore.initialize().then(() => worldPackageStore.restorePreferredLook())
})

onActivated(() => {
  workbenchActive = true
  resumeViewport()
})
onDeactivated(() => {
  workbenchActive = false
  planEditor.cancelDraft()
  suspendViewport()
})
watch(() => props.active, active => active ? resumeViewport() : suspendViewport(), { flush: 'post' })
onUnmounted(() => {
  document.removeEventListener('visibilitychange', onRenderVisibilityChange)
  if (frameProfiler) renderPanel.performanceFrame = null
  unsubscribeWorldLook?.()
  unsubscribeWorldLook = null
  unsubscribeWorldEnvironment?.()
  unsubscribeWorldEnvironment = null
  unsubscribeWorldRendering?.()
  unsubscribeWorldRendering = null
  unsubscribeWorldEffects?.()
  unsubscribeWorldEffects = null
  cleanup()
})

watch([performanceSession, () => sceneStore.document?.id, () => sceneStore.reconstructed], ([session]) => {
  frameProfiler = session ? createThreeFrameProfiler() : undefined
  renderPanel.performanceFrame = null
  if (session) {
    lastStatsPublishAt = -Infinity
    if (!sceneStore.isReconstructing) markNeedsRender()
  }
}, { immediate: true })

watch([
  () => sceneStore.reconstructed,
  () => sceneStore.document?.id,
  () => sceneStore.isReconstructing,
], () => {
  sceneNeedsUpdate = true
  if (props.active && workbenchActive && !sceneStore.isReconstructing) updateScene()
})
watch(() => sceneStore.document?.id, () => {
  placement.cancel()
  preserveCameraOnRefresh = false
  handlePointerCancel()
  uiStore.flightCameraActive = false
  roaming.stop()
  hasFramedScene = false
  hasNavigatedScene = false
  componentTransformEnabled = false
  clearComponentTransformControl()
})
watch(() => sceneStore.document?.id, () => {
  finishEntrance()
  rotation?.finish()
  committedPlacement = undefined
  hasFramedScene = false
  entrancePending = sceneStore.isLoading ? .6 : 10
}, { immediate: true })
watch(() => sceneStore.editPreview, (preview, previous) => {
  if (preview) {
    if (preview.motion) clearSelectionHelpers()
    if (!props.active || !workbenchActive || !sceneGroup || !animationsAllowed()) return
    if (rotation?.active) {
      rotation.finish()
      if (sceneNeedsUpdate) updateScene()
    }
    if (preview.motion?.kind !== 'rotate') return
    finishEntrance()
    rotation ??= new BlueprintAssemblyRuntime(sceneGroup)
    const { ids, pivot } = preview.motion
    rotation.startRotation(renderedIds(ids), pivot && new THREE.Vector3(...pivot))
    weatherClock.getDelta()
    markNeedsRender()
  } else if (previous) {
    if (sceneStore.document && toRaw(sceneStore.document.blueprint) === previous.blueprint) {
      if (previous.motion?.kind === 'place') committedPlacement = previous
    } else {
      rotation?.finish()
      syncSelectionHighlights()
      markShadowsDirty()
    }
  }
}, { flush: 'sync' })
watch(() => [...selectionStore.selectedIds], () => {
  componentTransformEnabled = false
  syncSelectionHighlights()
  syncComponentTransformControl()
}, { flush: 'sync' })
watch(() => sceneStore.canModifyManually, () => syncComponentTransformControl())
watch(canBoxSelect, enabled => { if (!enabled) boxSelection.cancel() })
watch(boxSelection.active, () => {
  syncAutoRotate()
  markNeedsRender()
})
watch(() => props.inputLocked, locked => {
  if (locked && !placementCommitting) {
    handlePointerCancel()
    handlePlacementPointerLeave()
  }
  syncAutoRotate()
})
watch(() => placement.request, (request, previous) => {
  placementUpdate++
  placementDraft = null
  placementPending = false
  if (request?.kind === 'item' && previous?.kind === 'item' && previous.asset === request.asset) placementPreview?.hide()
  else placementPreview?.clear()
  pointerDownPosition = null
  if (request && props.active && workbenchActive) {
    if (request.roaming) {
      refreshPlacement()
      markNeedsRender()
      return
    }
    finishEntrance()
    uiStore.flightCameraActive = false
    roaming.stop()
    viewMode.value = 'editor'
    renderPanel.showEdges = false
    applyViewMode()
    componentTransformEnabled = false
    clearComponentTransformControl()
    if (controls) controls.autoRotate = false
    placementMessage.value = '移动鼠标预览，单击放置；Esc 或右键取消'
    refreshPlacement()
  } else if (controls) {
    syncAutoRotate()
  }
  markNeedsRender()
}, { flush: 'sync' })
watch(() => planEditor.tool, tool => {
  if (!props.active || !workbenchActive) return
  handlePointerCancel()
  if (tool !== 'select' && (viewMode.value !== 'editor' || renderPanel.showEdges)) {
    viewMode.value = 'editor'
    renderPanel.showEdges = false
    applyViewMode()
  }
  refreshPlacement()
})
watch(planDrawing, drawing => {
  pointerDownPosition = null
  clearPlanPreview()
  syncAutoRotate()
  if (drawing) {
    finishEntrance()
    cancelComponentTransform()
    componentTransformEnabled = false
    clearComponentTransformControl()
  }
}, { flush: 'sync' })
watch([() => planEditor.baseY, () => planEditor.wallHeight, () => planEditor.wallThickness, () => planEditor.points.length], refreshPlacement)
watch(() => sceneStore.document?.revision, () => {
  placementUpdate++
  placementDraft = null
  if (placementCommitting) return
  if (placement.request?.kind === 'item') placementPreview?.hide()
  else placementPreview?.clear()
  refreshPlacement()
})
watch([
  () => sceneStore.document?.revision,
  () => worldPackageStore.activeProfileId,
  () => worldPackageStore.materialPackages.map(item => item.manifest.packageId).join('|'),
  () => JSON.stringify(worldPackageStore.environment),
], persistEditorWorldState)

watch(() => roaming.active, enabled => {
  if (enabled) {
    uiStore.flightCameraActive = false
    finishEntrance()
  }
  if (enabled) startCharacterRoaming()
  else stopCharacterRoaming()
}, { flush: 'sync' })
watch(() => roaming.view, view => characterRoaming?.setView(view))
watch(() => roaming.captureNonce, () => characterRoaming?.capturePointer(), { flush: 'sync' })
watch(() => roaming.inventoryOpen, open => {
  if (open) {
    characterRoaming?.releasePointer()
    handlePlacementPointerLeave()
  }
}, { flush: 'sync' })
watch(() => auth.canEdit, allowed => {
  if (!allowed) roaming.cancelHeld()
})

watch(() => uiStore.flightCameraActive, active => {
  if (active) {
    if (!props.active || !workbenchActive || !camera || !renderer || !controls || transformControls?.dragging) {
      uiStore.flightCameraActive = false
      return
    }
    roaming.stop()
    placement.cancel()
    planEditor.activate('select')
    finishEntrance()
    pointerDownPosition = null
    componentTransformEnabled = false
    clearComponentTransformControl()
    controls.enabled = false
    flightCamera = new FlightCamera(camera, renderer.domElement, markNeedsRender)
  } else {
    flightCamera?.dispose()
    flightCamera = null
    if (controls) controls.enabled = true
  }
  syncSelectionHighlights()
  markNeedsRender()
}, { flush: 'sync' })

function startCharacterRoaming() {
  placement.cancel()
  planEditor.activate('select')
  if (!props.active || !workbenchActive || !renderer || !camera || !controls || !sceneGroup
    || transformControls?.dragging || sceneStore.isCommitting || sceneStore.isReconstructing || rotation?.active) {
    roaming.stop()
    return
  }
  componentTransformEnabled = false
  pointerDownPosition = null
  lastPointerSelectionId = null
  roamingControlState = { orbitEnabled: controls.enabled, transformEnabled: transformControls?.enabled ?? true }
  clearComponentTransformControl()
  clearSelectionHelpers()
  controls.enabled = false
  if (transformControls) transformControls.enabled = false
  applyEdgeMode()
  applySection()
  try {
    roamingCollision ??= new RoamingCollisionWorld(sceneGroup, environmentGroundY)
    roamingDocumentId = sceneStore.document?.id
    refreshRoamingRegions()
    characterRoaming = new CharacterRoamingRuntime({
      scene, world: roamingCollision, camera, canvas: renderer.domElement, view: roaming.view,
      approach: buildingApproach,
      interact: object => toggleRuntimeInteraction(object, markShadowsDirty),
      inventoryOpen: () => roaming.inventoryOpen,
      onInventoryKey: () => {
        if (!auth.canEdit) return false
        roaming.openInventory()
        return true
      },
      onSlotKey: index => {
        if (!auth.canEdit) return false
        void roaming.selectSlot(index)
        return true
      },
      onSlotWheel: direction => {
        if (!auth.canEdit) return false
        roaming.scrollSlots(direction)
        return true
      },
      onPlace: () => {
        if (!placement.request?.roaming && !placement.pendingItem?.roaming) return false
        if (placement.request?.roaming) {
          placementDraft = null
          void commitPlacement()
        }
        return true
      },
      onStow: roaming.cancelHeld,
      holdingItem: () => !!(placement.request?.roaming || placement.pendingItem?.roaming),
      onLockChange: locked => {
        roaming.locked = locked
        if (locked) refreshPlacement()
        else handlePlacementPointerLeave()
        markShadowsDirty()
      },
      onViewChange: view => { roaming.view = view; markShadowsDirty() },
      onFlightChange: flying => { roaming.flying = flying; markShadowsDirty() },
      onTargetChange: label => { roaming.interactionLabel = label },
      regions: roamingRegions,
      onRegionChange: region => { roaming.region = region },
      onMessage: message => { roaming.message = message },
      requestRender: markNeedsRender,
    })
    // 只预热新增人物的材质，并使用出生位置实际选中的灯光；不重编译整栋建筑。
    fixtureLighting.update(camera, qualityLevel.value)
    renderer.compile(characterRoaming.avatar, camera, scene)
    characterRoaming.capturePointer()
    markShadowsDirty()
  } catch (error) {
    console.error('启动人物漫游失败', error)
    roaming.stop()
    ElMessage.error('人物漫游启动失败，请检查场景后重试')
  }
}

function stopCharacterRoaming() {
  if (!characterRoaming && !roamingControlState) return
  characterRoaming?.dispose()
  characterRoaming = null
  roamingRegions.removeSource('editor:active-blueprint')
  roamingDocumentId = undefined
  if (controls && roamingControlState) controls.enabled = roamingControlState.orbitEnabled
  if (transformControls && roamingControlState) transformControls.enabled = roamingControlState.transformEnabled
  roamingControlState = null
  if (!scene) return
  applyEdgeMode()
  applySection()
  syncSelectionHighlights()
  markShadowsDirty()
}

// ── 渲染控制面板：状态 → 视口动作的唯一接线处 ──
watch(() => renderPanel.showEdges, () => {
  finishEntrance()
  if (renderPanel.showEdges) {
    placement.cancel()
    if (props.active) planEditor.activate('select')
  }
  applyEdgeMode()
  markNeedsRender()
})
watch(() => renderPanel.autoRotate, () => {
  syncAutoRotate()
  markNeedsRender()
})
watch(() => renderPanel.autoRotateSpeed, speed => {
  if (controls) controls.autoRotateSpeed = speed
})
watch(() => renderPanel.entranceEnabled, enabled => {
  if (enabled) playEntrance()
  else finishEntrance()
})
watch(() => renderPanel.replayEntranceNonce, () => playEntrance())
watch(() => renderPanel.showGrid, () => {
  ensureGridVisible()
  markNeedsRender()
})
watch(() => renderPanel.resetViewNonce, () => resetViewToPreset())
watch(() => renderPanel.screenshotNonce, () => takeScreenshot())
watch(() => renderPanel.glbExportNonce, () => exportGlb())
watch(() => renderPanel.frameSelectionNonce, frameSelection)
watch([() => renderPanel.sectionEnabled, () => renderPanel.sectionHeight], applySection)
watch([timeOfDay, environmentPresetId, qualityLevel, cameraPresetId, viewMode], () => {
  renderPanel.presets = { time: timeOfDay.value, environment: environmentPresetId.value,
    quality: qualityLevel.value, camera: cameraPresetId.value, view: viewMode.value }
}, { immediate: true })
watch(() => renderPanel.presetRequest, request => {
  if (!request) return
  switch (request.type) {
    case 'camera':
      cameraPresetId.value = request.value
      resetViewToPreset()
      break
    case 'environment':
      environmentPresetId.value = request.value
      rebuildBuiltInEnvironment()
      applyTimePreset(true)
      break
    case 'quality':
      qualityLevel.value = request.value
      applyQualityPreset()
      break
    case 'time': {
      const hour = request.value === 'dawn' ? 7 : request.value === 'day' ? 12 : request.value === 'sunset' ? 18 : 0
      if (getWorldEnvironmentState().timeOfDay === hour) {
        // 同一小时不会广播环境变更；主动重选仍要把实际灯光与时段对齐。
        syncTimePresetFromWorldEnvironment()
        applyTimePreset(true)
      } else {
        worldPackageStore.setEnvironment({ timeOfDay: hour })
      }
      break
    }
    case 'view':
      if (request.value === 'presentation') {
        placement.cancel()
        if (props.active) planEditor.activate('select')
      }
      viewMode.value = request.value
      applyViewMode()
      break
  }
})

function frameSelection() {
  if (!props.active || !workbenchActive) return
  finishEntrance()
  if (roaming.active || flightCamera) return
  if (!selectionStore.hasSelection || !sceneGroup) { resetViewToPreset(); return }
  sceneGroup.updateMatrixWorld(true)
  const bounds = collectElementBounds(translationRenderedIds(selectionStore.selectedIds))
  if (!bounds.isEmpty()) {
    frameCameraToBounds(bounds.getCenter(new THREE.Vector3()), bounds.getSize(new THREE.Vector3()))
    markNeedsRender()
  }
}

function applySection() {
  if (!sceneGroup || !renderer) return
  renderer.localClippingEnabled = true
  sectionPlane.constant = Number.isFinite(renderPanel.sectionHeight) ? renderPanel.sectionHeight : 3.5
  const enabled = renderPanel.sectionEnabled && !roaming.active
  sceneGroup.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return
    const materials = Array.isArray(object.material) ? object.material : [object.material]
    for (const material of materials) {
      if (Boolean(material.clippingPlanes?.length) !== enabled) material.needsUpdate = true
      material.clippingPlanes = enabled ? [sectionPlane] : null
      material.clipShadows = enabled
    }
  })
  markShadowsDirty()
  markNeedsRender()
}

/** 静止镜头也要在贴图、天空或材质设置变化后重新捕获反射。 */
function refreshSurfaceAppearance() {
  waterReflection?.invalidate()
  postProcessing?.reflections.invalidate()
  markNeedsRender()
}

function initThreeJS() {
  if (!canvasRef.value || !containerRef.value) return

  renderer = new THREE.WebGLRenderer({
    canvas: canvasRef.value,
    // 恒定 false：主光栅化走 EffectComposer 的离屏 RT，canvas 默认帧缓冲只用来贴最终一张全屏四边形，
    // 这里的 MSAA 既无效又白占显存。几何抗锯齿改在合成离屏 RT 上做。
    antialias: false,
    powerPreference: 'high-performance',
  })
  configureWorldRenderer(renderer)
  configureMaterialRendering(renderer.capabilities.getMaxAnisotropy(), refreshSurfaceAppearance)
  configureElementBehaviorRendering(markNeedsRender, message => ElMessage.warning(message))
  configureKtx2Rendering(renderer)

  scene = new THREE.Scene()
  setWaterSurfaceAnimated(true)
  setWaterSurfaceAppearance(1, 0.65)
  waterReflection = new WaterReflectionRuntime(renderer, scene)
  scene.background = new THREE.Color(0xb9c9d8)
  worldLookRuntime.setActivationContext({ renderer, scene })

  const aspect = Math.max(1, containerRef.value.clientWidth) / Math.max(1, containerRef.value.clientHeight)
  camera = new THREE.PerspectiveCamera(CAMERA_PRESETS.front.fov, aspect, 0.1, 2000)
  camera.position.set(12, 10, 12)

  // 后期合成链路（SSAO 接触阴影 / Bloom / FXAA / MSAA）由引擎侧持有，
  // 组件只决定"当前画质档开哪几项"。四个别名只为让既有策略代码少改。
  postProcessing = new WorldPostProcessingRuntime(renderer, scene, camera, {
    msaaSamples: DEFAULT_MSAA_SAMPLES,
  })
  composer = postProcessing.composer
  bloomPass = postProcessing.bloom

  controls = new OrbitControls(camera, renderer.domElement)
  controls.target.set(0, 1.5, 0)
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  // 渲染面板的旋转开关（store 在组件挂载前可能已被用户改过，恢复一次）。
  syncAutoRotate()
  controls.autoRotateSpeed = renderPanel.autoRotateSpeed
  controls.addEventListener('change', markNeedsRender)
  controls.addEventListener('start', () => { hasNavigatedScene = true })
  controls.update()

  transformControls = new TransformControls(camera, renderer.domElement)
  transformControls.setMode('translate')
  transformControls.setSpace('world')
  transformControls.setSize(0.72)
  transformControls.addEventListener('mouseDown', handleTransformMouseDown)
  transformControls.addEventListener('objectChange', handleTransformObjectChange)
  transformControls.addEventListener('mouseUp', handleTransformMouseUp)
  transformControls.addEventListener('dragging-changed', handleTransformDraggingChanged)
  scene.add(transformControls)

  renderer.domElement.addEventListener('pointerdown', handlePointerDown)
  renderer.domElement.addEventListener('pointerup', handlePointerUp)
  renderer.domElement.addEventListener('pointercancel', handlePointerCancel)
  renderer.domElement.addEventListener('dblclick', handleDoubleClick)
  renderer.domElement.addEventListener('contextmenu', handleContextMenu)

  sky = new Sky()
  sky.scale.setScalar(450)
  scene.add(sky)
  sunBody = createCelestialBody('sun')
  moonBody = createCelestialBody('moon')
  scene.add(sunBody, moonBody)
  weatherVisuals = new WorldWeatherVisuals(scene)
  cloudLayer = new WorldCloudLayer(scene)
  cloudLayer.setVisible(getActiveWorldEffects().clouds)

  // 环境贴图（IBL）运行时：离屏环境场景 + PMREM 全部由引擎侧持有。
  // 组件只是它的调用方 —— 这样 `lantu/viewer` 与离线出图脚本能拿到**同一份** IBL，
  // 而不是各自在本地再搭一套光照。
  environmentRuntime = new WorldEnvironmentMapRuntime(renderer, scene, {
    onRebuilt: () => {
      if (sky) sky.visible = TIME_PRESETS[timeOfDay.value].skyVisible && !environmentRuntime?.photographicSkyReady
      updateCelestialBodies()
      refreshSurfaceAppearance()
    },
  })

  // 光照骨架（半球光 + 关键光/阴影）同样由引擎侧持有；这里只保留两个别名，
  // 因为组件里有大量"按当前预设改颜色/强度"的策略代码要写这两个光源。
  lightingRig = new WorldLightingRig(scene, { shadowMapSize: 2048 })
  hemisphereLight = lightingRig.hemisphere
  directionalLight = lightingRig.key
  // 首帧必须无条件建好环境贴图。
  applyTimePreset(true)

  shadowGround = new THREE.Mesh(
    new THREE.CircleGeometry(200, 128),
    new THREE.ShadowMaterial({ color: 0x26352d, opacity: ENVIRONMENT_PRESETS.minimal.shadowOpacity }),
  )
  shadowGround.name = 'ShadowGround'
  shadowGround.rotation.x = -Math.PI / 2
  shadowGround.position.y = -0.002
  shadowGround.renderOrder = 2
  shadowGround.receiveShadow = true
  softenGroundEdge(shadowGround.material)
  scene.add(shadowGround)

  const groundTexture = createGroundTexture()
  presentationGround = new THREE.Mesh(
    new THREE.CircleGeometry(.5, 128),
    new THREE.MeshStandardMaterial({
      map: groundTexture,
      color: TIME_PRESETS.day.groundColor,
      roughness: 0.92,
      metalness: 0,
    }),
  )
  presentationGround.userData.groundTexture = groundTexture
  presentationGround.name = 'PresentationGround'
  presentationGround.rotation.x = -Math.PI / 2
  presentationGround.position.y = -0.004
  presentationGround.scale.set(200, 200, 1)
  // 极简模式用单独投影层；景观模式在 applyEnvironmentAppearance 中改为直接受光。
  presentationGround.receiveShadow = false
  presentationGround.visible = false
  scene.add(presentationGround)
  applyGroundWeatherMaterial(presentationGround.material)
  softenGroundEdge(presentationGround.material)

  builtInEnvironment = new THREE.Group()
  builtInEnvironment.name = 'BuiltInEnvironment'
  builtInEnvironment.visible = false
  scene.add(builtInEnvironment)
  rebuildBuiltInEnvironment()
  applyEnvironmentAppearance()
  
  updateGroundGrid()
  worldRuntime = new WorldRuntime('editor-world')
  worldRuntime.loadChunk('editor-active')
  const activeInstance = worldRuntime.ensureInstance({
    instanceId: 'editor:active-blueprint',
    blueprintId: 'editor:current',
    chunkId: 'editor-active',
    transform: { position: [0, 0, 0] },
  })
  sceneGroup = activeInstance.root
  materialCache = activeInstance.materialScope
  scene.add(worldRuntime.root)
  placementPreview = new BlockPlacementPreview(scene, markNeedsRender)
  planPreview = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
    color: 0x35d7ff, depthTest: false, depthWrite: false, transparent: true, opacity: .85,
  }))
  planPreview.name = 'PlanConstructionPreview'
  planPreview.visible = false
  planPreview.frustumCulled = false
  planPreview.renderOrder = 1000
  scene.add(planPreview)
  renderer.domElement.addEventListener('pointermove', handlePlacementPointerMove)
  renderer.domElement.addEventListener('pointerleave', handlePlacementPointerLeave)
  renderer.domElement.addEventListener('pointerdown', handlePlacementPointerDown, true)
  renderer.domElement.addEventListener('pointerup', handlePlacementPointerUp, true)
  controls.addEventListener('change', refreshPlacement)
  
  if (typeof ResizeObserver !== 'undefined' && containerRef.value) {
    resizeObserver = new ResizeObserver(() => handleResize())
    resizeObserver.observe(containerRef.value)
  } else {
    window.addEventListener('resize', handleResize)
  }
  applyQualityPreset()
  applyViewMode()
  handleResize()
}

function persistEditorWorldState(): void {
  if (!auth.canEdit) return
  if (!sceneStore.document) return
  saveWorldDocument(createEditorWorldDocument(sceneStore.document, {
    materialLibraries: worldPackageStore.materialPackages.map(item => item.manifest.packageId),
    renderProfile: worldPackageStore.activeProfileId,
    environment: worldPackageStore.environment,
  }))
}

function handleResize() {
  if (!containerRef.value || !renderer || !camera) return
  const width = containerRef.value.clientWidth
  const height = containerRef.value.clientHeight
  if (!width || !height) return
  renderer.getSize(renderSize)
  if (renderSize.x === width && renderSize.y === height) return
  camera.aspect = width / height
  camera.updateProjectionMatrix()
  renderer.setSize(width, height)
  postProcessing?.setSize(width, height)
  selectionStyle?.glow.resolution.set(width, height)
  selectionStyle?.stroke.resolution.set(width, height)
  markNeedsRender()
}

function syncAutoRotate() {
  if (controls) controls.autoRotate = renderPanel.autoRotate && !props.inputLocked
    && !placement.request && !planDrawing.value && !boxSelection.active.value
}

function resumeViewport() {
  if (!props.active || !workbenchActive || renderLoopActive) return
  if (!renderer) initThreeJS()
  handleResize()
  if (sceneNeedsUpdate && !sceneStore.isReconstructing) updateScene()
  else {
    if (!sceneNeedsUpdate) preserveCameraOnRefresh = false
    syncSelectionHighlights()
    syncComponentTransformControl()
  }
  syncAutoRotate()
  startRenderLoop()
}

function suspendViewport() {
  if (!renderLoopActive) return
  renderLoopActive = false
  preserveCameraOnRefresh = hasFramedScene
  uiStore.flightCameraActive = false
  roaming.stop()
  placement.cancel()
  handlePointerCancel()
  handlePlacementPointerLeave()
  clearComponentTransformControl()
  if (animationFrameId !== null) cancelAnimationFrame(animationFrameId)
  animationFrameId = null
  continuousFrame = false
  frameProfiler?.pause()
  weatherClock.stop()
  rotation?.finish()
}

function startRenderLoop() {
  renderLoopActive = true
  weatherClock.start()
  markNeedsRender()
}

function scheduleRenderFrame() {
  if (!renderLoopActive || animationFrameId !== null) return
  animationFrameId = requestAnimationFrame(renderFrame)
}

function onRenderVisibilityChange() {
  frameProfiler?.pause()
  markNeedsRender()
}

function renderFrame(timestamp: number) {
  animationFrameId = null
  if (!renderLoopActive || document.hidden) return
  const delta = weatherClock.getDelta()
  if (compilingMaterials.value) {
    compilingMaterials.value = postProcessing?.compiling ?? false
    if (compilingMaterials.value) {
      continuousFrame = false
      frameProfiler?.pause()
      scheduleRenderFrame()
      return
    }
  }
  const assemblyRuntime = worldRuntime?.getInstance('editor:active-blueprint')?.assembly
  const entranceAnimating = assemblyRuntime?.tick(delta) ?? false
  if (entranceAnimating && !assemblyRuntime?.active) syncSelectionHighlights()
  const rotating = rotation?.tick(delta) ?? false
  if (rotation?.active && rotation.progress >= 1 && !sceneStore.editPreview && sceneNeedsUpdate && !sceneStore.isReconstructing) updateScene()
  const previewAnimating = placementPreview?.assembly.tick(delta) ?? false
  const mechanismAnimating = !entranceAnimating && !rotation?.active && tickMechanisms(sceneGroup, delta)
  const behaviorAnimating = !entranceAnimating && !rotation?.active && tickElementBehaviors(sceneGroup, delta)
  const avatarWasVisible = characterRoaming?.avatar.visible ?? false
  const characterAnimating = characterRoaming?.tick(continuousFrame ? delta : Math.min(delta, 1 / 60)) ?? false
  const avatarVisibilityChanged = avatarWasVisible !== (characterRoaming?.avatar.visible ?? false)
  const flightAnimating = flightCamera?.tick(delta) ?? false
  const controlsAnimating = !roaming.active && !flightCamera && !boxSelection.active.value && (controls?.update() ?? false)
  if (placement.request?.roaming && (characterAnimating || mechanismAnimating || behaviorAnimating)) refreshPlacement()
  if (placementPending) void updatePlacementPreview()
  if (flightAnimating) needsRender = true
  if (characterAnimating || mechanismAnimating || entranceAnimating || rotating || previewAnimating) needsRender = true
  // 锁鼠只代表相机仍需逐帧响应，不代表世界几何发生变化。
  // 第一视角隐藏人物后，转头/行走不应反复重画整栋建筑和室内灯的阴影。
  const sceneShadowsAnimating = mechanismAnimating || entranceAnimating || rotating
  const avatarShadowsAnimating = characterRoaming?.avatarChanged && characterRoaming.avatar.visible
  if (sceneShadowsAnimating || avatarShadowsAnimating || avatarVisibilityChanged) {
    waterReflection?.invalidate()
    postProcessing?.reflections.invalidate()
    const now = performance.now()
    if (avatarVisibilityChanged || now - lastShadowDirtyTime >= SHADOW_DIRTY_THROTTLE_MS
      || entranceAnimating && !assemblyRuntime?.active) {
      lastShadowDirtyTime = now
      markShadowsDirty(!sceneShadowsAnimating && !sceneShadowsPending)
    } else {
      shadowRefreshPending = true
      sceneShadowsPending ||= sceneShadowsAnimating
    }
  } else if (shadowRefreshPending) {
    markShadowsDirty(!sceneShadowsPending)
  }
  const effects = getActiveWorldEffects()
  const visibleWaterLevel = camera ? waterReflection?.getVisibleWaterLevel(camera) ?? null : null
  const waterAnimating = visibleWaterLevel !== null
  const effectsAnimating = effects.clouds || (effects.ripples && getWorldEnvironmentState().rain > 0.15) || waterAnimating
  if (effectsAnimating) {
    effectClock += Math.min(0.05, Math.max(0, delta))
    setWorldEffectTime(effectClock)
    if (waterAnimating) setWaterSurfaceTime(effectClock)
    needsRender = true
  }
  const weatherAnimating = weatherVisuals?.tick(delta) ?? false
  if (weatherAnimating || controlsAnimating || behaviorAnimating) needsRender = true
  if (behaviorAnimating || weatherAnimating) postProcessing?.reflections.invalidate()
  // 自动旋转：相机每帧都在动，保持渲染循环不进入休眠。
  if (controls?.autoRotate && !roaming.active && !flightCamera) needsRender = true
  // 按需渲染休眠后的第一帧包含较长空闲时间，不能拿它计算实时 FPS。
  if (continuousFrame && delta > 0.0005) {
    fpsSmoothed = fpsSmoothed * 0.9 + (1 / delta) * 0.1
    fps.value = Math.round(fpsSmoothed)
  }
  if (needsRender && renderer && scene && camera) {
    const renderStarted = performance.now()
    renderer.info.reset()
    if (fixtureLighting.update(camera, qualityLevel.value)) {
      renderer.shadowMap.needsUpdate = true
      postProcessing?.reflections.invalidate()
    }
    const workBeforeDraw = frameProfiler && {
      water: waterReflection?.captureCount ?? 0,
      mirrors: postProcessing?.reflections.captureCount ?? 0,
      shadowPending: renderer.shadowMap.enabled && renderer.shadowMap.needsUpdate,
    }
    const activeRenderer = renderer, activeScene = scene, activeCamera = camera
    staticRenderBatches.draw(() => {
      waterReflection?.update(activeCamera, false, visibleWaterLevel)
      waterReflection?.beginVisibilityDraw(activeCamera)
      try {
        if (postProcessing) postProcessing.render()
        else activeRenderer.render(activeScene, activeCamera)
      } finally { waterReflection?.endVisibilityDraw() }
    }, !entranceAnimating && !assemblyRuntime?.active && !rotation?.active && !dragStartPosition && !sceneStore.editPreview && !renderPanel.showEdges)
    renderSubmitMs = performance.now() - renderStarted
    needsRender = false
    if (workBeforeDraw) frameProfiler?.record(timestamp, continuousFrame, {
      waterCaptures: (waterReflection?.captureCount ?? 0) - workBeforeDraw.water,
      mirrorCaptures: (postProcessing?.reflections.captureCount ?? 0) - workBeforeDraw.mirrors,
      shadowRefreshed: workBeforeDraw.shadowPending && !renderer.shadowMap.needsUpdate,
    })
    publishRenderStats(renderer)
  } else frameProfiler?.pause()
  continuousFrame = entranceAnimating || rotating || previewAnimating || mechanismAnimating || behaviorAnimating || characterRoaming?.needsFrame === true
    || flightCamera?.moving || controlsAnimating || weatherAnimating || effectsAnimating || needsRender
  if (continuousFrame) {
    scheduleRenderFrame()
  }
}

function ensureGridVisible() {
	  if (!gridHelper || !scene) return
	  if (!scene.children.includes(gridHelper)) {
	    scene.add(gridHelper)
	  }
	  // 展示模式恒隐藏；编辑器模式下尊重渲染面板的开关。
	  gridHelper.visible = viewMode.value === 'editor' && renderPanel.showGrid
	}

function resetSceneBounds() {
  hasSceneBounds = false
  lightingExtent = 8
  shadowExtent = 8
  environmentGroundY = 0
  sceneBoundsCenter.set(0, 0, 0)
  sceneBoundsSize.set(8, 4, 8)
  updateGroundGrid()
  // 清掉足迹居中归一化留下的平移，避免空场景/下次加载时继承上一次的偏移。
  if (sceneGroup) sceneGroup.position.set(0, 0, 0)
  if (shadowGround) shadowGround.position.y = -0.002
  if (presentationGround) {
    presentationGround.position.y = -0.004
    presentationGround.scale.set(200, 200, 1)
  }
  if (gridHelper) gridHelper.position.y = 0
  rebuildBuiltInEnvironment()
}

function updateScene() {
  if (!props.active || !workbenchActive || !scene || !sceneGroup || !materialCache) {
    sceneNeedsUpdate = true
    return
  }
  if (rotation?.active) {
    if (rotation.progress < 1) return
    rotation.finish()
  }
  sceneNeedsUpdate = false
  const keepRoaming = !!characterRoaming && roamingDocumentId === sceneStore.document?.id && !!sceneStore.reconstructed
  const roamingOrigin = keepRoaming ? sceneGroup.position.clone() : null
  const keepCamera = keepRoaming || hasFramedScene && (keepPlacementView || preserveCameraOnRefresh || planDrawing.value || sceneStore.document?.dirty === true)
  preserveCameraOnRefresh = false
  // 同一场景的放置保留人物姿态，网格更新后重新绑定碰撞索引。
  if (!keepRoaming) roaming.stop()
  roamingCollision?.dispose()
  roamingCollision = null
  const previousApproach = buildingApproach
  buildingApproach = null

  const entity = sceneStore.reconstructed
  staticRenderBatches.setRoot(null)
  if (!entity) {
    compilingMaterials.value = false
    worldRuntime?.getInstance('editor:active-blueprint')?.assembly?.finish()
    fixtureLighting.setRoot(null)
    waterReflection?.setRoot(null)
    postProcessing?.reflections.setRoot(null)
    // 清空蓝图实例，但保留场景灯光、地面和 GridHelper。
    clearSceneObjectResources(sceneGroup)
    materialCache.clear()
    // 重置相机到初始位置，确保GridHelper可见
    if (!keepCamera && controls && camera) {
      controls.target.set(0, 0, 0)
      camera.position.set(12, 10, 12)
      controls.update()
    }
    hasFramedScene = keepCamera
    resetSceneBounds()
    refreshRoamingWorld(roamingOrigin)
    ensureGridVisible()
    applyEdgeMode()
    syncSelectionHighlights()
    syncComponentTransformControl()
    markShadowsDirty()
    return
  }

  const firstLoad = !sceneGroup.children.length || !hasFramedScene
  const profileSession = performanceSession.value
  const assemblyStarted = profileSession ? performance.now() : 0
  worldRuntime?.updateInstance('editor:active-blueprint', entity)
  if (profileSession && worldRuntime) {
    const durationMs = performance.now() - assemblyStarted
    const materials = new Set<THREE.Material>()
    let batches = 0
    for (const object of sceneGroup.children) {
      if (!(object instanceof THREE.Mesh)) continue
      batches++
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material)
    }
    recordAssembly(entity, profileSession, { durationMs, batches, materials: materials.size })
  }
  fixtureLighting.setRoot(sceneGroup)
  waterReflection?.setRoot(sceneGroup)
  staticRenderBatches.setRoot(sceneGroup)
  postProcessing?.reflections.setRoot(sceneGroup)
  markShadowsDirty()

  // 空场景（0 个构件）：重置相机到初始位置，防止上次的 camera 位置导致 grid 不可见
  if (!entity.meshes || entity.meshes.length === 0) {
    if (!keepCamera && controls && camera) {
      controls.target.set(0, 0, 0)
      camera.position.set(12, 10, 12)
      controls.update()
    }
    resetSceneBounds()
    ensureGridVisible()
    applyEdgeMode()
    syncSelectionHighlights()
    syncComponentTransformControl()
    return
  }

  if (entity.boundingBox) {
    const bbox = entity.boundingBox
    const center = new THREE.Vector3(
      (bbox.min[0] + bbox.max[0]) / 2,
      (bbox.min[1] + bbox.max[1]) / 2,
      (bbox.min[2] + bbox.max[2]) / 2
    )
    const size = new THREE.Vector3(
      bbox.max[0] - bbox.min[0],
      bbox.max[1] - bbox.min[1],
      bbox.max[2] - bbox.min[2]
    )
    const maxDim = Math.max(size.x, size.y, size.z)

    // ── 足迹居中归一化 ──
    // 生成器产出的是"角点对齐"坐标（例如 x 从 0 到 11.5，而不是 -5.75 到 5.75）。
    // 实测 7 份样例蓝图：5 份足迹中心偏离世界原点，4 份超过 0.5m，最大偏 6.4m；
    // 而网格、地面、内置环境全都钉在世界原点上 ⇒ 建筑看着明显偏到一边，
    // 偏移大的还会捅出 20×20 的网格范围（如 generated_modern_villa 的 x 跨 -0.5~11.5）。
    // 这里只做【显示层归一化】：把预览实例整体平移，让"足迹中心落在原点"。
    // 不碰文档坐标：拖拽改的是对象局部 position，保存读的是文档，两者都不受影响。
    // Y 不平移，以保持建筑与自身地面的关系（gridHelper.y = bbox.min[1]）。
    if (sceneGroup) {
      const previousPosition = sceneGroup.position.clone()
      sceneGroup.position.set(-center.x, 0, -center.z)
      if (keepCamera && camera && controls) {
        const shift = sceneGroup.position.clone().sub(previousPosition)
        controls.target.add(shift)
        if (!keepRoaming) {
          camera.position.add(shift)
          controls.update()
        }
      }
    }
    // 归一化后模型在世界空间里就落在原点上，所以后续所有"以中心为参照"的逻辑
    // （方向光与阴影相机、内置环境、网格与地面）统一改用归一化后的中心。
    center.x = 0
    center.z = 0
    if (sceneStore.resolvedBlueprint) {
      buildingApproach = resolveBuildingApproach(sceneStore.resolvedBlueprint, sceneGroup, entity.componentMapping)
      // 流式生成可能先显示底座、后出现入口；用户还未调整镜头时补一次正面取景。
      if (!previousApproach && buildingApproach && !hasNavigatedScene && !keepCamera) hasFramedScene = false
    }

    sceneBoundsCenter.copy(center)
    sceneBoundsSize.copy(size)
    hasSceneBounds = true
    environmentGroundY = bbox.min[1]
    updateGroundGrid(size.x, size.z)

    updateLightingToBounds(center, size)
    if (shadowGround) shadowGround.position.y = bbox.min[1] - 0.002
    if (presentationGround) {
      presentationGround.position.y = bbox.min[1] - 0.004
      const groundSize = Math.max(200, maxDim * 12)
      presentationGround.scale.set(groundSize, groundSize, 1)
      shadowGround?.scale.set(groundSize / 400, groundSize / 400, 1)
    }
    if (gridHelper) gridHelper.position.y = bbox.min[1]
    rebuildBuiltInEnvironment()

    if (!hasFramedScene && controls && camera) {
      frameCameraToBounds(center, size)
      hasFramedScene = true
    }
  }
  
  refreshRoamingWorld(roamingOrigin)
  ensureGridVisible()
  applyViewMode()
  applyEdgeMode()
  applySection()
  if (firstLoad && postProcessing && camera && sceneGroup.visible) {
    fixtureLighting.update(camera, qualityLevel.value)
    postProcessing.prepareMaterials()
    compilingMaterials.value = postProcessing.compiling
  }
  keepPlacementView = false
  refreshPlacement()
  if (entrancePending) {
    const duration = entrancePending
    entrancePending = undefined
    playEntrance(duration)
  }
  if (committedPlacement) {
    const { motion, startedAt } = committedPlacement
    committedPlacement = undefined
    const elapsed = (performance.now() - startedAt) / 1000
    if (motion?.kind === 'place' && elapsed < placementDuration && animationsAllowed()) {
      worldRuntime?.getInstance('editor:active-blueprint')?.assembly?.start({
        duration: placementDuration, ids: renderedIds(motion.ids),
        pivot: motion.pivot && new THREE.Vector3(...motion.pivot), elapsed,
      })
      syncSelectionHighlights()
      weatherClock.getDelta()
    }
  }
  markNeedsRender()
}

function refreshRoamingWorld(previousOrigin: THREE.Vector3 | null) {
  if (!previousOrigin || !characterRoaming || !sceneGroup) return
  refreshRoamingRegions()
  roamingCollision = new RoamingCollisionWorld(sceneGroup, environmentGroundY)
  characterRoaming.replaceWorld(roamingCollision, sceneGroup.position.clone().sub(previousOrigin))
}

function refreshRoamingRegions() {
  if (!sceneGroup) return
  sceneGroup.updateWorldMatrix(true, false)
  roamingRegions.setSource('editor:active-blueprint', createBlueprintRegions(sceneStore.resolvedBlueprint), sceneGroup.matrixWorld)
}

function renderedIds(ids: string[]) {
  const mapping = sceneStore.reconstructed?.componentMapping
  return new Set(mapping ? ids.flatMap(id => getRenderedElementIds(id, mapping)) : ids)
}

function animationsAllowed() {
  return uiStore.animationsEnabled && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function playEntrance(duration = 10) {
  if (!animationsAllowed() || !renderPanel.entranceEnabled || !sceneStore.reconstructed?.meshes.length
    || !props.active || !workbenchActive || sceneStore.isReconstructing || roaming.active || flightCamera
    || placement.request || planDrawing.value || transformControls?.dragging) return
  const entrance = worldRuntime?.getInstance('editor:active-blueprint')?.assembly
  if (!entrance) return
  entrance.start({ duration })
  syncSelectionHighlights()
  // 静态场景可能已休眠很久，新动画不能把空闲时间算成第一帧的播放时长。
  weatherClock.getDelta()
  waterReflection?.invalidate()
  markShadowsDirty()
  markNeedsRender()
}

function finishEntrance() {
  const entrance = worldRuntime?.getInstance('editor:active-blueprint')?.assembly
  if (!entrance?.active) return
  entrance.finish()
  syncSelectionHighlights()
  waterReflection?.invalidate()
  markShadowsDirty()
  markNeedsRender()
}

function planInputAt(position: { clientX: number; clientY: number }): PlanPointerInput | null {
  if (!renderer || !camera || !sceneGroup) return null
  const rect = renderer.domElement.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  pointer.set((position.clientX - rect.left) / rect.width * 2 - 1, 1 - (position.clientY - rect.top) / rect.height * 2)
  raycaster.setFromCamera(pointer, camera)
  const placingOpening = planEditor.activeTool.mode === 'wall'
  let hostId: string | null = null
  let surface: THREE.Vector3 | undefined
  if (placingOpening) {
    sceneGroup.updateMatrixWorld(true)
    const hit = raycaster.intersectObjects(sceneGroup.children, true).find(intersection => (
      getIntersectionElementId(intersection) && (!renderPanel.sectionEnabled || intersection.point.y <= sectionPlane.constant)
    ))
    const renderedId = hit && getIntersectionElementId(hit)
    const mapping = sceneStore.reconstructed?.componentMapping
    const sourceId = renderedId && (mapping ? resolveSelectableId(renderedId, mapping) : renderedId)
    if (hit && sourceId && sceneStore.relationIndex.items.get(sourceId)?.type === 'wall') {
      hostId = sourceId
      surface = hit.point.clone()
    }
  }
  const workY = sceneGroup.localToWorld(new THREE.Vector3(0, planEditor.workPlaneY, 0)).y
  planPlane.constant = -workY
  const point = surface ?? raycaster.ray.intersectPlane(planPlane, new THREE.Vector3())
  if (!point) return null
  const scale = 2 * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2)) / rect.height
  const tolerance = THREE.MathUtils.clamp(camera.position.distanceTo(point) * scale * 8, .03, .4)
  sceneGroup.worldToLocal(point)
  return { point: [point.x, point.z], tolerance, ...(placingOpening ? { hostId, height: point.y } : {}) }
}

function clearPlanPreview() {
  if (!planPreview?.visible) return
  planPreview.visible = false
  markNeedsRender()
}

function refreshPlanPreview() {
  if (!planDrawing.value || !placementPointer || !planPreview || !sceneGroup) return
  const input = planInputAt(placementPointer)
  if (!input) {
    clearPlanPreview()
    planMessage.value = '请将鼠标移到活动标高的工作平面'
    return
  }
  const preview = planEditor.preview(input)
  const bottom = preview.bottom ?? planEditor.workPlaneY
  const height = preview.height ?? 0
  const points = preview.points
  const base: PlanPoint = preview.point
  const vertices: number[] = []
  const line = (start: PlanPoint, end: PlanPoint, startY: number, endY = startY) => {
    vertices.push(start[0], startY, start[1], end[0], endY, end[1])
  }
  const edgeCount = preview.closed ? points.length : points.length - 1
  for (let index = 0; index < edgeCount; index++) {
    const from = points[index]!
    const to = points[(index + 1) % points.length]!
    line(from, to, bottom)
    if (height > 0) {
      line(from, to, bottom + height)
      line(from, from, bottom, bottom + height)
      line(to, to, bottom, bottom + height)
    }
  }
  const marker = input.tolerance ?? .1
  const markerY = input.hostId ? input.height ?? bottom : bottom + .01
  line([base[0] - marker, base[1]], [base[0] + marker, base[1]], markerY)
  line([base[0], base[1] - marker], [base[0], base[1] + marker], markerY)

  let position = planPreview.geometry.getAttribute('position') as THREE.BufferAttribute | undefined
  if (!position || position.array.length < vertices.length) {
    planPreview.geometry.dispose()
    planPreview.geometry = new THREE.BufferGeometry()
    position = new THREE.BufferAttribute(new Float32Array(Math.max(192, vertices.length * 2)), 3)
    position.setUsage(THREE.DynamicDrawUsage)
    planPreview.geometry.setAttribute('position', position)
  }
  position.array.set(vertices)
  position.needsUpdate = true
  planPreview.geometry.setDrawRange(0, vertices.length / 3)
  planPreview.material.color.setHex(preview.valid ? 0x35d7ff : 0xff8171)
  planPreview.position.copy(sceneGroup.position)
  planPreview.visible = true
  const start = points[0]
  const end = points[1]
  const length = start && end && planEditor.tool === 'wall' ? `${Math.hypot(end[0] - start[0], end[1] - start[1]).toFixed(2)} m · ` : ''
  planMessage.value = preview.reason || `${length}${planEditor.canFinish ? '点起点闭合，或按 Enter 完成' : planEditor.activeTool.instruction} · Esc 或右键取消`
  markNeedsRender()
}

async function commitPlanPointer(event: PointerEvent) {
  if (!sceneStore.canModifyManually) return
  const input = planInputAt(event)
  if (!input) return
  const preview = planEditor.preview(input)
  if (preview.valid && (preview.ready || preview.closed)) {
    keepPlacementView = true
    hasFramedScene = true
  }
  try {
    await planEditor.click(input)
  } finally {
    keepPlacementView = false
    refreshPlacement()
  }
}

function handlePlacementPointerMove(event: PointerEvent) {
  if (!props.active || props.inputLocked || !workbenchActive || roaming.active) return
  placementPointer = { clientX: event.clientX, clientY: event.clientY }
  refreshPlacement()
}

function handlePlacementPointerLeave() {
  placementPointer = null
  placementDraft = null
  placementPending = false
  if (!placementCommitting) {
    placementUpdate++
    placementPreview?.hide()
  }
  clearPlanPreview()
}

function handlePlacementPointerDown(event: PointerEvent) {
  if (!props.active || !workbenchActive || roaming.active) return
  if (props.inputLocked || sceneStore.isCommitting) return
  if (canBoxSelect.value && !transformControls?.dragging && boxSelection.start(event)) {
    pointerDownPosition = null
    lastPointerSelectionId = null
    finishEntrance()
    handlePlacementPointerLeave()
    return
  }
  activePointerId = event.pointerId
  if (!placement.request && (!planDrawing.value || event.button !== 0)) return
  // 在OrbitControls收到事件前接管放置点击，避免点击预览时相机同时拖动。
  event.preventDefault()
  event.stopImmediatePropagation()
  pointerDownPosition = event.button === 0 ? { x: event.clientX, y: event.clientY } : null
}

function handlePlacementPointerUp(event: PointerEvent) {
  if (!props.active || !workbenchActive || roaming.active) return
  if (props.inputLocked || sceneStore.isCommitting) return
  if (!placement.request && (!planDrawing.value || event.button !== 0)) return
  event.stopImmediatePropagation()
  if (event.pointerId === activePointerId) activePointerId = null
  const start = pointerDownPosition
  pointerDownPosition = null
  if (event.button !== 0 || !start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return
  if (placementPointer?.clientX !== event.clientX || placementPointer?.clientY !== event.clientY) placementDraft = null
  placementPointer = { clientX: event.clientX, clientY: event.clientY }
  if (planDrawing.value) {
    void commitPlanPointer(event)
  } else {
    void commitPlacement()
  }
}

function refreshPlacement() {
  const canAim = placement.request?.roaming ? canAimInRoaming() : !!placementPointer
  if (!canAim || placementCommitting || (!placement.request && !planDrawing.value)) return
  placementDraft = null
  placementPending = true
  scheduleRenderFrame()
}

function canAimInRoaming() {
  return roaming.active && roaming.locked && !roaming.inventoryOpen && !!characterRoaming
}

async function updatePlacementPreview() {
  placementPending = false
  if (!props.active || props.inputLocked || !workbenchActive) return
  if (planDrawing.value) {
    refreshPlanPreview()
    return
  }
  const request = placement.request
  if (!request || !sceneStore.resolvedBlueprint || !camera || !renderer || !sceneGroup || !placementPreview) return
  const update = ++placementUpdate
  if (request.roaming) {
    if (!canAimInRoaming() || !characterRoaming) return
    characterRoaming.getAimRay(raycaster.ray)
    raycaster.camera = camera
  } else {
    if (!placementPointer) return
    const rect = renderer.domElement.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    pointer.set((placementPointer.clientX - rect.left) / rect.width * 2 - 1, -(placementPointer.clientY - rect.top) / rect.height * 2 + 1)
    raycaster.setFromCamera(pointer, camera)
  }
  sceneGroup.updateMatrixWorld(true)
  const previousFar = raycaster.far
  if (request.roaming) raycaster.far = ROAMING_REACH
  const targets = request.roaming && roamingCollision ? roamingCollision.meshes : sceneGroup.children
  const hit = raycaster.intersectObjects(targets, targets === sceneGroup.children).find(intersection => (
    getIntersectionElementId(intersection)
    && (roaming.active || !renderPanel.sectionEnabled || intersection.point.y <= sectionPlane.constant)
  ))
  raycaster.far = previousFar
  const blueprint = sceneStore.resolvedBlueprint
  const elementId = hit ? getIntersectionElementId(hit) : null
  const sourceId = elementId && sceneStore.reconstructed?.componentMapping
    ? resolveSelectableId(elementId, sceneStore.reconstructed.componentMapping) : elementId
  const source = sourceId ? sceneStore.relationIndex.items.get(sourceId) : undefined
  const hostId = source?.type === 'wall' || source?.type === 'roof' ? source.id
    : source && 'parentWall' in source ? source.parentWall as string
      : source && 'parentRoof' in source ? source.parentRoof as string : undefined
  const point = hit?.point.clone() || raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -environmentGroundY), new THREE.Vector3())
  if (!point || request.roaming && point.distanceTo(raycaster.ray.origin) > ROAMING_REACH) {
    placementPreview.hide()
    if (!request.roaming) placementMessage.value = '请将鼠标移到地面或模型表面'
    return
  }
  sceneGroup.worldToLocal(point)
  try {
    const mountOptions: BlockPlacementOptions = {}
    if (request.roaming) {
      const { x, z } = raycaster.ray.direction
      mountOptions.facingYaw = Math.atan2(-x, -z)
    }
    if (hit?.face && (request.kind === 'item' && request.asset.mount && sourceId || request.roaming)) {
      let worldMatrix = hit.object.matrixWorld
      if (hit.object instanceof THREE.InstancedMesh && hit.instanceId !== undefined) {
        hit.object.getMatrixAt(hit.instanceId, instanceMatrix)
        worldMatrix = instanceWorldMatrix.multiplyMatrices(worldMatrix, instanceMatrix)
      }
      const normal = hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(worldMatrix)).toArray()
      mountOptions.levelBase = planEditor.levels.filter(level => level.storey && level.elevation < point.y - .025).at(-1)?.elevation
        ?? planEditor.baseY
      if (request.roaming && request.kind === 'item' && !request.asset.mount && normal[1] < .65) {
        throw new Error('请对准地面或可承托物品的表面')
      }
      if (sourceId) mountOptions.surfaceHit = { id: sourceId, normal }
    }
    const draft = request.kind === 'item'
      ? planItemPlacement(request, blueprint, point.toArray(), hostId, mountOptions)
      : createBlockPlacement(request, blueprint, point.toArray(), hostId, mountOptions)
    await placementPreview.update(blueprint, draft, sceneGroup)
    if (update !== placementUpdate || placementPending || !placementPreview.root.visible) return
    placementDraft = draft
    if (!request.roaming) placementMessage.value = '单击放置 · Esc 或右键取消'
    return draft
  } catch (error) {
    if (update !== placementUpdate) return
    placementPreview.hide()
    if (!request.roaming) placementMessage.value = error instanceof Error ? error.message : '无法在此处放置'
  }
}

async function commitPlacement() {
  if (!sceneStore.canModifyManually) return
  if (!placement.request || !sceneStore.document || placementCommitting) return
  const request = placement.request
  if (request.roaming && !canAimInRoaming()) return
  placementCommitting = true
  try {
    // 点击可能早于下一帧或首次几何重建完成，按抬起点确认本次请求。
    const preview = placementDraft ?? await updatePlacementPreview()
    if (!preview || placement.request !== request || !sceneStore.canModifyManually ||
        request.roaming && !canAimInRoaming()) return
    const draft = 'build' in preview ? preview.build() : preview
    keepPlacementView = true
    hasFramedScene = true
    if (animationsAllowed()) {
      placementPreview?.animateCommit(placementDuration)
      weatherClock.getDelta()
    }
    if (await sceneStore.applyPatch(createPatch(sceneStore.document.revision, draft.operations, 'user', false, `添加${request.label}`),
      undefined, { kind: 'place', ids: draft.selectionIds, pivot: draft.anchor })) {
      placement.complete(request)
      selectionStore.setSelection(draft.selectionIds)
    } else {
      ElMessage.error('构件添加失败，请重试')
    }
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '构件添加失败，请重试')
  } finally {
    placementCommitting = false
    keepPlacementView = false
    syncSelectionHighlights()
    if (placement.request) refreshPlacement()
  }
}

function handlePointerDown(event: PointerEvent) {
  if (!props.active || !workbenchActive) return
  finishEntrance()
  if (roaming.active || flightCamera) return
  lastPointerSelectionId = null
  if (renderPanel.showEdges) return
  // 线框模式下建筑本体隐藏；展示模式仍允许设备按钮接收点击。
  // 选择只响应主按键。右键由 contextmenu 独占，不能先改变选中高亮。
  if (event.button !== 0) {
    pointerDownPosition = null
    return
  }
  pointerDownPosition = { x: event.clientX, y: event.clientY }
}

function handlePointerUp(event: PointerEvent) {
  if (!props.active || !workbenchActive) return
  if (event.pointerId === activePointerId) activePointerId = null
  if (props.inputLocked || sceneStore.isCommitting) return
  if (planDrawing.value || placement.request) return
  if (roaming.active || flightCamera) return
  if (renderPanel.showEdges) return
  if (suppressSelectionClick) {
    suppressSelectionClick = false
    pointerDownPosition = null
    return
  }
  if (event.button !== 0) {
    pointerDownPosition = null
    return
  }
  if (!pointerDownPosition || !renderer || !camera || !sceneGroup) return
  const distance = Math.hypot(
    event.clientX - pointerDownPosition.x,
    event.clientY - pointerDownPosition.y,
  )
  pointerDownPosition = null
  if (distance > 5) return

  const rect = renderer.domElement.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  pointer.x = (event.clientX - rect.left) / rect.width * 2 - 1
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
  raycaster.setFromCamera(pointer, camera)

  const hit = raycaster.intersectObjects(sceneGroup.children, true)
    .find(intersection => Boolean(getIntersectionElementId(intersection)))
  const control = hit?.object.userData.interaction ? hit.object : hit?.object.parent
  if (control && isMechanismControl(control) && toggleRuntimeInteraction(control, markShadowsDirty)) return
  if (viewMode.value === 'presentation') return
  const elementId = hit ? getIntersectionElementId(hit) : null
  if (!elementId) {
    selectionStore.clearSelection()
    return
  }

  const mapping = sceneStore.reconstructed?.componentMapping
  const selectableId = mapping ? resolveSelectableId(elementId, mapping) : elementId
  const selectableIds = sceneStore.document
    ? expandItemSelection(sceneStore.document.blueprint, [selectableId])
    : [selectableId]
  const mode: SelectionMode = event.ctrlKey || event.metaKey
    ? 'toggle'
    : event.shiftKey
      ? 'add'
      : 'replace'
  selectionStore.setSelection(selectionAfterClickMany(selectionStore.selectedIds, selectableIds, mode))
  lastPointerSelectionId = selectableId
  // 收起侧栏或全屏时保持画布位置，避免双击第二下因视口缩放而落空。
  if (uiStore.panelOpen && !uiStore.sidebarHidden && !uiStore.viewportFocused) uiStore.openPanel('properties')
}

function handlePointerCancel(event?: PointerEvent) {
  if (boxSelection.cancel(event) && event) return
  if (event && planDrawing.value) planEditor.cancelDraft()
  cancelComponentTransform()
  const canvas = renderer?.domElement
  if (activePointerId !== null && canvas?.hasPointerCapture(activePointerId)) {
    canvas.releasePointerCapture(activePointerId)
  }
  activePointerId = null
  pointerDownPosition = null
  lastPointerSelectionId = null
  clearPlanPreview()
}

/** 双击命中的构件启用移动轴；Shift 双击保留多选，Ctrl/Meta 切换选择不启用。 */
function handleDoubleClick(event: MouseEvent) {
  if (!props.active || props.inputLocked || !workbenchActive || planDrawing.value) return
  if (placement.request) return
  if (roaming.active || flightCamera) return
  if (viewMode.value === 'presentation' || renderPanel.showEdges
    || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey
    || !lastPointerSelectionId
    || !selectionStore.selectedIds.includes(lastPointerSelectionId)) return
  componentTransformEnabled = true
  syncComponentTransformControl()
}

/** 活动工具优先消费右键，空闲时由鼠标命中的构件接收交互。 */
function handleContextMenu(event: MouseEvent) {
  if (!props.active || !workbenchActive) return
  event.preventDefault()
  if (boxSelection.cancel()) return
  if (props.inputLocked || sceneStore.isCommitting) return
  finishEntrance()
  if (roaming.active || flightCamera) return
  if (placement.request || placement.pendingItem || planEditor.tool !== 'select' || (viewMode.value === 'editor' && renderPanel.showEdges)) {
    emit('exit')
    return
  }
  if (renderPanel.showEdges) return
  if (!renderer || !camera || !sceneGroup) return
  const rect = renderer.domElement.getBoundingClientRect()
  pointer.x = (event.clientX - rect.left) / rect.width * 2 - 1
  pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
  raycaster.setFromCamera(pointer, camera)
  const intersections = raycaster.intersectObjects(sceneGroup.children, true)
  const firstEntity = intersections.find(intersection => Boolean(getIntersectionElementId(intersection)))?.object
  let interactionObject = firstEntity?.userData.interaction ? firstEntity : firstEntity?.parent?.userData.interaction ? firstEntity.parent : undefined

  // 灯座与灯泡属于同一组件；右键命中灯座时转发给灯泡。窗户不做这种
  // 转发，确保点击左/右窗扇时只开合实际命中的那一扇。
  if (!interactionObject) {
    const mapping = sceneStore.reconstructed?.componentMapping
    const clickedElementId = intersections
      .map(getIntersectionElementId)
      .find((elementId): elementId is string => Boolean(elementId))
    if (mapping && clickedElementId) {
      const selectableId = resolveSelectableId(clickedElementId, mapping)
      const component = sceneStore.document?.blueprint.geometry.components
        ?.find(item => item.id === selectableId)
      if (component?.type === 'light') {
        sceneGroup.traverse(object => {
          if (interactionObject || object.userData.interaction?.kind !== 'light') return
          const elementId = typeof object.userData.elementId === 'string'
            ? object.userData.elementId
            : null
          if (elementId && resolveSelectableId(elementId, mapping) === selectableId) {
            interactionObject = object
          }
        })
      }
    }
  }

  if (interactionObject && toggleRuntimeInteraction(interactionObject, markShadowsDirty)) return
  if (viewMode.value === 'editor') emit('exit')
}

function getIntersectionElementId(intersection: THREE.Intersection): string | null {
  const object = intersection.object
  if (object instanceof THREE.InstancedMesh && typeof intersection.instanceId === 'number') {
    return object.userData.instanceElementIds?.[intersection.instanceId] || null
  }
  return typeof object.userData.elementId === 'string' ? object.userData.elementId : null
}

function selectInScreenBox(rect: DOMRect) {
  const viewport = canvasRef.value?.getBoundingClientRect()
  const blueprint = sceneStore.document?.blueprint
  const mapping = sceneStore.reconstructed?.componentMapping
  const viewCamera = camera
  if (!viewport?.width || !viewport.height || !blueprint || !mapping || !viewCamera || !sceneGroup) return

  const left = 2 * (rect.left - viewport.left) / viewport.width - 1
  const right = 2 * (rect.right - viewport.left) / viewport.width - 1
  const top = 1 - 2 * (rect.top - viewport.top) / viewport.height
  const bottom = 1 - 2 * (rect.bottom - viewport.top) / viewport.height
  const corner = new THREE.Vector3()
  const sectionBounds = new THREE.Box3()
  const clipped = renderPanel.sectionEnabled
  const ids = new Set<string>()
  viewCamera.updateMatrixWorld()
  sceneGroup.updateMatrixWorld(true)

  const includes = (bounds: THREE.Box3, matrix: THREE.Matrix4) => {
    if (bounds.isEmpty()) return false
    if (clipped) {
      sectionBounds.copy(bounds).applyMatrix4(matrix)
      if (sectionBounds.min.y > sectionPlane.constant) return false
      sectionBounds.max.y = Math.min(sectionBounds.max.y, sectionPlane.constant)
      bounds = sectionBounds
    }
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          corner.set(x, y, z)
          if (!clipped) corner.applyMatrix4(matrix)
          corner.project(viewCamera)
          if (corner.x < left || corner.x > right || corner.y < bottom || corner.y > top
            || corner.z < -1 || corner.z > 1) return false
        }
      }
    }
    return true
  }

  sceneGroup.traverseVisible(object => {
    if (!(object instanceof THREE.Mesh) || object.userData.visualOnly) return
    if (!object.geometry.boundingBox) object.geometry.computeBoundingBox()
    const bounds = object.geometry.boundingBox
    if (!bounds) return
    if (object instanceof THREE.InstancedMesh) {
      const elements = object.userData.instanceElementIds as (string | undefined)[] | undefined
      elements?.forEach((id, index) => {
        if (!id) return
        object.getMatrixAt(index, instanceMatrix)
        instanceWorldMatrix.multiplyMatrices(object.matrixWorld, instanceMatrix)
        if (includes(bounds, instanceWorldMatrix)) ids.add(resolveSelectableId(id, mapping))
      })
    } else if (typeof object.userData.elementId === 'string' && includes(bounds, object.matrixWorld)) {
      ids.add(resolveSelectableId(object.userData.elementId, mapping))
    }
  })
  selectionStore.setSelection(expandItemSelection(blueprint, [...ids]))
}

function syncSelectionHighlights() {
  clearSelectionHelpers()
  if (
    roaming.active || flightCamera
    || viewMode.value === 'presentation'
    || renderPanel.showEdges
    || placementCommitting || sceneStore.editPreview?.motion || rotation?.active
    || worldRuntime?.getInstance('editor:active-blueprint')?.assembly?.active
    || !scene
    || !sceneGroup
    || !sceneStore.reconstructed
  ) {
    markNeedsRender()
    return
  }

  sceneGroup.updateMatrixWorld(true)
  const remaining = new Set(selectionStore.selectedIds)
  const selections: { id: string; parts: string[] }[] = []
  for (const [id, group] of Object.entries(sceneStore.document?.blueprint.editor?.groups ?? {})) {
    if (!isItemGroup(group) || !remaining.size) continue
    const parts = group.elements.filter(elementId => remaining.delete(elementId))
    if (parts.length) selections.push({ id, parts })
  }
  for (const id of remaining) selections.push({ id, parts: [id] })

  for (const { id, parts } of selections) {
    const box = collectElementBounds(renderedIds(parts))
    if (box.isEmpty()) continue
    if (!selectionStyle) {
      const cube = new THREE.BoxGeometry(2, 2, 2)
      const edges = new THREE.EdgesGeometry(cube)
      const geometry = new LineSegmentsGeometry().fromEdgesGeometry(edges)
      cube.dispose()
      edges.dispose()
      const resolution = renderer?.getSize(new THREE.Vector2())
      const material = { color: 0xffffff, transparent: true, depthWrite: false, toneMapped: false, fog: false, resolution }
      selectionStyle = {
        geometry,
        glow: new LineMaterial({ ...material, linewidth: 4.8, opacity: .13 }),
        stroke: new LineMaterial({ ...material, linewidth: 1.3, opacity: .72 }),
      }
    }
    const { geometry, glow, stroke } = selectionStyle
    const helper = new THREE.Group()
    helper.name = `Selection:${id}`
    box.getCenter(helper.position)
    box.getSize(helper.scale).multiplyScalar(.5).addScalar(.015)
    const halo = new LineSegments2(geometry, glow)
    const line = new LineSegments2(geometry, stroke)
    halo.renderOrder = 998
    line.renderOrder = 999
    helper.add(halo, line)
    selectionHelpers.push(helper)
    scene.add(helper)
  }
  markNeedsRender()
}

function collectElementBounds(elementIds: Set<string>): THREE.Box3 {
  const bounds = new THREE.Box3()
  if (!sceneGroup) return bounds

  sceneGroup.traverse(object => {
    if (object instanceof THREE.InstancedMesh) {
      const ids = object.userData.instanceElementIds as Array<string | undefined> | undefined
      if (!ids) return
      if (!object.geometry.boundingBox) object.geometry.computeBoundingBox()
      const geometryBounds = object.geometry.boundingBox
      if (!geometryBounds) return
      ids.forEach((elementId, index) => {
        if (!elementId || !elementIds.has(elementId)) return
        object.getMatrixAt(index, instanceMatrix)
        instanceWorldMatrix.multiplyMatrices(object.matrixWorld, instanceMatrix)
        bounds.union(geometryBounds.clone().applyMatrix4(instanceWorldMatrix))
      })
      return
    }
    if (!(object instanceof THREE.Mesh)) return
    const elementId = object.userData.elementId
    if (typeof elementId !== 'string' || !elementIds.has(elementId)) return
    if (!object.geometry.boundingBox) object.geometry.computeBoundingBox()
    if (object.geometry.boundingBox) {
      bounds.union(object.geometry.boundingBox.clone().applyMatrix4(object.matrixWorld))
    }
  })
  return bounds
}

function clearSelectionHelpers() {
  for (const helper of selectionHelpers) helper.removeFromParent()
  selectionHelpers = []
}

/** 原生与组合构件共用三轴移动；组合构件可显式锁定。 */
function syncComponentTransformControl() {
  clearComponentTransformControl()
  if (!sceneStore.canModifyManually) return
  if (
    !props.active || !workbenchActive || planDrawing.value || roaming.active || flightCamera
    || viewMode.value === 'presentation'
    || renderPanel.showEdges
    || !componentTransformEnabled
    || !scene
    || !sceneGroup
    || !transformControls
    || !sceneStore.reconstructed
    || selectionStore.selectedIds.length === 0
  ) return
  const renderedIds = translationRenderedIds(selectionStore.selectedIds)
  const bounds = collectElementBounds(renderedIds)
  if (bounds.isEmpty()) return
  dragAnchor = new THREE.Object3D()
  dragAnchor.name = `DragAnchor:${selectionStore.selectedIds.join(',')}`
  bounds.getCenter(dragAnchor.position)
  scene.add(dragAnchor)
  transformControls.attach(dragAnchor)
  markNeedsRender()
}

function cancelComponentTransform() {
  if (!transformControls?.dragging) return
  if (dragAnchor) transformControls.reset()
  transformControls.dragging = false
  transformControls.axis = null
  suppressSelectionClick = false
}

function clearComponentTransformControl() {
  transformControls?.detach()
  if (dragAnchor?.parent) dragAnchor.parent.remove(dragAnchor)
  dragAnchor = null
  dragStartPosition = null
  dragSelectedIds = []
  dragTargetPositions.clear()
  dragTargetInstances.clear()
}

function translationRenderedIds(ids: readonly string[]): Set<string> {
  if (!sceneStore.document || !sceneStore.reconstructed) return new Set()
  return new Set([...getGeometryTranslationIds(sceneStore.document.blueprint, ids)]
    .flatMap(id => getRenderedElementIds(id, sceneStore.reconstructed!.componentMapping)))
}

function handleTransformMouseDown() {
  if (!dragAnchor || selectionStore.selectedIds.length === 0 || !sceneGroup) return
  suppressSelectionClick = true
  dragStartPosition = dragAnchor.position.clone()
  dragSelectedIds = [...selectionStore.selectedIds]
  dragTargetPositions.clear()
  dragTargetInstances.clear()
  const renderedIds = translationRenderedIds(dragSelectedIds)
  sceneGroup.traverse(object => {
    if (object instanceof THREE.InstancedMesh) {
      const matrices = new Map<number, THREE.Matrix4>()
      const ids = object.userData.instanceElementIds as Array<string | undefined> | undefined
      ids?.forEach((id, index) => {
        if (!id || !renderedIds.has(id)) return
        const matrix = new THREE.Matrix4()
        object.getMatrixAt(index, matrix)
        matrices.set(index, matrix)
      })
      if (matrices.size) dragTargetInstances.set(object, matrices)
      return
    }
    if (!(object instanceof THREE.Mesh)) return
    const elementId = object.userData.elementId
    if (typeof elementId === 'string' && renderedIds.has(elementId)) {
      dragTargetPositions.set(object, object.position.clone())
    }
  })
}

/**
 * 拖动过程中阴影重渲被节流到 120ms，若松手时刚好落在节流窗口内，
 * 阴影会停留在中间位置直到下一次失效（表现为"投影没跟上物体"）。
 * 这里补一个尾沿定时器：每次拖动都重置，停止后 120ms 保证落地最终状态。
 */
function scheduleTrailingShadowRefresh(): void {
  if (trailingShadowDirtyTimer !== null) clearTimeout(trailingShadowDirtyTimer)
  trailingShadowDirtyTimer = setTimeout(() => {
    trailingShadowDirtyTimer = null
    markShadowsDirty()
  }, SHADOW_DIRTY_THROTTLE_MS)
}

function handleTransformObjectChange() {
  if (!dragAnchor || !dragStartPosition) return
  const delta = dragAnchor.position.clone().sub(dragStartPosition)
  for (const [object, start] of dragTargetPositions) object.position.copy(start).add(delta)
  for (const [object, matrices] of dragTargetInstances) {
    for (const [index, start] of matrices) {
      instanceMatrix.copy(start)
      instanceMatrix.elements[12] += delta.x
      instanceMatrix.elements[13] += delta.y
      instanceMatrix.elements[14] += delta.z
      object.setMatrixAt(index, instanceMatrix)
    }
    object.instanceMatrix.needsUpdate = true
    object.computeBoundingSphere()
    object.computeBoundingBox()
  }
  syncSelectionHighlights()
  postProcessing?.reflections.invalidate()
  markNeedsRender()
  // 拖动时阴影重渲节流：避免每帧重渲整张阴影图，拖动手感更跟手。
  const now = performance.now()
  if (now - lastShadowDirtyTime >= SHADOW_DIRTY_THROTTLE_MS) {
    lastShadowDirtyTime = now
    markShadowsDirty()
  }
  scheduleTrailingShadowRefresh()
}

function handleTransformDraggingChanged(event: { value?: unknown }) {
  if (controls) controls.enabled = event.value !== true
}

function handleTransformMouseUp() {
  if (!dragAnchor || !dragStartPosition || !dragSelectedIds.length || !sceneStore.document) return
  const delta = dragAnchor.position.clone().sub(dragStartPosition)
  if (delta.lengthSq() < 1e-10) {
    // 零净位移（拖出去又拖回原位）：不会产生 patch，也就不会走 updateScene → markShadowsDirty，
    // 而中间过程的阴影可能已经按中间位置渲染过，所以这里必须补一次刷新。
    markShadowsDirty()
    return
  }
  let operations: ReturnType<typeof createGeometryTranslationOperations>
  try {
    operations = createGeometryTranslationOperations(sceneStore.document.blueprint, dragSelectedIds, [delta.x, delta.y, delta.z])
  } catch (error) {
    transformControls?.reset()
    updateScene()
    ElMessage.warning(error instanceof Error ? error.message : '该构件的依附坐标暂不支持移动')
    return
  }
  if (!operations.length) {
    transformControls?.reset()
    markShadowsDirty()
    return
  }
  const patch = createPatch(
    sceneStore.document.revision,
    operations,
    'user',
    false,
    `移动${dragSelectedIds.join('、')}`,
  )
  transformControls?.detach()
  void sceneStore.applyPatch(patch).then(applied => {
    if (!applied) {
      updateScene()
      ElMessage.warning(sceneStore.validationIssues.find(issue => issue.level === 'error')?.message || '移动未能应用，已恢复原位置')
    }
  })
}


function environmentColor(kind: 'groundColor' | 'fogColor') {
  return resolveWorldEnvironmentColor(kind, timeOfDay.value, environmentPresetId.value)
}

function applyEnvironmentAppearance() {
  if (presentationGround) {
    setGroundEnvironmentPreset(presentationGround.material, environmentPresetId.value)
    // 景观地面是实心表面，需参与深度与 AO；透明圆盘只用于极简展示的外围淡出。
    const transparent = environmentPresetId.value === 'minimal'
    if (presentationGround.material.transparent !== transparent) {
      presentationGround.material.transparent = transparent
      presentationGround.material.depthWrite = !transparent
      presentationGround.material.needsUpdate = true
    }
    presentationGround.receiveShadow = !transparent
    presentationGround.material.color.copy(environmentColor('groundColor'))
  }
  scenicGroundMaterial?.color.copy(environmentColor('groundColor'))
  if (scene?.fog) {
    scene.fog.color.copy(environmentColor('fogColor'))
  }
}

function clearBuiltInEnvironment() {
  builtInEnvironmentSignature = ''
  scenicGroundMaterial = null
  if (!builtInEnvironment) return
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  builtInEnvironment.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    if (object instanceof THREE.InstancedMesh) object.dispose()
    geometries.add(object.geometry)
    const objectMaterials = Array.isArray(object.material) ? object.material : [object.material]
    objectMaterials.forEach(material => materials.add(material))
  })
  builtInEnvironment.clear()
  geometries.forEach(geometry => geometry.dispose())
  materials.forEach(material => material.dispose())
}

function rebuildBuiltInEnvironment() {
  if (!builtInEnvironment) return
  builtInEnvironment.position.set(sceneBoundsCenter.x, environmentGroundY, sceneBoundsCenter.z)
  const presetId = environmentPresetId.value
  builtInEnvironment.visible = presetId !== 'minimal'
  markNeedsRender()
  // 环境几何只由预设和场景尺度决定；局部编辑和整体平移复用已有 GPU 资源。
  const signature = `${presetId}:${lightingExtent}`
  if (signature === builtInEnvironmentSignature) return
  clearBuiltInEnvironment()
  builtInEnvironmentSignature = signature
  if (presetId === 'minimal') {
    return
  }

  scenicGroundMaterial = populateScenicEnvironment(builtInEnvironment, presetId, lightingExtent)
  scenicGroundMaterial?.color.copy(environmentColor('groundColor'))
}


/** 依据世界环境的 timeOfDay 同步时段预设；返回是否发生了时段切换（离散切换需强制重建环境贴图）。 */
function syncTimePresetFromWorldEnvironment(): boolean {
  const hour = getWorldEnvironmentState().timeOfDay
  const next: TimeOfDay = hour < 6 || hour >= 21
    ? 'night'
    : hour >= 16
      ? 'sunset'
      : hour < 9 ? 'dawn' : 'day'
  if (timeOfDay.value === next) return false
  timeOfDay.value = next
  return true
}

function applyTimePreset(forceEnvironment = false) {
  if (!renderer || !scene || !sky || !hemisphereLight || !directionalLight) return
  const preset = TIME_PRESETS[timeOfDay.value]
  const environmentPreset = ENVIRONMENT_PRESETS[environmentPresetId.value]
  const worldLook = worldLookRuntime.getActiveProfile().appearance
  const shadowOpacityScale = worldLook?.shadowOpacity ?? 1
  const worldEnvironment = getWorldEnvironmentState()
  const weatherEnabled = getWorldRenderingState().weatherEnabled
  const illumination = resolveWorldIllumination(timeOfDay.value, environmentPresetId.value)
  const atmosphere = illumination.atmosphere

  sunDirection.copy(illumination.sunDirection)
  // 主光方向：夜晚 sunPhi = 108° 使太阳落到地平线之下，此时主光取月亮方向（= −sunDirection），
  // 与 moonBody 一致；否则主光会被放到地面之下面朝上打光，整晚没有有效方向光。
  // 天空 uniform、太阳/月亮实体、环境贴图太阳亮点继续用 sunDirection，不受影响。
  keyLightDirection.copy(illumination.keyDirection)
  cloudLayer?.setLighting(keyLightDirection,preset.directionalColor,preset.exposure,timeOfDay.value === 'night')

  sky.visible = preset.skyVisible && !environmentRuntime?.photographicSkyReady
  syncSkyPreset(sky, preset, atmosphere, sunDirection)

  // 环境贴图（PMREM）重建很贵：一遍立方图 6 面渲染 + 卷积 + 纹理创建/销毁。
  // 天气滑杆是连续 @input，一个拖动动作会打出上百个事件 ⇒ 必须去重 + 节流。
  scheduleEnvironmentRebuild(preset, atmosphere, forceEnvironment)
  renderer.toneMappingExposure = illumination.exposure
  lightingRig?.applyAppearance(illumination.lighting)
  weatherVisuals?.setEnvironment(worldEnvironment, weatherEnabled)
  applyEnvironmentAppearance()
  if (bloomPass) {
    bloomPass.enabled = QUALITY_PRESETS[qualityLevel.value].bloom && timeOfDay.value === 'night'
  }
  if (shadowGround) {
    const timeShadowScale = timeOfDay.value === 'night' ? 0.36 : timeOfDay.value === 'sunset' ? 0.88 : 1
    // 贴花是半透明暗色覆盖层，颜色也要对齐当前环境的地面色相，
    // 否则沙漠（色相偏差 118°）、秋林（103°）这种暖色地面上会出现"冷绿黑"的投影。
    // 系数取线性空间等亮度比：原先 0x26352d 在极简地面 0x747b73 上的亮度比 ≈ 0.162，
    // 换成"地面色 × 0.162"后极简档观感不变，其余环境自动跟随地面色相。
    shadowGround.material.color
      .setHex(environmentPreset.groundColor)
      .multiplyScalar(SHADOW_DECAL_LUMA_RATIO)
      .lerp(
        new THREE.Color(atmosphere.groundTint).multiplyScalar(SHADOW_DECAL_LUMA_RATIO),
        atmosphere.tintStrength * 0.5,
      )
    shadowGround.material.opacity = environmentPreset.shadowOpacity
      * timeShadowScale
      * shadowOpacityScale
    shadowGround.material.needsUpdate = true
  }

  updateLightingToBounds(lightingCenter, sceneBoundsSize)
  applyViewMode()
  markNeedsRender()
}

/**
 * 环境贴图重建的调度入口。
 *
 * 机制（PMREM 生产、签名去重、前后沿节流、旧纹理释放）全部在引擎侧的
 * `WorldEnvironmentMapRuntime` 里；这里只负责把**当前策略**喂进去：
 * 用哪个时段预设、当前大气参数、太阳方向、是不是夜晚。
 *
 * 离散切换（时段/环境档/画质档/WILD profile）传 force = true 绕过去重与节流，
 * 避免"点了一下但画面没跟着变"。
 */
function scheduleEnvironmentRebuild(
  preset: TimePreset,
  atmosphere: WorldAtmosphereAppearance,
  force: boolean,
): void {
  environmentRuntime?.schedule(preset, atmosphere, sunDirection, timeOfDay.value === 'night', force, environmentColor('groundColor').getHex())
}

function createGroundTexture(): THREE.CanvasTexture {
  // 程序化地面纹理：低分辨率噪点色块，让纯色地面有轻微质感（草/土/石混合），
  // 128x128 + RepeatWrapping，放大后不显著，成本可忽略。
  const size = 128
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const context = canvas.getContext('2d')
  if (context) {
    const base = [0x74, 0x7b, 0x73]
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        // 确定性 hash 噪点，避免每个像素随机数开销。
        const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
        const frac = n - Math.floor(n)
        const jitter = (frac - 0.5) * 22
        const r = Math.max(0, Math.min(255, base[0] + jitter))
        const g = Math.max(0, Math.min(255, base[1] + jitter * 0.9))
        const b = Math.max(0, Math.min(255, base[2] + jitter * 0.7))
        context.fillStyle = `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`
        context.fillRect(x, y, 1, 1)
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.wrapS = THREE.RepeatWrapping
  texture.wrapT = THREE.RepeatWrapping
  texture.repeat.set(24, 24)
  return texture
}

function updateCelestialBodies(center = lightingCenter, extent = lightingExtent): void {
  if (!sunBody || !moonBody) return
  const atmosphere = deriveWorldAtmosphere(
    getWorldEnvironmentState(),
    getWorldRenderingState().weatherEnabled,
  )
  const radius = Math.max(72, extent * 5.5)
  const size = Math.max(4.2, radius * 0.055)
  sunBody.position.copy(center).addScaledVector(sunDirection, radius)
  moonBody.position.copy(center).addScaledVector(sunDirection, -radius)
  sunBody.scale.set(size * 1.62, size * 1.62, 1)
  moonBody.scale.set(size, size, 1)
  sunBody.visible = timeOfDay.value !== 'night' && !environmentRuntime?.photographicSkyReady
  moonBody.visible = timeOfDay.value === 'night'
  ;(sunBody.material as THREE.SpriteMaterial).opacity = Math.max(
    0.12,
    1 - atmosphere.cloud * 0.76 - atmosphere.rain * 0.18 - atmosphere.fog * 0.32,
  )
  ;(moonBody.material as THREE.SpriteMaterial).opacity = Math.max(
    0.2,
    0.92 - atmosphere.cloud * 0.58 - atmosphere.fog * 0.28,
  )
}


function applyGroundVisibility() {
  if (!presentationGround) return
  const presenting = viewMode.value === 'presentation'
  const scenic = environmentPresetId.value !== 'minimal'
  const effects = getActiveWorldEffects()
  presentationGround.visible = presenting || scenic || effects.puddles
}

function configureSceneFog() {
  if (!scene) return
  const atmosphere = deriveWorldAtmosphere(
    getWorldEnvironmentState(),
    getWorldRenderingState().weatherEnabled,
  )
  const presenting = viewMode.value === 'presentation'
  if (presenting || atmosphere.fog > 0.025) {
    const baseFogNear = Math.max(60, lightingExtent * 5)
    const fogNear = baseFogNear * (1 - atmosphere.fog * 0.82)
    const fogScale = worldLookRuntime.getActiveProfile().appearance?.fogScale ?? 1
    const fogFar = fogNear + Math.max(180, lightingExtent * 16)
      * fogScale
      * Math.max(0.1, 1 - atmosphere.fog * 0.84)
    const fogColor = environmentColor('fogColor')
    if (getWorldEffectUniforms().volumetricFog.value > 0.5) {
      scene.fog = new THREE.FogExp2(fogColor, Math.max(0.0008, 2.4 / Math.max(1, fogFar - fogNear)))
    } else {
      scene.fog = new THREE.Fog(fogColor, fogNear, fogFar)
    }
  } else {
    scene.fog = null
  }
}

function applyViewMode() {
  if (!scene) return
  const presenting = viewMode.value === 'presentation'
  const scenic = environmentPresetId.value !== 'minimal'
  scene.background = resolveWorldIllumination(timeOfDay.value, environmentPresetId.value).background
  if (sky) sky.visible = TIME_PRESETS[timeOfDay.value].skyVisible && !environmentRuntime?.photographicSkyReady
  environmentRuntime?.setBackgroundVisible(!(renderPanel.showEdges && !roaming.active))
  cloudLayer?.setVisible(getActiveWorldEffects().clouds)
  ensureGridVisible()
  if (shadowGround) shadowGround.visible = !scenic
  applyGroundVisibility()
  if (builtInEnvironment) builtInEnvironment.visible = scenic
  if (transformControls) transformControls.visible = !presenting && !roaming.active
  if (presenting) {
    componentTransformEnabled = false
    clearSelectionHelpers()
    clearComponentTransformControl()
  } else {
    syncSelectionHighlights()
    syncComponentTransformControl()
  }
  configureSceneFog()
  markNeedsRender()
}


function applyQualityPreset() {
  if (!renderer) return
  updateWorldRenderingState({
    surfaceQuality: qualityLevel.value,
    weatherQuality: worldLookRuntime.getActiveProfile().quality?.weatherTier || qualityLevel.value,
  })
  if (postProcessing) applyWorldRenderQuality(renderer, postProcessing, lightingRig, qualityLevel.value, timeOfDay.value, window.devicePixelRatio || 1)
  if (waterReflection) waterReflection.enabled = qualityLevel.value === 'high'
  markShadowsDirty()
  configureMaterialRendering(renderer.capabilities.getMaxAnisotropy(), refreshSurfaceAppearance)
  handleResize()
}


function updateLightingToBounds(center: THREE.Vector3, size: THREE.Vector3) {
  if (!lightingRig) return
  lightingCenter.copy(center)
  const maxDim = Math.max(size.x, size.y, size.z)
  // 场景尺度参照（内置环境 / 日月 / 天气层 / 雾）仍按模型尺寸，不随太阳角度变化。
  lightingExtent = Math.max(maxDim * 0.68, 4)

  // 阴影正交框 / 光位 / bias 的推导是纯机制，全部在引擎侧 WorldLightingRig.fitToBounds()：
  // 那一套参数互相耦合，任何别的渲染方都要拿到同一份推导，否则"同一蓝图两套光影"。
  const fit = lightingRig.fitToBounds(center, size, keyLightDirection, {
    onShadowsDirty: markShadowsDirty,
  })
  shadowExtent = fit.extent
  updateCelestialBodies(center, lightingExtent)
  weatherVisuals?.setBounds(center, lightingExtent, environmentGroundY)
  configureSceneFog()
}

function frameCameraToBounds(center: THREE.Vector3, size: THREE.Vector3) {
  if (roaming.active || flightCamera) return
  if (!camera || !controls) return
  const preset = CAMERA_PRESETS[cameraPresetId.value]
  camera.fov = preset.fov
  const tanVertical = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)
  const tanHorizontal = tanVertical * camera.aspect
  const front = buildingApproach?.outward ?? new THREE.Vector3(0, 0, 1)
  const facadeRight = new THREE.Vector3().crossVectors(camera.up, front).normalize()
  const viewDirection = facadeRight.multiplyScalar(preset.direction[0])
    .addScaledVector(front, preset.direction[2])
    .addScaledVector(camera.up, preset.direction[1]).normalize()
  const target = center.clone()
  if (cameraPresetId.value === 'human') {
    target.y = center.y - size.y / 2 + Math.min(1.7, Math.max(0.8, size.y * 0.25))
  }
  const right = new THREE.Vector3().crossVectors(camera.up, viewDirection).normalize()
  const up = new THREE.Vector3().crossVectors(viewDirection, right).normalize()
  const corner = new THREE.Vector3()
  let distance = 2
  let nearestOffset = 0
  // 八角点分别约束水平、垂直视锥；同时考虑每个点到镜头的深度。
  // 只取 max(width, depth) 会低估街角投影宽度，长底座或窄屏容易被裁切。
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
    corner.set(center.x + x * size.x / 2, center.y + y * size.y / 2, center.z + z * size.z / 2).sub(target)
    const depth = corner.dot(viewDirection)
    nearestOffset = Math.max(nearestOffset, depth)
    distance = Math.max(distance,
      depth + Math.abs(corner.dot(right)) * 1.15 / tanHorizontal,
      depth + Math.abs(corner.dot(up)) * 1.15 / tanVertical,
    )
  }
  distance = Math.max(distance, nearestOffset + 0.1)
  controls.target.copy(target)
  controls.minDistance = Math.max(0.2, distance * 0.08)
  controls.maxDistance = Math.max(50, distance * 8)
  camera.position.copy(target).addScaledVector(viewDirection, distance)
  camera.near = Math.max(0.01, Math.min(distance / 500, (distance - nearestOffset) / 2))
  camera.far = Math.max(500, distance * 20)
  camera.updateProjectionMatrix()
  controls.update()
}

function markNeedsRender() {
  needsRender = true
  scheduleRenderFrame()
}

// ── 渲染控制面板：执行端（状态在 renderPanelStore，UI 在 RenderControlPanel）──

/** 网格覆盖场景并留出边距；大场景减少细分，避免网格线数量无限增长。 */
function updateGroundGrid(width = 0, depth = 0) {
  if (!scene) return
  const gridSize = 2 ** Math.ceil(Math.log2(Math.max(16, Math.hypot(width, depth) + 4)))
  const divisions = Math.min(gridSize, 128)
  if (!gridHelper || renderPanel.sceneDimensions.gridSize !== gridSize) {
    if (gridHelper) {
      scene.remove(gridHelper)
      gridHelper.geometry.dispose()
      const materials = Array.isArray(gridHelper.material) ? gridHelper.material : [gridHelper.material]
      materials.forEach(material => material.dispose())
    }
    gridHelper = new THREE.GridHelper(gridSize, divisions, 0x444444, 0x333333)
    roundGroundGrid(gridHelper, gridSize / 2)
    gridHelper.name = 'GridHelper'
    scene.add(gridHelper)
  }
  renderPanel.sceneDimensions = { width, depth, gridSize, gridStep: gridSize / divisions }
  ensureGridVisible()
}

const STATS_PUBLISH_INTERVAL_MS = 500

/** 渲染统计节流回写面板（~2Hz）：draw calls / 三角面只在真实渲染后有意义。 */
function publishRenderStats(frameRenderer?: THREE.WebGLRenderer) {
  const now = performance.now()
  if (now - lastStatsPublishAt < STATS_PUBLISH_INTERVAL_MS) return
  lastStatsPublishAt = now
  if (frameRenderer && frameProfiler) {
    const targetPixelRatio = Math.min(window.devicePixelRatio || 1, QUALITY_PRESETS[qualityLevel.value].pixelRatio)
    const shadowTarget = directionalLight?.shadow.map
    renderPanel.performanceFrame = {
      ...frameProfiler.snapshot(frameRenderer, targetPixelRatio),
      postProcessing: postProcessing?.getPerformanceDetails() ?? null,
      shadowTarget: shadowTarget ? { width: shadowTarget.width, height: shadowTarget.height } : null,
    }
  }
  const info = renderer?.info
  const pixelRatio = renderer?.getPixelRatio() || 1
  const bufferWidth = renderer?.domElement.width ?? 0
  const bufferHeight = renderer?.domElement.height ?? 0
  renderPanel.stats = {
    fps: fps.value,
    drawCalls: info?.render.calls ?? 0,
    triangles: info?.render.triangles ?? 0,
    geometries: info?.memory.geometries ?? 0,
    textures: info?.memory.textures ?? 0,
    renderWidth: Math.round(bufferWidth / pixelRatio),
    renderHeight: Math.round(bufferHeight / pixelRatio),
    pixelRatio,
    renderSubmitMs,
    activeLights: fixtureLighting.activeCount,
    shadowLights: fixtureLighting.shadowCount,
    waterReflection: waterReflection?.active ?? false,
  }
}

/** 相邻面夹角超过该值才算"建筑线条"——圆弧与平滑曲面不生成碎线。 */
const EDGE_THRESHOLD_ANGLE_DEG = 30
const EDGE_LINE_COLOR = 0x16324a
const EDGE_LINE_OPACITY = 0.9

function clearEdges() {
  if (!edgesGroup || !scene) return
  scene.remove(edgesGroup)
  edgesGroup.traverse(node => {
    if (node instanceof THREE.LineSegments) {
      node.geometry.dispose()
    }
  })
  // 材质在 rebuildEdges 里按组共用一份，随最后一组一起释放。
  for (const child of edgesGroup.children) {
    if (child instanceof THREE.LineSegments) {
      (child.material as THREE.LineBasicMaterial).dispose()
      break
    }
  }
  edgesGroup = null
}

function rebuildEdges() {
  if (!scene || !sceneGroup) return
  clearEdges()
  scene.updateMatrixWorld(true)
  const material = new THREE.LineBasicMaterial({
    color: EDGE_LINE_COLOR,
    transparent: true,
    opacity: EDGE_LINE_OPACITY,
  })
  let lineCount = 0
  const group = new THREE.Group()
  group.name = 'building_edges'
  sceneGroup.traverse(node => {
    if (!(node instanceof THREE.Mesh) || !node.visible) return
    if (!node.geometry?.attributes?.position) return
    const edgesGeometry = new THREE.EdgesGeometry(node.geometry, EDGE_THRESHOLD_ANGLE_DEG)
    if (!edgesGeometry.attributes.position || edgesGeometry.attributes.position.count === 0) {
      edgesGeometry.dispose()
      return
    }
    const line = new THREE.LineSegments(edgesGeometry, material)
    // 线条层挂在 scene 根上（identity 父变换），直接复用源网格的世界矩阵。
    line.matrixAutoUpdate = false
    line.matrix.copy(node.matrixWorld)
    line.matrixWorldNeedsUpdate = true
    line.frustumCulled = false
    group.add(line)
    lineCount += 1
  })
  if (lineCount === 0) {
    material.dispose()
    return
  }
  scene.add(group)
  edgesGroup = group
}

/** 场景重建/开关后保持线框模式与当前网格一致。
 *
 * 线框模式（用户反馈 2026-09-29）：开启"建筑线条"时**建筑本体隐藏**，
 * 只展示线条框架——建筑变空白，EdgeGeometry 叠加层就是画面里唯一的几何。
 * sceneGroup 的可见性在这里统一管理；选中高亮与变换控制器挂在 scene 上
 * （不会被 sceneGroup 连带隐藏），所以线框模式下要显式清掉，恢复时再同步回来。
 */
function applyEdgeMode() {
  const edgesOnly = renderPanel.showEdges && !roaming.active
  if (sceneGroup) sceneGroup.visible = !edgesOnly
  //  线框模式只留建筑线条（用户反馈二轮 2026-09-29）：只藏 sceneGroup 不够——
  // 阴影承接面、展示地面、GridHelper、日月天体、云层、内置环境都挂在 scene 根上，
  // 会原样留在画面里，"建筑变空白"变成"布景比线条还抢眼"。这里统一让位。
  // 恢复不手写各对象的可见性规则，交给它们唯一的管家：
  // applyViewMode / applyGroundVisibility / ensureGridVisible /
  // updateCelestialBodies / cloudLayer.setVisible。
  if (edgesOnly) {
    environmentRuntime?.setBackgroundVisible(false)
    componentTransformEnabled = false
    if (shadowGround) shadowGround.visible = false
    if (presentationGround) presentationGround.visible = false
    if (gridHelper) gridHelper.visible = false
    if (sunBody) sunBody.visible = false
    if (moonBody) moonBody.visible = false
    cloudLayer?.setVisible(false)
    if (builtInEnvironment) builtInEnvironment.visible = false
    rebuildEdges()
    clearSelectionHelpers()
    clearComponentTransformControl()
  } else {
    clearEdges()
    applyViewMode()
    updateCelestialBodies()
    cloudLayer?.setVisible(getActiveWorldEffects().clouds)
  }
}

function resetViewToPreset() {
  finishEntrance()
  if (roaming.active || flightCamera) return
  if (hasSceneBounds) {
    frameCameraToBounds(sceneBoundsCenter, sceneBoundsSize)
    return
  }
  if (controls && camera) {
    controls.target.set(0, 1.5, 0)
    camera.position.set(12, 10, 12)
    controls.update()
    markNeedsRender()
  }
}

async function exportGlb() {
  if (!props.active || !workbenchActive || renderPanel.exportingGlb || !sceneGroup || sceneStore.isReconstructing) return
  finishEntrance()
  renderPanel.exportingGlb = true
  const name = sceneStore.document?.name || 'scene'
  try {
    const { data, simplifiedMaterials, bakedMaterials, warnings } = await exportBuildingGlb(
      sceneGroup, name, renderer ?? undefined, directionalLight ?? undefined,
    )
    const url = URL.createObjectURL(new Blob([data], { type: 'model/gltf-binary' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\.(wild|json|glb)$/i, '') + '.glb'
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    if (warnings.length) ElMessage.warning(`GLB 已导出；${warnings[0]}${warnings.length > 1 ? '，另有其他材质兼容提示' : ''}`)
    else if (simplifiedMaterials) ElMessage.warning('GLB 已导出；已保留可烘焙的表面贴图，动态水面和其他运行时效果由查看器决定')
    else ElMessage.success(bakedMaterials ? `GLB 已导出，已烘焙 ${bakedMaterials} 类材质贴图` : 'GLB 已导出')
  } catch (error) {
    console.error('[viewport] GLB 导出失败', error)
    ElMessage.error(error instanceof Error ? error.message : 'GLB 导出失败，请重试')
  } finally {
    renderPanel.exportingGlb = false
  }
}

async function takeScreenshot() {
  if (!props.active || !workbenchActive || !auth.canEdit) return
  if (!renderer || !scene || !camera) return
  const activeEnvironment = environmentRuntime
  await activeEnvironment?.waitForPhotographicSky()
  if (!props.active || !workbenchActive || !auth.canEdit || !renderer || !scene || !camera || activeEnvironment !== environmentRuntime) return
  // preserveDrawingBuffer=false：合成器当场再渲一帧，否则 toDataURL 读到空缓冲。
  renderer.info.reset()
  if (fixtureLighting.update(camera, qualityLevel.value)) renderer.shadowMap.needsUpdate = true
  waterReflection?.update(camera, true)
  postProcessing?.reflections.invalidate()
  if (postProcessing) postProcessing.render()
  else renderer.render(scene, camera)
  publishRenderStats()
  try {
    const url = renderer.domElement.toDataURL('image/png')
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `wild-viewport-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`
    anchor.click()
  } catch (error) {
    console.error('[viewport] 截图保存失败', error)
  }
}

function markShadowsDirty(avatarOnly = false) {
  if (!renderer || !directionalLight) return
  shadowRefreshPending = false
  sceneShadowsPending = false
  renderer.shadowMap.needsUpdate = true
  directionalLight.shadow.needsUpdate = true
  avatarBounds.makeEmpty()
  const avatar = characterRoaming?.avatar
  if (avatar?.visible) avatarBounds.setFromObject(avatar)
  // 人物投影只会改变其经过范围内的灯，离开灯光范围时也要清理原投影。
  const affected = avatarOnly ? avatarShadowRegion.copy(previousAvatarBounds).union(avatarBounds) : undefined
  fixtureLighting.invalidateShadows(affected)
  previousAvatarBounds.copy(avatarBounds)
  // shadowMap.needsUpdate 只在【下一次 renderer.render()】里被消费并清零（autoUpdate=false）。
  // 只置位不请求渲染会有两种失效：
  //   1) 此刻队列里没有任何待渲染帧（相机静止、无动画）→ 标记永远悬空，阴影不刷新；
  //   2) 已有帧在排队 → 该帧可能在本 tick 的几何/变换写入落地之前就被执行并清零标记，
  //      于是阴影按旧姿态烘焙，之后也不再补算。
  // 这里显式请求一次渲染：requestAnimationFrame 回调在所有同步写与微任务（Vue watcher）之后执行，
  // 保证重算阴影时场景图已是最终状态。
  refreshSurfaceAppearance()
}

function cleanup() {
  suspendViewport()
  uiStore.flightCameraActive = false
  placement.cancel()
  placementUpdate++
  placementPreview?.dispose()
  placementPreview = null
  if (planPreview) {
    planPreview.removeFromParent()
    planPreview.geometry.dispose()
    planPreview.material.dispose()
    planPreview = null
  }
  renderer?.domElement.removeEventListener('pointermove', handlePlacementPointerMove)
  renderer?.domElement.removeEventListener('pointerleave', handlePlacementPointerLeave)
  renderer?.domElement.removeEventListener('pointerdown', handlePlacementPointerDown, true)
  renderer?.domElement.removeEventListener('pointerup', handlePlacementPointerUp, true)
  controls?.removeEventListener('change', refreshPlacement)
  roaming.stop()
  stopCharacterRoaming()
  roamingCollision?.dispose()
  roamingCollision = null
  fixtureLighting.dispose()
  waterReflection?.dispose()
  staticRenderBatches.setRoot(null)
  waterReflection = null
  renderLoopActive = false
  if (animationFrameId !== null) cancelAnimationFrame(animationFrameId)
  animationFrameId = null
  if (trailingShadowDirtyTimer !== null) {
    clearTimeout(trailingShadowDirtyTimer)
    trailingShadowDirtyTimer = null
  }
  resizeObserver?.disconnect()
  resizeObserver = null
  window.removeEventListener('resize', handleResize)
  renderer?.domElement.removeEventListener('pointerdown', handlePointerDown)
  renderer?.domElement.removeEventListener('pointerup', handlePointerUp)
  renderer?.domElement.removeEventListener('pointercancel', handlePointerCancel)
  renderer?.domElement.removeEventListener('dblclick', handleDoubleClick)
  renderer?.domElement.removeEventListener('contextmenu', handleContextMenu)
  clearSelectionHelpers()
  selectionStyle?.geometry.dispose()
  selectionStyle?.glow.dispose()
  selectionStyle?.stroke.dispose()
  selectionStyle = undefined
  clearComponentTransformControl()
  clearEdges()
  if (worldRuntime) worldRuntime.dispose()
  else if (materialCache) materialCache.clear()
  if (controls) controls.removeEventListener('change', markNeedsRender)
  weatherVisuals?.dispose()
  weatherVisuals = null
  cloudLayer?.dispose()
  cloudLayer = null
  for (const body of [sunBody, moonBody]) {
    if (!body) continue
    body.removeFromParent()
    const material = body.material as THREE.SpriteMaterial
    material.map?.dispose()
    material.dispose()
  }
  sunBody = null
  moonBody = null
  sky?.geometry.dispose()
  sky?.material.dispose()
  // 环境贴图（PMREM target + 离屏环境场景 + 太阳精灵）的释放统一交给运行时。
  environmentRuntime?.dispose()
  environmentRuntime = null
  lightingRig?.dispose()
  lightingRig = null
  clearBuiltInEnvironment()
  shadowGround?.geometry.dispose()
  shadowGround?.material.dispose()
  presentationGround?.geometry.dispose()
  const groundMaterial = presentationGround?.material
  if (groundMaterial && 'map' in groundMaterial) {
    ;(groundMaterial as THREE.MeshStandardMaterial).map?.dispose()
  }
  groundMaterial?.dispose()
  // 后期合成链路（含 SSAO / Bloom / FXAA 三张 pass 与合成 RT）统一由运行时释放。
  postProcessing?.dispose()
  postProcessing = null
  configureMaterialRendering(1)
  configureElementBehaviorRendering(() => {})
  disposeKtx2Rendering()
  worldLookRuntime.setActivationContext(undefined)
  if (renderer) renderer.dispose()
  if (controls) controls.dispose()
  if (transformControls) {
    scene?.remove(transformControls)
    transformControls.dispose()
  }
}
</script>

<style scoped>
.canvas-viewport {
  width: 100%;
  height: 100%;
  position: relative;
  overflow: hidden;
}

canvas {
  width: 100%;
  height: 100%;
  display: block;
}

.viewport-overlay {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  pointer-events: none;
}

.placement-hint {
  position: absolute;
  bottom: 20px;
  left: 50%;
  transform: translateX(-50%);
  max-width: calc(100% - 32px);
  padding: 10px 16px;
  border: 1px solid var(--studio-accent-border);
  border-radius: 8px;
  background: var(--studio-surface);
  color: var(--studio-accent);
  font-size: 13px;
  text-align: center;
}

.placement-hint.busy {
  display: flex;
  align-items: center;
  gap: 8px;
  width: max-content;
  bottom: max(20px, env(safe-area-inset-bottom));
  color: var(--studio-text);
  box-shadow: var(--studio-glass-shadow);
}

.busy::before {
  content: '';
  width: 12px;
  height: 12px;
  border: 2px solid var(--studio-accent-border);
  border-top-color: var(--studio-accent);
  border-radius: 50%;
}

@media (prefers-reduced-motion: no-preference) {
  .busy::before { animation: busy-spin .9s linear infinite; }
  .reduce-motion .busy::before { animation: none; }
}
@keyframes busy-spin { to { transform: rotate(1turn); } }
@media (max-width: 760px) {
  .placement-hint.busy { bottom: calc(64px + env(safe-area-inset-bottom)); }
}

.viewport-toolbar {
  position: absolute;
  top: 12px;
  right: 12px;
  display: flex;
  align-items: center;
  gap: 6px;
  pointer-events: auto;
}

.viewport-action {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 76px;
  padding: 8px 12px;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: var(--studio-bg);
  color: var(--studio-text);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  backdrop-filter: blur(8px);
  transition: background 0.16s ease, border-color 0.16s ease, transform 0.16s ease;
}

.viewport-action:hover,
.viewport-action.active {
  background: var(--studio-surface);
  border-color: var(--studio-border);
}

.viewport-action:active {
  transform: translateY(1px);
}

/* FPS 显示已移入渲染控制面板（RenderControlPanel.vue） */

.viewport-action:focus-visible {
  outline: 2px solid var(--studio-accent-border);
  outline-offset: 2px;
}

@media (max-width: 760px) {
  .viewport-toolbar {
    align-items: flex-end;
    flex-direction: column;
  }

  .viewport-action {
    min-width: 70px;
    padding: 7px 9px;
    font-size: 12px;
  }
}

</style>

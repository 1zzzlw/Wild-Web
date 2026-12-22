/**
 * 后期合成运行时：SSAO / 带降噪的 GTAO、Bloom、输出色彩与抗锯齿。
 *
 * AO 补充柱脚、檐下等接触区域的遮蔽，不能替代实体几何、投影和真实间接光。
 * 它原先只活在 `CanvasViewport.vue`，于是别的渲染方（`lantu/viewer`、离线出图）
 * 要么完全没有接触阴影，要么自己写一套 —— 两条链路的观感差异就不再代表引擎能力。
 */

import * as THREE from 'three'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { SSAOPass } from 'three/examples/jsm/postprocessing/SSAOPass.js'
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js'
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js'
import { WorldVisibilityRuntime } from './visibilityRuntime'
import { createWorldOutputPass } from './worldOutputPass'
import { PlanarReflectionRuntime } from './planarReflectionRuntime'

/** SSAO 内部 RT 的分辨率比例。0.5 ⇒ normal/ssao/blur 三个 RT 的面积降到 1/4。 */
const SSAO_RESOLUTION_SCALE = 0.5

/** RenderPass 写 readBuffer。每帧固定几何目标，避免开关 AO、FXAA 后两张缓冲互换职责。 */
class WorldComposer extends EffectComposer {
  override render(deltaTime?: number): void {
    this.readBuffer = this.renderTarget1
    this.writeBuffer = this.renderTarget2
    super.render(deltaTime)
  }
}

function transparentOccluder(material: THREE.Material): boolean {
  return material.transparent || (material instanceof THREE.MeshPhysicalMaterial && material.transmission > 0)
}

export interface SsaoKernelOptions {
  kernelRadius?: number
  minDistance?: number
  maxDistance?: number
}

export interface WorldPostProcessingOptions extends SsaoKernelOptions {
  /** 合成 RT 的 MSAA 采样数。WebGL1 会自动回落到 0，只剩 FXAA。 */
  msaaSamples?: number
}

/**
 * 后期合成骨架。
 *
 * 刻意把 SSAO 与 Bloom 做成"默认关、由调用方按画质档开"——引擎不猜画质。
 */
export class WorldPostProcessingRuntime {
  readonly composer: EffectComposer
  readonly ssao: SSAOPass
  readonly bloom: UnrealBloomPass
  readonly fxaa: ShaderPass
  readonly visibility = new WorldVisibilityRuntime()
  readonly output = createWorldOutputPass()
  readonly reflections: PlanarReflectionRuntime
  private readonly renderer: THREE.WebGLRenderer
  private pixelRatio: number
  private appliedMsaaSamples = -1
  private gtao: GTAOPass | null = null

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    options: WorldPostProcessingOptions = {},
  ) {
    this.renderer = renderer
    this.reflections = new PlanarReflectionRuntime(renderer, scene)
    this.pixelRatio = renderer.getPixelRatio()
    this.composer = new WorldComposer(renderer)
    // 第二张缓冲只画全屏三角形，几何深度和边缘采样已在第一张缓冲完成。
    this.composer.renderTarget2.depthBuffer = false
    this.composer.addPass(new RenderPass(scene, camera))

    // SSAO 的采样半径是世界单位，调整缓冲分辨率不改变接触阴影的物理范围。
    this.ssao = new SSAOPass(scene, camera)
    this.ssao.kernelRadius = options.kernelRadius ?? 0.42
    this.scaleSsao(this.ssao)
    this.configureOcclusion(this.ssao, options)
    this.composer.addPass(this.ssao)

    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.2, 0.35, 1.05)
    for (const target of [this.bloom.renderTargetBright, ...this.bloom.renderTargetsHorizontal, ...this.bloom.renderTargetsVertical]) {
      target.depthBuffer = false
    }
    this.composer.addPass(this.bloom)
    this.composer.addPass(this.output)

    this.fxaa = new ShaderPass(FXAAShader)
    this.composer.addPass(this.fxaa)
    this.updateFxaaResolution()

    this.setMsaaSamples(options.msaaSamples ?? 4)
  }

  /** 尺寸变化：合成器 + FXAA resolution uniform（按设备像素比换算）。 */
  setSize(width: number, height: number): void {
    this.composer.setSize(width, height)
    this.updateFxaaResolution()
  }

  setPixelRatio(pixelRatio: number): void {
    if (pixelRatio === this.pixelRatio) return
    this.pixelRatio = pixelRatio
    this.composer.setPixelRatio(pixelRatio)
    this.updateFxaaResolution()
  }

  private updateFxaaResolution(): void {
    const { width, height } = this.composer.renderTarget1
    this.fxaa.material.uniforms.resolution.value.set(1 / Math.max(width, 1), 1 / Math.max(height, 1))
  }

  /** 仅主场景需要 MSAA。更改采样数后释放旧帧缓冲，WebGL1 保留 FXAA。 */
  setMsaaSamples(samples: number): void {
    const next = this.renderer.capabilities.isWebGL2 ? samples : 0
    // MSAA 已在几何边缘采样，再叠 FXAA 会柔化窗框、文字和天空细节。
    this.fxaa.enabled = next === 0
    if (next === this.appliedMsaaSamples) return
    const target = this.composer.renderTarget1
    target.samples = next
    target.dispose()
    this.appliedMsaaSamples = next
  }

  setSsaoEnabled(enabled: boolean): void {
    this.setAmbientOcclusion(enabled ? 'ssao' : 'off')
  }

  /** 精细档用带深度/法线引导降噪的 GTAO；低档不分配这组缓冲。 */
  setAmbientOcclusion(mode: 'off' | 'ssao' | 'gtao'): void {
    this.ssao.enabled = mode === 'ssao'
    if (mode === 'gtao' && !this.gtao) {
      const pass = new GTAOPass(this.ssao.scene, this.ssao.camera)
      pass.updateGtaoMaterial({ radius: 0.36, thickness: 0.11, distanceFallOff: 1, samples: 24, screenSpaceRadius: false })
      pass.updatePdMaterial({ radius: 3, depthPhi: 2, normalPhi: 5 })
      pass.blendIntensity = 0.8
      this.configureOcclusion(pass)
      const setSize = pass.setSize.bind(pass)
      pass.setSize = (width, height) => {
        // 精细档优先保留窗框、栏杆等细小接缝。超过 1080p 后逐步回到原来的 75% 比例。
        const scale = THREE.MathUtils.clamp(Math.sqrt((1920 * 1080) / Math.max(1, width * height)), 0.75, 1)
        setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
      }
      this.gtao = pass
      this.composer.insertPass(pass, 2)
    }
    if (this.gtao) this.gtao.enabled = mode === 'gtao'
  }

  setBloomEnabled(enabled: boolean): void {
    this.bloom.enabled = enabled
  }

  setFxaaEnabled(enabled: boolean): void {
    this.fxaa.enabled = enabled
  }

  /** 提前并行提交新材质。预编译必须匹配主场景的灯光和离屏色彩空间。 */
  prepareMaterials(): void {
    const renderer = this.renderer
    if (!renderer.extensions.has('KHR_parallel_shader_compile')) return
    const previous = renderer.getRenderTarget()
    try {
      renderer.setRenderTarget(this.composer.renderTarget1)
      renderer.compile(this.ssao.scene, this.ssao.camera)
    } finally {
      renderer.setRenderTarget(previous)
    }
  }

  /** 在视口帧循环内只检查仍存活的程序。切换蓝图或卸载后不再轮询已释放的材质。 */
  get compiling(): boolean {
    const gl = this.renderer.getContext()
    const extension = gl.getExtension('KHR_parallel_shader_compile')
    return !!extension && !!this.renderer.info.programs?.some(program =>
      gl.getProgramParameter(program.program, extension.COMPLETION_STATUS_KHR) === false)
  }

  getPerformanceDetails() {
    const { width, height, samples } = this.composer.renderTarget1
    const enabledPasses = this.composer.passes.filter(pass => pass.enabled).map(pass => {
      if (pass === this.gtao) return 'GTAO'
      if (pass === this.ssao) return 'SSAO'
      if (pass === this.bloom) return 'Bloom'
      if (pass === this.fxaa) return 'FXAA'
      if (pass === this.output) return '色彩输出'
      return pass instanceof RenderPass ? '场景' : pass.constructor.name
    })
    const aoTarget = this.gtao?.enabled ? this.gtao.gtaoRenderTarget
      : this.ssao.enabled ? this.ssao.normalRenderTarget : null
    return {
      target: { width, height, samples },
      enabledPasses,
      aoTarget: aoTarget ? { width: aoTarget.width, height: aoTarget.height } : null,
    }
  }

  render(): void {
    const { scene, camera } = this.ssao
    this.visibility.render(this.renderer, scene, camera, () => this.composer.render(),
      this.reflections.hasSurfaces ? occluded => this.reflections.update(camera, occluded) : undefined)
  }

  dispose(): void {
    this.reflections.dispose()
    // r160 的 SSAOPass.dispose 遗漏采样材质和噪声纹理。
    this.ssao.ssaoMaterial.dispose()
    this.ssao.noiseTexture.dispose()
    this.ssao.dispose()
    if (this.gtao) {
      // r160 的 dispose 遗漏这两个材质和自建 depthTexture。
      this.gtao.gtaoMaterial.dispose()
      this.gtao.blendMaterial.dispose()
      this.gtao.depthTexture.dispose()
      this.gtao.dispose()
    }
    this.bloom.dispose()
    this.output.dispose()
    this.fxaa.dispose()
    this.composer.dispose()
  }

  /**
   * 让 SSAO 真正跑在半分辨率上。
   *
   * 两个坑：
   *   1) `SSAOPass(scene, camera, width, height)` 的 width/height 是【目标像素尺寸】而非比例，
   *      默认 512；传 0.5 只会把初始 RT 建成 1×1，语义上并不是"半分辨率"。
   *   2) `SSAOPass.setSize()`（three r160 `examples/jsm/postprocessing/SSAOPass.js`）会把
   *      ssao/normal/blur 三个 RT 直接设为传入尺寸，内部【没有任何缩放系数】；
   *      而 `EffectComposer.setSize()` 会按 `width * pixelRatio` 逐个 pass 下发
   *      ⇒ 构造函数里的 0.5 会被全量覆盖，SSAO 实际一直跑全分辨率。
   * 所以只能在入口处包装 setSize —— 好在它内部会一并同步 resolution uniform 与投影矩阵 uniform，
   * 缩放入参即自洽。
   *
   * 为什么缩小是安全的：r160 的 `SSAOPass.OUTPUT.Default` 以合成器的 `readBuffer.texture`
   * （全分辨率）作为底图，只用 blurRenderTarget 走 CustomBlending 叠加 AO 项，
   * 因此缩小内部 RT 不会降低底图清晰度，只会让 AO 项被线性上采样 —— 这本就是 AO 的常规做法。
   */
  private scaleSsao(pass: SSAOPass): void {
    const baseSetSize = pass.setSize.bind(pass)
    pass.setSize = (width: number, height: number) =>
      baseSetSize(
        Math.max(1, Math.round(width * SSAO_RESOLUTION_SCALE)),
        Math.max(1, Math.round(height * SSAO_RESOLUTION_SCALE)),
      )
  }

  private configureOcclusion(pass: SSAOPass | GTAOPass, options: SsaoKernelOptions = {}): void {
    // 法线目标保留深度，遮蔽与降噪均为全屏采样。
    const targets = pass instanceof SSAOPass
      ? [pass.ssaoRenderTarget, pass.blurRenderTarget]
      : [pass.gtaoRenderTarget, pass.pdRenderTarget]
    for (const target of targets) target.depthBuffer = false

    // 复用 r160 两种 AO 的可见性钩子，只记录本次隐藏的对象，跳过已隐藏的整棵子树。
    const hidden: THREE.Object3D[] = []
    const hideOccluders = (object: THREE.Object3D) => {
      if (object instanceof THREE.Mesh) {
        const material = object.material
        if (!object.userData.planarReflectionOverlay
          && !(Array.isArray(material) ? material.every(transparentOccluder) : transparentOccluder(material))) return
      } else if (!(object instanceof THREE.Line || object instanceof THREE.Points)) return
      hidden.push(object)
      object.visible = false
    }
    const restoreVisibility = () => {
      for (const object of hidden) object.visible = true
      hidden.length = 0
    }
    Object.assign(pass, {
      overrideVisibility: () => pass.scene.traverseVisible(hideOccluders),
      restoreVisibility,
    })
    const render = pass.render.bind(pass)
    pass.render = (...args) => {
      // r160 的 SSAO 只在构造或 resize 时拷贝投影。取景、漫游和切换机位也会改变它。
      const camera = pass.camera
      if (pass instanceof SSAOPass && camera instanceof THREE.PerspectiveCamera) {
        // r160 的深度差已按远近裁面归一化。默认只计入 1–65 cm 的遮蔽，显式参数保持原单位。
        const depthRange = Math.max(1e-6, camera.far - camera.near)
        pass.minDistance = options.minDistance ?? 0.01 / depthRange
        pass.maxDistance = options.maxDistance ?? 0.65 / depthRange
        const uniforms = pass.ssaoMaterial.uniforms
        uniforms.cameraProjectionMatrix.value.copy(camera.projectionMatrix)
        uniforms.cameraInverseProjectionMatrix.value.copy(camera.projectionMatrixInverse)
        for (const material of [pass.ssaoMaterial, pass.depthRenderMaterial]) {
          material.uniforms.cameraNear.value = camera.near
          material.uniforms.cameraFar.value = camera.far
        }
      }
      try { render(...args) } finally { if (hidden.length) restoreVisibility() }
    }
  }
}

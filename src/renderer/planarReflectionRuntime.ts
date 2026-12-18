import * as THREE from 'three'
import { Reflector } from 'three/examples/jsm/objects/Reflector.js'
import type { QualityLevel } from './defaultWorldLook'
import { getWaterReflectionUniforms, WATER_REFLECTION_HEIGHT_TOLERANCE } from './waterSurfaceMaterial'

const shader = {
  name: 'WildPlanarReflection',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null } },
  vertexShader: `
    uniform mat4 textureMatrix;
    varying vec4 mirrorUV;
    #include <clipping_planes_pars_vertex>
    void main() {
      vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
      mirrorUV = textureMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mvPosition;
      #include <clipping_planes_vertex>
    }`,
  fragmentShader: `
    uniform vec3 color;
    uniform sampler2D tDiffuse;
    varying vec4 mirrorUV;
    #include <clipping_planes_pars_fragment>
    void main() {
      #include <clipping_planes_fragment>
      vec3 reflected = texture2DProj(tDiffuse, mirrorUV).rgb;
      gl_FragColor = vec4(reflected * color, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
}

const tiers = {
  low: { count: 2, resolution: 320, scale: .35 },
  medium: { count: 3, resolution: 720, scale: .65 },
  high: { count: 4, resolution: 1280, scale: .9 },
} satisfies Record<QualityLevel, { count: number; resolution: number; scale: number }>

type Mirror = {
  mesh: THREE.Mesh
  geometry: THREE.BufferGeometry
  sourceGeometry: THREE.BufferGeometry
  material: THREE.MeshStandardMaterial
  localMatrix: THREE.Matrix4
  capturedMatrix: THREE.Matrix4
  capture?: { reflector: Reflector; render: THREE.Mesh['onBeforeRender'] }
  rendered: boolean
}

/** 只为当前镜头里占据较大面积的镜面分配反射贴图，静止时复用。 */
export class PlanarReflectionRuntime {
  private readonly mirrors = new Map<THREE.Mesh, Mirror>()
  private readonly cameraMatrix = new THREE.Matrix4()
  private readonly cameraProjection = new THREE.Matrix4()
  private readonly viewProjection = new THREE.Matrix4()
  private readonly frustum = new THREE.Frustum()
  private readonly bufferSize = new THREE.Vector2()
  private readonly eye = new THREE.Vector3()
  private readonly toEye = new THREE.Vector3()
  private readonly origin = new THREE.Vector3()
  private readonly normal = new THREE.Vector3()
  private readonly normalMatrix = new THREE.Matrix3()
  private readonly worldMatrix = new THREE.Matrix4()
  private readonly captureCamera = new THREE.PerspectiveCamera()
  private readonly faceProjection = new THREE.Matrix4()
  private readonly corner = new THREE.Vector4()
  private dirty = true
  private quality: QualityLevel = 'medium'
  private readonly renderer: THREE.WebGLRenderer
  private readonly scene: THREE.Scene
  captureCount = 0

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
    this.renderer = renderer
    this.scene = scene
  }

  setRoot(root: THREE.Object3D | null): void {
    const retained = new Set<THREE.Mesh>()
    root?.traverse(object => {
      if (!(object instanceof THREE.Mesh) || object instanceof THREE.InstancedMesh || !(object.material instanceof THREE.MeshStandardMaterial)) return
      const axis = object.material.userData.planarReflection
      if (axis !== 'front' && axis !== 'top') return
      const previous = this.mirrors.get(object)
      if (previous && previous.sourceGeometry === object.geometry && previous.material === object.material) {
        retained.add(object)
        return
      }
      if (previous) this.disposeMirror(previous)
      this.mirrors.delete(object)
      const face = planarFace(object.geometry, axis)
      if (!face) return
      this.mirrors.set(object, { ...face, mesh: object, sourceGeometry: object.geometry, material: object.material,
        capturedMatrix: new THREE.Matrix4(), rendered: false })
      retained.add(object)
    })
    for (const [mesh, mirror] of this.mirrors) if (!retained.has(mesh)) {
      this.disposeMirror(mirror)
      this.mirrors.delete(mesh)
    }
    this.invalidate()
  }

  setQuality(quality: QualityLevel): void { this.quality = quality }
  invalidate(): void { this.dirty = true }
  get hasSurfaces(): boolean { return this.mirrors.size > 0 }

  update(camera: THREE.Camera, occluded: readonly THREE.Mesh[] = []): void {
    if (!this.mirrors.size) return
    const candidates: Array<{ mirror: Mirror; size: number }> = []
    const canReflect = camera instanceof THREE.PerspectiveCamera && !this.renderer.xr.isPresenting
    if (canReflect) {
      camera.updateWorldMatrix(true, false)
      this.eye.setFromMatrixPosition(camera.matrixWorld)
      this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      this.frustum.setFromProjectionMatrix(this.viewProjection)
      for (const mirror of this.mirrors.values()) {
        if (occluded.includes(mirror.mesh) || !visibleInScene(mirror.mesh, this.scene) || !mirror.mesh.layers.test(camera.layers)) continue
        mirror.mesh.updateWorldMatrix(true, false)
        if (!this.frustum.intersectsObject(mirror.mesh)) continue
        this.worldMatrix.multiplyMatrices(mirror.mesh.matrixWorld, mirror.localMatrix)
        this.origin.setFromMatrixPosition(this.worldMatrix)
        this.normal.set(0, 0, 1).applyNormalMatrix(this.normalMatrix.getNormalMatrix(this.worldMatrix))
        if (mirror.material.userData.wildWaterSurface && this.normal.y > 1 - 1e-6) {
          const water = getWaterReflectionUniforms(mirror.material)
          // 保留水面尚未捕获、低画质或其他水位的通用反射。
          if (water.strength.value > 0 && water.map.value
            && Math.abs(this.origin.y - water.height.value) < WATER_REFLECTION_HEIGHT_TOLERANCE) continue
        }
        const facing = this.normal.dot(this.toEye.subVectors(this.eye, this.origin))
        if (facing <= .001) continue
        const radius = mirror.geometry.boundingSphere!.radius * this.worldMatrix.getMaxScaleOnAxis()
        const distance = Math.max(.1, this.eye.distanceTo(this.origin))
        candidates.push({ mirror, size: radius * radius * facing / (distance ** 3) })
      }
    }
    const tier = tiers[this.quality]
    candidates.sort((a, b) => b.size - a.size)
    const active = new Set(candidates.slice(0, tier.count).map(entry => entry.mirror))
    for (const mirror of this.mirrors.values()) {
      if (!active.has(mirror)) this.releaseCapture(mirror)
      else if (mirror.capture) mirror.capture.reflector.visible = false
    }
    if (!active.size) return

    const { renderer, scene } = this
    renderer.getDrawingBufferSize(this.bufferSize)
    const factor = Math.min(tier.scale, tier.resolution / Math.max(this.bufferSize.x, this.bufferSize.y, 1))
    const width = Math.max(1, Math.round(this.bufferSize.x * factor))
    const height = Math.max(1, Math.round(this.bufferSize.y * factor))
    const viewChanged = !this.cameraMatrix.equals(camera.matrixWorld) || !this.cameraProjection.equals(camera.projectionMatrix)
    const sceneChanged = this.dirty || renderer.shadowMap.needsUpdate
    const helpers = scene.children.filter(object => object.visible && (object instanceof THREE.Line || object.type === 'TransformControls' || object.name === 'SelectionEdges'))
    for (const helper of helpers) helper.visible = false
    try {
      for (const mirror of active) {
        const capture = mirror.capture ??= this.createCapture(mirror, width, height)
        const { reflector } = capture
        reflector.matrix.multiplyMatrices(mirror.mesh.matrixWorld, mirror.localMatrix)
        reflector.layers.mask = mirror.mesh.layers.mask
        reflector.updateMatrixWorld(true)
        const target = reflector.getRenderTarget()
        const view = this.captureView(camera, reflector, width, height)
        const resize = target.width !== view.width || target.height !== view.height
        if (resize) target.setSize(view.width, view.height)
        if (!mirror.rendered || sceneChanged || viewChanged || resize || !mirror.capturedMatrix.equals(reflector.matrixWorld)) {
          reflector.camera.layers.mask = camera.layers.mask
          // 自身镜片位于裁剪面上，从反射视点可见的背面会在浮点误差下遮挡捕获。
          mirror.mesh.visible = false
          const shadowMap = renderer.shadowMap
          const renderShadows = shadowMap.render
          if (shadowMap.needsUpdate) {
            // 此时颜色绘制列表已建立。阴影仍使用完整场景，保留镜片投影。
            shadowMap.render = (...args) => {
              mirror.mesh.visible = true
              try { renderShadows.apply(shadowMap, args) }
              finally { mirror.mesh.visible = false }
            }
          }
          try {
            capture.render.call(reflector, renderer, scene, view.camera, reflector.geometry, reflector.material as THREE.ShaderMaterial, null as unknown as THREE.Group)
          } finally {
            shadowMap.render = renderShadows
            mirror.mesh.visible = true
          }
          reflector.visible = false
          mirror.capturedMatrix.copy(reflector.matrixWorld)
          mirror.rendered = true
          this.captureCount++
        }
      }
    } finally {
      for (const helper of helpers) helper.visible = true
      for (const mirror of active) if (mirror.capture) mirror.capture.reflector.visible = mirror.rendered
    }
    this.cameraMatrix.copy(camera.matrixWorld)
    this.cameraProjection.copy(camera.projectionMatrix)
    this.dirty = false
  }

  // Reflector 将相机的上方向和视线一起镜像，镜面上的点只有投影的 X 轴翻转。
  // 对齐原贴图的像素网格，裁去镜框以外的视锥，不降低镜内采样密度。
  private captureView(camera: THREE.Camera, reflector: Reflector, width: number, height: number) {
    const projection = camera.projectionMatrix.elements
    const full = { camera, width, height }
    if (!(camera instanceof THREE.PerspectiveCamera) || projection[8] || projection[9] || 'viewport' in camera) return full
    const { min, max } = reflector.geometry.boundingBox!
    this.faceProjection.multiplyMatrices(this.viewProjection, reflector.matrixWorld)
    let left = width, right = 0, bottom = height, top = 0
    for (let i = 0; i < 4; i++) {
      const p = this.corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, 0, 1).applyMatrix4(this.faceProjection)
      if (p.w <= 0 || p.z <= -p.w) return full
      const x = (1 - p.x / p.w) * width / 2, y = (1 + p.y / p.w) * height / 2
      left = Math.min(left, x)
      right = Math.max(right, x)
      bottom = Math.min(bottom, y)
      top = Math.max(top, y)
    }
    // 留足边缘滤波余量，并按档位复用帧缓冲，避免每转一度就重新分配。
    const w = Math.min(width, Math.max(64, 2 ** Math.ceil(Math.log2(right - left + 8))))
    const h = Math.min(height, Math.max(64, 2 ** Math.ceil(Math.log2(top - bottom + 8))))
    if (w === width && h === height) return full
    const x = Math.max(0, Math.min(width - w, Math.floor((left + right - w) / 2)))
    const y = Math.max(0, Math.min(height - h, Math.floor((bottom + top - h) / 2)))
    const view = this.captureCamera
    view.matrixWorld.copy(camera.matrixWorld)
    view.far = camera.far
    const e = view.projectionMatrix.copy(camera.projectionMatrix).elements
    e[0] *= width / w
    e[5] *= height / h
    e[8] = (2 * x + w - width) / w
    e[9] = (2 * y + h - height) / h
    return { camera: view, width: w, height: h }
  }

  private createCapture(mirror: Mirror, width: number, height: number): NonNullable<Mirror['capture']> {
    const reflector = new Reflector(mirror.geometry, { shader, textureWidth: width, textureHeight: height, clipBias: .0003, multisample: 0 })
    const material = reflector.material as THREE.ShaderMaterial
    material.uniforms.color!.value.copy(mirror.material.color)
    material.clipping = true
    material.polygonOffset = true
    material.polygonOffsetFactor = -1
    material.polygonOffsetUnits = -1
    reflector.userData.planarReflectionOverlay = true
    reflector.matrixAutoUpdate = false
    reflector.visible = false
    reflector.raycast = () => {}
    const render = reflector.onBeforeRender
    reflector.onBeforeRender = () => {}
    this.scene.add(reflector)
    return { reflector, render }
  }

  private releaseCapture(mirror: Mirror): void {
    mirror.capture?.reflector.removeFromParent()
    mirror.capture?.reflector.dispose()
    mirror.capture = undefined
    mirror.rendered = false
  }

  private disposeMirror(mirror: Mirror): void {
    this.releaseCapture(mirror)
    mirror.geometry.dispose()
  }

  dispose(): void { this.setRoot(null) }
}

function visibleInScene(mesh: THREE.Object3D, scene: THREE.Scene): boolean {
  for (let object: THREE.Object3D | null = mesh; object; object = object.parent) {
    if (!object.visible) return false
    if (object === scene) return true
  }
  return false
}

function planarFace(source: THREE.BufferGeometry, axis: 'top' | 'front') {
  const position = source.getAttribute('position')
  if (!position) return
  if (!source.boundingBox) source.computeBoundingBox()
  const top = axis === 'top'
  const boundary = top ? source.boundingBox!.max.y : source.boundingBox!.max.z
  const epsilon = Math.max(1e-6, source.boundingBox!.getSize(new THREE.Vector3()).length() * 1e-6)
  const indices = source.index
  const points = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
  const edgeA = new THREE.Vector3(), edgeB = new THREE.Vector3()
  const vertices: number[] = []
  for (let i = 0, end = indices?.count ?? position.count; i + 2 < end; i += 3) {
    for (let j = 0; j < 3; j++) points[j]!.fromBufferAttribute(position, indices ? indices.getX(i + j) : i + j)
    if (points.some(point => Math.abs((top ? point.y : point.z) - boundary) > epsilon)) continue
    const normal = edgeA.subVectors(points[1]!, points[0]!).cross(edgeB.subVectors(points[2]!, points[0]!))
    if ((top ? normal.y : normal.z) <= 0) continue
    for (const point of points) vertices.push(point.x, top ? -point.z : point.y, 0)
  }
  if (!vertices.length) return
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  const localMatrix = new THREE.Matrix4().makeRotationX(top ? -Math.PI / 2 : 0)
  localMatrix.setPosition(0, top ? boundary : 0, top ? 0 : boundary)
  return { geometry, localMatrix }
}

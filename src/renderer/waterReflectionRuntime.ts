import * as THREE from 'three'
import { Reflector } from 'three/examples/jsm/objects/Reflector.js'
import { getWaterReflectionUniforms } from './waterSurfaceMaterial'

interface SurfaceVisibility {
  query: WebGLQuery | null
  issuedAt: number
  resultAt: number
  visible: boolean
  before: THREE.Mesh['onBeforeRender']
  after: THREE.Mesh['onAfterRender']
}

/** 一次捕获主水位的真实场景反射；PBR 仍负责透射/吸收，其他水位保留 IBL。 */
export class WaterReflectionRuntime {
  private reflector: Reflector | null = null
  private surfaces: THREE.Mesh[] = []
  private materials = new Set<THREE.Material>()
  private worldBox = new THREE.Box3()
  private instanceWorld = new THREE.Matrix4()
  private inverse = new THREE.Matrix4()
  private reflectionMatrix = new THREE.Matrix4()
  private frameSize = new THREE.Vector2()
  private projection = new THREE.Matrix4()
  private frustum = new THREE.Frustum()
  private cameraMatrix = new THREE.Matrix4()
  private cameraProjection = new THREE.Matrix4()
  private up = new THREE.Vector3()
  private cameraPosition = new THREE.Vector3()
  private readonly waterTriangles = new WeakMap<THREE.BufferGeometry, THREE.Vector3[]>()
  private readonly polygonA = Array.from({ length: 10 }, () => new THREE.Vector3())
  private readonly polygonB = Array.from({ length: 10 }, () => new THREE.Vector3())
  private readonly queries = new Map<THREE.Mesh, SurfaceVisibility>()
  private readonly visibilityMatrix = new THREE.Matrix4()
  private readonly visibilityProjection = new THREE.Matrix4()
  private visibilityCamera: THREE.Camera | null = null
  private activeQuery: SurfaceVisibility | null = null
  private visibilityRevision = 0
  private dirty = true
  private lastCapture = -Infinity
  private capturedHeight = NaN
  captureCount = 0
  enabled = false
  active = false
  private renderer: THREE.WebGLRenderer
  private scene: THREE.Scene

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene) { this.renderer = renderer; this.scene = scene }

  setRoot(root: THREE.Object3D | null): void {
    const gl = this.webgl2()
    for (const [mesh, entry] of this.queries) {
      if (entry.query) gl?.deleteQuery(entry.query)
      mesh.onBeforeRender = entry.before
      mesh.onAfterRender = entry.after
      delete mesh.userData.waterVisibilityQuery
    }
    this.queries.clear()
    this.invalidate()
    this.lastCapture = -Infinity
    for (const material of this.materials) {
      const uniforms = getWaterReflectionUniforms(material)
      uniforms.strength.value = 0
      uniforms.map.value = null
    }
    this.materials.clear()
    this.surfaces = []
    root?.traverse(object => {
      if (!(object instanceof THREE.Mesh)) return
      const materials = Array.isArray(object.material) ? object.material : [object.material]
      if (materials.some(material => material.userData.wildWaterSurface)) {
        this.surfaces.push(object)
        materials.filter(material => material.userData.wildWaterSurface).forEach(material => this.materials.add(material))
        if (gl && materials.length === 1 && materials[0] instanceof THREE.MeshPhysicalMaterial && materials[0].transmission > 0) {
          this.trackVisibility(object, gl)
        }
      }
    })
    if (!this.surfaces.length) this.releaseTarget()
  }

  invalidate(): void { this.dirty = true; this.visibilityRevision++ }

  private webgl2(): WebGL2RenderingContext | null {
    return this.renderer.capabilities.isWebGL2 ? this.renderer.getContext() as WebGL2RenderingContext : null
  }

  private trackVisibility(mesh: THREE.Mesh, gl: WebGL2RenderingContext): void {
    const entry: SurfaceVisibility = { query: null, issuedAt: -1, resultAt: -1, visible: true,
      before: mesh.onBeforeRender, after: mesh.onAfterRender }
    this.queries.set(mesh, entry)
    mesh.userData.waterVisibilityQuery = true
    mesh.onBeforeRender = (...args) => {
      entry.before.apply(mesh, args)
      if (args[2] !== this.visibilityCamera || !(args[4] as THREE.MeshPhysicalMaterial).transmission
        || !args[4].userData.wildWaterSurface || this.activeQuery || entry.issuedAt === this.visibilityRevision) return
      if (entry.issuedAt > entry.resultAt) return
      entry.query ??= gl.createQuery()
      if (!entry.query) return
      gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, entry.query)
      entry.issuedAt = this.visibilityRevision
      this.activeQuery = entry
    }
    mesh.onAfterRender = (...args) => {
      if (this.activeQuery === entry) this.endVisibilityDraw(false)
      entry.after.apply(mesh, args)
    }
  }

  beginVisibilityDraw(camera: THREE.Camera): void { this.visibilityCamera = camera }

  endVisibilityDraw(clearCamera = true): void {
    if (this.activeQuery) {
      const gl = this.webgl2()
      if (gl) gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE)
      this.activeQuery = null
    }
    if (clearCamera) this.visibilityCamera = null
  }

  hasVisibleSurface(camera: THREE.Camera): boolean { return this.getVisibleWaterLevel(camera) !== null }

  getVisibleWaterLevel(camera: THREE.Camera): number | null {
    if (!this.surfaces.length) return null
    camera.updateMatrixWorld()
    if (!this.visibilityMatrix.equals(camera.matrixWorld) || !this.visibilityProjection.equals(camera.projectionMatrix)) {
      this.visibilityMatrix.copy(camera.matrixWorld)
      this.visibilityProjection.copy(camera.projectionMatrix)
      this.visibilityRevision++
    }
    const gl = this.webgl2()
    this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.projection)
    let largestArea = 0, height = 0
    for (const mesh of this.surfaces) {
      const entry = this.queries.get(mesh)
      if (gl && entry?.query && entry.issuedAt > entry.resultAt && gl.getQueryParameter(entry.query, gl.QUERY_RESULT_AVAILABLE)) {
        entry.visible = Boolean(gl.getQueryParameter(entry.query, gl.QUERY_RESULT))
        entry.resultAt = entry.issuedAt
      }
      if (entry && entry.resultAt === this.visibilityRevision && !entry.visible) continue
      let visible = true
      for (let object: THREE.Object3D | null = mesh; object; object = object.parent) if (!object.visible) { visible = false; break }
      if (!visible) continue
      mesh.updateWorldMatrix(true, false)
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
      const count = mesh instanceof THREE.InstancedMesh ? mesh.count : 1
      for (let index = 0; index < count; index++) {
        let matrix = mesh.matrixWorld
        if (mesh instanceof THREE.InstancedMesh) {
          mesh.getMatrixAt(index, this.instanceWorld)
          matrix = this.instanceWorld.premultiply(mesh.matrixWorld)
        }
        if (this.up.set(0, 1, 0).transformDirection(matrix).y < 0.999) continue
        this.worldBox.copy(mesh.geometry.boundingBox!).applyMatrix4(matrix)
        if (!this.frustum.intersectsBox(this.worldBox)) continue
        const area = (this.worldBox.max.x - this.worldBox.min.x) * (this.worldBox.max.z - this.worldBox.min.z)
        // 长条或凹形水域的大包围盒可能覆盖整个建筑群。只对这种大面做真实三角面裁剪。
        if (area > 4096 && !this.intersectsWaterGeometry(mesh.geometry, matrix)) continue
        if (area > largestArea) { largestArea = area; height = this.worldBox.max.y }
      }
    }
    return largestArea ? height : null
  }

  private intersectsWaterGeometry(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4): boolean {
    const position = geometry.getAttribute('position'), index = geometry.getIndex()
    const count = index?.count ?? position?.count ?? 0
    if (!position || !count || count > 12000) return true
    let triangles = this.waterTriangles.get(geometry)
    if (!triangles) {
      triangles = Array.from({ length: count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i) : i))
      this.waterTriangles.set(geometry, triangles)
    }
    for (let i = 0; i + 2 < triangles.length; i += 3) {
      let input = this.polygonA, output = this.polygonB, length = 3
      for (let j = 0; j < 3; j++) input[j].copy(triangles[i + j]).applyMatrix4(matrix)
      for (const plane of this.frustum.planes) {
        let next = 0, previous = input[length - 1]
        let previousDistance = plane.distanceToPoint(previous)
        for (let j = 0; j < length; j++) {
          const point = input[j], distance = plane.distanceToPoint(point)
          if ((distance >= 0) !== (previousDistance >= 0)) {
            output[next++].lerpVectors(previous, point, previousDistance / (previousDistance - distance))
          }
          if (distance >= 0) output[next++].copy(point)
          previous = point
          previousDistance = distance
        }
        length = next
        if (!length) break
        const swap = input
        input = output
        output = swap
      }
      if (length) return true
    }
    return false
  }

  update(camera: THREE.Camera, force = false, visibleLevel?: number | null): void {
    this.active = false
    for (const material of this.materials) getWaterReflectionUniforms(material).strength.value = 0
    if (!this.enabled || !this.surfaces.length) return
    const height = visibleLevel === undefined ? this.getVisibleWaterLevel(camera) : visibleLevel
    if (height === null || this.cameraPosition.setFromMatrixPosition(camera.matrixWorld).y <= height) return
    this.renderer.getDrawingBufferSize(this.frameSize)
    const scale = Math.min(0.5, 1024 / Math.max(this.frameSize.x, this.frameSize.y))
    const width = Math.max(1, Math.round(this.frameSize.x * scale)), heightPx = Math.max(1, Math.round(this.frameSize.y * scale))
    if (!this.reflector) this.reflector = new Reflector(new THREE.PlaneGeometry(1, 1), { textureWidth: width, textureHeight: heightPx, clipBias: 0.003, multisample: 0 })
    const reflector = this.reflector
    const target = reflector.getRenderTarget()
    const sizeChanged = target.width !== width || target.height !== heightPx
    if (sizeChanged) target.setSize(width, heightPx)
    const changed = this.dirty || height !== this.capturedHeight || !this.cameraMatrix.equals(camera.matrixWorld)
      || !this.cameraProjection.equals(camera.projectionMatrix)
    // 水纹只改变采样法线。静止视图复用捕获；变化时最多每秒捕获 30 次。
    // 调整尺寸会清空纹理，必须在本帧重新填充。
    if (force || sizeChanged || (changed && performance.now() - this.lastCapture >= 1000 / 30)) {
      reflector.position.set(0, height, 0)
      reflector.rotation.x = -Math.PI / 2
      reflector.updateMatrixWorld(true)
      // 捕获时排除所有水面，避免递归/采样正在写入的纹理，也排除编辑辅助物。
      const hidden: Array<[THREE.Object3D, boolean]> = [...this.surfaces, ...this.scene.children.filter(object => object.userData.planarReflectionOverlay || object instanceof THREE.Line || object.type === 'TransformControls' || object.name === 'SelectionEdges')]
        .map(object => [object, object.visible])
      try {
        hidden.forEach(([object]) => { object.visible = false })
        reflector.onBeforeRender(this.renderer, this.scene, camera, reflector.geometry, reflector.material as THREE.ShaderMaterial, null as unknown as THREE.Group)
      } finally {
        hidden.forEach(([object, visible]) => { object.visible = visible })
      }
      const matrix = (reflector.material as THREE.ShaderMaterial).uniforms.textureMatrix!.value as THREE.Matrix4
      this.reflectionMatrix.copy(matrix).multiply(this.inverse.copy(reflector.matrixWorld).invert())
      this.cameraMatrix.copy(camera.matrixWorld)
      this.cameraProjection.copy(camera.projectionMatrix)
      this.capturedHeight = height
      this.lastCapture = performance.now()
      this.dirty = false
      this.captureCount++
    }
    for (const material of this.materials) {
      const uniforms = getWaterReflectionUniforms(material)
      uniforms.map.value = target.texture
      uniforms.matrix.value.copy(this.reflectionMatrix)
      // 限帧期间继续使用本次捕获对应的水位，其他水位由材质回退到环境反射。
      uniforms.height.value = this.capturedHeight
      uniforms.texel.value.set(1 / width, 1 / heightPx)
      uniforms.strength.value = 0.85
    }
    this.active = true
  }

  private releaseTarget(): void {
    if (!this.reflector) return
    for (const material of this.materials) getWaterReflectionUniforms(material).map.value = null
    this.reflector.geometry.dispose()
    this.reflector.dispose()
    this.reflector = null
    this.captureCount = 0
    this.capturedHeight = NaN
  }

  dispose(): void { this.setRoot(null); this.releaseTarget() }
}

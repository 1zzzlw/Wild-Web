import * as THREE from 'three'

interface BoundsCache {
  matrix: THREE.Matrix4
  geometry: THREE.BufferGeometry
  positionVersion: number
  indexVersion: number
  instanceVersion: number
  opaque: boolean
  range: string
  bounds: THREE.Box3
  triangles: THREE.Vector3[][]
}
interface Projection { minX: number; maxX: number; minY: number; maxY: number; near: number; far: number }
interface Occluder { mesh: THREE.Mesh; points: THREE.Vector3[]; far: number; signedArea: number }

/**
 * 只剔除被一个真实不透明三角面完整遮住的包围盒，不以墙的包围盒代替墙面。
 * 因而门窗洞、玻璃、剖切和进入室内都不会被误判成封闭外壳。
 * 只在主画面及其 AO 绘制期间隐藏；阴影、反射、拾取仍使用完整场景。
 */
export class WorldVisibilityRuntime {
  enabled = true
  readonly stats = { tested: 0, occluded: 0, occluders: 0 }
  private readonly cache = new WeakMap<THREE.Mesh, BoundsCache>()
  private readonly viewProjection = new THREE.Matrix4()
  private readonly frustum = new THREE.Frustum()
  private readonly point = new THREE.Vector3()
  private readonly cameraPosition = new THREE.Vector3()
  private readonly cameraDirection = new THREE.Vector3()
  private readonly edge = new THREE.Vector3()
  private readonly cross = new THREE.Vector3()
  private readonly towardCamera = new THREE.Vector3()
  private readonly projections = new WeakMap<THREE.Vector3[], Occluder>()
  private readonly edgeTests: THREE.Vector3[][] = []
  private deferredProbes = 0

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, draw: () => void,
    beforeDraw?: (occluded: readonly THREE.Mesh[]) => void): void {
    this.stats.tested = this.stats.occluded = this.stats.occluders = 0
    if (!this.enabled || renderer.clippingPlanes.length || renderer.xr.isPresenting) {
      beforeDraw?.([])
      draw()
      return
    }
    const autoUpdate = scene.matrixWorldAutoUpdate
    if (autoUpdate) scene.updateMatrixWorld()
    if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld()
    // 低收益时少做 CPU 投影。跳过的帧提交完整场景，视锥剔除照常运行。
    const skip = this.deferredProbes > 0 && !beforeDraw
    if (skip) this.deferredProbes--
    const hidden = skip ? [] : this.findOccluded(scene, camera, Boolean(beforeDraw))
    // 反射、主颜色与 AO 共享本帧变换，避免每个 pass 都遍历、重算整棵场景树。
    scene.matrixWorldAutoUpdate = false
    const shadowRender = renderer.shadowMap.render
    try {
      // 反射相机仍会看到完整场景，遮挡结果只用于筛选主相机能看见的反射面。
      beforeDraw?.(hidden)
      if (hidden.length) {
        hidden.forEach(mesh => { mesh.visible = false })
        renderer.shadowMap.render = (...args) => {
          hidden.forEach(mesh => { mesh.visible = true })
          try { shadowRender.apply(renderer.shadowMap, args) }
          finally { hidden.forEach(mesh => { mesh.visible = false }) }
        }
      }
      draw()
    } finally {
      if (hidden.length) {
        hidden.forEach(mesh => { mesh.visible = true })
        renderer.shadowMap.render = shadowRender
      }
      scene.matrixWorldAutoUpdate = autoUpdate
    }
  }

  private findOccluded(scene: THREE.Scene, camera: THREE.Camera, checkSmallScene: boolean): THREE.Mesh[] {
    this.cameraPosition.setFromMatrixPosition(camera.matrixWorld)
    camera.getWorldDirection(this.cameraDirection).negate()
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    this.frustum.setFromProjectionMatrix(this.viewProjection)
    const meshes: THREE.Mesh[] = []
    const collect = (object: THREE.Object3D) => {
      if (!object.visible) return
      if (object.userData.wildRenderRoot) {
        // 组装动画暂时关闭 frustumCulled，期间使用原来的完整渲染。
        if (object.children.some(child => !child.frustumCulled)) return
        object.traverseVisible(child => {
          if (child instanceof THREE.Mesh && !(child instanceof THREE.SkinnedMesh) && !child.morphTargetInfluences?.length
            && child.frustumCulled && !child.children.length && child.layers.test(camera.layers)
            // 与 Three.js 绘制阶段使用同一保守球体测试，屏外网格不再参与遮挡投影计算。
            && this.frustum.intersectsObject(child)) meshes.push(child)
        })
      } else object.children.forEach(collect)
    }
    collect(scene)
    if (!checkSmallScene && meshes.length < 32) return []
    // 远景可能根本没有足够大的遮挡面，此时 tested 始终为零，也应推迟下一次探测。
    this.deferredProbes = !checkSmallScene && meshes.length >= 512 ? 9 : 0
    const occluders: Occluder[] = []
    for (const mesh of meshes) {
      if (mesh instanceof THREE.InstancedMesh) continue
      const sphere = mesh.geometry.boundingSphere
      const e = mesh.matrixWorld.elements
      const scaleBound = Math.hypot(e[0],e[1],e[2],e[4],e[5],e[6],e[8],e[9],e[10])
      // 半径 < 1.2m 的球容不下面积 ≥ 2m² 的三角形。
      // 矩阵 Frobenius 范数提供保守的缩放上界，包含非均匀缩放与剪切。
      if (sphere) {
        const radius = sphere.radius * scaleBound
        if (radius < 1.2) continue
        if (camera instanceof THREE.PerspectiveCamera) {
          const depth = -this.point.copy(sphere.center).applyMatrix4(mesh.matrixWorld).applyMatrix4(camera.matrixWorldInverse).z
          const projection = camera.projectionMatrix.elements
          // 远处小物体只作为被测物，避免为细小装饰逐三角形投影。
          if (radius * Math.max(projection[0], projection[5]) < depth * .01) continue
        }
      }
      const cached = this.bounds(mesh)
      const determinantSign = Math.sign(mesh.matrixWorld.determinant())
      for (const triangle of cached.triangles) {
        const [a,b,c] = triangle
        const towardCamera = camera instanceof THREE.OrthographicCamera ? this.cameraDirection : this.towardCamera.subVectors(this.cameraPosition,a)
        const facing = this.edge.subVectors(b,a).cross(this.cross.subVectors(c,a))
          .dot(towardCamera) * determinantSign
        if ((mesh.material as THREE.Material).side === THREE.FrontSide && facing <= 0) continue
        let projected = this.projections.get(triangle)
        if (!projected) {
          projected = { mesh, points: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], far: 0, signedArea: 0 }
          this.projections.set(triangle, projected)
        }
        const points = projected.points
        let far = -Infinity
        const view = camera.matrixWorldInverse.elements
        for (let i=0; i<3; i++) {
          const vertex = triangle[i]!
          points[i]!.copy(vertex).applyMatrix4(this.viewProjection)
          far = Math.max(far, -(view[2]*vertex.x + view[6]*vertex.y + view[10]*vertex.z + view[14]))
        }
        if (points.some(p => p.z <= -1 || p.z >= 1)) continue
        if (points.every(p => p.x < -1) || points.every(p => p.x > 1)
          || points.every(p => p.y < -1) || points.every(p => p.y > 1)) continue
        const signedArea = (points[1].x-points[0].x)*(points[2].y-points[0].y)-(points[1].y-points[0].y)*(points[2].x-points[0].x)
        if (Math.abs(signedArea) < .005) continue
        projected.far = far
        projected.signedArea = signedArea
        occluders.push(projected)
      }
    }
    // 大面优先；限制判断预算，小构件不适合作遮挡体。
    occluders.sort((a,b) => Math.abs(b.signedArea) - Math.abs(a.signedArea))
    occluders.length = Math.min(64, occluders.length)
    this.stats.occluders = occluders.length
    if (!occluders.length) return []
    // 每个遮挡面只计算一次朝内的边方程和 NDC 安全余量，不随被测物数量重复求长度。
    for (const [index, { points, signedArea }] of occluders.entries()) {
      const edges = this.edgeTests[index] ??= [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
      const sign = Math.sign(signedArea)
      for (let i = 0; i < 3; i++) {
        const a = points[i], b = points[(i + 1) % 3]
        const nx = (a.y - b.y) * sign, ny = (b.x - a.x) * sign
        edges[i].set(nx, ny, nx * a.x + ny * a.y + .002 * Math.hypot(nx, ny))
      }
    }
    const hidden: THREE.Mesh[] = []
    for (const mesh of meshes) {
      if (mesh.userData.waterVisibilityQuery) continue
      const p = this.projectBounds(this.bounds(mesh).bounds, camera)
      if (!p) continue
      this.stats.tested++
      for (let i = 0; i < occluders.length; i++) {
        const o = occluders[i]
        if (o.mesh === mesh || o.far + .01 >= p.near || !this.covers(this.edgeTests[i], p)) continue
        hidden.push(mesh)
        break
      }
    }
    this.stats.occluded = hidden.length
    if (hidden.length >= meshes.length * .1) this.deferredProbes = 0
    return hidden
  }

  private bounds(mesh: THREE.Mesh): BoundsCache {
    const geometry = mesh.geometry, position = geometry.getAttribute('position') as THREE.BufferAttribute
    const material = mesh.material
    const opaque = !(mesh instanceof THREE.InstancedMesh) && !mesh.userData.interactive && !mesh.userData.interaction
      && material instanceof THREE.MeshStandardMaterial && material.visible && !material.transparent && material.opacity === 1
      && material.depthWrite && material.depthTest && !material.alphaHash && material.blending === THREE.NormalBlending
      && !(material instanceof THREE.MeshPhysicalMaterial && material.transmission > 0)
      && !material.alphaTest && !material.alphaMap && !material.displacementMap && !material.wireframe
      && !material.clippingPlanes?.length && material.side !== THREE.BackSide
    const instanceVersion = mesh instanceof THREE.InstancedMesh ? mesh.instanceMatrix.version : -1
    const range = `${geometry.drawRange.start}:${geometry.drawRange.count}`
    const previous = this.cache.get(mesh)
    if (previous && previous.geometry === geometry && previous.matrix.equals(mesh.matrixWorld)
      && previous.positionVersion === position.version && previous.indexVersion === (geometry.index?.version ?? -1)
      && previous.instanceVersion === instanceVersion && previous.opaque === opaque && previous.range === range) return previous
    geometry.computeBoundingBox()
    let localBounds = geometry.boundingBox!
    if (mesh instanceof THREE.InstancedMesh) {
      mesh.computeBoundingBox()
      localBounds = mesh.boundingBox!
    }
    const result: BoundsCache = { matrix: mesh.matrixWorld.clone(), geometry, positionVersion: position.version,
      indexVersion: geometry.index?.version ?? -1, instanceVersion, opaque, range, bounds: localBounds.clone().applyMatrix4(mesh.matrixWorld), triangles: [] }
    if (opaque && position.count <= 2048) {
      const index = geometry.index, end = Math.min(index?.count ?? position.count, geometry.drawRange.start + geometry.drawRange.count)
      for (let i=geometry.drawRange.start; i+2<end; i+=3) {
        const triangle = [0,1,2].map(offset => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i+offset) : i+offset).applyMatrix4(mesh.matrixWorld))
        const [a,b,c] = triangle
        if (new THREE.Vector3().subVectors(b,a).cross(new THREE.Vector3().subVectors(c,a)).lengthSq() >= 16) result.triangles.push(triangle)
      }
    }
    this.cache.set(mesh, result)
    return result
  }

  private projectBounds(bounds: THREE.Box3, camera: THREE.Camera): Projection | null {
    const result = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, near: Infinity, far: -Infinity }
    for (let i=0; i<8; i++) {
      const {min,max} = bounds
      this.point.set(i&1 ? max.x:min.x, i&2 ? max.y:min.y, i&4 ? max.z:min.z)
      const view = camera.matrixWorldInverse.elements
      const depth = -(view[2]*this.point.x + view[6]*this.point.y + view[10]*this.point.z + view[14])
      this.point.applyMatrix4(this.viewProjection)
      if (this.point.z <= -1 || this.point.z >= 1) return null
      result.minX=Math.min(result.minX,this.point.x); result.maxX=Math.max(result.maxX,this.point.x)
      result.minY=Math.min(result.minY,this.point.y); result.maxY=Math.max(result.maxY,this.point.y)
      result.near=Math.min(result.near,depth); result.far=Math.max(result.far,depth)
    }
    if (result.maxX < -1 || result.minX > 1 || result.maxY < -1 || result.minY > 1) return null
    return result
  }

  private covers(edges: THREE.Vector3[], p: Projection): boolean {
    for (const edge of edges) {
      // 线性函数的最小角点也在内侧，才可判定四角全部被遮挡。
      const x = edge.x < 0 ? p.maxX : p.minX
      const y = edge.y < 0 ? p.maxY : p.minY
      if (!(edge.x * x + edge.y * y > edge.z)) return false
    }
    return true
  }
}

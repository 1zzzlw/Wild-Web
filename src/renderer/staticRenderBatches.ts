import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

interface Batch {
  mesh: THREE.Mesh
  sources: THREE.Mesh[]
  instances: { source: THREE.InstancedMesh; version: number; count: number }[]
}

/** 批次只在渲染调用内替换静态对象。编辑、拾取和导出继续使用源网格。 */
export class StaticRenderBatches {
  private readonly group = new THREE.Group()
  private batches: Batch[] = []
  private root: THREE.Group | null = null
  private prepared = false

  constructor() {
    this.group.name = 'WildStaticRenderBatches'
    this.group.userData.wildRenderRoot = true
    this.group.matrixAutoUpdate = false
    this.group.visible = false
  }

  setRoot(root: THREE.Group | null): void {
    this.group.removeFromParent()
    for (const { mesh } of this.batches) mesh.geometry.dispose()
    this.group.clear()
    this.batches = []
    this.root = root
    this.prepared = false
  }

  draw(render: () => void, enabled: boolean): void {
    const root = this.root
    if (!enabled || !root?.visible || !root.parent) { render(); return }
    if (!this.prepared) this.prepare(root)
    if (!this.batches.length) { render(); return }
    if (this.group.parent !== root.parent) root.parent.add(this.group)
    if (root.matrixAutoUpdate) root.updateMatrix()
    this.group.matrix.copy(root.matrix)
    this.group.matrixWorldNeedsUpdate = true
    this.group.visible = true
    const active: Batch[] = []
    try {
      for (const batch of this.batches) {
        batch.mesh.visible = batch.sources.every(mesh => mesh.visible && mesh.layers.mask === batch.mesh.layers.mask)
          && batch.instances.every(({ source, version, count }) => source.instanceMatrix.version === version
            && source.count === count && !source.instanceColor)
        if (!batch.mesh.visible) continue
        active.push(batch)
        for (const source of batch.sources) source.visible = false
      }
      render()
    } finally {
      this.group.visible = false
      for (const batch of active) for (const source of batch.sources) source.visible = true
    }
  }

  private prepare(root: THREE.Group): void {
    this.prepared = true
    // 实例化后的对象数不能代表绘制成本，按空间桶内能合并的静态网格数决定。
    const buckets = new Map<string, { sources: THREE.Mesh[]; vertices: number }>()
    const center = new THREE.Vector3(), extent = new THREE.Vector3()
    // 大场景中同材质的屋面、梁柱分散在多个小桶内。限制桶的空间跨度，保留分区剔除。
    const large = root.children.length >= 2000
    const cellSize = large ? 160 : 32
    const instance = new THREE.Matrix4()
    for (const source of root.children) {
      if (!(source instanceof THREE.Mesh) || source instanceof THREE.SkinnedMesh
        || source.children.length || source.morphTargetInfluences?.length || source.userData.interaction
        || source.userData.interactive || source.userData.visualOnly || source.userData.isError || source.userData.draggable
        || Array.isArray(source.material) || !(source.material instanceof THREE.MeshStandardMaterial) || source.material.transparent
        || (source.material instanceof THREE.MeshPhysicalMaterial && source.material.transmission > 0)
        || source.material.userData.planarReflection || source.material.userData.wildWaterSurface
        || source.material.alphaTest > 0 || source.material.displacementMap || !source.frustumCulled
        || source.scale.x <= 0 || source.scale.y <= 0 || source.scale.z <= 0) continue
      let size = source.geometry.getAttribute('position')?.count || 0
      if (!size || size > 4096 || source.geometry.drawRange.start || Number.isFinite(source.geometry.drawRange.count)) continue
      let bounds: THREE.Box3 | null
      if (source instanceof THREE.InstancedMesh) {
        // 只展开顶点总量很小的重复件，保留大型实例组的显存优势。
        size *= source.count
        if (!size || size > 2048 || source.instanceColor) continue
        let valid = true
        for (let i = 0; i < source.count; i++) {
          source.getMatrixAt(i, instance)
          if (instance.determinant() <= 0) { valid = false; break }
        }
        if (!valid) continue
        if (!source.boundingBox) source.computeBoundingBox()
        bounds = source.boundingBox
      } else {
        if (!source.geometry.boundingBox) source.geometry.computeBoundingBox()
        bounds = source.geometry.boundingBox
      }
      if (!bounds) continue
      bounds.getSize(extent).multiply(source.scale)
      if (Math.max(extent.x, extent.y, extent.z) > 2 * cellSize) continue
      if (source.matrixAutoUpdate) source.updateMatrix()
      const attributes = Object.keys(source.geometry.attributes).sort().join(',')
      bounds.getCenter(center).applyMatrix4(source.matrix)
      const cell = [center.x, center.y, center.z].map(value => Math.floor(value / cellSize)).join(',')
      const key = [source.material.uuid, cell, attributes, !!source.geometry.index, source.castShadow,
        source.receiveShadow, source.layers.mask, source.renderOrder].join(':')
      let bucket = buckets.get(key)
      if (bucket && bucket.vertices + size > 48000) {
        this.addBatch(bucket.sources)
        buckets.delete(key)
        bucket = undefined
      }
      if (!bucket) buckets.set(key, bucket = { sources: [], vertices: 0 })
      bucket.sources.push(source)
      bucket.vertices += size
    }
    for (const bucket of buckets.values()) {
      if (bucket.sources.length >= (large ? 2 : 4)) this.addBatch(bucket.sources)
    }
  }

  private addBatch(sources: THREE.Mesh[]): void {
    const first = sources[0]!
    const origin = new THREE.Vector3().setFromMatrixPosition(first.matrix)
    const matrix = new THREE.Matrix4()
    // WILD 的多个 UV 通道常共用同一属性。合并时只拷贝一次，独立 UV 仍各自保留。
    const sharedUvs = ['uv1', 'uv2'].filter(name => sources.every(({ geometry }) =>
      geometry.attributes.uv && geometry.attributes[name] === geometry.attributes.uv))
    const fragments: THREE.BufferGeometry[] = []
    const instances: Batch['instances'] = []
    const append = (source: THREE.Mesh) => {
      matrix.elements[12]! -= origin.x
      matrix.elements[13]! -= origin.y
      matrix.elements[14]! -= origin.z
      // 仅复制会被 applyMatrix4 改写的属性，索引、颜色和纹理坐标可直接参与合并。
      const fragment = new THREE.BufferGeometry()
      fragment.index = source.geometry.index
      for (const [name, attribute] of Object.entries(source.geometry.attributes)) {
        if (sharedUvs.includes(name)) continue
        const transformed = name === 'position' || name === 'normal' || name === 'tangent'
        fragment.setAttribute(name, transformed ? attribute.clone() : attribute)
      }
      fragments.push(fragment.applyMatrix4(matrix))
    }
    for (const source of sources) {
      if (source instanceof THREE.InstancedMesh) {
        instances.push({ source, version: source.instanceMatrix.version, count: source.count })
        for (let i = 0; i < source.count; i++) {
          source.getMatrixAt(i, matrix)
          matrix.premultiply(source.matrix)
          append(source)
        }
      } else {
        matrix.copy(source.matrix)
        append(source)
      }
    }
    const geometry = mergeGeometries(fragments)
    fragments.forEach(fragment => fragment.dispose())
    if (!geometry) return
    for (const name of sharedUvs) geometry.setAttribute(name, geometry.getAttribute('uv'))
    geometry.computeBoundingBox()
    geometry.computeBoundingSphere()
    const mesh = new THREE.Mesh(geometry, first.material)
    mesh.position.copy(origin)
    mesh.castShadow = first.castShadow
    mesh.receiveShadow = first.receiveShadow
    mesh.layers.mask = first.layers.mask
    mesh.renderOrder = first.renderOrder
    mesh.userData.visualOnly = true
    mesh.raycast = () => {}
    this.group.add(mesh)
    this.batches.push({ mesh, sources, instances })
  }
}

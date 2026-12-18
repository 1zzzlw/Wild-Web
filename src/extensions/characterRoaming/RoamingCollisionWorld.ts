import * as THREE from 'three'
import { Capsule } from 'three/examples/jsm/math/Capsule.js'
import { RoamingCollisionIndex } from './RoamingCollisionIndex'

interface DynamicCollider {
  mesh: THREE.Mesh
  matrix: THREE.Matrix4
  tree: RoamingCollisionIndex
}

type StaticCollider = { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4; bounds: THREE.Box3 }

/** 只读取宿主提供的显示网格，既不修改几何，也不拥有它的GPU资源。 */
export class RoamingCollisionWorld {
  readonly meshes: THREE.Mesh[] = []
  readonly bounds = new THREE.Box3()
  readonly groundY: number
  private readonly moving: DynamicCollider[] = []
  private readonly platforms: DynamicCollider[] = []
  private readonly trees: RoamingCollisionIndex[] = []
  private readonly rayPoint = new THREE.Vector3()
  private readonly rayNormal = new THREE.Vector3()
  private rayHitDistanceSquared = 0
  private readonly floorRay = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0))
  private readonly platformBounds = new THREE.Box3()
  private readonly platformOrigin = new THREE.Vector3()
  private readonly platformOffset = new THREE.Vector3()

  constructor(root: THREE.Object3D, groundY: number) {
    this.groundY = groundY
    root.updateWorldMatrix(true, true)
    const staticColliders: StaticCollider[] = []
    root.traverse(object => {
      if (!(object instanceof THREE.Mesh) || object.userData.isError || object.userData.visualOnly) return
      // 不把文字面片、辅助线或水面当作承重实体；玻璃仍参与碰撞。
      if (!object.userData.materialRef && !object.userData.instanceElementIds) return
      const materials = Array.isArray(object.material) ? object.material : [object.material]
      if (materials.some(material => material.userData.wildWaterSurface)) return
      // 扇叶是头顶视觉转子，不建立过时的静态碰撞网格；电机与吊杆仍阻挡。
      if (object.userData.interaction?.kind === 'rotor' && object.userData.interaction.role === 'rotor') return
      this.meshes.push(object)
      if (!object.geometry.boundingBox) object.geometry.computeBoundingBox()
      if (object.userData.interaction?.kind === 'opening' || object.userData.interaction?.kind === 'elevator') {
        const tree = new RoamingCollisionIndex()
        this.bounds.union(object.geometry.boundingBox!.clone().applyMatrix4(object.matrixWorld))
        this.addMesh(tree, object.geometry, object.matrixWorld)
        tree.build()
        const collider = { mesh: object, matrix: object.matrixWorld.clone(), tree }
        this.moving.push(collider)
        if (object.name === object.userData.interaction.groupId + '__cab') {
          if (!object.geometry.boundingBox) object.geometry.computeBoundingBox()
          this.platforms.push(collider)
        }
        this.trees.push(tree)
      } else {
        const instances = object instanceof THREE.InstancedMesh ? object.count : 1
        for (let i = 0; i < instances; i++) {
          const matrix = new THREE.Matrix4()
          if (object instanceof THREE.InstancedMesh) {
            object.getMatrixAt(i, matrix)
            matrix.premultiply(object.matrixWorld)
          } else matrix.copy(object.matrixWorld)
          const bounds = object.geometry.boundingBox!.clone().applyMatrix4(matrix)
          if (bounds.isEmpty()) continue
          this.bounds.union(bounds)
          staticColliders.push({ geometry: object.geometry, matrix, bounds })
        }
      }
    })
    if (staticColliders.length) this.trees.unshift(this.groupStaticColliders(staticColliders))
  }

  /** 大场景先索引网格包围盒，只有被碰撞体或射线访问的网格才展开三角形。 */
  private groupStaticColliders(colliders: StaticCollider[]): RoamingCollisionIndex {
    const tree = new RoamingCollisionIndex()
    for (const collider of colliders) tree.bounds.union(collider.bounds)
    tree.box = tree.bounds.clone().expandByScalar(.00001)
    if (colliders.length <= 4) {
      tree.defer(() => {
        for (const { geometry, matrix } of colliders) this.addMesh(tree, geometry, matrix)
      })
      return tree
    }
    const { x, y, z } = tree.bounds.getSize(new THREE.Vector3())
    const axis = x >= y && x >= z ? 'x' : y >= z ? 'y' : 'z'
    colliders.sort((a, b) => (a.bounds.min[axis] + a.bounds.max[axis]) - (b.bounds.min[axis] + b.bounds.max[axis]))
    const middle = Math.floor(colliders.length / 2)
    tree.subTrees.push(this.groupStaticColliders(colliders.slice(0, middle)), this.groupStaticColliders(colliders.slice(middle)))
    return tree
  }

  private addMesh(tree: RoamingCollisionIndex, geometry: THREE.BufferGeometry, matrix: THREE.Matrix4): void {
    const positions = geometry.getAttribute('position')
    if (!positions) return
    const indices = geometry.getIndex()
    const count = indices?.count ?? positions.count
    const mirrored = matrix.determinant() < 0
    for (let i = 0; i + 2 < count; i += 3) {
      const triangle = new THREE.Triangle(
        new THREE.Vector3().fromBufferAttribute(positions, indices ? indices.getX(i) : i).applyMatrix4(matrix),
        new THREE.Vector3().fromBufferAttribute(positions, indices ? indices.getX(i + 1) : i + 1).applyMatrix4(matrix),
        new THREE.Vector3().fromBufferAttribute(positions, indices ? indices.getX(i + 2) : i + 2).applyMatrix4(matrix),
      )
      if (mirrored) [triangle.b, triangle.c] = [triangle.c, triangle.b]
      if (triangle.getArea() > 1e-10) tree.addTriangle(triangle)
    }
  }

  /** 门窗动画只更新发生变换的活动碰撞体，不重新编译整个建筑。 */
  syncMoving(): boolean {
    let changed = false
    for (const item of this.moving) {
      item.mesh.updateWorldMatrix(true, false)
      if (item.matrix.equals(item.mesh.matrixWorld)) continue
      item.matrix.copy(item.mesh.matrixWorld)
      item.tree.clear()
      this.addMesh(item.tree, item.mesh.geometry, item.mesh.matrixWorld)
      item.tree.build()
      changed = true
    }
    return changed
  }

  /** 用上一帧的平台平面确认支撑，再携带乘客；上行与下行都无需靠碰撞挤推。 */
  carryPlatform(capsule: Capsule): void {
    const feet = capsule.start.y - capsule.radius
    for (const item of this.platforms) {
      const previous = this.platformBounds.copy(item.mesh.geometry.boundingBox!).applyMatrix4(item.matrix)
      if (Math.abs(feet - previous.max.y) > 0.08
        || capsule.start.x < previous.min.x || capsule.start.x > previous.max.x
        || capsule.start.z < previous.min.z || capsule.start.z > previous.max.z) continue
      item.mesh.updateWorldMatrix(true, false)
      this.platformOrigin.setFromMatrixPosition(item.matrix)
      this.platformOffset.setFromMatrixPosition(item.mesh.matrixWorld).sub(this.platformOrigin)
      capsule.translate(this.platformOffset)
      return
    }
  }

  /** 出生点只检查占用，不用碰撞推挤把人物挤进建筑或障碍另一侧。 */
  canOccupy(capsule: Capsule): boolean {
    return this.trees.every(tree => {
      if (!tree.box || !capsule.intersectsBox(tree.box)) return true
      const hit = tree.capsuleIntersect(capsule)
      return !hit || hit.depth <= 1e-5
    })
  }

  resolve(capsule: Capsule, velocity: THREE.Vector3): { grounded: boolean; wall: boolean } {
    let grounded = false
    let wall = false
    for (let pass = 0; pass < 3; pass++) {
      let corrected = false
      for (const tree of this.trees) {
        if (!tree.box || !capsule.intersectsBox(tree.box)) continue
        const hit = tree.capsuleIntersect(capsule) as false | { normal: THREE.Vector3; depth: number }
        if (!hit || hit.depth < 1e-6) continue
        grounded ||= hit.normal.y > 0.55
        wall ||= Math.abs(hit.normal.y) < 0.55
        const inward = velocity.dot(hit.normal)
        if (inward < 0) velocity.addScaledVector(hit.normal, -inward)
        capsule.translate(hit.normal.clone().multiplyScalar(hit.depth + 1e-5))
        corrected = true
      }
      if (!corrected) break
    }
    const feet = capsule.start.y - capsule.radius
    if (feet < this.groundY) {
      capsule.translate(new THREE.Vector3(0, this.groundY - feet, 0))
      velocity.y = Math.max(0, velocity.y)
      grounded = true
    }
    return { grounded, wall }
  }

  /** 相机与落脚射线只遍历最近命中之前的子节点。 */
  private traceRay(tree: RoamingCollisionIndex, ray: THREE.Ray, walkableOnly: boolean): THREE.Triangle | null {
    if (!tree.box) return null
    if (!tree.box.containsPoint(ray.origin)) {
      const entry = ray.intersectBox(tree.box, this.rayPoint)
      if (!entry || entry.distanceToSquared(ray.origin) > this.rayHitDistanceSquared) return null
    }
    tree.prepare()
    let closest: THREE.Triangle | null = null
    for (const triangle of tree.triangles) {
      const point = ray.intersectTriangle(triangle.a, triangle.b, triangle.c, true, this.rayPoint)
      if (!point) continue
      const distanceSquared = point.distanceToSquared(ray.origin)
      if (distanceSquared < this.rayHitDistanceSquared) {
        if (walkableOnly && triangle.getNormal(this.rayNormal).y < 0.55) continue
        this.rayHitDistanceSquared = distanceSquared
        closest = triangle
      }
    }
    for (const child of tree.subTrees as RoamingCollisionIndex[]) {
      const triangle = this.traceRay(child, ray, walkableOnly)
      if (triangle) closest = triangle
    }
    return closest
  }

  rayDistance(ray: THREE.Ray, limit: number, walkableOnly = false): number {
    let distance = limit
    for (const tree of this.trees) {
      this.rayHitDistanceSquared = distance * distance
      const triangle = this.traceRay(tree, ray, walkableOnly)
      if (!triangle) continue
      distance = Math.sqrt(this.rayHitDistanceSquared)
    }
    if (walkableOnly && ray.direction.y < 0) {
      const groundDistance = (this.groundY - ray.origin.y) / ray.direction.y
      if (groundDistance >= 0 && groundDistance < distance) distance = groundDistance
    }
    return distance
  }

  floorHeight(position: THREE.Vector3, drop: number): number | null {
    this.floorRay.origin.copy(position)
    const distance = this.rayDistance(this.floorRay, drop, true)
    return distance < drop ? position.y - distance : null
  }

  dispose(): void {
    for (const tree of this.trees) tree.clear()
    this.moving.length = 0
    this.platforms.length = 0
    this.meshes.length = 0
    this.trees.length = 0
  }
}

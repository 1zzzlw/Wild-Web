import * as THREE from 'three'
import { Octree } from 'three/examples/jsm/math/Octree.js'
import type { Capsule } from 'three/examples/jsm/math/Capsule.js'

const LEAF_SIZE = 12
const AXES = ['x', 'y', 'z'] as const

/** 用紧包围盒分割，每个三角形只入一个叶节点。窄相碰撞仍使用 Three.js 的胶囊算法。 */
export class RoamingCollisionIndex extends Octree {
  private source?: () => void

  defer(source: () => void): void {
    this.source = source
  }

  prepare(): void {
    const source = this.source
    if (!source) return
    this.source = undefined
    source()
    this.build()
  }

  override build(): this {
    if (!this.triangles.length) return this
    this.box = this.bounds.clone().expandByScalar(0.00001)
    if (this.triangles.length <= LEAF_SIZE) return this

    const size = this.bounds.getSize(new THREE.Vector3())
    const axis = AXES.reduce((largest, next) => size[next] > size[largest] ? next : largest)
    const threshold = (this.bounds.min[axis] + this.bounds.max[axis]) * 1.5
    const left = new RoamingCollisionIndex()
    const right = new RoamingCollisionIndex()
    for (const triangle of this.triangles) {
      const center = triangle.a[axis] + triangle.b[axis] + triangle.c[axis]
      const child = center < threshold ? left : right
      child.addTriangle(triangle)
    }
    if (Math.min(left.triangles.length, right.triangles.length) * 8 < this.triangles.length) {
      // 长三角形或集中在同一侧的几何也必须保持树深有界。
      left.clear()
      right.clear()
      const middle = Math.floor(this.triangles.length / 2)
      this.triangles.forEach((triangle, index) => (index < middle ? left : right).addTriangle(triangle))
    }
    this.subTrees.push(left.build(), right.build())
    this.triangles.length = 0
    return this
  }

  override getCapsuleTriangles(capsule: Capsule, triangles: THREE.Triangle[]): THREE.Triangle[] {
    if (!this.box || !capsule.intersectsBox(this.box)) return triangles
    this.prepare()
    triangles.push(...this.triangles)
    for (const child of this.subTrees) child.getCapsuleTriangles(capsule, triangles)
    return triangles
  }
}

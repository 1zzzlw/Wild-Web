import * as THREE from 'three'
import type { ReconstructedEntity } from '../types/scene'
import { MaterialCache } from './materialAdapter'
import { clearSceneObjectResources, updateSceneGroup } from './renderEntity'
import { BlueprintAssemblyRuntime } from './blueprintAssemblyRuntime'

export interface BlueprintInstanceTransform {
  position?: [number, number, number]
  rotation?: [number, number, number]
  scale?: [number, number, number]
}

/**
 * 一份蓝图的渲染边界：几何根节点和可变状态隔离，材质资源通过全局注册表共享。
 */
export class BlueprintRenderInstance {
  readonly root: THREE.Group
  readonly materialScope: MaterialCache
  readonly instanceId: string
  readonly assembly: BlueprintAssemblyRuntime
  private disposed = false

  constructor(
    instanceId: string,
    transform: BlueprintInstanceTransform = {},
  ) {
    if (!instanceId.trim()) throw new Error('Blueprint render instance id cannot be empty')
    this.instanceId = instanceId
    this.root = new THREE.Group()
    this.assembly = new BlueprintAssemblyRuntime(this.root)
    this.root.name = `WildBlueprint:${instanceId}`
    this.root.userData.blueprintInstanceId = instanceId
    this.materialScope = new MaterialCache(`blueprint:${instanceId}`)
    this.setTransform(transform)
  }

  update(entity: ReconstructedEntity): void {
    this.assertActive()
    this.assembly.finish()
    updateSceneGroup(this.root, entity, this.materialScope)
    this.root.userData.boundingBox = entity.boundingBox
  }

  setTransform(transform: BlueprintInstanceTransform): void {
    this.assertActive()
    this.root.position.fromArray(transform.position || [0, 0, 0])
    this.root.rotation.fromArray(transform.rotation || [0, 0, 0])
    this.root.scale.fromArray(transform.scale || [1, 1, 1])
    this.root.updateWorldMatrix(true, true)
  }

  clear(): void {
    this.assertActive()
    this.assembly.finish()
    clearSceneObjectResources(this.root)
    this.materialScope.clear()
    delete this.root.userData.boundingBox
  }

  dispose(): void {
    if (this.disposed) return
    this.clear()
    this.root.removeFromParent()
    this.disposed = true
  }

  private assertActive(): void {
    if (this.disposed) throw new Error(`Blueprint render instance is disposed: ${this.instanceId}`)
  }
}

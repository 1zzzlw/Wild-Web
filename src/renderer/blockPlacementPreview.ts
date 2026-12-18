import * as THREE from 'three'
import { reconstructEntity } from 'wild-core/primitive'
import type { Blueprint } from '../types/blueprint'
import type { BlockPlacementDraft, ItemPlacementAsset, ItemPlacementPlan } from '../wild/blockPlacement'
import { compileSceneComponents } from '../wild/compileSceneComponents'
import { createInstanceBatch } from './renderEntity'
import { meshSignature } from './meshSignature'
import { meshDataToGeometry } from './meshDataToGeometry'
import { BlueprintAssemblyRuntime } from './blueprintAssemblyRuntime'

/** 保留宿主推导上下文，只显示待放置构件；移动预览只更新变换。 */
export class BlockPlacementPreview {
  readonly root = new THREE.Group()
  readonly assembly = new BlueprintAssemblyRuntime(this.root)
  private material = new THREE.MeshBasicMaterial({ color: 0x35d7ff, transparent: true, opacity: 0.5, depthWrite: false, depthTest: false, side: THREE.DoubleSide })
  private key: string | ItemPlacementAsset = ''
  private building?: Promise<void>
  private generation = 0
  private origin = new THREE.Vector3()
  private rotatedOrigin = new THREE.Vector3()
  private changed: () => void

  constructor(scene: THREE.Scene, changed: () => void) {
    this.changed = changed
    this.root.name = 'BlockPlacementPreview'
    this.root.visible = false
    scene.add(this.root)
  }

  async update(blueprint: Blueprint, draft: BlockPlacementDraft | ItemPlacementPlan, displayRoot: THREE.Group): Promise<void> {
    // 整件物品始终在局部坐标编译，墙的两侧和连续放置的不同 ID 共用几何。
    const item = 'asset' in draft ? draft : undefined
    const operations = 'operations' in draft ? draft.previewOperations ?? draft.operations : []
    const elements = item?.asset.parts ?? operations
      .map(operation => (operation.op === 'add_element' ? operation.element : null))
      .filter((element): element is NonNullable<typeof element> => Boolean(element))
    const component = operations.find(operation => operation.op === 'add_component')
    const head = elements[0] ?? (component?.op === 'add_component' ? component.component : undefined)
    const key = item?.asset ?? `${head?.id}:${draft.hostId || ''}:${operations.length}`
    if (key !== this.key) {
      this.clear()
      if (item) this.origin.set(0, 0, 0)
      else this.origin.fromArray(draft.anchor)
      const host = !item && draft.hostId ? blueprint.geometry.elements.find(element => element.id === draft.hostId) : undefined
      // 兼容未显式定位的旧屋顶；墙转角和屋面收边也依赖周边墙体。
      const needsWalls = host?.type === 'wall' || host?.type === 'roof'
        || elements.some(element => element.type === 'wall' || element.type === 'roof')
      const context = host || needsWalls
        ? blueprint.geometry.elements.filter(element => element.id === host?.id || (needsWalls && element.type === 'wall')) : []
      const source: Blueprint = {
        ...(item ? { meta: { ...blueprint.meta, type: 'asset' }, materials: item.asset.materials, assets: item.asset.assets } : blueprint),
        geometry: {
          elements: [...context, ...elements],
          components: component?.op === 'add_component' ? [component.component] : [],
        },
      }
      const compiled = compileSceneComponents(source)
      const errors = compiled.diagnostics.filter(diagnostic => diagnostic.level === 'error')
      if (errors.length) throw new Error(errors[0]!.message)
      const ids = new Set<string>(elements.map(element => element.id))
      const componentId = component?.op === 'add_component' ? component.component.id : undefined
      if (componentId) {
        for (const generated of compiled.mapping.generatedElementIdsByComponentId[componentId] || [componentId]) {
          ids.add(generated)
        }
      }
      const generation = this.generation
      this.key = key
      this.building = reconstructEntity(compiled.blueprint).then(entity => {
        if (generation !== this.generation) return
        const failure = entity.diagnostics.find(diagnostic => diagnostic.level === 'error')
        if (failure) throw new Error(failure.message)
        const groups = new Map<string, typeof entity.meshes>()
        for (const data of entity.meshes) {
          if (!data.elementId || !ids.has(data.elementId)) continue
          const key = meshSignature(data)
          const group = groups.get(key)
          if (group) group.push(data)
          else groups.set(key, [data])
        }
        for (const group of groups.values()) {
          const data = group[0]!
          const mesh = group.length > 1
            ? createInstanceBatch(group.map(meshData => ({ meshData })), this.material)
            : new THREE.Mesh(meshDataToGeometry(data), this.material)
          if (group.length === 1) {
            mesh.position.fromArray(data.transform.position)
            mesh.rotation.set(...data.transform.rotation)
            mesh.scale.fromArray(data.transform.scale)
            mesh.userData.elementId = data.elementId
          }
          mesh.renderOrder = 1000
          this.root.add(mesh)
        }
        if (!this.root.children.length) throw new Error('该位置无法生成构件预览')
      })
    }
    if (this.building) {
      const generation = this.generation
      await this.building
      if (generation !== this.generation) return
      this.building = undefined
    }
    if (draft.yaw) this.root.quaternion.copy(draft.yaw)
    else this.root.quaternion.identity()
    this.rotatedOrigin.copy(this.origin).applyQuaternion(this.root.quaternion)
    this.root.position.fromArray(draft.anchor).sub(this.rotatedOrigin).add(displayRoot.position)
    this.root.visible = this.root.children.length > 0
    this.changed()
  }

  hide() {
    if (this.building) return this.clear()
    if (!this.root.visible) return
    this.assembly.finish()
    this.root.visible = false
    this.changed()
  }

  animateCommit(duration: number) {
    this.assembly.start({ duration, pivot: this.origin })
    this.changed()
  }

  clear() {
    this.assembly.finish()
    this.generation++
    this.building = undefined
    this.key = ''
    this.root.traverse(object => {
      if (object instanceof THREE.InstancedMesh) object.dispose()
      if (object instanceof THREE.Mesh) object.geometry.dispose()
    })
    this.root.clear()
    this.root.visible = false
    this.changed()
  }

  dispose() {
    this.clear()
    this.root.removeFromParent()
    this.material.dispose()
  }
}

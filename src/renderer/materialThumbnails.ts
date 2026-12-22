import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { ElementGeometryCache } from 'wild-core/primitive'
import { reconstructWildEntity } from './wildCoreAdapter'
import { SURFACE_MATERIAL_PRESETS } from '../wild/surfaceMaterialPresets'
import { clearSceneObjectResources, createSceneGroupFromEntity } from './renderEntity'

import type { Blueprint, MaterialDef } from '../types/blueprint'
import { subscribeTextureLoads } from './textureLoadMonitor'

let thumbnails: Promise<Record<string, string>> | undefined

/** 预设缩略图和编辑预览使用同一套 Core 材质及棚拍灯光。 */
export function createMaterialStudio(canvas?: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  renderer.setSize(216, canvas ? 216 : 144, false)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment(renderer)
  const environment = pmrem.fromScene(room, 0.04)
  room.dispose()
  pmrem.dispose()
  const scene = new THREE.Scene()
  scene.environment = environment.texture
  const camera = new THREE.PerspectiveCamera(canvas ? 30 : 36, canvas ? 1 : 1.5, 0.01, 10)
  camera.position.set(0.65, 0.45, 1.15)
  camera.lookAt(0, 0, 0)
  const light = new THREE.DirectionalLight(0xfff8ee, 3)
  light.position.set(-1, 2, 3)
  scene.add(light)

  const geometryCache = new ElementGeometryCache()
  let generation = 0
  let current: THREE.Group | undefined
  function redraw() {
    if (current) renderer.render(scene, camera)
  }
  const unsubscribe = canvas && subscribeTextureLoads(redraw)

  function clear() {
    if (!current) return
    scene.remove(current)
    clearSceneObjectResources(current)
    current = undefined
  }

  async function show(name: string, material: MaterialDef, assets?: Blueprint['assets']) {
    const request = ++generation
    const asset = material.textureSet && assets?.[material.textureSet]
    const sphere = !!canvas || ['metal', 'glass'].includes(material.surfaceFamily ?? '') || material.materialClass === 'fabric'
    const entity = await reconstructWildEntity({
      meta: { version: '1.0', type: 'asset', name },
      geometry: { elements: [{
        type: 'primitive', id: 'sample', shape: sphere ? 'sphere' : 'box', radius: 0.32,
        dimensions: [0.65, 0.65, 0.08], material: name,
      }] },
      materials: { [name]: material },
      assets: asset ? { [asset.assetId]: asset } : undefined,
    }, geometryCache)
    if (request !== generation) return
    const group = createSceneGroupFromEntity(entity)
    clear()
    current = group
    scene.add(group)
    redraw()
  }

  function dispose() {
    generation++
    unsubscribe?.()
    clear()
    environment.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }

  return { show, dispose, canvas: renderer.domElement }
}

export function getMaterialThumbnails(): Promise<Record<string, string>> {
  return thumbnails ??= renderThumbnails().catch(error => {
    thumbnails = undefined
    throw error
  })
}

async function renderThumbnails(): Promise<Record<string, string>> {
  const studio = createMaterialStudio()
  const result: Record<string, string> = {}
  try {
    for (const preset of SURFACE_MATERIAL_PRESETS) {
      await studio.show(preset.id, preset.material)
      result[preset.id] = studio.canvas.toDataURL('image/png')
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    return result
  } finally {
    studio.dispose()
  }
}

import * as THREE from 'three'
import type { Blueprint } from '../types/blueprint'
import { clearSceneObjectResources, createSceneGroupFromEntity } from './renderEntity'
import { reconstructWildEntity } from './wildCoreAdapter'

/**
 * 模型缩略图渲染器：面板卡片里的物件都从这里出图。
 *
 * 画质要点（改这里等于换掉所有卡片的地基，不要只盯单张图）：
 * - 环境光用自建的摄影棚柔光箱场景烘 PMREM：顶部暖主光 + 背面冷轮廓 +
 *   低强度地面反弹 + 深色四周，避免 RoomEnvironment 那种均匀灰白、金属发灰；
 * - 主光带阴影、留接触投影，物件不会像贴纸一样浮在卡片上；
 * - 相机仍为正交，按投影后的实际轮廓收紧取景，方向由调用方按物件给。
 */
export function createModelThumbnailRenderer(size = 320) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true })
  renderer.setSize(size, size)
  renderer.setPixelRatio(1)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.08
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.setClearColor(0x000000, 0)

  const pmrem = new THREE.PMREMGenerator(renderer)
  const studio = createStudioEnvironment()
  const environment = pmrem.fromScene(studio.scene, 0.02)
  studio.dispose()

  const scene = new THREE.Scene()
  scene.environment = environment.texture

  const key = new THREE.DirectionalLight(0xfff1de, 3.0)
  key.position.set(-4.2, 5.6, 4.4)
  key.castShadow = true
  key.shadow.mapSize.setScalar(size > 256 ? 2048 : 1024)
  key.shadow.camera.near = 0.5
  key.shadow.camera.far = 40
  const rim = new THREE.DirectionalLight(0xdce8ff, 1.45)
  rim.position.set(3.2, 2.4, -4.2)
  const fill = new THREE.DirectionalLight(0xd8e0ff, 0.72)
  fill.position.set(4.2, 0.9, 3.4)
  scene.add(key, key.target, rim, fill, new THREE.HemisphereLight(0xeaf1ff, 0x5a544b, 0.46))

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShadowMaterial({ color: 0x0b0f16, opacity: 0.34, transparent: true }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  ground.visible = false
  scene.add(ground)

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100)

  return {
    async render(blueprint: Blueprint, direction = (_bounds: THREE.Box3) => new THREE.Vector3(1.45, 1.15, 2.5)) {
      const entity = await reconstructWildEntity(blueprint)
      const errors = entity.diagnostics.filter(issue => issue.level === 'error')
      if (!entity.meshes.length || errors.length) throw new Error(`${blueprint.meta.name} 无法生成缩略图：${errors.map(issue => issue.message).join('；')}`)
      const group = createSceneGroupFromEntity(entity)
      scene.add(group)
      try {
        const bounds = new THREE.Box3().setFromObject(group)
        const view = direction(bounds).clone()
        fitCamera(camera, group, bounds, view)
        // 按物品实际大小收紧阴影范围，茶具和建筑构件都能保留凹槽、扶手下的投影。
        const center = bounds.getCenter(new THREE.Vector3())
        const radius = Math.max(.001, bounds.getSize(new THREE.Vector3()).length() * .55)
        key.target.position.copy(center)
        key.position.copy(center).addScaledVector(key.position.clone().normalize(), radius * 3)
        key.target.updateMatrixWorld()
        key.shadow.normalBias = radius / key.shadow.mapSize.x
        key.shadow.bias = -0.0004
        Object.assign(key.shadow.camera, {
          left: -radius, right: radius, top: radius, bottom: -radius, near: radius * .4, far: radius * 6,
        })
        key.shadow.camera.updateProjectionMatrix()
        // 从上方看的物件补一层接触投影；仰视的顶装件不铺地面，免得挡住主体。
        const fromAbove = view.normalize().y > 0.08
        ground.visible = fromAbove
        if (fromAbove) {
          ground.position.set(center.x, bounds.min.y - 0.0015, center.z)
          ground.scale.setScalar(radius * 4.5)
          ground.updateMatrixWorld()
        }
        renderer.render(scene, camera)
        return renderer.domElement.toDataURL('image/webp', .94)
      } finally {
        ground.visible = false
        scene.remove(group)
        clearSceneObjectResources(group)
      }
    },
    dispose() {
      ground.geometry.dispose()
      ;(ground.material as THREE.Material).dispose()
      key.shadow.dispose()
      environment.dispose()
      studio.dispose()
      pmrem.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}

/** 摄影棚环境：暗房 + 顶部暖柔光箱 + 侧后冷条灯 + 地面反弹。 */
function createStudioEnvironment() {
  const scene = new THREE.Scene()
  const materials: THREE.Material[] = []
  const geometries: THREE.BufferGeometry[] = []
  const add = (geometry: THREE.BufferGeometry, color: [number, number, number], position: [number, number, number], lookAt?: [number, number, number]) => {
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false })
    material.color.setRGB(color[0], color[1], color[2], THREE.LinearSRGBColorSpace)
    materials.push(material)
    geometries.push(geometry)
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(...position)
    if (lookAt) mesh.lookAt(...lookAt)
    scene.add(mesh)
    return mesh
  }
  // 暗房外壳：给金属和玻璃一个可反射的深色环境。
  add(new THREE.BoxGeometry(14, 9, 14), [0.085, 0.095, 0.115], [0, 3.5, 0])
  const shell = scene.children[0] as THREE.Mesh
  ;(shell.material as THREE.MeshBasicMaterial).side = THREE.BackSide
  // 顶部主柔光箱（暖白，面积大 → 高光柔和）。
  add(new THREE.PlaneGeometry(8.0, 7.0), [9.6, 8.8, 7.8], [-1.6, 7.2, 1.4], [-1.6, 0, 1.4])
  // 左前补光。
  add(new THREE.PlaneGeometry(4.6, 5.2), [2.9, 2.8, 2.5], [-6.6, 3.0, 3.6], [0, 1.5, 0])
  // 右后轮廓条灯（偏冷）。
  add(new THREE.PlaneGeometry(2.4, 5.8), [2.6, 3.6, 5.0], [6.4, 3.6, -4.4], [0, 1.5, 0])
  // 正面反光板 + 左前竖向条灯：给玻璃、屏幕、金属立面留一道可辨认的反射高光。
  add(new THREE.PlaneGeometry(5.4, 2.6), [1.8, 1.85, 2.0], [2.4, 1.2, 6.8], [0, 1.2, 0])
  add(new THREE.PlaneGeometry(1.7, 4.2), [3.0, 2.9, 2.8], [-4.3, 3.4, 5.2], [0, 1.6, 0])
  // 地面暖灰反弹。
  add(new THREE.PlaneGeometry(14, 14), [0.34, 0.32, 0.29], [0, -0.9, 0], [0, 0, 0])
  return {
    scene,
    dispose() {
      materials.forEach(material => material.dispose())
      geometries.forEach(geometry => geometry.dispose())
    },
  }
}

function fitCamera(camera: THREE.OrthographicCamera, group: THREE.Group, box: THREE.Box3, direction: THREE.Vector3) {
  const center = box.getCenter(new THREE.Vector3())
  const distance = Math.max(25, 2 * box.getSize(new THREE.Vector3()).length())
  camera.far = distance * 4
  camera.position.copy(center).addScaledVector(direction.normalize(), distance)
  camera.lookAt(center)
  camera.updateMatrixWorld()
  const bounds = new THREE.Box3(), point = new THREE.Vector3(), instance = new THREE.Matrix4()
  const modelView = new THREE.Matrix4(), transform = new THREE.Matrix4()
  group.traverse(object => {
    if (!(object instanceof THREE.Mesh) || !object.visible) return
    const vertices = object.geometry.getAttribute('position')
    if (!vertices) return
    modelView.multiplyMatrices(camera.matrixWorldInverse, object.matrixWorld)
    instance.identity()
    const count = object instanceof THREE.InstancedMesh ? object.count : 1
    for (let index = 0; index < count; index++) {
      if (object instanceof THREE.InstancedMesh) object.getMatrixAt(index, instance)
      transform.multiplyMatrices(modelView, instance)
      for (let i = 0; i < vertices.count; i++) {
        point.fromBufferAttribute(vertices, i).applyMatrix4(transform)
        bounds.expandByPoint(point)
      }
    }
  })
  const size = bounds.getSize(new THREE.Vector3()), midpoint = bounds.getCenter(new THREE.Vector3())
  const radius = Math.max(size.x, size.y, .001) * .57
  camera.left = midpoint.x - radius
  camera.right = midpoint.x + radius
  camera.top = midpoint.y + radius
  camera.bottom = midpoint.y - radius
  camera.updateProjectionMatrix()
}

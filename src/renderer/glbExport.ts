import * as THREE from 'three'
import { bakeGlbMaterials, canBakeGlbMaterial, type GlbMaterialBakeItem } from './glbMaterialBake'
import { waitForTextureLoads } from './textureLoadMonitor'
import { getWorldEnvironmentState, getWorldRenderingState } from './worldEnvironmentRuntime'

const TEXTURE_WAIT_MS = 8000
const textureLabels: Record<string, string> = {
  map: '基础色',
  normalMap: '法线',
  roughnessMap: '粗糙度',
  metalnessMap: '金属度',
  aoMap: '环境光遮蔽',
}

/** 保留模型坐标与主光，用标准 glTF 材质和节点写入场景。 */
export async function exportBuildingGlb(
  root: THREE.Group,
  name: string,
  renderer?: THREE.WebGLRenderer,
  keyLight?: THREE.DirectionalLight,
) {
  // 场景名不需要单独导出为父节点，查看器也不会为此生成关系线。
  const snapshot = new THREE.Scene()
  snapshot.name = name
  const geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>()
  const materials = new Map<THREE.Material, THREE.Material>()
  const materialSources = new Map<THREE.Material, THREE.Material>()
  const warnings = new Set<string>()
  const rendering = getWorldRenderingState()
  const { rain, wetness, snow, dust } = getWorldEnvironmentState()
  const hasSurfaceWeather = rendering.weatherEnabled && rendering.weatherQuality !== 'fallback'
    && (rain > 0 || wetness > 0 || snow > 0 || dust > 0)
  let simplifiedMaterials = false
  let meshCount = 0
  const bakeItems: GlbMaterialBakeItem[] = []
  let baked: ReturnType<typeof bakeGlbMaterials> | undefined
  let ownedRenderer: THREE.WebGLRenderer | undefined

  function copyMaterial(source: THREE.Material): THREE.Material {
    const cached = materials.get(source)
    if (cached) return cached
    // 水面等 userData 中持有渲染目标和运行时对象，不参与材质复制或序列化。
    let material: THREE.Material
    if (source instanceof THREE.MeshStandardMaterial || source instanceof THREE.MeshBasicMaterial) {
      const Constructor = source.constructor as new () => THREE.Material
      const cleanSource = Object.create(source) as THREE.Material
      cleanSource.userData = {}
      material = new Constructor().copy(cleanSource)
    } else {
      const surface = source as THREE.MeshStandardMaterial
      material = new THREE.MeshStandardMaterial({
        name: source.name,
        color: surface.color?.isColor ? surface.color : 0x808080,
        map: surface.map?.isTexture ? surface.map : null,
        emissive: surface.emissive?.isColor ? surface.emissive : 0,
        emissiveIntensity: surface.emissiveIntensity ?? 1,
        roughness: surface.roughness ?? .8, metalness: surface.metalness ?? 0,
        opacity: source.opacity, transparent: source.transparent, side: source.side,
        alphaTest: source.alphaTest, vertexColors: surface.vertexColors ?? false,
      })
      simplifiedMaterials = true
      warnings.add(`${source.name || source.type} 已转换为标准 PBR 材质`)
    }
    materials.set(source, material)
    materialSources.set(material, source)
    simplifiedMaterials ||= !!source.userData.wildWaterSurface
      || source.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile && !canBakeGlbMaterial(source)
    return material
  }

  function copyGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
    const cached = geometries.get(source)
    if (cached) return cached
    const geometry = source.clone()
    const uv = source.getAttribute('uv')
    if (uv) {
      // WILD 几何复用同一个 UV 属性。快照 clone 后恢复共享，避免写入三份相同坐标。
      for (const key of ['uv1', 'uv2']) {
        if (source.getAttribute(key) === uv) geometry.setAttribute(key, geometry.getAttribute('uv'))
      }
    }
    geometries.set(source, geometry)
    return geometry
  }

  function copyObject(source: THREE.Object3D): THREE.Object3D | null {
    if (!source.visible || source instanceof THREE.Light) return null
    let target: THREE.Object3D
    if (source instanceof THREE.Mesh) {
      if (!source.geometry.getAttribute('position')?.count) return null
      const geometry = copyGeometry(source.geometry)
      const material = Array.isArray(source.material)
        ? source.material.map(copyMaterial)
        : copyMaterial(source.material)
      const bakeSource = !Array.isArray(source.material) && needsBake(source.material) ? source.material : null
      if (Array.isArray(source.material) && source.material.some(needsBake)) simplifiedMaterials = true
      if (source instanceof THREE.InstancedMesh) {
        target = new THREE.Group()
        for (let index = 0; index < source.count; index++) {
          // 用共享几何的普通节点兼容更多查看器，不依赖实例化扩展。
          const tint = source.instanceColor ? new THREE.Color() : undefined
          if (tint) source.getColorAt(index, tint)
          const tintMaterial = (entry: THREE.Material) => {
            const result = entry.clone() as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial
            result.color.multiply(tint!)
            materialSources.set(result, materialSources.get(entry) ?? entry)
            return result
          }
          const instanceMaterial = tint ? (Array.isArray(material) ? material.map(tintMaterial) : tintMaterial(material)) : material
          const mesh = new THREE.Mesh(geometry, instanceMaterial)
          source.getMatrixAt(index, mesh.matrix)
          mesh.matrixAutoUpdate = false
          mesh.name = source.userData.instanceElementIds?.[index] || `${source.name}:${index}`
          mesh.userData.elementId = source.userData.instanceElementIds?.[index]
          mesh.userData.materialRef = source.userData.materialRef
          target.add(mesh)
          if (bakeSource) bakeItems.push({
            mesh: mesh as GlbMaterialBakeItem['mesh'], source: bakeSource,
            worldMatrix: source.matrixWorld.clone().multiply(mesh.matrix), tint,
          })
        }
        meshCount += source.count
      } else {
        const mesh = new THREE.Mesh(geometry, material)
        target = mesh
        if (bakeSource) {
          bakeItems.push({ mesh: mesh as GlbMaterialBakeItem['mesh'], source: bakeSource, worldMatrix: source.matrixWorld.clone() })
        }
        meshCount++
      }
      target.userData.elementId = source.userData.elementId
      target.userData.materialRef = source.userData.materialRef
    } else if (source instanceof THREE.Group) {
      target = new THREE.Group()
    } else {
      return null
    }
    target.name = source.name
    if (source.matrixAutoUpdate) source.updateMatrix()
    target.matrix.copy(source.matrix)
    target.matrixAutoUpdate = false
    for (const child of source.children) {
      const copy = copyObject(child)
      if (copy) target.add(copy)
    }
    return target
  }

  function needsBake(material: THREE.Material): material is THREE.MeshStandardMaterial {
    if (!canBakeGlbMaterial(material)) return false
    const { wildDefaultSurface, wildProcedural, wildWaterSurface } = material.userData
    // PBR 文件自带颜色与细节。仅有天气 Shader 且无可见天气效果时，保留原贴图和 UV。
    return Boolean(wildDefaultSurface || wildProcedural || wildWaterSurface || hasSurfaceWeather)
  }

  try {
    root.updateWorldMatrix(true, true)
    // 根节点的隐藏/平移属于视口展示状态；子节点仍按蓝图局部坐标导出。
    for (const child of root.children) {
      const copy = copyObject(child)
      if (copy) snapshot.add(copy)
    }
    if (!meshCount) throw new Error('当前没有可导出的建筑模型')

    if (keyLight?.visible && keyLight.intensity > 0) {
      const sun = new THREE.DirectionalLight(keyLight.color, keyLight.intensity)
      sun.name = keyLight.name || '主光'
      sun.position.copy(root.worldToLocal(keyLight.getWorldPosition(new THREE.Vector3())))
      sun.lookAt(root.worldToLocal(keyLight.target.getWorldPosition(new THREE.Vector3())))
      // glTF 平行光沿本地 -Z 照射，目标作为子节点可让 Three.js 正确导出朝向。
      sun.target.position.set(0, 0, -1)
      sun.add(sun.target)
      snapshot.add(sun)
    }

    // 先固定导出快照，再等正在加载的贴图，避免等待时场景切换或选区变化影响导出。
    const slots = [...materialSources].flatMap(([material, source]) =>
      Object.entries(material).flatMap(([key, texture]) =>
        key !== 'envMap' && texture instanceof THREE.Texture ? [{ material, source, key, texture }] : []))
    await waitForTextureLoads(slots.map(slot => slot.texture), TEXTURE_WAIT_MS)
    const unavailable = new Set<THREE.Material>()
    for (const { material, source, key, texture } of slots) {
      const image = texture.image
      if (image?.width > 0 && image?.height > 0 && image.complete !== false
        && (!(texture instanceof THREE.CompressedTexture) || texture.mipmaps.length > 0)) continue
      Reflect.set(material, key, null)
      unavailable.add(source)
      simplifiedMaterials = true
      warnings.add(`${source.name || source.type} 的${textureLabels[key] || key}贴图未能读取，已保留基础材质`)
    }

    const readyToBake = bakeItems.filter(item => !unavailable.has(item.source))
    if (readyToBake.length) {
      try {
        if (!renderer || renderer.getContext().isContextLost()) {
          ownedRenderer = new THREE.WebGLRenderer({ antialias: false, alpha: true })
          ownedRenderer.setSize(1, 1, false)
          renderer = ownedRenderer
        }
        baked = bakeGlbMaterials(readyToBake, renderer)
        if (baked.failures.length) {
          simplifiedMaterials = true
          warnings.add(`材质烘焙降级（${baked.failures.length} 类），已保留基础材质。首项 ${baked.failures[0]}`)
          console.warn('[glb-export] 材质烘焙回退', baked.failures)
        }
      } catch (error) {
        simplifiedMaterials = true
        warnings.add('当前设备无法完成材质烘焙，已保留建筑模型与基础 PBR 材质')
        console.warn('[glb-export] 材质烘焙不可用', error)
      }
    }
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
    const data = await new GLTFExporter().parseAsync(snapshot, { binary: true })
    if (!(data instanceof ArrayBuffer)) throw new Error('未能生成 GLB 文件')
    return { data, simplifiedMaterials, bakedMaterials: baked?.count || 0, warnings: [...warnings] }
  } finally {
    baked?.dispose()
    // 仅释放快照自己的几何与材质；贴图仍由原场景持有。
    for (const geometry of geometries.values()) geometry.dispose()
    for (const material of materialSources.keys()) material.dispose()
    ownedRenderer?.dispose()
    ownedRenderer?.forceContextLoss()
  }
}

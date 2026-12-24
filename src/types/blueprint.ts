/**
 * Blueprint 核心类型定义
 * 
 * 定义 WILD 语言的核心数据结构，包括：
 * - Blueprint: .wild 文件的完整结构
 * - GeometryElement: 构件类型（wall, column, roof 等）
 * - MaterialDef: 材质定义
 * - EditorMetadata: 编辑器私有元数据
 * 
 * 这些类型是整个项目的基础，所有场景数据都基于此结构。
 */

import type { ComponentSpec, ProceduralMaterial } from 'wild-core/types'
import type { RecipeParam } from 'wild-core/compiler'
import type {
  MaterialEnvironmentResponse,
  SurfaceFamily,
  SurfacePattern,
} from 'wild-core/materials'
export type { ComponentSpec } from 'wild-core/types'

export interface Blueprint {
  meta: BlueprintMeta
  levels?: Record<string, { height: number; above?: string; elevation?: number }>
  geometry: GeometrySection
  materials?: Record<string, MaterialDef>
  assets?: Record<string, PBRTextureSetAsset>
  materialLibraries?: string[]
  behaviors?: BehaviorsSection
  editor?: EditorMetadata
}

export interface BlueprintMeta {
  version: '1.0' | '1.1'
  type: 'building' | 'avatar' | 'asset' | 'scene'
  name: string
  author?: string
  description?: string
  style?: string
  createdAt?: number
  seed?: number
}

export interface GeometrySection {
  elements: GeometryElement[]
  components?: ComponentSpec[]
  rooms?: Array<{ id: string; name?: string; floor: string; polygon: [number, number][]; doors?: string[]; stairs?: string[]; entrance?: string }>
  regions?: Array<{ id: string; name?: string; polygon: [number, number][]; minY?: number; maxY?: number }>
  assemblies?: Record<string, { params?: Record<string, RecipeParam>; host?: 'wall' | 'position'; elements: unknown[] }>
  templates?: Record<string, GeometryElement>
  instances?: InstanceRef[]
  placements?: Placement[]
}

export interface GeometryElement {
  id: string
  type: GeometryElementType
  [key: string]: unknown
}

export type GeometryElementType =
  | 'wall'
  | 'floor'
  | 'column'
  | 'beam'
  | 'roof'
  | 'opening'
  | 'stair'
  | 'furniture'
  | 'dense_brick'
  | 'body'
  | 'primitive'
  | 'solid'

export interface MaterialDef {
  plantCover?: import('wild-core/types').MaterialDef['plantCover']
  baseColor: [number, number, number]
  roughness: number
  metallic: number
  albedo: number
  lightingCondition: 'D65_noon'
  emissive?: [number, number, number]
  opacity?: number
  effects?: Array<Record<string, unknown>>
  embeddedImage?: EmbeddedImageData
  textures?: {
    baseColor?: TextureImageData
    normal?: TextureImageData
    roughness?: TextureImageData
    metalness?: TextureImageData
    ambientOcclusion?: TextureImageData
  }
  textureSet?: string
  normalScale?: number
  uvScale?: [number, number]
  /** 渲染器材质模型；缺省时保持标准 metallic-roughness PBR。 */
  materialClass?: 'standard' | 'glass' | 'clearcoat' | 'fabric'
  planarReflection?: 'front' | 'top'
  side?: 'front' | 'double'
  transmission?: number
  ior?: number
  thickness?: number
  attenuationColor?: [number, number, number]
  attenuationDistance?: number
  clearcoat?: number
  clearcoatRoughness?: number
  anisotropy?: number
  anisotropyRotation?: number
  sheen?: number
  sheenColor?: [number, number, number]
  emissiveIntensity?: number
  procedural?: ProceduralMaterial
  surfaceFamily?: SurfaceFamily
  surfacePattern?: SurfacePattern
  environmentResponse?: MaterialEnvironmentResponse
  requiredFeatures?: string[]
  [key: string]: unknown
}

export interface EmbeddedImageData {
  encoding: 'base64'
  mimeType: string
  data: string
}

export interface ReferencedImageData {
  encoding: 'url'
  uri: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/ktx2'
  sha256: string
  byteSize?: number
  colorSpace: 'srgb' | 'linear'
}

export type TextureImageData = EmbeddedImageData | ReferencedImageData

export interface PBRTextureSetAsset {
  schemaVersion: '1.0'
  assetId: string
  kind: 'pbr_texture_set'
  name: string
  contentHash: string
  source: { type: string; uri?: string }
  license: string
  maps: {
    baseColor: ReferencedImageData
    normal?: ReferencedImageData
    roughness?: ReferencedImageData
    metalness?: ReferencedImageData
    ambientOcclusion?: ReferencedImageData
  }
  classification?: {
    materialClass?: string
    tags?: string[]
    recommendedRoles?: string[]
  }
  realWorldSizeMeters?: [number, number]
  defaults?: {
    baseColorTint?: [number, number, number]
    roughness?: number
    metallic?: number
    normalScale?: number
    uvScale?: [number, number]
  }
  createdAt: string
}

export interface BehaviorsSection {
  physics?: unknown
  scripts?: unknown
  animation?: unknown
  [key: string]: unknown
}

export interface EditorMetadata {
  version?: string
  /** 场景版本号，随 save/load 持久化，供 AI 生成/加载后保持 revision 连续性 */
  revision?: number
  groups?: Record<string, EditorGroup>
  /** 手动登记的楼层标高（世界 Y，米），包括尚未绘制构件的楼层。 */
  levelElevations?: number[]
  view?: EditorView
  agent?: AgentMetadata
}

export interface EditorGroup {
  name: string
  elements: string[]
  /** 编辑器语义；不参与 wild-core 几何重建。 */
  kind?: 'item'
  /** 平面所属标高相对首个部件中心的偏移，随部件升降。 */
  planeOffset?: number
  /** 物品目录中的来源 id，便于整体编辑和后续替换。 */
  sourceItemId?: string
}

export interface EditorView {
  camera?: {
    position: [number, number, number]
    target: [number, number, number]
  }
}

export interface AgentMetadata {
  generatedBy?: string
  lastPrompt?: string
}

export interface InstanceRef {
  id?: string
  ref: string
  position: [number, number, number]
  rotation?: [number, number, number]
  scale?: [number, number, number]
  materialOverride?: Record<string, string>
}

export interface Placement {
  id: string
  template: string
  region?: unknown
  spacing?: number
  [key: string]: unknown
}

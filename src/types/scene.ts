/**
 * 场景文档类型定义
 * 
 * 定义前端场景状态相关的类型：
 * - SceneDocument: 场景文档（Blueprint + revision + dirty 状态）
 * - ReconstructedEntity: wild-core 重建后的几何数据
 * - MeshData: 网格数据（位置、法线、UV、索引）
 * - SceneSummary: 场景摘要（用于 Agent 快速了解场景状态）
 */

import type { Blueprint, EmbeddedImageData, TextureImageData } from './blueprint'
import type { ComponentCompilationMapping } from 'wild-core/compiler'
import type { InteractiveElementBehavior, TextLabel } from 'wild-core/types'
import type { RenderMaterialDescriptor } from 'wild-core/materials'
import type { ValidationIssue } from './scenePatch'

export interface SceneDocument {
  id: string
  name: string
  revision: number
  savedRevision?: number
  blueprint: Blueprint
  dirty: boolean
  savedAt?: number
}

export type EditMotion =
  | { kind: 'place'; ids: string[]; pivot?: [number, number, number] }
  | { kind: 'rotate'; ids: string[]; pivot?: [number, number, number] }

export interface SceneEditPreview {
  blueprint: Blueprint
  motion?: EditMotion
  startedAt: number
}

/**
 * wild-core 重建后的完整实体
 *
 * 对应 wild-core/primitive 公开的 ReconstructedEntity 类型。
 * materialParams 和 boundingBox 在 wild-core 中始终存在
 */
export interface ReconstructionBounds {
  min: [number, number, number]
  max: [number, number, number]
}

export interface ReconstructionObservation {
  sourceId: string
  sourceType: string
  renderedElementIds: string[]
  meshCount: number
  status: 'ok' | 'warning' | 'error'
  expectedRelation: 'self' | 'attached_to_parent' | 'covers_walls'
  targetId?: string
  expectedBounds?: ReconstructionBounds
  actualBounds?: ReconstructionBounds
  separation?: number
  message?: string
}

export interface ReconstructionReport {
  observations: ReconstructionObservation[]
  errorCount: number
  warningCount: number
}

export interface ReconstructedEntity {
  validationIssues?: ValidationIssue[]
  hiddenElementIds?: string[]
  meshes: MeshData[]
  materialParams: MaterialParams[]
  boundingBox: BoundingBox
  physics?: unknown
  scripts?: unknown[]
  animation?: unknown
  diagnostics: EngineDiagnostic[]
  reconstructionReport: ReconstructionReport
  /** 组合构件与临时 Core 元素的双向映射，不会写回 Blueprint。 */
  componentMapping: ComponentCompilationMapping
}

/**
 * 网格数据
 *
 * 字段名与 wild-core/primitive 公开的 MeshData 保持一致。
 */
export interface MeshData {
  /** Worker 预计算的渲染复用键，仅属于本次重建结果，不写入蓝图。 */
  renderSignature?: string
  id?: string
  elementId?: string
  geometry: Float32Array
  normals?: Float32Array
  uvs?: Float32Array
  indices?: Uint32Array
  vertexColors?: Float32Array
  visualOnly?: boolean
  plantCoverLod?: import('wild-core/primitive').MeshData['plantCoverLod']
  materialRef: string
  transform: {
    position: [number, number, number]
    rotation: [number, number, number]
    scale: [number, number, number]
  }
  patternMortarColor?: [number, number, number]
  interactive?: boolean
  interaction?: InteractiveElementBehavior
  draggable?: boolean
  label?: TextLabel
}

/**
 * 材质参数
 * 匹配 wild-core 的 MaterialParams
 */
export interface MaterialParams {
  baseColor: [number, number, number]
  roughness: number
  metallic: number
  albedo: number
  emissive: [number, number, number]
  opacity: number
  effects?: unknown[]
  lightingCondition?: string
  embeddedImage?: EmbeddedImageData
  textures?: {
    baseColor?: TextureImageData
    normal?: TextureImageData
    roughness?: TextureImageData
    metalness?: TextureImageData
    ambientOcclusion?: TextureImageData
  }
  normalScale?: number
  uvScale?: [number, number]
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
  procedural?: import('wild-core/types').ProceduralMaterial
  renderDescriptor: RenderMaterialDescriptor
}

export interface EngineDiagnostic {
  level: 'info' | 'warning' | 'error'
  code: string
  message: string
  category?: 'schema_contract' | 'coordinate_frame' | 'level_continuity'
    | 'host_relation' | 'coverage_geometry' | 'compiler_geometry'
    | 'core_geometry' | 'renderer_only' | 'model_instruction'
  repairLayer?: 'validator' | 'compiler' | 'core' | 'renderer'
  elementId?: string
  elementType?: string
  expectedBounds?: ReconstructionBounds
  actualBounds?: ReconstructionBounds
}

export interface BoundingBox {
  min: [number, number, number]
  max: [number, number, number]
}

export interface SceneSummary {
  elements_count: number
  types: string[]
  bbox?: BoundingBox
  materials?: string[]
}

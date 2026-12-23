/**
 * ScenePatch 应用逻辑
 * 
 * 实现 ScenePatch 到 Blueprint 的应用：
 * - applyPatchToBlueprint(): 将 patch 应用到 Blueprint 副本
 * - applyOperation(): 应用单个操作（内部函数）
 * - createPatch(): 创建 ScenePatch 对象的辅助函数
 * 
 * 支持的操作类型：
 * - add_element / update_element / remove_element
 * - upsert_material
 * - add_template / update_template / remove_template
 * - add_instance / add_placement
 * - set_behaviors / set_editor_meta
 * 
 * 这是 ScenePatch 协议的核心实现，确保所有修改都正确应用到 Blueprint。
 */

import type { Blueprint } from '../types/blueprint'
import type { ScenePatch, SceneOperation, AddComponentOperation, RemoveElementOperation, RemoveComponentOperation } from '../types/scenePatch'
import type { PhysicsData, WallParams } from 'wild-core/types'
import { deepClone } from '../utils/common'
import { buildGeometryRelationIndex, collectGeometryDependents } from 'wild-core/relationships'
import { expandItemSelection } from './itemGroups'
import { resolveSceneDesign } from './compileSceneComponents'

export function createGeometryRemovalOperations(
  blueprint: Blueprint,
  selectedIds: readonly string[],
): Array<RemoveElementOperation | RemoveComponentOperation> {
  const elementIds = new Set(blueprint.geometry.elements.map(item => item.id))
  const componentIds = new Set(blueprint.geometry.components?.map(item => item.id))
  return [...new Set(expandItemSelection(blueprint, selectedIds))].flatMap((id): Array<RemoveElementOperation | RemoveComponentOperation> => {
    if (elementIds.has(id)) return [{ op: 'remove_element', id }]
    if (componentIds.has(id)) return [{ op: 'remove_component', id }]
    return []
  })
}

/** 删除宿主及依附构件，并清理随之失效的排布、物理约束和编辑分组。 */
function removeGeometry(blueprint: Blueprint, id: string) {
  const idsToRemove = collectGeometryDependents(buildGeometryRelationIndex(blueprint.geometry), [id])
  blueprint.geometry.elements = blueprint.geometry.elements.filter(item => !idsToRemove.has(item.id))
  if (blueprint.geometry.components) {
    blueprint.geometry.components = blueprint.geometry.components.filter(item => !idsToRemove.has(item.id))
  }
  if (blueprint.geometry.placements) {
    blueprint.geometry.placements = blueprint.geometry.placements.filter(placement => !idsToRemove.has(placement.id))
  }
  const physics = blueprint.behaviors?.physics as PhysicsData | undefined
  if (physics?.constraints) {
    physics.constraints = physics.constraints.filter(constraint => !idsToRemove.has(constraint.target))
  }
  for (const [groupId, group] of Object.entries(blueprint.editor?.groups || {})) {
    group.elements = group.elements.filter(elementId => !idsToRemove.has(elementId))
    if (group.elements.length === 0 && blueprint.editor?.groups) delete blueprint.editor.groups[groupId]
  }
}

export function applyPatchToBlueprint(blueprint: Blueprint, patch: ScenePatch): Blueprint {
  const newBlueprint = deepClone(blueprint)

  for (const op of patch.operations) {
    const placement = patch.source === 'user' && newBlueprint.levels && op.op === 'add_component'
    applyOperation(newBlueprint, placement ? anchorPlacedOpening(newBlueprint, op) : op)
  }

  return newBlueprint
}

// 2D 和 3D 放置预览都返回世界底高。落到楼层直墙时，保存相对墙底的距离以跟随层高修改。
function anchorPlacedOpening(blueprint: Blueprint, op: AddComponentOperation): AddComponentOperation {
  const { component } = op
  if ((component.type !== 'door' && component.type !== 'window' && component.type !== 'bay_window') || !component.from) return op
  const wall = blueprint.geometry.elements.find(item => item.id === component.parentWall)
  if (wall?.type !== 'wall' || typeof wall.level !== 'string') return op
  const curve = wall.curve as WallParams['curve']
  if (curve && (Array.isArray(curve) ? curve : [curve]).some(part => part.type !== 'line')) return op
  const base = resolveSceneDesign(blueprint).elevations[wall.level]
  if (base === undefined || component.from[1] < base) return op
  const { from: [offset, bottom, normalOffset], ...opening } = component
  const anchor = { horizontal: 'start', offset, sillHeight: bottom - base, normalOffset }
  return { ...op, component: { ...opening, anchor } as unknown as AddComponentOperation['component'] }
}

function applyOperation(blueprint: Blueprint, op: SceneOperation) {
  switch (op.op) {
    case 'update_level': {
      if (!blueprint.levels || !Object.hasOwn(blueprint.levels, op.id)) throw new Error(`楼层 ${op.id} 不存在`)
      if (!Number.isFinite(op.height) || op.height <= 0) throw new Error('层高必须大于零')
      blueprint.levels[op.id]!.height = op.height
      break
    }

    case 'add_element':
      blueprint.geometry.elements.push(op.element)
      break

    case 'update_element': {
      const element = blueprint.geometry.elements.find(e => e.id === op.id)
      if (element) {
        Object.assign(element, op.changes)
      }
      break
    }

    case 'remove_element':
      removeGeometry(blueprint, op.id)
      break

    case 'add_component':
      if (!blueprint.geometry.components) {
        blueprint.geometry.components = []
      }
      blueprint.geometry.components.push(op.component)
      break

    case 'update_component': {
      const component = blueprint.geometry.components?.find(item => item.id === op.id)
      if (component) {
        for (const [key, value] of Object.entries(op.changes)) {
          if (value === undefined) {
            delete (component as unknown as Record<string, unknown>)[key]
          } else {
            (component as unknown as Record<string, unknown>)[key] = value
          }
        }
      }
      break
    }

    case 'remove_component':
      removeGeometry(blueprint, op.id)
      break

    case 'upsert_material':
      if (!blueprint.materials) {
        blueprint.materials = {}
      }
      blueprint.materials[op.name] = op.material
      break

    case 'tune_material': {
      const materialField = op.material_field || 'material'
      const element = blueprint.geometry.elements.find(item => item.id === op.id)
      const component = blueprint.geometry.components?.find(item => item.id === op.id)
      const target = (element || component) as unknown as Record<string, unknown> | undefined
      const sourceName = target?.[materialField]
      const source = typeof sourceName === 'string' ? blueprint.materials?.[sourceName] : undefined
      if (target && source && !blueprint.materials?.[op.new_name]) {
        if (!blueprint.materials) blueprint.materials = {}
        blueprint.materials[op.new_name] = { ...source, ...op.changes }
        target[materialField] = op.new_name
      }
      break
    }

    case 'upsert_asset':
      if (!blueprint.assets) {
        blueprint.assets = {}
      }
      blueprint.assets[op.asset_id] = op.asset
      break

    case 'add_template':
      if (!blueprint.geometry.templates) {
        blueprint.geometry.templates = {}
      }
      blueprint.geometry.templates[op.name] = op.template
      break

    case 'update_template': {
      if (blueprint.geometry.templates && blueprint.geometry.templates[op.name]) {
        Object.assign(blueprint.geometry.templates[op.name], op.changes)
      }
      break
    }

    case 'remove_template':
      if (blueprint.geometry.templates) {
        delete blueprint.geometry.templates[op.name]
      }
      break

    case 'add_instance':
      if (!blueprint.geometry.instances) {
        blueprint.geometry.instances = []
      }
      blueprint.geometry.instances.push(op.instance)
      break

    case 'add_placement':
      if (!blueprint.geometry.placements) {
        blueprint.geometry.placements = []
      }
      blueprint.geometry.placements.push(op.placement)
      break

    case 'set_behaviors':
      if (!blueprint.behaviors) {
        blueprint.behaviors = {}
      }
      Object.assign(blueprint.behaviors, op.changes)
      break

    case 'set_editor_meta':
      if (!blueprint.editor) {
        blueprint.editor = {}
      }
      Object.assign(blueprint.editor, op.changes)
      break

    default:
      console.warn('未知操作类型', op)
  }
}

export function createPatch(
  baseRevision: number,
  operations: SceneOperation[],
  source: 'user' | 'agent' | 'system' = 'user',
  requiresConfirmation = false,
  summary?: string
): ScenePatch {
  return {
    type: 'scene_patch',
    patch_id: `patch_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
    base_revision: baseRevision,
    source,
    mode: 'apply',
    requires_confirmation: requiresConfirmation,
    operations,
    summary
  }
}

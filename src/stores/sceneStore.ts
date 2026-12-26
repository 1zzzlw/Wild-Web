/**
 * 场景状态管理 Store
 * 
 * 管理当前编辑的场景文档，包括：
 * - document: 场景文档（Blueprint + revision + dirty 状态）
 * - reconstructed: wild-core 重建后的几何数据
 * - validationIssues: Blueprint 校验问题列表
 * 
 * 核心方法：
 * - loadBlueprint(): 加载 Blueprint
 * - applyPatch(): 应用 ScenePatch（包含 revision 检查、校验、重建）
 * - reconstruct(): 调用 wild-core 重建场景
 * - validate(): 校验 Blueprint 合法性
 * - exportWild(): 导出 .wild 文件
 * 
 * 这是整个编辑器最核心的 Store，所有场景修改都通过这里。
 */
import { defineStore } from 'pinia'
import { ref, shallowRef, computed, toRaw, watch } from 'vue'
import type { EditMotion, SceneDocument, ReconstructedEntity, SceneEditPreview } from '../types/scene'
import type { Blueprint } from '../types/blueprint'
import type { ScenePatch, ValidationIssue } from '../types/scenePatch'
import { applyPatchToBlueprint } from '../wild/scenePatch'
import { validateBlueprint } from '../wild/sceneValidator'
import { hasSceneDesign, resolveSceneDesign } from '../wild/compileSceneComponents'
import { readSceneBlueprint } from '../wild/blueprintInput'
import { normalizeBlueprintInput } from 'wild-core/primitive'
import { upgradePlacedCatalogMirrors } from '../wild/catalogMirrorCompatibility'
import { deepClone } from '../utils/common'
import { useHistoryStore } from './historyStore'
import { useSelectionStore } from './selectionStore'
import { buildGeometryRelationIndex } from 'wild-core/relationships'
import { cancelPendingReconstruction, clearReconstructionCache, reconstructScene } from '../renderer/reconstructionClient'
import { clearTextureLoadRecords } from '../renderer/textureLoadMonitor'
import { getBlueprintTransfer, performanceSession, recordBlueprintTransfer } from '../renderer/performanceSession'
import { useAuthStore } from './authStore'
import { useAgentStore } from './agentStore'
import { ElMessage } from 'element-plus'

export function compactSceneName(name: string): string {
  const firstClause = String(name).trim().replace(/\s+/g, ' ').split(/[：:，,；;。]/, 1)[0]?.trim() || '未命名建筑'
  return [...firstClause].slice(0, 24).join('')
}

export const useSceneStore = defineStore('scene', () => {
  // 当前编辑的场景文档
  const document = ref<SceneDocument | null>(null)
  // 重建结果整体替换；几何数组和材质参数不参与深层响应式编辑。
  const reconstructed = shallowRef<ReconstructedEntity | null>(null)
  const editPreview = shallowRef<SceneEditPreview | null>(null)
  const validationIssues = ref<ValidationIssue[]>([])
  const isReconstructing = ref(false)
  const isLoading = ref(false)
  const isCommitting = ref(false)
  const isLocked = computed(() => {
    const agent = useAgentStore()
    return Boolean(agent.sessions.find(item => item.session_id === agent.currentSessionId)?.locked)
  })
  const canModify = computed(() => useAuthStore().canEdit && !isLocked.value && !isCommitting.value && !isLoading.value && !isReconstructing.value)
  const canModifyManually = computed(() => canModify.value && useAuthStore().hasQuota('operations'))
  let reconstructionRequest = 0
  let nextDocumentId = 0
  watch(() => useAuthStore().user?.id, () => {
    cancelReconstruction()
    clearReconstructionCache()
  })
  const relationIndex = computed(() => buildGeometryRelationIndex(document.value?.blueprint.geometry || {}))
  const resolvedDesign = computed(() => document.value && resolveSceneDesign(document.value.blueprint))
  const resolvedBlueprint = computed(() => resolvedDesign.value?.blueprint ?? null)
  function reconcileSelection() { useSelectionStore().retainSelection(new Set(relationIndex.value.items.keys())) }

  // 创建一个新的空场景文档，用来初始化和新建
  function createEmptyDocument(): SceneDocument {
    return {
      id: `scene_${Date.now()}_${++nextDocumentId}`,
      name: '未命名建筑',
      revision: 1,
      blueprint: {
        meta: {
          version: '1.0',
          type: 'building',
          name: '未命名建筑'
        },
        geometry: {
          elements: []
        },
        materials: {},
        behaviors: {}
      },
      dirty: false
    }
  }

  function resetToEmpty() {
    cancelReconstruction()
    clearTextureLoadRecords()
    reconstructed.value = null
    editPreview.value = null
    validationIssues.value = []
    isLoading.value = false
    document.value = createEmptyDocument()
    useSelectionStore().clearSelection()
    useSelectionStore().setHovered(null)
  }

  // 加载蓝图文件，导入文件
  // revision 参数可选：AI 生成/会话内刷新时传入当前 revision 以保持版本连续性，
  // 否则回退到蓝图 editor 元数据中的记录（无则从 1 开始），保证后续 patch base_revision 匹配。
  async function loadBlueprint(bp: Blueprint, name?: string, revision?: number, persisted = true): Promise<boolean> {
    try {
      readSceneBlueprint(bp)
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : String(error))
      return false
    }
    cancelReconstruction()
    const normalizedBlueprint = upgradePlacedCatalogMirrors(normalizeBlueprintInput(bp) as Blueprint)
    normalizedBlueprint.geometry.elements ??= []
    const session = performanceSession.value
    const transfer = session && getBlueprintTransfer(bp)
    if (session && transfer) recordBlueprintTransfer(normalizedBlueprint, session, transfer)
    const sceneName = compactSceneName(normalizedBlueprint.meta?.name || name || '未命名建筑')
    normalizedBlueprint.meta = { ...normalizedBlueprint.meta, name: sceneName }
    const editorRevision = typeof normalizedBlueprint.editor?.revision === 'number'
      ? normalizedBlueprint.editor.revision
      : undefined
    document.value = {
      id: `scene_${Date.now()}_${++nextDocumentId}`,
      name: sceneName,
      revision: revision ?? editorRevision ?? 1,
      savedRevision: persisted ? revision ?? editorRevision ?? 1 : undefined,
      blueprint: normalizedBlueprint,
      dirty: false
    }
    validationIssues.value = []
    useSelectionStore().clearSelection()
    useSelectionStore().setHovered(null)
    return await reconstruct()
  }

  async function applyPatch(patch: ScenePatch, historyGroup?: string, motion?: EditMotion): Promise<boolean> {
    if (!canModify.value) {
      if (isLocked.value) ElMessage.warning('蓝图已锁定，请先由管理员解锁')
      return false
    }
    if (!document.value) {
      console.error('无场景文档，无法应用 patch')
      return false
    }

    // 检查 revision
    if (patch.base_revision !== document.value.revision) {
      console.error('Patch revision 不匹配', {
        expected: document.value.revision,
        received: patch.base_revision
      })
      return false
    }

    isCommitting.value = true
    const targetDocument = document.value
    try {
      const before = deepClone(document.value.blueprint)
      // 应用到副本
      const newBlueprint = normalizeBlueprintInput(
        applyPatchToBlueprint(document.value.blueprint, patch)
      ) as Blueprint

      const metadataOnly = patch.operations.every(operation => operation.op === 'set_editor_meta')
      const ids = patch.operations.flatMap(operation => {
        if (operation.op === 'add_element') return [operation.element.id]
        if (operation.op === 'add_component') return [operation.component.id]
        return []
      })
      const accountId = useAuthStore().user?.id
      editPreview.value = {
        blueprint: newBlueprint,
        motion: motion ?? (ids.length && patch.source === 'user' ? { kind: 'place', ids } : undefined), startedAt: performance.now()
      }
      const entity = metadataOnly && reconstructed.value ? reconstructed.value : await prepareEdit(newBlueprint)
      if (!entity || document.value !== targetDocument || useAuthStore().user?.id !== accountId) return false
      if (!metadataOnly && (hasSceneDesign(newBlueprint) || hasSceneDesign(before))) {
        // 老草稿可以逐项修复。新增冲突必须在写入历史和递增版本之前拒绝。
        const conflict = entity.validationIssues?.find(issue => issue.level === 'error'
          && !validationIssues.value.some(old => old.level === 'error' && old.elementId === issue.elementId
            && old.path === issue.path && old.message === issue.message))
        if (conflict) {
          ElMessage.error(conflict.message)
          return false
        }
      }
      // 草稿已有错误也允许继续修改；重建问题保留在诊断中，不撤销用户编辑。
      document.value.blueprint = newBlueprint
      reconcileSelection()
      document.value.revision++
      document.value.dirty = true

      useHistoryStore().push({
        label: patch.summary || '修改场景',
        before,
        after: deepClone(newBlueprint),
        patch,
        timestamp: Date.now(),
        group: historyGroup,
      })
      reconstructed.value = entity
      if (!metadataOnly) validationIssues.value = [...(entity.validationIssues || [])]
      return true
    } catch (error) {
      console.error('应用 patch 失败', error)
      return false
    } finally {
      editPreview.value = null
      isCommitting.value = false
    }
  }

  /** 恢复历史快照，不再次写入历史记录。 */
  async function restoreBlueprint(bp: Blueprint): Promise<boolean> {
    if (!canModifyManually.value) return false
    if (!document.value) return false
    const normalizedBlueprint = upgradePlacedCatalogMirrors(normalizeBlueprintInput(deepClone(bp)) as Blueprint)
    const targetDocument = document.value
    isCommitting.value = true
    const accountId = useAuthStore().user?.id
    editPreview.value = { blueprint: normalizedBlueprint, startedAt: performance.now() }
    try {
      const entity = await prepareEdit(normalizedBlueprint)
      if (!entity || document.value !== targetDocument || useAuthStore().user?.id !== accountId) return false
      document.value.blueprint = normalizedBlueprint
      reconcileSelection()
      document.value.revision++
      document.value.dirty = true
      reconstructed.value = entity
      validationIssues.value = [...(entity.validationIssues || [])]
      return true
    } finally {
      editPreview.value = null
      isCommitting.value = false
    }
  }

  async function prepareEdit(blueprint: Blueprint): Promise<ReconstructedEntity | undefined> {
    clearTextureLoadRecords()
    try {
      return await reconstructScene(blueprint)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) console.error('编辑重建失败', error)
      return undefined
    }
  }

  async function reconstruct(bypassCache = false): Promise<boolean> {
    if (!document.value) return false

    const requestId = ++reconstructionRequest
    clearTextureLoadRecords()
    isReconstructing.value = true
    try {
      const entity = await reconstructScene(toRaw(document.value.blueprint), bypassCache)
      if (requestId !== reconstructionRequest) return false
      reconstructed.value = entity
      validationIssues.value = [...(entity.validationIssues || [])]
      return !entity.diagnostics.some(issue => issue.level === 'error')
    } catch (error) {
      if (requestId === reconstructionRequest) {
        console.error('重建失败', error)
        reconstructed.value = null
        validationIssues.value.push({ level: 'error', message: `场景重建失败：${String(error)}` })
      }
      return false
    } finally {
      if (requestId === reconstructionRequest) isReconstructing.value = false
    }
  }

  function cancelReconstruction(): void {
    reconstructionRequest++
    cancelPendingReconstruction()
    isReconstructing.value = false
  }

  // 校验当前 Blueprint，返回 ValidationIssue 列表
  function validate(blueprint = document.value?.blueprint): ValidationIssue[] {
    if (!blueprint) return []
    try {
      validationIssues.value = validateBlueprint(blueprint)
    } catch (error) {
      validationIssues.value = [{ level: 'error', message: `蓝图校验执行失败：${String(error)}` }]
    }
    return validationIssues.value
  }

  function exportWild(): string {
    if (!useAuthStore().isAdmin) return ''
    if (!document.value) return ''
    return JSON.stringify(document.value.blueprint, null, 2)
  }

  function markSaved() {
    if (document.value) {
      document.value.savedRevision = document.value.revision
      document.value.dirty = false
      document.value.savedAt = Date.now()
    }
  }

  return {
    document,
    resolvedDesign,
    resolvedBlueprint,
    relationIndex,
    reconstructed,
    editPreview,
    validationIssues,
    isReconstructing,
    isLoading,
    isCommitting,
    isLocked,
    canModify,
    canModifyManually,
    createEmptyDocument,
    resetToEmpty,
    loadBlueprint,
    applyPatch,
    restoreBlueprint,
    reconstruct,
    cancelReconstruction,
    validate,
    exportWild,
    markSaved
  }
})

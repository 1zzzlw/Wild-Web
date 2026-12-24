import { defineStore } from 'pinia'
import { computed, h, ref, toRaw, watch } from 'vue'
import { ElMessage, ElMessageBox, ElOption, ElRadio, ElRadioGroup, ElSelect } from 'element-plus'
import 'element-plus/es/components/radio/style/css'
import 'element-plus/es/components/radio-group/style/css'
import { workspaceApi } from '../services/workspaceApi'
import { agentBridge } from '../agent/agentBridge'
import { performanceSession, recordBlueprintTransfer } from '../renderer/performanceSession'
import { useAgentStore } from './agentStore'
import { useSceneStore } from './sceneStore'
import { useHistoryStore } from './historyStore'
import { useSelectionStore } from './selectionStore'
import { deepClone, generateUuid } from '../utils/common'
import type { Blueprint } from '../types/blueprint'
import { hasSceneDesign, sceneDesignError } from '../wild/compileSceneComponents'
import { validateBlueprint } from '../wild/sceneValidator'
import { parseWildBlueprint } from '../renderer/wildCoreAdapter'
import { pickSessionBlueprintMeta } from '../wild/blueprintMeta'
import { playUISound } from '../utils/uiSound'
import { useAuthStore } from './authStore'
import { listBuildingCategories } from '../services/buildingCategories'
import { readLocalSceneDraft, removeLocalSceneDraft, writeLocalSceneDraft } from './localSceneDrafts'

export const useWorkspaceStore = defineStore('workspace', () => {
  const isSaving = ref(false)
  const isImporting = ref(false)
  const sessionSearch = ref('')
  const sessionCategory = ref(-1)
  const sessionListReady = ref(false)
  const sessionListLoading = ref(false)
  const sessionListError = ref(false)
  const sessionNextCursor = ref<string | null>(null)
  const pageSessionIds = ref(new Set<string>())
  const serverSessionIds = ref(new Set<string>())
  let pageLoad: AbortController | null = null
  let sessionLoad: AbortController | null = null
  let pendingImport: { documentId: string; categoryId?: number } | undefined

  watch(() => {
    const user = useAuthStore().user
    return user ? user.id ?? 'guest' : null
  }, () => {
    pageLoad?.abort()
    pageLoad = null
    sessionListReady.value = sessionListLoading.value = sessionListError.value = false
    sessionNextCursor.value = null
    pageSessionIds.value.clear()
    serverSessionIds.value.clear()
    cancelSessionLoad()
    const agent = useAgentStore()
    agent.resetSession()
    agent.sessions = []
    pendingImport = undefined
    sessionSearch.value = ''
    sessionCategory.value = -1
  }, { flush: 'sync' })

  const visibleSessions = computed(() => {
    const agent = useAgentStore()
    const search = sessionSearch.value.toLowerCase()
    const category = sessionCategory.value
    return agent.sessions.filter(info => {
      if (pageSessionIds.value.has(info.session_id)) return true
      if (serverSessionIds.value.has(info.session_id)) {
        return !search && category === -1 && info.session_id === agent.currentSessionId
      }
      return (category === -1 || (info.category_id ?? 0) === category)
        && (!search || info.name.toLowerCase().includes(search) || info.session_id.toLowerCase().includes(search))
    }).sort((a, b) => b.created_at - a.created_at || a.session_id.localeCompare(b.session_id))
  })

  function draftKey(sessionId: string) {
    return JSON.stringify([useAuthStore().user?.id, sessionId])
  }

  function discardLocalDraft(sessionId: string) {
    return removeLocalSceneDraft(draftKey(sessionId))
  }

  let warnedAboutLocalStorage = false
  function cacheActiveDraft() {
    const doc = useSceneStore().document
    const agent = useAgentStore()
    if (!doc?.dirty || !useAuthStore().canEdit) return
    if (!agent.currentSessionId) agent.switchToSession(agent.createSession(doc.name))
    const { name, revision, savedRevision, savedAt } = doc
    void writeLocalSceneDraft(draftKey(agent.currentSessionId), {
      blueprint: toRaw(doc.blueprint), name, revision, savedRevision, savedAt,
      importCategoryId: pendingImport?.documentId === doc.id ? pendingImport.categoryId : undefined,
    }).then(persisted => {
      if (!persisted && !warnedAboutLocalStorage) {
        warnedAboutLocalStorage = true
        ElMessage.warning('浏览器无法持久缓存草稿，关闭页面前请手动保存')
      }
    })
  }

  watch([() => useSceneStore().document?.id, () => useSceneStore().document?.revision,
    () => useSceneStore().document?.dirty, () => useSceneStore().document?.savedRevision], cacheActiveDraft)

  function cancelSessionLoad() {
    sessionLoad?.abort()
    sessionLoad = null
    const scene = useSceneStore()
    scene.cancelReconstruction()
    scene.isLoading = false
  }

  function initializeEmptyScene() {
    cancelSessionLoad()
    const agent = useAgentStore()
    agent.resetSession()
    if (useAuthStore().canEdit) agent.replaceSessions(agent.sessions)
    pendingImport = undefined
    useHistoryStore().clear()
    useSceneStore().resetToEmpty()
  }

  /** 蓝图优先显示，聊天记录独立恢复；离开会话后取消未完成的加载。 */
  async function openSession(sessionId: string): Promise<boolean> {
    const scene = useSceneStore()
    if (isImporting.value || isSaving.value || scene.isCommitting) return false
    cacheActiveDraft()
    cancelSessionLoad()
    const controller = new AbortController()
    sessionLoad = controller
    scene.isLoading = true
    const agent = useAgentStore()
    const accountId = useAuthStore().user?.id
    const current = () => sessionLoad === controller && !controller.signal.aborted
      && useAuthStore().user?.id === accountId

    try {
      const draft = await readLocalSceneDraft(draftKey(sessionId))
      if (!current()) return false
      const blueprint = draft?.blueprint ?? await workspaceApi.loadSessionBlueprint(sessionId, controller.signal)
      if (!current()) return false
      const info = agent.sessions.find(item => item.session_id === sessionId)
      if (!blueprint && info?.status !== 'draft') {
        ElMessage.error('无法读取会话蓝图，请稍后重试')
        return false
      }
      const source = blueprint as unknown as Blueprint | null
      const error = source && sceneDesignError(source)
      if (error) {
        ElMessage.error(error)
        return false
      }
      // 蓝图成功读取后才切换，读取失败时继续保留原会话和画布。
      agent.switchToSession(sessionId)
      void workspaceApi.fetchSessionMessages(sessionId, controller.signal).then(messages => {
        if (messages && current()) agent.mergeMessagesForSession(sessionId, messages)
      })
      const turnsLoaded = workspaceApi.fetchSessionTurns(sessionId, controller.signal).then(turns => {
        if (turns && current()) agent.mergeTurnsForSession(sessionId, turns)
      })
      useHistoryStore().clear()
      useSelectionStore().clearSelection()
      const empty = source ? undefined : scene.createEmptyDocument()
      const loading = scene.loadBlueprint(source || empty!.blueprint, draft?.name || info?.name || empty?.name,
        draft?.revision, Boolean(source && !draft))
      const doc = scene.document!
      if (draft) {
        doc.savedRevision = draft.savedRevision
        doc.savedAt = draft.savedAt
        pendingImport = draft.importCategoryId !== undefined
          ? { documentId: doc.id, categoryId: draft.importCategoryId } : undefined
        doc.dirty = true
      } else if (source) {
        doc.savedAt = info?.updated_at
      }
      await loading
      if (!current()) return false
      void turnsLoaded.then(() => {
        if (current() && useAuthStore().canEdit) agentBridge.connect()
      })
      return true
    } finally {
      if (current()) scene.isLoading = false
    }
  }

  async function restoreSessions(append = false) {
    if (!useAuthStore().user) return
    const cursor = append ? sessionNextCursor.value : null
    if (append && (!cursor || pageLoad)) return
    pageLoad?.abort()
    const controller = new AbortController()
    pageLoad = controller
    sessionListLoading.value = true
    sessionListError.value = false
    if (!append) sessionNextCursor.value = null

    const agent = useAgentStore()
    const page = await workspaceApi.fetchSessionList({
      cursor: cursor ?? undefined,
      search: sessionSearch.value,
      category: sessionCategory.value,
    }, controller.signal)
    if (pageLoad !== controller) return
    pageLoad = null
    sessionListLoading.value = false
    if (!page) {
      sessionListError.value = true
      return
    }

    if (!sessionListReady.value) agent.replaceSessions(agent.sessions)
    const known = new Map(agent.sessions.map(info => [info.session_id, info]))
    const ids = append ? pageSessionIds.value : new Set<string>()
    for (const item of page.items) ids.add(item.session_id)
    for (const item of page.items) {
      const previous = known.get(item.session_id)
      known.set(item.session_id, {
        ...previous,
        ...item,
        filename: item.filename || undefined,
        author: item.author ?? undefined,
        style: item.style ?? undefined,
        blueprint_type: item.blueprint_type ?? undefined,
        status: previous?.status === 'generating' ? 'generating' : item.status,
      })
      serverSessionIds.value.add(item.session_id)
    }
    agent.sessions = [...known.values()]
    pageSessionIds.value = ids
    sessionNextCursor.value = page.next_cursor
    sessionListReady.value = true

  }

  function filterSessions(search: string, category: number) {
    search = search.trim()
    if (search === sessionSearch.value && category === sessionCategory.value) return
    sessionSearch.value = search
    sessionCategory.value = category
    pageSessionIds.value.clear()
    void restoreSessions()
  }

  function isServerSession(sessionId: string) {
    return serverSessionIds.value.has(sessionId)
  }

  async function saveScene(): Promise<boolean> {
    if (!useAuthStore().canEdit) return false
    const scene = useSceneStore()
    if (scene.isLocked) { ElMessage.warning('蓝图已锁定，请先由管理员解锁'); return false }
    const agent = useAgentStore()
    const doc = scene.document
    if (!doc || isSaving.value || scene.isCommitting || scene.isLoading) return false
    if (!agent.currentSessionId) agent.switchToSession(agent.createSession(doc.name))
    const sessionId = agent.currentSessionId
    const accountId = useAuthStore().user?.id
    const key = draftKey(sessionId)
    const revision = doc.revision
    const blueprint = deepClone(doc.blueprint)
    const imported = pendingImport?.documentId === doc.id ? pendingImport : undefined
    const issues = scene.validate(blueprint)
    isSaving.value = true
    try {
      const saved = await workspaceApi.syncBlueprintToBackend(
        blueprint as unknown as Record<string, unknown>, {
          sessionId, revision, baseRevision: doc.savedRevision ?? 0,
          operationId: generateUuid(), label: imported ? '导入蓝图' : '保存蓝图', categoryId: imported?.categoryId,
        },
      )
      if (useAuthStore().user?.id !== accountId) return false
      if (!saved) {
        if (scene.document === doc) doc.dirty = true
        playUISound('error')
        return false
      }
      const elements = blueprint.geometry.elements?.length || 0
      const components = blueprint.geometry.components?.length || 0
      agent.updateSessionInfo(sessionId, blueprint.meta.name || doc.name, elements + components, components)
      const savedInfo = agent.sessions.find(item => item.session_id === sessionId)
      if (savedInfo) Object.assign(savedInfo, pickSessionBlueprintMeta(blueprint.meta))
      agent.setSessionSaved(sessionId)
      if (imported) {
        const session = agent.sessions.find(item => item.session_id === sessionId)
        if (session && imported.categoryId !== undefined) session.category_id = imported.categoryId || null
        if (pendingImport === imported) pendingImport = undefined
      }
      // 保存期间可能继续编辑或切换文档，只清除与本次快照一致的未保存状态。
      if (scene.document === doc && agent.currentSessionId === sessionId) {
        if (doc.revision === revision) {
          scene.markSaved()
          await removeLocalSceneDraft(key)
        } else {
          doc.savedRevision = revision
          doc.savedAt = Date.now()
        }
      }
      const errors = issues.filter(issue => issue.level === 'error').length
      ElMessage.success(errors ? `草稿已保存到服务器，仍有 ${errors} 项校验问题` : '已保存到服务器')
      playUISound('save')
      return true
    } finally {
      isSaving.value = false
    }
  }

  async function newScene(): Promise<boolean> {
    if (!useAuthStore().canEdit) return false
    const scene = useSceneStore()
    if (isSaving.value || isImporting.value || scene.isCommitting) return false
    cacheActiveDraft()
    cancelSessionLoad()
    const agent = useAgentStore()
    agent.switchToSession(agent.createSession())
    pendingImport = undefined
    useHistoryStore().clear()
    scene.resetToEmpty()
    return true
  }

  async function importFile(file: File): Promise<boolean> {
    const auth = useAuthStore()
    if (!auth.canEdit) return false
    const accountId = auth.user?.id
    if (isImporting.value || isSaving.value || useSceneStore().isCommitting) return false
    cacheActiveDraft()
    cancelSessionLoad()
    isImporting.value = true
    try {
      const profileSession = performanceSession.value
      const text = await file.text()
      let blueprint = JSON.parse(text) as Blueprint
      // 检查文件结构，确保包含 meta 和 geometry
      if (!blueprint || !blueprint.meta || typeof blueprint.meta !== 'object' || Array.isArray(blueprint.meta)
        || !blueprint.geometry || typeof blueprint.geometry !== 'object' || Array.isArray(blueprint.geometry)) {
        throw new Error('文件缺少 meta 或 geometry 对象')
      }
      // 在切换会话、覆盖同名文件前检查引用和约束。
      const error = sceneDesignError(blueprint)
      if (error) throw new Error(error)
      if (hasSceneDesign(blueprint)) {
        blueprint = parseWildBlueprint(text)
        const conflict = validateBlueprint(blueprint).find(issue => issue.level === 'error')
        if (conflict) throw new Error(conflict.message)
      }
      if (profileSession) recordBlueprintTransfer(blueprint, profileSession, {
        source: 'file', rawBytes: file.size, encodedBytes: null, transferBytes: null, encoding: null,
      })
      const scene = useSceneStore()
      const [candidates, categories] = await Promise.all([
        workspaceApi.findBlueprintImportCandidates(file.name, blueprint), listBuildingCategories(),
      ])
      const available = candidates.find(item => !item.locked)
      const selected = ref((available || candidates[0])?.filename)
      const mode = ref(available ? 'replace' : 'copy')
      const categoryId = ref<number>()
      try {
        await ElMessageBox({
          title: candidates.length ? '已存在同名或匹配的建筑' : '导入 WILD 蓝图',
          customClass: 'blueprint-import-dialog',
          message: () => h('div', [
            h('p', { style: { overflowWrap: 'anywhere' } }, candidates.length
              ? `「${blueprint.meta.name || file.name}」匹配到 ${candidates.length} 份已有蓝图，请选择导入方式。`
              : blueprint.meta.name || file.name),
            candidates.length ? h(ElRadioGroup, {
              modelValue: mode.value,
              'onUpdate:modelValue': (value: unknown) => { mode.value = String(value) },
              style: { display: 'grid', gap: '8px', margin: '16px 0' },
              'aria-label': '导入方式',
            }, () => [
              h(ElRadio, { value: 'replace', disabled: !available }, () => '覆盖已有蓝图'),
              h(ElRadio, { value: 'copy' }, () => '另存为新会话，保留两份'),
            ]) : null,
            mode.value === 'replace' && candidates.length > 1 ? h(ElSelect, {
              modelValue: selected.value,
              'onUpdate:modelValue': (value: unknown) => { selected.value = String(value) },
              style: { width: '100%' },
              'aria-label': '选择要覆盖的蓝图',
              popperClass: 'blueprint-import-options',
            }, () => candidates.map(item => h(ElOption, {
              key: item.filename, label: `${item.filename}${item.locked ? '（已锁定）' : ''}`,
              value: item.filename, disabled: item.locked,
            }))) : null,
            h('p', { style: { marginTop: '12px', fontSize: '12px' } }, mode.value === 'replace'
              ? '确认后将覆盖服务器上的这份蓝图。'
              : '确认后将保存为服务器上的新蓝图。'),
            h('label', { style: { display: 'grid', gap: '6px', marginTop: '14px' } }, [
              '建筑分类',
              h('select', {
                class: 'building-category-select',
                value: categoryId.value ?? (mode.value === 'replace' ? -1 : 0),
                onChange: (event: Event) => {
                  const value = Number((event.target as HTMLSelectElement).value)
                  categoryId.value = value < 0 ? undefined : value
                },
              }, [
                mode.value === 'replace' ? h('option', { value: -1 }, '保留原分类') : null,
                h('option', { value: 0 }, '未分类'),
                ...categories.map(item => h('option', { value: item.id, key: item.id }, item.name)),
              ]),
            ]),
          ]),
          showCancelButton: true,
          confirmButtonText: '导入并保存',
          cancelButtonText: '取消',
          closeOnClickModal: false,
        })
      } catch { return false }
      const target = mode.value === 'replace' ? candidates.find(item => item.filename === selected.value) : undefined
      if (mode.value === 'replace' && !target) return false
      const agent = useAgentStore()
      if (target?.locked) throw new Error('蓝图已锁定，请先由管理员解锁再导入替换')
      let baseRevision: number | undefined
      if (target) {
        const existing = await workspaceApi.loadSessionBlueprint(target.session_id, undefined, target.filename) as Blueprint | null
        if (!existing) throw new Error('无法读取待覆盖蓝图，原蓝图保持不变，请稍后重试')
        baseRevision = existing.editor?.revision ?? 1
      }
      if (auth.user?.id !== accountId) return false
      const sessionId = target?.session_id || agent.createSession(blueprint.meta.name)
      const originalCreatedAt = agent.sessions.find(item => item.session_id === sessionId)?.created_at
      // 先绑定原会话和文件路径，保存及后续编辑都覆盖同一条数据库记录。
      agent.switchToSession(sessionId)
      if (target) {
        const session = agent.sessions.find(item => item.session_id === sessionId)!
        Object.assign(session, target, { created_at: originalCreatedAt ?? target.created_at })
      }
      useHistoryStore().clear()
      useSelectionStore().clearSelection()
      // 渲染蓝图文件
      const loading = scene.loadBlueprint(blueprint, file.name,
        baseRevision === undefined ? undefined : baseRevision + 1, false)
      const imported = scene.document
      if (imported) {
        imported.savedRevision = baseRevision
        pendingImport = { documentId: imported.id, categoryId: categoryId.value }
        imported.dirty = true
      }
      await loading
      if (scene.document !== imported || agent.currentSessionId !== sessionId || auth.user?.id !== accountId) return false
      cacheActiveDraft()
      const saved = await saveScene()
      if (target) {
        const [messages, turns] = await Promise.all([
          workspaceApi.fetchSessionMessages(sessionId), workspaceApi.fetchSessionTurns(sessionId),
        ])
        if (messages) agent.mergeMessagesForSession(sessionId, messages)
        if (turns) agent.mergeTurnsForSession(sessionId, turns)
      }
      return saved
    } catch (error) {
      ElMessage.error(`导入失败：${error instanceof Error ? error.message : String(error)}`)
      return false
    } finally {
      isImporting.value = false
    }
  }

  return {
    isSaving, isImporting, saveScene, newScene, importFile, openSession, discardLocalDraft,
    initializeEmptyScene, restoreSessions, filterSessions, isServerSession, visibleSessions, sessionSearch, sessionCategory,
    sessionListReady, sessionListLoading, sessionListError, sessionNextCursor,
  }
})

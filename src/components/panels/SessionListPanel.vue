<template>
  <div ref="panel" class="session-list-panel">
    <p v-if="scene.document?.dirty" class="session-save-notice" role="status">
      <el-icon>
        <WarningFilled />
      </el-icon>当前修改保留在此浏览器，点击「保存」可更新服务器蓝图。
    </p>
    <div class="session-picker-tools">
      <el-input v-model="searchQuery" placeholder="搜索会话名称或 ID" maxlength="255" :prefix-icon="Search" clearable
        aria-label="搜索会话" />
      <el-button v-if="auth.canEdit" type="primary" :disabled="busy" @click="workspace.newScene()">
        <el-icon>
          <Plus />
        </el-icon><span>新建会话</span>
      </el-button>
    </div>
    <label class="session-category-filter">
      <span>分类</span>
      <select v-model.number="categoryFilter" class="building-category-select">
        <option :value="-1">全部</option>
        <option :value="0">未分类</option>
        <option v-for="category in categories" :key="category.id" :value="category.id">{{ category.name }}</option>
      </select>
    </label>
    <p v-if="categoriesError" class="session-category-error" role="status">{{ categoriesError }}</p>
    <div class="session-list-hint">
      <span>已显示 {{ workspace.visibleSessions.length }} 个会话</span>
      <span>按创建时间排序</span>
    </div>
    <div class="session-cards" aria-label="会话列表">
      <div v-for="session in workspace.visibleSessions" :key="session.session_id"
        :class="['session-card', { 'session-active': session.session_id === agentStore.currentSessionId }]">
        <button type="button" class="session-select"
          :aria-current="session.session_id === agentStore.currentSessionId ? 'true' : undefined"
          :disabled="editingInProgress" @click="selectSession(session.session_id)">
          <span :class="['header-dot', `dot-${session.status}`]"></span>
          <span class="session-card-body">
            <span class="session-name-row">
              <span class="session-name" :title="session.name">{{ session.name || '新建筑' }}</span>
              <span class="session-category">{{categories.find(category => category.id === session.category_id)?.name
                || '未分类' }}</span>
              <el-icon v-if="session.session_id === agentStore.currentSessionId" aria-label="当前会话">
                <Check />
              </el-icon>
            </span>
            <span v-if="sessionMetaTags(session).length" class="session-meta-tags" aria-label="蓝图元信息">
              <span v-for="tag in sessionMetaTags(session)" :key="tag.key"
                :class="['session-meta-tag', `meta-${tag.key}`]" :title="tag.title">
                <span class="session-meta-label">{{ tag.label }}</span>
                <span class="session-meta-value">{{ tag.value }}</span>
              </span>
            </span>
            <span class="session-presence"
              :class="{ occupied: presence.operatorsBySession[session.session_id]?.length }">
              {{ sessionPresenceText(session.session_id) }}
            </span>
            <span class="session-meta">
              <span>{{ statusLabel(session.status) }}</span>
              <span v-if="session.locked">已锁定</span>
              <span v-if="session.elements_count || session.components_count">{{ session.elements_count || 0 }}
                个元素</span>
              <span :title="new Date(session.created_at).toLocaleString('zh-CN')">创建于 {{
                formatRelativeTime(session.created_at) }}</span>
            </span>
            <span class="session-id" :title="session.session_id">{{ session.session_id }}</span>
          </span>
        </button>
        <el-dropdown v-if="auth.canEdit" trigger="click" placement="bottom-end" popper-class="session-menu">
          <button type="button" class="menu-trigger" :aria-label="`管理会话：${session.name || '新建筑'}`">···</button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item :disabled="session.locked" @click="renameSession(session)">重命名</el-dropdown-item>
              <el-dropdown-item v-if="session.filename"
                :disabled="session.locked || busy || assigning || !!categoriesError"
                @click="assignCategory(session)">更改分类</el-dropdown-item>
              <el-dropdown-item v-if="!session.filename || auth.isAdmin" :disabled="session.locked || busy"
                @click="deleteSession(session.session_id)" class="danger-item">删除</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
      <div v-if="workspace.sessionListLoading" class="session-empty" role="status">正在加载会话…</div>
      <el-button v-else-if="workspace.sessionListError"
        @click="workspace.restoreSessions(!!workspace.sessionNextCursor)">
        加载失败，点击重试
      </el-button>
      <div v-else-if="workspace.sessionNextCursor" ref="pageEnd" class="session-page-end">
        <el-button text @click="workspace.restoreSessions(true)">加载更多会话</el-button>
      </div>
      <div v-else-if="workspace.sessionListReady && workspace.visibleSessions.length === 0" class="session-empty">
        {{ searchQuery.trim() || categoryFilter !== -1 ? '没有符合条件的会话' : '暂无会话' }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, h, onActivated, onMounted, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Check, Plus, Search, WarningFilled } from '@element-plus/icons-vue'
import { useAgentStore, formatRelativeTime } from '../../stores/agentStore'
import { agentBridge } from '../../agent/agentBridge'
import type { SessionInfo } from '../../types/agent'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { workspaceApi } from '../../services/workspaceApi'
import { listBuildingCategories, type BuildingCategory } from '../../services/buildingCategories'
import { useAuthStore } from '../../stores/authStore'
import { useSceneStore } from '../../stores/sceneStore'
import { usePresenceStore } from '../../extensions/presence/store'
import { blueprintTypeLabel, pickSessionBlueprintMeta } from '../../wild/blueprintMeta'
const auth = useAuthStore()
const scene = useSceneStore()
const presence = usePresenceStore()

const agentStore = useAgentStore()
const workspace = useWorkspaceStore()
const editingInProgress = computed(() => workspace.isSaving || workspace.isImporting || scene.isCommitting)
const busy = computed(() => editingInProgress.value || scene.isLoading)
const searchQuery = ref(workspace.sessionSearch)
const categoryFilter = ref(workspace.sessionCategory)
const panel = ref<HTMLElement | null>(null)
const pageEnd = ref<HTMLElement | null>(null)
const categories = ref<BuildingCategory[]>([])
const categoriesError = ref('')
const assigning = ref(false)
let loadingCategories = false
async function loadCategories() {
  if (loadingCategories) return
  loadingCategories = true
  categoriesError.value = ''
  try { categories.value = await listBuildingCategories() }
  catch { categoriesError.value = '建筑分类暂不可用' }
  finally { loadingCategories = false }
}
onMounted(() => {
  void loadCategories()
  if (!workspace.sessionListLoading) void workspace.restoreSessions()
})
onActivated(loadCategories)
function applyFilters() {
  workspace.filterSessions(searchQuery.value, categoryFilter.value)
  panel.value?.closest('.dock-content')?.scrollTo({ top: 0 })
}
watch(searchQuery, (_, __, onCleanup) => {
  const timer = window.setTimeout(applyFilters, 250)
  onCleanup(() => window.clearTimeout(timer))
})
watch(categoryFilter, applyFilters)
watch(pageEnd, (target, _, onCleanup) => {
  if (!target) return
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) void workspace.restoreSessions(true)
  }, { root: target.closest('.dock-content'), rootMargin: '0px 0px 48px 0px' })
  observer.observe(target)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

async function assignCategory(session: SessionInfo) {
  const categoryId = ref(session.category_id ?? 0)
  try {
    await ElMessageBox({
      title: '更改建筑分类',
      message: () => h('label', { style: { display: 'grid', gap: '6px' } }, [
        session.name || '建筑',
        h('select', {
          class: 'building-category-select',
          value: categoryId.value,
          onChange: (event: Event) => { categoryId.value = Number((event.target as HTMLSelectElement).value) },
        }, [
          h('option', { value: 0 }, '未分类'),
          ...categories.value.map(category => h('option', { value: category.id, key: category.id }, category.name)),
        ]),
      ]),
      showCancelButton: true,
      confirmButtonText: '保存',
      cancelButtonText: '取消',
    })
  } catch { return }
  const next = categoryId.value || null
  if (next === (session.category_id ?? null)) return
  assigning.value = true
  try {
    if (!await workspaceApi.updateSessionMeta(session.session_id, { category_id: next })) return
    const current = agentStore.sessions.find(item => item.session_id === session.session_id)
    if (current) current.category_id = next
    if (workspace.sessionCategory !== -1) void workspace.restoreSessions()
    ElMessage.success('已更新建筑分类')
  } finally { assigning.value = false }
}

async function selectSession(sessionId: string) {
  if (editingInProgress.value || sessionId === agentStore.currentSessionId) return
  if (await workspace.openSession(sessionId)) {
    const name = agentStore.sessions.find(item => item.session_id === sessionId)?.name || '未命名建筑'
    if (auth.canEdit) agentStore.addSystemMessage(`✅ 已切换到: ${name}`)
  }
}

async function deleteSession(sessionId: string) {
  try {
    await ElMessageBox.confirm(
      '删除后将永久移除该会话、对话记录、AI 生成任务记录及蓝图文件，不可恢复。确定继续？',
      '确认删除',
      { confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    return
  }
  if (busy.value) return
  const deleted = await workspaceApi.deleteSession(sessionId)
  if (!deleted.ok) {
    ElMessage.error(deleted.error || '服务器删除失败，会话仍然保留')
    return
  }
  const wasCurrentSession = sessionId === agentStore.currentSessionId
  agentBridge.forgetSession(sessionId)
  void workspace.discardLocalDraft(sessionId)
  agentStore.removeSession(sessionId)
  void workspace.restoreSessions()
  if (wasCurrentSession) {
    scene.document = null
    await workspace.openSession(agentStore.currentSessionId)
  }
  ElMessage.success('会话已删除')
}

async function renameSession(session: SessionInfo) {
  try {
    const { value } = await ElMessageBox.prompt('请输入新的会话名称', '重命名会话', {
      inputValue: session.name,
      customClass: 'session-rename-dialog',
      inputValidator: value => Boolean(value?.trim()) || '会话名称不能为空',
      confirmButtonText: '保存',
      cancelButtonText: '取消',
    })
    const name = value.trim()
    if (name === session.name) return
    if ((session.filename || workspace.isServerSession(session.session_id))
      && !await workspaceApi.updateSessionMeta(session.session_id, { name })) return
    agentStore.renameSession(session.session_id, name)
    if (workspace.sessionSearch) void workspace.restoreSessions()
  } catch {
    // 用户取消
  }
}

function sessionMetaTags(session: SessionInfo) {
  const meta = pickSessionBlueprintMeta({
    author: session.author,
    style: session.style,
    type: session.blueprint_type,
  })
  const tags: Array<{ key: string; label: string; value: string; title: string }> = []
  if (meta.author) tags.push({ key: 'author', label: '作者', value: meta.author, title: `作者：${meta.author}` })
  if (meta.blueprint_type) {
    const label = blueprintTypeLabel(meta.blueprint_type)
    tags.push({ key: 'type', label: '类型', value: label, title: `类型：${label}` })
  }
  if (meta.style) tags.push({ key: 'style', label: '风格', value: meta.style, title: `风格：${meta.style}` })
  return tags
}

function statusLabel(status: SessionInfo['status']) {
  return { saved: '已保存', draft: '草稿', generating: '生成中' }[status]
}

function sessionPresenceText(sessionId: string) {
  if (!presence.isConnected) return '使用状态未连接'
  if (!presence.sessionActivitySupported) return '使用状态暂不可用'
  const operators = presence.operatorsBySession[sessionId] || []
  if (!operators.length) return '空闲 · 无人操作'
  const labels = { active: '操作中', idle: '空闲', generating: '生成中' }
  return operators.map(client => `${client.username || client.display_name} · ${labels[client.activity || 'idle']}`).join('；')
}
</script>

<style scoped>
.session-list-panel {
  padding: 12px;
}

.session-select:disabled {
  cursor: wait;
}

.session-category-filter {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  font-size: 12px;
  color: var(--studio-muted);
}

.session-category-filter select {
  flex: 1;
}

.session-category-error {
  margin-top: 8px;
  color: var(--studio-orange);
  font-size: 12px;
}

.session-category {
  flex: none;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--studio-hover);
  color: var(--studio-text);
  font-size: 11px;
}

.session-name-row .el-icon {
  color: var(--studio-accent);
}

.session-meta-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 6px;
  margin-top: 6px;
}

.session-meta-tag {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  max-width: 100%;
  padding: 1px 7px;
  border: 1px solid var(--studio-border);
  border-radius: 999px;
  background: var(--studio-surface);
  font-size: 11px;
  line-height: 1.6;
  color: var(--studio-text);
}

.session-meta-label {
  flex: none;
  color: var(--studio-muted);
}

.session-meta-value {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.meta-author .session-meta-value {
  color: var(--studio-accent);
}

.meta-type {
  border-color: var(--studio-accent-border);
  background: var(--studio-hover);
}

.meta-style .session-meta-value {
  color: var(--studio-orange);
}

.session-presence {
  display: block;
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.5;
  word-break: keep-all;
  overflow-wrap: anywhere;
  color: var(--studio-muted);
}

.session-presence.occupied {
  color: var(--studio-accent);
}

.session-card:hover {
  border-color: var(--studio-accent-border);
  background-color: var(--studio-hover);
}

.session-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
  text-align: left;
  font-size: 13px;
  line-height: 1.5;
  color: var(--el-text-color-primary);
}

.header-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.dot-saved {
  background: var(--studio-success);
}

.dot-draft {
  background: var(--studio-muted);
}

.dot-generating {
  background: var(--studio-orange);
}

.session-save-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--studio-warm);
  color: var(--studio-orange);
  line-height: 1.5;
}

.session-save-notice .el-icon {
  flex: none;
}

.session-picker-tools {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
}

.session-picker-tools .el-button {
  margin: 0;
}

.session-list-hint,
.session-name-row,
.session-meta {
  display: flex;
  align-items: center;
  gap: 10px;
}

.session-list-hint {
  justify-content: space-between;
  margin: 16px 0 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.session-cards {
  padding: 2px 4px 2px 2px;
}

.session-card {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  padding-right: 4px;
  border: 1px solid transparent;
  border-bottom-color: var(--studio-border);
  border-radius: 8px;
  transition: background-color 0.15s, border-color 0.15s;
}

.session-active {
  border-color: var(--studio-accent-border);
  box-shadow: inset 3px 0 var(--studio-accent);
  background: var(--studio-hover);
}

.session-select {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
  padding: 12px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  font: inherit;
  color: var(--el-text-color-primary);
}

.session-card-body {
  flex: 1;
  min-width: 0;
}

.session-name {
  font-weight: 500;
}

.session-meta {
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 5px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
}

.session-id {
  display: block;
  margin-top: 4px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 11px;
  line-height: 1.5;
  color: var(--el-text-color-placeholder);
}

.menu-trigger {
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 18px;
  cursor: pointer;
}

.menu-trigger:hover {
  background: var(--studio-hover);
}

.danger-item {
  color: var(--el-color-danger);
}

.session-empty {
  padding: 40px 12px;
  text-align: center;
  color: var(--el-text-color-secondary);
}

.session-select:focus-visible,
.menu-trigger:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: -2px;
}

@media (max-width: 420px) {
  .session-picker-tools {
    grid-template-columns: minmax(0, 1fr);
  }

  .session-picker-tools .el-button {
    justify-self: end;
  }
}

@media (prefers-reduced-motion: reduce) {
  .session-card {
    transition: none;
  }
}
</style>

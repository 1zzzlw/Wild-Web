<template>
  <header class="editor-header studio-glass">
    <div class="workspace-heading">
      <button class="brand" type="button" aria-label="打开场景树" title="打开场景树" @click="ui.openPanel('sceneTree')">
        <span class="brand-mark">W</span><span class="brand-name">WildAgent</span>
      </button>
      <div class="document-title" :title="scene.document?.name || '建筑工作台'">
        <el-icon class="document-icon" aria-hidden="true">
          <Files />
        </el-icon>
        <span class="document-summary">
          <span class="document-name">{{ scene.document?.name || '建筑工作台' }}</span>
          <span :class="['save-state', { dirty: scene.document?.dirty, saved: saveState === '已保存' }]" role="status">{{
            saveState }}</span>
        </span>
      </div>
    </div>
    <nav class="file-toolbar" aria-label="文件操作">
      <div class="view-switch" role="group" aria-label="编辑视图">
        <button type="button" aria-label="2D 平面图" :aria-pressed="editor.view === '2d'"
          @click="showView('2d')">2D</button>
        <button type="button" aria-label="3D 模型" :aria-pressed="editor.view === '3d'"
          @click="showView('3d')">3D</button>
      </div>
      <button v-if="auth.canEdit" aria-label="新建场景" title="新建场景" :disabled="busy" @click="newScene"><el-icon>
          <DocumentAdd />
        </el-icon><span>新建</span></button>
      <button v-if="auth.canEdit" aria-label="打开 WILD" title="导入 WILD 并保存到服务器" :disabled="busy"
        @click="fileInput?.click()"><el-icon>
          <FolderOpened />
        </el-icon><span>打开</span></button>
      <button v-if="editor.view === '2d' && auth.canEdit" type="button" aria-label="导入平面图" title="导入 DXF 平面图"
        :disabled="busy || !scene.canModifyManually" @click="showPlanImport = true">
        <el-icon>
          <Upload />
        </el-icon><span>导入平面图</span>
      </button>
      <button v-if="auth.canEdit" class="save-button" aria-label="保存到服务器" title="保存到服务器 · Ctrl+S"
        :disabled="!scene.document || busy || scene.isLocked || scene.isLoading" aria-keyshortcuts="Control+s Meta+s"
        :aria-busy="workspace.isSaving" @click="workspace.saveScene()"><el-icon>
          <Upload />
        </el-icon><span>{{ workspace.isSaving ? '保存中' : '保存' }}</span></button>
      <el-dropdown trigger="click" placement="bottom-start" @command="exportFormat">
        <button type="button" aria-label="导出" aria-haspopup="menu" :aria-busy="render.exportingGlb"
          :title="editor.view === '2d' ? '导出平面图' : '导出蓝图或模型'">
          <el-icon>
            <Download />
          </el-icon><span aria-live="polite">{{ render.exportingGlb ? '导出中…' : '导出' }}</span>
          <el-icon class="menu-chevron">
            <ArrowDown />
          </el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item v-if="auth.isAdmin" command="wild" aria-label="导出 WILD" :icon="Document"
              :disabled="!scene.document || busy">导出 WILD 蓝图</el-dropdown-item>
            <el-dropdown-item v-if="editor.view === '3d'" command="glb" aria-label="导出 GLB" :icon="Box"
              :disabled="!canExportGlb">导出 GLB 模型</el-dropdown-item>
            <el-dropdown-item v-if="editor.view === '2d'" command="pdf" :icon="Document" :disabled="!canExportPlan">导出矢量
              PDF 平面图</el-dropdown-item>
            <el-dropdown-item v-if="editor.view === '2d'" command="dxf" :icon="Document" :disabled="!canExportPlan">导出
              DXF 平面图</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
      <i v-if="auth.canEdit" class="toolbar-divider"></i>
      <button v-if="auth.canEdit" aria-label="撤销" title="撤销 · Ctrl+Z" aria-keyshortcuts="Control+Z Meta+Z"
        :disabled="!history.canUndo || busy || !scene.canModifyManually" @click="restore(false)"><el-icon>
          <RefreshLeft />
        </el-icon></button>
      <button v-if="auth.canEdit" aria-label="重做" title="重做 · Ctrl+Shift+Z"
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z Control+Y Meta+Y"
        :disabled="!history.canRedo || busy || !scene.canModifyManually" @click="restore(true)"><el-icon>
          <RefreshRight />
        </el-icon></button>
    </nav>
    <input ref="fileInput" class="file-input" type="file" accept=".wild,.json" aria-label="导入 WILD 文件"
      @change="importFile" />
    <FloorPlanImportDialog v-if="showPlanImport" @close="showPlanImport = false" />
    <div class="header-actions">
      <AppearanceControl />
      <UsageStatus compact />
      <div class="account-group">
        <OnlinePresence compact />
        <el-dropdown trigger="click" placement="bottom-end" @command="accountAction">
          <button class="header-action account-button" type="button" :aria-label="accountName + ' · 账号菜单'"
            aria-haspopup="menu" :title="accountName">
            <span class="account-avatar" aria-hidden="true">{{ accountName.charAt(0).toUpperCase() }}</span>
            <span class="account-name">{{ accountName }}</span><el-icon class="menu-chevron">
              <ArrowDown />
            </el-icon>
          </button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-if="auth.isAdmin" command="admin" :icon="Setting">管理后台</el-dropdown-item>
              <el-dropdown-item command="plan" :icon="Tickets">商业计划书</el-dropdown-item>
              <el-dropdown-item divided command="logout" aria-label="退出登录" :icon="SwitchButton">退出登录</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </div>
    </div>
  </header>
</template>
<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useRouter } from 'vue-router'
import { ArrowDown, Box, Document, DocumentAdd, Download, Files, FolderOpened, RefreshLeft, RefreshRight, Setting, SwitchButton, Tickets, Upload } from '@element-plus/icons-vue'
import { useHistoryStore } from '../../stores/historyStore'
import { useSceneStore } from '../../stores/sceneStore'
import { useUIStore } from '../../stores/uiStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useRenderPanelStore } from '../../stores/renderPanelStore'
import OnlinePresence from '../../extensions/presence/OnlinePresence.vue'
import UsageStatus from './UsageStatus.vue'
import AppearanceControl from './AppearanceControl.vue'
import { useAuthStore } from '../../stores/authStore'
import { useAgentStore } from '../../stores/agentStore'
import { usePlanEditorStore, type PlanView } from '../../stores/planEditorStore'
const FloorPlanImportDialog = defineAsyncComponent(() => import('../panels/FloorPlanImportDialog.vue'))
const auth = useAuthStore()
const router = useRouter()

const scene = useSceneStore()
const ui = useUIStore()
const workspace = useWorkspaceStore()
const history = useHistoryStore()
const render = useRenderPanelStore()
const editor = usePlanEditorStore()
const fileInput = ref<HTMLInputElement>()
const showPlanImport = ref(false)
const busy = computed(() => workspace.isSaving || workspace.isImporting || scene.isCommitting)
const accountName = computed(() => auth.isGuest ? '游客 · 只读' : auth.user?.username || '账号')
const canExportGlb = computed(() => editor.view === '3d' && !!scene.reconstructed?.meshes.length && !scene.isReconstructing && !busy.value && !render.exportingGlb)
const canExportPlan = computed(() => editor.view === '2d' && !!scene.document && !busy.value
  && !!(editor.plan.walls.length || editor.plan.floors.length || editor.plan.items.length))
const saveState = computed(() => {
  if (workspace.isImporting) return '导入中…'
  if (scene.isLoading) return '读取会话中…'
  if (workspace.isSaving) return '保存中…'
  if (scene.isLocked) return '已锁定'
  if (scene.document?.dirty || scene.isCommitting) return '本地草稿'
  return scene.document?.savedAt ? '已保存' : '本地预览'
})
function showView(view: PlanView) {
  if (editor.view === view) return
  editor.setView(view)
  if (view === '2d' && auth.canEdit) ui.openPanel('building')
}
async function newScene() {
  if (await workspace.newScene()) {
    editor.setView('2d')
    ui.openPanel('building')
  }
}
async function exportFormat(format: string) {
  if (format === 'wild' && scene.document && !busy.value) exportFile()
  if (format === 'glb' && canExportGlb.value) render.requestGlbExport()
  if ((format === 'pdf' || format === 'dxf') && canExportPlan.value && scene.document) {
    const { blueprint, name, id } = scene.document
    const elevation = editor.baseY
    const levelName = editor.levels.length > 1 ? `-${editor.activeLevel.label}` : ''
    try {
      const { exportFloorPlanPdf, exportFloorPlanDxf } = await import('../../wild/floorPlanExchange')
      if (scene.document?.id !== id) return
      const blob = format === 'pdf' ? exportFloorPlanPdf(blueprint, elevation) : exportFloorPlanDxf(blueprint, elevation)
      downloadFile(blob, `${name}${levelName}-平面图.${format}`)
    } catch (error) {
      ElMessage.error(error instanceof Error ? error.message : '导出平面图失败')
    }
  }
}
function accountAction(action: string) {

  if (action === 'logout') void logout()
  if (action === 'admin' && auth.isAdmin) void router.push({ name: 'admin' })
  if (action === 'plan') void router.push({ name: 'business-plan' })
}
async function importFile(event: Event) {
  // 获取 wild 文件内容
  const input = event.target as HTMLInputElement
  if (input.files?.[0]) await workspace.importFile(input.files[0])
  input.value = ''
}
function exportFile() {
  const content = scene.exportWild()
  if (!content) return
  const agent = useAgentStore()
  const savedFilename = agent.sessions.find(item => item.session_id === agent.currentSessionId)?.filename
  downloadFile(new Blob([content], { type: 'application/json' }), savedFilename?.split('/').pop() || (scene.document?.name || 'scene') + '.wild')
  ElMessage.success('已开始下载 WILD 蓝图')
}
function downloadFile(file: Blob, filename: string) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
async function restore(redo: boolean) {
  if (!scene.canModifyManually) return
  editor.cancelDraft()
  const previousIndex = history.currentIndex
  const entry = redo ? history.redo() : history.undo()
  if (entry && !await scene.restoreBlueprint(redo ? entry.after : entry.before)) history.currentIndex = previousIndex
}
async function logout() {
  if (scene.document?.dirty) {
    try { await ElMessageBox.confirm('当前修改是此浏览器的本地草稿，尚未保存到服务器。确认退出？', '退出登录', { type: 'warning' }) }
    catch { return }
  }
  try {
    await auth.logout()
    window.location.reload()
  } catch (error) { ElMessage.error(error instanceof Error ? error.message : '退出失败') }
}
</script>
<style scoped>
.editor-header {
  position: relative;
  z-index: 60;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(max-content, 1fr);
  align-items: center;
  gap: 16px;
  min-height: var(--header-height);
  padding: 0 16px;
  background: var(--studio-glass);
}

.workspace-heading,
.brand,
.header-actions {
  display: flex;
  align-items: center;
}

.workspace-heading {
  gap: 12px;
  min-width: 0;
}

.brand {
  flex-shrink: 0;
  gap: 8px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--studio-text);
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
}

.brand-mark {
  display: grid;
  place-items: center;
  width: 31px;
  height: 31px;
  color: var(--studio-accent);
  font: 900 28px/1 system-ui, sans-serif;
  letter-spacing: -3px;
}

.document-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  max-width: 280px;
  padding: 5px 8px;
  text-align: left;
  color: var(--studio-text);
}

.document-icon {
  flex: none;
  color: var(--studio-muted);
  font-size: 16px;
}

.document-summary {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.document-name {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 13px;
  font-weight: 600;
}

.save-state {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--studio-muted);
  font-size: 11px;
  white-space: nowrap;
}

.save-state::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
}

.save-state.dirty {
  color: var(--studio-orange);
}

.save-state.saved::before {
  color: var(--el-color-success);
}

.file-toolbar {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  padding: 0;
}

.file-toolbar button,
.header-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  gap: 6px;
  min-width: 32px;
  min-height: 32px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-muted);
  font-size: 13px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}

.file-toolbar button .el-icon,
.header-action .el-icon {
  font-size: 16px;
}

.menu-chevron,
.file-toolbar button .menu-chevron,
.header-action .menu-chevron {
  flex: none;
  font-size: 10px;
  color: var(--studio-muted);
}

.file-toolbar button:hover:not(:disabled),
.header-action:hover {
  background: var(--studio-hover);
  color: var(--studio-text);
}

.file-toolbar button:focus-visible {
  outline-offset: -2px;
}

.file-toolbar button:disabled {
  opacity: .45;
  cursor: not-allowed;
}

.view-switch {
  display: flex;
  align-items: center;
  padding: 2px;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
}

.view-switch button {
  min-width: 38px;
  min-height: 30px;
  font-weight: 650;
}

.view-switch button[aria-pressed='true'] {
  background: var(--studio-hover);
  color: var(--studio-accent);
}

.file-toolbar .save-button {
  color: var(--studio-text);
  font-weight: 650;
}

.toolbar-divider {
  flex: none;
  width: 1px;
  height: 16px;
  margin: 0 2px;
  background: var(--studio-border);
}

.file-input {
  display: none;
}

.header-actions {
  justify-self: end;
  gap: 9px;
}

.account-group {
  display: flex;
  align-items: center;
  gap: 3px;
  padding-left: 8px;
  border-left: 1px solid var(--studio-border);
}

.header-action:focus-visible {
  outline: 2px solid var(--studio-accent);
  outline-offset: 1px;
}

.account-button {
  gap: 7px;
  padding-inline: 4px;
  color: var(--studio-text);
}

.account-name {
  max-width: 86px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.account-avatar {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--studio-hover);
  color: var(--studio-accent);
  font-weight: 650;
}

@media (max-width: 800px) {
  .editor-header {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-rows: 34px 40px;
    row-gap: 4px;
    padding: 7px 10px;
  }

  .file-toolbar {
    grid-row: 2;
    grid-column: 1 / -1;
  }

  .header-actions {
    grid-column: 2;
    grid-row: 1;
  }
}

@media (max-width: 600px) {
  .editor-header {
    column-gap: 6px;
    padding-inline: 8px;
  }

  .workspace-heading {
    gap: 6px;
  }

  .document-title {
    padding-inline: 5px;
    gap: 4px;
  }

  .document-icon {
    display: none;
  }

  .document-name {
    font-size: 12px;
  }

  .save-state {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .save-state::before {
    display: none;
  }

  .header-actions {
    gap: 3px;
  }

  .header-action {
    padding-inline: 6px;
  }

  .file-toolbar {
    gap: 2px;
    padding: 2px;
  }

  .toolbar-divider {
    margin-inline: 1px;
  }

  .file-toolbar button {
    min-width: 34px;
    min-height: 40px;
    padding-inline: 7px;
  }

  .file-toolbar>button>span,
  .file-toolbar .el-dropdown button>span {
    display: none;
  }

  .view-switch button {
    min-width: 32px;
    min-height: 32px;
    padding-inline: 5px;
  }

  .file-toolbar button .menu-chevron {
    display: none;
  }

  .brand-name,
  .account-name {
    display: none;
  }

  .account-group {
    padding-left: 4px;
  }
}
</style>

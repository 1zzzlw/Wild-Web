<template>
  <section class="admin-card" aria-label="蓝图列表">
    <header class="admin-card-heading">
      <h2>蓝图库</h2>
      <RouterLink class="admin-link" to="/admin/categories">管理分类</RouterLink>
    </header>
    <form class="admin-filters" @submit.prevent="load(1)">
      <label>搜索蓝图<input v-model.trim="query" type="search" placeholder="蓝图名称、文件名或所属用户" maxlength="128" /></label>
      <label>建筑分类<select v-model="categoryFilter">
          <option value="">全部分类</option>
          <option value="0">未分类</option>
          <option v-for="item in categories" :key="item.id" :value="String(item.id)">{{ item.name }}</option>
        </select></label>
      <label>锁定状态<select v-model="lockFilter">
          <option value="">全部状态</option>
          <option value="true">已锁定</option>
          <option value="false">未锁定</option>
        </select></label>
      <button class="admin-button primary" :disabled="loading || busy">{{ loading ? '查询中…' : '查询' }}</button>
    </form>
    <p v-if="error" class="admin-error" role="alert">{{ error }} <button class="admin-link"
        @click="load(page)">重试</button></p>
    <p v-if="categoryError" class="admin-error" role="alert">{{ categoryError }} <button class="admin-link"
        @click="loadCategories">重试</button></p>
    <div class="admin-selection" role="group" aria-label="批量操作">
      <label><input type="checkbox" aria-label="选中本页可编辑蓝图" :checked="allChecked"
          :indeterminate="checked.length > 0 && !allChecked" :disabled="busy || loading || !editable.length"
          @change="checked = allChecked ? [] : editable" />全选本页</label>
      <span>已选 {{ checked.length }} 份</span>
      <div class="admin-actions">
        <button class="admin-link" :disabled="!checked.length || busy || loading || !!categoryError"
          @click="openClassify">批量分类</button>
        <button class="admin-link danger" :disabled="!checked.length || busy || loading"
          @click="remove(checked)">批量删除</button>
      </div>
    </div>
    <div class="admin-table-scroll" :aria-busy="loading">
      <table class="admin-table" role="table">
        <thead>
          <tr>
            <th scope="col">蓝图 / 所属用户</th>
            <th scope="col">分类</th>
            <th scope="col">内容</th>
            <th scope="col">状态</th>
            <th scope="col">更新时间</th>
            <th scope="col">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="blueprint in rows" :key="blueprint.filename">
            <td>
              <div class="blueprint-title"><input v-model="checked" type="checkbox" :value="blueprint.filename"
                  :disabled="busy || loading || blueprint.locked" :aria-label="'选择蓝图 ' + blueprint.name" />
                <div><strong :title="blueprint.name">{{ blueprint.name }}</strong><small>{{ blueprint.owner_name ||
                    '共享资料' }}</small></div>
              </div>
            </td>
            <td data-label="分类">{{ blueprint.category_name || '未分类' }}</td>
            <td data-label="内容">{{ blueprint.elements_count }} 元素 · {{ blueprint.components_count }} 构件</td>
            <td data-label="状态"><span :class="['admin-badge', { warning: blueprint.locked }]">{{ blueprint.locked ? '已锁定 · 只读' : '可编辑' }}</span></td>
            <td data-label="更新时间">{{ displayTime(blueprint.updated_at) }}</td>
            <td class="admin-row-actions">
              <div class="admin-actions"><button class="admin-link" @click="viewDetails(blueprint)">查看详情</button><a
                  class="admin-link" :href="sceneUrl(blueprint.filename)"
                  :download="blueprint.filename.split('/').pop()">导出 WILD</a><button class="admin-link" :disabled="busy"
                  @click="toggleLock(blueprint)">{{ blueprint.locked ? '解锁' : '锁定' }}</button><button
                  class="admin-link danger" :disabled="busy || blueprint.locked"
                  :title="blueprint.locked ? '请先解锁蓝图' : '删除蓝图'"
                  @click="remove([blueprint.filename], blueprint.name)">删除</button></div>
            </td>
          </tr>
          <tr v-if="!rows.length">
            <td colspan="6" class="admin-empty">{{ loading ? '正在加载蓝图…' : error ? '加载失败，请重试' : '没有符合条件的蓝图' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <AdminPagination :page="page" :total="total" :busy="loading || busy" @change="load" />
    <ElDialog v-model="classifying" title="批量分类" width="min(410px, calc(100vw - 32px))">
      <form class="admin-form" @submit.prevent="classify">
        <label>将 {{ checked.length }} 份蓝图归入<select v-model="targetCategory" required>
            <option value="" disabled>请选择分类</option>
            <option value="0">未分类</option>
            <option v-for="item in categories" :key="item.id" :value="String(item.id)">{{ item.name }}</option>
          </select></label>
        <div class="admin-dialog-actions"><button type="button" class="admin-button" :disabled="busy"
            @click="classifying = false">取消</button>
          <button class="admin-button primary" :disabled="!targetCategory || busy">确认分类</button>
        </div>
      </form>
    </ElDialog>
    <ElDialog :model-value="Boolean(selected)" title="蓝图详情" width="min(620px, calc(100vw - 32px))"
      @update:model-value="selected = undefined">
      <template v-if="selected">
        <dl class="admin-details">
          <dt>蓝图</dt>
          <dd>{{ selected.name }}</dd>
          <dt>建筑分类</dt>
          <dd>{{ selected.category_name || '未分类' }}</dd>
          <dt>文件名</dt>
          <dd>{{ selected.filename }}</dd>
          <dt>所属用户</dt>
          <dd>{{ selected.owner_name || '共享资料' }}</dd>
          <dt>内容</dt>
          <dd>{{ selected.elements_count }} 元素 · {{ selected.components_count }} 构件</dd>
          <dt>状态</dt>
          <dd>{{ selected.locked ? '已锁定 · 只读' : '可编辑' }}</dd>
          <dt>更新时间</dt>
          <dd>{{ displayTime(selected.updated_at) }}</dd>
          <template v-if="metrics">
            <dt>占地</dt>
            <dd>{{ metrics.footprint_area === null ? '暂不可测量' : metrics.footprint_area.toFixed(2) + ' ㎡' }}</dd><template
              v-if="metrics.footprint_width !== null">
              <dt>宽 × 深</dt>
              <dd>{{ metrics.footprint_width.toFixed(2) }} × {{ metrics.footprint_depth?.toFixed(2) }} m</dd>
            </template>
            <dt>计算依据</dt>
            <dd>{{ metrics.footprint_kind === 'floor_union' ? '最低层矩形楼板并集' : metrics.footprint_kind === 'bounds' ? '包络估算'
              :
              '没有可测量楼板或墙体' }}</dd>
          </template>
        </dl>
        <p v-if="detailsLoading" role="status">正在读取占地信息…</p>
        <p v-if="detailsError" class="admin-danger" role="alert">{{ detailsError }} <button class="admin-link"
            @click="viewDetails(selected)">重试</button></p>
      </template>
    </ElDialog>
  </section>
</template>
<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { listBuildingCategories, type BuildingCategory } from '../../services/buildingCategories'
import { ElDialog, ElMessage, ElMessageBox } from 'element-plus'
import 'element-plus/es/components/dialog/style/css'
import { adminQuery, apiRequest, displayTime, sceneUrl, type AdminBlueprint, type BlueprintMetrics, type Page } from '../../services/adminApi'
import AdminPagination from './AdminPagination.vue'
const query = ref(''), lockFilter = ref(''), error = ref(''), loading = ref(false), busy = ref(false)
const rows = ref<AdminBlueprint[]>([]), page = ref(1), total = ref(0)
const selected = ref<AdminBlueprint>(), metrics = ref<BlueprintMetrics>(), detailsLoading = ref(false), detailsError = ref('')
const route = useRoute()
const categoryFilter = ref(''), categories = ref<BuildingCategory[]>([]), categoryError = ref('')
const checked = ref<string[]>([]), classifying = ref(false), targetCategory = ref('')
const editable = computed(() => rows.value.filter(row => !row.locked).map(row => row.filename))
const allChecked = computed(() => checked.value.length > 0 && checked.value.length === editable.value.length)
async function loadCategories() {
  try { categories.value = await listBuildingCategories(); categoryError.value = '' }
  catch (cause) { categoryError.value = cause instanceof Error ? cause.message : String(cause) }
}
let request = 0
let detailsRequest = 0
async function load(next = 1) {
  const sequence = ++request
  checked.value = []
  loading.value = true; error.value = ''
  try {
    const result = await apiRequest<Page<AdminBlueprint>>(adminQuery('blueprints', { query: query.value, locked: lockFilter.value, category_id: categoryFilter.value, page: next }))
    if (sequence !== request) return
    const lastPage = Math.max(1, Math.ceil(result.total / result.page_size))
    if (result.page > lastPage) return await load(lastPage)
    rows.value = result.items; total.value = result.total; page.value = result.page
  } catch (cause) { if (sequence === request) error.value = cause instanceof Error ? cause.message : String(cause) }
  finally { if (sequence === request) loading.value = false }
}
async function viewDetails(blueprint: AdminBlueprint) {
  const sequence = ++detailsRequest
  selected.value = blueprint; metrics.value = undefined; detailsError.value = ''; detailsLoading.value = true
  const filename = blueprint.filename.split('/').map(encodeURIComponent).join('/')
  try {
    const result = await apiRequest<BlueprintMetrics>(`/api/admin/blueprints/${filename}/metrics`)
    if (sequence === detailsRequest) metrics.value = result
  } catch (cause) {
    if (sequence === detailsRequest) detailsError.value = cause instanceof Error ? cause.message : String(cause)
  } finally {
    if (sequence === detailsRequest) detailsLoading.value = false
  }
}
async function toggleLock(blueprint: AdminBlueprint) {
  busy.value = true
  try {
    await apiRequest(`/api/admin/blueprints/${blueprint.filename.split('/').map(encodeURIComponent).join('/')}`, 'PATCH', { locked: !blueprint.locked })
    ElMessage.success(blueprint.locked ? '蓝图已解锁' : '蓝图已锁定'); await load(page.value)
  } catch (cause) { ElMessage.error(cause instanceof Error ? cause.message : String(cause)) }
  finally { busy.value = false }
}
function openClassify() {
  targetCategory.value = ''
  classifying.value = true
}
async function classify() {
  if (busy.value || !targetCategory.value || !checked.value.length) return
  busy.value = true
  try {
    const result = await apiRequest<{ updated: number }>('/api/admin/blueprints/classify', 'POST', {
      filenames: checked.value, category_id: Number(targetCategory.value) || null,
    })
    ElMessage.success(`已更新 ${result.updated} 份蓝图的分类`)
    classifying.value = false
    await load(page.value)
  } catch (cause) { ElMessage.error(cause instanceof Error ? cause.message : String(cause)) }
  finally { busy.value = false }
}
async function remove(filenames: string[], name?: string) {
  const target = name ? '「' + name + '」' : '选中的 ' + filenames.length + ' 份蓝图'
  try { await ElMessageBox.confirm(`确定删除${target}？此操作无法撤销。`, '删除蓝图', { confirmButtonText: '删除蓝图', cancelButtonText: '取消', type: 'warning' }) }
  catch { return }
  busy.value = true
  try {
    const result = await apiRequest<{ deleted: number }>('/api/admin/blueprints/delete', 'POST', { filenames })
    ElMessage.success(`已删除 ${result.deleted} 份蓝图`)
    await load(page.value)
  } catch (cause) { ElMessage.error(cause instanceof Error ? cause.message : String(cause)) }
  finally { busy.value = false }
}
watch(() => route.query.category_id, value => {
  categoryFilter.value = typeof value === 'string' && /^\d+$/.test(value) ? value : ''
  void load(1)
}, { immediate: true })
onMounted(loadCategories)
</script>

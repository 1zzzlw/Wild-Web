<template>
  <section class="admin-card building-categories" aria-label="建筑分类标签">
    <header class="admin-card-heading">
      <h2>分类列表</h2><button class="admin-button primary" :disabled="busy" @click="addCategory">新建分类</button>
    </header>
    <div class="admin-filters"><label>搜索分类<input v-model.trim="query" type="search" placeholder="输入分类名称" /></label>
    </div>
    <p v-if="error" class="admin-error" role="alert">{{ error }}</p>
    <ul v-if="filtered.length" class="category-rows">
      <li v-for="category in filtered" :key="category.id">
        <strong>{{ category.name }}</strong>
        <div class="admin-actions">
          <RouterLink class="admin-link" :to="{ path: '/admin/blueprints', query: { category_id: category.id } }">查看蓝图
          </RouterLink>
          <button type="button" class="admin-link" :disabled="busy" @click="rename(category)">重命名</button>
          <button type="button" class="admin-link danger" :disabled="busy" @click="remove(category)">删除</button>
        </div>
      </li>
    </ul>
    <p v-else-if="!busy && !error" class="admin-empty-note">{{ query ? '没有匹配的分类' : '暂无分类' }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessageBox } from 'element-plus'
import { apiRequest } from '../../services/adminApi'
import { listBuildingCategories, type BuildingCategory } from '../../services/buildingCategories'

const query = ref('')
const categories = ref<BuildingCategory[]>([])
const filtered = computed(() => categories.value.filter(category => category.name.toLowerCase().includes(query.value.toLowerCase())))
const busy = ref(false)
const error = ref('')
const endpoint = '/api/admin/building-categories'

async function run(action: () => Promise<void>) {
  busy.value = true
  error.value = ''
  try { await action() }
  catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause) }
  finally { busy.value = false }
}

async function addCategory() {
  let name: string
  try {
    const result = await ElMessageBox.prompt('请输入分类名称', '新建分类', {
      inputValidator: value => Boolean(value?.trim()) && value.trim().length <= 48 || '请输入 1–48 个字符',
      confirmButtonText: '创建', cancelButtonText: '取消',
    })
    name = result.value.trim()
  } catch { return }
  await run(async () => {
    const category = await apiRequest<BuildingCategory>(endpoint, 'POST', { name })
    categories.value.push(category)
    query.value = ''
  })
}

async function rename(category: BuildingCategory) {
  let name: string
  try {
    const result = await ElMessageBox.prompt('请输入标签名称', '重命名标签', {
      inputValue: category.name, inputValidator: value => Boolean(value?.trim()) && value.trim().length <= 48 || '请输入 1–48 个字符',
      confirmButtonText: '保存', cancelButtonText: '取消',
    })
    name = result.value.trim()
  } catch { return }
  if (name === category.name) return
  await run(async () => {
    const saved = await apiRequest<BuildingCategory>(endpoint + '/' + category.id, 'PATCH', { name })
    category.name = saved.name
  })
}

async function remove(category: BuildingCategory) {
  try {
    await ElMessageBox.confirm(`删除标签「${category.name}」？`, '删除标签', {
      confirmButtonText: '删除', cancelButtonText: '取消', type: 'warning',
    })
  } catch { return }
  await run(async () => {
    await apiRequest(endpoint + '/' + category.id, 'DELETE')
    categories.value = categories.value.filter(item => item.id !== category.id)
  })
}

onMounted(() => run(async () => { categories.value = await listBuildingCategories() }))
</script>

<style scoped>
.category-rows {
  list-style: none;
}

.category-rows li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 18px;
  border-top: 1px solid var(--studio-border);
}

.category-rows strong {
  overflow-wrap: anywhere;
}
</style>

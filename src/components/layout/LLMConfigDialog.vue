<template>
  <Teleport to="body">
    <Transition name="wild-config-modal">
      <div
        v-if="visible"
        ref="configOverlay"
        class="wild-config-modal__overlay"
        tabindex="-1"
        @click.self="handleClose"
        @keydown.esc="handleClose"
      >
        <section
          class="wild-config-modal__panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby="wild-config-modal-title"
        >
          <header class="wild-config-modal__header">
            <h2 id="wild-config-modal-title">AI API 设置</h2>
            <button class="wild-config-modal__close" type="button" aria-label="关闭" @click="handleClose">×</button>
          </header>

          <div class="config-content">
            <div class="config-scope-warning">
              保存后，所有用户的新请求会使用这份配置。
            </div>
            <div class="config-section">
              <label for="model-provider" class="config-label">供应商</label>
              <select id="model-provider" v-model="form.provider" class="config-input">
                <option v-for="provider in providers" :key="provider.value" :value="provider.value">
                  {{ provider.label }}
                </option>
              </select>
              <div class="config-hint">自动识别沿用当前地址；通过代理接入时，选择其支持的供应商协议。</div>
            </div>
            <div class="config-section">
              <label for="model-name" class="config-label">模型名称</label>
              <input
                id="model-name"
                v-model="form.name"
                type="text"
                class="config-input"
                placeholder="例如: qwen-plus, gpt-4, deepseek-chat"
              />
              <div class="config-hint">OpenAI-compatible 服务的模型名称</div>
            </div>

            <div class="config-section">
              <label for="model-api-key" class="config-label">API Key</label>
              <input
                id="model-api-key"
                v-model="form.api_key"
                type="password"
                class="config-input"
                placeholder="留空表示不修改"
              />
              <div class="config-hint">访问 LLM 服务的密钥</div>
            </div>

            <div class="config-section">
              <label for="model-base-url" class="config-label">Base URL</label>
              <input
                id="model-base-url"
                v-model="form.base_url"
                type="text"
                class="config-input"
                placeholder="留空使用默认地址"
              />
              <div class="config-hint">填写的地址优先；切换供应商时请核对地址，留空使用所选供应商默认地址。自定义供应商必须填写。</div>
            </div>

            <div class="config-section">
              <label for="model-thinking-budget" class="config-label">思考预算（Token）</label>
              <input
                id="model-thinking-budget"
                v-model.number="form.thinking_budget"
                type="number"
                class="config-input"
                min="0"
                max="262144"
                step="256"
                :disabled="mimoSelected"
              />
              <div class="config-hint">
                <template v-if="mimoSelected">MiMo 不支持此 Token 预算；“设计思考”默认关闭，仅控制设计节点，规划、构件实现与修复均关闭思考。</template>
                <template v-else>Qwen/部分 Kimi 使用 Token 预算；支持的 DeepSeek、Kimi 接口映射为推理强度。其他模型可能只支持开关或不支持控制；0 使用供应商默认值。</template>
              </div>
            </div>

            <div class="config-divider"></div>

            <div class="config-section">
              <h3 class="config-label">当前配置</h3>
              <div class="current-config">
                <div class="config-item">
                  <span class="config-key">供应商:</span>
                  <span class="config-value">{{ providers.find(p => p.value === currentConfig.resolved_provider)?.label || currentConfig.provider }}</span>
                </div>
                <div class="config-item">
                  <span class="config-key">模型:</span>
                  <span class="config-value">{{ currentConfig.name || '未配置' }}</span>
                </div>
                <div class="config-item">
                  <span class="config-key">API Key:</span>
                  <span class="config-value">{{ currentConfig.api_key_set ? '已设置' : '未设置' }}</span>
                </div>
                <div class="config-item">
                  <span class="config-key">Base URL:</span>
                  <span class="config-value">{{ currentConfig.base_url || '默认' }}</span>
                </div>
                <div class="config-item">
                  <span class="config-key">思考预算:</span>
                  <span class="config-value">
                    {{ currentConfig.resolved_provider === 'mimo' ? '由节点策略控制' : currentConfig.thinking_budget === 0 ? '供应商默认' : `${currentConfig.thinking_budget} Token` }}
                  </span>
                </div>
                <div class="config-item">
                  <span class="config-key">保存位置:</span>
                  <span class="config-value config-path">
                    {{ currentConfig.host_storage_path || currentConfig.storage_path || '未声明' }}
                  </span>
                </div>
                <div class="config-item">
                  <span class="config-key">持久化:</span>
                  <span :class="['config-value', currentConfig.persistent ? 'config-persistent' : 'config-volatile']">
                    {{ currentConfig.persistent ? '已映射，重启后保留' : '未确认，容器重建后可能丢失' }}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <footer class="wild-config-modal__footer">
            <button
              type="button"
              class="btn-secondary"
              title="测试当前输入内容，不会保存配置"
              @click="handleTest"
              :disabled="testing"
            >
              {{ testing ? '测试中...' : '测试连接' }}
            </button>
            <div v-if="testResult" class="test-result" role="status">
              <span v-if="testResult.success" class="test-success">
                ✓ 当前输入可用（尚未保存）· {{ testResult.latency }}ms
              </span>
              <span v-else class="test-error" :title="testResult.message">
                ✗ {{ testResult.message }}
              </span>
            </div>
            <div class="config-actions">
              <button type="button" class="btn-secondary" @click="handleClose">取消</button>
              <button type="button" class="btn-primary" @click="handleSave" :disabled="saving">
                {{ saving ? '保存中...' : '保存' }}
              </button>
            </div>
          </footer>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { http } from '../../services/http'

interface Props {
  visible: boolean
}

interface Emits {
  (e: 'update:visible', value: boolean): void
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const providers = [
  { value: 'auto', label: '自动识别' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'dashscope', label: '阿里云百炼' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'moonshot', label: 'Kimi' },
  { value: 'mimo', label: 'MiMo' },
  { value: 'custom', label: '自定义兼容服务' },
]

const form = ref({
  provider: 'auto',
  name: '',
  api_key: '',
  base_url: '',
  thinking_budget: 4096,
})

const currentConfig = ref({
  provider: 'auto',
  resolved_provider: 'auto',
  name: '',
  api_key_set: false,
  base_url: '',
  thinking_budget: 4096,
  storage_path: '',
  host_storage_path: null as string | null,
  persistent: false,
})

const mimoSelected = computed(() => form.value.provider === 'mimo' || (
  form.value.provider === 'auto' && form.value.base_url === currentConfig.value.base_url && currentConfig.value.resolved_provider === 'mimo'
))

const saving = ref(false)
const testing = ref(false)
const configOverlay = ref<HTMLElement | null>(null)

const testResult = ref<{
  success: boolean
  latency?: number
  message?: string
} | null>(null)

watch(() => props.visible, async (visible) => {
  if (visible) {
    await loadCurrentConfig()
    testResult.value = null
    nextTick(() => configOverlay.value?.focus())
  }
}, { immediate: true })

async function loadCurrentConfig() {
  try {
    currentConfig.value = (await http.get<typeof currentConfig.value>('/api/config/llm')).data
    
    form.value = {
      provider: currentConfig.value.provider,
      name: currentConfig.value.name,
      api_key: '',
      base_url: currentConfig.value.base_url,
      thinking_budget: currentConfig.value.thinking_budget,
    }
  } catch (error) {
    ElMessage.error('加载配置失败')
    console.error('Load config error:', error)
  }
}

async function handleSave() {
  saving.value = true
  try {
    const payload: Record<string, string | number> = {}

    if (form.value.provider !== currentConfig.value.provider) {
      payload.provider = form.value.provider
    }
    
    if (form.value.name && form.value.name !== currentConfig.value.name) {
      payload.name = form.value.name
    }
    
    if (form.value.api_key) {
      payload.api_key = form.value.api_key
    }
    
    if (form.value.base_url !== currentConfig.value.base_url) {
      payload.base_url = form.value.base_url
    }

    if (form.value.thinking_budget !== currentConfig.value.thinking_budget) {
      payload.thinking_budget = form.value.thinking_budget
    }
    
    if (Object.keys(payload).length === 0) {
      ElMessage.warning('没有修改任何配置')
      return
    }
    
    const { data } = await http.post('/api/config/llm', payload)
    
    if (data.success) {
      ElMessage.success(data.config?.persistent
        ? '配置已保存到持久化文件，并已热重载'
        : '配置已热重载，但当前保存路径未声明为持久化')
      await loadCurrentConfig()
      handleClose()
    } else {
      ElMessage.error(data.message || '保存失败')
    }
  } catch (error: any) {
    ElMessage.error(error.message || '保存配置失败')
    console.error('Save config error:', error)
  } finally {
    saving.value = false
  }
}

async function handleTest() {
  testing.value = true
  testResult.value = null
  const startTime = Date.now()
  
  try {
    const { data } = await http.post('/api/config/llm/test', {
      provider: form.value.provider,
      name: form.value.name,
      api_key: form.value.api_key || null,
      base_url: form.value.base_url,
    })
    
    const latency = Date.now() - startTime
    
    if (data.success) {
      testResult.value = {
        success: true,
        latency,
      }
    } else {
      const providerDetail = data.error && data.error !== data.message
        ? `；供应商返回：${String(data.error).slice(0, 240)}`
        : ''
      testResult.value = {
        success: false,
        message: data.tested?.name
          ? `${data.message || '连接失败'}（测试模型：${data.tested.name}）${providerDetail}`
          : `${data.message || '连接失败'}${providerDetail}`,
      }
    }
  } catch (error: any) {
    testResult.value = {
      success: false,
      message: error.message || '网络错误',
    }
  } finally {
    testing.value = false
  }
}

function handleClose() {
  emit('update:visible', false)
}
</script>

<style scoped>
.wild-config-modal__overlay {
  position: fixed;
  z-index: 3000;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px;
  background: #11182085;
  outline: none;
}

.wild-config-modal__panel {
  display: flex;
  width: min(600px, calc(100vw - 48px));
  max-height: min(86dvh, 720px);
  overflow: hidden;
  flex-direction: column;
  border: 1px solid var(--studio-border);
  border-radius: 12px;
  background: var(--studio-surface);
  box-shadow: 0 24px 72px rgba(41, 76, 61, 0.12);
  color: var(--studio-text);
}

.wild-config-modal__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20px 22px 16px;
  border-bottom: 1px solid var(--studio-border);
}

.wild-config-modal__header h2 {
  margin: 0;
  color: var(--studio-text);
  font-size: 19px;
  font-weight: 600;
}

.wild-config-modal__close {
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--studio-muted);
  cursor: pointer;
  font-size: 24px;
  line-height: 30px;
}

.wild-config-modal__close:hover {
  background: var(--studio-hover);
  color: var(--studio-text);
}

.config-content {
  min-height: 0;
  overflow-y: auto;
  padding: 20px 22px;
  scrollbar-color: var(--studio-muted) transparent;
  scrollbar-width: thin;
}

.config-section {
  margin-bottom: 20px;
  position: relative;
}

.config-label {
  display: block;
  margin-bottom: 8px;
  color: var(--studio-text);
  font-size: 14px;
  font-weight: 500;
}

.config-input {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--studio-border);
  border-radius: 6px;
  background: var(--studio-input);
  color: var(--studio-text);
  font-size: 14px;
  transition: border-color 0.15s;
}

.config-input:focus {
  border-color: var(--studio-accent-border);
}

.config-input:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.config-input::placeholder {
  color: var(--studio-muted);
}

.config-hint {
  margin-top: 6px;
  color: var(--studio-muted);
  font-size: 12px;
  line-height: 1.5;
}

.config-divider {
  height: 1px;
  margin: 24px 0;
  background: var(--studio-hover);
}

.current-config {
  padding: 14px 16px;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: var(--studio-surface);
}

.config-item {
  display: flex;
  margin-bottom: 8px;
}

.config-item:last-child {
  margin-bottom: 0;
}

.config-key {
  min-width: 80px;
  color: var(--studio-muted);
  font-size: 13px;
}

.config-value {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--studio-text);
  font-size: 13px;
}

.config-scope-warning {
  margin-bottom: 18px;
  padding: 9px 11px;
  border: 1px solid var(--studio-orange);
  border-radius: 6px;
  background: var(--studio-warm);
  color: var(--studio-orange);
  font-size: 12px;
  line-height: 1.5;
}

.config-path {
  overflow-wrap: anywhere;
}

.config-persistent {
  color: var(--studio-accent);
}

.config-volatile {
  color: var(--studio-orange);
}

.wild-config-modal__footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 12px 22px 18px;
  border-top: 1px solid var(--studio-border);
}

.test-result {
  flex: 1 1 180px;
  min-width: 0;
  max-height: 96px;
  overflow: auto;
  font-size: 13px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.config-actions { display: flex; margin-left: auto; gap: 8px; }

.test-success {
  color: var(--studio-accent);
}

.test-error {
  color: var(--studio-danger);
}

.btn-primary,
.btn-secondary {
  min-width: 80px;
  padding: 8px 16px;
  border: 1px solid;
  border-radius: 5px;
  cursor: pointer;
  font-size: 13px;
  transition: all 0.15s;
}

.btn-primary {
  border-color: var(--studio-accent);
  background: var(--studio-accent);
  color: var(--studio-bg);
}

.btn-primary:hover:not(:disabled) {
  filter: brightness(1.1);
}

.btn-secondary {
  border-color: var(--studio-border);
  background: var(--studio-surface);
  color: var(--studio-text);
}

.btn-secondary:hover:not(:disabled) {
  background: var(--studio-hover);
  color: var(--studio-text);
}

.btn-primary:disabled,
.btn-secondary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.wild-config-modal-enter-active,
.wild-config-modal-leave-active {
  transition: opacity 0.16s ease;
}

.wild-config-modal-enter-active .wild-config-modal__panel,
.wild-config-modal-leave-active .wild-config-modal__panel {
  transition: transform 0.16s ease, opacity 0.16s ease;
}

.wild-config-modal-enter-from,
.wild-config-modal-leave-to {
  opacity: 0;
}

.wild-config-modal-enter-from .wild-config-modal__panel,
.wild-config-modal-leave-to .wild-config-modal__panel {
  opacity: 0;
  transform: translateY(8px) scale(0.985);
}

@media (max-width: 680px) {
  .wild-config-modal__overlay {
    padding: 12px;
  }

  .wild-config-modal__panel {
    width: calc(100vw - 24px);
    max-height: calc(100dvh - 24px);
  }

  .wild-config-modal__header,
  .config-content,
  .wild-config-modal__footer {
    padding-right: 16px;
    padding-left: 16px;
  }

  .test-result { order: -1; flex-basis: 100%; }
  .config-input { min-height: 44px; font-size: 16px; }
  .btn-primary, .btn-secondary { min-width: 0; min-height: 44px; padding-inline: 10px; }
}
</style>

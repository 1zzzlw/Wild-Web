<template>
  <div class="editor-tools">
    <ElDialog v-model="ui.shortcutsVisible" title="快捷键与操作" width="min(520px, calc(100vw - 28px))" append-to-body>
      <dl class="shortcut-list"><template v-for="shortcut in shortcuts" :key="shortcut[0]">
          <dt>{{ shortcut[0] }}</dt>
          <dd>{{ shortcut[1] }}</dd>
        </template>
      </dl>
      <p class="tool-hint">{{ auth.canEdit ? '输入文字时保留输入框自身的快捷键；Ctrl+S 始终保存场景。' : '游客模式只读，可浏览建筑、体验交互并导出 GLB。' }}</p>
    </ElDialog>
  </div>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import { ElDialog } from 'element-plus'
import 'element-plus/es/components/dialog/style/css'
import { useUIStore } from '../../stores/uiStore'
import { useAuthStore } from '../../stores/authStore'
const ui = useUIStore()
const auth = useAuthStore()
const shortcuts = computed(() => [
  ...(auth.canEdit ? [['Ctrl / ⌘ + S', '保存到服务器'], ['Ctrl / ⌘ + Z', '撤销'], ['Ctrl / ⌘ + Shift + Z / Y', '重做']] : []),
  ['Ctrl / ⌘ + B', '收起或展开左侧面板'], [auth.canEdit ? 'Alt + 1–8' : 'Alt + 1 / 4 / 8', '切换左侧功能'], ['F', '聚焦选中，无选中时查看全景'], ['Shift + F', '渲染界面全屏'], ['Esc', '取消框选，或退出当前工具与全屏'], ['Ctrl + 单击', '多选构件'],
  ['Alt + 左键拖动', '在 2D 和 3D 编辑视口框选构件'],
  ['绘制或放置时右键', '取消当前工具'], ['3D 空闲时右键', '操作支持交互的门窗和灯具'],
])
</script>
<style scoped>
.tool-hint {
  font-size: 10px;
  line-height: 1.8;
  color: var(--studio-muted);
  margin-top: 10px
}

.shortcut-list {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 14px;
  font-size: 12px
}

.shortcut-list dt {
  font-family: monospace;
  color: var(--studio-muted)
}

.shortcut-list dd {
  color: var(--studio-muted)
}
</style>

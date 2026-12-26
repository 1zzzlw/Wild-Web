<template>
  <el-popover ref="popover" role="dialog" trigger="click" placement="bottom-end" :width="288" :offset="10"
    :show-arrow="false" popper-class="appearance-popover" :persistent="false" @before-enter="open = true"
    @after-enter="focusMode" @before-leave="open = false">
    <template #reference>
      <button ref="trigger" class="appearance-trigger" type="button" aria-label="外观设置" aria-haspopup="dialog"
        :aria-expanded="open" title="外观设置">
        <el-icon>
          <Brush />
        </el-icon><span>外观</span>
      </button>
    </template>
    <section ref="panel" class="appearance-panel" aria-label="界面外观" @keydown.esc.stop.prevent="dismiss">
      <header>
        <h2>外观</h2><button class="reset" type="button" @click="theme.reset()">恢复默认</button>
      </header>
      <div class="modes" role="group" aria-label="亮暗模式">
        <button v-for="choice in modes" :key="choice.id" type="button" :aria-pressed="theme.mode === choice.id"
          @click="theme.mode = choice.id"><el-icon>
            <component :is="choice.icon" />
          </el-icon>{{ choice.label }}</button>
      </div>
      <fieldset>
        <legend>强调色</legend>
        <div class="swatches">
          <button v-for="color in accentColors" :key="color" type="button" :style="{ backgroundColor: color }"
            :aria-label="'强调色 ' + color" :title="color" :aria-pressed="theme.selectedAccent === color"
            @click="theme.accent = color"><el-icon v-if="theme.selectedAccent === color">
              <Check />
            </el-icon></button>
        </div>
        <div class="custom-color"><label>自选颜色
            <input type="color" aria-label="自选强调色" :value="theme.selectedAccent"
              @input="theme.accent = ($event.target as HTMLInputElement).value.toUpperCase()" /></label>
          <input class="hex" aria-label="十六进制颜色" title="输入六位十六进制颜色" maxlength="7" spellcheck="false"
            :value="theme.selectedAccent" @change="applyHex" @keydown.enter.prevent="applyHex" />
        </div>
      </fieldset>
      <label class="adjustment"><span>面板不透明度</span><output>{{ theme.opacity }}%</output>
        <input v-model.number="theme.opacity" type="range" aria-label="面板不透明度" :min="opacityRange.min"
          :max="opacityRange.max" />
      </label>
      <label class="adjustment"><span>背景模糊</span><output>{{ theme.blur }} px</output>
        <input v-model.number="theme.blur" type="range" aria-label="背景模糊" :min="blurRange.min" :max="blurRange.max" />
      </label>
    </section>
  </el-popover>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Brush, Check, Monitor, Moon, Sunny } from '@element-plus/icons-vue'
import { accentColors, blurRange, opacityRange, useThemeStore } from '../../stores/themeStore'

const theme = useThemeStore()
const open = ref(false)
const popover = ref<{ hide(): void }>()
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
function focusMode() {
  if (document.activeElement === trigger.value) panel.value?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus()
}
function dismiss() {
  popover.value?.hide()
  trigger.value?.focus()
}
function applyHex(event: Event) {
  const field = event.target as HTMLInputElement
  const hex = field.value.trim().replace(/^#/, '').toUpperCase()
  if (/^[A-F0-9]{6}$/.test(hex)) theme.accent = '#' + hex
  field.value = theme.selectedAccent
}
const modes = [
  { id: 'light', label: '浅色', icon: Sunny },
  { id: 'dark', label: '深色', icon: Moon },
  { id: 'system', label: '系统', icon: Monitor },
] as const
</script>

<style scoped>
.appearance-trigger,
.appearance-panel button {
  color: var(--studio-text);
  cursor: pointer;
  font: inherit;
}

.appearance-trigger {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--studio-border);
  border-radius: 8px;
  background: transparent;
  font-size: 13px;
}

.appearance-trigger .el-icon {
  font-size: 16px;
}

.appearance-trigger:hover,
.appearance-trigger[aria-expanded="true"] {
  background: var(--studio-hover);
  border-color: var(--studio-accent-border);
}

:global(.el-popover.el-popper.appearance-popover) {
  max-width: calc(100vw - 20px);
  max-height: calc(100dvh - 90px);
  padding: 0;
  overflow: auto;
}

.appearance-panel {
  display: grid;
  gap: 16px;
  padding: 18px;
  font-size: 13px;
  color: var(--studio-text);
}

.appearance-panel header,
.custom-color {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.appearance-panel h2 {
  font-size: 16px;
  font-weight: 650;
}

.appearance-panel .reset {
  padding: 4px;
  border: 0;
  background: transparent;
  font-size: 12px;
  color: var(--studio-muted);
}

.appearance-panel .reset:hover {
  color: var(--studio-accent);
}

.modes {
  display: flex;
  gap: 3px;
  padding: 3px;
  border: 1px solid var(--studio-border);
  border-radius: 9px;
  background: var(--studio-input);
}

.modes button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex: 1;
  height: 30px;
  border: 0;
  border-radius: 6px;
  background: transparent;
}

.modes button[aria-pressed="true"] {
  background: var(--studio-hover);
  color: var(--studio-accent);
  font-weight: 650;
  box-shadow: inset 0 0 0 1px var(--studio-accent-border);
}

fieldset {
  min-width: 0;
  border: 0;
}

legend,
.adjustment span {
  font-weight: 600;
}

.swatches {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  padding: 10px 2px;
}

.swatches button {
  display: grid;
  place-items: center;
  width: 29px;
  height: 27px;
  border: 1px solid #0002;
  border-radius: 7px;
}

.swatches button[aria-pressed="true"] {
  outline: 2px solid var(--studio-text);
  outline-offset: 2px;
}

.swatches .el-icon {
  background: #152232;
  color: white;
  border-radius: 50%;
  padding: 2px;
}

.custom-color {
  position: relative;
  padding: 6px 9px;
  border: 1px solid var(--studio-border);
  border-radius: 7px;
  background: var(--studio-input);
  font-size: 12px;
}

.custom-color .hex,
.adjustment output {
  color: var(--studio-muted);
  font-variant-numeric: tabular-nums;
}

.custom-color label {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.custom-color input[type="color"] {
  width: 25px;
  height: 25px;
  border: 0;
  background: transparent;
  cursor: pointer;
}

.custom-color .hex {
  width: 9ch;
  padding: 4px 0;
  border: 0;
  background: transparent;
  font: 12px ui-monospace, monospace;
  text-align: right;
}

.custom-color:focus-within {
  outline: 2px solid var(--studio-accent);
}

.adjustment {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 4px;
}

.adjustment input {
  grid-column: span 2;
  width: 100%;
  height: 24px;
  accent-color: var(--studio-accent);
  cursor: pointer;
}

@media (max-width: 600px) {
  .appearance-trigger {
    width: 34px;
    padding: 0;
  }

  .appearance-trigger>span {
    display: none;
  }
}
</style>

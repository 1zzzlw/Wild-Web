<template>
  <div class="parameter">
    <label :for="id">{{ label }}</label>
    <input :id="id" type="range" :min="min" :max="max" :step="step" :value="display" :style="{ '--fill': fill + '%' }"
      :aria-valuetext="display + unit" @input="slide" @change="finish" @pointercancel="cancel" />
    <div class="number">
      <input type="number" :aria-label="label + '数值'" :min="min" :max="max" :step="step" :value="display"
        @change="finish" @keydown.enter.prevent="blur" @keydown.esc.stop="cancel" />
      <span v-if="unit">{{ unit }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'

const props = withDefaults(defineProps<{
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  unit?: string
}>(), { min: 0, max: 1, step: 0.01, unit: '' })
const emit = defineEmits<{ preview: [value: number]; change: [value: number] }>()
const id = useId()
const draft = ref<number>()
const display = computed(() => draft.value ?? props.value)
const fill = computed(() => Math.max(0, Math.min(100, (display.value - props.min) / (props.max - props.min) * 100)))
watch(() => props.value, () => { draft.value = undefined })

function slide(event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber
  draft.value = value
  emit('preview', value)
}

function finish(event: Event) {
  const input = event.target as HTMLInputElement
  const next = input.valueAsNumber
  draft.value = undefined
  const value = Number.isFinite(next) ? Math.max(props.min, Math.min(props.max, next)) : props.value
  input.value = String(value)
  emit('change', value)
}

function cancel(event: Event) {
  draft.value = undefined
  const input = event.target as HTMLInputElement
  input.value = String(props.value)
  emit('preview', props.value)
}

function blur(event: Event) {
  (event.target as HTMLInputElement).blur()
}
</script>

<style scoped>
.parameter {
  display: grid;
  grid-template-columns: 5em minmax(40px, 1fr) 68px;
  align-items: center;
  gap: 11px;
  min-height: 40px;
  font-size: 12px;
  color: var(--studio-text);
}

input {
  min-width: 0;
  width: 100%;
  font: inherit;
  color: inherit;
}

input[type=range] {
  appearance: none;
  height: 30px;
  margin: 0;
  background: transparent;
  cursor: pointer;
  accent-color: var(--studio-accent);
}

input[type=range]::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 2px;
  background: linear-gradient(to right, var(--studio-accent) var(--fill), var(--studio-border) var(--fill));
}

input[type=range]::-webkit-slider-thumb {
  appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid var(--studio-accent);
  background: var(--studio-surface);
  margin-top: -5px;
  box-shadow: 0 1px 3px var(--studio-shadow);
}

input[type=range]:active::-webkit-slider-thumb {
  background: var(--studio-accent);
}

input[type=range]::-moz-range-track {
  height: 4px;
  background: var(--studio-border);
}

input[type=range]::-moz-range-progress {
  height: 4px;
  background: var(--studio-accent);
}

input[type=range]::-moz-range-thumb {
  background: var(--studio-surface);
  border: 2px solid var(--studio-accent);
}

.number {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 8px;
  background: var(--studio-input);
  border: 1px solid var(--studio-border);
  border-radius: 7px;
  font-variant-numeric: tabular-nums;
}

.number span {
  color: var(--studio-muted);
}

.number:focus-within {
  border-color: var(--studio-accent);
}

input[type=number] {
  height: 28px;
  text-align: right;
  appearance: textfield;
  background: none;
  border: none;
}

input::-webkit-inner-spin-button,
input::-webkit-outer-spin-button {
  appearance: none;
  margin: 0;
}

@media (pointer: coarse) {
  .parameter {
    min-height: 48px;
  }

  input[type=range],
  input[type=number] {
    height: 42px;
  }
}
</style>

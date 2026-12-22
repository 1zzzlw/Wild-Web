<template>
  <div class="sample">
    <canvas v-show="!failed" ref="canvas" aria-label="材质球预览" role="img"></canvas>
    <span v-if="failed" :style="{ background: color }" title="三维预览不可用，正在显示基础颜色"></span>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import type { Blueprint, MaterialDef } from '../../types/blueprint'
import { createMaterialStudio } from '../../renderer/materialThumbnails'

const props = defineProps<{ name: string; material: MaterialDef; assets?: Blueprint['assets']; color: string }>()
const canvas = ref<HTMLCanvasElement>()
const failed = ref(false)
let studio: ReturnType<typeof createMaterialStudio> | undefined
let frame = 0

watch(() => [canvas.value, props.name, props.material, props.assets], (_, __, onCleanup) => {
  let stale = false
  onCleanup(() => { stale = true })
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(async () => {
    if (!canvas.value) return
    try {
      studio ??= createMaterialStudio(canvas.value)
      await studio.show(props.name, props.material, props.assets)
      if (!stale) failed.value = false
    } catch (error) {
      if (stale) return
      console.warn('材质预览生成失败', error)
      failed.value = true
    }
  })
}, { flush: 'post' })

onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  studio?.dispose()
})
</script>

<style scoped>
.sample {
  position: relative;
  width: 100%;
  aspect-ratio: 1;
  border-radius: 12px;
  background: radial-gradient(ellipse 36% 7% at 50% 93%, #17192055, transparent),
              linear-gradient(145deg, #ccd1d6, #8d979f 55%, #b6bfc4);
}
canvas, span { display: block; width: 100%; height: 100%; border-radius: inherit; }
</style>

<template>
  <div v-for="banner in banners" :key="banner.seq" class="region-enter-banner" role="status" aria-live="polite"
    @animationend="dismiss(banner.seq)">{{ banner.text }}</div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { useCharacterRoamingStore } from './store'

const roaming = useCharacterRoamingStore()
const banners = ref<Array<{ seq: number; text: string }>>([])
let nextSeq = 0

watch([() => roaming.region?.key, () => roaming.region?.label, () => roaming.active], ([key, label, active]) => {
  if (!active || !key || !label || !roaming.tryAnnounceRegion(key)) {
    banners.value = []
    return
  }
  banners.value = [{ seq: ++nextSeq, text: label }]
}, { immediate: true })

function dismiss(seq: number) {
  banners.value = banners.value.filter(banner => banner.seq !== seq)
}

onBeforeUnmount(() => { banners.value = [] })
</script>

<style scoped>
.region-enter-banner {
  position: absolute;
  left: 50%;
  top: 17%;
  z-index: 45;
  max-width: min(72%, 720px);
  padding: 0 24px;
  text-align: center;
  pointer-events: none;
  color: #fff;
  font-size: clamp(24px, 3.4vw, 44px);
  font-weight: 700;
  letter-spacing: 0.12em;
  line-height: 1.35;
  text-shadow:
    0 0 10px rgba(255, 255, 255, 0.65),
    0 0 26px rgba(255, 255, 255, 0.4),
    0 0 48px rgba(255, 255, 255, 0.22),
    0 1px 3px rgba(0, 0, 0, 0.55);
  animation: region-banner-enter 3.4s ease both;
  will-change: opacity, transform;
}

@keyframes region-banner-enter {
  0% {
    opacity: 0;
    transform: translate(-50%, 8px);
  }

  14% {
    opacity: 1;
    transform: translate(-50%, 0);
  }

  80% {
    opacity: 1;
    transform: translate(-50%, 0);
  }

  100% {
    opacity: 0;
    transform: translate(-50%, -6px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .region-enter-banner {
    animation-name: region-banner-fade;
    will-change: opacity;
  }
}

@keyframes region-banner-fade {
  0% {
    opacity: 0;
    transform: translate(-50%, 0);
  }

  14% {
    opacity: 1;
    transform: translate(-50%, 0);
  }

  80% {
    opacity: 1;
    transform: translate(-50%, 0);
  }

  100% {
    opacity: 0;
    transform: translate(-50%, 0);
  }
}
</style>

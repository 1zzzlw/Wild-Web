<template>
  <div class="inspector">
    <div class="inspector-tabs" role="group" aria-label="光影设置">
      <button v-for="(label, key) in tabs" :key="key" type="button" :aria-pressed="tab === key" @click="tab = key">{{
        label }}</button>
    </div>
    <div v-show="tab === 'light'" class="inspector-body">
      <section class="inspector-block">
        <div class="section-title">
          <h2>光照时段</h2>
        </div>
        <div class="periods">
          <button v-for="time in TIME_ORDER" :key="time" class="period" type="button"
            :aria-pressed="render.presets.time === time" @click="render.requestPreset({ type: 'time', value: time })">
            <img :src="'/skies/' + time + '.preview.webp'" alt="" />
            <el-icon v-if="render.presets.time === time">
              <Check />
            </el-icon>
            <span>{{ TIME_PRESETS[time].label }}</span>
          </button>
        </div>
      </section>
      <section class="inspector-block">
        <div class="section-title">
          <h2>光照微调</h2>
          <button type="button" class="quiet-action" :disabled="!lightingChanged"
            @click="worldStore.setRendering(DEFAULT_LIGHTING)">
            <el-icon>
              <RefreshLeft />
            </el-icon>重置光照
          </button>
        </div>
        <InspectorSlider v-for="control in LIGHT_CONTROLS" :key="control.key" :label="control.label"
          :value="worldStore.rendering[control.key]" :min="control.min" :max="control.max" :step="control.step"
          :unit="control.unit" @preview="updateWorldRenderingState({ [control.key]: $event })"
          @change="worldStore.setRendering({ [control.key]: $event })" />
      </section>
      <section class="inspector-block">
        <div class="section-title">
          <h2>场景环境</h2>
        </div>
        <div class="choices terrain">
          <button v-for="id in ENVIRONMENT_ORDER" :key="id" type="button"
            :aria-pressed="render.presets.environment === id"
            @click="render.requestPreset({ type: 'environment', value: id })">
            <el-icon>
              <EnvironmentIcon :preset="id" />
            </el-icon>{{ ENVIRONMENT_PRESETS[id].label }}
          </button>
        </div>
      </section>
      <section class="inspector-block">
        <div class="section-title">
          <h2>渲染质量</h2><span>阴影 {{ quality.shadowMapSize }} px</span>
        </div>
        <div class="choices">
          <button v-for="level in QUALITY_ORDER" :key="level" type="button"
            :aria-pressed="render.presets.quality === level"
            @click="render.requestPreset({ type: 'quality', value: level })">
            <el-icon v-if="render.presets.quality === level">
              <Check />
            </el-icon>{{ QUALITY_PRESETS[level].label }}
          </button>
        </div>
        <p class="note">{{ qualityHint }}</p>
      </section>
    </div>

    <div v-show="tab === 'weather'" class="inspector-body">
      <section class="inspector-block">
        <div class="section-title">
          <h2>全局天气</h2>
          <el-switch aria-label="全局天气" :model-value="worldStore.rendering.weatherEnabled"
            @change="worldStore.setRendering({ weatherEnabled: Boolean($event) })" />
        </div>
        <div class="choices weather-options">
          <button v-for="id in WORLD_WEATHER_PRESET_ORDER" :key="id" type="button"
            :title="WORLD_WEATHER_PRESETS[id].description"
            :aria-pressed="activeWeatherPreset === id && worldStore.rendering.weatherEnabled"
            @click="chooseWeather(id)">
            <el-icon>
              <component :is="weatherIcons[id]" />
            </el-icon>{{ WORLD_WEATHER_PRESETS[id].label }}
            <el-icon v-if="activeWeatherPreset === id && worldStore.rendering.weatherEnabled" class="chosen">
              <Check />
            </el-icon>
          </button>
        </div>
        <p v-if="!worldStore.rendering.weatherEnabled" class="note">天气已暂停。打开开关可恢复，选择预设可直接启用。</p>
      </section>
      <template v-if="worldStore.rendering.weatherEnabled">
        <section class="inspector-block">
          <div class="section-title">
            <h2>天气强度</h2>
            <span>{{ activeWeatherPreset ? WORLD_WEATHER_PRESETS[activeWeatherPreset].label : '自定义' }}</span>
          </div>
          <InspectorSlider v-for="control in weatherControls" :key="control.key" :label="control.label"
            :value="Math.round(worldStore.environment[control.key] * 100)" :max="100" :step="1" unit="%"
            @preview="updateWorldEnvironmentState({ [control.key]: $event / 100 })"
            @change="worldStore.setEnvironment({ [control.key]: $event / 100 })" />
        </section>
        <section class="inspector-block">
          <div class="section-title">
            <h2>环境效果</h2>
            <button type="button" class="quiet-action" @click="resetEffects">全部关闭</button>
          </div>
          <div class="effects">
            <label v-for="id in WORLD_EFFECT_ORDER" :key="id">
              {{ effectName(id) }}
              <el-switch size="small" :aria-label="effectName(id)" :model-value="effectState[id]"
                @change="toggleEffect(id, $event)" />
            </label>
          </div>
          <p class="note">波纹和反射会启用积水。开启效果时会按需提高对应的天气强度。</p>
        </section>
      </template>
    </div>
    <div v-show="tab === 'packages'" class="inspector-body">
      <WorldPackagePanel mode="look" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, reactive, ref } from 'vue'
import { Check, Cloudy, Drizzling, MostlyCloudy, Pouring, RefreshLeft, Sunny, WindPower } from '@element-plus/icons-vue'
import type { WorldEnvironmentState } from 'wild-core/materials'
import { useRenderPanelStore } from '../../stores/renderPanelStore'
import { useWorldPackageStore } from '../../stores/worldPackageStore'
import {
  TIME_ORDER, TIME_PRESETS, ENVIRONMENT_ORDER, ENVIRONMENT_PRESETS,
  QUALITY_ORDER, QUALITY_PRESETS, type QualityLevel,
} from '../../renderer/defaultWorldLook'
import {
  DEFAULT_LIGHTING, LIGHT_CONTROLS, updateWorldEnvironmentState, updateWorldRenderingState,
} from '../../renderer/worldEnvironmentRuntime'
import WorldPackagePanel from './WorldPackagePanel.vue'
import EnvironmentIcon from '../viewport/EnvironmentIcon.vue'
import InspectorSlider from './InspectorSlider.vue'
import {
  matchWorldWeatherPreset,
  WORLD_WEATHER_PRESET_ORDER,
  WORLD_WEATHER_PRESETS,
} from '../../renderer/worldWeatherRuntime'
import {
  getWorldEffectState,
  subscribeWorldEffects,
  updateWorldEffectState,
  WORLD_EFFECT_LABELS,
  WORLD_EFFECT_ORDER,
  type WorldEffectId,
  type WorldEffectState,
} from '../../renderer/worldEffectRuntime'

type WeatherKey = 'rain' | 'wetness' | 'snow' | 'dust' | 'cloudCoverage' | 'fog' | 'wind'

const tabs = { light: '光照', weather: '天气', packages: '光影包' }
const tab = ref<keyof typeof tabs>('light')
const worldStore = useWorldPackageStore()
const render = useRenderPanelStore()
const lightingChanged = computed(() => LIGHT_CONTROLS.some(({ key, initial }) => worldStore.rendering[key] !== initial))
const quality = computed(() => QUALITY_PRESETS[render.presets.quality as QualityLevel])
const qualityHint = computed(() => ({
  low: '适合快速浏览大型场景。',
  medium: '开启环境光遮蔽，增强墙角和接缝的层次。',
  high: '精细环境光遮蔽、水面反射和夜景辉光。',
})[render.presets.quality as QualityLevel])
const weatherIcons = { clear: Sunny, cloudy: Cloudy, rain: Pouring, fog: MostlyCloudy, snow: Drizzling, dust: WindPower }
const weatherControls: Array<{ key: WeatherKey; label: string }> = [
  { key: 'rain', label: '降雨' },
  { key: 'wetness', label: '表面湿润' },
  { key: 'snow', label: '积雪' },
  { key: 'dust', label: '积尘' },
  { key: 'cloudCoverage', label: '云量' },
  { key: 'fog', label: '雾强度' },
  { key: 'wind', label: '风力' },
]
const activeWeatherPreset = computed(() => matchWorldWeatherPreset(worldStore.environment))
const effectState = reactive<WorldEffectState>({ ...getWorldEffectState() })
const unsubscribe = subscribeWorldEffects(state => Object.assign(effectState, state))
onUnmounted(unsubscribe)

function chooseWeather(id: typeof WORLD_WEATHER_PRESET_ORDER[number]) {
  worldStore.setEnvironment(WORLD_WEATHER_PRESETS[id].environment)
  if (!worldStore.rendering.weatherEnabled) worldStore.setRendering({ weatherEnabled: true })
}

function effectName(id: WorldEffectId) {
  return id === 'reflections' ? '积水反射' : WORLD_EFFECT_LABELS[id].label
}

function resetEffects() {
  const reset: Partial<WorldEffectState> = {}
  for (const id of WORLD_EFFECT_ORDER) reset[id] = false
  updateWorldEffectState(reset)
}

function toggleEffect(id: WorldEffectId, value: string | number | boolean): void {
  const enabled = Boolean(value)
  updateWorldEffectState({ [id]: enabled })
  // 开启效果时若对应天气参数过低，自动提升到可见水平，避免"开了开关却看不到"。
  if (!enabled) return
  const boost: Partial<WorldEnvironmentState> = {}
  if (id === 'clouds' && worldStore.environment.cloudCoverage < 0.35) {
    boost.cloudCoverage = 0.55
  }
  if (id === 'dustParticles' && worldStore.environment.dust < 0.35) {
    boost.dust = 0.6
  }
  if (id === 'volumetricFog' && worldStore.environment.fog < 0.25) {
    boost.fog = 0.5
  }
  if ((id === 'puddles' || id === 'ripples' || id === 'reflections') && worldStore.environment.rain < 0.3) {
    boost.rain = 0.6
    if (worldStore.environment.wetness < 0.3) boost.wetness = 0.6
  }
  if (Object.keys(boost).length) worldStore.setEnvironment(boost)
}
</script>

<style scoped src="./inspector.css"></style>
<style scoped>
.periods {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 7px;
}

.inspector .period {
  position: relative;
  height: clamp(80px, 26cqi, 130px);
  overflow: hidden;
  padding: 0;
  border-color: var(--studio-border);
  background: var(--studio-input);
  color: white;
}

.period img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.period span {
  position: absolute;
  inset: auto 0 0;
  padding: 23px 0 8px;
  font-weight: 600;
  background: linear-gradient(transparent, #101821bd);
}

.period[aria-pressed=true],
.period:hover {
  outline: 2px solid var(--studio-accent);
  outline-offset: 1px;
}

.period .el-icon {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--studio-surface);
  color: var(--studio-accent);
}

.inspector .terrain button {
  flex-direction: column;
  min-height: 62px;
  padding: 6px 2px;
}

.terrain .el-icon {
  font-size: 20px;
}

.inspector .weather-options {
  grid-auto-flow: row;
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.inspector .weather-options button {
  min-height: 44px;
  position: relative;
}

.weather-options .chosen {
  position: absolute;
  top: 3px;
  right: 3px;
  font-size: 11px;
}

.effects {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 18px;
}

.effects label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 34px;
}

.note {
  margin-top: 10px;
}
</style>

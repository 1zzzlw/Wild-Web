<template>
  <section class="world-package-panel">
    <div class="section-heading">
      <div>
        <strong>{{ mode === 'material' ? '世界材质包' : '世界光影包' }}</strong>
        <p v-if="mode === 'material'">导入 .wildmat 后，可将 PBR 材质应用到当前选中的构件。</p>
        <p v-else>导入后，点击启用即可预览。</p>
      </div>
      <el-button size="small" :loading="worldStore.loading" @click="openPackageFile">
        导入 {{ packageExtension }}
      </el-button>
      <input
        ref="packageInput"
        class="hidden-input"
        type="file"
        :accept="packageExtension"
        @change="handlePackageFile"
      />
    </div>

    <div v-if="mode === 'material'" class="runtime-grid">
      <label>
        <span>默认表面细节</span>
        <el-switch aria-label="默认表面细节" :model-value="worldStore.rendering.surfaceEnabled" @change="toggleSurface" />
      </label>
    </div>

    <div v-if="message" :class="['package-message', messageType]">{{ message }}</div>
    <div v-if="worldStore.error && worldStore.error !== message" class="package-message error">{{ worldStore.error }}</div>

    <div v-if="mode === 'material'" class="package-group">
      <div class="group-title">材质包 · {{ worldStore.materialPackages.length }}</div>
      <div v-if="!worldStore.materialPackages.length" class="empty">尚未导入 .wildmat</div>
      <article v-for="item in worldStore.materialPackages" :key="item.manifest.packageId" class="package-card">
        <div class="card-title">
          <span>{{ item.manifest.name }}</span>
          <em :class="item.unsupportedFeatures.length ? 'unsupported' : 'supported'">
            {{ item.unsupportedFeatures.length ? '缺少能力' : '支持' }}
          </em>
        </div>
        <code>{{ item.manifest.materialId }} · v{{ item.manifest.version }}</code>
        <p>{{ item.manifest.family || 'neutral' }} · {{ item.manifest.license }} · {{ trustLabel(item.trust) }}</p>
        <div v-if="item.unsupportedFeatures.length" class="unsupported-list">
          {{ item.unsupportedFeatures.join('、') }}
        </div>
        <div class="card-actions">
          <el-button
            type="primary"
            plain
            size="small"
            :disabled="!selectionStore.hasSelection || item.unsupportedFeatures.length > 0"
            @click="applyMaterialPackage(item.manifest)"
          >
            应用到已选 {{ selectionStore.selectedIds.length || '' }}
          </el-button>
          <el-button type="danger" text size="small" @click="removeMaterial(item.manifest.packageId)">移除</el-button>
        </div>
      </article>
    </div>

    <div v-else class="package-group">
      <div class="group-title">光影包 · {{ worldStore.lookProfiles.length }}</div>
      <article v-for="profile in worldStore.lookProfiles" :key="profile.profileId" class="package-card">
        <div class="card-title">
          <span>{{ profile.name }}</span>
          <em :class="worldStore.activeProfileId === profile.profileId ? 'active' : 'supported'">
            {{ worldStore.activeProfileId === profile.profileId ? '使用中' : '已安装' }}
          </em>
        </div>
        <code>{{ profile.profileId }} · v{{ profile.version }}</code>
        <p>{{ profile.license || '内置/未声明许可证' }}</p>
        <div class="card-actions">
          <el-button
            type="primary"
            plain
            size="small"
            :disabled="worldStore.activeProfileId === profile.profileId"
            @click="activateLook(profile.profileId)"
          >启用</el-button>
          <el-button
            v-if="profile.profileId !== 'builtin:default'"
            type="danger"
            text
            size="small"
            @click="removeLook(profile.profileId)"
          >移除</el-button>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, toRef } from 'vue'
import { ElMessageBox } from 'element-plus'
import type { MaterialDef, PBRTextureSetAsset, ReferencedImageData } from '../../types/blueprint'
import type { WildMaterialPackageManifest } from 'wild-core/materials'
import { useSceneStore } from '../../stores/sceneStore'
import { useSelectionStore } from '../../stores/selectionStore'
import { useWorldPackageStore } from '../../stores/worldPackageStore'
import { createPatch } from '../../wild/scenePatch'
import { createSelectedMaterialBindings } from '../../wild/materialBindings'
import { createWorldPackageChannelUri } from '../../renderer/worldMaterialRuntime'
const props = withDefaults(defineProps<{ mode?: 'material' | 'look' }>(), {
  mode: 'material',
})
const mode = toRef(props, 'mode')

const worldStore = useWorldPackageStore()
const sceneStore = useSceneStore()
const selectionStore = useSelectionStore()
const packageInput = ref<HTMLInputElement>()
const message = ref('')
const messageType = ref<'success' | 'error'>('success')
const packageExtension = computed(() => mode.value === 'material' ? '.wildmat' : '.wildlook')

onMounted(() => void worldStore.initialize())

function openPackageFile(): void {
  packageInput.value?.click()
}

async function handlePackageFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  message.value = ''
  try {
    if (!file.name.toLowerCase().endsWith(packageExtension.value)) {
      throw new Error(`请选择 ${packageExtension.value} 文件`)
    }
    const id = await worldStore.importFile(file, mode.value)
    messageType.value = 'success'
    message.value = mode.value === 'material'
      ? `已安全导入 ${id}；请选择构件后再应用材质。`
      : `已安全导入 ${id}；光影包不会自动启用。`
  } catch (cause) {
    messageType.value = 'error'
    message.value = cause instanceof Error
      ? cause.message
      : '导入失败，当前场景和光影保持不变。'
  }
}

function toggleSurface(value: string | number | boolean): void {
  worldStore.setRendering({ surfaceEnabled: Boolean(value) })
}

async function applyMaterialPackage(manifest: WildMaterialPackageManifest): Promise<void> {
  if (!sceneStore.document) return
  try {
    const asset = manifestToBlueprintAsset(manifest)
    const defaults = manifest.defaults || {}
    const material: MaterialDef = {
      baseColor: defaults.baseColorTint || [1, 1, 1],
      roughness: defaults.roughness ?? 0.72,
      metallic: defaults.metallic ?? 0,
      albedo: 1,
      lightingCondition: 'D65_noon',
      textureSet: asset.assetId,
      normalScale: defaults.normalScale ?? 1,
      uvScale: defaults.uvScale ?? [1, 1],
      surfaceFamily: manifest.family,
      environmentResponse: manifest.environmentResponse,
      requiredFeatures: manifest.requiredFeatures,
    }
    const bindings = createSelectedMaterialBindings(
      sceneStore.document.blueprint, selectionStore.selectedIds, manifest.materialId, material,
    )
    if (!bindings.length) {
      messageType.value = 'error'
      message.value = '请先选择与该材质包匹配的构件。'
      return
    }
    const patch = createPatch(sceneStore.document.revision, [
      { op: 'upsert_asset', asset_id: asset.assetId, asset },
      { op: 'upsert_material', name: manifest.materialId, material },
      ...bindings,
    ], 'user', false, `应用世界材质包 ${manifest.name}`)
    const applied = await sceneStore.applyPatch(patch)
    messageType.value = applied ? 'success' : 'error'
    message.value = applied
      ? `已将 ${manifest.name} 应用到 ${bindings.length} 个构件。`
      : '材质包未通过场景校验，场景未改变。'
  } catch (cause) {
    messageType.value = 'error'
    message.value = cause instanceof Error ? cause.message : '材质包应用失败。'
  }
}

async function activateLook(profileId: string): Promise<void> {
  try {
    await worldStore.activateLook(profileId)
    messageType.value = 'success'
    message.value = `已启用 ${worldStore.lookProfiles.find(item => item.profileId === profileId)?.name || profileId}`
  } catch {
    messageType.value = 'error'
    message.value = '光影包启用失败，继续使用原光影。'
  }
}

async function removeMaterial(packageId: string): Promise<void> {
  if (!await confirmRemove('材质包')) return
  if (sceneStore.document) {
    const blueprint = sceneStore.document.blueprint
    const assetIds = new Set(Object.values(blueprint.assets || {})
      .filter(asset => asset.source.type === 'wildmat' && asset.source.uri === packageId)
      .map(asset => asset.assetId))
    const fallbackOperations = Object.entries(blueprint.materials || {})
      .filter(([, material]) => Boolean(material.textureSet && assetIds.has(material.textureSet)))
      .map(([name, material]) => ({
        op: 'upsert_material' as const,
        name,
        material: {
          ...material,
          textureSet: undefined,
          textures: undefined,
          baseColor: material.baseColor || [0.5, 0.5, 0.5],
        } as MaterialDef,
      }))
    if (fallbackOperations.length) {
      const fallbackPatch = createPatch(
        sceneStore.document.revision,
        fallbackOperations,
        'system',
        false,
        `移除材质包 ${packageId} 前回退基础材质`,
      )
      if (!await sceneStore.applyPatch(fallbackPatch)) {
        messageType.value = 'error'
        message.value = '材质回退未通过校验，包没有被移除。'
        return
      }
    }
  }
  await worldStore.removeMaterial(packageId)
  messageType.value = 'success'
  message.value = '材质包已移除；正在使用的表面已回退基础颜色。'
}

async function removeLook(profileId: string): Promise<void> {
  if (!await confirmRemove('光影包')) return
  await worldStore.removeLook(profileId)
}

async function confirmRemove(kind: string): Promise<boolean> {
  try {
    await ElMessageBox.confirm(
      `确定移除这个${kind}？正在使用的光影会先回退默认；已写入 Blueprint 的材质仍保留声明。`,
      `移除${kind}`,
      { type: 'warning', confirmButtonText: '移除', cancelButtonText: '取消' },
    )
    return true
  } catch {
    return false
  }
}

function manifestToBlueprintAsset(manifest: WildMaterialPackageManifest): PBRTextureSetAsset {
  const hash = manifest.contentHash.toLowerCase().replace(/^sha256:/, '')
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('材质包 contentHash 必须是完整 SHA-256')
  const mapChannel = (
    name: keyof WildMaterialPackageManifest['channels'],
  ): ReferencedImageData | undefined => {
    const channel = manifest.channels[name]
    if (!channel) return undefined
    return {
      encoding: 'url',
      uri: createWorldPackageChannelUri(manifest.packageId, name),
      mimeType: channel.mimeType,
      sha256: channel.sha256.toLowerCase().replace(/^sha256:/, ''),
      byteSize: channel.byteSize,
      colorSpace: channel.colorSpace,
    }
  }
  return {
    schemaVersion: '1.0',
    assetId: `pbr_${hash.slice(0, 24)}`,
    kind: 'pbr_texture_set',
    name: manifest.name,
    contentHash: `sha256:${hash}`,
    source: { type: 'wildmat', uri: manifest.packageId },
    license: manifest.license,
    maps: {
      baseColor: mapChannel('baseColor')!,
      normal: mapChannel('normal'),
      roughness: mapChannel('roughness'),
      metalness: mapChannel('metalness'),
      ambientOcclusion: mapChannel('ambientOcclusion'),
    },
    classification: { materialClass: manifest.family },
    defaults: manifest.defaults,
    createdAt: new Date().toISOString(),
  }
}

function trustLabel(trust: 'builtin' | 'verified' | 'unverified'): string {
  return trust === 'verified' ? '签名已验证' : trust === 'builtin' ? '内置可信' : '本地未签名'
}
</script>

<style scoped>
.world-package-panel { display: flex; flex-direction: column; gap: 12px; color: var(--studio-text); overflow-wrap: anywhere; }
.section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.section-heading strong { color: var(--studio-text); font-size: 13px; }
.section-heading p { margin: 4px 0 0; color: var(--studio-muted); font-size: 12px; line-height: 1.45; }
.hidden-input { display: none; }
.runtime-grid label { display: flex; align-items: center; justify-content: space-between; }
.package-message { padding: 6px 7px; border-radius: 4px; font-size: 12px; line-height: 1.45; }
.package-message.success { color: var(--studio-accent); background: var(--studio-hover); }
.package-message.error { color: var(--studio-danger); background: rgba(166, 78, 60, 0.08); }
.package-group { display: flex; flex-direction: column; gap: 6px; }
.group-title { padding-top: 7px; border-top: 1px solid var(--studio-border); color: var(--studio-text); font-size: 12px; font-weight: 600; }
.empty { color: var(--studio-muted); font-size: 12px; }
.package-card { padding: 12px; border: 1px solid var(--studio-border); border-radius: 10px; background: var(--studio-surface); }
.card-title { display: flex; align-items: center; justify-content: space-between; gap: 6px; color: var(--studio-text); font-size: 12px; }
.card-title em { padding: 2px 5px; border-radius: 8px; font-size: 12px; font-style: normal; }
.card-title .supported { color: var(--studio-accent); background: var(--studio-hover); }
.card-title .active { color: var(--studio-accent); background: var(--studio-hover); }
.card-title .unsupported { color: var(--studio-danger); background: rgba(166, 78, 60, 0.08); }
.package-card code { display: block; margin-top: 4px; overflow: hidden; color: var(--studio-accent); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.package-card p { margin: 4px 0 0; color: var(--studio-muted); font-size: 12px; }
.unsupported-list { margin-top: 4px; color: var(--studio-danger); font-size: 12px; }
.card-actions { display: flex; gap: 4px; margin-top: 6px; }
.card-actions :deep(.el-button + .el-button) { margin-left: 0; }
</style>

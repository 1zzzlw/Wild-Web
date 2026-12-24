export interface SessionBlueprintMeta {
  author?: string
  style?: string
  blueprint_type?: string
}

/** 会话列表与 blueprint.meta 共用的宽松入参：字段缺失或非字符串都按未填写处理。 */
export type BlueprintMetaSource = {
  author?: unknown
  style?: unknown
  type?: unknown
}

const BLUEPRINT_TYPE_LABELS: Record<string, string> = {
  building: '建筑',
  avatar: '角色',
  asset: '资产',
  scene: '场景',
}

function cleanText(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** 统一从 blueprint.meta 提取会话列表展示用的元信息；空白值视为未填写。 */
export function pickSessionBlueprintMeta(meta: BlueprintMetaSource | null | undefined): SessionBlueprintMeta {
  return {
    author: cleanText(meta?.author),
    style: cleanText(meta?.style),
    blueprint_type: cleanText(meta?.type),
  }
}

export function blueprintTypeLabel(type: string) {
  return BLUEPRINT_TYPE_LABELS[type] || type
}

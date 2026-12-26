import type { Blueprint } from '../types/blueprint'
import { sceneDesignError } from './compileSceneComponents'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 在切换会话前检查文件结构和版本，几何诊断仍由重建流程处理。 */
export function readSceneBlueprint(value: unknown): Blueprint {
  if (!isObject(value) || !isObject(value.meta) || !isObject(value.geometry)) {
    throw new Error('蓝图缺少 meta 或 geometry 对象')
  }

  const { version } = value.meta
  if (typeof version !== 'string' || !version) throw new Error('蓝图缺少有效的 meta.version')
  if (version !== '1.0' && version !== '1.1') {
    throw new Error(`当前支持 WILD 1.0 和 1.1，收到版本 ${version}`)
  }

  for (const key of ['elements', 'components'] as const) {
    const collection = value.geometry[key]
    if (collection !== undefined && !Array.isArray(collection)) {
      throw new Error(`蓝图的 geometry.${key} 必须是数组`)
    }
  }

  const blueprint = value as unknown as Blueprint
  const error = sceneDesignError(blueprint)
  if (error) throw new Error(error)
  return blueprint
}

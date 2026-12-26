import { Group, Vector3 } from 'three'
import type { WorldEnvironmentState } from 'wild-core/materials'
import type { WorldBlueprintInstance, WorldDocument } from 'wild-core/world'
import type { SceneDocument } from '../types/scene'
import { WorldRuntime } from './worldRuntime'

export const EDITOR_BLUEPRINT_INSTANCE_ID = 'editor:active-blueprint'
const EDITOR_CHUNK_ID = 'editor-active'

function editorBlueprintInstance(blueprintId: string): WorldBlueprintInstance {
  return {
    instanceId: EDITOR_BLUEPRINT_INSTANCE_ID,
    blueprintId,
    chunkId: EDITOR_CHUNK_ID,
    transform: { position: [0, 0, 0] },
  }
}

export function mountEditorWorld() {
  const root = new Group()
  root.name = 'EditorBlueprintPreview'
  const runtime = new WorldRuntime('editor-world')
  root.add(runtime.root)
  runtime.loadChunk(EDITOR_CHUNK_ID)
  const instance = runtime.ensureInstance(editorBlueprintInstance('editor:current'))

  return {
    root,
    runtime,
    instance,
    // 居中属于工作台的展示坐标，蓝图实例保留装配层给定的局部变换。
    centerFootprint(x: number, z: number): Vector3 {
      const previousPosition = root.position.clone()
      root.position.set(-x, 0, -z)
      runtime.root.updateWorldMatrix(true, false)
      return root.position.clone().sub(previousPosition)
    },
    dispose() {
      runtime.dispose()
      root.removeFromParent()
    },
  }
}

/** 浏览器快照只记录装配与外观，蓝图内容由工作台会话保存。 */
export function createEditorWorldDocument(
  scene: SceneDocument,
  options: {
    materialLibraries?: string[]
    renderProfile?: string
    environment?: Partial<WorldEnvironmentState>
  } = {},
): WorldDocument {
  return {
    format: 'wild.world',
    version: '1.0',
    worldId: `world:${scene.id}`,
    name: scene.name,
    revision: scene.revision,
    blueprints: { active: { blueprintId: 'active' } },
    chunks: [{ chunkId: EDITOR_CHUNK_ID, priority: 0 }],
    instances: [editorBlueprintInstance('active')],
    materialLibraries: options.materialLibraries,
    renderProfile: options.renderProfile,
    environment: options.environment,
  }
}

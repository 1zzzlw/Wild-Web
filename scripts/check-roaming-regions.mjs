import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Group, Matrix4, Vector3 } from 'three'
import { createServer } from 'vite'

const root = new URL('../', import.meta.url)
const server = await createServer({
  root: fileURLToPath(root), configFile: false, server: { middlewareMode: true, ws: false, hmr: false },
  ssr: { noExternal: ['wild-core'] }, optimizeDeps: { noDiscovery: true },
})

try {
  const { RegionLocator } = await server.ssrLoadModule('/src/extensions/characterRoaming/regionLocator.ts')
  const { createBlueprintRegions } = await server.ssrLoadModule('/src/extensions/characterRoaming/blueprintRegions.ts')
  const { resolveSceneDesign } = await server.ssrLoadModule('/src/wild/compileSceneComponents.ts')
  const { parseBlueprint } = await server.ssrLoadModule('/node_modules/wild-core/src/primitive/index.ts')
  const sample = await readFile(new URL('docs/examples/WILD几何模块练习.wild', root), 'utf8')
  const blueprint = resolveSceneDesign(JSON.parse(sample)).blueprint
  const rooms = createBlueprintRegions(blueprint)
  assert.equal(rooms.length, 2)

  const regions = new RegionLocator()
  regions.setSource('terrain:grassland', [{
    key: 'grassland', label: '草原', bounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
  }])

  const { createEditorWorldDocument, EDITOR_BLUEPRINT_INSTANCE_ID, mountEditorWorld } =
    await server.ssrLoadModule('/src/renderer/editorWorld.ts')
  const { parseWorldDocument, serializeWorldDocument } =
    await server.ssrLoadModule('/src/renderer/worldDocumentPersistence.ts')
  const { root: previewRoot, runtime, instance, centerFootprint, dispose } = mountEditorWorld()
  assert.equal(runtime.getInstance(EDITOR_BLUEPRINT_INSTANCE_ID), instance)
  assert.equal(instance.root.visible, true)
  const snapshot = createEditorWorldDocument({ id: 'test', name: '练习屋', revision: 1, blueprint, dirty: false })
  const restored = parseWorldDocument(serializeWorldDocument(snapshot))
  assert.equal(restored.instances[0].instanceId, EDITOR_BLUEPRINT_INSTANCE_ID)
  assert.equal(restored.instances[0].chunkId, instance.root.userData.chunkId)
  const editorRoot = instance.root
  assert.deepEqual(centerFootprint(3.2, 3.2).toArray(), [-3.2, 0, -3.2])
  assert.deepEqual(editorRoot.position.toArray(), [0, 0, 0])
  assert.deepEqual(editorRoot.getWorldPosition(new Vector3()).toArray(), [-3.2, 0, -3.2])
  editorRoot.updateWorldMatrix(true, false)
  regions.setSource('building:editor', rooms, editorRoot.matrixWorld)
  assert.equal(regions.locate(0, 0.18, -2.8)?.label, '一楼大厅')
  assert.equal(regions.locate(0, 1.15, 0)?.label, '一楼大厅')
  assert.equal(regions.locate(0, 3.24, 0)?.label, '二楼工作室')
  assert.equal(regions.locate(4, 0.18, 4)?.label, '草原')
  assert.equal(regions.locate(101, 0, 0), null)

  const { BlockPlacementPreview } = await server.ssrLoadModule('/src/renderer/blockPlacementPreview.ts')
  const placementPreview = new BlockPlacementPreview(previewRoot, () => {})
  const placementDraft = {
    anchor: [1, 0, 1],
    operations: [{ op: 'add_element', element: {
      id: 'test-box', type: 'primitive', shape: 'box', position: [1, 0, 1], dimensions: [1, 1, 1],
    } }],
  }
  await placementPreview.update(blueprint, placementDraft)
  const placementPosition = placementPreview.root.children[0].getWorldPosition(new Vector3())
  assert.ok(placementPosition.distanceTo(editorRoot.localToWorld(new Vector3(1, 0, 1))) < 1e-8)
  placementPreview.dispose()

  const pendingDefinition = {
    instanceId: 'pending-blueprint', blueprintId: 'forest', chunkId: 'pending',
    transform: { position: [4, 0, 2] },
  }
  const pending = runtime.ensureInstance(pendingDefinition)
  assert.equal(pending.root.visible, false)
  runtime.loadChunk('pending')
  assert.equal(pending.root.visible, true)
  runtime.ensureInstance({ ...pendingDefinition, blueprintId: 'grassland', chunkId: 'next', visible: false })
  runtime.unloadChunk('pending')
  runtime.loadChunk('next')
  assert.equal(runtime.getInstance(pendingDefinition.instanceId), pending)
  assert.equal(pending.root.userData.chunkId, 'next')
  assert.equal(pending.root.userData.blueprintId, 'grassland')
  assert.equal(pending.root.visible, false)
  assert.equal(runtime.unloadChunk('next'), 1)

  // 同一蓝图的第二个实例继承父级变换，并有自身的旋转和非等比缩放。
  const parent = new Group()
  parent.position.set(40, 6, 10)
  parent.rotation.set(0.1, Math.PI / 3, -0.15)
  const secondRoot = new Group()
  secondRoot.position.set(3, 4, -2)
  secondRoot.rotation.y = Math.PI / 2
  secondRoot.scale.set(2, 0.75, 1.3)
  parent.add(secondRoot)
  secondRoot.updateWorldMatrix(true, false)
  regions.setSource('building:second', rooms, secondRoot.matrixWorld)

  const secondLobby = secondRoot.localToWorld(new Vector3(1, 0.18, 1))
  const secondStudio = secondRoot.localToWorld(new Vector3(1, 3.24, 1))
  const originalLobby = regions.locate(...secondLobby)
  assert.equal(originalLobby?.label, '一楼大厅')
  assert.notEqual(originalLobby.key, regions.locate(0, 0.18, 0)?.key)
  assert.equal(regions.locate(...secondStudio)?.label, '二楼工作室')

  const revision = regions.revision
  const updatedRooms = rooms.map(room => room.key === 'room:lobby' ? { ...room, label: '' } : room)
  regions.setSource('building:second', updatedRooms, secondRoot.matrixWorld)
  assert.ok(regions.revision > revision)
  assert.equal(regions.locate(...secondLobby)?.key, originalLobby.key)
  assert.equal(regions.locate(...secondLobby)?.label, '')

  regions.removeSource('building:second')
  assert.equal(regions.locate(...secondLobby)?.label, '草原')
  assert.equal(regions.locate(0, 0.18, 0)?.label, '一楼大厅')
  regions.removeSource('terrain:grassland')
  assert.equal(regions.locate(...secondLobby), null)

  // 同优先级按实际多边形面积选更具体的区域。
  regions.setSource('terrain:overlap', [
    { key: 'square', label: '方形区域', bounds: { minX: 12, maxX: 15, minZ: 10, maxZ: 13 } },
    { key: 'triangle', label: '三角区域', polygon: [[10, 10], [16, 10], [16, 12]] },
  ])
  assert.equal(regions.locate(14, 0, 11)?.label, '三角区域')
  assert.equal(regions.locate(14, 0, 12)?.label, '方形区域')

  regions.setSource('building:editor', rooms, new Matrix4().makeScale(1, 0, 1))
  assert.equal(regions.locate(0, 0.18, 0), null)

  const forestFile = await readFile(new URL('docs/examples/松岚林地.scene.wild', root), 'utf8')
  const forestBlueprint = parseBlueprint(forestFile)
  // 修改文件标题，确认漫游区域名取自 regions，而非文档标题。
  forestBlueprint.meta.name = '森林区块实例'
  const forest = resolveSceneDesign(forestBlueprint).blueprint
  const forestAreas = createBlueprintRegions(forest)
  const forestWorld = new RegionLocator()
  const forestTransform = new Matrix4().makeRotationY(Math.PI / 3).setPosition(100, 4, 90)
  forestWorld.setSource('terrain:forest', forestAreas, forestTransform)
  const inForest = new Vector3(0, 0.18, 0).applyMatrix4(forestTransform)
  const outOfForest = new Vector3(22, 0.18, 0).applyMatrix4(forestTransform)
  const aboveForest = new Vector3(0, 7, 0).applyMatrix4(forestTransform)
  assert.equal(forestWorld.locate(...inForest)?.label, '松岚林地')
  assert.equal(forestWorld.locate(...outOfForest), null)
  assert.equal(forestWorld.locate(...aboveForest), null)

  const buildingTransform = forestTransform.clone().multiply(editorRoot.matrixWorld)
  forestWorld.setSource('building:forest-hut', rooms, buildingTransform)
  assert.equal(forestWorld.locate(...inForest)?.label, '一楼大厅')
  forestWorld.removeSource('building:forest-hut')
  assert.equal(forestWorld.locate(...inForest)?.label, '松岚林地')

  const unnamedForest = structuredClone(forest)
  delete unnamedForest.geometry.regions[0].name
  forestWorld.setSource('terrain:forest', createBlueprintRegions(unnamedForest), forestTransform)
  assert.equal(forestWorld.locate(...inForest)?.label, '')
  dispose()
  console.log('漫游区域检查通过（练习屋、森林蓝图、多实例变换、房间优先级和区块卸载）')
} finally {
  await server.close()
}

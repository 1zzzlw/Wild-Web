import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

// 从工作台实际使用的 Core 读源码，覆盖文件导入、编辑、重建与旧稿兼容。
const root = fileURLToPath(new URL('../', import.meta.url))
const server = await createServer({
  root, configFile: false, server: { middlewareMode: true, ws: false, hmr: false },
  ssr: { noExternal: ['wild-core'] }, optimizeDeps: { noDiscovery: true },
})
async function run(file, id) {
  const { compileSceneComponents, resolveSceneDesign } = await server.ssrLoadModule('/src/wild/compileSceneComponents.ts')
  const { validateBlueprint } = await server.ssrLoadModule('/src/wild/sceneValidator.ts')
  const { applyPatchToBlueprint } = await server.ssrLoadModule('/src/wild/scenePatch.ts')
  const { parseBlueprint, reconstructEntity } = await server.ssrLoadModule('/node_modules/wild-core/src/primitive/index.ts')
  if (file) {
    const source = parseBlueprint(await readFile(file, 'utf8'))
    const compiled = compileSceneComponents(source)
    const issues = validateBlueprint(source, compiled)
    const model = issues.some(issue => issue.level === 'error') ? null : await reconstructEntity(compiled.blueprint)
    if (model) issues.push(...model.diagnostics)
    const geometry = compiled.resolvedBlueprint.geometry
    const resolved = id && [geometry.elements, geometry.components, geometry.instances]
      .map(items => items?.find(item => item.id === id)).find(Boolean)
    const generated = id && compiled.mapping.generatedElementIdsByComponentId[id]
    if (id && !resolved && !generated && !issues.some(issue => issue.level === 'error')) {
      throw new Error('找不到构件、实例或排布 ' + id)
    }
    console.log(JSON.stringify({
      elevations: compiled.elevations, roomGraph: compiled.roomGraph,
      resolved, generated,
      instances: compiled.blueprint.geometry.instances?.length ?? 0, meshes: model?.meshes.length ?? null, issues,
    }, null, 2))
    if (issues.some(issue => issue.level === 'error')) process.exitCode = 1
    return
  }
  const read = async name => readFile(new URL('../docs/examples/' + name + '.wild', import.meta.url), 'utf8')
  const { createPlanOpening, getFloorPlan, getFloorPlanLevels, getResolvedFloorPlan, getResolvedFloorPlanLevels } =
    await server.ssrLoadModule('/src/wild/floorPlan.ts')
  const { readSceneBlueprint } = await server.ssrLoadModule('/src/wild/blueprintInput.ts')
  const oldText = await read('两层学习屋')
  const old = parseBlueprint(oldText)
  const legacyInput = JSON.parse(oldText)
  assert.equal(readSceneBlueprint(legacyInput), legacyInput)
  const forest = JSON.parse(await read('松岚林地.scene'))
  assert.equal(readSceneBlueprint(forest).meta.version, '1.1')
  assert.throws(() => readSceneBlueprint({ ...legacyInput, meta: { ...legacyInput.meta, version: '2.0' } }), /2\.0/)
  assert.throws(() => readSceneBlueprint({ format: 'wild.world', version: '1.0' }), /meta 或 geometry/)
  const text = await read('两层学习屋-参数化')
  const source = parseBlueprint(text)
  const find = (bp, id) => [...bp.geometry.elements, ...bp.geometry.components ?? []].find(item => item.id === id)
  const near = (value, target) => assert.ok(Math.abs(value - target) < 1e-6, value + ' ≠ ' + target)
  function check(bp) {
    const compiled = compileSceneComponents(bp)
    assert.deepEqual(compiled.diagnostics, [])
    assert.deepEqual(validateBlueprint(bp, compiled).filter(issue => issue.level === 'error'), [])
    return compiled
  }
  const legacy = check(old)
  const design = check(source)
  const resolved = design.resolvedBlueprint
  assert.deepEqual(resolveSceneDesign(source).blueprint, resolved)
  assert.deepEqual(design.roomGraph.neighbors.lobby, ['studio'])
  assert.deepEqual(design.roomGraph.entrances, ['lobby'])
  assert.deepEqual(design.roomGraph.unreachable, [])
  assert.equal(design.mapping.generatedElementIdsByComponentId['facade-slats'].length, 4)
  assert.equal(design.mapping.componentIdByGeneratedElementId['entry-canopy__slab'], 'entry-canopy')
  const original = await reconstructEntity(legacy.blueprint)
  const model = await reconstructEntity(design.blueprint)
  const direct = await reconstructEntity(source)
  assert.ok(original.meshes.length > 0 && model.meshes.length > 0)
  assert.equal(model.meshes.length, direct.meshes.length)
  for (const result of [original, model, direct]) {
    assert.deepEqual(result.diagnostics.filter(d => d.level === 'error'), [])
    assert.ok(result.meshes.every(mesh => mesh.geometry.every(Number.isFinite)))
  }

  const changed = applyPatchToBlueprint(source, { operations: [
    { op: 'update_level', id: 'L1', height: 3.24 },
    { op: 'update_component', id: 'upper-window-front-right', changes: { width: 1.3 } },
  ] })
  const updated = check(parseBlueprint(JSON.stringify(changed))).resolvedBlueprint
  near(find(updated, 'upper-wall-front').from[1], 3.42)
  near(find(updated, 'ground-wall-front').to[1], 3.20)
  near(find(updated, 'main-roof').position[1], 6.30)
  near(find(updated, 'upper-window-front-right').from[0], 3.75)
  near(find(updated, 'upper-window-front-right').from[1], 4.23)
  near(find(updated, 'stair-to-upper').stepHeight, 0.18)
  near(find(updated, 'stair-to-upper').stepDepth, 0.24)
  near(updated.geometry.instances[0].position[1], 4.97)
  assert.equal(find(changed, 'upper-window-front-right').from, undefined)
  assert.equal(find(changed, 'stair-to-upper').stepHeight, undefined)
  assert.equal(changed.geometry.instances, undefined)
  assert.deepEqual(source, parseBlueprint(text))
  assert.deepEqual(getFloorPlanLevels(changed).filter(level => level.id).map(level => level.elevation), [0.18, 3.42])
  const resolvedDesign = resolveSceneDesign(changed)
  const planLevels = getResolvedFloorPlanLevels(resolvedDesign)
  const upperPlan = getResolvedFloorPlan(resolvedDesign.blueprint, 3.42, planLevels)
  assert.deepEqual(upperPlan, getFloorPlan(changed, 3.42))
  assert.ok(upperPlan.walls.some(wall => wall.id === 'upper-wall-front'))
  const newDoor = createPlanOpening(source, 'door', 'upper-wall-east', [6.3, 2], { id: 'new-door', baseY: 3.24 })
  const withDoor = applyPatchToBlueprint(source, { source: 'user', operations: [
    newDoor, { op: 'update_level', id: 'L1', height: 3.24 },
  ] })
  assert.equal(find(withDoor, 'new-door').anchor.horizontal, 'start')
  near(find(check(parseBlueprint(JSON.stringify(withDoor))).resolvedBlueprint, 'new-door').from[1], 3.42)

  const countOnly = structuredClone(old)
  const stair = find(countOnly, 'stair-to-upper')
  delete stair.stepHeight
  delete stair.stepDepth
  const fixed = check(countOnly).resolvedBlueprint
  near(find(fixed, stair.id).stepHeight, 0.17)
  near(find(fixed, stair.id).stepDepth, 0.24)
  const auto = structuredClone(source)
  const linked = find(auto, stair.id)
  delete linked.stepCount
  const derived = find(check(auto).resolvedBlueprint, stair.id)
  near(derived.stepCount * derived.stepHeight, 3.06)
  near(derived.stepCount * derived.stepDepth, 4.32)
  linked.stepHeight = 0.17
  assert.equal(find(check(auto).resolvedBlueprint, stair.id).stepCount, 18)
  assert.equal(linked.stepCount, undefined)
  const widened = structuredClone(source)
  const hole = find(widened, 'floor-upper').holes[0].polygon
  hole[0][0] = hole[3][0] = 4.30
  const rail = find(check(widened).resolvedBlueprint, 'stairwell-guard')
  near(Math.min(...rail.path.map(point => point[0])), 4.26)
  const shifted = structuredClone(source)
  find(shifted, 'entry-door').anchor.offset += 0.1
  find(shifted, 'entry-canopy').params.width = 2.65
  const shiftedDesign = check(shifted)
  near(find(shiftedDesign.resolvedBlueprint, 'upper-window-front-left').from[0], 0.8)
  near(find(shiftedDesign.blueprint, 'entry-canopy__slab').dimensions[0], 2.65)
  near(find(shiftedDesign.blueprint, 'entry-canopy__lip').dimensions[0], 2.65)

  function expectDiagnostic(code, change) {
    const copy = structuredClone(source)
    change(copy)
    const issues = compileSceneComponents(copy).diagnostics
    const issue = issues.find(d => d.code === code)
    assert.ok(issue, JSON.stringify({ code, issues }))
    return issue
  }
  expectDiagnostic('DESIGN_CONSTRAINT_INVALID', bp => { bp.levels.L1 = { above: 'L2', height: 3 } })
  const rise = expectDiagnostic('STAIR_RISE_MISMATCH', bp => { find(bp, stair.id).stepHeight = 0.20 })
  assert.equal(rise.level, 'error')
  near(rise.expected, 3.06)
  near(rise.actual, 3.60)
  near(rise.deviation, 0.54)
  expectDiagnostic('STAIR_RUN_MISMATCH', bp => { find(bp, stair.id).stepDepth = 0.21 })
  expectDiagnostic('DESIGN_CONSTRAINT_INVALID', bp => {
    const flight = find(bp, stair.id)
    delete flight.stepCount
    flight.stepHeight = 0.0001
  })
  expectDiagnostic('DESIGN_CONSTRAINT_INVALID', bp => { find(bp, 'stairwell-guard').followHole = 'missing' })
  expectDiagnostic('DESIGN_CONSTRAINT_INVALID', bp => {
    find(bp, 'entry-door').anchor = { horizontal: 'alignTo', alignTo: 'upper-window-front-left', sillHeight: 0 }
  })
  expectDiagnostic('STAIR_LANDING_BLOCKED', bp => { find(bp, stair.id).width = 1.6 })
  expectDiagnostic('OPENING_OVERLAP', bp => { find(bp, 'entry-door').anchor.offset = 3.6 })
  expectDiagnostic('ROOM_UNREACHABLE', bp => { delete bp.geometry.rooms[0].entrance })
  expectDiagnostic('ROOM_INVALID', bp => { bp.geometry.rooms[1].floor = 'floor-ground' })
  expectDiagnostic('ROOM_INVALID', bp => {
    bp.geometry.elements.push({ ...find(bp, 'floor-ground'), id: 'another-floor' })
    bp.geometry.rooms[0].floor = 'another-floor'
  })
  expectDiagnostic('ROOF_SUPPORT_MISSING', bp => { find(bp, 'main-roof').position[1] = 0.25 })
  expectDiagnostic('PLACEMENT_EXPANSION_FAILED', bp => { bp.geometry.placements[0].layout.count = 4097 })
  const invalid = structuredClone(source)
  find(invalid, 'entry-door').from = [0, 0, 0]
  assert.throws(() => parseBlueprint(JSON.stringify(invalid)), /schema validation failed.*from.*anchor/)
  const invalidLevel = structuredClone(source)
  invalidLevel.levels.L2.elevation = 3.24
  assert.throws(() => parseBlueprint(JSON.stringify(invalidLevel)), /levels.L2.*elevation.*above/)
  console.log('WILD 设计规则通过，旧稿和参数化示例网格数', original.meshes.length, model.meshes.length)
}

try {
  await run(process.argv[2], process.argv[3])
} catch (error) {
  if (!process.argv[2]) throw error
  console.error(error.message)
  process.exitCode = 1
} finally {
  await server.close()
}

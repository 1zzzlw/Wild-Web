import { createWallCoordinateFrame, getRecipeDefaults } from 'wild-core/compiler'
import { triangulatePolygon } from 'wild-core/primitive'
import type { ArcCurve, CabinetComponent, DoorComponent, ElevatorComponent, OpeningLeaf, Vec3, WallParams } from 'wild-core/types'
import type { Blueprint, GeometryElement, MaterialDef } from '../types/blueprint'
import type { SceneOperation } from '../types/scenePatch'
import { createBlockPlacement } from './blockPlacement'
import { circleOutline, createPlanOpening, createPlanWall, getFloorPlanLevels, planDistance, planRectangle, wallSlabOutline, type FloorPlan, type PlanPoint } from './floorPlan'
import type { PlanTool } from './buildingTools'
import { defaultWallTrim, wallTrimMaterialOperations } from './wallTrim'

export interface ToolGeometryContext {
  blueprint: Blueprint
  plan: FloorPlan
  base: number
  wallHeight: number
  wallThickness: number
  upperLevel?: number
  selection: readonly string[]
}

export function arcFromThreePoints(start: PlanPoint, end: PlanPoint, through: PlanPoint, y: number) {
  const x = end[0] - start[0], z = end[1] - start[1]
  const u = through[0] - start[0], v = through[1] - start[1]
  const determinant = 2 * (x * v - z * u)
  if (Math.abs(determinant) < .0025) throw new Error('弧墙的三个点不能在同一直线上')
  const a = x * x + z * z, b = u * u + v * v
  const cx = start[0] + (a * v - b * z) / determinant
  const cz = start[1] + (x * b - u * a) / determinant
  const radius = Math.hypot(start[0] - cx, start[1] - cz)
  const turn = 2 * Math.PI
  const angle = (point: PlanPoint) => Math.atan2(point[1] - cz, point[0] - cx)
  const first = angle(start)
  const counterclockwise = (point: PlanPoint) => (angle(point) - first + turn) % turn
  const arc = counterclockwise(end)
  const sweep = counterclockwise(through) < arc ? arc : arc - turn
  const segments = Math.max(12, Math.ceil(Math.abs(sweep) * 28))
  const curve: ArcCurve = { type: 'arc', center: [cx, y, cz], sweep: sweep * 180 / Math.PI, segments }
  const path: PlanPoint[] = Array.from({ length: segments + 1 }, (_, index) => {
    const radians = first + sweep * index / segments
    return [cx + radius * Math.cos(radians), cz + radius * Math.sin(radians)]
  })
  return { curve, path, radius }
}

const world = ([x, z]: PlanPoint, y: number): Vec3 => [x, y, z]
const add = (element: GeometryElement): SceneOperation => ({ op: 'add_element', element })
type ToolSurface = {
  name: string
  color: Vec3
  finish?: Partial<Pick<MaterialDef, 'surfaceFamily' | 'surfacePattern' | 'roughness' | 'metallic' | 'uvScale' | 'plantCover'
    | 'materialClass' | 'transmission' | 'ior' | 'thickness' | 'side'
    | 'clearcoat' | 'clearcoatRoughness' | 'anisotropy' | 'sheen' | 'sheenColor'>>
}
/** 工具落笔写入蓝图的表面。颜色按 sRGB 取值，与真实建筑表面反照率同一量级。 */
const SURFACES = {
  plaster: { name: '建模_墙面灰泥', color: [.875, .858, .82], finish: { surfaceFamily: 'masonry', surfacePattern: 'plaster', roughness: .87 } },
  floor: { name: '建模_室内地板', color: [.54, .378, .228], finish: { surfaceFamily: 'wood', surfacePattern: 'planks', roughness: .57, clearcoat: .12, clearcoatRoughness: .42 } },
  paving: { name: '建模_室外铺地', color: [.675, .66, .62], finish: { surfaceFamily: 'mineral', surfacePattern: 'tiles', roughness: .8 } },
  terrace: { name: '建模_露台', color: [.43, .335, .245], finish: { surfaceFamily: 'wood', surfacePattern: 'planks', roughness: .68 } },
  ceiling: { name: '建模_白色顶板', color: [.9, .898, .882], finish: { surfaceFamily: 'masonry', surfacePattern: 'plaster', roughness: .88 } },
  roof: { name: '建模_屋面', color: [.455, .215, .135], finish: { surfaceFamily: 'mineral', surfacePattern: 'tiles', uvScale: [1.5, 2.2], roughness: .72 } },
  slate: { name: '建模_青灰瓦', color: [.185, .205, .23], finish: { surfaceFamily: 'mineral', surfacePattern: 'tiles', uvScale: [1.9, 2.8], roughness: .58 } },
  patina: { name: '建模_铜绿屋面', color: [.19, .425, .365], finish: { surfaceFamily: 'metal', metallic: .28, roughness: .5, side: 'double', clearcoat: .1, clearcoatRoughness: .55 } },
  structure: { name: '建模_结构混凝土', color: [.67, .66, .63], finish: { surfaceFamily: 'mineral', surfacePattern: 'concrete', roughness: .84 } },
  niche: { name: '建模_壁龛衬板', color: [.455, .315, .2], finish: { surfaceFamily: 'wood', roughness: .62 } },
  flue: { name: '建模_烟道砂浆', color: [.61, .585, .53], finish: { surfaceFamily: 'mineral', surfacePattern: 'concrete', roughness: .88 } },
  grass: { name: '建模_草坪草叶', color: [.225, .385, .125], finish: { plantCover: { kind: 'blade', size: .085, density: 1250 } } },
  hedge: { name: '建模_绿篱叶片', color: [.22, .4, .12], finish: { plantCover: { kind: 'leaf', size: .096, density: 715 } } },
  planting: { name: '建模_地被植物', color: [.23, .345, .11], finish: { plantCover: { kind: 'leaf', size: .156, density: 245 } } },
  metal: { name: '建模_设备金属', color: [.6, .62, .64], finish: { surfaceFamily: 'metal', surfacePattern: 'brushed', metallic: .74, roughness: .32, anisotropy: .25 } },
  aluminum: { name: '建模_炭黑铝型材', color: [.168, .178, .194], finish: { surfaceFamily: 'metal', surfacePattern: 'brushed', roughness: .44, metallic: .22, clearcoat: .16, clearcoatRoughness: .42 } },
  glass: { name: '建模_浅青钢化玻璃', color: [.78, .9, .925], finish: { materialClass: 'glass', roughness: .04, transmission: .9, ior: 1.52, thickness: .012 } },
  maple: { name: '建模_浅枫木', color: [.72, .545, .345], finish: { surfaceFamily: 'wood', roughness: .5, clearcoat: .08, clearcoatRoughness: .5 } },
  copper: { name: '建模_铜管', color: [.735, .415, .26], finish: { surfaceFamily: 'metal', metallic: .86, roughness: .28 } },
  shadow: { name: '建模_深色部件', color: [.095, .1, .112], finish: { roughness: .55 } },
  cabinet: { name: '建模_柜体', color: [.335, .425, .39], finish: { surfaceFamily: 'neutral', roughness: .44, clearcoat: .22, clearcoatRoughness: .38 } },
  worktop: { name: '建模_浅色石材台面', color: [.84, .82, .78], finish: { surfaceFamily: 'mineral', surfacePattern: 'quartz', roughness: .24 } },
  rock: { name: '建模_景石', color: [.37, .372, .355], finish: { surfaceFamily: 'mineral', surfacePattern: 'travertine', roughness: .86 } },
  steel: { name: '建模_拉丝不锈钢', color: [.63, .64, .65], finish: { surfaceFamily: 'metal', surfacePattern: 'brushed', metallic: .86, roughness: .28, anisotropy: .3 } },
  oak: { name: '建模_橡木家具', color: [.565, .395, .235], finish: { surfaceFamily: 'wood', surfacePattern: 'planks', roughness: .55, clearcoat: .1, clearcoatRoughness: .45 } },
  elevatorCab: { name: '建模_电梯轿厢钢', color: [.66, .64, .6], finish: { surfaceFamily: 'metal', surfacePattern: 'brushed', metallic: .82, roughness: .3, anisotropy: .28, clearcoat: .06, clearcoatRoughness: .4 } },
  elevatorFrame: { name: '建模_电梯深灰框架', color: [.13, .135, .145], finish: { surfaceFamily: 'metal', surfacePattern: 'brushed', metallic: .62, roughness: .4, anisotropy: .2 } },
  elevatorFloor: { name: '建模_电梯石材地面', color: [.31, .31, .3], finish: { surfaceFamily: 'mineral', surfacePattern: 'tiles', uvScale: [.7, .7], roughness: .42 } },
} satisfies Record<string, ToolSurface>

const cabinetDefaults = getRecipeDefaults('cabinet') as Required<Pick<CabinetComponent, 'width' | 'depth' | 'height' | 'bays'>>

const DOOR_PRESETS: Partial<Record<PlanTool, {
  width: number
  height: number
  details: Pick<DoorComponent, 'doorStyle' | 'leafRows' | 'frameWidth' | 'leafDepth'>
  frame: ToolSurface
  leaf: ToolSurface
  panel: ToolSurface
  hardware: ToolSurface
}>> = {
  walnutDoor: {
    width: .94, height: 2.16, details: { doorStyle: 'single', leafRows: 2, frameWidth: .056, leafDepth: .045 },
    frame: { name: '建模_深胡桃木门框', color: [.175, .082, .042], finish: { surfaceFamily: 'wood', roughness: .48 } },
    leaf: { name: '建模_胡桃木门板', color: [.365, .19, .092], finish: { surfaceFamily: 'wood', roughness: .44, clearcoat: .1, clearcoatRoughness: .5 } },
    panel: { name: '建模_拼花胡桃木门芯', color: [.475, .26, .125], finish: { surfaceFamily: 'wood', roughness: .48 } },
    hardware: { name: '建模_门锁拉丝黄铜', color: [.73, .56, .3], finish: { surfaceFamily: 'metal', surfacePattern: 'brushed', metallic: .84, roughness: .28, anisotropy: .25 } },
  },
  oakDoubleDoor: {
    width: 1.64, height: 2.24, details: { doorStyle: 'double', leafRows: 3, frameWidth: .078, leafDepth: .045 },
    frame: { name: '建模_暖橡木门框', color: [.44, .265, .125], finish: { surfaceFamily: 'wood', roughness: .52 } },
    leaf: { name: '建模_浅橡木门板', color: [.665, .455, .245], finish: { surfaceFamily: 'wood', roughness: .47, clearcoat: .08, clearcoatRoughness: .5 } },
    panel: { name: '建模_浅橡木门芯', color: [.775, .565, .325], finish: { surfaceFamily: 'wood', roughness: .5 } },
    hardware: { name: '建模_门锁深色钢', color: [.2, .212, .225], finish: { surfaceFamily: 'metal', surfacePattern: 'brushed', metallic: .8, roughness: .3, anisotropy: .25 } },
  },
  slidingDoor: {
    width: 1.12, height: 2.18, details: { doorStyle: 'single', frameWidth: .044, leafDepth: .036 },
    frame: { name: '建模_推拉门框', color: [.168, .178, .194], finish: { surfaceFamily: 'metal', surfacePattern: 'brushed', roughness: .42, metallic: .28 } },
    leaf: SURFACES.aluminum,
    panel: SURFACES.glass,
    hardware: SURFACES.steel,
  },
}

function buildSlidingDoorLeaf(door: DoorComponent, thickness: number, side: number, glass: string, hardware: string): OpeningLeaf {
  const border = door.frameWidth!
  const width = door.width - 2 * border
  const height = door.height - border
  const depth = door.leafDepth!
  const stile = .048
  // 门扇搭接两侧门框，整扇沿点击侧的墙外平移，背面保留 6 mm 间隙。
  const z = side * (thickness / 2 + .006 + depth / 2)
  const parts: OpeningLeaf['parts'] = []
  function rail(x: number, y: number, w: number, h: number, d = depth, offset = 0, material?: string) {
    parts.push({ shape: 'box', dimensions: [w, h, d], position: [x, y, z + side * offset], bevel: .002, material })
  }
  for (const x of [0, width]) rail(x, height / 2 + .014, stile, height + .012)
  rail(width / 2, .052, width - stile, .088)
  rail(width / 2, height - .008, width - stile, .056)
  const paneHeight = (height - .036 - .096 - .028) / 2
  for (const y of [.096, .124 + paneHeight]) rail(width / 2, y + paneHeight / 2, width - stile, paneHeight, .012, 0, glass)
  rail(width / 2, .11 + paneHeight, width - stile, .028)
  const pullX = door.interaction && door.interaction.hingeSide === 'left' ? width : 0
  for (const y of [.89, 1.23]) rail(pullX, y, .023, .023, .05, depth / 2 + .025, hardware)
  rail(pullX, 1.06, .024, .405, .022, depth / 2 + .059, hardware)
  return { parts }
}

function buildPanelDoorLeaves(door: DoorComponent, reveal: string, panel: string, hardware: string): OpeningLeaf[] {
  const count = door.doorStyle === 'double' ? 2 : 1
  const frame = door.frameWidth ?? .08
  const width = (door.width - 2 * frame) / count
  const height = door.height - frame
  const depth = door.leafDepth ?? .04
  const rows = door.leafRows ?? 2
  const rail = .091
  const stile = .091
  const bottom = .17
  const top = .105
  const panelHeight = (height - bottom - top - rail * (rows - 1)) / rows
  const panelWidth = width - 2 * stile - .012
  const box = (dimensions: Vec3, position: Vec3, bevel: number, material?: string): OpeningLeaf['parts'][number] => ({
    shape: 'box', dimensions, position, bevel, material,
  })
  return Array.from({ length: count }, (_, index) => {
    const parts: OpeningLeaf['parts'] = [
      box([stile, height - .014, depth], [stile / 2 + .005, height / 2, 0], .006),
      box([stile, height - .014, depth], [width - stile / 2 - .005, height / 2, 0], .006),
      box([panelWidth + .005, bottom - .009, depth], [width / 2, bottom / 2 + .004, 0], .006),
      box([panelWidth + .005, top - .009, depth], [width / 2, height - top / 2 - .004, 0], .006),
    ]
    for (let row = 0; row < rows; row++) {
      const y = bottom + row * (panelHeight + rail)
      parts.push(
        box([panelWidth + .006, panelHeight + .008, depth * .47], [width / 2, y + panelHeight / 2, 0], .003, reveal),
        box([panelWidth - .027, panelHeight - .026, depth * .82], [width / 2, y + panelHeight / 2, 0], .014, panel),
      )
      if (row < rows - 1) parts.push(box([panelWidth + .005, rail, depth], [width / 2, y + panelHeight + rail / 2, 0], .006))
    }
    const edge = stile / 2 + .005
    const handleX = index === 0 ? width - edge : edge
    const handleY = Math.min(1.04, height / 2)
    const leverDirection = index === 0 ? -1 : 1
    // 合页布置在门扇的铰接边，随扇体一同开合。
    const hingeRight = count === 2 ? index === 1 : Boolean(door.interaction && door.interaction.hingeSide === 'right')
    const hingeX = hingeRight ? width - .004 : .004
    for (const hingeY of [.235, height / 2, height - .235]) {
      parts.push({ shape: 'cylinder', radius: .0082, height: .105, segments: 20,
        position: [hingeX, hingeY, 0], material: hardware })
    }
    for (const side of [-1, 1]) {
      parts.push(
        box([.046, .182, .012], [handleX, handleY - .036, side * (depth / 2 + .006)], .006, hardware),
        { shape: 'cylinder', radius: .013, height: .043, segments: 24,
          position: [handleX, handleY, side * (depth / 2 + .028)], rotation: [Math.PI / 2, 0, 0], material: hardware },
        box([.115, .022, .028], [handleX + leverDirection * .047, handleY, side * (depth / 2 + .049)], .010, hardware),
        { shape: 'cylinder', radius: .009, height: .004, segments: 20,
          position: [handleX, handleY - .076, side * (depth / 2 + .014)], rotation: [Math.PI / 2, 0, 0], material: reveal },
      )
    }
    return { parts }
  })
}

export function makeWallToolDraft(tool: PlanTool, point: PlanPoint, wallId: string, height: number | undefined, id: string, context: ToolGeometryContext) {
  const { blueprint, base } = context
  const wall = blueprint.geometry.elements.find(element => element.id === wallId && element.type === 'wall') as unknown as WallParams | undefined
  if (!wall || (Array.isArray(wall.curve) ? wall.curve.some(part => part.type !== 'line') : wall.curve && wall.curve.type !== 'line')) {
    throw new Error('请选择当前楼层的直墙')
  }
  const frame = createWallCoordinateFrame(wall)
  function normalOffset(along: number) {
    const origin = frame.pointAt(along, 0, 0)
    const normal = frame.normalAt(along)
    return (point[0] - origin[0]) * normal[0] + (point[1] - origin[2]) * normal[2]
  }
  if (tool === 'opening' || tool === 'niche') {
    const { component } = createPlanOpening(blueprint, tool === 'opening' ? 'door' : 'window', wallId, point,
      { id, baseY: base, height, ...(tool === 'niche' ? { width: Math.min(.7, frame.length - .1), openingHeight: .55 } : {}) })
    if (component.type !== 'door' && component.type !== 'window') throw new Error('开口类型无效')
    const [along, bottom] = component.from
    const side = normalOffset(along + component.width / 2) < 0 ? -1 : 1
    const recess = Math.min(.16, wall.thickness * .65)
    const element: GeometryElement = { id, type: 'opening', parentWall: wallId, width: component.width, height: component.height,
      style: tool === 'opening' ? 'arched' : 'rectangular', from: [along, bottom, tool === 'niche' ? -side * recess / 2 : 0],
      ...(tool === 'opening' ? { cutoutOnly: true } : { depth: wall.thickness - recess, material: SURFACES.niche.name }),
    }
    return wallDraft([...surfaceOperations(blueprint, tool === 'niche' ? SURFACES.niche : undefined), add(element)], along, bottom, component.width, component.height)
  }
  const doorPreset = DOOR_PRESETS[tool]
  if (doorPreset && wall.curve) throw new Error('这类门需要无曲线段的直墙')
  const type = doorPreset ? 'door' : tool === 'sill' ? 'canopy' : tool === 'shadedWindow' ? 'window' : tool
  if (type !== 'door' && type !== 'window' && type !== 'bay_window' && type !== 'balcony' && type !== 'canopy') {
    throw new Error('该构件不支持墙面放置')
  }
  const { operations } = createBlockPlacement({ kind: 'component', label: type, type, id }, blueprint,
    world(point, height ?? base), wallId,
    { useDefaultHeight: height === undefined, levelBase: base, width: doorPreset?.width, height: doorPreset?.height })
  const operation = operations[0]
  if (operation?.op !== 'add_component' || !('width' in operation.component) || !('parentWall' in operation.component)) {
    throw new Error('无法生成此墙面构件')
  }
  const component = operation.component
  if (component.type === 'window' || component.type === 'bay_window') {
    component.frameWidth = component.type === 'window' ? .06 : .05
    component.frameMaterial = SURFACES.aluminum.name
    component.glassMaterial = SURFACES.glass.name
    if (tool === 'window' && component.type === 'window') {
      component.horizontalMullions = 1
      component.mullionWidth = .024
    }
    operations.push(...surfaceOperations(blueprint, SURFACES.aluminum), ...surfaceOperations(blueprint, SURFACES.glass))
  }
  if (tool === 'shadedWindow' && component.type === 'window') {
    component.shade = {}
    if (height !== undefined) {
      const offset = normalOffset(component.from[0] + component.width / 2)
      if (Math.abs(offset) > 1e-4) component.shade.side = offset > 0 ? 1 : -1
    }
    delete component.interaction
  }
  if (doorPreset && component.type === 'door') {
    Object.assign(component, doorPreset.details, {
      leafDepth: Math.min(doorPreset.details.leafDepth ?? .045, wall.thickness),
      frameMaterial: doorPreset.frame.name,
      leafMaterial: doorPreset.leaf.name,
    })
    if (tool === 'slidingDoor') {
      const along = component.from[0] + component.width / 2
      const side = normalOffset(along) < 0 ? -1 : 1
      component.interaction = { mode: 'slide', hingeSide: along >= frame.length / 2 ? 'left' : 'right',
        openDistance: component.width - 2 * component.frameWidth! + .024 }
      component.leaves = [buildSlidingDoorLeaf(component, wall.thickness, side, doorPreset.panel.name, doorPreset.hardware.name)]
    } else {
      component.leaves = buildPanelDoorLeaves(component, doorPreset.frame.name, doorPreset.panel.name, doorPreset.hardware.name)
    }
    for (const surface of [doorPreset.frame, doorPreset.leaf, doorPreset.panel, doorPreset.hardware]) {
      operations.push(...surfaceOperations(blueprint, surface))
    }
  } else if (component.type === 'door') {
    component.frameWidth = .06
    component.leafRows = 2
    component.leafDepth = Math.min(.04, wall.thickness)
    component.frameMaterial = SURFACES.aluminum.name
    component.leafMaterial = SURFACES.maple.name
    component.leaves = buildPanelDoorLeaves(component, SURFACES.aluminum.name, SURFACES.maple.name, SURFACES.steel.name)
    operations.push(...surfaceOperations(blueprint, SURFACES.aluminum), ...surfaceOperations(blueprint, SURFACES.maple), ...surfaceOperations(blueprint, SURFACES.steel))
  }
  if (component.type === 'canopy' || component.type === 'balcony') {
    const floor = Math.max(base, Math.min(wall.from[1], wall.to[1]))
    const ceiling = Math.min(context.upperLevel ?? Infinity, Math.max(wall.from[1], wall.to[1]))
    const surface = tool === 'sill' ? SURFACES.worktop : tool === 'canopy' ? SURFACES.aluminum : SURFACES.structure
    component.material = surface.name
    operations.push(...surfaceOperations(blueprint, surface))
    if (component.type === 'balcony') {
      component.from[1] = floor
      component.railingMaterial = SURFACES.aluminum.name
      component.postSpacing = .95
      operations.push(...surfaceOperations(blueprint, SURFACES.aluminum))
    } else {
      let centerY = height ?? floor + 2.4
      if (tool === 'sill') {
        const [dx, , dz] = frame.directionAt(0)
        const station = (point[0] - wall.from[0]) * dx + (point[1] - wall.from[2]) * dz
        const opening = context.plan.openings.find(item => item.hostId === wallId
          && (item.kind === 'window' || item.kind === 'bay_window')
          && station >= item.along && station <= item.along + item.width)
        const center = opening ? opening.along + opening.width / 2 : station
        component.width = Math.min(frame.length - .1, opening ? opening.width + .1 : 1.5)
        component.from[0] = Math.max(.05, Math.min(frame.length - component.width - .05, center - component.width / 2))
        component.depth = opening ? (opening.projectionDepth ?? .2) + .05 : .5
        component.thickness = .035
        centerY = (opening?.bottom ?? height ?? floor + .9) - component.thickness / 2
      }
      const half = component.thickness / 2
      component.from[1] = Math.max(floor + half, Math.min(ceiling - half, centerY))
    }
    // 阳台按板顶标高安装，雨棚和窗台按板中心安装。
    const thickness = component.type === 'balcony' ? component.slabThickness : component.thickness
    const bottom = component.from[1] - (component.type === 'balcony' ? thickness : thickness / 2)
    return { operations, points: wallSlabOutline(blueprint, frame, component), closed: true, bottom, height: thickness, hostId: wallId }
  }
  const [along, bottom] = component.from
  return wallDraft(operations, along, bottom, component.width, component.height)

  function wallDraft(operations: SceneOperation[], along: number, bottom: number, width: number, height: number) {
    const start = frame.pointAt(along, bottom, 0), end = frame.pointAt(along + width, bottom, 0)
    const points: PlanPoint[] = [[start[0], start[2]], [end[0], end[2]]]
    return { operations, points, bottom, height, hostId: wallId }
  }
}

export function buildToolOperations(tool: PlanTool, points: PlanPoint[], id: string, context: ToolGeometryContext): SceneOperation[] {
  const { base, wallHeight, wallThickness, upperLevel } = context
  if (!(wallHeight > 0) || !(wallThickness > 0)) throw new Error('请输入有效的墙高与墙厚')
  const first = points[0]!, last = points.at(-1)!
  const rise = upperLevel !== undefined && upperLevel > base ? upperLevel - base : wallHeight
  const roofBase = base + wallHeight
  // 保留墙饰带参数，随蓝图一起保存。
  const wall = (wallId: string, start: PlanPoint, end: PlanPoint) => ({
    ...createPlanWall(wallId, start, end, base, wallHeight, wallThickness),
    material: SURFACES.plaster.name,
    ...defaultWallTrim(),
  })
  const wallSurfaces = () => [...surfaceOperations(context.blueprint, SURFACES.plaster), ...wallTrimMaterialOperations(context.blueprint)]
  switch (tool) {
    case 'wall': return [...wallSurfaces(), add(wall(id, first, last))]
    case 'rectangle': case 'polygonWall':
      return [...wallSurfaces(),
        ...points.map((point, index) => add(wall(`${id}_${index + 1}`, point, points[(index + 1) % points.length]!)))]
    case 'arc': {
      const { curve, radius } = arcFromThreePoints(first, points[1]!, last, base)
      if (radius <= wallThickness / 2) throw new Error('弧墙半径必须大于墙厚的一半')
      return [...wallSurfaces(), add({ ...wall(id, first, points[1]!), curve })]
    }
    case 'floor': case 'exterior': case 'ceiling': case 'terrace': case 'lawn': case 'planting': {
      const thickness = { floor: .15, exterior: .12, ceiling: .055, terrace: .2, lawn: .06, planting: .22 }[tool]
      const top = tool === 'ceiling' ? roofBase : base
      const surface = { floor: SURFACES.floor, exterior: SURFACES.paving, ceiling: SURFACES.ceiling,
        terrace: SURFACES.terrace, lawn: SURFACES.grass, planting: SURFACES.planting }[tool]
      const material = surface?.name
      return [...surfaceOperations(context.blueprint, surface), add({ id, type: 'floor', shape: 'polygon',
        from: world(first, top - thickness), thickness, material, polygon: relativePolygon(points, first) })]
    }
    case 'slabHole': return cutSlab(points, context)
    case 'column': case 'post': {
      const surface = tool === 'column' ? SURFACES.structure : SURFACES.metal
      return [...surfaceOperations(context.blueprint, surface), add({ type: 'column', id, base: world(first, base), height: wallHeight,
        bottomRadius: tool === 'post' ? .075 : .18, topRadius: tool === 'post' ? .075 : .163,
        style: tool === 'post' ? 'modern' : 'doric', ...(tool === 'column' ? { flutes: 20, entasis: wallHeight * .004 } : {}), material: surface.name })]
    }
    case 'hedge': {
      const dx = last[0] - first[0], dz = last[1] - first[1]
      const length = Math.hypot(dx, dz)
      if (length < .05) throw new Error('绿篱的两个端点太近')
      const surface = SURFACES.hedge
      return [...surfaceOperations(context.blueprint, surface), add({
        ...box(id, [(first[0] + last[0]) / 2, base + .55, (first[1] + last[1]) / 2], [length, 1.1, .55], surface, .12),
        rotation: [0, -Math.atan2(dz, dx), 0],
      })]
    }
    case 'beam': case 'steelBeam': case 'duct': case 'pipe': case 'lineset': case 'liquidLine': {
      const { surface, height, ...section } = {
        beam: { width: .24, height: .35, crossSection: 'rect', surface: SURFACES.structure },
        steelBeam: { width: .22, height: .4, crossSection: 'i-beam', surface: SURFACES.metal },
        duct: { width: .35, height: .24, crossSection: 'rect', wallThickness: .014, surface: SURFACES.metal },
        pipe: { width: .11, height: .11, crossSection: 'circular', wallThickness: .014, surface: SURFACES.ceiling },
        lineset: { width: .07, height: .07, crossSection: 'circular', wallThickness: .006, surface: SURFACES.shadow },
        liquidLine: { width: .035, height: .035, crossSection: 'circular', wallThickness: .002, surface: SURFACES.copper },
      }[tool]
      const y = roofBase - height / 2
      return [...surfaceOperations(context.blueprint, surface),
        add({ type: 'beam', id, from: world(first, y), to: world(last, y), height, ...section, material: surface.name })]
    }
    case 'stair': return [...surfaceOperations(context.blueprint, SURFACES.structure),
      add({ id, type: 'stair', from: world(first, base), to: world(last, base + rise), width: 1.08,
        stringerDepth: .22, handrailHeight: .95, material: SURFACES.structure.name })]
    case 'roof': case 'hipRoof': case 'domeRoof': case 'curvedRoof': {
      const opposite = points[2]!
      const span = Math.abs(first[0] - opposite[0]), depth = Math.abs(first[1] - opposite[1])
      const short = Math.min(span, depth)
      const { surface, ...profile } = {
        roof: { roofType: 'gable', span, depth, ridgeAxis: span > depth ? 'x' : 'z', height: short * .23, surface: SURFACES.roof },
        hipRoof: { roofType: 'hip', span, depth, height: short * .3, surface: SURFACES.roof },
        domeRoof: { roofType: 'dome', span: short, depth: short, height: short * .4, surface: SURFACES.patina },
        curvedRoof: { roofType: 'chinese_curved', span, depth, height: span * .27, eaveCurveHeight: span * .05, surface: SURFACES.slate },
      }[tool]
      return [...surfaceOperations(context.blueprint, surface),
        add({ id, type: 'roof', ...profile, position: world([(first[0] + opposite[0]) / 2, (first[1] + opposite[1]) / 2], roofBase),
          thickness: .16, material: surface.name })]
    }
    case 'chimney': case 'pipeCover': {
      const [x, z] = first
      const y = base + wallHeight / 2
      const smoke = tool === 'chimney'
      const width = smoke ? .58 : .42, thickness = smoke ? .07 : .055
      const edge = (width - thickness) / 2
      const surface = smoke ? SURFACES.flue : SURFACES.ceiling
      const elements = [
        box(`${id}_left`, [x - edge, y, z], [thickness, wallHeight, width], surface, .006),
        box(`${id}_right`, [x + edge, y, z], [thickness, wallHeight, width], surface, .006),
        box(`${id}_front`, [x, y, z + edge], [width - 2 * thickness, wallHeight, thickness], surface, .006),
      ]
      if (smoke) elements.push(box(`${id}_back`, [x, y, z - edge], [width - 2 * thickness, wallHeight, thickness], surface, .006))
      const hatchWidth = width - 2 * thickness - .04
      const hatchHeight = Math.min(wallHeight * .4, smoke ? .36 : .45)
      const hatchY = base + Math.min(wallHeight / 2, smoke ? .37 : .76)
      const face = z + width / 2
      if (hatchHeight >= .14) {
        elements.push(
          box(`${id}_reveal`, [x, hatchY, face + .004], [hatchWidth, hatchHeight, .008], SURFACES.shadow, .003),
          box(`${id}_hatch`, [x, hatchY, face + .011], [hatchWidth - .018, hatchHeight - .018, .011], smoke ? SURFACES.metal : surface, .004),
          box(`${id}_latch`, [x + hatchWidth / 2 - .045, hatchY, face + .022], [.027, .068, .014], SURFACES.shadow, .003),
        )
      }
      return groupedElements(context.blueprint, id, smoke ? '烟道' : '包管', elements,
        [surface, SURFACES.shadow, ...(smoke ? [SURFACES.metal] : [])], base - y)
    }
    case 'shelf': return [...surfaceOperations(context.blueprint, SURFACES.oak), add({ id, type: 'furniture', subtype: 'bookshelf',
      position: world(first, base), dimensions: { width: .9, depth: .32, height: 1.8 }, material: SURFACES.oak.name })]
    case 'cabinet': {
      return [
        ...[SURFACES.cabinet, SURFACES.worktop, SURFACES.metal].flatMap(surface => surfaceOperations(context.blueprint, surface)),
        { op: 'add_component', component: { ...cabinetDefaults, id, type: 'cabinet', position: world(first, base),
          material: SURFACES.cabinet.name, counterMaterial: SURFACES.worktop.name, hardwareMaterial: SURFACES.metal.name } },
      ]
    }
    case 'elevator': return [{ op: 'add_component', component: elevatorAt(id, first, context) },
      ...surfaceOperations(context.blueprint, SURFACES.elevatorCab),
      ...surfaceOperations(context.blueprint, SURFACES.elevatorFrame),
      ...surfaceOperations(context.blueprint, SURFACES.elevatorFloor),
      ...surfaceOperations(context.blueprint, SURFACES.steel)]
    case 'fence': case 'railing': {
      const frame = tool === 'fence' ? SURFACES.steel : SURFACES.aluminum
      const railing = tool === 'fence'
        ? { postSpacing: .11, postRadius: .008, railRadius: .02, railLevels: [.1, .86] }
        : {
          postSpacing: 1.05, postRadius: .025, railRadius: .025, railLevels: [.075, 1],
          infillType: 'glass' as const, infillLayout: 'between_posts' as const, infillThickness: .016,
          infillTopRatio: .98, infillMaterial: SURFACES.glass.name,
        }
      return [{ op: 'add_component', component: { id, type: 'railing',
        path: [world(first, base), world(last, base)], height: tool === 'fence' ? 1.5 : 1.05, material: frame.name,
        ...railing,
      } }, ...surfaceOperations(context.blueprint, frame), ...surfaceOperations(context.blueprint, tool === 'railing' ? SURFACES.glass : undefined)]
    }
    case 'ramp': return [{ op: 'add_component', component: { id, type: 'ramp', from: world(first, base),
      to: world(last, base + Math.min(.75, planDistance(first, last) / 12)), width: 1.2, thickness: .12,
      railingHeight: 1.05, postSpacing: 1,
      material: SURFACES.structure.name, railingMaterial: SURFACES.aluminum.name } },
      ...surfaceOperations(context.blueprint, SURFACES.structure), ...surfaceOperations(context.blueprint, SURFACES.aluminum)]
    case 'register': {
      const [x, z] = first
      const elements = [box(`${id}_panel`, [x, roofBase - .038, z], [.48, .075, .37], SURFACES.shadow)]
      for (const side of [-1, 1]) {
        elements.push(box(`${id}_rim_x_${side}`, [x + side * .218, roofBase - .074, z], [.044, .03, .37], SURFACES.metal))
        elements.push(box(`${id}_rim_z_${side}`, [x, roofBase - .074, z + side * .162], [.392, .03, .046], SURFACES.metal))
        elements.push(box(`${id}_track_${side}`, [x + side * .192, roofBase - .081, z], [.012, .019, .28], SURFACES.shadow, .002))
        for (const end of [-1, 1]) elements.push({
          id: `${id}_fastener_${side}_${end}`, type: 'primitive', shape: 'cylinder', radius: .006, height: .005, segments: 12,
          position: [x + side * .218, roofBase - .089, z + end * .16], material: SURFACES.shadow.name,
        })
      }
      for (let i = -3; i <= 3; i++) {
        elements.push({ ...box(`${id}_louver_${i + 3}`, [x, roofBase - .082, z + i * .039], [.386, .011, .021], SURFACES.metal, .003), rotation: [.37, 0, 0] })
      }
      return groupedElements(context.blueprint, id, '风口面板', elements, [SURFACES.metal, SURFACES.shadow], .038 - wallHeight)
    }
    case 'hvac': {
      const [x, z] = first
      const enamel: ToolSurface = { name: '建模_设备烤漆', color: [.805, .815, .82], finish: { surfaceFamily: 'metal', roughness: .36, metallic: .12, clearcoat: .28, clearcoatRoughness: .22 } }
      const elements = [
        box(`${id}_case`, [x, base + .625, z - .025], [.95, 1.16, .32], enamel, .018),
        box(`${id}_seam`, [x + .273, base + .625, z + .137], [.316, 1.08, .008], SURFACES.shadow, .003),
        box(`${id}_service`, [x + .273, base + .625, z + .145], [.304, 1.068, .021], enamel),
        box(`${id}_badge`, [x + .273, base + 1.056, z + .157], [.19, .064, .006], SURFACES.metal, .002),
      ]
      for (let i = 0; i < 6; i++) {
        elements.push(box(`${id}_vent_${i}`, [x + .273, base + .21 + .03 * i, z + .155], [.21, .012, .007], SURFACES.shadow, .003))
      }
      const blade: PlanPoint[] = [[.03, -.02], [.088, -.035], [.176, -.028], [.184, -.006], [.162, .035], [.108, .041], [.058, .018]]
      for (let fan = 0; fan < 2; fan++) {
        const prefix = `${id}_fan_${fan}`, fanX = x - .166, fanY = base + .345 + fan * .56
        function extrudeFace(suffix: string, outer: PlanPoint[], depth: number, front: number, surface: ToolSurface) {
          elements.push({ type: 'solid', id: `${prefix}_${suffix}`, kind: 'extrude', position: [fanX, fanY, z + front], rotation: [Math.PI / 2, 0, 0],
            vector: [0, depth, 0], profile: { outer }, material: surface.name })
        }
        function ring(suffix: string, inner: number, outer: number, front: number, depth: number) {
          elements.push({ type: 'solid', id: `${prefix}_${suffix}`, kind: 'revolve', position: [fanX, fanY, z + front], rotation: [Math.PI / 2, 0, 0],
            section: { outer: [[inner, 0], [outer, 0], [outer, depth], [inner, depth]] }, angle: Math.PI * 2, segments: 48,
            smoothAngle: .25, material: SURFACES.metal.name })
        }
        extrudeFace('recess', circle(.224), .026, .12, SURFACES.shadow)
        ring('shroud', .195, .231, .129, .047)
        for (let i = 0; i < 5; i++) {
          const theta = i * 2 * Math.PI / 5, cos = Math.cos(theta), sin = Math.sin(theta)
          extrudeFace(`blade_${i}`, blade.map(([u, v]) => [u * cos - v * sin, u * sin + v * cos]), .012, .148, SURFACES.metal)
        }
        extrudeFace('hub', circle(.047), .024, .144, SURFACES.shadow)
        for (const radius of [.07, .107, .144, .181]) {
          ring(`guard_${Math.round(radius * 1000)}`, radius - .005, radius, .184, .006)
        }
        elements.push(box(`${prefix}_guard_v`, [fanX, fanY, z + .18], [.008, .42, .014], SURFACES.metal, .002),
          box(`${prefix}_guard_h`, [fanX, fanY, z + .18], [.42, .008, .014], SURFACES.metal, .002))
      }
      for (const side of [-1, 1]) elements.push(box(`${id}_foot_${side}`, [x + side * .33, base + .03, z], [.11, .06, .43], SURFACES.metal))
      return groupedElements(context.blueprint, id, '商用双风扇外机', elements, [enamel, SURFACES.shadow, SURFACES.metal], -.625)
    }
    case 'rock': {
      const rock = circle(1, 24).map(([x, z], index) => {
        const angle = index / 24 * 2 * Math.PI
        const variation = 1 + .10 * Math.sin(angle * 2 + .6) + .06 * Math.sin(angle * 3 + 1.9) + .035 * Math.cos(angle * 5 + .4)
        return [x * .56 * variation, z * .34 * variation] as PlanPoint
      })
      const layers = [[0, .78], [.045, .54], [.12, .85], [.225, 1], [.315, .95], [.385, .78], [.43, .5], [.458, .22]]
      const position = world(first, base)
      return [...surfaceOperations(context.blueprint, SURFACES.rock), add({ type: 'solid', id, kind: 'loft', position, smoothAngle: .3, material: SURFACES.rock.name,
        sections: layers.map(([height, scale], index) => ({ height, offset: [.014 * Math.sin(index * 1.3), -.018 * Math.cos(index * 1.1)],
          profile: { outer: rock.map(([x, z]) => [x * scale, z * scale]) } })) })]
    }
    case 'tree': {
      const [x, z] = first
      const bark: ToolSurface = { name: '建模_树皮', color: [.245, .145, .085], finish: { surfaceFamily: 'wood', roughness: .82 } }
      const foliage: ToolSurface = { name: '建模_树冠叶片', color: [.142, .295, .078], finish: { plantCover: { kind: 'leaf', size: .112, density: 340 } } }
      const newGrowth: ToolSurface = { name: '建模_树冠新叶', color: [.265, .425, .12], finish: foliage.finish }
      const elements: GeometryElement[] = [
        { type: 'primitive', id: `${id}_trunk`, shape: 'cylinder', radiusBottom: .155, radiusTop: .072, height: 2.7, position: world(first, base + 1.35), material: bark.name },
      ]
      const clusters = [[0, 3.0, 0, .74, 1.06], [-.56, 2.32, .06, .66, 1], [.52, 2.5, .28, .62, 1.14],
        [.24, 2.66, -.5, .66, .94], [-.14, 2.74, .66, .5, 1.16], [-.5, 2.84, -.5, .5, .9],
        [.58, 2.04, -.2, .44, .96], [-.42, 2.0, .34, .46, .92]] as const
      clusters.forEach(([dx, y, dz, radius, stretch], index) => {
        if (index > 0) {
          const fork = 1.05 + index * .13
          const dy = y - fork
          elements.push({ type: 'primitive', id: `${id}_branch_${index}`, shape: 'cylinder',
            position: [x + dx / 2, base + fork + dy / 2, z + dz / 2], height: Math.hypot(dx, dy, dz),
            rotation: [Math.atan2(dz, dy), 0, -Math.atan2(dx, Math.hypot(dy, dz))],
            radiusBottom: .068, radiusTop: .02, segments: 12, material: bark.name })
        }
        elements.push({ type: 'primitive', id: `${id}_crown_${index}`, shape: 'sphere', position: [x + dx, base + y, z + dz],
          radius, segments: 16, scale: [1, stretch, 1], material: (index === 0 || index === 4 || index === 7 ? newGrowth : foliage).name })
      })
      return groupedElements(context.blueprint, id, '树木', elements, [bark, foliage, newGrowth], -1.35)
    }
    default: throw new Error('当前工具无法生成构件')
  }
}

function elevatorAt(id: string, point: PlanPoint, context: ToolGeometryContext): ElevatorComponent {
  const { base, blueprint, wallHeight } = context
  const elevations = getFloorPlanLevels(blueprint).filter(level => level.storey).map(level => level.elevation)
  const stops = [base]
  // Skip low split-level platforms that do not leave enough room for a cab and its doors.
  const above = elevations.filter(level => level > base)
  const below = elevations.filter(level => level < base).reverse()
  for (const elevation of above) if (elevation - stops.at(-1)! >= 2.3) stops.push(elevation)
  for (const elevation of below) if (stops[0]! - elevation >= 2.3) stops.unshift(elevation)
  if (stops.length === 1) stops.push(base + Math.max(2.3, wallHeight))
  const lowest = stops[0]!
  const floorOffsets = stops.map(elevation => elevation - lowest)
  return { id, type: 'elevator', position: world(point, base), shaftStyle: 'panoramic',
    dimensions: { width: 1.8, depth: 1.8, height: 2.5 }, floorHeight: stops[1]! - lowest, floorCount: stops.length,
    initialFloor: stops.indexOf(base), floorOffsets,
    material: SURFACES.elevatorCab.name, frameMaterial: SURFACES.elevatorFrame.name,
    doorMaterial: SURFACES.steel.name, floorMaterial: SURFACES.elevatorFloor.name,
  }
}

function cutSlab(points: PlanPoint[], context: ToolGeometryContext): SceneOperation[] {
  const center: PlanPoint = [(points[0]![0] + points[2]![0]) / 2, (points[0]![1] + points[2]![1]) / 2]
  const selected = context.plan.floors.filter(floor => context.selection.includes(floor.id))
  const candidates = selected.length ? selected : context.plan.floors
  const valid: SceneOperation[] = []
  for (const floor of candidates) {
    const source = context.blueprint.geometry.elements.find(element => element.id === floor.id)
    if (source?.type !== 'floor' || !Array.isArray(source.from) || !inside(center, floor.points)) continue
    const origin: PlanPoint = [source.from[0], source.from[2]]
    const polygon = relativePolygon(floor.points, origin)
    const holes = [...floor.holes.map(hole => relativePolygon(hole, origin)), relativePolygon(points, origin)]
    try { triangulatePolygon(polygon, holes) } catch { continue }
    valid.push({ op: 'update_element', id: floor.id, changes: { shape: 'polygon', polygon, holes, radius: undefined, segments: undefined } })
  }
  if (valid.length !== 1) throw new Error(valid.length ? '当前位置有多块楼板，请先选中要开洞的楼板' : '洞口必须完整位于一块楼板内，且不能与已有孔洞重叠')
  return valid
}

function inside([x, z]: PlanPoint, ring: PlanPoint[]): boolean {
  let result = false
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i]!, [bx, bz] = ring[(i + 1) % ring.length]!
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) result = !result
  }
  return result
}

function relativePolygon(points: PlanPoint[], [x, z]: PlanPoint): PlanPoint[] {
  return points.map(point => [point[0] - x, point[1] - z])
}

function circle(radius: number, segments = 32): PlanPoint[] {
  return Array.from({ length: segments }, (_, index) => {
    const angle = index / segments * 2 * Math.PI
    return [radius * Math.cos(angle), radius * Math.sin(angle)]
  })
}

function box(id: string, position: Vec3, dimensions: Vec3, surface: ToolSurface, bevel = .008): GeometryElement {
  return { type: 'primitive', id, shape: 'box', position, dimensions, material: surface.name, ...(bevel ? { bevel } : {}) }
}

function groupedElements(blueprint: Blueprint, id: string, name: string, elements: GeometryElement[], surfaces: ToolSurface[], planeOffset: number): SceneOperation[] {
  return [...surfaces.flatMap(surface => surfaceOperations(blueprint, surface)), ...elements.map(add),
    { op: 'set_editor_meta', changes: { groups: { ...blueprint.editor?.groups, [id]: { kind: 'item', name, elements: elements.map(element => element.id), planeOffset } } } },
  ]
}

function surfaceOperations(blueprint: Blueprint, surface: ToolSurface | undefined): SceneOperation[] {
  if (!surface || blueprint.materials?.[surface.name]) return []
  return [{ op: 'upsert_material', name: surface.name, material: surfaceMaterial(surface) }]
}

/** 单个工具表面的完整材质定义；落笔写入与缩略图背景墙共用同一份数据。 */
export function surfaceMaterial(surface: ToolSurface): MaterialDef {
  const { color: baseColor, finish } = surface
  return { baseColor, roughness: .9, metallic: 0, albedo: 1, lightingCondition: 'D65_noon', ...finish }
}

/** 缩略图背景墙等只读样景需要的材质定义（key 见内部 SURFACES 表）。 */
export function toolSurface(key: 'plaster' | 'structure' | 'roof'): { name: string; material: MaterialDef } {
  const surface = SURFACES[key]
  return { name: surface.name, material: surfaceMaterial(surface) }
}

export function pointToolOutline(point: PlanPoint, tool: PlanTool): PlanPoint[] {
  if (tool === 'column' || tool === 'post') return circleOutline(point, tool === 'column' ? .18 : .075)
  const [width, depth] = ({ elevator: [2.2, 2.25], tree: [2.28, 2.18], rock: [1.17, .765], cabinet: [cabinetDefaults.width, cabinetDefaults.depth],
    hvac: [.95, .43], register: [.48, .37], pipeCover: [.42, .42], chimney: [.58, .58], shelf: [.9, .32] } as Partial<Record<PlanTool, PlanPoint>>)[tool] ?? [.55, .55]
  return planRectangle([point[0] - width / 2, point[1] - depth / 2], [point[0] + width / 2, point[1] + depth / 2])
}

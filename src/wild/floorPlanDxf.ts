import type { PlanPoint } from './floorPlan'
import type { PlanDrawing } from './floorPlanExchange'

export type DxfUnit = 'mm' | 'cm' | 'm' | 'in' | 'ft'
export interface DxfPlanPath {
  points: PlanPoint[]
  closed: boolean
  layer: string
}

export interface DxfFloorPlan {
  paths: DxfPlanPath[]
  layers: string[]
  unit: DxfUnit | null
  unsupported: number
}

type Pair = [number, string]
type Entity = { type: string; fields: Pair[] }
type Block = { base: PlanPoint; entities: Entity[] }
type PathInput = { points: PlanPoint[]; closed: boolean }
type InsertTransform = { point: (point: PlanPoint) => PlanPoint; layer: string }

const METERS_PER_UNIT: Record<DxfUnit, number> = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 }
const UNIT_CODES: Partial<Record<number, DxfUnit>> = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' }
const MAX_PAIRS = 750_000
const MAX_POINTS = 200_000
const TAU = Math.PI * 2

export function writeFloorPlanDxf(drawing: PlanDrawing): string {
  const rows: Array<number | string> = []
  const emit = (...fields: Array<number | string>) => rows.push(...fields)
  const layers = ['0', ...new Set([...drawing.paths.map(path => path.layer), ...drawing.arcs.map(arc => arc.layer)])]
  let handle = 0x30
  const id = () => (++handle).toString(16).toUpperCase()
  const startSection = (name: string) => emit(0, 'SECTION', 2, name)
  const endSection = () => emit(0, 'ENDSEC')
  const coords = ([x, z]: PlanPoint, xGroup = 10) => emit(xGroup, toMillimeters(x), xGroup + 10, toMillimeters(-z))
  const baseEntity = (type: string, layer: string, subclass: string) => emit(
    0, type, 5, id(), 330, '20', 100, 'AcDbEntity', 8, layer, 100, subclass,
  )
  startSection('HEADER')
  emit(9, '$ACADVER', 1, 'AC1027', 9, '$INSUNITS', 70, 4, 9, '$MEASUREMENT', 70, 1, 9, '$HANDSEED', 5, 'FFFFFF')
  endSection()
  startSection('TABLES')
  emit(0, 'TABLE', 2, 'LTYPE', 5, '10', 330, '0', 100, 'AcDbSymbolTable', 70, 1,
    0, 'LTYPE', 5, '11', 330, '10', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLinetypeTableRecord',
    2, 'Continuous', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, 0, 0, 'ENDTAB')
  emit(0, 'TABLE', 2, 'LAYER', 5, '12', 330, '0', 100, 'AcDbSymbolTable', 70, layers.length)
  for (const layer of layers) {
    emit(0, 'LAYER', 5, id(), 330, '12', 100, 'AcDbSymbolTableRecord', 100, 'AcDbLayerTableRecord',
      2, layer, 70, 0, 62, 7, 6, 'Continuous')
  }
  emit(0, 'ENDTAB')
  emit(0, 'TABLE', 2, 'BLOCK_RECORD', 5, '13', 330, '0', 100, 'AcDbSymbolTable', 70, 2)
  for (const [name, owner] of [['*Model_Space', '20'], ['*Paper_Space', '21']]) {
    emit(0, 'BLOCK_RECORD', 5, owner!, 330, '13', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord',
      2, name!, 70, 0, 280, 1, 281, 0)
  }
  emit(0, 'ENDTAB')
  endSection()
  startSection('BLOCKS')
  for (const [name, owner] of [['*Model_Space', '20'], ['*Paper_Space', '21']]) {
    emit(0, 'BLOCK', 5, id(), 330, owner!, 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockBegin',
      2, name!, 70, 0, 10, 0, 20, 0, 30, 0, 3, name!, 1, '',
      0, 'ENDBLK', 5, id(), 330, owner!, 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockEnd')
  }
  endSection()
  startSection('ENTITIES')
  for (const path of drawing.paths) {
    if (path.points.length === 2) {
      baseEntity('LINE', path.layer, 'AcDbLine')
      coords(path.points[0]!)
      coords(path.points[1]!, 11)
    } else {
      baseEntity('LWPOLYLINE', path.layer, 'AcDbPolyline')
      emit(90, path.points.length, 70, path.closed ? 1 : 0)
      for (const point of path.points) coords(point)
    }
  }
  for (const arc of drawing.arcs) {
    const start = arc.sweep > 0 ? -(arc.start + arc.sweep) : -arc.start
    baseEntity('ARC', arc.layer, 'AcDbCircle')
    coords(arc.center)
    emit(40, toMillimeters(arc.radius), 100, 'AcDbArc', 50, degrees(start), 51, degrees(start + Math.abs(arc.sweep)))
  }
  for (const label of drawing.labels) {
    baseEntity('TEXT', 'DIMENSIONS', 'AcDbText')
    const anchor: PlanPoint = [label.at[0], label.at[1] - (label.axis === 'x' ? 0.07 : 0)]
    coords(anchor)
    emit(40, 80, 1, label.text, 72, label.axis === 'x' ? 1 : 2)
    coords(anchor, 11)
    emit(100, 'AcDbText', 73, label.axis === 'x' ? 0 : 2)
  }
  endSection()
  emit(0, 'EOF')
  return rows.join('\r\n') + '\r\n'
}

function toMillimeters(meters: number): number {
  return Number((meters * 1000).toFixed(6))
}

function degrees(radians: number): number {
  return ((radians * 180 / Math.PI) % 360 + 360) % 360
}

export function parseFloorPlanDxf(text: string, unit?: DxfUnit): DxfFloorPlan {
  if (text.startsWith('AutoCAD Binary DXF')) throw new Error('请将图纸另存为 ASCII DXF 后再导入')
  if (text.length > 24_000_000) throw new Error('DXF 文件过大，请只保留所需的户型图层')
  const pairs = readPairs(text)
  let detectedUnit: DxfUnit | undefined
  for (let index = 0; index + 1 < pairs.length; index++) {
    if (pairs[index]![0] === 9 && pairs[index]![1] === '$INSUNITS') {
      detectedUnit = UNIT_CODES[Number(pairs[index + 1]![1])]
      break
    }
  }
  const selectedUnit = unit ?? detectedUnit
  const scale = METERS_PER_UNIT[selectedUnit ?? 'mm']
  const sections = readSections(pairs)
  const model = sections.get('ENTITIES')
  if (!model) throw new Error('未找到 DXF 的实体区')
  const state = { paths: [] as DxfPlanPath[], unsupported: 0, points: 0, visited: 0 }
  const blocks = readBlocks(sections.get('BLOCKS') ?? [])
  const append = (entities: Entity[], context: InsertTransform, ancestors: string[]) => {
    for (let index = 0; index < entities.length; index++) {
      if (++state.visited > MAX_POINTS) throw new Error('DXF 块参照展开数量过多')
      const entity = entities[index]!
      const layout = field(entity, 410)
      if (!ancestors.length && (numeric(entity, 67, 0) === 1 || (layout && layout.toUpperCase() !== 'MODEL'))) continue
      const ownLayer = field(entity, 8)?.replace(/\\U\+([\dA-F]{4})/gi, (_, point) => String.fromCharCode(parseInt(point, 16)))
      const layer = ownLayer && ownLayer !== '0' ? ownLayer : context.layer
      const extrusion = numeric(entity, 210, 0) === 0 && numeric(entity, 220, 0) === 0 && numeric(entity, 230, 1) === 1
      if (!extrusion) {
        state.unsupported++
        continue
      }
      if (entity.type === 'INSERT') {
        const name = field(entity, 2)?.toUpperCase()
        const block = name && blocks.get(name)
        const at = point(entity)
        if (!name || !block || !at || ancestors.includes(name) || ancestors.length >= 8
          || numeric(entity, 70, 1) > 1 || numeric(entity, 71, 1) > 1) {
          state.unsupported++
          continue
        }
        const angle = numeric(entity, 50, 0) * Math.PI / 180
        const cosine = Math.cos(angle)
        const sine = Math.sin(angle)
        const scaleX = numeric(entity, 41, 1)
        const scaleY = numeric(entity, 42, 1)
        append(block.entities, {
          layer,
          point: ([x, y]) => {
            const dx = (x - block.base[0]) * scaleX
            const dy = (y - block.base[1]) * scaleY
            return context.point([at[0] + dx * cosine - dy * sine, at[1] + dx * sine + dy * cosine])
          },
        }, [...ancestors, name])
        continue
      }
      let path: PathInput | null
      if (entity.type === 'POLYLINE') {
        const vertices: Array<{ point: PlanPoint; bulge: number }> = []
        while (entities[index + 1]?.type === 'VERTEX') {
          const vertex = entities[++index]!
          const position = point(vertex)
          if (position) vertices.push({ point: position, bulge: numeric(vertex, 42, 0) })
        }
        if (entities[index + 1]?.type === 'SEQEND') index++
        path = numeric(entity, 70, 0) & 112 ? null : polyline(vertices, Boolean(numeric(entity, 70, 0) & 1))
      } else {
        path = entityPath(entity)
      }
      if (!path) {
        if (entity.type !== 'ATTRIB' && entity.type !== 'SEQEND') state.unsupported++
        continue
      }
      state.points += path.points.length
      if (state.points > MAX_POINTS) throw new Error('DXF 图元顶点过多，请先筛选需要的图层')
      const points = path.points.map(context.point)
      if (points.every(point => point.every(value => Number.isFinite(value) && Math.abs(value) < 1e8))) {
        state.paths.push({ ...path, layer, points })
      } else {
        state.unsupported++
      }
    }
  }
  append(readEntities(model), { layer: '0', point: ([x, y]) => [x * scale, -y * scale] }, [])
  if (!state.paths.length) throw new Error('图纸的模型空间没有可读平面图元')
  return { paths: state.paths, layers: [...new Set(state.paths.map(path => path.layer))].sort(), unit: selectedUnit ?? null, unsupported: state.unsupported }
}

function readPairs(text: string): Pair[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|[\r\n]/)
  if (lines.length / 2 > MAX_PAIRS) throw new Error('DXF 图元过多')
  const pairs: Pair[] = []
  for (let index = 0; index + 1 < lines.length; index += 2) {
    const rawCode = lines[index]!.trim()
    if (!/^\d+$/.test(rawCode)) throw new Error('文件不是有效的 ASCII DXF')
    const code = Number(rawCode)
    const value = lines[index + 1]!.trim()
    if (code !== 999) pairs.push([code, value])
    if (code === 0 && value === 'EOF') return pairs
  }
  throw new Error('DXF 文件缺少结束记录')
}

function readSections(pairs: Pair[]): Map<string, Pair[]> {
  const sections = new Map<string, Pair[]>()
  for (let index = 0; index < pairs.length; index++) {
    const pair = pairs[index]!
    if (pair[0] !== 0 || pair[1] !== 'SECTION' || pairs[index + 1]?.[0] !== 2) continue
    const name = pairs[++index]![1]
    const start = index + 1
    while (index + 1 < pairs.length) {
      index++
      if (pairs[index]![0] === 0 && pairs[index]![1] === 'ENDSEC') break
    }
    sections.set(name, pairs.slice(start, index))
  }
  return sections
}

function readEntities(pairs: Pair[]): Entity[] {
  const entities: Entity[] = []
  let current: Entity | undefined
  for (const pair of pairs) {
    if (pair[0] === 0) {
      current = { type: pair[1], fields: [] }
      entities.push(current)
    } else {
      current?.fields.push(pair)
    }
  }
  return entities
}

function readBlocks(pairs: Pair[]): Map<string, Block> {
  const blocks = new Map<string, Block>()
  let block: Block | undefined
  for (const entity of readEntities(pairs)) {
    if (entity.type === 'BLOCK') {
      const name = field(entity, 2)
      block = { base: point(entity) ?? [0, 0], entities: [] }
      if (name) blocks.set(name.toUpperCase(), block)
    } else if (entity.type === 'ENDBLK') {
      block = undefined
    } else {
      block?.entities.push(entity)
    }
  }
  return blocks
}

function field(entity: Entity, code: number): string | undefined {
  return entity.fields.find(field => field[0] === code)?.[1]
}

function numeric(entity: Entity, code: number, fallback: number): number {
  const raw = field(entity, code)
  const parsed = raw ? Number(raw) : fallback
  return Number.isFinite(parsed) ? parsed : fallback
}

function point(entity: Entity, group = 10): PlanPoint | null {
  const x = numeric(entity, group, NaN)
  const y = numeric(entity, group + 10, NaN)
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null
}

function entityPath(entity: Entity): PathInput | null {
  if (entity.type === 'LINE') {
    const a = point(entity)
    const b = point(entity, 11)
    return a && b ? { points: [a, b], closed: false } : null
  }
  if (entity.type === 'ARC' || entity.type === 'CIRCLE') {
    const center = point(entity)
    const radius = numeric(entity, 40, 0)
    if (!center || radius <= 0) return null
    const start = numeric(entity, 50, 0) * Math.PI / 180
    const end = numeric(entity, 51, 0) * Math.PI / 180
    const closed = entity.type === 'CIRCLE'
    const sweep = closed ? TAU : ((end - start) % TAU + TAU) % TAU
    if (sweep <= 1e-8) return null
    const points = sampleArc(center, radius, start, sweep)
    if (closed) points.pop()
    return { points, closed }
  }
  if (entity.type === 'LWPOLYLINE') {
    const vertices: Array<{ point: PlanPoint; bulge: number }> = []
    let current: (typeof vertices)[number] | undefined
    for (const [code, text] of entity.fields) {
      if (code === 10) {
        current = { point: [Number(text), NaN], bulge: 0 }
        vertices.push(current)
      } else if (current && code === 20) {
        current.point[1] = Number(text)
      } else if (current && code === 42) {
        current.bulge = Number(text)
      }
    }
    return polyline(vertices.filter(vertex => vertex.point.every(Number.isFinite)), Boolean(numeric(entity, 70, 0) & 1))
  }
  return null
}

function polyline(vertices: Array<{ point: PlanPoint; bulge: number }>, closed: boolean): PathInput | null {
  if (vertices.length < (closed ? 3 : 2)) return null
  const points = [vertices[0]!.point]
  const last = closed ? vertices.length : vertices.length - 1
  for (let index = 0; index < last; index++) {
    const { point: a, bulge } = vertices[index]!
    const b = vertices[(index + 1) % vertices.length]!.point
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const chord = Math.hypot(dx, dy)
    if (chord <= 1e-9 || !Number.isFinite(bulge) || Math.abs(bulge) < 1e-8) {
      if (!closed || index < last - 1) points.push(b)
    } else {
      const shift = (1 / bulge - bulge) / 4
      const center: PlanPoint = [(a[0] + b[0]) / 2 - shift * dy, (a[1] + b[1]) / 2 + shift * dx]
      const arc = sampleArc(center, Math.hypot(a[0] - center[0], a[1] - center[1]),
        Math.atan2(a[1] - center[1], a[0] - center[0]), 4 * Math.atan(bulge))
      for (const value of arc.slice(1, closed && index === last - 1 ? -1 : undefined)) points.push(value)
    }
    if (points.length > MAX_POINTS) throw new Error('DXF 多段线顶点过多')
  }
  return { points, closed }
}

function sampleArc(center: PlanPoint, radius: number, start: number, sweep: number): PlanPoint[] {
  const segments = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 24)))
  const points: PlanPoint[] = []
  for (let index = 0; index <= segments; index++) {
    const angle = start + sweep * index / segments
    points.push([center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)])
  }
  return points
}

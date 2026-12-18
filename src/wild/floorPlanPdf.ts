import type { PlanPoint } from './floorPlan'
import type { PlanDrawing, PlanDrawingLayer } from './floorPlanExchange'

const POINTS_PER_MM = 72 / 25.4
const STROKES: Record<PlanDrawingLayer, string> = {
  WALL: '0.1 G 0.85 w',
  FLOOR: '0.66 G 0.4 w',
  DOOR: '0.2 G 0.55 w',
  WINDOW: '0.2 G 0.55 w',
  OPENING: '0.28 G 0.55 w',
  FURNITURE: '0.55 G 0.45 w',
  STRUCTURE: '0.32 G 0.62 w',
  DIMENSIONS: '0.46 G 0.4 w',
}

export function writeFloorPlanPdf(
  drawing: PlanDrawing,
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number },
): Uint8Array<ArrayBuffer> {
  const sceneWidth = bounds.maxX - bounds.minX
  const sceneHeight = bounds.maxZ - bounds.minZ
  const [width, height] = (sceneWidth >= sceneHeight ? [297, 210] : [210, 297]).map(mm => mm * POINTS_PER_MM) as PlanPoint
  const margin = 36
  const top = height - 77
  const bottom = 74
  const minRatio = 1000 * POINTS_PER_MM * Math.max(sceneWidth / (width - 2 * margin), sceneHeight / (top - bottom))
  const ratio = [10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 500, 1000, 2000].find(value => value >= minRatio)
    ?? Math.ceil(minRatio / 1000) * 1000
  const scale = 1000 * POINTS_PER_MM / ratio
  const centerX = (bounds.minX + bounds.maxX) / 2
  const centerZ = (bounds.minZ + bounds.maxZ) / 2
  const plot = ([x, z]: PlanPoint): string => `${number(width / 2 + (x - centerX) * scale)} ${number((top + bottom) / 2 - (z - centerZ) * scale)}`
  const content = ['1 J 1 j', '0.12 g', label(18, 36, height - 40, 'Floor plan'),
    label(9, 36, height - 56, `Scale 1:${ratio}  |  Dimensions in mm`)]

  for (const layer of Object.keys(STROKES) as PlanDrawingLayer[]) {
    content.push(STROKES[layer])
    for (const path of drawing.paths) {
      if (path.layer !== layer) continue
      content.push(`${plot(path.points[0]!)} m`)
      for (const point of path.points.slice(1)) content.push(`${plot(point)} l`)
      content.push(path.closed ? 'h S' : 'S')
    }
    for (const arc of drawing.arcs) {
      if (arc.layer !== layer) continue
      const pieces = Math.ceil(Math.abs(arc.sweep) / (Math.PI / 2))
      const delta = arc.sweep / pieces
      const control = 4 / 3 * Math.tan(delta / 4)
      const pointAt = (angle: number): PlanPoint => [
        arc.center[0] + arc.radius * Math.cos(angle),
        arc.center[1] + arc.radius * Math.sin(angle),
      ]
      const radialOffset = (point: PlanPoint, angle: number, amount: number): PlanPoint => [
        point[0] - Math.sin(angle) * arc.radius * amount,
        point[1] + Math.cos(angle) * arc.radius * amount,
      ]
      content.push(`${plot(pointAt(arc.start))} m`)
      for (let index = 0; index < pieces; index++) {
        const start = arc.start + index * delta
        const end = start + delta
        content.push(`${plot(radialOffset(pointAt(start), start, control))} ${plot(radialOffset(pointAt(end), end, -control))} ${plot(pointAt(end))} c`)
      }
      content.push('S')
    }
  }

  content.push('0.12 g')
  for (const entry of drawing.labels) {
    const labelWidth = 7 * 0.556 * entry.text.length
    const x = width / 2 + (entry.at[0] - centerX) * scale - (entry.axis === 'x' ? labelWidth / 2 : labelWidth + 3)
    const y = (top + bottom) / 2 - (entry.at[1] - centerZ) * scale + (entry.axis === 'x' ? 4 : -2)
    content.push(label(7, x, y, entry.text))
  }
  const representedMeters = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100].find(meters => meters * scale >= 40) ?? 100
  const barEnd = 36 + representedMeters * scale
  content.push('0.18 G 0.75 w', `36 38 m ${number(barEnd)} 38 l S`,
    `36 34 m 36 42 l ${number(barEnd)} 34 m ${number(barEnd)} 42 l S`,
    label(8, 36, 24, '0'), label(8, barEnd, 24, `${representedMeters} m`))
  const stream = content.join('\n') + '\n'
  return createPdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${number(width)} ${number(height)}] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ])
}

function number(value: number): string {
  return String(Number(value.toFixed(4)))
}

function label(size: number, x: number, y: number, text: string): string {
  return `BT /F1 ${size} Tf ${number(x)} ${number(y)} Td (${text}) Tj ET`
}

function createPdf(objects: string[]): Uint8Array<ArrayBuffer> {
  // All object content is ASCII so character offsets equal byte offsets.
  let document = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const [index, object] of objects.entries()) {
    offsets.push(document.length)
    document += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = document.length
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) document += `${String(offset).padStart(10, '0')} 00000 n \n`
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(document)
}

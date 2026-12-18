import { BUILDING_TOOLS } from './buildingTools'
import { buildComponentEntries, entryComponentType } from './componentDisplay'
import type { BlockPlacementChoice } from './blockPlacement'
import type { MaterialDef } from '../types/blueprint'

// 挤出的剖面位于局部 XZ 平面，立起后 -Z 成为拱高。
function archPoints(radius: number, direction: 1 | -1, segments = 32) {
  return Array.from({ length: segments + 1 }, (_, index) => {
    const angle = Math.PI * index / segments
    return [direction * radius * Math.cos(angle), -.6 - radius * Math.sin(angle)]
  })
}

/** 基础形体各配一种真实材料：白色抹灰、釉面陶瓷、拉丝金属……让形态与材质一起被读出来。 */
const SHAPE = {
  plaster: { name: '形体_白色抹灰', material: { baseColor: [.875, .86, .828], roughness: .84, metallic: 0, albedo: 1, lightingCondition: 'D65_noon', surfaceFamily: 'masonry', surfacePattern: 'plaster' } },
  ceramic: { name: '形体_釉面陶瓷', material: { baseColor: [.86, .89, .875], roughness: .14, metallic: 0, albedo: 1, lightingCondition: 'D65_noon', surfaceFamily: 'neutral', clearcoat: .85, clearcoatRoughness: .08 } },
  steel: { name: '形体_拉丝不锈钢', material: { baseColor: [.635, .645, .655], roughness: .28, metallic: .85, albedo: 1, lightingCondition: 'D65_noon', surfaceFamily: 'metal', surfacePattern: 'brushed', anisotropy: .3 } },
  concrete: { name: '形体_清水混凝土', material: { baseColor: [.665, .655, .628], roughness: .84, metallic: 0, albedo: 1, lightingCondition: 'D65_noon', surfaceFamily: 'mineral', surfacePattern: 'concrete' } },
  oak: { name: '形体_橡木', material: { baseColor: [.585, .41, .24], roughness: .55, metallic: 0, albedo: 1, lightingCondition: 'D65_noon', surfaceFamily: 'wood', clearcoat: .1, clearcoatRoughness: .45 } },
  limestone: { name: '形体_石灰石', material: { baseColor: [.755, .725, .665], roughness: .8, metallic: 0, albedo: 1, lightingCondition: 'D65_noon', surfaceFamily: 'mineral', surfacePattern: 'travertine' } },
  brass: { name: '形体_拉丝黄铜', material: { baseColor: [.725, .575, .325], roughness: .26, metallic: .88, albedo: 1, lightingCondition: 'D65_noon', surfaceFamily: 'metal', surfacePattern: 'brushed', anisotropy: .35 } },
  fabric: { name: '形体_张拉膜布', material: { baseColor: [.895, .885, .855], roughness: .7, metallic: 0, albedo: 1, lightingCondition: 'D65_noon', materialClass: 'fabric', side: 'double', sheen: .45, sheenColor: [1, .98, .93] } },
  signPlate: { name: '招牌_拉丝铝板', material: { baseColor: [.755, .765, .775], roughness: .3, metallic: .7, albedo: 1, lightingCondition: 'D65_noon', surfaceFamily: 'metal', surfacePattern: 'brushed', anisotropy: .25 } },
} satisfies Record<string, { name: string; material: MaterialDef }>

const withMaterial = ({ name, material }: { name: string; material: MaterialDef }) => ({ material: name, materials: { [name]: material } })

const basicPresets = [
  { id: 'sign', description: '创建建筑招牌', choice: { kind: 'element', label: '招牌', defaults: {
    type: 'primitive', shape: 'box', position: [0, 2, 0], dimensions: [3, 0.7, 0.12], bevel: .024, label: { text: '建筑名称', color: [.08, .13, .2] }, ...withMaterial(SHAPE.signPlate),
  } } },
  { id: 'box', description: '创建带圆角的长方体', choice: { kind: 'element', label: '长方体', defaults: {
    type: 'primitive', shape: 'box', position: [0, .36, 0], dimensions: [1.2, .72, .85], bevel: .03, ...withMaterial(SHAPE.plaster),
  } } },
  { id: 'sphere', description: '创建参数化球体', choice: { kind: 'element', label: '通用球体', defaults: {
    type: 'primitive', shape: 'sphere', position: [0, .5, 0], radius: .5, segments: 64, ...withMaterial(SHAPE.ceramic),
  } } },
  { id: 'cylinder', description: '创建可调整半径和高度的圆柱体', choice: { kind: 'element', label: '圆柱体', defaults: {
    type: 'primitive', shape: 'cylinder', position: [0, .5, 0], radius: .45, height: 1, segments: 64, ...withMaterial(SHAPE.steel),
  } } },
  { id: 'cone', description: '创建封闭的圆锥实体', choice: { kind: 'element', label: '圆锥体', defaults: {
    type: 'solid', kind: 'cone', position: [0, 0, 0], radius: .55, height: 1, segments: 64, smoothAngle: .42, ...withMaterial(SHAPE.concrete),
  } } },
  { id: 'wedge', description: '创建可调整两端高度的斜面实体', choice: { kind: 'element', label: '楔体', defaults: {
    type: 'solid', kind: 'wedge', position: [0, 0, 0], width: .96, depth: 1.32, endHeights: [.72, .08], ...withMaterial(SHAPE.oak),
  } } },
  { id: 'arch', description: '以半圆拱剖面挤出带拱脚的实体', choice: { kind: 'element', label: '拱券', defaults: {
    type: 'solid', kind: 'extrude', position: [0, 0, -.14], rotation: [Math.PI / 2, 0, 0], vector: [0, .28, 0],
    profile: { outer: [[-.75, 0], ...archPoints(.75, -1), [.75, 0], [.58, 0], ...archPoints(.58, 1), [-.58, 0]] },
    smoothAngle: .25, ...withMaterial(SHAPE.limestone),
  } } },
  { id: 'torus', description: '绕竖轴旋转圆形截面生成圆环', choice: { kind: 'element', label: '圆环体', defaults: {
    type: 'solid', kind: 'revolve', position: [0, .14, 0], angle: Math.PI * 2, segments: 64, smoothAngle: .65,
    section: { outer: Array.from({ length: 20 }, (_, i) => [.48 + .14 * Math.cos(i * Math.PI / 10), .14 * Math.sin(i * Math.PI / 10)]) },
    ...withMaterial(SHAPE.brass),
  } } },
  { id: 'surface', description: '使用控制点网格创建双曲面', choice: { kind: 'element', label: '鞍形曲面', defaults: {
    type: 'primitive', shape: 'surface', position: [0, 0, 0], segments: 32, controlGrid: [
      [[-.9, .7, -.7], [0, .22, -.7], [.9, 0, -.7]],
      [[-.9, .22, 0], [0, .32, 0], [.9, .22, 0]],
      [[-.9, 0, .7], [0, .22, .7], [.9, .7, .7]],
    ], ...withMaterial(SHAPE.fabric),
  } } },
] satisfies { id: string; description: string; choice: BlockPlacementChoice }[]

// 同类静态物品也出现在物品库，名称要体现构件的交互或安装区别。
const presetLabels: Record<string, string> = {
  roof_chimney: '屋顶烟囱',
  fan: '调速吊扇',
  light_table_lamp: '调光台灯',
  light_bulb: '调光灯泡',
}

export function getModelingPresets(includeToolComponents = false) {
  const components = buildComponentEntries()
    .map(entry => {
      const id = entry.type === 'chimney' ? 'roof_chimney' : entry.fixtureType ? `${entry.type}_${entry.fixtureType}` : entry.type
      return {
        id,
        description: entry.description,
        choice: { kind: 'component', label: presetLabels[id] ?? entry.label, type: entryComponentType(entry), fixtureType: entry.fixtureType } as const,
      }
    })
  // 先归一为可放置的变体，再按工具、形体、构件的优先级保留一个入口。
  const seen = new Set(includeToolComponents ? [] : Object.keys(BUILDING_TOOLS))
  return [...basicPresets, ...components].filter(entry => {
    if (seen.has(entry.id)) return false
    seen.add(entry.id)
    return true
  })
}

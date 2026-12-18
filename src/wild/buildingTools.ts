export type BuildingToolMode = 'select' | 'segment' | 'rectangle' | 'arc' | 'polygon' | 'wall' | 'point'

type ToolDefinition = {
  label: string; mode: BuildingToolMode; instruction: string; shortcut?: string; walls?: boolean
  /** 工作平面标高：'ceiling' = 本层墙顶（base + wallHeight），缺省为楼面 base。 */
  elevation?: 'ceiling'
}

export const BUILDING_TOOLS = {
  select: { label: '选择', mode: 'select', instruction: '' },
  wall: { label: '直墙', mode: 'segment', instruction: '点击两点连续画墙', shortcut: 'b', walls: true },
  rectangle: { label: '矩形墙', mode: 'rectangle', instruction: '点击矩形的两个对角', walls: true },
  arc: { label: '弧墙', mode: 'arc', instruction: '依次点击起点、终点和弧上经过点', shortcut: 'h', walls: true },
  polygonWall: { label: '多边形墙', mode: 'polygon', instruction: '沿房间轮廓点击，闭合后生成墙段', walls: true },
  floor: { label: '地板', mode: 'polygon', instruction: '沿地板轮廓点击' },
  exterior: { label: '外部区域', mode: 'polygon', instruction: '沿室外铺地区域点击' },
  door: { label: '门', mode: 'wall', instruction: '点击墙体放置门' },
  walnutDoor: { label: '胡桃木单扇门', mode: 'wall', instruction: '点击墙体放置胡桃木单扇门' },
  oakDoubleDoor: { label: '橡木双开门', mode: 'wall', instruction: '点击墙体放置橡木双开门' },
  slidingDoor: { label: '玻璃推拉门', mode: 'wall', instruction: '点击直墙一侧安装外滑式玻璃门，沿较长一侧开启' },
  window: { label: '窗', mode: 'wall', instruction: '点击直墙放置双扇平开窗' },
  shadedWindow: { label: '外百叶窗', mode: 'wall', instruction: '点击直墙放置带外百叶的推拉窗' },
  bay_window: { label: '飘窗', mode: 'wall', instruction: '点击直墙放置向外凸出的推拉窗' },
  opening: { label: '门窗洞', mode: 'wall', instruction: '点击直墙生成贯通拱形洞口' },
  column: { label: '多立克柱', mode: 'point', instruction: '点击定位带柱头和柱础的多立克柱' },
  beam: { label: '梁', mode: 'segment', instruction: '点击梁的两个端点', elevation: 'ceiling' },
  steelBeam: { label: '工字钢梁', mode: 'segment', instruction: '点击两端确定工字钢梁的跨度与方向', elevation: 'ceiling' },
  stair: { label: '楼梯', mode: 'segment', instruction: '先点击起步点，再点击上楼方向的终点' },
  chimney: { label: '烟道', mode: 'point', instruction: '点击定位中空烟道' },
  slabHole: { label: '楼板洞口', mode: 'rectangle', instruction: '在楼板内点击洞口的两个对角' },
  pipeCover: { label: '包管', mode: 'point', instruction: '点击定位包管外壳' },
  sill: { label: '飘窗台', mode: 'wall', instruction: '点击窗下直墙，自动匹配本层窗宽和窗底标高' },
  niche: { label: '壁龛', mode: 'wall', instruction: '点击直墙放置有底的凹龛' },
  ceiling: { label: '天花板', mode: 'polygon', instruction: '沿天花板轮廓点击', elevation: 'ceiling' },
  roof: { label: '双坡屋顶', mode: 'rectangle', instruction: '点击屋顶投影的两个对角', elevation: 'ceiling' },
  hipRoof: { label: '四坡屋顶', mode: 'rectangle', instruction: '点击四坡屋顶投影的两个对角', elevation: 'ceiling' },
  domeRoof: { label: '穹顶', mode: 'rectangle', instruction: '点击外接矩形的两个对角，短边为穹顶直径', elevation: 'ceiling' },
  curvedRoof: { label: '中式曲面屋顶', mode: 'rectangle', instruction: '点击投影的两个对角，生成带起翘檐角的曲面屋顶', elevation: 'ceiling' },
  elevator: { label: '电梯', mode: 'point', instruction: '点击定位电梯井，楼板洞口单独绘制' },
  shelf: { label: '置物架', mode: 'point', instruction: '点击放置置物架' },
  cabinet: { label: '模块地柜', mode: 'point', instruction: '点击放置地柜，可编辑柜格数和台面尺寸' },
  railing: { label: '玻璃栏杆', mode: 'segment', instruction: '点击栏杆的两个端点，沿立柱分块安装玻璃' },
  fence: { label: '围栏', mode: 'segment', instruction: '点击围栏的两个端点' },
  post: { label: '金属立柱', mode: 'point', instruction: '点击定位等径金属立柱的中心' },
  ramp: { label: '坡道', mode: 'segment', instruction: '从坡道底端点击到上坡终点' },
  terrace: { label: '露台', mode: 'polygon', instruction: '沿露台板轮廓点击' },
  balcony: { label: '阳台', mode: 'wall', instruction: '点击直墙放置阳台，板顶与本层楼面齐平' },
  canopy: { label: '雨棚', mode: 'wall', instruction: '点击直墙安装雨棚，三维视图中可点选安装高度' },
  lawn: { label: '草地', mode: 'polygon', instruction: '沿草地轮廓点击' },
  planting: { label: '种植池', mode: 'polygon', instruction: '沿种植池轮廓点击' },
  hedge: { label: '绿篱', mode: 'segment', instruction: '点击绿篱的两个端点' },
  tree: { label: '树木', mode: 'point', instruction: '点击定位树干' },
  rock: { label: '景石', mode: 'point', instruction: '点击放置景石' },
  duct: { label: '通风管', mode: 'segment', instruction: '点击两个端点布置矩形风管', elevation: 'ceiling' },
  pipe: { label: '排水管', mode: 'segment', instruction: '点击两个端点布置圆管', elevation: 'ceiling' },
  lineset: { label: '冷媒管', mode: 'segment', instruction: '点击两个端点布置冷媒管', elevation: 'ceiling' },
  liquidLine: { label: '液管', mode: 'segment', instruction: '点击两个端点布置液管', elevation: 'ceiling' },
  register: { label: '风口面板', mode: 'point', instruction: '点击定位天花板风口面板', elevation: 'ceiling' },
  hvac: { label: '商用双风扇外机', mode: 'point', instruction: '点击放置立式双风扇空调室外机' },
} as const satisfies Record<string, ToolDefinition>

export type PlanTool = keyof typeof BUILDING_TOOLS

export function buildingTool(tool: PlanTool): ToolDefinition {
  return BUILDING_TOOLS[tool]
}

/** 工具的工作平面标高：天花板 / 屋顶 / 吊顶管线等落在墙顶（base + wallHeight），其余在楼面 base。 */
export function toolWorkPlane(tool: PlanTool, base: number, wallHeight: number): number {
  return (BUILDING_TOOLS[tool] as ToolDefinition).elevation === 'ceiling' ? base + wallHeight : base
}

export const BUILDING_TOOL_GROUPS: { section: 'draw' | 'structure'; title: string; tools: readonly PlanTool[]; collapsed?: boolean }[] = [
  { section: 'draw', title: '墙体', tools: ['select', 'wall', 'rectangle', 'arc', 'polygonWall'] },
  { section: 'draw', title: '地板与天花', tools: ['floor', 'ceiling', 'slabHole'] },
  { section: 'draw', title: '屋顶', tools: ['roof', 'hipRoof', 'domeRoof', 'curvedRoof'] },
  { section: 'draw', title: '梁、楼梯与栏杆', tools: ['beam', 'steelBeam', 'stair', 'railing', 'fence', 'ramp'], collapsed: true },
  { section: 'draw', title: '室外铺地与绿化', tools: ['exterior', 'terrace', 'lawn', 'planting', 'hedge'], collapsed: true },
  { section: 'draw', title: '管线', tools: ['duct', 'pipe', 'lineset', 'liquidLine'], collapsed: true },
  { section: 'structure', title: '门', tools: ['door', 'walnutDoor', 'oakDoubleDoor', 'slidingDoor'] },
  { section: 'structure', title: '窗与洞口', tools: ['window', 'shadedWindow', 'bay_window', 'opening', 'sill', 'niche'] },
  { section: 'structure', title: '结构与外挑构件', tools: ['column', 'post', 'balcony', 'canopy'], collapsed: true },
  { section: 'structure', title: '设备与管井', tools: ['elevator', 'chimney', 'pipeCover', 'register', 'hvac'], collapsed: true },
  { section: 'structure', title: '景观', tools: ['tree', 'rock'], collapsed: true },
  { section: 'structure', title: '置物架与地柜', tools: ['shelf', 'cabinet'], collapsed: true },
]

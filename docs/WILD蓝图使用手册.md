# WILD 蓝图使用手册

从 [参数化学习屋](./examples/两层学习屋-参数化.wild) 开始。先改一处层高，再检查楼梯、楼板、上层门窗和屋面。需要看每个绝对坐标怎么来的，可以打开 [原版学习屋](./examples/两层学习屋.wild) 对照同名构件。

本手册适用于本地 `wild-core` 源码。示例沿用 `meta.version = "1.0"`。已发布的 `wild-core@1.0.3` 没有这些新增字段的求解能力。工作台遇到这种版本组合会提示升级，原版学习屋仍能打开。

| 参数化学习屋的外观 | 提高一层、缩窄二层窗后的剖视 |
| --- | --- |
| ![双坡屋面、木格栅和入口雨棚](./examples/两层学习屋-参数化-外观.png) | ![二层楼梯上口和随洞口布置的三边栏杆](./examples/两层学习屋-参数化-剖视.png) |

两图均由工作台渲染器生成。右图临时隐藏了屋面和两层东墙，源文件保留完整建筑。

## 1. 先完成一次修改

### 1.1 在本地检查文件

按 [开发流程第 2 节](./开发流程.md) 链接本地 Core。已有链接时，直接在 `wild-web` 根目录执行以下 PowerShell 命令。这些检查只读文件，无需登录或启动后端。

```powershell
node -p "require('node:fs').realpathSync('node_modules/wild-core')"
$house = 'docs/examples/两层学习屋-参数化.wild'
node scripts/check-wild-design.mjs $house stair-to-upper
```

第一行应指向 `E:\ThreejsProject\wild-core`。在检查结果里找 `resolved`，其中 `from[1]` 应为 `0.18`，`to[1]` 为 `3.24`，`stepHeight` 为 `0.17`，`stepDepth` 约为 `0.24`。检查器还会输出楼层标高、房间连通、实例数、网格数及诊断。

1. 复制参数化文件并修改 `meta.name`，用自己的副本练习。把 `$house` 换成副本路径。
2. 只改 `levels.L1.height`，从 `3.06` 改到 `3.24`。保留 `L1.elevation` 和 `L2.above`。
3. 搜索 `upper-window-front-right`，把这扇窗的 `width` 从 `1.7` 改到 `1.3`。保留 `anchor.alignTo`。
4. 用下列命令检查结果。最后一个参数可以换成其他构件 ID，省略它可查看全屋概况。

```powershell
node scripts/check-wild-design.mjs $house stair-to-upper
node scripts/check-wild-design.mjs $house upper-window-front-right
node scripts/check-wild-design.mjs $house main-roof
node scripts/check-wild-design.mjs $house facade-slats__0
```

| 观察项，单位为米 | 原值 | 两处修改后 | 变化原因 |
| --- | ---: | ---: | --- |
| `L2` 楼面标高 | 3.24 | 3.42 | 一层楼面加一层层高 |
| `ground-wall-front.to[1]` | 3.02 | 3.20 | 墙顶贴住二层板底 |
| `stair-to-upper.stepHeight` | 0.17 | 0.18 | 总高差平分成 18 级 |
| `stair-to-upper.stepDepth` | 0.24 | 0.24 | 水平距离未变 |
| 二层右窗 `from[0]` | 3.55 | 3.75 | 沿墙起边移动，窗中心仍在 4.40 |
| 二层右窗 `from[1]` | 4.05 | 4.23 | 窗台距墙底 0.81 |
| `main-roof.position[1]` | 6.12 | 6.30 | 屋面跟随二层顶部 |
| `facade-slats__0.position[1]` | 4.79 | 4.97 | 格栅中心比二层楼面高 1.55 |

### 1.2 在工作台操作

- 用可编辑账号登录，从顶部“打开”导入副本。此操作会保存到服务器，练习时请选独立文件名。
- 进入“2D”，打开“切换楼层”，选择 `L1`。再次打开楼层菜单，在“当前层高（米）”填 `3.24`，点“修改层高”。
- 选中二层正面与一层窗对齐的窗，在“属性”里修改宽度。校对 ID，避免误选与入户门对齐的另一扇窗。需要微调时使用“沿墙偏移”“距墙底”和“法向偏移”。
- 在“校验”查看构件 ID、字段路径和诊断。`Ctrl+Z` 撤销，`Ctrl+Shift+Z` 重做，`Ctrl+S` 保存。具有导出权限的账号可通过“导出 → 导出 WILD 蓝图”取回源稿。

完整楼层关系、锚点模式、洞口顶点、排布规则、组合定义和房间关系在 `.wild` 源文件里维护。工作台“新增楼层”登记编辑器标高。要让新楼层跟随下层高度，仍需在 `levels` 里声明 `above`。

## 2. 读懂源文件和坐标

`.wild` 是 UTF-8 JSON 文件。以下章节的代码为字段或数组项片段，完整结构见参数化学习屋。长度使用米，三维点为 `[x,y,z]`，Y 向上，平面点为 `[x,z]`，旋转和排布角度以弧度表示。

| 路径 | 在这里维护什么 | 示例 |
| --- | --- | --- |
| `meta` | 版本、用途、名称 | `version`、`type`、`name` |
| `levels` | 楼面标高和层高 | `L1`、`L2` |
| `geometry.elements` | 墙、板、楼梯、屋顶、基础几何 | `ground-wall-front` |
| `geometry.components` | 门窗、栏杆、组合实例 | `entry-door`、`entry-canopy` |
| `geometry.templates`、`instances`、`placements` | 单个模板、逐个放置、按规则排布 | `oak-slat`、`facade-slats` |
| `geometry.assemblies` | 多个零件及其参数关系 | `canopy` |
| `geometry.rooms` | 空间轮廓和出入关系 | `lobby`、`studio` |
| `materials` | 按名称复用的颜色和表面参数 | `plaster`、`oak`、`clear-glass` |

**长期保留源稿和稳定的 ID。** 改窗宽直接改窗的 `width`。改全部木件的色调就改 `materials.oak.baseColor`，颜色分量范围为 0～1。只想改格栅时，复制一个新的材质条目，再改 `geometry.templates["oak-slat"].material`。同一 ID 被宿主、对齐目标和房间引用时，重命名需要一起更新这些引用。

## 3. 楼层、墙、板和屋顶

```json
{
  "levels": {
    "L1": { "elevation": 0.18, "height": 3.06 },
    "L2": { "above": "L1", "height": 2.88 }
  }
}
```

每层的 `height` 必须为正。`elevation` 指楼面完成面的世界 Y，`above` 指定下层 ID，两者选一个。`L2` 的完成面取 `L1.elevation + L1.height`。引用允许向后查找，循环和不存在的层会报错。

```json
{
  "type": "wall", "id": "ground-wall-front", "level": "L1",
  "start": [0.1, 0.1], "end": [6.3, 0.1],
  "top": { "floor": "floor-upper", "face": "bottom" },
  "thickness": 0.2, "material": "plaster"
}
```

| 对象 | 绑定楼层时的语义 | 保留旧写法时的语义 |
| --- | --- | --- |
| `wall` | `start/end` 是世界 XZ 中心线，墙底取楼面，默认墙顶为楼面加层高。`top.floor` 可改为对齐指定板的 `bottom` 或 `top` | `from/to` 是三维起点和终点，Y 表达墙底与墙顶 |
| `floor` | `from` 和已有 `to` 的 Y 都填 0。板顶取楼面，板底取楼面减 `thickness` | `from[1]` 是板底，板向上加厚 |
| `roof` | `position` 必填。Y 是相对该层顶部的偏移，0 表示落在层顶 | 显式 `position` 使用世界坐标，自动屋面沿用原求解方式 |

墙体的两套定位字段互斥。二层板厚从 `0.22` 改成 `0.25` 时，二层楼面保持原标高，板底和贴板底的一层墙顶下移 `0.03`。屋面 `span/depth` 仍需按建筑平面和出檐设计单独设置。

## 4. 门窗锚点

`door`、`window` 和 `bay_window` 通过 `parentWall` 指向墙。每个构件在 `anchor` 和 `from` 中选一个。沿墙距离从墙的起点量起，翻转墙端点会改变方向。

```json
{
  "type": "window", "id": "upper-window-front-right",
  "parentWall": "upper-wall-front", "width": 1.7, "height": 1.48,
  "anchor": { "horizontal": "alignTo", "alignTo": "ground-window-front", "sillHeight": 0.81 },
  "frameMaterial": "dark-metal", "glassMaterial": "clear-glass"
}
```

令墙长为 `L`，洞宽为 `W`，沿墙偏移为 `d`。省略 `offset` 时 `d = 0`。

| `horizontal` | 洞口起边离墙起点的距离 | 示例 ID |
| --- | --- | --- |
| `start` | `d` | `entry-door` |
| `end` | `L - W - d`，正值从终点往回量 | `ground-window-front` |
| `center` | `(L - W) / 2 + d` | `ground-window-west` |
| `ratio` | `L × ratio - W / 2 + d`，`ratio` 介于 0 和 1 | `ground-window-rear` |
| `alignTo` | 目标门窗中心在本墙的投影距离减去 `W / 2`，再加 `d` | `upper-window-front-right` |

- `sillHeight` 是开口底边相对墙底的高度，必填。入户门取 0。`normalOffset` 沿墙法线偏移，默认 0。
- `alignTo` 要求两面墙是同向平行直墙。它跟随目标的中心，宽度和高度由每扇窗独立控制。移走目标前要先重设依赖它的窗。
- 旧 `from` 的三个数依次为沿墙起边距离、**世界 Y** 和法向偏移。原版二层右窗的世界底高为 `4.05`，换为 `sillHeight` 时应减去 `3.24`。
- 在绑定楼层的直墙上手动新放置门窗，工作台会把位置保存为 `start` 锚点。导入文件已有的 `from` 会继续使用原写法。

## 5. 楼梯、楼板洞口和栏杆

### 5.1 让踏步尺寸随楼层变化

```json
{
  "type": "stair", "id": "stair-to-upper",
  "fromFloor": "floor-ground", "from": [5, 0, 1.02],
  "toFloor": "floor-upper", "to": [5, 0, 5.34],
  "width": 1.04, "stepCount": 18, "material": "oak"
}
```

- 绑定楼板的端点使用世界 XZ，Y 表示相对该板顶的偏移。没有绑定的端点使用世界坐标。
- 级数固定时，省略 `stepHeight` 与 `stepDepth` 即可自动求值。原稿总高差为 `3.24 - 0.18 = 3.06`，水平距离为 `5.34 - 1.02 = 4.32`，分别除以 18 得到 `0.17` 和 `0.24`。
- 联动楼梯省略级数或填 0 时，优先按显式踏高、其次按踏深反推整数级数。三项均省略时，沿用 Core 的自动估算。联动楼梯最多 4096 级，避免尺寸单位写错导致大量几何展开。
- 如果同时写明了尺寸，Core 会核对 `级数 × 单级尺寸` 与两端距离。总偏差超过 `0.001 m` 时，绑定楼板的楼梯报错，旧式固定级数楼梯给出警告。需要固定级数并经常改层高时，只写 `stepCount` 最方便。

### 5.2 给楼板留洞

在 `floor-upper` 上使用 `shape: "polygon"`。外轮廓和孔洞都使用相对 `floor.from` 的局部 XZ。原点移动时，楼梯的世界 XZ 需要单独核对。

```json
{
  "holes": [
    {
      "id": "stair-hole",
      "polygon": [[4.42, 1.02], [5.58, 1.02], [5.58, 5.34], [4.42, 5.34]]
    }
  ]
}
```

洞口 ID 在同一块楼板内唯一。每个环至少三个顶点，避免自交、零长边、洞口相交或触碰外边界。旧的纯顶点数组仍可使用。若栏杆需要跟随洞口，请给洞口命名。

### 5.3 让栏杆沿洞口三边生成

```json
{
  "type": "railing", "id": "stairwell-guard",
  "parentFloor": "floor-upper", "followHole": "stair-hole",
  "excludeEdges": [2], "offset": 0.04, "height": 1.02,
  "postSpacing": 0.93, "infillType": "bars", "barSpacing": 0.105,
  "material": "dark-metal"
}
```

边号按源文件顶点顺序从 0 开始，第 2 号边从 `[5.58,5.34]` 到 `[4.42,5.34]`，正对上梯口。`excludeEdges` 可省略，排除多条边时应连续且至少留一条边。`offset` 从洞口向有楼板的一侧偏移，必须非负。跟随模式不要再写 `path`。

**练习**　把洞口第一个和第四个顶点的 X 一同从 `4.42` 改成 `4.30`。运行 `node scripts/check-wild-design.mjs $house stairwell-guard`，检查 `resolved.path` 的最小 X 是否从 `4.38` 跟到 `4.26`。工作台也可以用“洞边偏移”微调。

当楼梯 `toFloor` 的相对 Y 为 0 时，Core 核对上口前方的整个梯宽是否有板面承接，以及紧邻上口的梯段是否处在洞口或板外。还需看剖面检查整段净空、栏杆是否挡路和实际通行效果。

## 6. 排布重复的构件

只有几件且位置各异时，可在 `geometry.instances` 中逐个给出 `ref` 和 `position`。有规律时，在 `geometry.templates` 里定义单个零件，向 `geometry.placements` 添加排布项。

```json
{
  "id": "facade-slats", "template": "oak-slat", "level": "L2",
  "layout": { "type": "linear", "start": [2.85, 1.55, -0.055], "step": [0.21, 0, 0], "count": 4 }
}
```

这四根格栅的 X 分别为 2.85、3.06、3.27、3.48。改 `count` 调数量，改 `step` 调间距，改模板 `dimensions` 调截面和高度。生成 ID 从 `facade-slats__0` 到 `facade-slats__3`。把排布 ID 传给检查命令可查看 `generated`。

| `layout.type` | 必填布局字段 | 位置规则 |
| --- | --- | --- |
| `linear` | `start, step, count` | 从起点沿三维步长复制 |
| `radial` | `center, radius, count` | XZ 平面等分一圈，可指定 `startAngle`，从 +X 向 +Z 增大 |
| `alongPath` | `path, count` | 沿三维折线总长度等距采样，包含两端，单件取中点 |
| `alongEdge` | `count` | 在宿主指定边均匀取点，单件取中点 |
| `surface` | `columns, rows` | 每个网格中心放一件 |
| `grid` | `columns, rows, colSpacing, rowSpacing` | 旧双坡屋面瓦片排布，使用 `furniture` 的 `tile` 模板 |

前三种支持可选的 `level`，指定后布局的 Y 相对该层楼面，省略时为世界坐标。`alongEdge` 和 `surface` 使用同级字段 `onSurface`，由宿主确定标高。`grid` 继续沿用原屋面专用参数。前五种接受 `primitive` 和非布尔 `solid` 模板，每条排布最多 4096 件，保留模板朝向，仅改变平移。

| 宿主 | `alongEdge` 的 `face` | `surface` 的 `face` |
| --- | --- | --- |
| 直墙 | `top`、`bottom` | `front`、`back`，分别对应正负墙法线 |
| 矩形楼板 | 板顶的 `front`、`back`、`left`、`right`，对应 +Z、−Z、−X、+X | `top`、`bottom` |
| 双坡屋面 | `left`、`right` 两侧檐口 | `left`、`right` 两个坡面，从檐口到屋脊 |

例如将下列项加到学习屋的 `placements`，可在东墙背面放置三根格栅。宿主表面采样只决定位置，需按设计核对模板朝向、厚度和门窗避让。

```json
{
  "id": "east-slats", "template": "oak-slat",
  "onSurface": { "parent": "upper-wall-east", "face": "back" },
  "layout": { "type": "surface", "columns": 3, "rows": 1 }
}
```

## 7. 把多个零件封装成组合件

学习屋的雨棚由顶板 `slab` 和木收边 `lip` 组成。`geometry.assemblies.canopy` 定义参数和局部零件，`geometry.components` 里的实例给出安装位置和本次取值。

```json
{
  "type": "assembly", "id": "entry-canopy", "ref": "canopy",
  "parentWall": "ground-wall-front", "from": [1.4, 2.65, 0],
  "params": { "width": 2.48, "depth": 1.01 }
}
```

在模型或场景树选中 `entry-canopy`，打开“属性 → 组合参数 · canopy”，试着把 `width` 调到 `2.6`。两个零件都会加宽，`depth` 和其他实例不变。面板支持 `number` 和 `integer` 参数，定义本身在源文件维护。

### 7.1 编写定义

- `host` 默认为 `position`，实例写 `position` 和可选的 `rotation`。选择 `wall` 时，实例用 `parentWall + from` 安装到直墙。这里的 `from[1]` 为世界 Y。零件围绕该原点用局部坐标建模。
- `params` 支持 `number`、`integer`、`vec3`、`string`。可为数值设 `min/max`。省略 `default` 的参数需要实例提供。参数名使用英文字母或下划线开头，避开 `id`、`position`、`i`、`n`、`t`、`angle` 等保留名。
- 数值计算写成 `{"$":"width / 2"}`。可用算术、`min`、`max`、`clamp`、`sin`、`cos` 和 `deg` 等内置函数。表达式只读取允许的参数或重复变量，不执行任意 JavaScript。
- `elements` 接受 `primitive`、非布尔 `solid`，挂墙组合还可以有继承父墙的 `opening`。该开口不可重复或另填 `parentWall`。展开后每个零件再次按构件 Schema 校验。零件的局部 ID 会加实例前缀，例如 `entry-canopy__slab`。

### 7.2 在组合内重复零件

下面是一个可以合并到 `geometry.assemblies` 的独立定义。

```json
{
  "screen": {
    "params": { "copies": { "type": "integer", "min": 1, "max": 12, "default": 4 } },
    "elements": [
      {
        "type": "primitive", "id": "slat_{i}", "shape": "box", "material": "oak",
        "position": [0, 0, 0], "dimensions": [0.05, 1.2, 0.05],
        "repeat": { "kind": "linear", "count": "copies", "step": ["0.15", "0", "0"] }
      }
    ]
  }
}
```

配套实例放进 `geometry.components`。

```json
{
  "type": "assembly", "id": "lobby-screen", "ref": "screen",
  "position": [2.5, 0.78, 2.3], "params": { "copies": 5 }
}
```

`repeat.count` 是表达式字符串，建议使用整数参数。每个重复零件显式给出 `position`，在 `id` 中用 `{i}` 区分副本。`linear.step` 的三个表达式自动平移零件，`stack.stepY` 逐层加高。`polar` 提供弧度变量 `angle`，在位置表达式中用 `cos(angle)` 与 `sin(angle)` 排成圆环。每个重复项最多 512 份，每个组合实例最多展开 4096 个零件。

## 8. 声明房间和通路

`geometry.rooms` 用于表达设计者认为哪些空间可以互通。房间不会自动生成墙体或开门。以下为学习屋的完整房间声明。

```json
[
  {
    "id": "lobby", "name": "一楼大厅", "floor": "floor-ground",
    "polygon": [[0.2, 0.2], [6.2, 0.2], [6.2, 6.2], [0.2, 6.2]],
    "entrance": "entry-door", "stairs": ["stair-to-upper"]
  },
  {
    "id": "studio", "name": "二楼工作室", "floor": "floor-upper",
    "polygon": [[0.2, 0.2], [6.2, 0.2], [6.2, 6.2], [0.2, 6.2]],
    "stairs": ["stair-to-upper"]
  }
]
```

1. `floor` 指向楼板。房间 `polygon` 用**世界 XZ**，房间边界需要落在楼板范围内，允许包围楼梯洞。移动楼板时记得检查房间边界。
2. `entrance` 填对外入口门的 ID，该门只连接一个房间。内门的 ID 同时出现在两个房间的 `doors` 数组中。门底与楼面同高，门的中心应贴近房间边界。
3. `stairs` 填楼梯 ID。两个房间分别接到起点和终点。如果楼梯绑定了楼板，房间的 `floor` 也要匹配对应端点。
4. 查看 `roomGraph`。`entrances` 列出入口所在房间，`neighbors` 列出邻接房间，`unreachable` 列出从所有对外入口都不能到达的房间。原稿应能从 `lobby` 经楼梯到达 `studio`，不可达列表为空。

临时删掉 `lobby.entrance` 并检查，两间房都会收到 `ROOM_UNREACHABLE`。恢复它后再继续。连通图验证的是已声明的门、楼梯和房间关系。家具遮挡、转身空间、净高和实际碰撞还需要在模型中检查。

## 9. 排错和迁移

先处理 JSON 或 Schema 错误，再处理宿主和约束错误，最后查看警告和渲染结果。一块楼板引用失效可能同时影响墙顶、楼梯和栏杆，先修被引用的源构件。

| 诊断 | 优先检查 |
| --- | --- |
| `schema validation failed` | 必填字段、类型和互斥字段，例如同一扇窗同时写了 `anchor` 与 `from` |
| `DESIGN_CONSTRAINT_INVALID` | 楼层循环、目标 ID、墙方向、楼板 Y、洞口名称和排除边号 |
| `STAIR_RISE_MISMATCH`、`STAIR_RUN_MISMATCH` | 显式踏高或踏深是否与级数和端点相符 |
| `STAIR_LANDING_BLOCKED` | 楼梯末端是否对准洞边，整个梯宽能否接到板面 |
| `OPENING_OVERLAP` | 同墙开口沿墙范围与高度是否同时重叠。有锚点参与时报错，旧坐标开口给出警告 |
| `ROOF_SUPPORT_MISSING` | 绑定楼层的屋面投影下能否找到同标高墙顶。这是一项提示，不能据此判断结构承载能力 |
| `PLACEMENT_EXPANSION_FAILED` | 模板 ID、宿主与面、数量和实例 ID 冲突 |
| `COMPONENT_COMPILE_FAILED` | 组件类型、参数声明、尺寸边界、零件 ID 和表达式求值 |
| `ROOM_INVALID`、`ROOM_UNREACHABLE` | 房间轮廓、门底标高、入口、内门引用数和楼梯两端 |
| `PARTIAL_CAPABILITY` | 重建器对构件支持范围的说明。`level: "info"` 属于信息提示 |

**复现一次尺寸冲突**　回到原始参数化示例的副本，给 `stair-to-upper` 增加 `"stepHeight": 0.20`。18 级实际升高 3.60 m，目标为 3.06 m。检查器应报告 `expected = 3.06`、`actual = 3.60`、`deviation = 0.54`。删除这个字段，重新检查即可恢复自动推导。

### 从旧文件逐步迁移

1. 保留原文件和构件 ID，先记录楼板顶面、门窗中心及楼梯两端标高。
2. 加入 `levels`，楼板的 Y 归零，逐层把墙的 `from/to` 换为 `level + start/end`，再设置墙顶和屋面。
3. 逐个把门窗换成锚点。先定位一层，再用 `alignTo` 关联二层。核对墙方向、洞口中心和底高。
4. 给楼梯绑定楼板并清理重复尺寸，给开洞命名，让栏杆跟随洞口。检查实际梯口。
5. 把重复零件归入模板排布，把一起变化的零件归入组合。最后声明房间，核对入口到各层的路径。

每完成一步都可运行 `node scripts/check-wild-design.mjs $house`。错误使检查命令以非零状态退出，编译失败时跳过重建。无参数运行 `node scripts/check-wild-design.mjs` 会验证仓库自带的两份示例和异常用例，建议把自己的练习保存在副本里。

## 10. 接入 Core 时保留哪一份数据

| 数据 | 用途 |
| --- | --- |
| `parseBlueprint(text)` 的源稿 | 保存、导出、打补丁和撤销。保留楼层关系、锚点、原始洞口、排布和组合定义 |
| `resolveBlueprintDesign(source)` 的 `blueprint` | 测量、拾取、2D 绘制。门窗有数值 `from`，栏杆有 `path`，新排布变成 `instances` |
| `compileBlueprintComponents(source)` | `resolvedBlueprint` 用于读取尺寸，`blueprint` 用于重建。另有 `diagnostics`、`elevations`、`roomGraph` 和 `mapping` |
| `reconstructEntity(compilation.blueprint)` | 生成网格、材质参数和重建诊断。直接传源稿也可以触发设计求解 |

TypeScript 中可用 `BlueprintSource` 表示带设计约束的输入。`mapping.generatedElementIdsByComponentId` 从源 ID 查展开后的 ID，`mapping.componentIdByGeneratedElementId` 从零件反查所属组合或排布。手动保存源稿才能保留下一次修改需要的关系。

工作台和服务端的层高补丁共用以下写法。

```json
{
  "operations": [
    { "op": "update_level", "id": "L1", "height": 3.24 },
    { "op": "update_component", "id": "upper-window-front-right", "changes": { "width": 1.3 } }
  ]
}
```

Python 服务端对新源稿做结构和引用检查，保留 `wild_core_resolution_pending`，校验状态为 `partial`。空间求解和几何检查由本地 Core 或工作台执行。新建发布包前按 [开发流程](./开发流程.md) 核实实际链接的引擎版本。

需要改语言本身时，从同级 `wild-core/schema.json` 的 `$defs` 查字段，接着看 `src/compiler/designConstraints.ts`、`arrayPlacement.ts`、`assembly.ts` 和 `buildingRelations.ts`。改完用同一份源稿验证首次编译、修改后再编译和保存后重新加载。

# 人物漫游扩展

视口右上角“人物漫游”启动程序化火柴机器人，默认第三视角。鼠标锁定后，WASD移动，空格跳跃，鼠标转向，F5切换第一/第三视角，准星瞄准后右键交互。Esc释放鼠标并暂停，再点击画面或“继续漫游”恢复。“退出漫游”恢复编辑相机与编辑操作。只有漫游开启时拦截普通F5，Ctrl+F5仍保留浏览器行为。

- `CharacterRoamingPanel.vue` / `store.ts`：入口、提示和临时体验状态，不保存进WILD或撤销栈。
- `CharacterRoamingRuntime.ts`：输入、胶囊体移动、跳跃、台阶尝试、视角与生命周期。由视口每帧调用`tick(delta)`，不创建额外RAF，不读取业务store、文档或后端。
- `RobotAvatar.ts`：程序几何机器人与行走/腾空姿态，无GLB、图片或外部模型。
- `RoamingCollisionWorld.ts`：实际显示几何的静态Octree与活动门窗碰撞体。展开InstancedMesh的实际世界矩阵；排除辅助物、文字、水面；玻璃参与碰撞。只借用源网格，退出时释放自己的索引，不释放建筑资源。

宿主接入在`App.vue`和`CanvasViewport.vue`：给运行时提供scene、worldRoot、camera、canvas及交互回调；暂停OrbitControls和编辑选取/变换；临时显示完整实体、关闭剖切，退出恢复原设置。场景重建或切换会话会退出漫游，避免保留已被替换的网格。门窗/灯/电梯交互仍由现有`toggleRuntimeInteraction`执行，不另建状态或改写WILD。

当前人物高1.75m、胶囊半径0.24m、步速3.2m/s；台阶尝试上限0.32m，仍检查头部空间与落脚。按真实几何碰撞，不把整个建筑包围盒当墙；无法通行的窄门、封闭楼板或缺失楼梯不会自动修复。水面不当实体平台，未实现游泳；电梯地板提供上下行乘客跟随，层门只在停靠层打开；井道和上层楼板必须有真实通道。吊扇开关支持关闭/低速/高速，旋转叶片不建立静态碰撞体，电机与吊杆保留碰撞。Core的door/window/bay_window省略interaction也默认可开合，interaction:false显式固定；普通原语拼出的装饰门窗不自动识别为语义构件。

本次按用户要求未运行测试、构建或浏览器体验；移动、楼梯、门窗、F5和退出恢复的实际表现由用户验收。

## 出生位置与正面机位（2026-11-02）

初始机位使用正立面。宿主通过 `renderer/buildingApproach.ts` 读取已渲染的 `door` 组件及宿主墙坐标系，推导门槛中心和向外方向，统一提供给相机机位与漫游运行时。优先选择最低入口附近较宽的门，并通过墙体射线排除两侧均被墙阻挡的室内门；没有可用语义门时沿用 +Z 默认方向。普通原语拼成的装饰门不自动赋予入口语义。

漫游接收可选的 `approach`，从门外 2.5m 开始尝试落脚，检查真实地面高度及胶囊占用；受阻时尝试左右偏移、更远的位置，全部受阻则退到场景边界外。出生后的视线和人物朝向对准入口，不继承编辑镜头的位置或朝向。退出时继续恢复原编辑镜头。

流式生成首次出现入口时，如果用户尚未手动操作 OrbitControls，补一次按正面取景；手动旋转、平移或缩放后的镜头保持原位。入口信息只在前端派生，不写入 WILD、撤销记录或环境设置。

这些改动未运行测试、类型检查、构建或浏览器验证，实际表现待用户验收。

## 区域名称提示（2026-12-23）

每次启动漫游后，首次进入带名称的区域时，在视口上方淡入淡出显示区域文字。提示按区域键去重，同名区域分别计算。退出漫游时清除本次提示记录，无名区域、离开所有区域或没有区域数据时隐藏提示。

- 宿主向同一个 `RegionLocator` 注册已加载的建筑实例和室外区块。每个来源用稳定的实例或区块 ID，命中键包含来源 ID 和区域键，同一蓝图的多份实例可以独立触发提示。
- [`createBlueprintRegions`](./blueprintRegions.ts) 从已求解蓝图读取 `geometry.regions` 和 `geometry.rooms`。房间结合楼板顶面定位，脚底相对楼面可低 0.4 米或高 1.2 米。注册时传入实例更新后的 `matrixWorld`，包含显示居中、父级变换、旋转和缩放。
- 查询先按来源的世界包围盒排除远处候选，再在候选区域的坐标系中检查高度与轮廓。高优先级区域优先，同优先级时几何面积小者优先。房间默认优先级为 10，室外区域默认为 0。无名房间仍参与定位，命中时清除提示。
- 漫游在人物移动或来源变更时查询，只在命中键或名称变化时更新提示。查询使用已加载的数据。

大世界入口可按区块的加载生命周期注册数据，传入漫游运行时正在使用的同一个定位器。

`meta.name` 用作蓝图标题。`geometry.regions[].name` 用作森林、林间空地或广场等区域的漫游提示，`geometry.rooms[].name` 用作房间提示。区域用 `id` 标识，`polygon` 是蓝图坐标中的 XZ 边界，`minY`、`maxY` 可选。可在[松岚林地](../../../docs/examples/松岚林地.scene.wild)中查看区域定义。

```ts
regions.setSource(`terrain:${chunkId}`, [
  { key: 'grassland', label: '草原', bounds: chunkBounds },
])
buildingRoot.updateWorldMatrix(true, false)
regions.setSource(`building:${instanceId}`, createBlueprintRegions(resolvedBlueprint), buildingRoot.matrixWorld)

// 区块离开活动范围时，注销对应的室外区域和建筑实例。
regions.removeSource(`terrain:${chunkId}`)
regions.removeSource(`building:${instanceId}`)
```

上例的 `chunkBounds` 是世界坐标的 `{ minX, maxX, minZ, maxZ }`。实例变换、房间数据或区块边界变化时，用同一个来源 ID 重新注册。当前工作台接入的是活动建筑蓝图。可以运行 `node scripts/check-roaming-regions.mjs`，用现有练习屋与合成室外区块检查区域查询。

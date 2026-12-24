import * as THREE from 'three'
import { Capsule } from 'three/examples/jsm/math/Capsule.js'
import { RobotAvatar } from './RobotAvatar'
import type { RoamingCollisionWorld } from './RoamingCollisionWorld'
import type { BuildingApproach } from '../../renderer/buildingApproach'
import type { CharacterView } from './store'
import type { RegionLocator, RegionMatch } from './regionLocator'
import { elementBehaviorLabel } from '../../renderer/elementBehaviorRuntime'

interface RoamingOptions {
  scene: THREE.Scene
  world: RoamingCollisionWorld
  camera: THREE.PerspectiveCamera
  canvas: HTMLCanvasElement
  approach?: BuildingApproach | null
  view: CharacterView
  interact: (object: THREE.Object3D) => boolean
  inventoryOpen: () => boolean
  onInventoryKey: () => boolean
  onSlotKey: (index: number) => boolean
  onSlotWheel: (direction: number) => boolean
  onPlace: () => boolean
  onStow: () => boolean
  holdingItem: () => boolean
  onLockChange: (locked: boolean) => void
  onViewChange: (view: CharacterView) => void
  onFlightChange?: (flying: boolean) => void
  onTargetChange: (label: string) => void
  regions?: RegionLocator
  onRegionChange?: (region: RegionMatch | null) => void
  onMessage: (message: string) => void
  requestRender: () => void
}

const HEIGHT = 1.75
const RADIUS = 0.24
const EYE_HEIGHT = 1.58
const STEP_HEIGHT = 0.32
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'ShiftRight'])
const DOUBLE_SPACE_MS = 300
const CAMERA_PROBE_OFFSETS = [[0, 0], [0.14, 0], [-0.14, 0], [0, 0.14], [0, -0.14]] as const
const cameraProbe = new THREE.Ray()
const cameraPosition = new THREE.Vector3()
const cameraRotation = new THREE.Quaternion()
const cameraRight = new THREE.Vector3()
const cameraUp = new THREE.Vector3()
const desiredVelocity = new THREE.Vector3()
const stepMovement = new THREE.Vector3()
const bodyBeforeStep = new Capsule()
const landingOffset = new THREE.Vector3()

/** 独立运行时：宿主只提供相机、显示根、交互回调和逐帧调用。无文档/编辑器依赖。 */
export class CharacterRoamingRuntime {
  private readonly options: RoamingOptions
  private world: RoamingCollisionWorld
  private readonly robot: RobotAvatar
  private readonly body = new Capsule(new THREE.Vector3(), new THREE.Vector3(), RADIUS)
  private readonly velocity = new THREE.Vector3()
  private readonly keys = new Set<string>()
  private readonly savedCamera: { position: THREE.Vector3; quaternion: THREE.Quaternion; near: number; fov: number }
  private readonly savedTabIndex: string | null
  private readonly raycaster = new THREE.Raycaster()
  private readonly eye = new THREE.Vector3()
  private readonly direction = new THREE.Vector3()
  private readonly orientation = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly lastProbeEye = new THREE.Vector3(Infinity, Infinity, Infinity)
  private readonly lastProbeRotation = new THREE.Quaternion()
  private cameraDistance = 0
  private yaw = 0
  private pitch = -0.15
  private cameraStepOffset = 0
  private spawnPending = true
  private grounded = true
  private jumpQueued = false
  private flying = false
  private lastSpaceDown = -Infinity
  private view: CharacterView
  private nextTargetCheck = 0
  private targetPending = true
  private targetLabel = ''
  private readonly lastRegionCheck = { x: Infinity, feetY: Infinity, z: Infinity, revision: -1 }
  private region: RegionMatch | null = null
  private disposed = false
  avatarChanged = false

  constructor(options: RoamingOptions) {
    this.options = options
    this.view = options.view
    this.savedCamera = {
      position: options.camera.position.clone(), quaternion: options.camera.quaternion.clone(),
      near: options.camera.near, fov: options.camera.fov,
    }
    this.savedTabIndex = options.canvas.getAttribute('tabindex')
    this.world = options.world
    this.world.syncMoving()
    this.robot = new RobotAvatar(options.requestRender)
    options.scene.add(this.robot.root)
    this.spawn()
    this.updateRegion(true)
    options.camera.near = 0.04
    options.camera.fov = 65
    options.camera.updateProjectionMatrix()
    options.canvas.tabIndex = 0
    options.canvas.addEventListener('pointerdown', this.onPointerDown, true)
    options.canvas.addEventListener('wheel', this.onWheel, { passive: false, capture: true })
    options.canvas.addEventListener('contextmenu', this.onContextMenu, true)
    document.addEventListener('mousemove', this.onMouseMove)
    document.addEventListener('pointerlockchange', this.onPointerLockChange)
    document.addEventListener('pointerlockerror', this.onPointerLockError)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    window.addEventListener('keydown', this.onKeyDown, true)
    window.addEventListener('keyup', this.onKeyUp, true)
    window.addEventListener('blur', this.pause)
    this.updateCamera()
  }

  get locked(): boolean { return document.pointerLockElement === this.options.canvas }

  /** 供宿主预热材质、判断人物是否改变投影；资源仍由漫游运行时释放。 */
  get avatar(): THREE.Group { return this.robot.root }
  get needsFrame(): boolean {
    return this.locked && (this.needsPhysics || this.cameraStepOffset !== 0 || this.robot.settling || this.targetPending)
  }

  private get needsPhysics(): boolean {
    return this.spawnPending || this.keys.size > 0 || this.jumpQueued
      || (!this.flying && !this.grounded) || this.velocity.lengthSq() > 0
  }

  private spawn(): void {
    const bounds = this.world.bounds
    const center = bounds.isEmpty() ? new THREE.Vector3() : bounds.getCenter(new THREE.Vector3())
    const approach = this.options.approach ?? {
      position: new THREE.Vector3(center.x, this.world.groundY, bounds.isEmpty() ? 0 : bounds.max.z),
      outward: new THREE.Vector3(0, 0, 1),
    }
    const right = new THREE.Vector3().crossVectors(THREE.Object3D.DEFAULT_UP, approach.outward).normalize()
    const feet = new THREE.Vector3()
    const findFloor = () => {
      feet.y = approach.position.y + STEP_HEIGHT + 0.05
      feet.y = (this.world.floorHeight(feet, Math.max(1, feet.y - this.world.groundY + 1))
        ?? this.world.groundY) + 0.02
      this.body.start.copy(feet).y += RADIUS
      this.body.end.copy(feet).y += HEIGHT - RADIUS
    }
    // 从入口外的近处开始，避开门前摆件；落脚高度取真实地面，不落进底座。
    let placed = false
    for (const distance of [2.5, 4, 6]) {
      for (const offset of [0, -1.2, 1.2, -2.4, 2.4]) {
        feet.copy(approach.position).addScaledVector(approach.outward, distance).addScaledVector(right, offset)
        findFloor()
        if (this.world.canOccupy(this.body)) { placed = true; break }
      }
      if (placed) break
    }
    if (!placed) {
      // 所有门前候选点都受阻时，退到整个场景包围盒以外。
      const clearance = bounds.isEmpty() ? 4 : bounds.getSize(new THREE.Vector3()).length() + 2
      feet.copy(approach.position).addScaledVector(approach.outward, clearance)
      findFloor()
    }
    this.yaw = Math.atan2(feet.x - approach.position.x, feet.z - approach.position.z)
    this.pitch = Math.atan2(approach.position.y + HEIGHT * 0.6 - feet.y - EYE_HEIGHT,
      Math.hypot(feet.x - approach.position.x, feet.z - approach.position.z))
    this.pitch = THREE.MathUtils.clamp(this.pitch, -0.25, 0.1)
    this.velocity.set(0, 0, 0)
    this.grounded = true
    this.syncAvatar(0)
  }

  replaceWorld(world: RoamingCollisionWorld, shift: THREE.Vector3): void {
    this.world = world
    this.body.translate(shift)
    this.savedCamera.position.add(shift)
    this.syncAvatar(0)
    this.updateCamera(true)
    this.targetPending = true
    this.updateRegion(true)
    this.options.requestRender()
  }

  getAimRay(ray: THREE.Ray): void {
    ray.set(this.eye, this.direction)
  }

  releasePointer(): void {
    this.pause()
  }

  capturePointer(): void {
    if (this.disposed || this.locked || this.options.inventoryOpen()) return
    const canvas = this.options.canvas
    if (!canvas.requestPointerLock) {
      this.options.onMessage('当前浏览器不支持鼠标锁定，请使用桌面版浏览器。')
      return
    }
    canvas.focus({ preventScroll: true })
    try {
      Promise.resolve(canvas.requestPointerLock())
        .then(() => { if ((this.disposed || this.options.inventoryOpen()) && this.locked) document.exitPointerLock() })
        .catch(() => this.onPointerLockError())
    } catch { this.onPointerLockError() }
  }

  setView(view: CharacterView): void {
    if (this.view === view || this.disposed) return
    this.view = view
    this.options.onViewChange(view)
    this.world.syncMoving()
    this.updateCamera(true)
    this.targetPending = true
    this.options.requestRender()
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    event.stopImmediatePropagation()
    if (this.options.inventoryOpen()) return
    if (!this.locked) {
      if (event.button === 0) this.capturePointer()
      return
    }
    if (event.button !== 2) return
    event.preventDefault()
    this.updateCamera(this.world.syncMoving())
    if (this.options.onPlace()) {
      this.targetPending = true
      this.options.requestRender()
    } else {
      const target = this.interactionTarget()
      if (target && this.options.interact(target)) this.targetPending = true
    }
  }

  private readonly onWheel = (event: WheelEvent): void => {
    if (!this.locked || this.options.inventoryOpen() || !event.deltaY) return
    if (this.options.onSlotWheel(Math.sign(event.deltaY))) {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.targetPending = true
      this.options.requestRender()
    }
  }

  private readonly onContextMenu = (event: MouseEvent): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  private readonly onMouseMove = (event: MouseEvent): void => {
    if (!this.locked || this.options.inventoryOpen()) return
    this.yaw -= event.movementX * 0.0023
    this.pitch = THREE.MathUtils.clamp(this.pitch - event.movementY * 0.0023, -1.35, 1.35)
    this.options.requestRender()
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null
    if (target?.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]')) return
    if (this.options.inventoryOpen()) return
    if (event.code === 'KeyE' && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && this.options.onInventoryKey()) {
      event.preventDefault()
      event.stopImmediatePropagation()
      return
    }
    if (event.code === 'F5' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat) this.setView(this.view === 'first' ? 'third' : 'first')
      return
    }
    if (!this.locked) return
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyS') return
    // 人物控制期间不让编辑快捷键撤销/删除构件；Escape仍交给浏览器释放鼠标。
    event.stopImmediatePropagation()
    if (event.code === 'Escape') { this.clearInput(); return }
    if (event.ctrlKey || event.metaKey || event.altKey) {
      if (['KeyZ', 'KeyY'].includes(event.code)) event.preventDefault()
      return
    }
    if (event.code === 'KeyQ' && !event.repeat && this.options.onStow()) {
      event.preventDefault()
      this.targetPending = true
      this.options.requestRender()
      return
    }
    if (/^(Digit|Numpad)[1-9]$/.test(event.code) && !event.repeat &&
        this.options.onSlotKey(Number(event.code.at(-1)) - 1)) {
      event.preventDefault()
      this.targetPending = true
      this.options.requestRender()
      return
    }
    if (MOVE_KEYS.has(event.code)) {
      event.preventDefault()
      this.keys.add(event.code)
      if (event.code === 'Space' && !event.repeat) {
        const now = performance.now()
        if (now - this.lastSpaceDown <= DOUBLE_SPACE_MS) {
          this.lastSpaceDown = -Infinity
          this.flying = !this.flying
          this.grounded = false
          this.velocity.y = 0
          this.jumpQueued = false
          this.options.onFlightChange?.(this.flying)
          this.options.requestRender()
        } else {
          this.lastSpaceDown = now
          if (!this.flying) this.jumpQueued = true
        }
      }
      this.options.requestRender()
    }
  }

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code)
    if (this.locked && MOVE_KEYS.has(event.code)) {
      event.preventDefault()
      event.stopImmediatePropagation()
    }
  }

  private clearInput(): void {
    this.keys.clear()
    this.jumpQueued = false
    this.lastSpaceDown = -Infinity
    this.velocity.set(0, 0, 0)
  }

  private readonly onPointerLockChange = (): void => {
    if (!this.locked) { this.clearInput(); this.setTargetLabel('') }
    else {
      this.targetPending = true
      this.options.onMessage('')
    }
    this.options.onLockChange(this.locked)
    this.options.requestRender()
  }

  private readonly onPointerLockError = (): void => {
    if (!this.disposed) this.options.onMessage('未能锁定鼠标，请点击画面重试。')
  }

  private readonly pause = (): void => {
    this.clearInput()
    if (this.locked) document.exitPointerLock()
  }

  private readonly onVisibilityChange = (): void => { if (document.hidden) this.pause() }

  /** 复用宿主RAF；固定小步长避免低帧率时穿过薄墙，不再启动第二套渲染循环。 */
  tick(delta: number): boolean {
    this.avatarChanged = false
    if (this.disposed || !this.locked || this.options.inventoryOpen()) return false
    const elapsed = THREE.MathUtils.clamp(delta, 0, 0.05)
    if (!this.flying && this.grounded && this.velocity.y <= 0) this.world.carryPlatform(this.body)
    const worldChanged = this.world.syncMoving()
    if (this.needsPhysics || worldChanged) {
      this.spawnPending = false
      const steps = Math.max(1, Math.ceil(elapsed / (1 / 120)))
      for (let i = 0; i < steps; i++) this.move(elapsed / steps)
      if (!this.keys.size && this.velocity.lengthSq() < 1e-6) this.velocity.set(0, 0, 0)
    }
    this.cameraStepOffset = THREE.MathUtils.damp(this.cameraStepOffset, 0, 14, elapsed)
    if (Math.abs(this.cameraStepOffset) < 1e-5) this.cameraStepOffset = 0
    this.avatarChanged = this.syncAvatar(elapsed)
    const cameraChanged = this.updateCamera(worldChanged)
    this.updateRegion()
    this.targetPending ||= cameraChanged || worldChanged
    const now = performance.now()
    if (this.targetPending && now >= this.nextTargetCheck) {
      this.targetPending = false
      this.nextTargetCheck = now + 100
      const target = this.options.holdingItem() ? null : this.interactionTarget()
      const kind = target?.userData.interaction?.kind
      const b = target?.userData.interaction
      this.setTargetLabel(kind === 'opening' ? '右键 · 开关门窗' : kind === 'light' ? '右键 · 切换灯光' : kind === 'elevator' && b.role.endsWith('Button') ? '右键 · 电梯按钮' : kind === 'rotor' && b.role === 'control' ? '右键 · 风扇调速' : target ? elementBehaviorLabel(target) : '')
    }
    return cameraChanged || (this.avatarChanged && this.robot.root.visible)
  }

  private move(delta: number): void {
    const x = Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA'))
    const z = Number(this.keys.has('KeyW')) - Number(this.keys.has('KeyS'))
    const wish = desiredVelocity.set(x, 0, -z)
    if (wish.lengthSq() > 0) wish.normalize().applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.yaw).multiplyScalar(3.2)
    this.velocity.x = THREE.MathUtils.damp(this.velocity.x, wish.x, 14, delta)
    this.velocity.z = THREE.MathUtils.damp(this.velocity.z, wish.z, 14, delta)
    if (this.flying) {
      const vertical = Number(this.keys.has('Space')) - Number(this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'))
      this.velocity.y = THREE.MathUtils.damp(this.velocity.y, vertical * 3.2, 14, delta)
      this.body.translate(stepMovement.copy(this.velocity).multiplyScalar(delta))
      this.world.resolve(this.body, this.velocity)
      return
    }
    const wasGrounded = this.grounded
    const jumping = this.jumpQueued && wasGrounded
    this.jumpQueued = false
    if (jumping) this.velocity.y = 6
    // 取消高空飞行后的下落也保持有限步长，避免速度持续累积穿过薄屋面。
    this.velocity.y = Math.max(-20, this.velocity.y - 18 * delta)
    bodyBeforeStep.copy(this.body)
    const before = bodyBeforeStep
    const movement = stepMovement.copy(this.velocity).multiplyScalar(delta)
    this.body.translate(movement)
    const contact = this.world.resolve(this.body, this.velocity)
    this.grounded = contact.grounded
    if (this.grounded && this.velocity.y < 0) this.velocity.y = 0
    const blocked = Math.hypot(this.body.start.x - before.start.x - movement.x, this.body.start.z - before.start.z - movement.z) > 1e-4
    if (wasGrounded && !jumping && (contact.wall || blocked) && movement.x ** 2 + movement.z ** 2 > 1e-8) {
      this.tryStep(before, movement, delta)
    }
    if (wasGrounded && !jumping) {
      // 只有子步失去承重接触时才向下探测，保留下台阶时的连续落脚。
      if (!this.grounded) this.snapToFloor()
      // 缓冲台阶高度变化；碰撞体仍立即落脚，镜头始终留在胶囊高度内。
      this.cameraStepOffset = THREE.MathUtils.clamp(this.cameraStepOffset + before.start.y - this.body.start.y,
        -STEP_HEIGHT, HEIGHT - EYE_HEIGHT - 0.04)
    }
  }

  private tryStep(before: Capsule, movement: THREE.Vector3, delta: number): void {
    const candidate = before.clone()
    candidate.translate(new THREE.Vector3(0, STEP_HEIGHT, 0))
    const expected = candidate.start.clone().add(new THREE.Vector3(movement.x, 0, movement.z))
    // 先检查抬高过程的头部空间，再检查水平通路。
    const emptyVelocity = new THREE.Vector3()
    this.world.resolve(candidate, emptyVelocity)
    if (candidate.start.distanceTo(before.start.clone().add(new THREE.Vector3(0, STEP_HEIGHT, 0))) > 0.01) return
    candidate.translate(new THREE.Vector3(movement.x, 0, movement.z))
    this.world.resolve(candidate, emptyVelocity)
    if (Math.hypot(candidate.start.x - expected.x, candidate.start.z - expected.z) > 0.005) return
    // 落脚只调整高度，避免踏步边缘的斜法线把胶囊向后推、反复削掉步速。
    const forward = new THREE.Vector3(movement.x, 0, movement.z).normalize()
    const probe = expected.clone().addScaledVector(forward, RADIUS)
    probe.y = before.start.y + STEP_HEIGHT
    const floor = this.world.floorHeight(probe, STEP_HEIGHT + RADIUS + 0.06)
    if (floor === null || floor > before.start.y - RADIUS + STEP_HEIGHT) return
    const blockedProgress = this.body.start.clone().sub(before.start).dot(forward)
    if (!this.findLanding(candidate, STEP_HEIGHT + 0.06)) return
    const progress = candidate.start.clone().sub(before.start).dot(forward)
    if (candidate.start.y < before.start.y - 0.03 || progress <= blockedProgress + 1e-4) return
    this.body.copy(candidate)
    this.velocity.x = delta > 0 ? movement.x / delta : 0
    this.velocity.z = delta > 0 ? movement.z / delta : 0
    this.velocity.y = 0
    this.grounded = true
  }

  private findLanding(candidate: Capsule, drop: number): boolean {
    const clear = () => candidate.start.y - RADIUS >= this.world.groundY && this.world.canOccupy(candidate)
    if (!clear()) return false
    let remaining = drop
    while (remaining > 0) {
      const down = Math.min(0.025, remaining)
      remaining -= down
      let high = candidate.start.y
      candidate.translate(landingOffset.set(0, -down, 0))
      if (clear()) continue
      let low = candidate.start.y
      // 固定水平位置收敛到接触高度，兼顾踏步边缘与薄地板。
      for (let i = 0; i < 8; i++) {
        const middle = (low + high) / 2
        candidate.translate(landingOffset.set(0, middle - candidate.start.y, 0))
        if (clear()) high = middle
        else low = middle
      }
      candidate.translate(landingOffset.set(0, high + 0.00001 - candidate.start.y, 0))
      return true
    }
    return false
  }

  private snapToFloor(): void {
    const candidate = this.body.clone()
    if (!this.findLanding(candidate, STEP_HEIGHT)) return
    this.body.copy(candidate)
    this.velocity.y = 0
    this.grounded = true
  }

  private syncAvatar(delta: number): boolean {
    const { x, y, z } = this.body.start
    const position = this.robot.root.position
    const moved = position.x !== x || position.y !== y - RADIUS || position.z !== z
    position.set(x, y - RADIUS, z)
    return this.robot.update(delta, Math.hypot(this.velocity.x, this.velocity.z), this.grounded, this.yaw, this.flying) || moved
  }

  private updateCamera(worldChanged = false): boolean {
    const camera = this.options.camera
    this.eye.copy(this.body.start).y += EYE_HEIGHT - RADIUS + this.cameraStepOffset
    this.orientation.set(this.pitch, this.yaw, 0)
    cameraRotation.setFromEuler(this.orientation)
    this.direction.set(0, 0, -1).applyQuaternion(cameraRotation)
    cameraPosition.copy(this.eye)
    if (this.view === 'third') {
      cameraProbe.direction.copy(this.direction).negate()
      if (worldChanged || !this.lastProbeEye.equals(this.eye) || !this.lastProbeRotation.equals(cameraRotation)) {
        this.lastProbeEye.copy(this.eye)
        this.lastProbeRotation.copy(cameraRotation)
        cameraRight.set(1, 0, 0).applyQuaternion(cameraRotation)
        cameraUp.set(0, 1, 0).applyQuaternion(cameraRotation)
        let distance = 3.8
        for (const [right, up] of CAMERA_PROBE_OFFSETS) {
          cameraProbe.origin.copy(this.eye).addScaledVector(cameraRight, right).addScaledVector(cameraUp, up)
          distance = this.world.rayDistance(cameraProbe, distance)
        }
        // 给近裁剪面留空间；相机贴墙时收近，不能透过墙体观察。
        this.cameraDistance = Math.max(0.05, distance - 0.2)
      }
      cameraPosition.addScaledVector(cameraProbe.direction, this.cameraDistance)
    }
    this.robot.root.visible = this.view === 'third' && this.cameraDistance > 0.55
    if (camera.position.equals(cameraPosition) && camera.quaternion.equals(cameraRotation)) return false
    camera.position.copy(cameraPosition)
    camera.quaternion.copy(cameraRotation)
    camera.updateMatrixWorld(true)
    return true
  }

  private interactionTarget(): THREE.Mesh | null {
    this.raycaster.set(this.eye, this.direction)
    this.raycaster.far = 2.8
    // 只处理最近实体，不穿过墙壁挑选后面的门窗，也不命中机器人自己。
    const first = this.raycaster.intersectObjects(this.world.meshes, false)[0]
    return first?.object.userData.interaction ? first.object as THREE.Mesh : null
  }

  private updateRegion(force = false): void {
    const regions = this.options.regions
    if (!regions) return
    const { x, y, z } = this.body.start
    const feetY = y - RADIUS
    const last = this.lastRegionCheck
    if (!force && last.revision === regions.revision && Math.abs(x - last.x) < 0.01 && Math.abs(z - last.z) < 0.01
      && Math.abs(feetY - last.feetY) < 0.05) return
    last.x = x
    last.feetY = feetY
    last.z = z
    last.revision = regions.revision
    const region = regions.locate(x, feetY, z)
    if (region?.key === this.region?.key && region?.label === this.region?.label) return
    this.region = region
    this.options.onRegionChange?.(region)
  }

  private setTargetLabel(label: string): void {
    if (label === this.targetLabel) return
    this.targetLabel = label
    this.options.onTargetChange(label)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const { canvas, camera } = this.options
    canvas.removeEventListener('pointerdown', this.onPointerDown, true)
    canvas.removeEventListener('wheel', this.onWheel, true)
    canvas.removeEventListener('contextmenu', this.onContextMenu, true)
    document.removeEventListener('mousemove', this.onMouseMove)
    document.removeEventListener('pointerlockchange', this.onPointerLockChange)
    document.removeEventListener('pointerlockerror', this.onPointerLockError)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    window.removeEventListener('keydown', this.onKeyDown, true)
    window.removeEventListener('keyup', this.onKeyUp, true)
    window.removeEventListener('blur', this.pause)
    this.pause()
    if (this.savedTabIndex === null) canvas.removeAttribute('tabindex')
    else canvas.setAttribute('tabindex', this.savedTabIndex)
    this.robot.dispose()
    camera.position.copy(this.savedCamera.position)
    camera.quaternion.copy(this.savedCamera.quaternion)
    camera.near = this.savedCamera.near
    camera.fov = this.savedCamera.fov
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld(true)
    this.options.onLockChange(false)
    this.options.onFlightChange?.(false)
    this.options.onTargetChange('')
    if (this.region) {
      this.region = null
      this.options.onRegionChange?.(null)
    }
  }
}

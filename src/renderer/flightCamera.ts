import * as THREE from 'three'

const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'ShiftRight'])
const FLIGHT_SPEED = 12
const LOOK_SENSITIVITY = .0045

export class FlightCamera {
  private readonly camera: THREE.PerspectiveCamera
  private readonly canvas: HTMLCanvasElement
  private readonly requestRender: () => void
  private readonly displaced = new THREE.Vector3()
  private readonly forward = new THREE.Vector3()
  private readonly right = new THREE.Vector3()
  private readonly rotation = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly keys = new Set<string>()
  private readonly savedPosition: THREE.Vector3
  private readonly savedRotation: THREE.Quaternion
  private drag: number | null = null

  constructor(camera: THREE.PerspectiveCamera, canvas: HTMLCanvasElement, requestRender: () => void) {
    this.camera = camera
    this.canvas = canvas
    this.requestRender = requestRender
    this.savedPosition = camera.position.clone()
    this.savedRotation = camera.quaternion.clone()
    window.addEventListener('keydown', this.keydown)
    window.addEventListener('keyup', this.keyup)
    window.addEventListener('blur', this.resetInput)
    document.addEventListener('visibilitychange', this.resetInput)
    canvas.addEventListener('pointerdown', this.pointerdown)
    canvas.addEventListener('pointermove', this.pointermove)
    canvas.addEventListener('lostpointercapture', this.releaseDrag)
    canvas.addEventListener('contextmenu', this.preventMenu)
  }

  /** 同一视口相机可接受离线拍摄的机位和瞄点，供逐帧采集。 */
  setPose(position: THREE.Vector3Tuple, target: THREE.Vector3Tuple): void {
    this.camera.position.fromArray(position)
    this.camera.lookAt(...target)
    this.requestRender()
  }

  get moving(): boolean { return this.keys.size > 0 }

  tick(delta: number): boolean {
    if (!this.moving) return false
    this.rotation.setFromQuaternion(this.camera.quaternion)
    const yaw = this.rotation.y
    this.forward.set(-Math.sin(yaw), 0, -Math.cos(yaw))
    this.right.set(Math.cos(yaw), 0, -Math.sin(yaw))
    this.displaced.copy(this.forward).multiplyScalar(Number(this.keys.has('KeyW')) - Number(this.keys.has('KeyS')))
    this.displaced.addScaledVector(this.right, Number(this.keys.has('KeyD')) - Number(this.keys.has('KeyA')))
    this.displaced.y = Number(this.keys.has('Space')) - Number(this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'))
    if (this.displaced.lengthSq() === 0) return false
    this.camera.position.addScaledVector(this.displaced.normalize(), FLIGHT_SPEED * Math.min(.05, delta))
    return true
  }

  private readonly keydown = (event: KeyboardEvent) => {
    if (!MOVE_KEYS.has(event.code) || event.ctrlKey || event.metaKey || event.altKey) return
    if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]')) return
    event.preventDefault()
    if (this.keys.has(event.code)) return
    this.keys.add(event.code)
    this.requestRender()
  }

  private readonly keyup = (event: KeyboardEvent) => { this.keys.delete(event.code) }
  private readonly preventMenu = (event: Event) => event.preventDefault()
  private readonly releaseDrag = () => { this.drag = null }
  private readonly resetInput = () => {
    this.keys.clear()
    if (this.drag !== null && this.canvas.hasPointerCapture(this.drag)) this.canvas.releasePointerCapture(this.drag)
    this.releaseDrag()
  }

  private readonly pointerdown = (event: PointerEvent) => {
    if (event.button !== 2) return
    this.canvas.setPointerCapture(event.pointerId)
    this.drag = event.pointerId
  }

  private readonly pointermove = (event: PointerEvent) => {
    if (event.pointerId !== this.drag) return
    this.rotation.setFromQuaternion(this.camera.quaternion)
    this.rotation.y -= event.movementX * LOOK_SENSITIVITY
    this.rotation.x = THREE.MathUtils.clamp(this.rotation.x - event.movementY * LOOK_SENSITIVITY, -1.54, 1.54)
    this.camera.quaternion.setFromEuler(this.rotation)
    this.requestRender()
  }

  dispose(): void {
    this.resetInput()
    window.removeEventListener('keydown', this.keydown)
    window.removeEventListener('keyup', this.keyup)
    window.removeEventListener('blur', this.resetInput)
    document.removeEventListener('visibilitychange', this.resetInput)
    this.canvas.removeEventListener('pointerdown', this.pointerdown)
    this.canvas.removeEventListener('pointermove', this.pointermove)
    this.canvas.removeEventListener('lostpointercapture', this.releaseDrag)
    this.canvas.removeEventListener('contextmenu', this.preventMenu)
    this.camera.position.copy(this.savedPosition)
    this.camera.quaternion.copy(this.savedRotation)
  }
}

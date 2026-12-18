import * as THREE from 'three'
import type { ExtensionElementBehavior } from 'wild-core/types'
import type { ElementBehaviorContext, ElementBehaviorInstance } from './elementBehaviorRuntime'

const PLAYBACK_ERROR = '视频无法播放。请检查直链、视频格式和服务器的跨域访问权限。'

function sourceProblem(src: string): string {
  if (!src) return '请先填写视频文件直链，例如可跨域读取的 MP4 或 WebM。'
  // 分享内容可能带标题、Markdown 转义或中文标点，仅提取链接用于识别 B 站分享页。
  const sharedUrl = src.replace(/\\([.:/])/g, '$1').match(/https?:\/\/[^\s<>"，。]+/i)?.[0]
  if (sharedUrl) {
    try {
      const url = new URL(sharedUrl)
      const { hostname, pathname } = url
      const sitePage = ['bilibili.com', 'www.bilibili.com', 'm.bilibili.com'].includes(hostname)
        && /^\/(video|bangumi\/play)(\/|$)/.test(pathname)
      if (sitePage || hostname === 'b23.tv' || hostname === 'player.bilibili.com') {
        return '这是 B 站播放页或分享链接。3D 屏幕需要可跨域读取的视频文件直链（MP4 或 WebM）。'
      }
    } catch { /* 由下面的地址检查或浏览器播放结果提供提示。 */ }
    if (!/^https?:\/\//i.test(src)) return '请只填写视频资源地址，去掉分享标题和转义符。'
  }
  return ''
}

/** Three 0.160 的 VideoTexture 帧回调无法取消，改由行为实例持有并释放回调。 */
class ManagedVideoTexture extends THREE.Texture {
  readonly isVideoTexture = true

  constructor(video: HTMLVideoElement) {
    super(video)
    this.minFilter = this.magFilter = THREE.LinearFilter
    this.generateMipmaps = false
    this.colorSpace = THREE.SRGBColorSpace
  }

  update(): void {
    const video = this.image as HTMLVideoElement
    if (typeof video.requestVideoFrameCallback !== 'function' && video.readyState >= video.HAVE_CURRENT_DATA) {
      this.needsUpdate = true
    }
  }
}

/** 视频只拥有自己的播放器、纹理和屏幕材质，其他部件继续复用材质缓存。 */
export function createVideoBehavior(
  mesh: THREE.Mesh,
  behavior: ExtensionElementBehavior,
  context: ElementBehaviorContext,
): ElementBehaviorInstance {
  const src = String(behavior.config.src).trim()
  const screen = new THREE.MeshBasicMaterial({ color: 0x080808, toneMapped: false })
  if (mesh.userData.ownsMaterial) {
    const previous = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    previous.forEach(material => material.dispose())
  }
  mesh.material = screen
  mesh.userData.ownsMaterial = true
  const label = '右键 · 播放/暂停视频'
  const problem = sourceProblem(src)
  if (problem) {
    return { label: problem, interact: () => context.reportProblem(problem), dispose: () => {} }
  }

  // 建筑 UV 使用米制平铺；视频按表面两条主轴归一化，完整映射到屏幕。
  const geometry = mesh.geometry
  geometry.computeBoundingBox()
  const bounds = geometry.boundingBox!
  const size = bounds.getSize(new THREE.Vector3())
  const thinAxis = [size.x, size.y, size.z].indexOf(Math.min(size.x, size.y, size.z))
  const [uAxis, vAxis] = thinAxis === 0 ? [2, 1] : thinAxis === 1 ? [0, 2] : [0, 1]
  const position = geometry.getAttribute('position'), uv = new Float32Array(position.count*2)
  const point = new THREE.Vector3()
  for (let i = 0; i < position.count; i++) {
    point.fromBufferAttribute(position, i)
    uv[i*2] = (point.getComponent(uAxis) - bounds.min.getComponent(uAxis)) / Math.max(1e-8, size.getComponent(uAxis))
    uv[i*2+1] = (point.getComponent(vAxis) - bounds.min.getComponent(vAxis)) / Math.max(1e-8, size.getComponent(vAxis))
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))

  const video = document.createElement('video')
  video.crossOrigin = 'anonymous'
  video.playsInline = true
  video.preload = 'metadata'
  video.loop = behavior.config.loop !== false
  video.muted = behavior.config.muted !== false
  const texture = new ManagedVideoTexture(video)
  screen.map = texture
  screen.color.setHex(0xffffff)
  screen.needsUpdate = true
  let disposed = false
  let playRequested = false
  let playGeneration = 0
  let frameId: number | null = null
  const hasFrameCallback = typeof video.requestVideoFrameCallback === 'function'
  const requestFrame = () => {
    frameId = null
    if (disposed || video.paused || video.ended) return
    texture.needsUpdate = true
    context.requestRender()
    if (hasFrameCallback) frameId = video.requestVideoFrameCallback(requestFrame)
  }
  const status = (event?: Event) => {
    if (disposed) return
    if (event?.type === 'error' && playRequested) context.reportProblem(PLAYBACK_ERROR)
    if (event?.type === 'pause' || video.ended || video.error) playRequested = false
    if (video.error) mesh.userData.mediaError = video.error.message
    if (video.readyState >= video.HAVE_CURRENT_DATA) texture.needsUpdate = true
    mesh.userData.mediaState = video.error ? 'error' : video.ended ? 'ended' : video.paused ? 'paused' : 'playing'
    if (!video.paused && !video.ended && hasFrameCallback && frameId === null) {
      frameId = video.requestVideoFrameCallback(requestFrame)
    }
    context.requestRender()
  }
  const play = () => {
    const generation = ++playGeneration
    playRequested = true
    mesh.userData.mediaError = ''
    void video.play().then(() => {
      if (!disposed && generation === playGeneration) status()
    }).catch((error: unknown) => {
      if (disposed || !playRequested || generation !== playGeneration) return
      playRequested = false
      mesh.userData.mediaState = 'error'
      mesh.userData.mediaError = error instanceof Error ? error.message : String(error)
      context.reportProblem(PLAYBACK_ERROR)
      context.requestRender()
    })
  }
  const events = ['loadeddata', 'play', 'pause', 'ended', 'error', 'seeked', 'timeupdate']
  events.forEach(event => video.addEventListener(event, status))
  video.src = src
  mesh.userData.mediaState = 'paused'
  if (behavior.config.autoplay === true) play()
  return {
    get label() { return mesh.userData.mediaError ? PLAYBACK_ERROR : label },
    interact() {
      if (video.error) {
        context.reportProblem(PLAYBACK_ERROR)
        return
      }
      if (playRequested || !video.paused) {
        playRequested = false
        playGeneration++
        video.pause()
      } else play()
    },
    tick: () => !disposed && !hasFrameCallback && !video.paused && !video.ended,
    dispose() {
      disposed = true
      playRequested = false
      playGeneration++
      if (frameId !== null) video.cancelVideoFrameCallback(frameId)
      events.forEach(event => video.removeEventListener(event, status))
      video.pause()
      video.removeAttribute('src')
      video.load()
      texture.dispose()
    },
  }
}

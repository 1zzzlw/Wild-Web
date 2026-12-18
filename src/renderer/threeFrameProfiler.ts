import type { WebGLRenderer } from 'three'

const FRAME_WINDOW = 240

interface FrameWork {
  waterCaptures: number
  mirrorCaptures: number
  shadowRefreshed: boolean
}

/** 复用 renderer.info，只保存最近实际绘制帧之间的间隔。 */
export function createThreeFrameProfiler() {
  const intervals = new Float64Array(FRAME_WINDOW)
  let next = 0
  let count = 0
  let previous: number | undefined
  let renderedFrames = 0
  let waterCaptures = 0
  let mirrorCaptures = 0
  let shadowRefreshFrames = 0

  function pause() { previous = undefined }

  function record(timestamp: number, continuous: boolean, work?: FrameWork) {
    if (continuous && previous !== undefined && timestamp > previous) {
      intervals[next] = timestamp - previous
      next = (next + 1) % FRAME_WINDOW
      count = Math.min(count + 1, FRAME_WINDOW)
    }
    previous = timestamp
    renderedFrames++
    if (work) {
      waterCaptures += work.waterCaptures
      mirrorCaptures += work.mirrorCaptures
      if (work.shadowRefreshed) shadowRefreshFrames++
    }
  }

  function snapshot(renderer: WebGLRenderer, targetPixelRatio: number) {
    const sorted = intervals.slice(0, count).sort()
    const pixelRatio = renderer.getPixelRatio()
    return {
      sampleCount: count,
      frameP95Ms: count ? sorted[Math.ceil(count * 0.95) - 1]! : null,
      minFps: count ? 1000 / sorted[count - 1]! : null,
      fpsP95: count ? 1000 / sorted[count - Math.ceil(count * 0.95)]! : null,
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      shaderPrograms: renderer.info.programs?.length ?? null,
      pixelRatio,
      resolutionScale: pixelRatio / targetPixelRatio,
      renderedFrames,
      waterCaptures,
      mirrorCaptures,
      shadowRefreshFrames,
    }
  }

  return { record, pause, snapshot }
}

export type ThreeFrameProfile = ReturnType<ReturnType<typeof createThreeFrameProfiler>['snapshot']>

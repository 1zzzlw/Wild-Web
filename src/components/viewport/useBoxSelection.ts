import { computed, onDeactivated, onUnmounted, shallowRef } from 'vue'

type Drag = { target: Element; pointerId: number; x: number; y: number; rect: DOMRect }

export function containsBox(outer: DOMRectReadOnly, inner: DOMRectReadOnly): boolean {
  return inner.left >= outer.left && inner.right <= outer.right
    && inner.top >= outer.top && inner.bottom <= outer.bottom
}

/** 两个视口共用屏幕坐标、指针捕获和取消行为。 */
export function useBoxSelection(select: (rect: DOMRect) => void) {
  const drag = shallowRef<Drag>()
  const active = computed(() => !!drag.value)
  const style = computed(() => {
    const current = drag.value
    if (!current || (current.rect.width < 4 && current.rect.height < 4)) return undefined
    const viewport = current.target.getBoundingClientRect()
    const { left, top, width, height } = current.rect
    return {
      left: `${left - viewport.left}px`, top: `${top - viewport.top}px`,
      width: `${width}px`, height: `${height}px`,
    }
  })

  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopImmediatePropagation()
    cancel()
  }

  function cancel(event?: PointerEvent): boolean {
    const current = drag.value
    if (!current || (event && event.pointerId !== current.pointerId)) return false
    drag.value = undefined
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', finish, true)
    window.removeEventListener('pointercancel', cancelPointer, true)
    window.removeEventListener('keydown', escape, true)
    window.removeEventListener('blur', cancelOnBlur)
    if (current.target.hasPointerCapture(current.pointerId)) current.target.releasePointerCapture(current.pointerId)
    return true
  }

  function cancelOnBlur() { cancel() }

  function cancelPointer(event: PointerEvent) {
    if (cancel(event)) event.stopImmediatePropagation()
  }

  function start(event: PointerEvent): boolean {
    const target = event.currentTarget
    if (!event.altKey || event.button !== 0 || !(target instanceof Element)) return false
    event.preventDefault()
    event.stopImmediatePropagation()
    if (drag.value) return true
    const { clientX: x, clientY: y, pointerId } = event
    drag.value = { target, pointerId, x, y, rect: new DOMRect(x, y) }
    target.setPointerCapture(pointerId)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', cancelPointer, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancelOnBlur)
    return true
  }

  function move(event: PointerEvent): boolean {
    const current = drag.value
    if (!current || event.pointerId !== current.pointerId) return false
    event.stopImmediatePropagation()
    const viewport = current.target.getBoundingClientRect()
    const x = Math.min(viewport.right, Math.max(viewport.left, event.clientX))
    const y = Math.min(viewport.bottom, Math.max(viewport.top, event.clientY))
    drag.value = {
      ...current, rect: new DOMRect(Math.min(current.x, x), Math.min(current.y, y),
        Math.abs(current.x - x), Math.abs(current.y - y))
    }
    return true
  }

  function finish(event: PointerEvent) {
    if (event.button !== 0 || !move(event)) return
    const rect = drag.value!.rect
    cancel()
    if (rect.width >= 4 && rect.height >= 4) select(rect)
  }

  function blockWheel(event: WheelEvent) {
    if (!active.value) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  onDeactivated(() => cancel())
  onUnmounted(() => cancel())
  return { active, style, start, cancel, blockWheel }
}

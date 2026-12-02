/** Content-sized model collapse for the composer's two control groups. */

/**
 * Collapse the model text only when the expanded controls cannot share a line.
 * The model seat consumes the row's inherited display variables; wrapping remains
 * available when even the icon cannot fit. Mutations and font loads are measured
 * synchronously; a size notification is measured in the next animation frame, because
 * the toggle resizes the observed row and the browser reports a loop when that happens
 * inside the notification.
 * @param row - Composer control row with its leading and trailing groups.
 * @returns Disconnect the layout observers and font listener.
 */
export function observeControlRow(row: HTMLElement): () => void {
  const measure = (): void => {
    // Always measure expanded demand, including text changed while collapsed.
    row.removeAttribute('data-model-compact')
    const style = getComputedStyle(row)
    const available = row.getBoundingClientRect().width
      - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const widths = Array.from(row.children, child => child.getBoundingClientRect().width)
      .filter(width => width > 0)
    const needed = widths.reduce((sum, width) => sum + width, 0)
      + Math.max(0, widths.length - 1) * parseFloat(style.columnGap)
    row.toggleAttribute('data-model-compact', needed > available)
  }
  const interactiveSelector = '[data-dragging], [data-width-dragging], [data-window-resizing], [data-sidebar-slide], [data-rightbar-slide]'
  let frame: number | undefined
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  let deferred = false
  const scheduleMeasure = (): void => {
    frame ??= requestAnimationFrame(() => {
      frame = undefined
      measure()
    })
  }
  const flushDeferred = (): void => {
    if (settleTimer !== undefined) { clearTimeout(settleTimer); settleTimer = undefined }
    if (!deferred) return
    if (row.closest(interactiveSelector) !== null) {
      settleTimer = setTimeout(flushDeferred, 80)
      return
    }
    deferred = false
    scheduleMeasure()
  }
  const resize = new ResizeObserver(() => {
    if (row.closest(interactiveSelector) !== null) {
      deferred = true
      if (settleTimer !== undefined) clearTimeout(settleTimer)
      settleTimer = setTimeout(flushDeferred, 80)
      return
    }
    deferred = false
    if (settleTimer !== undefined) { clearTimeout(settleTimer); settleTimer = undefined }
    scheduleMeasure()
  })
  const onPointerRelease = (): void => {
    if (deferred) requestAnimationFrame(flushDeferred)
  }
  window.addEventListener('pointerup', onPointerRelease, { passive: true, capture: true })
  window.addEventListener('pointercancel', onPointerRelease, { passive: true, capture: true })
  resize.observe(row)
  for (const child of row.children) resize.observe(child)
  const mutation = new MutationObserver(measure)
  mutation.observe(row, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ['hidden'],
  })
  const fonts = document.fonts
  fonts.addEventListener('loadingdone', measure)
  measure()
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (settleTimer !== undefined) clearTimeout(settleTimer)
    window.removeEventListener('pointerup', onPointerRelease, true)
    window.removeEventListener('pointercancel', onPointerRelease, true)
    resize.disconnect()
    mutation.disconnect()
    fonts.removeEventListener('loadingdone', measure)
  }
}

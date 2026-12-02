// @vitest-environment jsdom
/** Verification of the bottom-right FPS counter DOM updates, tiering, and visibility pause. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { FpsCounter } from '../src/client/FpsCounter.tsx'

describe('FpsCounter', () => {
  let frames: Map<number, FrameRequestCallback>
  let nextId: number
  let origClientHeight: PropertyDescriptor | undefined
  let origHidden: PropertyDescriptor | undefined

  const setClientHeight = (height: number): void => {
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height })
  }

  const setHidden = (hidden: boolean): void => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  }

  const stepFrame = (timestamp: number): void => {
    for (const [id, cb] of [...frames]) {
      frames.delete(id)
      cb(timestamp)
    }
  }

  beforeEach(() => {
    frames = new Map()
    nextId = 1
    origClientHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight')
    origHidden = Object.getOwnPropertyDescriptor(document, 'hidden')
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextId++
      frames.set(id, cb)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
    setHidden(false)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    if (origClientHeight === undefined) Reflect.deleteProperty(document.documentElement, 'clientHeight')
    else Object.defineProperty(document.documentElement, 'clientHeight', origClientHeight)
    if (origHidden === undefined) Reflect.deleteProperty(document, 'hidden')
    else Object.defineProperty(document, 'hidden', origHidden)
  })

  it('stays unmounted when the document has zero layout height', () => {
    setClientHeight(0)
    const { container } = render(<FpsCounter />)
    expect(container.querySelector('[data-fps-counter]')).toBeNull()
    expect(frames.size).toBe(0)
  })

  it('reports rolling FPS, peak frame time, and quality tier directly to DOM', () => {
    setClientHeight(900)
    const { container } = render(<FpsCounter />)
    const badge = container.querySelector<HTMLElement>('[data-fps-counter]')
    expect(badge).not.toBeNull()

    // 1000ms start, 30 frames @ ~8.33ms (120 FPS) over 250ms -> good
    stepFrame(1000)
    for (let i = 1; i <= 30; i++) stepFrame(1000 + i * (250 / 30))
    expect(badge?.textContent).toBe('120 FPS · 8.3ms')
    expect(badge?.dataset.fpsTier).toBe('good')

    // Slow window: 5 frames @ 60ms over 300ms -> ~17 FPS, peak 60.0ms -> low
    for (let i = 1; i <= 5; i++) stepFrame(1250 + i * 60)
    expect(badge?.textContent).toBe('17 FPS · 60.0ms')
    expect(badge?.dataset.fpsTier).toBe('low')
  })

  it('pauses when hidden and resets the timing window on resume', () => {
    setClientHeight(900)
    const { container } = render(<FpsCounter />)
    const badge = container.querySelector<HTMLElement>('[data-fps-counter]')
    stepFrame(1000)
    expect(frames.size).toBe(1)

    setHidden(true)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(frames.size).toBe(0)

    // Resume 10 seconds later; first frame after resume must not record a 10s spike.
    setHidden(false)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(frames.size).toBe(1)
    stepFrame(11_000)
    for (let i = 1; i <= 15; i++) stepFrame(11_000 + i * (250 / 15))
    expect(badge?.textContent).toBe('60 FPS · 16.7ms')
    expect(badge?.dataset.fpsTier).toBe('good')
  })
})

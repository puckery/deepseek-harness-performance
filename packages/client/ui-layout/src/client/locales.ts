/** Locale-owned formatting helpers for the frame-rate diagnostic badge. */

/** Placeholder label shown before the first frame-rate sample settles. */
export const FPS_IDLE_LABEL = '-- FPS'

/**
 * Format one rolling frame-rate and worst-frame-time diagnostic reading.
 * @param fps - Rounded frames per second over the sampling window.
 * @param peakMs - Longest inter-frame interval in milliseconds.
 * @returns Formatted badge label.
 */
export function formatFpsReading(fps: number, peakMs: number): string {
  return `${String(fps)} FPS · ${peakMs.toFixed(1)}ms`
}

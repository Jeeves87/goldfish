import { type BrowserWindow } from 'electron'
import * as db from './db'

/**
 * Whole-interface scale: Chromium page zoom on the window, saved between runs.
 * Ctrl +/−/0 and Ctrl+wheel change it.
 */

const KEY = 'ui_zoom'
const DEFAULT = 1
export const ZOOM_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.5, 1.75, 2, 2.25, 2.5] as const
const MIN = ZOOM_STEPS[0]
const MAX = ZOOM_STEPS[ZOOM_STEPS.length - 1]

let current = 1
const listeners = new Set<(z: number) => void>()

const clamp = (z: number): number => Math.min(MAX, Math.max(MIN, Math.round(z * 100) / 100))

/** The zoom saved from last time, or the default. Safe to call before any window exists. */
export function savedUiZoom(): number {
  const n = Number(db.getSetting(KEY))
  return Number.isFinite(n) && n > 0 ? clamp(n) : DEFAULT
}

/** Run `cb` after every zoom change. Returns an unsubscribe. */
export function onUiZoom(cb: (z: number) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

function apply(win: BrowserWindow, z: number): void {
  if (win.isDestroyed()) return
  current = z
  win.webContents.setZoomFactor(z)
  for (const cb of listeners) cb(z)
}

export function setUiZoom(win: BrowserWindow, z: number): number {
  const next = clamp(z)
  db.setSetting(KEY, String(next))
  apply(win, next)
  return next
}

/** One notch in or out along ZOOM_STEPS, from wherever we are now. */
export function stepUiZoom(win: BrowserWindow, dir: 1 | -1): number {
  const next =
    dir > 0
      ? ZOOM_STEPS.find((s) => s > current + 0.001) ?? MAX
      : [...ZOOM_STEPS].reverse().find((s) => s < current - 0.001) ?? MIN
  return setUiZoom(win, next)
}

/**
 * Wire zoom into the main window: restore the saved level, the standard
 * Ctrl +/−/0 shortcuts and Ctrl+wheel, and the renderer's IPC.
 */
export function installUiZoom(win: BrowserWindow): void {
  current = savedUiZoom()
  const wc = win.webContents

  // Chromium keeps zoom per-origin and a reload can drop it, so re-assert the
  // saved level on every load rather than only once at startup.
  wc.on('did-finish-load', () => apply(win, current))

  // Intercepted here, not in the renderer, so they work whatever has focus in
  // the Goldfish chrome. preventDefault also stops Electron's default-menu zoom
  // roles, which would change the zoom behind our back (overlays un-scaled).
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt) return
    const k = input.key
    const code = input.code
    if (k === '=' || k === '+' || code === 'NumpadAdd') {
      e.preventDefault()
      stepUiZoom(win, 1)
    } else if (k === '-' || k === '_' || code === 'NumpadSubtract') {
      e.preventDefault()
      stepUiZoom(win, -1)
    } else if (k === '0' || code === 'Numpad0') {
      e.preventDefault()
      setUiZoom(win, 1)
    }
  })

  // Ctrl+wheel. Electron reports the gesture but applies nothing by itself.
  wc.on('zoom-changed', (_e, direction) => stepUiZoom(win, direction === 'in' ? 1 : -1))

}

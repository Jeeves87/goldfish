/**
 * A price window: one bar, two knobs. Drag the left knob up to drop the cheap
 * cards, the right one down to drop the expensive ones.
 *
 * The bar is stepped, not linear. A collection is mostly cards under a few
 * dollars with a handful worth hundreds, so a linear bar would spend its whole
 * length on a range holding three cards. Each step is a price people actually
 * think in ($1, $5, $20…), and the last step is "no upper limit".
 */
import { useMemo } from 'react';

const STEPS = [0, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 250, 500, 1000]

export interface PriceWindow { min: number; max: number | null }
export const ANY_PRICE: PriceWindow = { min: 0, max: null }
export const isAnyPrice = (w: PriceWindow): boolean => w.min <= 0 && w.max == null

/** Whether a per-card price sits inside the window. Unpriced cards count as $0. */
export function inPriceWindow(price: number | null | undefined, w: PriceWindow): boolean {
  const p = price ?? 0
  return p >= w.min && (w.max == null || p <= w.max)
}

const label = (n: number): string => (n < 1 && n > 0 ? `${Math.round(n * 100)}¢` : `$${n.toLocaleString()}`)

const CSS = `
.atlis-range { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; background: none; pointer-events: none; -webkit-appearance: none; appearance: none; }
.atlis-range::-webkit-slider-runnable-track { background: none; height: 100%; }
.atlis-range::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; pointer-events: auto; cursor: grab; width: 14px; height: 14px; margin-top: 3px;
  border-radius: 999px; background: #c4b5fd; border: 2px solid #16161d; box-shadow: 0 0 0 1px rgba(167,139,250,0.7), 0 1px 3px rgba(0,0,0,0.6); }
.atlis-range:active::-webkit-slider-thumb { cursor: grabbing; background: #ede9fe; }
.atlis-range:focus-visible { outline: none; }
.atlis-range:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 2px #a78bfa; }
`

export default function PriceRange({ value, onChange, ceiling }: {
  value: PriceWindow
  onChange: (w: PriceWindow) => void
  /** The dearest card in view: steps above it are left off the bar. */
  ceiling: number
}): React.JSX.Element {
  // Stops up to the first one that covers the dearest card; the final position means "no limit".
  const stops = useMemo(() => {
    const top = STEPS.findIndex((s) => s >= ceiling)
    return STEPS.slice(0, top < 0 ? STEPS.length : Math.max(3, top + 1))
  }, [ceiling])
  const last = stops.length - 1
  const nearest = (n: number): number => {
    let best = 0
    for (let i = 0; i < stops.length; i++) if (stops[i] <= n) best = i
    return best
  }
  const lo = Math.min(nearest(value.min), last - 1)
  const hi = value.max == null ? last : Math.max(lo + 1, Math.min(last, stops.findIndex((s) => s >= (value.max as number)) < 0 ? last : stops.findIndex((s) => s >= (value.max as number))))

  const set = (l: number, h: number): void => onChange({ min: stops[l], max: h >= last ? null : stops[h] })
  const text = isAnyPrice(value) ? 'Any price'
    : value.max == null ? `${label(stops[lo])} and up`
      : lo === 0 ? `Up to ${label(stops[hi])}`
        : `${label(stops[lo])} – ${label(stops[hi])}`

  return (
    <div className="flex items-center gap-2" title="Per-card price. Drag the left knob to hide cheap cards, the right knob to hide expensive ones.">
      <style>{CSS}</style>
      <span className="text-[11px] text-white/40">Price</span>
      <div className="relative h-5 w-44">
        <div className="absolute inset-x-[7px] top-1/2 h-1 -translate-y-1/2 rounded-full bg-white/10">
          <div className="absolute inset-y-0 rounded-full bg-violet-400/70"
            style={{ left: `${(lo / last) * 100}%`, right: `${100 - (hi / last) * 100}%` }} />
        </div>
        <input type="range" className="atlis-range" aria-label="Lowest price shown" min={0} max={last} step={1} value={lo}
          // Whichever knob was pushed against the other stays on top, so it can be pulled back.
          style={{ zIndex: lo >= last - 1 ? 2 : 1 }}
          onChange={(e) => set(Math.min(Number(e.target.value), hi - 1), hi)} />
        <input type="range" className="atlis-range" aria-label="Highest price shown" min={0} max={last} step={1} value={hi}
          style={{ zIndex: 1 }}
          onChange={(e) => set(lo, Math.max(Number(e.target.value), lo + 1))} />
      </div>
      <span className={`w-24 text-[11px] tabular-nums ${isAnyPrice(value) ? 'text-white/40' : 'text-violet-200'}`}>{text}</span>
    </div>
  )
}

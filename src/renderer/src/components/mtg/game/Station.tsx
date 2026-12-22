/**
 * Station, without the 48 clicks.
 *
 * Station (Spacecraft, Edge of Eternities / Star Trek): "Tap another creature
 * you control: put charge counters equal to its power on this. Station only as
 * a sorcery." One creature per activation, and sorcery speed means each one
 * must resolve before the next — so filling a STATION 16+ ship with 1/1s is 16
 * rounds of click ship → click creature → resolve. The rules really do want 16
 * activations; they don't want 48 clicks.
 *
 * When Forge asks which creature to tap for a Station, Goldfish offers to keep
 * going until the ship's top threshold: it picks your untapped creatures,
 * weakest first (your big attackers stay up), and runs the same three steps
 * itself — exactly what you'd click, through the same commands, so Forge still
 * checks every one. It stops at the threshold, when the creatures run out, or
 * the moment anything else happens: a question for you, something on the stack
 * that isn't ours, or no progress.
 */
import { useCallback,useEffect,useRef,useState } from 'react';
import { Rocket,Square } from 'lucide-react';
import type { GameCard,GameRequest,GameState } from '../../../types';

type Step = 'tap' | 'resolve' | 'activate'
interface Run { source: number; queue: number[]; step: Step; done: number; target: number; at: number }

const TAP_PROMPT = /to tap \(1 left\)/i
const STALL_MS = 10_000

/** The highest "STATION N+" on the card: the threshold worth stationing to. */
export function stationTarget(c: GameCard | undefined): number | null {
  if (!c?.text || !/\bStation\b/i.test(c.text)) return null
  const tiers = [...c.text.matchAll(/STATION\s+(\d+)\+/gi)].map((m) => Number(m[1]))
  return tiers.length ? Math.max(...tiers) : null
}

const charge = (c: GameCard | undefined): number => c?.counters?.CHARGE ?? 0
const hasPriority = (s: GameState): boolean => /^Priority: You/m.test(s.prompt.message || '') && s.prompt.okEnabled

/** Creatures Forge will take for the tap, weakest first, enough to reach the target. */
function plan(s: GameState, source: number, need: number): number[] {
  const pool = Object.values(s.cards)
    .filter((c) => c.selectable && c.id !== source && c.controller === s.you && (c.power ?? 0) > 0)
    .sort((a, b) => (a.power ?? 0) - (b.power ?? 0) || a.id - b.id)
  const out: number[] = []
  let sum = 0
  for (const c of pool) {
    if (sum >= need) break
    out.push(c.id)
    sum += c.power ?? 0
  }
  return out
}

export interface StationOffer { source: number; name: string; have: number; target: number; taps: number; power: number }

export function useStation(
  state: GameState | null,
  requests: GameRequest[],
  send: (cmd: string, extra?: Record<string, unknown>) => void,
  toast: (text: string, tone?: 'info' | 'error' | 'rule') => void
): { offer: StationOffer | null; run: Run | null; start: () => void; stop: (why?: string) => void } {
  const [run, setRun] = useState<Run | null>(null)
  const runRef = useRef<Run | null>(null)
  runRef.current = run

  const stop = useCallback((why?: string) => {
    const r = runRef.current
    if (!r) return
    setRun(null)
    if (why) toast(`Station stopped after ${r.done} — ${why}.`, 'info')
  }, [toast])

  // The offer: Forge is asking which creature to tap for a Station of ours.
  let offer: StationOffer | null = null
  if (!run && state && state.prompt.card != null && TAP_PROMPT.test(state.prompt.message || '')) {
    const src = state.cards[String(state.prompt.card)]
    const target = stationTarget(src)
    if (src && target != null && src.controller === state.you && charge(src) < target) {
      const ids = plan(state, src.id, target - charge(src))
      const power = ids.reduce((a, id) => a + (state.cards[String(id)]?.power ?? 0), 0)
      if (ids.length > 1) offer = { source: src.id, name: (src.name ?? 'it').split(',')[0], have: charge(src), target, taps: ids.length, power }
    }
  }

  const start = useCallback(() => {
    if (!state || !offer) return
    const queue = plan(state, offer.source, offer.target - offer.have)
    setRun({ source: offer.source, queue, step: 'tap', done: 0, target: offer.target, at: Date.now() })
  }, [state, offer])

  // Drive one step per snapshot. Each step waits for a state the previous one
  // can't produce (prompt → stack has ours → stack empty), so nothing is sent twice.
  useEffect(() => {
    const r = runRef.current
    if (!r || !state) return
    if (requests.length) return stop('Forge is asking you something')
    if (Date.now() - r.at > STALL_MS) return stop('it stopped making progress')
    const src = state.cards[String(r.source)]
    if (!src || src.zone !== 'Battlefield') return stop(`${src?.name ?? 'the ship'} left the battlefield`)
    const msg = state.prompt.message || ''
    const tapPrompt = state.prompt.card === r.source && TAP_PROMPT.test(msg)
    const foreign = state.stack.some((x) => x.source !== r.source || x.controller !== state.you)

    if (r.step === 'tap' && tapPrompt) {
      const queue = r.queue.filter((id) => state.cards[String(id)]?.selectable)
      const next = queue.shift()
      if (next == null) { send('cancel'); return stop('no untapped creatures left') }
      send('card', { id: next })
      setRun({ ...r, queue, step: 'resolve', at: Date.now() })
      return
    }
    if (r.step === 'resolve' && hasPriority(state) && state.stack.length) {
      if (foreign) return stop('something else is on the stack')
      send('ok')
      setRun({ ...r, step: 'activate', done: r.done + 1, at: Date.now() })
      return
    }
    if (r.step === 'activate' && hasPriority(state)) {
      if (state.stack.length) return foreign ? stop('the opponent responded') : undefined
      if (charge(src) >= r.target) { setRun(null); toast(`${(src.name ?? 'Ship').split(',')[0]} is stationed: ${charge(src)} charge.`, 'info'); return }
      // (No card is "selectable" between activations — that flag lives only while the tap prompt is up.)
      const left = r.queue.filter((id) => { const c = state.cards[String(id)]; return c && c.zone === 'Battlefield' && !c.tapped })
      if (!left.length) return stop('no untapped creatures left')
      send('card', { id: r.source })
      setRun({ ...r, step: 'tap', at: Date.now() })
    }
  }, [state, requests, send, stop, toast])

  // A snapshot may never come if Forge goes quiet; don't leave the run hanging.
  useEffect(() => {
    if (!run) return
    const t = setTimeout(() => stop('it stopped making progress'), STALL_MS + 500)
    return () => clearTimeout(t)
  }, [run, stop])

  return { offer, run, start, stop }
}

export function StationBar({ offer, run, have, onStart, onStop }: {
  offer: StationOffer | null
  run: Run | null
  have: number
  onStart: () => void
  onStop: () => void
}): React.JSX.Element | null {
  if (run) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-sky-400/40 bg-[#14202e]/95 px-3 py-1.5 text-[12px] text-sky-100 shadow-lg">
        <Rocket className="h-3.5 w-3.5 animate-pulse text-sky-300" />
        Stationing… {have}/{run.target} charge · {run.done} tapped
        <button onClick={onStop} className="ml-1 flex items-center gap-1 rounded border border-white/15 px-1.5 py-0.5 text-white/70 hover:bg-white/10">
          <Square className="h-3 w-3" /> Stop
        </button>
      </div>
    )
  }
  if (!offer) return null
  return (
    <button onClick={onStart}
      title="Taps your weakest untapped creatures one activation at a time — the same clicks you'd make — until the threshold. Stops if anything else happens."
      className="flex items-center gap-2 rounded-lg border border-sky-400/50 bg-sky-500/20 px-3 py-1.5 text-[12px] text-sky-50 shadow-lg hover:bg-sky-500/30">
      <Rocket className="h-3.5 w-3.5 text-sky-300" />
      Station {offer.name} to {offer.target} — tap {offer.taps} creatures (+{offer.power}, have {offer.have})
    </button>
  )
}

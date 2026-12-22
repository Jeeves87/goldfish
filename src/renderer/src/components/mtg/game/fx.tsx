/**
 * Motion for the table, so a card is never just "suddenly somewhere else".
 *
 * Each snapshot is compared with the last one, card by card:
 *  - arrived on the battlefield  → the card itself plays "enter"
 *  - arrived in your hand        → the card itself plays "draw"
 *  - left the battlefield / your hand → a GHOST is left at the card's last
 *    on-screen position and plays what happened (died, destroyed, exiled,
 *    bounced, discarded), labelled, then fades.
 *
 *  - went from the library straight to a graveyard or exile (mill, "exile
 *    the top card") → a MILL: the card lifts off the library, flips face up
 *    so you can see what it was, then gets pulled into the zone.
 *
 * Positions come from the DOM ([data-cid]) measured after every render, so a
 * ghost appears exactly where the card was the frame before it vanished.
 */
import { createContext,useContext,useEffect,useLayoutEffect,useRef,useState,type RefObject } from 'react'
import type { GameCard,GameState } from '../../../types'
import { backUrl,useCardBack } from './tableLook'

export type CardFx = 'enter' | 'draw'
export type GhostKind = 'died' | 'destroyed' | 'exiled' | 'bounced' | 'tucked' | 'discarded' | 'gone'

export interface Ghost {
  key: string
  card: GameCard
  rect: { x: number; y: number; w: number; h: number }
  kind: GhostKind
}

type Rect = { x: number; y: number; w: number; h: number }

/** One card going library → graveyard / exile, with where it flies from and to (table coordinates). */
export interface Mill {
  key: string
  card: GameCard
  to: 'graveyard' | 'exile'
  from: Rect
  dest: Rect
  /** ms after the batch starts, so a mill of five comes off one by one. */
  delay: number
  /** Its spot in the batch: the revealed cards fan out side by side. */
  index: number
  count: number
  /** The table's size, to keep the reveal on screen and pull it toward the middle. */
  stage: { w: number; h: number }
  /** Where it came from — the label says so ("Exiled from graveyard"). */
  source: 'library' | 'graveyard' | 'hand'
}

/** Most cards a single mill animates; a Glimpse the Unthinkable shows the first dozen and the rest just land. */
const MILL_SHOWN = 12
const MILL_MS = 2100

const FxContext = createContext<Map<number, CardFx>>(new Map())
export const FxProvider = FxContext.Provider
export const useCardFx = (id: number): CardFx | undefined => useContext(FxContext).get(id)

const LABEL: Record<GhostKind, string> = {
  died: 'Died', destroyed: 'Destroyed', exiled: 'Exiled', bounced: 'Returned to hand',
  tucked: 'Put into library', discarded: 'Discarded', gone: 'Ceased to exist'
}

/** Which zone each card is in, from the players' zone lists (library isn't listed). */
function zonesOf(s: GameState): Map<number, string> {
  const m = new Map<number, string>()
  for (const p of s.players) {
    for (const [z, ids] of Object.entries(p.zones)) for (const id of ids) m.set(id, `${z}:${p.id}`)
  }
  return m
}

export function useZoneFx(state: GameState | null, root: RefObject<HTMLDivElement | null>): { fx: Map<number, CardFx>; ghosts: Ghost[]; mills: Mill[] } {
  const prevZones = useRef<Map<number, string> | null>(null)
  const prevCards = useRef<Record<string, GameCard>>({})
  const prevLibrary = useRef(new Map<number, number>())
  const prevStack = useRef(new Set<number>())
  const rects = useRef(new Map<number, Ghost['rect']>())
  const [fx, setFx] = useState(new Map<number, CardFx>())
  const [ghosts, setGhosts] = useState<Ghost[]>([])
  const [mills, setMills] = useState<Mill[]>([])

  useLayoutEffect(() => {
    if (!state) return
    const now = zonesOf(state)
    const before = prevZones.current
    if (before) {
      const nextFx = new Map<number, CardFx>()
      const newGhosts: Ghost[] = []
      const zone = (z?: string): string => (z ? z.split(':')[0] : 'library')
      for (const [id, z] of now) {
        const was = before.get(id)
        if (zone(z) === 'battlefield' && zone(was) !== 'battlefield') nextFx.set(id, 'enter')
        else if (zone(z) === 'hand' && zone(was) !== 'hand' && z.endsWith(`:${state.you}`)) nextFx.set(id, 'draw')
      }
      for (const [id, was] of before) {
        const z = now.get(id)
        const from = zone(was)
        const to = z ? zone(z) : null
        const rect = rects.current.get(id)
        const card = prevCards.current[String(id)] ?? state.cards[String(id)]
        if (!rect || !card || card.hidden) continue
        let kind: GhostKind | null = null
        if (from === 'battlefield' && to !== 'battlefield') {
          kind = to === 'graveyard' ? (card.creature ? 'died' : 'destroyed')
            : to === 'exile' ? 'exiled'
            : to === 'hand' ? 'bounced'
            : to === null ? (card.token ? 'gone' : 'tucked')
            : null
        } else if (from === 'hand' && to === 'graveyard' && was.endsWith(`:${state.you}`)) {
          kind = 'discarded'
        }
        if (kind) newGhosts.push({ key: `${id}-${Date.now()}`, card: { ...card, highlighted: false, selectable: false, playable: false }, rect, kind })
      }
      if (nextFx.size) {
        setFx(nextFx)
        setTimeout(() => setFx((m) => (m === nextFx ? new Map() : m)), 900)
      }
      if (newGhosts.length) {
        setGhosts((g) => [...g, ...newGhosts])
        setTimeout(() => setGhosts((g) => g.filter((x) => !newGhosts.includes(x))), 1400)
      }

      // Reveals — a card you never got to see go, shown on its way:
      //  - library → graveyard / exile (mill, "exile the top card"): it wasn't in
      //    any listed zone, wasn't a spell on the stack, and its owner's library
      //    shrank by at least that many;
      //  - graveyard → exile (Bojuka Bog, Rest in Peace, escape costs);
      //  - hand → exile (Thoughtseize-alikes that exile, Gonti, foretell).
      // Leaving the battlefield already has its ghost.
      const host = root.current
      if (host) {
        const base = host.getBoundingClientRect()
        const at = (sel: string): Rect | null => {
          const el = host.querySelector<HTMLElement>(sel)
          if (!el) return null
          const r = el.getBoundingClientRect()
          return r.width ? { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height } : null
        }
        type Move = { card: GameCard; to: 'graveyard' | 'exile'; source: Mill['source'] }
        const groups = new Map<string, Move[]>()
        for (const [id, z] of now) {
          const [to, owner] = z.split(':')
          if (to !== 'graveyard' && to !== 'exile') continue
          const was = before.get(id)
          const fromZone = was ? was.split(':')[0] : prevStack.current.has(id) ? 'stack' : 'library'
          const source: Mill['source'] | null =
            fromZone === 'library' ? 'library'
              : fromZone === 'graveyard' && to === 'exile' ? 'graveyard'
              : fromZone === 'hand' && to === 'exile' ? 'hand'
              : null
          if (!source) continue
          const card = state.cards[String(id)]
          if (!card || card.token) continue
          const k = `${owner}:${source}`
          const list = groups.get(k) ?? []
          list.push({ card, to, source })
          groups.set(k, list)
        }
        const batch: Mill[] = []
        for (const [k, list] of groups) {
          const owner = Number(k.split(':')[0])
          const source = list[0].source
          const p = state.players.find((x) => x.id === owner)
          if (!p) continue
          let limit = MILL_SHOWN
          if (source === 'library') {
            const drop = (prevLibrary.current.get(owner) ?? 0) - p.library
            if (drop <= 0) continue
            limit = Math.min(drop, MILL_SHOWN)
          }
          const fallback = at(`[data-pid="${owner}"]`)
          const zoneFrom = source === 'library'
            ? at(`[data-lib="${owner}"]`) ?? at(`[data-lib-count="${owner}"]`) ?? fallback
            : source === 'graveyard' ? at(`[data-zone="graveyard:${owner}"]`) ?? fallback
            : fallback
          const shown = list.slice(0, limit)
          const step = shown.length > 6 ? 150 : 260
          shown.forEach(({ card, to }, i) => {
            // A card from your hand flies from where it sat in the fan.
            const from = (source === 'hand' ? rects.current.get(card.id) : null) ?? zoneFrom
            if (!from) return
            const dest = at(`[data-zone="${to}:${owner}"]`) ?? from
            batch.push({
              key: `mill-${card.id}-${Date.now()}`, card: { ...card, tapped: false, highlighted: false, selectable: false, playable: false },
              to, from, dest, delay: i * step, index: i, count: shown.length, stage: { w: base.width, h: base.height }, source
            })
          })
        }
        if (batch.length) {
          setMills((m) => [...m, ...batch])
          const last = Math.max(...batch.map((b) => b.delay)) + MILL_MS + 100
          setTimeout(() => setMills((m) => m.filter((x) => !batch.includes(x))), last)
        }
      }
    }
    prevZones.current = now
    prevCards.current = state.cards
    prevLibrary.current = new Map(state.players.map((p) => [p.id, p.library]))
    prevStack.current = new Set(state.stack.map((x) => x.source).filter((x): x is number => x != null))
    // Measure where every card is now, for the NEXT diff's ghosts.
    const host = root.current
    if (host) {
      const base = host.getBoundingClientRect()
      const m = new Map<number, Ghost['rect']>()
      host.querySelectorAll<HTMLElement>('[data-cid]').forEach((el) => {
        const r = el.getBoundingClientRect()
        m.set(Number(el.dataset.cid), { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height })
      })
      rects.current = m
    }
  }, [state, root])

  return { fx, ghosts, mills }
}

/** Keyframes for cards and ghosts; rendered once by the table. */
export const FX_CSS = `
@keyframes atlis-enter { 0% { transform: translateY(-26px) scale(0.7); opacity: 0; filter: drop-shadow(0 0 0 rgba(251,191,36,0)); }
  60% { transform: translateY(2px) scale(1.06); opacity: 1; filter: drop-shadow(0 0 14px rgba(251,191,36,0.9)); }
  100% { transform: none; filter: drop-shadow(0 0 0 rgba(251,191,36,0)); } }
@keyframes atlis-spotlight { 0% { transform: translateX(60px) scale(0.6) rotate(6deg); opacity: 0; } 100% { transform: none; opacity: 1; } }
@keyframes atlis-beam { to { stroke-dashoffset: -22; } }
@keyframes atlis-draw { 0% { transform: translateY(60px) rotate(-6deg); opacity: 0; } 100% { transform: none; opacity: 1; } }
@keyframes atlis-ghost-die { 0% { transform: none; filter: none; opacity: 1; }
  15% { transform: translateX(-5px); filter: sepia(1) saturate(4) hue-rotate(-40deg) brightness(0.9); }
  30% { transform: translateX(5px); }
  45% { transform: translateX(-3px); filter: sepia(1) saturate(5) hue-rotate(-40deg) brightness(0.7); opacity: 1; }
  100% { transform: translateY(34px) scale(0.75) rotate(-8deg); filter: grayscale(1) brightness(0.3) blur(2px); opacity: 0; } }
@keyframes atlis-ghost-exile { 0% { opacity: 1; filter: none; } 40% { filter: hue-rotate(220deg) saturate(2) brightness(1.3); }
  100% { transform: translateY(-40px) scale(0.85); filter: blur(6px) hue-rotate(260deg) brightness(1.8); opacity: 0; } }
@keyframes atlis-ghost-bounce { 0% { opacity: 1; } 30% { filter: hue-rotate(180deg) brightness(1.3); }
  100% { transform: translateY(160px) scale(0.6); opacity: 0; } }
@keyframes atlis-ghost-fade { 0% { opacity: 1; } 100% { transform: scale(0.8); opacity: 0; filter: blur(3px); } }
@keyframes atlis-ghost-label { 0% { transform: translate(-50%, 0) scale(0.6); opacity: 0; } 15% { transform: translate(-50%, 0) scale(1.1); opacity: 1; }
  75% { opacity: 1; } 100% { transform: translate(-50%, -14px); opacity: 0; } }

/* Foil. Two layers over the card, both moved with transforms only so the
   compositor does the work: a wide rainbow band (::before) that drifts across
   and brightens what is under it the way a foil layer does (color-dodge leaves
   blacks black and lets light areas flare), and a narrow white glare (::after)
   that passes over now and then. --fd staggers cards so they do not pulse in step. */
.atlis-foil { position: absolute; inset: 0; overflow: hidden; pointer-events: none; border-radius: inherit; mix-blend-mode: color-dodge; }
.atlis-foil::before, .atlis-foil::after { content: ''; position: absolute; inset: -75%; will-change: transform; }
.atlis-foil::before { opacity: 0.5;
  background: linear-gradient(115deg, transparent 18%, rgba(255,70,130,0.6) 30%, rgba(255,214,90,0.6) 38%, rgba(90,255,170,0.6) 46%,
    rgba(80,170,255,0.6) 54%, rgba(190,100,255,0.6) 62%, rgba(255,70,130,0.5) 70%, transparent 82%);
  animation: atlis-foil-drift 7s ease-in-out var(--fd, 0s) infinite alternate; }
.atlis-foil::after { opacity: 0.55;
  background: linear-gradient(112deg, transparent 44%, rgba(255,255,255,0.75) 50%, transparent 56%);
  animation: atlis-foil-glare 6.5s ease-in-out var(--fd, 0s) infinite; }
/* Etched: no rainbow, a warm metallic grain that catches a soft gold light. */
.atlis-foil-etched { mix-blend-mode: soft-light; }
.atlis-foil-etched::before { opacity: 0.9;
  background: repeating-linear-gradient(115deg, rgba(255,236,170,0.5) 0 1px, rgba(120,90,30,0.25) 1px 3px),
    linear-gradient(115deg, transparent 25%, rgba(255,226,150,0.75) 48%, rgba(255,255,255,0.5) 52%, transparent 75%); }
.atlis-foil-etched::after { opacity: 0.35; }
/* Surge: the same rainbow broken into tight repeating ripples. */
.atlis-foil-surge::before { opacity: 0.6;
  background: repeating-linear-gradient(115deg, rgba(255,70,130,0.55) 0 5%, rgba(255,214,90,0.55) 5% 10%, rgba(90,255,170,0.55) 10% 15%,
    rgba(80,170,255,0.55) 15% 20%, rgba(190,100,255,0.55) 20% 25%);
  -webkit-mask-image: repeating-radial-gradient(circle at 30% 20%, #000 0 6px, rgba(0,0,0,0.25) 6px 13px);
  mask-image: repeating-radial-gradient(circle at 30% 20%, #000 0 6px, rgba(0,0,0,0.25) 6px 13px); }
.atlis-no-foil .atlis-foil { display: none; }
@keyframes atlis-foil-drift { from { transform: translate3d(-30%, -8%, 0); } to { transform: translate3d(30%, 8%, 0); } }
@keyframes atlis-foil-glare { 0%, 55% { transform: translate3d(-60%, 0, 0); } 85%, 100% { transform: translate3d(60%, 0, 0); } }
@media (prefers-reduced-motion: reduce) { .atlis-foil::before, .atlis-foil::after { animation: none; } .atlis-foil::after { display: none; } }
`

const GHOST_ANIM: Record<GhostKind, string> = {
  died: 'atlis-ghost-die', destroyed: 'atlis-ghost-die', discarded: 'atlis-ghost-die',
  exiled: 'atlis-ghost-exile', bounced: 'atlis-ghost-bounce', tucked: 'atlis-ghost-bounce', gone: 'atlis-ghost-fade'
}
const LABEL_TONE: Record<GhostKind, string> = {
  died: 'bg-red-600', destroyed: 'bg-red-600', discarded: 'bg-red-700',
  exiled: 'bg-violet-600', bounced: 'bg-sky-600', tucked: 'bg-sky-700', gone: 'bg-zinc-600'
}

/** The ghost layer: absolutely positioned over the table, pointer-transparent. */
export function GhostLayer({ ghosts, render }: { ghosts: Ghost[]; render: (c: GameCard, w: number) => React.ReactNode }): React.JSX.Element {
  return (
    <div className="pointer-events-none absolute inset-0 z-40">
      {ghosts.map((g) => (
        <div key={g.key} className="absolute" style={{ left: g.rect.x, top: g.rect.y, width: g.rect.w, height: g.rect.h }}>
          <div style={{ animation: `${GHOST_ANIM[g.kind]} 1.3s ease-in forwards` }}>{render(g.card, g.rect.w)}</div>
          <span className={`absolute left-1/2 top-1/3 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold text-white shadow-lg ${LABEL_TONE[g.kind]}`}
            style={{ animation: 'atlis-ghost-label 1.3s ease-out forwards' }}>
            {LABEL[g.kind]}
          </span>
        </div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- mills

/**
 * The mill layer. Each milled card lifts off its library face down, flips
 * up in the air between the library and the zone so you can read it, hangs
 * there a beat, then spins down into the graveyard (or flares violet into
 * exile) — and the zone's button pulses as it lands.
 */
export function MillLayer({ mills, render, lookup }: {
  mills: Mill[]; render: (c: GameCard, w: number) => React.ReactNode
  /** The card as it is now: a face Forge only reveals a snapshot later still flips into view. */
  lookup: (id: number) => GameCard | undefined
}): React.JSX.Element {
  return (
    <div className="pointer-events-none absolute inset-0 z-[55]" style={{ perspective: 900 }}>
      {mills.map((m) => <MillCard key={m.key} m={m} render={render} live={lookup(m.card.id)} />)}
    </div>
  )
}

function MillCard({ m, render, live }: { m: Mill; render: (c: GameCard, w: number) => React.ReactNode; live?: GameCard }): React.JSX.Element {
  const el = useRef<HTMLDivElement>(null)
  const back = useCardBack(m.card.owner)
  const known = (c?: GameCard): c is GameCard => !!c && !c.hidden && !c.faceDown && !!c.name
  // Whatever we know of its face: as it was when it moved, or as it is now.
  const face = known(m.card) ? m.card : known(live) ? { ...live, tapped: false, highlighted: false, selectable: false, playable: false } : null
  const faceUp = !!face
  // Truly face-down (foretell, hideaway) stays a back; anything else flips, and shows its face the moment it's known.
  const flips = !m.card.faceDown
  const w = Math.round(118 * Math.min(2.2, Math.max(1, m.stage.h / 820)))
  const h = Math.round(w * 1.4)
  // Where it hangs to be read: out from the library toward the middle of the table, lifted
  // clear of the HUD, the batch fanned side by side (overlapping once it's a big mill).
  const midX = (m.from.x + m.from.w / 2 + m.dest.x + m.dest.w / 2) / 2
  const midY = (m.from.y + m.from.h / 2 + m.dest.y + m.dest.h / 2) / 2
  const fan = Math.min(w + 10, (m.stage.w * 0.6) / Math.max(1, m.count))
  const cx = midX + (m.stage.w / 2 - midX) * 0.5 + (m.index - (m.count - 1) / 2) * fan
  const cy = midY + (m.stage.h / 2 - midY) * 0.45
  const left = Math.min(Math.max(8, cx - w / 2), m.stage.w - w - 8)
  const top = Math.min(Math.max(8, cy - h / 2), m.stage.h - h - 30)
  const rel = (r: Rect, sc: number): string => `translate(${r.x + r.w / 2 - (left + w / 2)}px, ${r.y + r.h / 2 - (top + h / 2)}px) scale(${sc})`
  const exile = m.to === 'exile'

  useEffect(() => {
    const node = el.current
    if (!node) return undefined
    const startScale = Math.max(0.2, m.from.w / w)
    const anim = node.animate([
      { transform: `${rel(m.from, startScale)} rotateY(${flips ? 180 : 0}deg)`, opacity: 0.9, filter: 'none', offset: 0 },
      { transform: 'translate(0px, 0px) scale(1.08) rotateY(0deg)', opacity: 1, filter: 'drop-shadow(0 10px 18px rgba(0,0,0,0.6))', offset: 0.22, easing: 'ease-out' },
      { transform: 'translate(0px, 0px) scale(1) rotateY(0deg)', opacity: 1, filter: 'drop-shadow(0 8px 14px rgba(0,0,0,0.55))', offset: 0.3 },
      { transform: 'translate(0px, -4px) scale(1) rotateY(0deg)', opacity: 1, filter: exile ? 'drop-shadow(0 0 12px rgba(167,139,250,0.9))' : 'drop-shadow(0 8px 14px rgba(0,0,0,0.55))', offset: 0.66, easing: 'ease-in' },
      exile
        ? { transform: `${rel(m.dest, 0.1)} rotateY(0deg) rotate(0deg)`, opacity: 0, filter: 'blur(5px) hue-rotate(260deg) brightness(2)', offset: 1 }
        : { transform: `${rel(m.dest, 0.06)} rotateY(0deg) rotate(-320deg)`, opacity: 0.15, filter: 'grayscale(0.8) brightness(0.5)', offset: 1 }
    ], { duration: MILL_MS, delay: m.delay, fill: 'both' })
    // The zone takes it in: a pulse on its button as the card arrives.
    const zone = document.querySelector<HTMLElement>(`[data-zone="${m.to}:${m.card.owner}"]`)
    const pulse = zone?.animate([
      { transform: 'scale(1)', boxShadow: '0 0 0 rgba(0,0,0,0)' },
      { transform: 'scale(1.25)', boxShadow: exile ? '0 0 16px 4px rgba(167,139,250,0.85)' : '0 0 16px 4px rgba(148,163,184,0.75)' },
      { transform: 'scale(1)', boxShadow: '0 0 0 rgba(0,0,0,0)' }
    ], { duration: 380, delay: m.delay + MILL_MS * 0.93 })
    return () => { anim.cancel(); pulse?.cancel() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={el} className="absolute" style={{ left, top, width: w, height: h, transformStyle: 'preserve-3d' }}>
      {flips && (
        <div className="absolute inset-0" style={{ backfaceVisibility: 'hidden' }}>
          {face ? render(face, w) : <img src={backUrl(back)} alt="" draggable={false} className="h-full w-full rounded-[6px] object-cover" />}
        </div>
      )}
      <img src={backUrl(back)} alt="" draggable={false} className="absolute inset-0 h-full w-full rounded-[6px] object-cover"
        style={{ backfaceVisibility: 'hidden', transform: flips ? 'rotateY(180deg)' : undefined }} />
      {faceUp && (
        <span className={`absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-bold text-white shadow-lg ${exile ? 'bg-violet-600' : 'bg-zinc-700'}`}
          style={{ backfaceVisibility: 'hidden' }}>
          {exile ? `Exiled from ${m.source}` : m.source === 'library' ? 'Milled' : 'To graveyard'}
        </span>
      )}
    </div>
  )
}

/**
 * One card on the table. Art is the exact printing (Scryfall id resolved by
 * Goldfish); everything else — P/T, counters, damage, tapped, what you may do
 * with it — is Forge's live state, never recomputed here.
 *
 * Highlight language, used consistently across the table:
 *  - emerald ring   you can act on it now (cast / play / activate)
 *  - amber ring     the current prompt wants you to pick it
 *  - orange dashed  it can attack this step
 *  - sky dashed     it can block this step (sky = blocking, like the block arrows)
 *  - sky glow, thick  the attacker you're choosing blockers for
 *  - red ring       targeted or referenced by what's happening
 *  - sky glow       Forge's auto-pay would tap it for the cost you're paying
 */
import { useEffect,useState } from 'react'
import { scryfallImage } from '../../../lib/mtgImages'
import type { GameCard } from '../../../types'
import '@fontsource/cinzel/700.css'
import { useCardFx } from './fx'
import { backUrl,useCardBack } from './tableLook'

export type CardSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl'
export const CARD_W: Record<CardSize, number> = { xs: 46, sm: 66, md: 86, lg: 112, xl: 136 }
const W = CARD_W

/**
 * How a card is drawn. 'card' is the whole printed card (hand, zones, the
 * stack). 'art' is the battlefield look: the top of the real printed card —
 * its own frame, title bar and art box, lifted straight off the scan — with
 * live P/T and status on top. The full card is one hover away in the big
 * preview. Lands, which are mostly art anyway, are the art alone in a
 * frame tinted by the mana they make.
 */
export type CardLook = 'card' | 'art'

/**
 * Where the title + art sit on a Scryfall scan (488×680, same proportions at
 * every size), as fractions: a sliver of the black outer border trimmed off
 * the sides and top, and the cut just under the art box, above the type line.
 */
const SCAN = { ratio: 680 / 488, x: 0.042, top: 0.034, bottom: 0.558 }
const SCAN_W = (w: number): number => w / (1 - 2 * SCAN.x)
export const CARD_RATIO: Record<CardLook, number> = {
  card: 1.4,
  art: Math.round(((SCAN.bottom - SCAN.top) * SCAN.ratio) / (1 - 2 * SCAN.x) * 1000) / 1000
}

/**
 * Lands are art alone, so their shape is the only thing that says tapped or
 * not: they stand upright like a card (taller than wide), and a tapped one
 * lies on its side. Other tiles carry the card's title bar, which turns
 * sideways when tapped, so they keep the wide crop.
 */
export const LAND_RATIO = 1.22
const isLandTile = (c: GameCard): boolean => !!c.land && !c.creature
export function tileRatio(c: GameCard, look: CardLook): number {
  return look === 'art' && isLandTile(c) ? LAND_RATIO : CARD_RATIO[look]
}

/**
 * The art tile's frame, after the printed card's: a bevelled border in the
 * card's colour (gold for three or more, split for two, brown for lands,
 * silver for colourless) and a pale name banner tinted to match.
 * light/dark are the border's two shades; plate is the banner and P/T box.
 */
interface Palette { light: string; dark: string; plate: string; ink: string }
const PAL: Record<string, Palette> = {
  W: { light: '#ece3c0', dark: '#a8996a', plate: '#f7f2e2', ink: '#2b2618' },
  U: { light: '#4f97dd', dark: '#1c4c84', plate: '#dbe8f6', ink: '#0f2440' },
  B: { light: '#6a5b6c', dark: '#211b23', plate: '#ddd5da', ink: '#1c161d' },
  R: { light: '#e2563a', dark: '#8a2114', plate: '#f8ddd3', ink: '#3a0f08' },
  G: { light: '#4ea362', dark: '#1d5a2c', plate: '#dcecd9', ink: '#10301a' },
  gold: { light: '#e6c467', dark: '#8c6a1c', plate: '#f5eac8', ink: '#33260a' },
  land: { light: '#b39b70', dark: '#54452e', plate: '#efe6d3', ink: '#2c2416' },
  none: { light: '#b8bcc4', dark: '#585c64', plate: '#eceef1', ink: '#202328' }
}
const BASIC: Record<string, string> = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' }
/** A land's colours: its basic land types, else the coloured mana its text says it adds. */
function landColours(c: GameCard): string[] {
  const types = Object.entries(BASIC).filter(([t]) => new RegExp(`\\b${t}\\b`).test(c.type ?? '')).map(([, k]) => k)
  if (types.length) return types
  const adds = (c.text ?? '').match(/Add[^.]*/g)?.join(' ') ?? ''
  return [...new Set(adds.toUpperCase().match(/\{([WUBRG])\}/g)?.map((s) => s[1]) ?? [])]
}
function paletteOf(c: GameCard): { frame: string; plate: string; ink: string; edge: string } {
  // Lands (Forge sends their cost as "no cost") go by the mana they make; the rest by cost symbols.
  const colours = c.land
    ? landColours(c)
    : [...new Set(((c.manaCost ?? '').match(/\{[^}]*\}/g) ?? []).join('').toUpperCase().match(/[WUBRG]/g) ?? [])]
  const one = (p: Palette): { frame: string; plate: string; ink: string; edge: string } =>
    ({ frame: `linear-gradient(160deg,${p.light} 0%,${p.dark} 100%)`, plate: p.plate, ink: p.ink, edge: p.dark })
  if (colours.length === 2) {
    const [a, b] = [PAL[colours[0]], PAL[colours[1]]]
    return { frame: `linear-gradient(100deg,${a.light} 0%,${a.dark} 48%,${b.dark} 52%,${b.light} 100%)`, plate: `linear-gradient(90deg,${a.plate},${b.plate})`, ink: a.ink, edge: a.dark }
  }
  if (colours.length > 2) return one(PAL.gold)
  if (colours.length === 1) return one(PAL[colours[0]])
  return one(c.land ? PAL.land : PAL.none)
}

/**
 * Card sizes are tuned for a ~900px-tall window; taller screens scale them
 * up (a 4K table shouldn't be postage stamps), smaller ones never below 1×.
 */
export function useTableScale(): number {
  const calc = (): number => Math.min(2.2, Math.max(1, window.innerHeight / 900))
  const [scale, setScale] = useState(calc)
  useEffect(() => {
    const on = (): void => setScale(calc())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return scale
}

/**
 * A short window — the Steam Deck (1280×800 at 110% is ~727 CSS px tall), a
 * laptop with a big zoom. The table's fixed rows (portrait, fanned hand) are
 * sized for ~900px and would leave the battlefield a sliver, so the table
 * slims them down. Never true on a normal desktop window.
 */
export const COMPACT_BELOW = 820
export function useCompactTable(): boolean {
  const calc = (): boolean => window.innerHeight < COMPACT_BELOW
  const [compact, setCompact] = useState(calc)
  useEffect(() => {
    const on = (): void => setCompact(calc())
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return compact
}

/** Forge highlights the attacker it's collecting blockers for while you declare blocks. */
const blockFocus = (c: GameCard): boolean => !!c.highlighted && !!c.attacking

/** It can still tap for mana, which Damping Matrix-style locks allow. */
export const makesMana = (c: GameCard): boolean => /\bAdd \{|\bAdd (one|two|three|X) mana\b/i.test(c.text ?? '')
/** Every ability you could click for is locked: no glow, and a click explains instead. */
export const locked = (c: GameCard): boolean => !!c.cantActivate?.length && !makesMana(c)

const ringOf = (c: GameCard): string => {
  if (c.armed) return 'ring-4 ring-sky-300 shadow-[0_0_26px_6px_rgba(125,211,252,0.8)]'
  if (blockFocus(c)) return 'ring-4 ring-sky-400 shadow-[0_0_22px_4px_rgba(56,189,248,0.7)]'
  if (c.highlighted) return 'ring-2 ring-red-400 shadow-[0_0_12px_rgba(248,113,113,0.6)]'
  if (c.selectable) return 'ring-2 ring-amber-300 shadow-[0_0_12px_rgba(252,211,77,0.55)]'
  if (c.canAttack) return 'outline outline-2 outline-dashed outline-orange-400'
  if (c.canBlock && !c.blocking) return 'outline outline-2 outline-dashed outline-sky-400'
  if (c.blocking) return 'ring-2 ring-sky-400'
  if (c.autoTap) return 'ring-2 ring-sky-400/80'
  if (c.playable && !c.cantCast?.length && !locked(c)) return 'ring-2 ring-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.5)]'
  return 'ring-1 ring-black/40'
}

const shortCost = (m?: string | null): string => (m ?? '').replace(/[{}]/g, '')

const TONE = {
  up: { color: '#0d7a3a', glow: '0 0 6px rgba(34,197,94,0.55)', lightColor: '#86efac' },
  down: { color: '#b3141b', glow: '0 0 6px rgba(239,68,68,0.5)', lightColor: '#fca5a5' }
}

/** One number on a plate, coloured when it's been raised or lowered. */
function Stat({ value, tone, light = false }: { value: React.ReactNode; tone: 'up' | 'down' | null; light?: boolean }): React.JSX.Element {
  const t = tone ? TONE[tone] : null
  return (
    <span style={t ? { color: light ? t.lightColor : t.color, textShadow: `${t.glow}, 0 1px 0 rgba(255,255,255,0.35)` } : undefined}>{value}</span>
  )
}

/**
 * The P/T (or loyalty) plate, set into the tile's corner like Arena's: a
 * bevelled rim in the card's colour, lit on top and shaded below, around a
 * pale plate sunk into it with a soft sheen across its upper half. Cinzel
 * numerals, engraved with a one-pixel highlight, centred on the plate's
 * optical middle (the font sits a touch high in its line box).
 */
function StatPlate({ w, edge, rim, plate, ink, dim = false, narrow = false, title, children }: {
  w: number; edge: number; rim: string; plate: string; ink: string; dim?: boolean; narrow?: boolean; title?: string; children: React.ReactNode
}): React.JSX.Element {
  const font = Math.max(11, Math.round(w * 0.118))
  const h = Math.round(font * 1.5)
  const inset = Math.round(edge * 0.4)
  return (
    <span className="pointer-events-none absolute" title={title}
      style={{
        right: inset, bottom: inset, height: h, minWidth: Math.round(w * (narrow ? 0.24 : 0.3)), padding: 1.5, borderRadius: Math.round(h * 0.3),
        // The rim: the card's colour, lit from above.
        background: `linear-gradient(180deg, rgba(255,255,255,0.55) 0%, rgba(255,255,255,0.08) 45%, rgba(0,0,0,0.35) 100%), ${rim}`,
        boxShadow: '0 2px 4px rgba(0,0,0,0.6), 0 0 0 0.5px rgba(0,0,0,0.7)',
        opacity: dim ? 0.6 : 1
      }}>
      <span className="relative flex h-full w-full items-center justify-center overflow-hidden tabular-nums"
        style={{
          background: plate, color: ink, borderRadius: Math.round(h * 0.3) - 1.5,
          // Sunk into the rim: a deeper shadow along the top edge, a lit lip along the bottom.
          boxShadow: 'inset 0 2.5px 4px rgba(0,0,0,0.5), inset 0 0 0 0.5px rgba(0,0,0,0.35), inset 0 -1px 0 rgba(255,255,255,0.55)',
          fontFamily: "'Cinzel', 'Times New Roman', serif", fontWeight: 700, fontSize: font, lineHeight: 1,
          letterSpacing: '0.02em', padding: `0 ${Math.round(font * 0.38)}px`,
          textShadow: '0 1px 0 rgba(255,255,255,0.45)'
        }}>
        {/* Sheen across the top half. */}
        <span className="pointer-events-none absolute inset-x-0 top-0 h-1/2" style={{ background: 'linear-gradient(180deg, rgba(255,255,255,0.32), rgba(255,255,255,0))' }} />
        <span className="relative flex items-center" style={{ transform: `translateY(${PLATE_NUDGE}em)` }}>{children}</span>
      </span>
    </span>
  )
}

/** Cinzel's digits sit 3.5% of the font size above the middle of their line box (measured from its font metrics: ink 6–74 of a 98/37 ascent/descent em); this drops them to the true centre. */
const PLATE_NUDGE = 0.035

/**
 * An art tile's live state, the way Arena lays it out: P/T (or loyalty) in a
 * box sunk into the frame's bottom-right corner, and a strip of status chips
 * — summoning sick, counters, crew, copy — along the bottom-left.
 */
function ArtTileState({ card, w, edge, pal, pt, crew, copy, counters }: {
  card: GameCard; w: number; edge: number; pal: ReturnType<typeof paletteOf>
  pt: string | null; crew: string | null; copy: boolean; counters: Array<[string, number]>
}): React.JSX.Element {
  const chip = Math.max(12, Math.round(w * 0.12))
  const toughnessLeft = card.toughness != null ? card.toughness - (card.damage ?? 0) : null
  // Green when counters or effects have raised it above the printed value, red when
  // lowered (or, for toughness, when it's taken damage) — like Arena.
  const tone = (now?: number, base?: number, hurt = false): 'up' | 'down' | null =>
    hurt || (now != null && base != null && now < base) ? 'down' : now != null && base != null && now > base ? 'up' : null
  const pTone = tone(card.power, card.basePower)
  const tTone = tone(card.toughness, card.baseToughness, !!card.damage)
  const sick = card.sick && card.creature && card.zone === 'Battlefield'
  const chips: Array<{ key: string; label: React.ReactNode; title: string; cls: string }> = [
    ...(sick ? [{ key: 'sick', label: '💤', title: "Summoning sick: can't attack or use {T} abilities this turn", cls: 'bg-black/80 text-white' }] : []),
    ...counters.slice(0, 3).map(([k, n]) => ({
      key: k, title: `${n} ${k} counter${n === 1 ? '' : 's'}`, cls: 'bg-amber-400 text-black',
      label: /^P1P1$/i.test(k) ? `+${n}` : /^M1M1$/i.test(k) ? `−${n}` : `${n}${k.slice(0, 1)}`
    })),
    ...(crew ? [{ key: 'crew', label: `C${crew}`, title: `Vehicle: tap creatures with total power ${crew}+ (click it to crew) and it becomes an artifact creature until end of turn`, cls: 'bg-amber-500 text-black' }] : []),
    ...(copy ? [{ key: 'copy', label: '⧉', title: 'A copy of another card', cls: 'bg-sky-400 text-black' }] : []),
    ...(card.cantActivate?.length ? [{
      key: 'lock', label: '🔒', cls: 'bg-red-500/90 text-white',
      title: `Its abilities can't be activated: ${card.cantActivate.map((b) => `${b.name}${b.controller ? ` (${b.controller})` : ''}`).join(', ')}${makesMana(card) ? ' — mana abilities still work' : ''}`
    }] : [])
  ]
  return (
    <>
      {pt && (
        <StatPlate w={w} edge={edge} rim={pal.edge} plate={pal.plate} ink={pal.ink} dim={!!crew}
          title={[
            card.basePower != null && (card.power !== card.basePower || card.toughness !== card.baseToughness) ? `Printed ${card.basePower}/${card.baseToughness}` : '',
            card.damage ? `${card.damage} damage marked` : ''
          ].filter(Boolean).join(' · ') || undefined}>
          <Stat value={card.power} tone={pTone} />
          <span className="mx-[0.06em] opacity-60">/</span>
          <Stat value={toughnessLeft} tone={tTone} />
        </StatPlate>
      )}
      {card.loyalty && card.zone === 'Battlefield' && (
        <StatPlate w={w} edge={edge} rim="#1a1430" plate="linear-gradient(180deg,#3b2f5e,#241c3d)" ink="#f4f0ff" narrow>
          <Stat value={card.loyalty} tone={null} light />
        </StatPlate>
      )}
      {chips.length > 0 && (
        <div className="pointer-events-none absolute flex items-end gap-0.5" style={{ left: Math.round(edge * 0.4), bottom: Math.round(edge * 0.4) }}>
          {chips.map((c) => (
            <span key={c.key} title={c.title}
              className={`flex items-center justify-center rounded-full px-1 font-bold leading-none shadow-[0_1px_2px_rgba(0,0,0,0.6)] ring-1 ring-black/50 ${c.cls}`}
              style={{ height: chip, minWidth: chip, fontSize: Math.round(chip * 0.62) }}>
              {c.label}
            </span>
          ))}
        </div>
      )}
    </>
  )
}

/**
 * The shine on a card you own in foil (styles in FX_CSS, fx.tsx). Drawn
 * inside whatever clips the card, so it turns with a tapped card and stops at
 * its rounded corners. Not the printed foil pattern: a rainbow sheen for
 * foil, tighter ripples for surge, a gold grain for etched.
 */
export function FoilSheen({ card }: { card: GameCard }): React.JSX.Element | null {
  if (!card.foil || card.hidden || card.faceDown) return null
  return (
    <span aria-hidden
      className={`atlis-foil ${card.foil === 'etched' ? 'atlis-foil-etched' : card.foil === 'surge' ? 'atlis-foil-surge' : ''}`}
      style={{ '--fd': `${-((card.id * 37) % 70) / 10}s` } as React.CSSProperties} />
  )
}

export default function GameCardView({
  card, size = 'md', look = 'card', onClick, onHover, dimmed, anchor = true
}: {
  card: GameCard
  size?: CardSize
  look?: CardLook
  onClick?: (c: GameCard) => void
  onHover?: (c: GameCard | null) => void
  dimmed?: boolean
  /**
   * Whether this element is "where the card is" for arrows and motion. False
   * for reference copies — a commander shown in the command zone while the
   * real card is on the battlefield — so arrows attach to the real one.
   */
  anchor?: boolean
}): React.JSX.Element {
  const w = Math.round(W[size] * useTableScale())
  const h = Math.round(w * tileRatio(card, look))
  const tapped = !!card.tapped
  // Just arrived on the battlefield / just drawn: play the arrival once.
  const fx = useCardFx(card.id)
  const back = useCardBack(card.owner)
  const artOnly = look === 'art'
  // Lands are art alone in a tinted frame; every other tile is cut from the printed card.
  const landTile = artOnly && isLandTile(card)
  const scanW = SCAN_W(w)
  const img = card.art
    ? scryfallImage(card.art, landTile ? 'art_crop' : artOnly ? (scanW > 488 ? 'large' : 'normal') : size === 'xl' || size === 'lg' || size === 'md' ? 'normal' : 'small')
    : null
  // Card-like rounded corners, scaled to the tile.
  const radius = artOnly ? Math.max(4, Math.round(w * 0.055)) : 6
  const edge = Math.max(2, Math.round(w * 0.05))
  const pal = paletteOf(card)
  // The drawn frame (no scan: most tokens) gets a name banner where it can be read.
  const named = artOnly && w >= 80
  const counters = Object.entries(card.counters ?? {}).filter(([, n]) => n > 0)
  const onField = card.zone === 'Battlefield'
  const vehicle = /\bVehicle\b/.test(card.type ?? '')
  const pt = (card.creature || vehicle) && onField && card.power != null ? `${card.power}/${card.toughness}` : null
  // An uncrewed Vehicle isn't a creature yet: say what it takes to crew it.
  const crew = vehicle && !card.creature && onField ? card.text?.match(/Crew (\d+)/)?.[1] ?? null : null
  // Forge appends "Cloned by:" to a copy's text (Imposter Mech as Thor, Clone…).
  const copy = onField && !!card.text?.includes('Cloned by:')

  return (
    // The slot reserves the rotated footprint so a tapped card doesn't overlap its neighbour.
    <div
      data-cid={anchor ? card.id : undefined}
      className="relative shrink-0 transition-all duration-200"
      style={{
        width: tapped ? h : w, height: tapped ? w : h, marginTop: card.attacking || card.armed ? -14 : 0,
        animation: fx === 'enter' ? 'atlis-enter 0.8s ease-out' : fx === 'draw' ? 'atlis-draw 0.5s ease-out' : undefined
      }}
      onMouseEnter={() => onHover?.(card)}
      onMouseLeave={() => onHover?.(null)}
    >
      <button
        type="button"
        onClick={() => onClick?.(card)}
        className={`absolute left-1/2 top-1/2 overflow-hidden bg-[#1b1b22] text-left transition-transform duration-200 ${ringOf(card)} ${dimmed ? 'opacity-50' : ''}`}
        style={{ width: w, height: h, borderRadius: radius, transform: `translate(-50%, -50%) rotate(${tapped ? 90 : 0}deg)` }}
      >
        {card.hidden || card.faceDown ? (
          // Its owner's card back (the Magic back unless you've picked your own).
          <img src={backUrl(back, w > 140 ? 'large' : w > 60 ? 'normal' : 'small')} alt="Card back" draggable={false}
            className="h-full w-full object-cover" style={{ maxWidth: 'none' }} />
        ) : artOnly && img && !landTile ? (
          <>
            {/* The printed card's own top — frame, title bar, art box — cut straight from the scan. */}
            <img src={img.src} alt={card.name} draggable={false} className="absolute"
              style={{ width: scanW, height: scanW * SCAN.ratio, maxWidth: 'none', left: -SCAN.x * scanW, top: -SCAN.top * scanW * SCAN.ratio }}
              onError={(e) => { if (img.fallback && e.currentTarget.src !== img.fallback) e.currentTarget.src = img.fallback }} />
            {/* A dark rim and a lit top edge, so the cut reads as the edge of a card. */}
            <span className="pointer-events-none absolute inset-0"
              style={{ borderRadius: radius, boxShadow: 'inset 0 0 0 1px rgba(0,0,0,0.6), inset 0 1px 0 1px rgba(255,255,255,0.18), inset 0 -6px 10px -6px rgba(0,0,0,0.6)' }} />
          </>
        ) : landTile && img ? (
          // Lands: the art itself, in a bevelled frame tinted by the mana it makes.
          <div className="h-full w-full" style={{
            background: pal.frame, padding: edge,
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.55), inset 0 -2px 3px rgba(0,0,0,0.5), inset 0 0 0 1px rgba(0,0,0,0.4)'
          }}>
            <div className="relative h-full w-full overflow-hidden bg-black"
              style={{ borderRadius: Math.max(2, radius - edge), boxShadow: `0 0 0 1px ${pal.edge}, 0 1px 0 1px rgba(255,255,255,0.25)` }}>
              <img src={img.src} alt={card.name} draggable={false} className="absolute inset-0 h-full w-full object-cover"
                onError={(e) => { if (img.fallback && e.currentTarget.src !== img.fallback) e.currentTarget.src = img.fallback }} />
              {/* Sunk into the frame: shadowed edges and a sheen across the top-left, like light on a sleeve. */}
              <span className="pointer-events-none absolute inset-0" style={{ boxShadow: 'inset 0 2px 6px rgba(0,0,0,0.7), inset 0 0 14px rgba(0,0,0,0.45)' }} />
              <span className="pointer-events-none absolute inset-0" style={{ background: 'linear-gradient(150deg, rgba(255,255,255,0.22) 0%, rgba(255,255,255,0.06) 30%, rgba(255,255,255,0) 45%)' }} />
            </div>
          </div>
        ) : artOnly ? (
          <div className="flex h-full w-full flex-col" style={{
            background: pal.frame, padding: edge, gap: Math.max(1, Math.round(edge * 0.6)),
            // Bevel: a lit top edge and a shaded bottom, like a printed frame catching light.
            boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.5), inset 0 -2px 3px rgba(0,0,0,0.45), inset 0 0 0 1px rgba(0,0,0,0.35)'
          }}>
            {named && (
              <div className="flex shrink-0 items-center overflow-hidden rounded-[999px] px-[6%] font-serif font-bold"
                style={{
                  height: Math.round(w * 0.15), background: pal.plate, color: pal.ink, fontSize: Math.round(w * 0.088),
                  border: `1px solid ${pal.edge}`, boxShadow: 'inset 0 1px 3px rgba(0,0,0,0.35), 0 1px 0 rgba(255,255,255,0.35)'
                }}>
                <span className="truncate leading-none">{card.name}</span>
              </div>
            )}
            <div className="relative min-h-0 flex-1 overflow-hidden rounded-[3px] bg-black" style={{ boxShadow: `0 0 0 1px ${pal.edge}` }}>
              {img ? (
                <img src={img.src} alt={card.name} draggable={false} className="absolute inset-0 h-full w-full object-cover" style={{ objectPosition: '50% 30%' }}
                  onError={(e) => { if (img.fallback && e.currentTarget.src !== img.fallback) e.currentTarget.src = img.fallback }} />
              ) : (
                // No art known (most tokens): what it is, big enough to tell tokens apart.
                <div className="absolute inset-0 flex items-center justify-center bg-[radial-gradient(circle_at_50%_35%,#3a3a48,#121218_75%)] p-1 text-center font-serif font-semibold leading-tight text-white/80"
                  style={{ fontSize: Math.max(8, Math.round(w * 0.12)) }}>
                  <span className="line-clamp-3">{named ? (card.type?.split(/[—-]/)[1]?.trim() || card.name) : card.name}</span>
                </div>
              )}
              {/* Soft vignette so the art sits inside the frame rather than on it. */}
              <span className="pointer-events-none absolute inset-0" style={{ boxShadow: 'inset 0 0 10px rgba(0,0,0,0.55)' }} />
            </div>
          </div>
        ) : img ? (
          <img src={img.src} alt={card.name} draggable={false} className="h-full w-full object-cover"
            onError={(e) => { if (img.fallback && e.currentTarget.src !== img.fallback) e.currentTarget.src = img.fallback }} />
        ) : (
          // No printing known (tokens, unmapped sets): a readable text frame.
          <div className="flex h-full w-full flex-col bg-gradient-to-b from-[#2a2a35] to-[#18181f] p-1 text-[9px] leading-tight text-white/85">
            <div className="flex justify-between gap-1 font-semibold">
              <span className="truncate">{card.name}</span>
              <span className="shrink-0 text-white/50">{shortCost(card.manaCost)}</span>
            </div>
            <div className="mt-0.5 truncate text-[8px] text-white/45">{card.type}</div>
            {size !== 'xs' && <div className="mt-1 line-clamp-6 text-[8px] text-white/60">{card.text}</div>}
          </div>
        )}
        <FoilSheen card={card} />
      </button>

      {/* Live state overlays, upright even when the card is tapped. */}
      {artOnly && !card.hidden && !card.faceDown ? (
        <ArtTileState card={card} w={w} edge={edge} pal={pal} pt={pt} crew={crew} copy={copy} counters={counters} />
      ) : <>
      {pt && (
        <span className={`pointer-events-none absolute bottom-0.5 right-0.5 rounded bg-black/80 px-1 text-[10px] font-bold tabular-nums ${
          card.damage ? 'text-red-300' : crew ? 'text-white/50' : 'text-white'
        }`} style={artOnly ? { fontSize: Math.max(10, Math.round(w * 0.13)), lineHeight: 1.25 } : undefined}>
          {pt}{card.damage ? ` (−${card.damage})` : ''}
        </span>
      )}
      {card.loyalty && card.zone === 'Battlefield' && (
        <span className="pointer-events-none absolute bottom-0.5 right-0.5 rounded bg-violet-900/90 px-1 text-[10px] font-bold text-white"
          style={artOnly ? { fontSize: Math.max(10, Math.round(w * 0.13)), lineHeight: 1.25 } : undefined}>{card.loyalty}</span>
      )}
      {counters.length > 0 && (
        <div className="pointer-events-none absolute left-0.5 top-0.5 flex flex-col gap-0.5">
          {counters.slice(0, 3).map(([k, n]) => (
            <span key={k} title={k} className="rounded bg-amber-500/90 px-1 text-[9px] font-bold text-black">{n} {k.slice(0, 4)}</span>
          ))}
        </div>
      )}
      {card.sick && card.creature && card.zone === 'Battlefield' && (
        <span title="Summoning sick: can't attack or use {T} abilities this turn" className="pointer-events-none absolute right-0.5 top-0.5 rounded bg-black/70 px-1 text-[9px]">💤</span>
      )}
      {crew && (
        <span title={`Vehicle: tap creatures with total power ${crew}+ (click it to crew) and it becomes an artifact creature until end of turn`}
          className="pointer-events-none absolute bottom-0.5 left-0.5 rounded bg-amber-500/90 px-1 text-[9px] font-bold text-black">Crew {crew}</span>
      )}
      {copy && (
        <span title="A copy of another card" className="pointer-events-none absolute left-1/2 top-0.5 -translate-x-1/2 rounded bg-sky-500/90 px-1 text-[9px] font-bold text-black">Copy</span>
      )}
      </>}
      {card.attacking && (blockFocus(card)
        ? <span className="pointer-events-none absolute left-1/2 top-0 z-10 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-sky-400 px-1.5 text-[10px] font-bold text-black shadow-lg">BLOCKING THIS</span>
        : <span className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 rounded bg-orange-500 px-1 text-[9px] font-bold text-black">ATK</span>)}
      {card.mustAttack && !card.attacking && (
        <span title={card.goadedBy ? `Goaded by ${card.goadedBy}: must attack another player` : 'Must attack this combat'}
          className="pointer-events-none absolute left-1/2 top-0 z-10 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-orange-400 px-1.5 text-[10px] font-bold text-black shadow-lg">MUST ATTACK</span>
      )}
      {card.armed && <span className="pointer-events-none absolute left-1/2 top-0 z-10 -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded bg-sky-300 px-1.5 text-[10px] font-bold text-black shadow-lg">PICK ATTACKER ↗</span>}
      {card.blocking && <span className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 rounded bg-sky-500 px-1 text-[9px] font-bold text-black">BLK</span>}
    </div>
  )
}

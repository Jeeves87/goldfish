/**
 * The pack-opening moment: the pack wobbles, tears, the cards fan out face
 * down, and each one flips on click (or all at once) — commons first, the
 * best card last, with a glow by rarity, a sheen for foils and a burst for
 * anything worth real money. A running total keeps score against what the
 * pack cost.
 */
import { useEffect,useMemo,useState } from 'react'
import { Loader2,Sparkles,X } from 'lucide-react'
import type { OpenResult,PulledCard,SealedPack } from './careerTypes'
import { careerBackUrl } from './careerBacks'

const RARITY_GLOW: Record<string, string> = {
  common: 'rgba(255,255,255,0.0)',
  uncommon: 'rgba(190,210,230,0.65)',
  rare: 'rgba(250,200,70,0.85)',
  mythic: 'rgba(255,110,40,0.95)',
  special: 'rgba(200,120,255,0.95)',
  bonus: 'rgba(200,120,255,0.95)'
}

const CSS = `
@keyframes cp-wobble { 0%,100%{transform:rotate(0) scale(1)} 20%{transform:rotate(-3deg) scale(1.02)} 40%{transform:rotate(3deg) scale(1.04)} 60%{transform:rotate(-2deg) scale(1.03)} 80%{transform:rotate(2deg) scale(1.05)} }
@keyframes cp-tear { 0%{transform:scale(1.05);opacity:1;filter:brightness(1)} 60%{transform:scale(1.25);opacity:1;filter:brightness(2.2)} 100%{transform:scale(1.6);opacity:0;filter:brightness(4)} }
@keyframes cp-deal { from{transform:translate(var(--dx),var(--dy)) rotate(var(--rot)) scale(.4);opacity:0} to{transform:translate(0,0) rotate(0) scale(1);opacity:1} }
@keyframes cp-burst { 0%{transform:scale(.2);opacity:.9} 100%{transform:scale(2.4);opacity:0} }
@keyframes cp-sheen { 0%{background-position:-150% 0} 100%{background-position:250% 0} }
@keyframes cp-pop { 0%{transform:scale(1)} 40%{transform:scale(1.12)} 100%{transform:scale(1)} }
@keyframes cp-rise { from{transform:translateY(8px);opacity:0} to{transform:translateY(0);opacity:1} }
.cp-card{perspective:1000px}
.cp-inner{position:relative;width:100%;height:100%;transition:transform .55s cubic-bezier(.2,.8,.2,1);transform-style:preserve-3d}
.cp-flipped .cp-inner{transform:rotateY(180deg)}
.cp-face{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:4.5%/3.3%;overflow:hidden}
.cp-front{transform:rotateY(180deg)}
.cp-foil::after{content:"";position:absolute;inset:0;mix-blend-mode:color-dodge;opacity:.55;background:linear-gradient(110deg,transparent 20%,rgba(255,0,180,.5) 35%,rgba(0,255,230,.5) 45%,rgba(255,255,120,.55) 55%,transparent 70%);background-size:220% 100%;animation:cp-sheen 2.6s linear infinite;pointer-events:none}
`

function CardBack({ back }: { back: string }): React.JSX.Element {
  return <img src={careerBackUrl(back)} alt="" className="h-full w-full" draggable={false} />
}

function PulledTile({ p, i, flipped, onFlip, back }: { p: PulledCard; i: number; flipped: boolean; onFlip: () => void; back: string }): React.JSX.Element {
  const glow = RARITY_GLOW[p.card.rarity] ?? RARITY_GLOW.common
  const big = p.value >= 5
  const style = {
    '--dx': `${(7 - i) * 18}px`,
    '--dy': '240px',
    '--rot': `${(i % 2 ? 1 : -1) * (8 + i)}deg`,
    animation: `cp-deal .45s ${i * 0.06}s both cubic-bezier(.2,.8,.2,1)`
  } as React.CSSProperties
  return (
    <div style={style} className="relative">
      <button
        onClick={onFlip}
        className={`cp-card block aspect-[63/88] w-[150px] ${flipped ? 'cp-flipped' : 'cursor-pointer hover:-translate-y-1'} transition-transform`}
        title={flipped ? `${p.card.name} — $${p.value.toFixed(2)}` : 'Click to flip'}
      >
        {/* No filter on .cp-inner: a filter flattens 3D, and the back face would show through. */}
        <div className="cp-inner">
          <div className="cp-face shadow-lg shadow-black/60"><CardBack back={back} /></div>
          <div className={`cp-face cp-front bg-black ${p.foil ? 'cp-foil' : ''}`} style={glow !== RARITY_GLOW.common ? { boxShadow: `0 0 16px 3px ${glow}` } : undefined}>
            {p.card.image ? <img src={p.card.image} alt={p.card.name} className="h-full w-full object-cover" draggable={false} /> : (
              <div className="flex h-full items-center justify-center p-2 text-center text-xs text-white/70">{p.card.name}</div>
            )}
          </div>
        </div>
      </button>
      {flipped && big && (
        <div className="pointer-events-none absolute inset-0 -z-10 rounded-full" style={{ background: `radial-gradient(circle, ${glow} 0%, transparent 70%)`, animation: 'cp-burst .9s ease-out both' }} />
      )}
      {flipped && (
        <div className="mt-1 flex items-center justify-between text-[11px]" style={{ animation: 'cp-rise .3s both' }}>
          <span className="truncate pr-1 text-white/70">{p.foil && <span className="mr-1 text-fuchsia-300">✦</span>}{p.card.name}</span>
          <span className={p.value >= 5 ? 'font-semibold text-amber-300' : p.value >= 1 ? 'text-white/80' : 'text-white/35'}>${p.value.toFixed(2)}</span>
        </div>
      )}
    </div>
  )
}

export default function PackOpening({
  pack,
  back,
  onOpen,
  onClose
}: {
  pack: SealedPack
  back: string
  onOpen: (uid: string) => Promise<OpenResult>
  onClose: () => void
}): React.JSX.Element {
  const [phase, setPhase] = useState<'sealed' | 'tearing' | 'dealt'>('sealed')
  const [result, setResult] = useState<OpenResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [flipped, setFlipped] = useState<Set<number>>(new Set())

  async function tear(): Promise<void> {
    if (phase !== 'sealed') return
    setPhase('tearing')
    try {
      // The draw happens while the pack bursts, so the wait hides inside the animation.
      const [r] = await Promise.all([onOpen(pack.uid), new Promise((res) => setTimeout(res, 650))])
      setResult(r)
      setPhase('dealt')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setPhase('sealed')
    }
  }

  const total = useMemo(() => (result ? result.cards.reduce((n, c, i) => n + (flipped.has(i) ? c.value : 0), 0) : 0), [result, flipped])
  const allFlipped = !!result && flipped.size === result.cards.length
  const flip = (i: number): void => setFlipped((s) => new Set(s).add(i))
  const flipAll = (): void => {
    if (!result) return
    // Stagger so the last (best) card still gets its moment.
    result.cards.forEach((_, i) => setTimeout(() => flip(i), i * 90))
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && phase !== 'tearing') onClose()
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); if (phase === 'sealed') void tear(); else if (!allFlipped) flipAll() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const profit = total - pack.paid
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 backdrop-blur-sm">
      <style>{CSS}</style>
      <button onClick={onClose} disabled={phase === 'tearing'} className="absolute right-5 top-5 rounded-md p-2 text-white/50 hover:bg-white/10 hover:text-white"><X className="h-5 w-5" /></button>

      {phase !== 'dealt' && (
        <div className="flex flex-col items-center gap-5">
          <button
            onClick={() => void tear()}
            className="relative flex h-[340px] w-[220px] flex-col items-center justify-between overflow-hidden rounded-xl border border-white/20 bg-gradient-to-b from-violet-700 via-indigo-900 to-black p-5 shadow-2xl shadow-violet-900/50"
            style={{ animation: phase === 'tearing' ? 'cp-tear .65s forwards ease-in' : 'cp-wobble 2.2s ease-in-out infinite' }}
          >
            <div className="absolute inset-x-0 top-0 h-6 bg-[repeating-linear-gradient(90deg,rgba(255,255,255,.25)_0_6px,transparent_6px_12px)]" />
            <div className="mt-6 text-xs uppercase tracking-[0.3em] text-white/60">{pack.kind === 'collector' ? 'Collector' : 'Booster'}</div>
            <div className="text-center text-2xl font-bold leading-tight text-white drop-shadow">{pack.setName}</div>
            <div className="text-5xl font-black tracking-widest text-white/15">{pack.set.toUpperCase()}</div>
            <div className="text-[11px] text-white/50">${pack.paid.toFixed(2)}</div>
            <div className="absolute inset-x-0 bottom-0 h-6 bg-[repeating-linear-gradient(90deg,rgba(255,255,255,.25)_0_6px,transparent_6px_12px)]" />
          </button>
          <div className="text-sm text-white/60">{phase === 'tearing' ? <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Tearing it open…</span> : 'Click the pack (or press Space) to open it'}</div>
          {error && <div className="max-w-md text-center text-sm text-rose-300">{error}</div>}
        </div>
      )}

      {phase === 'dealt' && result && (
        <div className="flex max-h-full w-full max-w-[1100px] flex-col items-center gap-5 overflow-y-auto px-6 py-10">
          <div className="flex items-baseline gap-4">
            <div className="text-lg font-semibold text-white">{pack.setName}</div>
            <div className="text-sm text-white/50">paid ${pack.paid.toFixed(2)}</div>
            <div className={`text-2xl font-bold tabular-nums ${allFlipped ? (profit >= 0 ? 'text-emerald-300' : 'text-white') : 'text-white'}`} style={allFlipped ? { animation: 'cp-pop .5s' } : undefined}>
              ${total.toFixed(2)}
            </div>
            {allFlipped && <div className={`text-sm ${profit >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{profit >= 0 ? '+' : '−'}${Math.abs(profit).toFixed(2)}</div>}
          </div>
          <div className="flex flex-wrap justify-center gap-4">
            {result.cards.map((p, i) => <PulledTile key={i} p={p} i={i} back={back} flipped={flipped.has(i)} onFlip={() => flip(i)} />)}
          </div>
          <div className="flex gap-2">
            {!allFlipped && (
              <button onClick={flipAll} className="flex items-center gap-1.5 rounded-md bg-violet-500/80 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500">
                <Sparkles className="h-4 w-4" /> Reveal all
              </button>
            )}
            {allFlipped && <button onClick={onClose} className="rounded-md bg-white/10 px-4 py-2 text-sm text-white hover:bg-white/20">Add to binder</button>}
          </div>
        </div>
      )}
    </div>
  )
}

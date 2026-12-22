/**
 * "From the box": what to pull out of a physical precon and what to put in
 * from the collection so the cards on the table match the deck as saved.
 * Ticks are remembered per deck on this machine, so a half-sleeved deck can
 * be picked up again later.
 */
import { useCallback,useEffect,useState } from 'react'
import { Check,Copy,Crown,Loader2,RotateCcw } from 'lucide-react'
import type { MtgPreconSwapCard,MtgPreconSwaps } from '../../types'

type InCard = MtgPreconSwaps['put_in'][number]

const doneKey = (deckId: string): string => `atlis.precon.done.${deckId}`

function loadDone(deckId: string): Set<string> {
  try {
    const raw = JSON.parse(localStorage.getItem(doneKey(deckId)) ?? '[]') as unknown
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

export default function PreconBuild({ deckId, revision, activeName, onPreview, onStatus }: {
  deckId: string
  revision: number
  activeName: string | null
  onPreview: (c: { name: string; ext_id: string | null }) => void
  onStatus: (s: string | null) => void
}): React.JSX.Element {
  const [swaps, setSwaps] = useState<MtgPreconSwaps | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [done, setDone] = useState<Set<string>>(() => loadDone(deckId))

  useEffect(() => { setDone(loadDone(deckId)) }, [deckId])
  useEffect(() => {
    let live = true
    setLoading(true)
    window.atlis.mtg.deckPreconSwaps(deckId)
      .then((s) => { if (live) { setSwaps(s); setError(null) } })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [deckId, revision])

  const save = useCallback((next: Set<string>) => {
    setDone(next)
    try { localStorage.setItem(doneKey(deckId), JSON.stringify([...next])) } catch { /* private window */ }
  }, [deckId])
  const toggle = (id: string): void => {
    const next = new Set(done)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    save(next)
  }

  if (loading && !swaps) {
    return <div className="flex items-center gap-2 py-6 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Finding the original list…</div>
  }
  if (error || !swaps) {
    return <p className="rounded-md border border-red-400/20 bg-red-500/10 p-3 text-xs text-red-200/90">{error ?? 'No original list.'}</p>
  }

  const outN = swaps.take_out.reduce((n, c) => n + c.quantity, 0)
  const inN = swaps.put_in.reduce((n, c) => n + c.quantity, 0)
  // Ticks for cards no longer in the diff don't count toward progress.
  const ids = [...swaps.take_out.map((c) => `out:${c.name_key}`), ...swaps.put_in.map((c) => `in:${c.name_key}`)]
  const ticked = ids.filter((id) => done.has(id)).length
  const toBuy = swaps.put_in.filter((c) => !c.basic && c.owned < c.quantity)

  const copy = async (): Promise<void> => {
    const lines = [
      'Take out of the box',
      ...swaps.take_out.map((c) => `${c.quantity} ${c.name}`),
      '',
      'Put in',
      ...swaps.put_in.map((c) => `${c.quantity} ${c.name}${!c.basic && c.owned < c.quantity ? `  (need ${c.quantity - c.owned})` : ''}`)
    ]
    await navigator.clipboard.writeText(lines.join('\n'))
    onStatus('Swap list copied.')
  }

  if (!swaps.take_out.length && !swaps.put_in.length) {
    return <p className="py-4 text-sm text-white/50">This deck still matches the box — nothing to swap.</p>
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-white/60">
        <span>
          Pull <b className="text-white/85">{outN}</b> card{outN === 1 ? '' : 's'} out of the box and put <b className="text-white/85">{inN}</b> in
          {toBuy.length > 0 && <> — <span className="text-amber-200/90">{toBuy.length} you don’t own enough of</span></>}.
        </span>
        <span className="text-white/35">{ticked}/{ids.length} done</span>
        <div className="ml-auto flex items-center gap-1.5">
          {ticked > 0 && (
            <button onClick={() => save(new Set())} title="Untick everything"
              className="flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-[11px] text-white/50 hover:bg-white/10">
              <RotateCcw className="h-3 w-3" /> Reset
            </button>
          )}
          <button onClick={() => void copy()}
            className="flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-[11px] text-white/50 hover:bg-white/10">
            <Copy className="h-3 w-3" /> Copy swaps
          </button>
        </div>
      </div>
      {swaps.recovered_from && (
        <p className="text-[11px] text-white/35">
          This deck was saved before Goldfish kept the original list, so it was looked up on {swaps.recovered_from} ({swaps.base_count} cards) and saved with the deck.
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <SwapList title="Take out" tone="out" cards={swaps.take_out} done={done} activeName={activeName}
          onToggle={toggle} onPreview={onPreview} empty="Nothing to take out." />
        <SwapList title="Put in" tone="in" cards={swaps.put_in} done={done} activeName={activeName}
          onToggle={toggle} onPreview={onPreview} empty="Nothing to add." />
      </div>
    </div>
  )
}

function SwapList({ title, tone, cards, done, activeName, onToggle, onPreview, empty }: {
  title: string
  tone: 'out' | 'in'
  cards: Array<MtgPreconSwapCard | InCard>
  done: Set<string>
  activeName: string | null
  onToggle: (id: string) => void
  onPreview: (c: { name: string; ext_id: string | null }) => void
  empty: string
}): React.JSX.Element {
  const total = cards.reduce((n, c) => n + c.quantity, 0)
  return (
    <div>
      <div className={`mb-1 text-[11px] font-medium uppercase tracking-wide ${tone === 'out' ? 'text-red-300/70' : 'text-emerald-300/70'}`}>
        {title} <span className="text-white/25">{total}</span>
      </div>
      {cards.length === 0 ? (
        <p className="text-xs text-white/35">{empty}</p>
      ) : (
        <div className="divide-y divide-white/5 rounded-md border border-white/10 bg-white/[0.02]">
          {cards.map((c) => {
            const id = `${tone}:${c.name_key}`
            const isDone = done.has(id)
            const inCard = tone === 'in' ? (c as InCard) : null
            const short = inCard && !inCard.basic ? Math.max(0, inCard.quantity - inCard.owned) : 0
            return (
              <div key={id}
                className={`flex items-center gap-2 px-2 py-1 text-xs ${activeName === c.name ? 'bg-violet-500/10' : ''} ${isDone ? 'opacity-45' : ''}`}>
                <button onClick={() => onToggle(id)} title={isDone ? 'Mark as not done' : 'Mark as done'}
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                    isDone ? 'border-emerald-400/60 bg-emerald-500/30 text-emerald-100' : 'border-white/20 hover:border-white/50'
                  }`}>
                  {isDone && <Check className="h-3 w-3" />}
                </button>
                <span className="w-5 shrink-0 text-right tabular-nums text-white/50">{c.quantity}</span>
                <button onClick={() => onPreview({ name: c.name, ext_id: c.ext_id })}
                  className={`min-w-0 flex-1 truncate text-left hover:text-white ${isDone ? 'line-through' : ''} ${c.basic ? 'text-white/50' : 'text-white/85'}`}>
                  {c.name}
                </button>
                {c.board === 'commander' && <Crown className="h-3 w-3 shrink-0 text-amber-300/80" aria-label="Commander" />}
                {inCard && !inCard.basic && (
                  short > 0 ? (
                    <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-200/90"
                      title={inCard.owned ? `You own ${inCard.owned}` : 'Not in your collection'}>
                      need {short}
                    </span>
                  ) : (
                    <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-200/90"
                      title={inCard.other_decks.length ? `Also in ${inCard.other_decks.join(', ')}` : 'In your collection'}>
                      owned{inCard.other_decks.length ? ` · also in ${inCard.other_decks.length}` : ''}
                    </span>
                  )
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

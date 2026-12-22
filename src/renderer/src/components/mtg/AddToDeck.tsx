/**
 * "Add to deck" for a single card wherever one is selected — Owned, the watch
 * list, search. Lists the saved decks; picking one puts one copy in its 99.
 * A deck that already runs the card shows a tick and does nothing, so the
 * command zone is never touched from here.
 */
import { useEffect,useRef,useState } from 'react'
import { Check,Layers,Loader2 } from 'lucide-react'
import type { MtgDeckSummary } from '../../types'

export default function AddToDeck({ name, extId, inDecks = [], onDone }: {
  name: string
  /** Scryfall printing id, so the deck pictures this printing. */
  extId: string | null
  /** Names of the saved decks already running it, when the caller knows. */
  inDecks?: string[]
  onDone: (message: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [decks, setDecks] = useState<MtgDeckSummary[] | null>(null)
  const [added, setAdded] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => { setAdded([]); setOpen(false) }, [name])
  useEffect(() => {
    if (!open) return
    void window.atlis.mtg.decks().then(setDecks).catch(() => setDecks([]))
    const away = (e: MouseEvent): void => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    window.addEventListener('mousedown', away)
    return () => window.removeEventListener('mousedown', away)
  }, [open])

  const add = async (d: MtgDeckSummary): Promise<void> => {
    setBusy(d.id)
    try {
      await window.atlis.mtg.deckSetCard(d.id, { name, ext_id: extId, quantity: 1, board: 'main' })
      setAdded((a) => [...a, d.name])
      onDone(`Added ${name} to “${d.name}”.`)
    } catch (e) {
      onDone(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const has = (d: MtgDeckSummary): boolean => inDecks.includes(d.name) || added.includes(d.name)

  return (
    <div ref={root} className="relative mb-3 inline-block">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 rounded-md border border-violet-400/40 bg-violet-500/10 px-3 py-1.5 text-xs text-violet-200 hover:bg-violet-500/20"
        title="Put this card in one of your decks"
      >
        <Layers className="h-3.5 w-3.5" /> Add to deck
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 max-h-[300px] w-64 overflow-y-auto rounded-md border border-white/10 bg-[#16161d] py-1 shadow-xl">
          {decks == null && <div className="flex items-center gap-2 px-3 py-2 text-xs text-white/50"><Loader2 className="h-3 w-3 animate-spin" /> Loading decks…</div>}
          {decks?.length === 0 && <p className="px-3 py-2 text-xs text-white/40">No saved decks yet — make one on the Decks tab.</p>}
          {decks?.map((d) => (
            <button
              key={d.id}
              disabled={has(d) || busy != null}
              onClick={() => void add(d)}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-violet-500/15 disabled:cursor-default disabled:hover:bg-transparent"
            >
              <span className={`min-w-0 flex-1 truncate ${has(d) ? 'text-white/40' : 'text-white/80'}`}>{d.name}</span>
              {busy === d.id ? <Loader2 className="h-3 w-3 shrink-0 animate-spin text-white/50" />
                : has(d) ? <span className="flex shrink-0 items-center gap-1 text-[10px] text-emerald-300/80"><Check className="h-3 w-3" /> in deck</span>
                  : <span className="shrink-0 text-[10px] tabular-nums text-white/30">{d.card_count}/100</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

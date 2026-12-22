/**
 * Commander decks against the collection.
 *
 * Two lists and one deck view:
 *  - My decks: built from a commander, precons, pasted lists, and lists saved
 *    from the finder or Explore.
 *  - cEDH finder: recent top-16 tournament lists from EDHTop16, ranked by how
 *    much of each the collection already covers, priced for what is left.
 *  - Explore: any commander's decks on EDHREC, every bracket (DeckExplorer).
 *
 * Ownership is by card name across printings and nothing is reserved per deck
 * — a card shared by two decks counts for both and the row says "also in".
 * Basic lands always count as owned.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
ArrowLeft,Bookmark,Check,Compass,Copy,Crown,ExternalLink,LayoutGrid,Layers,List,Loader2,Minus,Pencil,Plus,
RefreshCw,Search,Trash2,Trophy,Upload,X
} from 'lucide-react'
import ProductThumb,{ ImageZoom } from './ProductThumb'
import DeckExplorer,{ initialExplorerState,type ExplorerState } from './DeckExplorer'
import { CombosPanel,RecsState,ShoppingList,UpgradesPanel,useDeckRecs,type PreviewCard } from './DeckRecs'
import { imageFor,scryfallImage } from '../../lib/mtgImages'
import PreconBuild from './PreconBuild'
import type {
MtgBracketFlag,MtgCedhMatch,MtgDeckBracket,MtgExploreRef,MtgPreconHit,MtgDeckCardView,MtgDeckDetail,MtgDeckSummary,MtgOwnedItem,MtgOwnedPrinting
} from '../../types'

const money = (n: number | null | undefined): string =>
  n == null ? '—' : n.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: n >= 1000 ? 0 : 2 })

const WUBRG = ['W', 'U', 'B', 'R', 'G']
const PIP_DOT: Record<string, string> = {
  W: 'bg-amber-100', U: 'bg-sky-400', B: 'bg-violet-400',
  R: 'bg-red-400', G: 'bg-emerald-400', C: 'bg-white/40'
}

function Pips({ identity }: { identity: string | null }): React.JSX.Element {
  const letters = identity ? identity.split(',') : ['C']
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5">
      {letters.map((l) => <span key={l} className={`inline-block h-2 w-2 rounded-full ${PIP_DOT[l] ?? 'bg-white/30'}`} />)}
    </span>
  )
}

/** "{2}{U}{U}" → "2UU"; split cards keep their " // ". */
const shortCost = (cost: string | null): string => (cost ?? '').replace(/[{}]/g, '')

/** Deck sections in the order a decklist is read. */
const SECTIONS = ['Commander', 'Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Other'] as const
type Section = (typeof SECTIONS)[number]

function sectionOf(c: MtgDeckCardView): Section {
  if (c.board === 'commander') return 'Commander'
  const t = (c.type_line ?? '').split(' // ')[0]
  // Land last among the checks would file an artifact land under Artifact;
  // a deck reads lands as lands.
  if (/\bLand\b/.test(t)) return 'Land'
  for (const s of ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment'] as const) {
    if (new RegExp(`\\b${s}\\b`).test(t)) return s
  }
  return 'Other'
}

const fitsIdentity = (card: string | null, deck: string): boolean =>
  card == null || card === '' || card.split(',').every((c) => deck.split(',').includes(c))

/** False while the library is empty: then nothing is "missing", and the owned counts and prices to finish stay hidden. */
const HasLibrary = createContext(true)

type Open = { kind: 'deck'; id: string } | { kind: 'cedh'; entryId: string } | { kind: 'explore'; ref: MtgExploreRef }

/** What the side panel is showing; `add` is set for a card not in the deck yet. */
type Preview = { key: string; name: string; ext_id: string | null; add?: PreviewCard }

export default function DecksTab({ onStatus }: { onStatus: (s: string | null) => void }): React.JSX.Element {
  const [view, setView] = useState<'mine' | 'cedh' | 'explore'>('mine')
  const [open, setOpen] = useState<Open | null>(null)
  // Kept here so backing out of an explored deck returns to the same commander and filters.
  const [explorer, setExplorer] = useState<ExplorerState>(initialExplorerState)

  const [hasLibrary, setHasLibrary] = useState(true)
  useEffect(() => {
    const check = (): void => { void window.atlis.mtg.owned().then((o) => setHasLibrary(o.length > 0)).catch(() => undefined) }
    check()
    return window.atlis.mtg.onChanged(check)
  }, [])

  if (open) {
    return (
      <HasLibrary.Provider value={hasLibrary}>
        <DeckView
          open={open}
          onBack={() => setOpen(null)}
          onOpenDeck={(id) => { setView('mine'); setOpen({ kind: 'deck', id }) }}
          onStatus={onStatus}
        />
      </HasLibrary.Provider>
    )
  }
  return (
    <HasLibrary.Provider value={hasLibrary}><section>
      <div className="mb-4 flex items-center gap-1">
        {([['mine', 'My decks', Layers], ['cedh', 'cEDH finder', Trophy], ['explore', 'Explore', Compass]] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            onClick={() => setView(id)}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium ${
              view === id ? 'bg-violet-500/20 text-violet-200' : 'text-white/45 hover:bg-white/5 hover:text-white/80'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>
      {view === 'mine'
        ? <MyDecks onOpen={(id) => setOpen({ kind: 'deck', id })} onStatus={onStatus} />
        : view === 'cedh'
          ? <CedhFinder onOpen={(entryId) => setOpen({ kind: 'cedh', entryId })} onStatus={onStatus} />
          : <DeckExplorer state={explorer} onState={setExplorer} onOpen={(ref) => setOpen({ kind: 'explore', ref })} />}
    </section></HasLibrary.Provider>
  )
}

// ---------------------------------------------------------------- My decks

function MyDecks({ onOpen, onStatus }: { onOpen: (id: string) => void; onStatus: (s: string | null) => void }): React.JSX.Element {
  const hasLibrary = useContext(HasLibrary)
  const [decks, setDecks] = useState<MtgDeckSummary[]>([])
  const [form, setForm] = useState<'new' | 'import' | 'precon' | null>(null)

  const load = useCallback(async () => {
    setDecks(await window.atlis.mtg.decks())
  }, [])
  useEffect(() => { void load() }, [load])

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-white/40">My decks</h2>
        <div className="ml-auto flex gap-2">
          <button
            onClick={() => setForm(form === 'new' ? null : 'new')}
            className="flex items-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/20 px-2.5 py-1 text-xs text-violet-100 hover:bg-violet-500/30"
          >
            <Plus className="h-3.5 w-3.5" /> New deck
          </button>
          <button
            onClick={() => setForm(form === 'precon' ? null : 'precon')}
            className="flex items-center gap-1 rounded-md border border-white/10 px-2.5 py-1 text-xs text-white/60 hover:bg-white/10"
          >
            <Layers className="h-3.5 w-3.5" /> Add a precon
          </button>
          <button
            onClick={() => setForm(form === 'import' ? null : 'import')}
            className="flex items-center gap-1 rounded-md border border-white/10 px-2.5 py-1 text-xs text-white/60 hover:bg-white/10"
          >
            <Upload className="h-3.5 w-3.5" /> Import list
          </button>
        </div>
      </div>

      {form === 'new' && (
        <NewDeckForm
          onCancel={() => setForm(null)}
          onCreated={(id) => { setForm(null); void load(); onOpen(id) }}
          onStatus={onStatus}
        />
      )}
      {form === 'precon' && (
        <PreconForm
          onCancel={() => setForm(null)}
          onCreated={(id) => { setForm(null); void load(); onOpen(id) }}
          onStatus={onStatus}
        />
      )}
      {form === 'import' && (
        <ImportForm
          onCancel={() => setForm(null)}
          onCreated={(id) => { setForm(null); void load(); onOpen(id) }}
          onStatus={onStatus}
        />
      )}

      {hasLibrary && decks.length > 0 && <ShoppingList onOpenDeck={onOpen} onStatus={onStatus} />}

      {decks.length === 0 ? (
        <p className="text-sm text-white/40">
          No decks yet. Paste a list from Moxfield or Archidekt, add a precon, or start a new one from a commander.
        </p>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {decks.map((d) => <DeckCard key={d.id} deck={d} onOpen={() => onOpen(d.id)} />)}
        </div>
      )}
    </div>
  )
}

const KIND_LABEL: Record<MtgDeckSummary['kind'], { label: string; cls: string }> = {
  custom: { label: 'Built', cls: 'bg-violet-500/20 text-violet-200' },
  precon: { label: 'Precon', cls: 'bg-amber-500/20 text-amber-200' },
  cedh: { label: 'cEDH', cls: 'bg-sky-500/20 text-sky-200' },
  edhrec: { label: 'EDHREC', cls: 'bg-emerald-500/20 text-emerald-200' }
}

function OwnedBar({ owned, total }: { owned: number; total: number }): React.JSX.Element | null {
  const hasLibrary = useContext(HasLibrary)
  if (!hasLibrary) return null
  const pct = total ? Math.round((owned / total) * 100) : 0
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full rounded-full ${pct >= 90 ? 'bg-emerald-400' : pct >= 60 ? 'bg-amber-400' : 'bg-red-400/70'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="w-20 shrink-0 text-right text-[11px] tabular-nums text-white/50">{owned}/{total} · {pct}%</span>
    </div>
  )
}

function DeckCard({ deck, onOpen }: { deck: MtgDeckSummary; onOpen: () => void }): React.JSX.Element {
  const kind = KIND_LABEL[deck.kind]
  const hasLibrary = useContext(HasLibrary)
  return (
    <button
      onClick={onOpen}
      className="flex items-start gap-3 rounded-md border border-white/10 bg-white/[0.03] p-3 text-left hover:border-violet-400/30 hover:bg-white/[0.05]"
    >
      <ProductThumb
        image={deck.commander_ext_id ? scryfallImage(deck.commander_ext_id, 'small') : null}
        alt={deck.commanders[0] ?? deck.name}
        size="md"
        icon={Crown}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium">{deck.name}</span>
          <Pips identity={deck.color_identity} />
        </div>
        <div className="mb-2 truncate text-[11px] text-white/45">
          {deck.commanders.length ? deck.commanders.join(' + ') : 'No commander yet'}
        </div>
        <OwnedBar owned={deck.owned_count} total={deck.card_count} />
        <div className="mt-1.5 flex items-center gap-2 text-[11px]">
          <span className={`rounded px-1.5 py-0.5 ${kind.cls}`}>{kind.label}</span>
          <span className="text-white/40">{money(deck.value)}</span>
          {hasLibrary && deck.missing_cost > 0 && <span className="ml-auto text-amber-200/80">need {money(deck.missing_cost)}</span>}
        </div>
      </div>
    </button>
  )
}

interface Pick { name: string; ext_id: string }

/** Find any legal commander by name on Scryfall. */
function CommanderField({ value, onPick, placeholder }: { value: Pick | null; onPick: (p: Pick | null) => void; placeholder: string }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<Pick[] | null>(null)
  const q = query.trim()

  useEffect(() => {
    setHits(null)
    if (value || q.length < 3) return
    let live = true
    const t = setTimeout(() => {
      window.atlis.mtg.search(`is:commander game:paper ${q}`)
        .then((r) => {
          if (!live) return
          const byName = new Map(r.cards.map((c) => [c.name, { name: c.name, ext_id: c.id }]))
          setHits([...byName.values()].slice(0, 12))
        })
        .catch(() => { if (live) setHits([]) })
    }, 350)
    return () => { live = false; clearTimeout(t) }
  }, [q, value])

  if (value) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-violet-400/40 bg-violet-500/10 px-2 py-1 text-sm">
        <ProductThumb image={scryfallImage(value.ext_id, 'small')} alt={value.name} size="xs" />
        <span className="min-w-0 flex-1 truncate">{value.name}</span>
        <button onClick={() => { onPick(null); setQuery('') }} title="Choose another" className="text-white/40 hover:text-white/80"><X className="h-3.5 w-3.5" /></button>
      </div>
    )
  }
  return (
    <div className="relative">
      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={placeholder}
        className="w-full rounded-md border border-white/10 bg-[#16161d] px-2 py-1.5 text-sm focus:border-violet-400/50 focus:outline-none" />
      {q.length >= 3 && (
        <div className="absolute inset-x-0 top-full z-30 mt-1 max-h-[300px] overflow-y-auto rounded-md border border-white/10 bg-[#16161d] py-1 shadow-xl">
          {hits == null && <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-white/50"><Loader2 className="h-3 w-3 animate-spin" /> Searching…</div>}
          {hits?.length === 0 && <p className="px-2.5 py-1.5 text-xs text-white/40">No commander found by that name.</p>}
          {hits?.map((h) => (
            <button key={h.name} onClick={() => onPick(h)} className="flex w-full items-center gap-2 px-2.5 py-1 text-left text-sm hover:bg-violet-500/20">
              <ProductThumb image={scryfallImage(h.ext_id, 'small')} alt={h.name} size="xs" />
              <span className="min-w-0 truncate">{h.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function NewDeckForm({
  onCancel, onCreated, onStatus
}: { onCancel: () => void; onCreated: (id: string) => void; onStatus: (s: string | null) => void }): React.JSX.Element {
  const [name, setName] = useState('')
  const [first, setFirst] = useState<Pick | null>(null)
  const [partner, setPartner] = useState<Pick | null>(null)
  const [saving, setSaving] = useState(false)

  const create = async (): Promise<void> => {
    const commanders = [first, partner].filter((p): p is Pick => !!p)
    setSaving(true)
    try {
      const deck = await window.atlis.mtg.deckCreate({
        name: name.trim() || commanders.map((p) => p.name.split(',')[0]).join(' + ') || 'New deck',
        commanders
      })
      onCreated(deck.id)
    } catch (e) {
      onStatus(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mb-4 space-y-2 rounded-md border border-white/10 bg-white/[0.03] p-3">
      <div className="grid gap-2 sm:grid-cols-3">
        <CommanderField value={first} onPick={(p) => { setFirst(p); if (!p) setPartner(null) }} placeholder="Commander name…" />
        {first && <CommanderField value={partner} onPick={setPartner} placeholder="Partner or background (optional)…" />}
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Deck name (optional)"
          className="w-full rounded-md border border-white/10 bg-[#16161d] px-2 py-1.5 text-sm focus:border-violet-400/50 focus:outline-none" />
      </div>
      <div className="flex items-center gap-2">
        <button onClick={onCancel} className="ml-auto rounded px-2 py-1 text-xs text-white/50 hover:bg-white/10">Cancel</button>
        <button
          onClick={() => void create()}
          disabled={saving || (!first && !name.trim())}
          className="flex items-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/20 px-2.5 py-1 text-xs text-violet-100 hover:bg-violet-500/30 disabled:opacity-50"
        >
          {saving && <Loader2 className="h-3 w-3 animate-spin" />} Create
        </button>
      </div>
    </div>
  )
}

/**
 * Add a preconstructed deck by searching MTGJSON's commander-deck index — by
 * deck name, set name or commander ("mothman" finds Fallout's Mutant Menace).
 */
function PreconForm({
  onCancel, onCreated, onStatus
}: { onCancel: () => void; onCreated: (id: string) => void; onStatus: (s: string | null) => void }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<MtgPreconHit[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const search = async (): Promise<void> => {
    if (!query.trim()) return
    setBusy('search')
    try {
      setHits(await window.atlis.mtg.searchPrecons(query))
    } catch (e) {
      onStatus(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const add = async (h: MtgPreconHit): Promise<void> => {
    setBusy(h.fileName)
    try {
      const d = await window.atlis.mtg.deckFromPrecon(h.fileName)
      onStatus(`Added ${d.name} to My decks.`)
      onCreated(d.id)
    } catch (e) {
      onStatus(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const MATCH: Record<MtgPreconHit['matchedBy'], string> = {
    name: 'deck name', set: 'set', commander: 'commander printed in this set'
  }

  return (
    <div className="mb-4 space-y-2 rounded-md border border-white/10 bg-white/[0.03] p-3">
      <div className="flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void search() }}
            placeholder="Deck, set or commander — e.g. “mutant menace”, “fallout”, “mothman”"
            className="w-full rounded-md border border-white/10 bg-white/[0.03] py-1.5 pl-8 pr-2 text-sm placeholder:text-white/25 focus:border-violet-400/50 focus:outline-none"
          />
        </div>
        <button
          onClick={() => void search()}
          disabled={busy != null || !query.trim()}
          className="flex items-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/20 px-2.5 py-1 text-xs text-violet-100 hover:bg-violet-500/30 disabled:opacity-50"
        >
          {busy === 'search' && <Loader2 className="h-3 w-3 animate-spin" />} Search
        </button>
        <button onClick={onCancel} className="rounded px-2 py-1 text-xs text-white/50 hover:bg-white/10">Cancel</button>
      </div>
      {hits && (
        <div className="max-h-[300px] divide-y divide-white/5 overflow-y-auto rounded border border-white/5">
          {hits.map((h) => (
            <div key={h.fileName} className="flex items-center gap-2 px-2 py-1.5 text-sm">
              <div className="min-w-0 flex-1">
                <div className="truncate">{h.name}</div>
                <div className="truncate text-[11px] text-white/40">
                  {h.setName ?? h.code} · {h.releaseDate?.slice(0, 4) ?? ''} · matched {MATCH[h.matchedBy]}
                </div>
              </div>
              <button
                onClick={() => void add(h)}
                disabled={busy != null}
                className="flex shrink-0 items-center gap-1 rounded border border-white/10 px-2 py-0.5 text-[11px] text-white/70 hover:border-violet-400/50 hover:bg-violet-500/20 disabled:opacity-50"
              >
                {busy === h.fileName ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />} Add
              </button>
            </div>
          ))}
          {hits.length === 0 && <p className="px-2 py-3 text-sm text-white/40">No commander precon matches that.</p>}
        </div>
      )}
    </div>
  )
}

function ImportForm({
  onCancel, onCreated, onStatus
}: { onCancel: () => void; onCreated: (id: string) => void; onStatus: (s: string | null) => void }): React.JSX.Element {
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).length

  const run = async (): Promise<void> => {
    setSaving(true)
    onStatus('Matching card names on Scryfall…')
    try {
      const r = await window.atlis.mtg.deckImport(name.trim() || 'Imported deck', text)
      onStatus(r.note ?? `Imported ${r.deck.name}.`)
      onCreated(r.deck.id)
    } catch (e) {
      onStatus(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mb-4 space-y-2 rounded-md border border-white/10 bg-white/[0.03] p-3">
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Deck name"
        className="w-full rounded-md border border-white/10 bg-white/[0.03] px-2 py-1.5 text-sm focus:border-violet-400/50 focus:outline-none"
      />
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={8}
        placeholder={'Paste an export from Moxfield, Archidekt or MTGO:\n\nCommander\n1 Krenko, Mob Boss\n\nDeck\n1 Sol Ring\n1 Skirk Prospector (DOM) 144\n…'}
        className="w-full rounded-md border border-white/10 bg-white/[0.03] px-2 py-1.5 font-mono text-xs focus:border-violet-400/50 focus:outline-none"
      />
      <div className="flex items-center gap-2">
        <span className="text-[11px] text-white/35">{lines} line(s). A “Commander” section or *CMDR* marker sets the commander.</span>
        <button onClick={onCancel} className="ml-auto rounded px-2 py-1 text-xs text-white/50 hover:bg-white/10">Cancel</button>
        <button
          onClick={() => void run()}
          disabled={saving || !lines}
          className="flex items-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/20 px-2.5 py-1 text-xs text-violet-100 hover:bg-violet-500/30 disabled:opacity-50"
        >
          {saving && <Loader2 className="h-3 w-3 animate-spin" />} Import
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- cEDH finder

/**
 * Where the cEDH data comes from: TopDeck.gg, which needs a free API key.
 * Shows the key box until one is saved, then the credit TopDeck's terms ask
 * for and what the last pull held.
 */
function TopdeckSource({ revision, onStatus }: { revision: number; onStatus: (s: string | null) => void }): React.JSX.Element {
  const [st, setSt] = useState<{ hasKey: boolean; syncedAt: number | null; decks: number; tournaments: number; days: number } | null>(null)
  const [key, setKey] = useState('')
  const [editing, setEditing] = useState(false)
  const load = useCallback(() => { void window.atlis.mtg.topdeckStatus().then(setSt).catch(() => undefined) }, [])
  useEffect(load, [load, revision])

  const [checking, setChecking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const save = async (): Promise<void> => {
    if (!key.trim() || checking) return
    setChecking(true)
    setProblem(null)
    try {
      // Checked against TopDeck first; a refused key is not saved.
      const r = await window.atlis.mtg.topdeckSetKey(key)
      if (!r.ok) { setProblem(r.message); return }
      setKey('')
      setEditing(false)
      load()
      onStatus(`${r.message} Pull the lists to use it.`)
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e))
    } finally {
      setChecking(false)
    }
  }
  const link = <a href="https://topdeck.gg" target="_blank" rel="noreferrer" className="text-violet-300 hover:underline">TopDeck.gg</a>

  if (!st) return <></>
  if (!st.hasKey || editing) {
    return (
      <div className="mb-3 rounded-md border border-amber-400/30 bg-amber-500/[0.06] p-3 text-xs text-amber-100/90">
        <p className="mb-2">
          EDHTop16 closed its public API, so cEDH lists and play rates now come from {link}’s tournament data. It needs a
          free API key: get one at{' '}
          <a href="https://topdeck.gg/developers" target="_blank" rel="noreferrer" className="text-violet-300 hover:underline">topdeck.gg/developers</a>{' '}
          and paste it here. It is stored on this machine only.
        </p>
        <div className="flex gap-2">
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void save() }}
            placeholder="TopDeck.gg API key"
            className="min-w-0 flex-1 rounded border border-white/10 bg-black/30 px-2 py-1 text-xs text-white focus:border-violet-400/50 focus:outline-none"
          />
          <button onClick={() => void save()} disabled={!key.trim() || checking}
            className="rounded border border-violet-400/40 bg-violet-500/20 px-3 py-1 text-xs text-violet-100 hover:bg-violet-500/30 disabled:opacity-40">{checking ? 'Checking…' : 'Check & save'}</button>
          {editing && <button onClick={() => { setEditing(false); setProblem(null) }} className="rounded border border-white/10 px-2 py-1 text-xs text-white/50 hover:bg-white/10">Cancel</button>}
        </div>
        {problem && <p className="mt-2 text-red-200">{problem}</p>}
      </div>
    )
  }
  return (
    <p className="mb-3 text-[11px] text-white/35">
      Tournament data from {link}
      {st.syncedAt
        ? ` — ${st.decks.toLocaleString()} decklists from ${st.tournaments.toLocaleString()} events over the last ${st.days} days, pulled ${new Date(st.syncedAt).toLocaleDateString()}.`
        : ' — nothing pulled yet.'}{' '}
      <button onClick={() => setEditing(true)} className="underline decoration-dotted hover:text-white/70">Change key</button>
    </p>
  )
}

function CedhFinder({ onOpen, onStatus }: { onOpen: (entryId: string) => void; onStatus: (s: string | null) => void }): React.JSX.Element {
  const [sourceRev, setSourceRev] = useState(0)
  const [rows, setRows] = useState<MtgCedhMatch[]>([])
  const [loaded, setLoaded] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [depth, setDepth] = useState(40)
  const [query, setQuery] = useState('')
  const [bestOnly, setBestOnly] = useState(true)
  const [ownCommander, setOwnCommander] = useState(false)
  const [colors, setColors] = useState<string[]>([])

  const load = useCallback(async () => {
    setRows(await window.atlis.mtg.cedhMatches())
    setLoaded(true)
  }, [])
  useEffect(() => { void load() }, [load])

  const sync = async (): Promise<void> => {
    setSyncing(true)
    onStatus(`Pulling top cEDH lists for the ${depth} most-played commanders — a first pull of six months of tournaments takes a minute or two…`)
    try {
      const r = await window.atlis.mtg.syncCedhLists({ commanders: depth, perCommander: 3 })
      await load()
      onStatus(`${r.lists} tournament lists across ${r.commanders} commanders.` + (r.failed.length ? ` ${r.failed.length} batch(es) failed: ${r.failed[0]}` : ''))
    } catch (e) {
      onStatus(`cEDH sync failed: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setSyncing(false)
      setSourceRev((n) => n + 1)
    }
  }

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = rows.filter((r) => {
      if (q && !r.commander.toLowerCase().includes(q)) return false
      if (ownCommander && !r.own_commander) return false
      // "Fits": the list's identity sits inside the picked colours.
      if (colors.length && !fitsIdentity(r.color_identity, WUBRG.filter((c) => colors.includes(c)).join(','))) return false
      return true
    })
    if (!bestOnly) return filtered
    const seen = new Set<string>()
    return filtered.filter((r) => (seen.has(r.commander) ? false : (seen.add(r.commander), true)))
  }, [rows, query, bestOnly, ownCommander, colors])

  const syncedAt = rows[0]?.synced_at ?? null
  const syncControls = (
    <div className="flex items-center gap-1.5">
      <select
        value={depth}
        onChange={(e) => setDepth(Number(e.target.value))}
        title="How many of the most-played commanders to pull lists for"
        className="rounded border border-white/10 bg-[#16161d] px-1.5 py-0.5 text-[11px] text-white/60"
      >
        {[20, 40, 60, 100].map((n) => <option key={n} value={n}>Top {n} commanders</option>)}
      </select>
      <button
        onClick={() => void sync()}
        disabled={syncing}
        className="flex items-center gap-1 rounded border border-white/10 px-1.5 py-0.5 text-[11px] text-white/60 hover:bg-white/10 disabled:opacity-50"
      >
        {syncing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
        {rows.length ? 'Refresh lists' : 'Pull lists'}
      </button>
    </div>
  )

  if (loaded && rows.length === 0) {
    return (
      <div className="p-6 text-center">
        <Trophy className="mx-auto mb-3 h-8 w-8 text-white/20" />
        <p className="mb-1 text-sm text-white/70">No cEDH lists cached yet.</p>
        <p className="mx-auto mb-4 max-w-md text-xs text-white/40">
          Goldfish pulls the best recent finishes (top 16 at 32+ player events, last three months) for the most-played
          commanders, then ranks every list by how much of it you already own.
        </p>
        <div className="mx-auto max-w-md text-left"><TopdeckSource revision={sourceRev} onStatus={onStatus} /></div>
        <div className="flex justify-center">{syncControls}</div>
      </div>
    )
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-white/40">cEDH lists — closest to finished first</h2>
        <div className="ml-auto">{syncControls}</div>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search commanders…"
            className="w-full rounded-md border border-white/10 bg-white/[0.03] py-1.5 pl-8 pr-8 text-sm placeholder:text-white/25 focus:border-violet-400/50 focus:outline-none"
          />
          {query && (
            <button onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-white/30 hover:text-white/70">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1" title="Lists that fit inside these colours">
          {WUBRG.map((c) => {
            const on = colors.includes(c)
            return (
              <button
                key={c}
                onClick={() => setColors((p) => (on ? p.filter((x) => x !== c) : [...p, c]))}
                className={`h-6 w-6 rounded-full border text-[10px] font-semibold ${
                  on ? 'border-violet-400/60 bg-violet-500/30 text-white' : 'border-white/10 text-white/40 hover:bg-white/10'
                }`}
              >
                {c}
              </button>
            )
          })}
        </div>
        {([
          [bestOnly, setBestOnly, 'Best list per commander'],
          [ownCommander, setOwnCommander, 'I own the commander']
        ] as const).map(([on, set, label]) => (
          <button
            key={label}
            onClick={() => set((v: boolean) => !v)}
            className={`rounded border px-2 py-1 text-[11px] ${
              on ? 'border-violet-400/50 bg-violet-500/20 text-violet-200' : 'border-white/10 text-white/45 hover:bg-white/10'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="space-y-1.5">
        {visible.map((r) => (
          <button
            key={r.entry_id}
            onClick={() => onOpen(r.entry_id)}
            className="flex w-full items-center gap-3 rounded-md border border-white/10 bg-white/[0.03] px-3 py-2 text-left hover:border-violet-400/30"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm">{r.commander}</span>
                <Pips identity={r.color_identity} />
                {r.own_commander && (
                  <span title="You own the commander" className="shrink-0 text-amber-300"><Crown className="h-3 w-3" /></span>
                )}
              </div>
              <div className="truncate text-[11px] text-white/40">
                #{r.standing ?? '?'} of {r.tournament_size ?? '?'} · {r.tournament ?? 'Tournament'} · {r.tournament_date ?? ''}
              </div>
            </div>
            <div className="w-48 shrink-0"><OwnedBar owned={r.owned_count} total={r.card_count} /></div>
            <div className="w-24 shrink-0 text-right">
              <div className="text-sm tabular-nums text-amber-200/90">{money(r.missing_cost)}</div>
              <div className="text-[10px] text-white/35">to finish</div>
            </div>
            <div className="hidden w-20 shrink-0 text-right text-[11px] tabular-nums text-white/35 lg:block">
              {money(r.deck_price)}
              <div className="text-[10px]">list total</div>
            </div>
          </button>
        ))}
        {visible.length === 0 && <p className="text-sm text-white/40">No list matches those filters.</p>}
      </div>
      {syncedAt && (
        <p className="mt-3 text-[11px] text-white/30">
          {rows.length} lists, synced {new Date(syncedAt).toLocaleDateString()}. Owned is matched by card
          name across printings; basic lands count as owned.
        </p>
      )}
      <div className="mt-2"><TopdeckSource revision={sourceRev} onStatus={onStatus} /></div>
    </div>
  )
}

// ---------------------------------------------------------------- deck view

function DeckView({
  open, onBack, onOpenDeck, onStatus
}: { open: Open; onBack: () => void; onOpenDeck: (id: string) => void; onStatus: (s: string | null) => void }): React.JSX.Element {
  const [deck, setDeck] = useState<MtgDeckDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [missingOnly, setMissingOnly] = useState(false)
  const hasLibrary = useContext(HasLibrary)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [zoomed, setZoomed] = useState(false)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [pane, setPane] = useState<'cards' | 'combos' | 'upgrades' | 'box'>('cards')
  // Card pictures or the compact text list; remembered per viewer.
  const [layout, setLayoutState] = useState<'grid' | 'list'>(() => {
    try { return localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid' } catch { return 'grid' }
  })
  const setLayout = (l: 'grid' | 'list'): void => {
    setLayoutState(l)
    try { localStorage.setItem(LAYOUT_KEY, l) } catch { /* private window */ }
  }
  const [hover, setHover] = useState<{ ext_id: string; name: string; rect: DOMRect } | null>(null)
  // The card whose printings are being chosen (double-click), and where it sits on screen.
  const [picking, setPicking] = useState<{ key: string; rect: DOMRect } | null>(null)
  useEffect(() => {
    if (!picking) return
    const close = (e: KeyboardEvent): void => { if (e.key === 'Escape') setPicking(null) }
    // Scrolling the page moves the card out from under the list; scrolling the list itself doesn't.
    const gone = (e: Event): void => {
      if (e.target instanceof Element && e.target.closest('[data-printing-pop]')) return
      setPicking(null)
    }
    window.addEventListener('keydown', close)
    window.addEventListener('scroll', gone, true)
    window.addEventListener('resize', gone)
    return () => {
      window.removeEventListener('keydown', close)
      window.removeEventListener('scroll', gone, true)
      window.removeEventListener('resize', gone)
    }
  }, [picking])
  // Bumped on every edit so the EDHREC panels re-score against the new list.
  const [revision, setRevision] = useState(0)
  const editable = open.kind === 'deck'
  const deckId = open.kind === 'deck' ? open.id : null

  const load = useCallback(async () => {
    try {
      const d = open.kind === 'deck'
        ? await window.atlis.mtg.deck(open.id)
        : open.kind === 'cedh' ? await window.atlis.mtg.cedhList(open.entryId) : await window.atlis.mtg.exploreDeck(open.ref)
      setDeck(d)
    } catch (e) {
      onStatus(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [open, onStatus])
  useEffect(() => { setLoading(true); void load() }, [load])

  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn()
      await load()
      setRevision((r) => r + 1)
    } catch (e) {
      onStatus(e instanceof Error ? e.message : String(e))
    }
  }

  const recsState = useDeckRecs(deckId, revision, pane === 'combos' || pane === 'upgrades')

  // Commander Brackets: what the list runs against each bracket's limits.
  const [bracket, setBracket] = useState<MtgDeckBracket | null>(null)
  const [bracketBusy, setBracketBusy] = useState(false)
  useEffect(() => {
    if (!deckId) { setBracket(null); return }
    let live = true
    setBracketBusy(true)
    window.atlis.mtg.deckBracket(deckId)
      .then((b) => { if (live) setBracket(b) })
      .catch(() => { if (live) setBracket(null) })
      .finally(() => { if (live) setBracketBusy(false) })
    return () => { live = false }
  }, [deckId, revision])

  /** Add cards to the 99; a previewed card that was added stops offering "Add". */
  const addCards = async (cards: PreviewCard[]): Promise<void> => {
    if (!deckId || !cards.length) return
    await act(async () => {
      for (const c of cards) {
        await window.atlis.mtg.deckSetCard(deckId, { name: c.name, ext_id: c.ext_id, quantity: 1, board: 'main' })
      }
    })
    const added = new Set(cards.map((c) => c.name))
    setPreview((p) => (p?.add && added.has(p.add.name) ? { ...p, add: undefined } : p))
    if (cards.length > 1) onStatus(`Added ${cards.map((c) => c.name).join(', ')}.`)
  }
  const previewOther = (c: PreviewCard): void => setPreview({ key: `rec:${c.name}`, name: c.name, ext_id: c.ext_id, add: c })

  const grouped = useMemo(() => {
    const out = new Map<Section, MtgDeckCardView[]>()
    for (const c of deck?.cards ?? []) {
      if (missingOnly && (c.basic || c.owned >= c.quantity)) continue
      const s = sectionOf(c)
      out.set(s, [...(out.get(s) ?? []), c])
    }
    for (const list of out.values()) list.sort((a, b) => (a.cmc ?? 99) - (b.cmc ?? 99) || a.name.localeCompare(b.name))
    return SECTIONS.filter((s) => out.has(s)).map((s) => [s, out.get(s) as MtgDeckCardView[]] as const)
  }, [deck, missingOnly])

  if (loading && !deck) {
    return <div className="flex items-center gap-2 p-6 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading deck…</div>
  }
  if (!deck) {
    return (
      <div className="p-6">
        <button onClick={onBack} className="mb-3 flex items-center gap-1 text-xs text-white/50 hover:text-white/80"><ArrowLeft className="h-3.5 w-3.5" /> Back</button>
        <p className="text-sm text-white/40">That deck no longer exists.</p>
      </div>
    )
  }

  const missing = deck.cards.filter((c) => !c.basic && c.owned < c.quantity)
  const copyList = async (onlyMissing: boolean): Promise<void> => {
    const lines = (onlyMissing ? missing : deck.cards).map((c) => `${onlyMissing ? c.quantity - c.owned : c.quantity} ${c.name}`)
    const text = onlyMissing ? lines.join('\n') : [
      'Commander', ...deck.cards.filter((c) => c.board === 'commander').map((c) => `1 ${c.name}`),
      '', 'Deck', ...deck.cards.filter((c) => c.board === 'main').map((c) => `${c.quantity} ${c.name}`)
    ].join('\n')
    await navigator.clipboard.writeText(text)
    onStatus(onlyMissing ? `Copied ${missing.length} missing card(s) — paste into TCGplayer’s Mass Entry.` : 'Decklist copied.')
  }

  const saveCedh = async (): Promise<void> => {
    if (open.kind === 'deck') return
    try {
      const d = open.kind === 'cedh' ? await window.atlis.mtg.cedhSaveDeck(open.entryId) : await window.atlis.mtg.exploreSaveDeck(open.ref)
      onStatus(`Saved to My decks as “${d.name}”.`)
      onOpenDeck(d.id)
    } catch (e) {
      onStatus(e instanceof Error ? e.message : String(e))
    }
  }

  const remove = async (): Promise<void> => {
    if (!deckId || !window.confirm(`Delete “${deck.name}”? Your owned cards are not touched.`)) return
    await window.atlis.mtg.deckDelete(deckId)
    onBack()
  }

  const commanderCount = deck.cards.filter((c) => c.board === 'commander').length
  const outside = deck.cards.filter((c) => !c.in_identity).length
  const target = 100

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <button onClick={onBack} className="flex items-center gap-1 rounded px-1.5 py-1 text-xs text-white/50 hover:bg-white/10 hover:text-white/80">
            <ArrowLeft className="h-3.5 w-3.5" /> Decks
          </button>
          {renaming != null ? (
            <input
              autoFocus
              value={renaming}
              onChange={(e) => setRenaming(e.target.value)}
              onBlur={() => { if (deckId) void act(() => window.atlis.mtg.deckRename(deckId, renaming)); setRenaming(null) }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null) }}
              className="rounded border border-violet-400/40 bg-white/[0.03] px-2 py-0.5 text-sm"
            />
          ) : (
            <h2 className="flex min-w-0 items-center gap-2 truncate text-sm font-medium">
              {deck.name}
              {editable && (
                <button onClick={() => setRenaming(deck.name)} title="Rename" className="text-white/30 hover:text-white/70"><Pencil className="h-3 w-3" /></button>
              )}
            </h2>
          )}
          <Pips identity={deck.color_identity} />
          <span className={`rounded px-1.5 py-0.5 text-[11px] ${KIND_LABEL[deck.kind].cls}`}>{KIND_LABEL[deck.kind].label}</span>
          <div className="ml-auto flex items-center gap-1.5">
            {deck.source_url && (
              <a href={deck.source_url} target="_blank" rel="noreferrer" title="Open the source list"
                className="rounded border border-white/10 p-1.5 text-white/40 hover:bg-white/10 hover:text-white/80">
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
            {open.kind !== 'deck' && (
              <button onClick={() => void saveCedh()} className="flex items-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/20 px-2 py-1 text-[11px] text-violet-100 hover:bg-violet-500/30">
                <Bookmark className="h-3 w-3" /> Save to my decks
              </button>
            )}
            {editable && (
              <button onClick={() => void remove()} title="Delete deck" className="rounded border border-white/10 p-1.5 text-white/40 hover:bg-red-500/20 hover:text-red-200">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Cards" value={`${deck.card_count}/${target}`} warn={deck.card_count !== target} />
          {hasLibrary && <Stat label="Owned" value={`${deck.owned_count} (${deck.card_count ? Math.round((deck.owned_count / deck.card_count) * 100) : 0}%)`} />}
          <Stat label="Deck value" value={money(deck.value)} />
          {hasLibrary && <Stat label="To finish" value={money(deck.missing_cost)} warn={deck.missing_cost > 0} />}
        </div>

        {(deck.note || outside > 0) && (
          <p className="mb-3 text-[11px] text-white/40">
            {deck.note}
            {outside > 0 && <span className="ml-1 text-red-300/80">{outside} card(s) fall outside the commander’s colours.</span>}
          </p>
        )}

        {editable && deckId && (
          <QuickAdd deck={deck}
            onAdd={(c) => void addCards([c]).then(() => onStatus(`Added ${c.name}.`))}
            onPreview={(c) => setPreview({ key: `quick:${c.name}`, name: c.name, ext_id: c.ext_id })} />
        )}

        {editable && (
          <div className="mb-3 flex items-center gap-1 border-b border-white/10">
            {([['cards', 'Cards'], ['combos', 'Combos'], ['upgrades', 'Upgrades'], ...(deck.kind === 'precon' ? [['box', 'From the box']] as const : [])] as const).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setPane(id)}
                className={`-mb-px border-b-2 px-3 py-1.5 text-xs ${
                  pane === id ? 'border-violet-400 text-violet-200' : 'border-transparent text-white/45 hover:text-white/80'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {pane === 'box' && deckId && (
          <PreconBuild deckId={deckId} revision={revision} activeName={preview?.name ?? null}
            onPreview={(c) => setPreview({ key: `box:${c.name}`, name: c.name, ext_id: c.ext_id })}
            onStatus={onStatus} />
        )}

        {(pane === 'combos' || pane === 'upgrades') && (
          <>
            <RecsState {...recsState} />
            {recsState.recs && !recsState.recs.note && (pane === 'combos' ? (
              <CombosPanel recs={recsState.recs} activeName={preview?.name ?? null} onPreview={previewOther}
                onAddMany={(cards) => void addCards(cards)} />
            ) : (
              <UpgradesPanel recs={recsState.recs} activeName={preview?.name ?? null} onPreview={previewOther}
                onAdd={(c) => void addCards([c])}
                onRemove={(name) => deckId && void act(() => window.atlis.mtg.deckSetCard(deckId, { name, quantity: 0, board: 'main' }))}
                onSwap={(cut, add) => deckId && void act(async () => {
                  await window.atlis.mtg.deckSetCard(deckId, { name: cut, quantity: 0, board: 'main' })
                  await window.atlis.mtg.deckSetCard(deckId, { name: add.name, ext_id: add.ext_id, quantity: 1, board: 'main' })
                  onStatus(`Swapped ${cut} for ${add.name}.`)
                })}
                onStatus={onStatus} />
            ))}
          </>
        )}

        {pane === 'cards' && (<>
        <div className="mb-2 flex items-center gap-2">
          {hasLibrary && <>
          <button
            onClick={() => setMissingOnly((v) => !v)}
            className={`rounded border px-2 py-1 text-[11px] ${
              missingOnly ? 'border-amber-400/50 bg-amber-500/20 text-amber-100' : 'border-white/10 text-white/45 hover:bg-white/10'
            }`}
          >
            Missing only ({missing.length})
          </button>
          <button onClick={() => void copyList(true)} disabled={!missing.length}
            className="flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-[11px] text-white/50 hover:bg-white/10 disabled:opacity-40">
            <Copy className="h-3 w-3" /> Copy missing
          </button>
          </>}
          <button onClick={() => void copyList(false)}
            className="flex items-center gap-1 rounded border border-white/10 px-2 py-1 text-[11px] text-white/50 hover:bg-white/10">
            <Copy className="h-3 w-3" /> Copy list
          </button>
          <div className="ml-auto flex overflow-hidden rounded border border-white/10">
            {([['grid', LayoutGrid, 'Card pictures — hover one to read it'], ['list', List, 'Compact list']] as const).map(([id, Icon, tip]) => (
              <button key={id} onClick={() => setLayout(id)} title={tip}
                className={`px-1.5 py-1 ${layout === id ? 'bg-violet-500/20 text-violet-200' : 'text-white/40 hover:bg-white/10'}`}>
                <Icon className="h-3.5 w-3.5" />
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-4">
          {grouped.map(([section, cards]) => (
            <div key={section}>
              <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-white/35">
                {section} <span className="text-white/25">{cards.reduce((n, c) => n + c.quantity, 0)}</span>
              </div>
              {layout === 'grid' ? (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(124px,1fr))] gap-2">
                  {cards.map((c) => (
                    <CardTile
                      key={`${c.board}:${c.name_key}`}
                      card={c}
                      flags={bracket?.flags[c.name_key]}
                      editable={editable}
                      active={preview?.key === c.name_key}
                      onPreview={() => setPreview({ key: c.name_key, name: c.name, ext_id: c.ext_id })}
                      onHover={(rect) => setHover(rect && c.ext_id ? { ext_id: c.ext_id, name: c.name, rect } : null)}
                      onPrintings={(rect) => { setHover(null); setPicking({ key: c.name_key, rect }) }}
                      onQty={(q) => deckId && void act(() => window.atlis.mtg.deckSetCard(deckId, { name: c.name, ext_id: c.ext_id, quantity: q, board: c.board }))}
                      onCrown={() => deckId && void act(() => window.atlis.mtg.deckMoveCard(deckId, c.name, c.board === 'commander' ? 'main' : 'commander'))}
                    />
                  ))}
                </div>
              ) : (
              <div className="divide-y divide-white/5 rounded-md border border-white/10 bg-white/[0.02]">
                {cards.map((c) => (
                  <CardRow
                    key={`${c.board}:${c.name_key}`}
                    card={c}
                    flags={bracket?.flags[c.name_key]}
                    editable={editable}
                    active={preview?.key === c.name_key}
                    onPreview={() => setPreview({ key: c.name_key, name: c.name, ext_id: c.ext_id })}
                    onPrintings={(rect) => setPicking({ key: c.name_key, rect })}
                    onQty={(q) => deckId && void act(() => window.atlis.mtg.deckSetCard(deckId, { name: c.name, ext_id: c.ext_id, quantity: q, board: c.board }))}
                    onCrown={() => deckId && void act(() => window.atlis.mtg.deckMoveCard(deckId, c.name, c.board === 'commander' ? 'main' : 'commander'))}
                  />
                ))}
              </div>
              )}
            </div>
          ))}
          {grouped.length === 0 && (
            <p className="text-sm text-white/40">{missingOnly ? 'Nothing missing — you own the whole list.' : 'No cards yet — add some from your collection.'}</p>
          )}
        </div>
        </>)}
      </div>

      {/* Sticks to the top of the scroll area with its own scrollbar, so the
          preview stays beside whatever row is clicked, however long the list. */}
      <aside className="space-y-4 lg:sticky lg:top-0 lg:max-h-[calc(100vh-9rem)] lg:self-start lg:overflow-y-auto lg:pr-1">
        {preview?.ext_id ? (
          <div className="mx-auto w-full max-w-[240px] space-y-2">
            <ProductThumb
              image={scryfallImage(preview.ext_id, 'normal')}
              alt={preview.name}
              size="lg"
              title="Click to enlarge"
              onClick={() => setZoomed(true)}
            />
            {preview.add && deckId && (
              <button
                onClick={() => preview.add && void addCards([preview.add])}
                className="flex w-full items-center justify-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/20 px-2 py-1 text-xs text-violet-100 hover:bg-violet-500/30"
              >
                <Plus className="h-3.5 w-3.5" /> Add to deck
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-md border border-dashed border-white/10 p-4 text-center text-[11px] text-white/30">
            Click a card to see it here.
          </div>
        )}
        {deckId && (
          <BracketPanel bracket={bracket} busy={bracketBusy}
            onPick={(name) => {
              const c = deck.cards.find((x) => x.name === name)
              if (c) setPreview({ key: c.name_key, name: c.name, ext_id: c.ext_id })
            }} />
        )}
        <Curve cards={deck.cards} />
        {editable && deckId && (
          <CardPicker
            deck={deck}
            commanderCount={commanderCount}
            activeKey={preview?.key ?? null}
            onPreview={(o) => {
              const card = { name: o.name, ext_id: o.ext_source === 'scryfall' ? o.ext_id : null }
              setPreview({ key: `pick:${o.id}`, ...card, add: card })
            }}
            onAdd={(o) => void addCards([{ name: o.name, ext_id: o.ext_source === 'scryfall' ? o.ext_id : null }])}
          />
        )}
      </aside>
      {hover && layout === 'grid' && !picking && <HoverZoom {...hover} />}
      {picking && (() => {
        const c = deck.cards.find((x) => x.name_key === picking.key)
        if (!c || c.printings.length < 2) return null
        const W = 264
        const r = picking.rect
        const left = Math.max(8, Math.min(r.left + r.width / 2 - W / 2, window.innerWidth - W - 8))
        const above = r.top > (c.quantity > 1 ? 340 : 190)
        return (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setPicking(null)} />
            <div className="fixed z-50 drop-shadow-[0_12px_30px_rgba(0,0,0,0.7)]"
              style={above ? { left, width: W, bottom: window.innerHeight - r.top + 6 } : { left, width: W, top: r.bottom + 6 }}>
              <PrintingPicker
                card={c}
                shown={c.ext_id ?? ''}
                canSet={editable && !!deckId}
                onSplit={(split) => deckId && void act(() => window.atlis.mtg.deckSetPrintings(deckId, c.name, c.board, split))}
                onPick={(p) => {
                  setPreview({ key: c.name_key, name: c.name, ext_id: p.ext_id })
                  // A row of several copies is dressed by count (onSplit), not by picking one.
                  if (editable && deckId && c.quantity === 1 && p.ext_id !== c.ext_id) {
                    void act(() => window.atlis.mtg.deckSetCard(deckId, { name: c.name, ext_id: p.ext_id, quantity: c.quantity, board: c.board }))
                  }
                }}
              />
            </div>
          </>
        )
      })()}
      {zoomed && preview?.ext_id && (() => {
        const large = scryfallImage(preview.ext_id, 'large')
        return large ? <ImageZoom image={large} name={preview.name} onClose={() => setZoomed(false)} /> : null
      })()}
    </div>
  )
}

const LAYOUT_KEY = 'atlis.deck.layout'

const FLAG_INFO: Record<MtgBracketFlag, { tag: string; label: string; cls: string }> = {
  gc: { tag: 'GC', label: 'Game Changer', cls: 'bg-amber-400/90 text-black' },
  combo: { tag: '∞', label: 'Piece of a two-card combo in this list', cls: 'bg-fuchsia-500/90 text-white' },
  mld: { tag: 'MLD', label: 'Mass land denial (by its text)', cls: 'bg-red-500/90 text-white' },
  turns: { tag: '+T', label: 'Extra turn (by its text)', cls: 'bg-sky-500/90 text-white' },
  tutor: { tag: 'TU', label: 'Tutor (by its text)', cls: 'bg-violet-500/90 text-white' }
}

/** Small tags for the bracket limits a card counts toward. */
export function FlagTags({ flags }: { flags?: MtgBracketFlag[] }): React.JSX.Element | null {
  if (!flags?.length) return null
  return (
    <span className="flex shrink-0 gap-0.5">
      {flags.map((f) => (
        <span key={f} title={FLAG_INFO[f].label} className={`rounded px-1 text-[9px] font-bold leading-[14px] shadow ${FLAG_INFO[f].cls}`}>{FLAG_INFO[f].tag}</span>
      ))}
    </span>
  )
}

const BRACKET_NAMES = ['', 'Exhibition', 'Core', 'Upgraded', 'Optimized', 'cEDH']

/**
 * The deck against the Commander Brackets: the lowest bracket it fits and
 * what puts it there, limit by limit. Brackets are WotC's guide for matching
 * decks at a table, not legality.
 */
export function BracketPanel({ bracket: b, busy, onPick }: {
  bracket: MtgDeckBracket | null; busy: boolean; onPick: (name: string) => void
}): React.JSX.Element {
  if (!b) {
    return (
      <div className="rounded-md border border-white/10 bg-white/[0.02] p-3 text-[11px] text-white/35">
        {busy ? <span className="flex items-center gap-1.5"><Loader2 className="h-3 w-3 animate-spin" /> Checking bracket limits…</span> : 'Bracket check unavailable (Scryfall unreachable?).'}
      </div>
    )
  }
  const gc = b.gameChangers.length
  const names = (list: Array<{ name: string }>): React.JSX.Element => (
    <span className="text-white/55">
      {list.map((c, i) => (
        <span key={c.name}>{i > 0 && ', '}<button onClick={() => onPick(c.name)} className="hover:text-violet-200 hover:underline">{c.name}</button></span>
      ))}
    </span>
  )
  const Row = ({ flag, label, count, limit, children }: { flag: MtgBracketFlag; label: string; count: number | null; limit: string; children?: React.ReactNode }): React.JSX.Element => (
    <div className="py-1.5">
      <div className="flex items-center gap-1.5">
        <FlagTags flags={[flag]} />
        <span className="flex-1 text-white/75">{label}</span>
        <span className={`tabular-nums ${count ? 'text-white/85' : 'text-white/30'}`}>{count ?? '—'}</span>
      </div>
      <div className="mt-0.5 pl-1 text-[10px] text-white/35">{limit}</div>
      {children && <div className="mt-0.5 pl-1 text-[10.5px] leading-snug">{children}</div>}
    </div>
  )
  return (
    <div className="rounded-md border border-white/10 bg-white/[0.02] p-3 text-[11px]">
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[10px] font-medium uppercase tracking-wide text-white/40">Commander bracket</span>
        <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-violet-100"
          title="The lowest bracket this list fits by the bracket limits; you can always play it higher.">
          Bracket {b.minBracket}+ · {BRACKET_NAMES[b.minBracket]}
        </span>
      </div>
      <div className="divide-y divide-white/5">
        <Row flag="gc" label="Game Changers" count={gc} limit="Brackets 1–2: none · Bracket 3: up to 3 · 4–5: any">
          {gc > 0 && names(b.gameChangers)}
        </Row>
        <Row flag="combo" label="Two-card combos" count={b.combos ? b.combos.length : null} limit="1–2: none · 3: none that win early · 4–5: any">
          {b.combos == null
            ? <span className="text-white/30">EDHREC unreachable — not checked.</span>
            : b.combos.map((c) => (
              <div key={c.pieces.join('+')} className="text-white/55">
                <button onClick={() => onPick(c.pieces[0])} className="hover:text-violet-200 hover:underline">{c.pieces[0]}</button> +{' '}
                <button onClick={() => onPick(c.pieces[1])} className="hover:text-violet-200 hover:underline">{c.pieces[1]}</button>
                {c.results[0] && <span className="text-white/30"> — {c.results[0]}</span>}
              </div>
            ))}
        </Row>
        <Row flag="mld" label="Mass land denial" count={b.landDenial.length} limit="1–3: none · 4–5: any">
          {b.landDenial.length > 0 && names(b.landDenial)}
        </Row>
        <Row flag="turns" label="Extra turns" count={b.extraTurns.length} limit="1: none · 2–3: a few, never chained · 4–5: any">
          {b.extraTurns.length > 0 && names(b.extraTurns)}
        </Row>
        <Row flag="tutor" label="Tutors" count={b.tutors.length} limit="1–2: sparse · 3+: any">
          {b.tutors.length > 0 && names(b.tutors)}
        </Row>
      </div>
      {b.reasons.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[10.5px] leading-snug text-amber-200/80">
          {b.reasons.map((r) => <li key={r}>{r}</li>)}
        </ul>
      )}
      <p className="mt-2 text-[10px] leading-snug text-white/30">
        Game Changers are Scryfall’s copy of the official list. The rest are read from card text, so check them. Brackets are a guide for matching decks at a table, not a legality rule.
        {b.unknown.length > 0 && ` Not checked (not found on Scryfall): ${b.unknown.join(', ')}.`}
      </p>
    </div>
  )
}

/** A card's picture: Scryfall's CDN, then its API redirect, then the name on a blank card. */
export function CardImg({ extId, name, className = '' }: { extId: string | null; name: string; className?: string }): React.JSX.Element {
  const img = extId ? scryfallImage(extId, 'normal') : null
  const [stage, setStage] = useState(0)
  useEffect(() => setStage(0), [extId])
  const src = !img ? null : stage === 0 ? img.src : stage === 1 ? img.fallback : null
  return src ? (
    <img src={src} alt={name} loading="lazy" draggable={false} onError={() => setStage((n) => n + 1)}
      className={`block aspect-[5/7] w-full rounded-[6%/4.3%] bg-white/[0.05] object-cover ${className}`} />
  ) : (
    <div className={`flex aspect-[5/7] w-full items-start rounded-[6%/4.3%] border border-white/10 bg-gradient-to-b from-[#26262f] to-[#15151b] p-2 text-[11px] font-medium text-white/70 ${className}`}>{name}</div>
  )
}

/**
 * One card of the deck as a picture. Hovering shows it big enough to read
 * (HoverZoom); clicking puts it in the side preview, as a list row does.
 */
function CardTile({
  card: c, flags, editable, active, onPreview, onHover, onPrintings, onQty, onCrown
}: {
  card: MtgDeckCardView
  flags?: MtgBracketFlag[]
  editable: boolean
  active: boolean
  onPreview: () => void
  onHover: (rect: DOMRect | null) => void
  /** Double-click: choose among the printings held. */
  onPrintings: (rect: DOMRect) => void
  onQty: (q: number) => void
  onCrown: () => void
}): React.JSX.Element {
  const have = Math.min(c.owned, c.quantity)
  const hasLibrary = useContext(HasLibrary)
  const status = !hasLibrary || c.basic || have >= c.quantity ? 'owned' : have > 0 ? 'partial' : 'missing'
  return (
    <div className="group relative" onMouseEnter={(e) => onHover(e.currentTarget.getBoundingClientRect())} onMouseLeave={() => onHover(null)}>
      <button onClick={onPreview}
        onDoubleClick={(e) => { if (c.printings.length > 1) onPrintings(e.currentTarget.getBoundingClientRect()) }}
        className={`block w-full rounded-[7px] ${active ? 'ring-2 ring-violet-400' : !c.in_identity ? 'ring-2 ring-red-400/70' : ''}`}
        title={c.in_identity ? undefined : 'Outside the commander’s colour identity'}>
        <CardImg extId={c.ext_id} name={c.name} className={status === 'missing' ? 'opacity-55 saturate-50' : ''} />
      </button>
      {!!flags?.length && <span className="pointer-events-none absolute right-1 top-[14%]"><FlagTags flags={flags} /></span>}
      {c.quantity > 1 && (
        <span className="pointer-events-none absolute left-1 top-[14%] rounded bg-black/80 px-1.5 text-[11px] font-semibold tabular-nums text-white">×{c.quantity}</span>
      )}
      <div className="mt-1 flex items-center gap-1 text-[10px]">
        {hasLibrary && <span title={status === 'owned' ? `Owned (${c.owned})` : status === 'partial' ? `Own ${have} of ${c.quantity}` : 'Not owned'}
          className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full ${
            status === 'owned' ? 'bg-emerald-500/25 text-emerald-300' : status === 'partial' ? 'bg-amber-500/25 text-amber-200' : 'bg-red-500/20 text-red-300'}`}>
          {status === 'owned' ? <Check className="h-2 w-2" /> : <X className="h-2 w-2" />}
        </span>}
        {c.other_decks.length > 0 && (
          <span title={`Also in: ${c.other_decks.join(', ')}`} className="rounded bg-white/5 px-1 text-white/40">+{c.other_decks.length}</span>
        )}
        <OverCommitted card={c} />
        <PrintingCount card={c} />
        <span className={`ml-auto tabular-nums ${status === 'owned' ? 'text-white/35' : 'text-amber-200/80'}`}>{c.basic ? '' : money(c.price)}</span>
      </div>
      {editable && (
        <span className="absolute inset-x-1 bottom-6 flex justify-center gap-0.5 rounded-md bg-black/80 p-0.5 opacity-0 shadow-lg transition-opacity group-hover:opacity-100">
          <button onClick={onCrown} title={c.board === 'commander' ? 'Move to the 99' : 'Make commander'}
            className={`rounded p-1 hover:bg-white/15 ${c.board === 'commander' ? 'text-amber-300' : 'text-white/60'}`}><Crown className="h-3 w-3" /></button>
          {c.board === 'main' && (
            <>
              <button onClick={() => onQty(c.quantity - 1)} title="One fewer" className="rounded p-1 text-white/60 hover:bg-white/15"><Minus className="h-3 w-3" /></button>
              <button onClick={() => onQty(c.quantity + 1)} title="One more" className="rounded p-1 text-white/60 hover:bg-white/15"><Plus className="h-3 w-3" /></button>
            </>
          )}
          <button onClick={() => onQty(0)} title="Remove" className="rounded p-1 text-white/60 hover:bg-red-500/30 hover:text-red-200"><Trash2 className="h-3 w-3" /></button>
        </span>
      )}
    </div>
  )
}

/** Marks a card you hold in more than one printing: double-click it to choose. */
function PrintingCount({ card: c }: { card: MtgDeckCardView }): React.JSX.Element | null {
  if (c.printings.length < 2) return null
  return (
    <span title={`You hold ${c.printings.length} printings \u2014 double-click the card to choose which this deck uses`}
      className="flex shrink-0 items-center gap-0.5 rounded bg-violet-500/15 px-1 text-[10px] text-violet-200">
      <Layers className="h-2.5 w-2.5" />{c.printings.length}
    </span>
  )
}

const FINISH_LABEL: Record<string, string> = { nonfoil: 'Regular', foil: 'Foil', etched: 'Etched foil', surgefoil: 'Surge foil' }

/**
 * The printings you hold of the selected card, as a strip of small cards
 * above the preview. Clicking one makes it the copy this deck uses — its
 * picture here and on the game table, and the copy the Owned tab counts as
 * sitting in this deck.
 */
function PrintingPicker({ card: c, shown, canSet, onPick, onSplit }: {
  card: MtgDeckCardView; shown: string; canSet: boolean
  onPick: (p: MtgOwnedPrinting) => void
  onSplit: (split: Array<{ ext_id: string; qty: number }>) => void
}): React.JSX.Element {
  const at = c.printings.find((p) => p.ext_id === shown) ?? c.printings.find((p) => p.current)
  const finishes = (p: MtgOwnedPrinting): string =>
    p.finishes.map((f) => `${f.qty}\u00D7 ${FINISH_LABEL[f.variant] ?? f.variant}`).join(', ')
  const where = (p: MtgOwnedPrinting): string =>
    p.elsewhere.length ? `In ${p.elsewhere.map((d) => (d.qty > 1 ? `${d.deck} (${d.qty})` : d.deck)).join(', ')}` : ''
  const label = (p: MtgOwnedPrinting): string => `${p.set_name ?? 'Unknown set'}${p.collector_number ? ` #${p.collector_number}` : ''}`

  // Several copies in the deck (basic lands, mostly): say how many of each printing.
  if (canSet && c.quantity > 1) {
    const chosen = c.printings.reduce((n, p) => n + p.used, 0)
    const room = c.quantity - chosen
    const set = (p: MtgOwnedPrinting, qty: number): void =>
      onSplit(c.printings.map((x) => ({ ext_id: x.ext_id, qty: x.ext_id === p.ext_id ? qty : x.used })).filter((x) => x.qty > 0))
    const step = 'rounded p-0.5 text-white/60 hover:bg-white/15 disabled:opacity-25 disabled:hover:bg-transparent'
    return (
      <div data-printing-pop className="rounded-md border border-white/15 bg-[#1b1b22] p-2">
        <div className="mb-1.5 flex items-baseline justify-between gap-2 text-[10px] text-white/40">
          <span className="truncate uppercase tracking-wide">Your printings of {c.name}</span>
          <span className={`shrink-0 tabular-nums ${room === 0 ? 'text-emerald-300/80' : ''}`}>{chosen} of {c.quantity} picked</span>
        </div>
        <div className="max-h-[260px] space-y-1 overflow-y-auto pr-0.5">
          {c.printings.map((p) => {
            const img = scryfallImage(p.ext_id, 'small')
            const max = Math.min(p.copies, p.used + room)
            return (
              <div key={p.ext_id} className={`flex items-center gap-1.5 rounded p-1 ${p.used > 0 ? 'bg-violet-500/10' : ''}`}>
                <button onClick={() => onPick(p)} title="Show this printing in the side panel" className="w-7 shrink-0">
                  {img
                    ? <img src={img.src} alt="" draggable={false} loading="lazy" className="block aspect-[5/7] w-full rounded-[3px] object-cover" />
                    : <span className="block aspect-[5/7] w-full rounded-[3px] bg-white/10" />}
                </button>
                <div className="min-w-0 flex-1 text-[10.5px] leading-snug">
                  <div className="truncate text-white/80" title={label(p)}>{label(p)}</div>
                  <div className="truncate text-white/40" title={`${finishes(p)}${where(p) ? `\n${where(p)}` : ''}`}>
                    {finishes(p)}{p.price != null ? ` \u00B7 ${money(p.price)}` : ''}
                    {p.elsewhere.length > 0 && <span className="text-amber-200/80"> {'\u00B7'} {where(p)}</span>}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button className={step} disabled={p.used <= 0} onClick={() => set(p, p.used - 1)} title="One fewer"><Minus className="h-3 w-3" /></button>
                  <span className={`w-5 text-center text-[11px] tabular-nums ${p.used > 0 ? 'text-violet-100' : 'text-white/35'}`}>{p.used}</span>
                  <button className={step} disabled={p.used >= max} onClick={() => set(p, p.used + 1)} title="One more"><Plus className="h-3 w-3" /></button>
                  <button
                    disabled={p.used >= max}
                    onClick={() => set(p, max)}
                    title={`Use as many as fit (you hold ${p.copies})`}
                    className="ml-0.5 rounded border border-white/10 px-1 text-[9px] uppercase text-white/45 hover:bg-white/10 disabled:opacity-25 disabled:hover:bg-transparent"
                  >
                    max
                  </button>
                </div>
              </div>
            )
          })}
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] leading-snug text-white/35">
          <span>{room > 0 ? `${room} left as any ${c.name}.` : 'Every copy is picked.'}</span>
          {chosen > 0 && <button onClick={() => onSplit([])} className="shrink-0 text-white/45 hover:text-white/80 hover:underline">Clear</button>}
        </div>
      </div>
    )
  }

  return (
    <div data-printing-pop className="rounded-md border border-white/15 bg-[#1b1b22] p-2">
      <div className="mb-1.5 flex items-baseline justify-between text-[10px] text-white/40">
        <span className="uppercase tracking-wide">Your printings of {c.name}</span>
        <span className="tabular-nums">{c.printings.length}</span>
      </div>
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {c.printings.map((p) => {
          const shiny = p.finishes.some((f) => f.variant !== 'nonfoil')
          const taken = p.elsewhere.reduce((n, d) => n + d.qty, 0) >= p.copies
          const img = scryfallImage(p.ext_id, 'small')
          return (
            <button
              key={p.ext_id}
              onClick={() => onPick(p)}
              title={[
                label(p),
                finishes(p),
                p.price != null ? money(p.price) : '',
                where(p),
                canSet ? (p.current ? 'This deck uses this one' : 'Click to use this one in the deck') : ''
              ].filter(Boolean).join('\n')}
              className={`relative w-[46px] shrink-0 rounded-[4px] ${p.current ? 'ring-2 ring-violet-400' : 'opacity-75 ring-1 ring-white/10 hover:opacity-100 hover:ring-white/40'}`}
            >
              {img
                ? <img src={img.src} alt="" draggable={false} loading="lazy" className="block aspect-[5/7] w-full rounded-[4px] object-cover" />
                : <span className="block aspect-[5/7] w-full rounded-[4px] bg-white/10" />}
              {shiny && <span className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-gradient-to-br from-amber-200 via-fuchsia-300 to-sky-300 shadow" />}
              {taken && <span className="absolute left-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-red-400 shadow" />}
              <span className="absolute inset-x-0 bottom-0 truncate rounded-b-[4px] bg-black/75 px-0.5 text-center text-[8px] uppercase leading-[11px] text-white/80">
                {p.set_code ?? '?'}{p.copies > 1 ? ` \u00D7${p.copies}` : ''}
              </span>
            </button>
          )
        })}
      </div>
      {at && (
        <div className="mt-1 text-[10.5px] leading-snug text-white/55">
          <div className="truncate text-white/75">{label(at)}</div>
          <div>{finishes(at)}{at.price != null ? ` \u00B7 ${money(at.price)}` : ''}</div>
          {at.elsewhere.length > 0 && <div className="text-amber-200/80">{where(at)}{at.current ? ' \u2014 this deck wants it too' : ''}</div>}
        </div>
      )}
    </div>
  )
}

/**
 * You own the card, but not enough copies for every deck that lists it: this
 * deck's tick is only true while the copy isn't sitting in another one.
 */
function OverCommitted({ card: c }: { card: MtgDeckCardView }): React.JSX.Element | null {
  if (c.basic || c.owned <= 0 || c.needed_all <= c.owned) return null
  return (
    <span
      title={`You own ${c.owned}; your decks list ${c.needed_all} between them (also in: ${c.other_decks.join(', ') || 'none'}). ${c.needed_all - c.owned} short.`}
      className="shrink-0 rounded bg-red-500/15 px-1 text-[10px] text-red-200"
    >
      {c.owned}/{c.needed_all}
    </span>
  )
}

/** The hovered card, big enough to read, beside the tile (left of it near the right edge). */
export function HoverZoom({ ext_id, name, rect }: { ext_id: string; name: string; rect: DOMRect }): React.JSX.Element {
  const W = 300
  const H = Math.round(W * 7 / 5)
  const gap = 12
  const left = rect.right + gap + W <= window.innerWidth ? rect.right + gap : Math.max(8, rect.left - gap - W)
  const top = Math.max(8, Math.min(rect.top + rect.height / 2 - H / 2, window.innerHeight - H - 8))
  return (
    <div className="pointer-events-none fixed z-50 drop-shadow-[0_12px_30px_rgba(0,0,0,0.7)]" style={{ left, top, width: W }}>
      <CardImg extId={ext_id} name={name} />
    </div>
  )
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }): React.JSX.Element {
  return (
    <div className="rounded-md border border-white/10 bg-white/[0.03] px-3 py-2">
      <div className="text-[10px] uppercase tracking-wide text-white/35">{label}</div>
      <div className={`text-sm tabular-nums ${warn ? 'text-amber-200' : ''}`}>{value}</div>
    </div>
  )
}

function CardRow({
  card: c, flags, editable, active, onPreview, onPrintings, onQty, onCrown
}: {
  card: MtgDeckCardView
  flags?: MtgBracketFlag[]
  editable: boolean
  active: boolean
  onPreview: () => void
  onPrintings: (rect: DOMRect) => void
  onQty: (q: number) => void
  onCrown: () => void
}): React.JSX.Element {
  const have = Math.min(c.owned, c.quantity)
  const hasLibrary = useContext(HasLibrary)
  const status = !hasLibrary || c.basic || have >= c.quantity ? 'owned' : have > 0 ? 'partial' : 'missing'
  return (
    <div className={`group flex items-center gap-2 px-2 py-1 text-sm ${active ? 'bg-violet-500/10' : 'hover:bg-white/[0.03]'}`}>
      <span className="w-5 shrink-0 text-right text-[11px] tabular-nums text-white/40">{c.quantity}</span>
      {hasLibrary && <span
        title={status === 'owned' ? `Owned (${c.owned})` : status === 'partial' ? `Own ${have} of ${c.quantity}` : 'Not owned'}
        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
          status === 'owned' ? 'bg-emerald-500/25 text-emerald-300' : status === 'partial' ? 'bg-amber-500/25 text-amber-200' : 'bg-red-500/20 text-red-300'
        }`}
      >
        {status === 'owned' ? <Check className="h-2.5 w-2.5" /> : <X className="h-2.5 w-2.5" />}
      </span>}
      <button onClick={onPreview}
        onDoubleClick={(e) => { if (c.printings.length > 1) onPrintings(e.currentTarget.getBoundingClientRect()) }}
        className={`min-w-0 flex-1 truncate text-left ${c.in_identity ? '' : 'text-red-300'}`}
        title={c.in_identity ? c.type_line ?? '' : 'Outside the commander’s colour identity'}>
        {c.name}
      </button>
      <FlagTags flags={flags} />
      {c.other_decks.length > 0 && (
        <span title={`Also in: ${c.other_decks.join(', ')}`} className="shrink-0 rounded bg-white/5 px-1 text-[10px] text-white/40">
          +{c.other_decks.length} deck{c.other_decks.length > 1 ? 's' : ''}
        </span>
      )}
      <OverCommitted card={c} />
      <PrintingCount card={c} />
      <span className="w-14 shrink-0 text-right font-mono text-[10px] text-white/35">{shortCost(c.mana_cost)}</span>
      <span className={`w-16 shrink-0 text-right text-[11px] tabular-nums ${status === 'owned' ? 'text-white/35' : 'text-amber-200/80'}`}>
        {c.basic ? '' : money(c.price)}
      </span>
      {editable && (
        <span className="flex w-[72px] shrink-0 items-center justify-end gap-0.5 opacity-0 group-hover:opacity-100">
          <button onClick={onCrown} title={c.board === 'commander' ? 'Move to the 99' : 'Make commander'}
            className={`rounded p-0.5 hover:bg-white/10 ${c.board === 'commander' ? 'text-amber-300' : 'text-white/40'}`}>
            <Crown className="h-3 w-3" />
          </button>
          {c.board === 'main' && (
            <>
              <button onClick={() => onQty(c.quantity - 1)} title="One fewer" className="rounded p-0.5 text-white/40 hover:bg-white/10"><Minus className="h-3 w-3" /></button>
              <button onClick={() => onQty(c.quantity + 1)} title="One more" className="rounded p-0.5 text-white/40 hover:bg-white/10"><Plus className="h-3 w-3" /></button>
            </>
          )}
          <button onClick={() => onQty(0)} title="Remove" className="rounded p-0.5 text-white/40 hover:bg-red-500/20 hover:text-red-200"><Trash2 className="h-3 w-3" /></button>
        </span>
      )}
    </div>
  )
}

/** Mana curve of the non-land cards, plus the land count. */
function Curve({ cards }: { cards: MtgDeckCardView[] }): React.JSX.Element {
  const buckets = [0, 0, 0, 0, 0, 0, 0, 0]
  let lands = 0
  for (const c of cards) {
    if (c.board === 'commander') continue
    if (/\bLand\b/.test((c.type_line ?? '').split(' // ')[0])) { lands += c.quantity; continue }
    if (c.cmc == null) continue
    buckets[Math.min(7, Math.floor(c.cmc))] += c.quantity
  }
  const max = Math.max(1, ...buckets)
  const spells = buckets.reduce((a, b) => a + b, 0)
  const avg = spells ? buckets.reduce((s, n, i) => s + n * i, 0) / spells : 0
  return (
    <div className="rounded-md border border-white/10 bg-white/[0.03] p-3">
      <div className="mb-2 flex items-baseline justify-between text-[11px] text-white/40">
        <span className="uppercase tracking-wide">Mana curve</span>
        <span className="tabular-nums">{lands} lands · avg {avg.toFixed(2)}</span>
      </div>
      <div className="flex h-20 items-end gap-1">
        {buckets.map((n, i) => (
          <div key={i} className="flex flex-1 flex-col items-center justify-end gap-0.5">
            <span className="text-[9px] tabular-nums text-white/40">{n || ''}</span>
            <div className="w-full rounded-sm bg-violet-400/60" style={{ height: `${(n / max) * 56}px` }} />
            <span className="text-[9px] text-white/35">{i === 7 ? '7+' : i}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

interface QuickHit { name: string; ext_id: string | null; owned: boolean; fits: boolean; cost: string | null }

/**
 * Type a card, press Enter, it's in the deck. Cards you own come first; under
 * them, any other card by that name from Scryfall, marked as not owned — a
 * list is allowed to hold cards you're only trying out, and the deck's Owned
 * and To-finish numbers keep saying which those are. Unlike the picker in the
 * side column this does not hide cards outside the commander's colours; it
 * flags them, because "why isn't it listed" is worse than a red dot.
 */
function QuickAdd({ deck, onAdd, onPreview }: {
  deck: MtgDeckDetail
  onAdd: (c: PreviewCard) => void
  onPreview: (c: PreviewCard) => void
}): React.JSX.Element {
  const [owned, setOwned] = useState<MtgOwnedItem[]>([])
  const [query, setQuery] = useState('')
  const [names, setNames] = useState<string[]>([])
  const [at, setAt] = useState(0)
  const [open, setOpen] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { void window.atlis.mtg.owned().then(setOwned).catch(() => undefined) }, [])

  // Scryfall's type-ahead, a beat after the last keystroke.
  const q = query.trim().toLowerCase()
  useEffect(() => {
    if (q.length < 2) { setNames([]); return }
    let live = true
    const t = setTimeout(() => {
      void window.atlis.mtg.cardNames(q).then((n) => { if (live) setNames(n) }).catch(() => undefined)
    }, 220)
    return () => { live = false; clearTimeout(t) }
  }, [q])

  const front = (n: string): string => n.split(' // ')[0].toLowerCase()
  const inDeck = useMemo(() => new Set(deck.cards.map((c) => front(c.name))), [deck])
  const hits = useMemo<QuickHit[]>(() => {
    if (q.length < 2) return []
    const seen = new Set<string>()
    const mine: QuickHit[] = owned
      .filter((o) => o.category === 'mtg_card' && o.name.toLowerCase().includes(q) && !inDeck.has(front(o.name)))
      .sort((a, b) => Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)) || a.name.localeCompare(b.name))
      .filter((o) => (seen.has(front(o.name)) ? false : (seen.add(front(o.name)), true)))
      .slice(0, 8)
      .map((o) => ({
        name: o.name, ext_id: o.ext_source === 'scryfall' ? o.ext_id : null, owned: true, cost: o.mana_cost,
        fits: !deck.color_identity || fitsIdentity(o.color_identity, deck.color_identity)
      }))
    const rest: QuickHit[] = names
      .filter((n) => !seen.has(front(n)) && !inDeck.has(front(n)))
      .slice(0, 8)
      .map((n) => ({ name: n, ext_id: null, owned: false, fits: true, cost: null }))
    return [...mine, ...rest]
  }, [q, owned, names, inDeck, deck.color_identity])
  useEffect(() => setAt(0), [q])

  const add = (h: QuickHit | undefined): void => {
    if (!h) return
    onAdd({ name: h.name, ext_id: h.ext_id })
    setQuery('')
    setNames([])
    input.current?.focus()
  }
  const already = q.length >= 2 && hits.length === 0 && [...inDeck].some((n) => n.includes(q))

  return (
    <div className="relative mb-3">
      <Plus className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-violet-300/70" />
      <input
        ref={input}
        value={query}
        onChange={(e) => { setQuery(e.target.value); setOpen(true) }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(hits.length - 1, i + 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(0, i - 1)) }
          else if (e.key === 'Enter') { e.preventDefault(); add(hits[at]) }
          else if (e.key === 'Escape') { setQuery(''); setOpen(false) }
        }}
        placeholder="Add a card — type its name and press Enter (your collection first, then any card)"
        className="w-full rounded-md border border-violet-400/25 bg-white/[0.03] py-1.5 pl-8 pr-2 text-sm placeholder:text-white/30 focus:border-violet-400/60 focus:outline-none"
      />
      {open && q.length >= 2 && (
        <div className="absolute inset-x-0 top-full z-30 mt-1 max-h-[340px] overflow-y-auto rounded-md border border-white/10 bg-[#16161d] py-1 shadow-xl">
          {hits.map((h, i) => (
            <div
              key={`${h.owned ? 'o' : 's'}:${h.name}`}
              role="option"
              aria-selected={i === at}
              // mousedown, not click: the input's blur would close the list first.
              onMouseDown={(e) => { e.preventDefault(); add(h) }}
              onMouseEnter={() => { setAt(i); if (h.ext_id) onPreview({ name: h.name, ext_id: h.ext_id }) }}
              className={`flex cursor-pointer items-center gap-2 px-2.5 py-1 text-sm ${i === at ? 'bg-violet-500/20' : ''}`}
            >
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${h.owned ? 'bg-emerald-400' : 'bg-white/20'}`} />
              <span className="min-w-0 flex-1 truncate">{h.name}</span>
              {!h.fits && <span className="shrink-0 rounded bg-red-500/15 px-1 text-[10px] text-red-200" title="Outside the commander’s colour identity">off-colour</span>}
              {h.cost && <span className="shrink-0 font-mono text-[10px] text-white/30">{shortCost(h.cost)}</span>}
              <span className={`w-16 shrink-0 text-right text-[10px] ${h.owned ? 'text-emerald-300/80' : 'text-amber-200/70'}`}>{h.owned ? 'owned' : 'not owned'}</span>
            </div>
          ))}
          {hits.length === 0 && (
            <p className="px-2.5 py-1.5 text-[11px] text-white/40">
              {already ? 'Already in this deck.' : 'No card by that name yet — keep typing.'}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Add cards from Owned. Only singles legal under the commander's identity are
 * offered (colourless always fits), each name once however many printings
 * are held, and cards already in the deck drop out.
 */
function CardPicker({
  deck, commanderCount, activeKey, onPreview, onAdd
}: {
  deck: MtgDeckDetail
  commanderCount: number
  activeKey: string | null
  onPreview: (o: MtgOwnedItem) => void
  onAdd: (o: MtgOwnedItem) => void
}): React.JSX.Element {
  const [owned, setOwned] = useState<MtgOwnedItem[]>([])
  const [query, setQuery] = useState('')
  const [type, setType] = useState<string>('')
  useEffect(() => { void window.atlis.mtg.owned().then(setOwned) }, [])

  const inDeck = useMemo(() => new Set(deck.cards.map((c) => c.name.split(' // ')[0].toLowerCase())), [deck])
  const pool = useMemo(() => {
    const q = query.trim().toLowerCase()
    const seen = new Set<string>()
    return owned
      .filter((o) => o.category === 'mtg_card' && o.color_identity != null)
      .filter((o) => !commanderCount || fitsIdentity(o.color_identity, deck.color_identity))
      .filter((o) => !inDeck.has(o.name.split(' // ')[0].toLowerCase()))
      .filter((o) => !type || new RegExp(`\\b${type}\\b`).test(o.type_line ?? ''))
      .filter((o) => !q || `${o.name} ${o.type_line ?? ''}`.toLowerCase().includes(q))
      .sort((a, b) => (b.cedh_play_rate ?? 0) - (a.cedh_play_rate ?? 0) || a.name.localeCompare(b.name))
      .filter((o) => (seen.has(o.name) ? false : (seen.add(o.name), true)))
      .slice(0, 150)
  }, [owned, query, type, inDeck, deck.color_identity, commanderCount])

  return (
    <div className="rounded-md border border-white/10 bg-white/[0.03] p-3">
      <div className="mb-2 text-[11px] uppercase tracking-wide text-white/40">Add from your collection</div>
      <div className="relative mb-2">
        <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-white/30" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={commanderCount ? 'Search cards that fit…' : 'Search your cards…'}
          className="w-full rounded border border-white/10 bg-white/[0.03] py-1 pl-7 pr-2 text-xs focus:border-violet-400/50 focus:outline-none"
        />
      </div>
      <div className="mb-2 flex flex-wrap gap-1">
        {['', 'Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Planeswalker', 'Land'].map((t) => (
          <button
            key={t || 'all'}
            onClick={() => setType(t)}
            className={`rounded px-1.5 py-0.5 text-[10px] ${type === t ? 'bg-violet-500/25 text-violet-200' : 'text-white/40 hover:bg-white/5'}`}
          >
            {t || 'All'}
          </button>
        ))}
      </div>
      <div className="max-h-[420px] space-y-0.5 overflow-y-auto">
        {pool.map((o) => (
          // Row click previews; only the + button adds.
          <div
            key={o.id}
            role="button"
            tabIndex={0}
            onClick={() => onPreview(o)}
            onKeyDown={(e) => { if (e.key === 'Enter') onPreview(o) }}
            className={`flex w-full cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-left text-xs ${
              activeKey === `pick:${o.id}` ? 'bg-violet-500/15' : 'hover:bg-white/5'
            }`}
          >
            <ProductThumb image={imageFor({ extSource: o.ext_source, extId: o.ext_id }, 'small')} alt={o.name} size="xs" />
            <span className="min-w-0 flex-1 truncate">{o.name}</span>
            {o.cedh_play_rate != null && o.cedh_play_rate >= 0.05 && (
              <span title="Share of cEDH tournament decks running it" className="shrink-0 text-[10px] text-sky-300/70">
                {Math.round(o.cedh_play_rate * 100)}%
              </span>
            )}
            <span className="w-10 shrink-0 text-right font-mono text-[10px] text-white/30">{shortCost(o.mana_cost)}</span>
            <button
              onClick={(e) => { e.stopPropagation(); onAdd(o) }}
              title="Add to deck"
              className="shrink-0 rounded border border-white/10 p-0.5 text-white/40 hover:border-violet-400/50 hover:bg-violet-500/20 hover:text-violet-200"
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>
        ))}
        {pool.length === 0 && (
          <p className="px-1.5 py-2 text-[11px] text-white/35">
            {owned.length ? 'Nothing in your library matches.' : 'Your library is empty. Use the box above the list to add any card.'}
          </p>
        )}
      </div>
    </div>
  )
}

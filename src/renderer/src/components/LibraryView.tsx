/**
 * The card library: what you own, with search, filters and one side panel.
 * Decks don't depend on it; it adds "do I have this" to them.
 */
import { useCallback,useEffect,useMemo,useState } from 'react'
import { ListPlus,Loader2,Minus,Plus,RefreshCw,Search,Trash2 } from 'lucide-react'
import AddCollection from './mtg/AddCollection'
import AddToDeck from './mtg/AddToDeck'
import PriceRange,{ ANY_PRICE,inPriceWindow } from './mtg/PriceRange'
import ProductThumb,{ ImageZoom } from './mtg/ProductThumb'
import { imageFor,scryfallImage } from '../lib/mtgImages'
import type { MtgCollectionRow,MtgOwnedItem,ScryfallCard } from '../types'

const money = (n: number | null | undefined): string =>
  n == null ? '—' : n.toLocaleString(undefined, { style: 'currency', currency: 'USD' })
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const PAGE = 120
const FINISHES = ['nonfoil', 'foil', 'etched'] as const
type Finish = (typeof FINISHES)[number]
const SORTS = {
  name: ['Name', (a, b) => a.name.localeCompare(b.name)],
  price: ['Price', (a, b) => (b.last_price ?? 0) - (a.last_price ?? 0)],
  cmc: ['Mana value', (a, b) => (a.cmc ?? 0) - (b.cmc ?? 0) || a.name.localeCompare(b.name)],
  quantity: ['Copies', (a, b) => b.quantity - a.quantity]
} satisfies Record<string, [string, (a: MtgOwnedItem, b: MtgOwnedItem) => number]>
type Sort = keyof typeof SORTS

const field = 'rounded-md border border-white/10 bg-[#16161d] px-2 py-1.5 text-xs focus:border-violet-400/50 focus:outline-none'
const btn = 'flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-xs text-white/65 hover:bg-white/10 disabled:opacity-50'

export default function LibraryView({ onStatus }: { onStatus: (s: string | null) => void }): React.JSX.Element {
  const [owned, setOwned] = useState<MtgOwnedItem[] | null>(null)
  const [view, setView] = useState<'owned' | 'search'>('owned')
  const [importing, setImporting] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => setOwned(await window.atlis.mtg.owned()), [])
  useEffect(() => {
    void load()
    return window.atlis.mtg.onChanged(() => void load())
  }, [load])

  const refresh = async (): Promise<void> => {
    setBusy(true)
    try {
      const r = await window.atlis.mtg.refreshPrices()
      onStatus(`Priced ${r.priced} of ${r.checked} printings at Scryfall’s price today.`)
    } catch (e) {
      onStatus(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const cards = owned?.reduce((n, o) => n + o.quantity, 0) ?? 0
  const value = owned?.reduce((n, o) => n + o.quantity * (o.last_price ?? 0), 0) ?? 0

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {([['owned', 'My cards'], ['search', 'Find cards to add']] as const).map(([id, label]) => (
          <button key={id} onClick={() => setView(id)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium ${view === id ? 'bg-violet-500/20 text-violet-200' : 'text-white/45 hover:bg-white/5 hover:text-white/80'}`}>{label}</button>
        ))}
        {cards > 0 && <span className="ml-3 text-xs text-white/45">{cards.toLocaleString()} card{cards === 1 ? '' : 's'} · {money(value)}</span>}
        <div className="ml-auto flex gap-2">
          {cards > 0 && <button className={btn} disabled={busy} onClick={() => void refresh()}><RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} /> Refresh prices</button>}
          <button className={btn} onClick={() => setImporting(true)}><ListPlus className="h-3.5 w-3.5" /> Add a list</button>
        </div>
      </div>

      {view === 'search' ? <FindCards onStatus={onStatus} />
        : !owned ? <div className="flex items-center gap-2 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading your cards…</div>
          : owned.length ? <Owned owned={owned} onStatus={onStatus} />
            : (
              <div className="rounded-md border border-dashed border-white/15 p-8 text-center text-sm text-white/50">
                <p>Your library is empty, and that’s fine: decks can be built and played without it.</p>
                <p className="mt-1">Add the cards you own to see which decks you can finish and what’s missing.</p>
                <div className="mt-4 flex justify-center gap-2">
                  <button className={btn} onClick={() => setImporting(true)}><ListPlus className="h-3.5 w-3.5" /> Add a list</button>
                  <button className={btn} onClick={() => setView('search')}><Search className="h-3.5 w-3.5" /> Find cards</button>
                </div>
              </div>
            )}

      {importing && <AddCollection onClose={() => setImporting(false)} onAdded={(m) => { onStatus(m); setView('owned') }} />}
    </section>
  )
}

function Owned({ owned, onStatus }: { owned: MtgOwnedItem[]; onStatus: (s: string | null) => void }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [color, setColor] = useState('')
  const [type, setType] = useState('')
  const [where, setWhere] = useState<'' | 'deck' | 'loose'>('')
  const [price, setPrice] = useState(ANY_PRICE)
  const [sort, setSort] = useState<Sort>('name')
  const [limit, setLimit] = useState(PAGE)
  const [picked, setPicked] = useState<string | null>(null)

  const rows = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return owned.filter((o) => {
      const text = `${o.name} ${o.type_line ?? ''} ${o.set_code ?? ''}`.toLowerCase()
      const letters = o.color_identity ? o.color_identity.split(',') : []
      return words.every((w) => text.includes(w)) &&
        (!color || (color === 'C' ? o.color_identity === '' : letters.includes(color))) &&
        (!type || (o.type_line ?? '').includes(type)) &&
        (!where || (where === 'deck') === ((o.in_decks ?? 0) > 0)) &&
        inPriceWindow(o.last_price, price)
    }).sort(SORTS[sort][1])
  }, [owned, query, color, type, where, price, sort])
  useEffect(() => setLimit(PAGE), [query, color, type, where, price, sort])

  const ceiling = useMemo(() => Math.max(0, ...owned.map((o) => o.last_price ?? 0)), [owned])
  const card = owned.find((o) => o.id === picked) ?? null

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, type or set…" className={`${field} w-56`} />
          <select value={color} onChange={(e) => setColor(e.target.value)} className={field} aria-label="Colour">
            <option value="">Any colour</option>
            {[['W', 'White'], ['U', 'Blue'], ['B', 'Black'], ['R', 'Red'], ['G', 'Green'], ['C', 'Colourless']].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <select value={type} onChange={(e) => setType(e.target.value)} className={field} aria-label="Type">
            <option value="">Any type</option>
            {['Legendary', 'Creature', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Planeswalker', 'Land'].map((t) => <option key={t}>{t}</option>)}
          </select>
          <select value={where} onChange={(e) => setWhere(e.target.value as typeof where)} className={field} aria-label="Deck use">
            <option value="">In a deck or not</option><option value="deck">In a deck</option><option value="loose">Not in a deck</option>
          </select>
          <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className={field} aria-label="Sort by">
            {(Object.keys(SORTS) as Sort[]).map((k) => <option key={k} value={k}>Sort: {SORTS[k][0]}</option>)}
          </select>
          <PriceRange value={price} onChange={setPrice} ceiling={ceiling} />
        </div>
        {rows.length === 0 && <p className="text-sm text-white/40">No cards match those filters.</p>}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-3">
          {rows.slice(0, limit).map((o) => (
            <button key={o.id} onClick={() => setPicked(o.id)}
              className={`rounded-lg p-1.5 text-left ${picked === o.id ? 'bg-violet-500/20 ring-1 ring-violet-400/50' : 'hover:bg-white/5'}`}>
              <span className="relative block">
                <ProductThumb image={imageFor({ extSource: o.ext_source, extId: o.ext_id })} alt={o.name} size="lg" />
                {o.quantity > 1 && <span className="absolute right-1 top-1 rounded bg-black/80 px-1.5 text-[11px] font-medium">×{o.quantity}</span>}
                {o.variant && o.variant !== 'nonfoil' && <span className="absolute left-1 top-1 rounded bg-violet-600/90 px-1.5 text-[10px]">{o.variant}</span>}
              </span>
              <span className="mt-1 block truncate text-xs">{o.name}</span>
              <span className="flex justify-between text-[11px] text-white/40"><span className="uppercase">{o.set_code}</span><span>{money(o.last_price)}</span></span>
            </button>
          ))}
        </div>
        {rows.length > limit && <button className={`${btn} mx-auto mt-4`} onClick={() => setLimit((n) => n + PAGE)}>Show more ({rows.length - limit} left)</button>}
      </div>
      <aside className="lg:sticky lg:top-0 lg:self-start">
        {card ? <CardPanel key={card.id} card={card} onStatus={onStatus} /> : <p className="rounded-md border border-dashed border-white/10 p-4 text-xs text-white/35">Pick a card to see it here.</p>}
      </aside>
    </div>
  )
}

function CardPanel({ card, onStatus }: { card: MtgOwnedItem; onStatus: (s: string | null) => void }): React.JSX.Element {
  const [zoom, setZoom] = useState(false)
  const large = imageFor({ extSource: card.ext_source, extId: card.ext_id }, 'large')
  const setQty = (n: number): void => {
    if (!card.ext_id) return
    window.atlis.mtg.ownedSetQuantity(card.ext_id, card.variant ?? 'nonfoil', n)
      .then(() => { if (n === 0) onStatus(`Removed ${card.name} from your library.`) })
      .catch((e) => onStatus(errText(e)))
  }
  const step = 'rounded border border-white/10 p-1 text-white/60 hover:bg-white/10'
  return (
    <div>
      <ProductThumb image={large} alt={card.name} size="lg" onClick={() => setZoom(true)} />
      <div className="mt-3 text-sm font-medium">{card.name}</div>
      <div className="mb-3 text-xs text-white/45">{card.type_line}<br /><span className="uppercase">{card.set_code}</span> · {card.variant ?? 'nonfoil'} · {money(card.last_price)}</div>
      <AddToDeck name={card.name} extId={card.ext_id} inDecks={card.name_decks} onDone={onStatus} />
      <div className="flex items-center gap-2 text-xs">
        <button className={step} onClick={() => setQty(card.quantity - 1)} disabled={card.quantity <= 1} aria-label="One fewer"><Minus className="h-3.5 w-3.5" /></button>
        <span className="w-16 text-center tabular-nums">{card.quantity} owned</span>
        <button className={step} onClick={() => setQty(card.quantity + 1)} aria-label="One more"><Plus className="h-3.5 w-3.5" /></button>
        <button className="ml-auto flex items-center gap-1 text-white/40 hover:text-red-300" onClick={() => setQty(0)}><Trash2 className="h-3.5 w-3.5" /> Remove</button>
      </div>
      {!!card.name_decks?.length && <p className="mt-3 text-xs text-white/45">In {card.name_decks.join(', ')}</p>}
      {zoom && large && <ImageZoom image={large} name={card.name} subtitle={card.type_line} onClose={() => setZoom(false)} />}
    </div>
  )
}

const PRICE_KEY: Record<Finish, string> = { nonfoil: 'usd', foil: 'usd_foil', etched: 'usd_etched' }

/** Scryfall search; each printing has one Add button per finish it comes in. */
function FindCards({ onStatus }: { onStatus: (s: string | null) => void }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [cards, setCards] = useState<ScryfallCard[] | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [limit, setLimit] = useState(PAGE)

  const search = async (): Promise<void> => {
    if (!query.trim()) return
    setBusy('search')
    try {
      const r = await window.atlis.mtg.search(query)
      setCards(r.cards)
      setNote(r.note)
      setLimit(PAGE)
    } catch (e) {
      onStatus(errText(e))
    } finally {
      setBusy(null)
    }
  }
  const add = async (c: ScryfallCard, variant: Finish): Promise<void> => {
    setBusy(`${c.id}:${variant}`)
    const price = Number(c.prices?.[PRICE_KEY[variant]])
    const row: MtgCollectionRow = {
      name: c.name, ext_id: c.id, set_code: c.set, set_name: c.set_name, collector_number: c.collector_number,
      variant, quantity: 1, price: price > 0 ? price : null, guessed: false
    }
    try {
      await window.atlis.mtg.collectionAdd([row])
      onStatus(`Added ${c.name} to your library.`)
    } catch (e) {
      onStatus(errText(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div>
      <form className="mb-3 flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); void search() }}>
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Card name, or Scryfall syntax like t:goblin c:r" className={`${field} flex-1`} />
        <button className={btn} disabled={busy === 'search' || !query.trim()}>{busy === 'search' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />} Search</button>
      </form>
      {note && <p className="mb-2 text-xs text-white/40">{note}</p>}
      {cards?.length === 0 && <p className="text-sm text-white/40">No cards found.</p>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
        {cards?.slice(0, limit).map((c) => (
          <div key={c.id} className="rounded-lg p-1.5 hover:bg-white/5">
            <ProductThumb image={scryfallImage(c.id)} alt={c.name} size="lg" />
            <div className="mt-1 truncate text-xs" title={c.name}>{c.name}</div>
            <div className="truncate text-[11px] text-white/40" title={c.set_name}><span className="uppercase">{c.set}</span> #{c.collector_number}</div>
            <div className="mt-1 flex flex-wrap gap-1">
              {FINISHES.filter((f) => (c.finishes ?? ['nonfoil']).includes(f)).map((f) => (
                <button key={f} disabled={busy != null} onClick={() => void add(c, f)}
                  className="flex items-center gap-1 rounded border border-white/10 px-1.5 py-0.5 text-[11px] text-white/65 hover:border-violet-400/50 hover:bg-violet-500/20 disabled:opacity-50">
                  {busy === `${c.id}:${f}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                  {f === 'nonfoil' ? '' : `${f} `}{c.prices?.[PRICE_KEY[f]] ? `$${c.prices[PRICE_KEY[f]]}` : 'Add'}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      {cards && cards.length > limit && <button className={`${btn} mx-auto mt-4`} onClick={() => setLimit((n) => n + PAGE)}>Show more</button>}
    </div>
  )
}

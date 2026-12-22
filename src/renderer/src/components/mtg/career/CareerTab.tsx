/**
 * Career mode: start broke with a grant, buy real boosters at real prices,
 * open them, build 100-card Commander decks from what you pulled. The engine
 * lives in src/main/career.ts; this is the hub around it.
 */
import { useCallback,useEffect,useMemo,useState } from 'react'
import { Box,Check,Coins,Hammer,Layers,Loader2,Package,RotateCcw,Shirt,ShoppingCart,Sparkles,Trophy,X } from 'lucide-react'
import PackOpening from './PackOpening'
import Events from './Events'
import CareerDeck from './CareerDeck'
import { careerBackUrl } from './careerBacks'
import { ImageZoom } from '../ProductThumb'
import type { BackItem,BinderRow,CareerCard,CareerSave,PackKind,PackOffer,SealedPack,StoreSet } from './careerTypes'

const api = (): typeof window.atlis.mtg.career => window.atlis.mtg.career
const usd = (n: number): string => `$${n.toFixed(2)}`
const errText = (e: unknown): string => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e))

type View = 'events' | 'store' | 'stash' | 'binder' | 'decks' | 'sleeves' | 'ledger'

export default function CareerTab({ onStatus }: { onStatus: (s: string | null) => void }): React.JSX.Element {
  const [save, setSave] = useState<CareerSave | null | undefined>(undefined)
  const [view, setView] = useState<View>('store')
  const [opening, setOpening] = useState<SealedPack | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => setSave(await api().state()), [])
  useEffect(() => { void reload() }, [reload])
  useEffect(() => { void window.atlis.mtg.gameSnapshot().then((s) => { if (s?.tag?.kind === 'career') setView('events') }) }, [])

  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setError(null)
    try {
      return await fn()
    } catch (e) {
      setError(errText(e))
      return undefined
    }
  }, [])

  if (save === undefined) return <div className="flex items-center gap-2 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Loading career…</div>
  if (!save) return <NewCareer onStarted={(s) => { setSave(s); setView('store') }} />

  const binderValue = Object.values(save.binder).reduce((n, e) => {
    const c = save.cards[e.id]
    return n + (c ? ((e.foil ? c.foilPrice ?? c.price : c.price ?? c.foilPrice) ?? 0) * e.n : 0)
  }, 0)

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-4 rounded-lg border border-white/10 bg-gradient-to-r from-amber-500/10 via-white/[0.02] to-violet-500/10 px-4 py-3">
        <div className="flex items-center gap-2"><Coins className="h-5 w-5 text-amber-300" /><span className="text-xl font-bold tabular-nums text-amber-200">{usd(save.cash)}</span></div>
        <Stat label="Binder value" value={usd(binderValue)} />
        <Stat label="Unopened" value={String(save.sealed.length)} />
        <Stat label="Packs opened" value={String(save.stats.packsOpened)} />
        <Stat label="Decks" value={String(save.decks.length)} />
        {save.stats.bestPull && save.cards[save.stats.bestPull.id] && (
          <Stat label="Best pull" value={`${save.cards[save.stats.bestPull.id].name}${save.stats.bestPull.foil ? ' ✦' : ''} · ${usd(save.stats.bestPull.value)}`} />
        )}
        <div className="ml-auto">
          <button
            onClick={() => { if (confirm('Abandon this career? Cash, binder and decks are wiped.')) void run(async () => { await api().abandon(); await reload() }) }}
            className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-white/35 hover:bg-white/5 hover:text-rose-300"
          ><RotateCcw className="h-3 w-3" /> New career</button>
        </div>
      </div>

      <div className="flex items-center gap-1">
        {([['events', save.event ? `Event · round ${save.event.round}` : 'Events', Trophy], ['store', 'Store', ShoppingCart], ['stash', `Open packs${save.sealed.length ? ` (${save.sealed.length})` : ''}`, Package], ['binder', 'Binder', Layers], ['decks', 'Decks', Hammer], ['sleeves', 'Card backs', Shirt], ['ledger', 'Ledger', Coins]] as const).map(([id, label, Icon]) => (
          <button key={id} onClick={() => setView(id)} className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium ${view === id ? 'bg-amber-500/20 text-amber-100' : 'text-white/45 hover:bg-white/5 hover:text-white/80'}`}>
            <Icon className="h-3.5 w-3.5" />{label}
          </button>
        ))}
      </div>

      {error && <div className="flex items-start justify-between rounded-md border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{error}<button onClick={() => setError(null)}><X className="h-4 w-4" /></button></div>}

      {view === 'events' && <Events save={save} run={run} onChanged={setSave} onStatus={onStatus} />}
      {view === 'sleeves' && <Sleeves save={save} run={run} onChanged={setSave} />}
      {view === 'store' && <Store save={save} run={run} onBought={(s) => { setSave(s); onStatus('Packs added to your stash.') }} goStash={() => setView('stash')} />}
      {view === 'stash' && <Stash save={save} onOpen={setOpening} />}
      {view === 'binder' && <Binder save={save} run={run} onChanged={setSave} />}
      {view === 'decks' && <Decks save={save} run={run} onChanged={setSave} />}
      {view === 'ledger' && <Ledger save={save} />}

      {opening && (
        <PackOpening
          pack={opening}
          back={save.back}
          onOpen={async (uid) => { const r = await api().open(uid); setSave(r.save); return r }}
          onClose={() => setOpening(null)}
        />
      )}
    </section>
  )
}

function Stat({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-wider text-white/40">{label}</div>
      <div className="truncate text-sm text-white/85">{value}</div>
    </div>
  )
}

type Run = <T>(fn: () => Promise<T>) => Promise<T | undefined>

// ---------------------------------------------------------------- new career

function NewCareer({ onStarted }: { onStarted: (s: CareerSave) => void }): React.JSX.Element {
  const [sets, setSets] = useState<StoreSet[] | null>(null)
  const [setsError, setSetsError] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [budget, setBudget] = useState(100)
  const [sellRate, setSellRate] = useState(50)
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { void api().storeSets().then(setSets).catch(() => setSetsError(true)) }, [])
  const shown = (sets ?? []).filter((s) => !filter || `${s.name} ${s.code}`.toLowerCase().includes(filter.toLowerCase())).slice(0, 80)
  return (
    <div className="mx-auto max-w-3xl space-y-5 rounded-xl border border-white/10 bg-white/[0.03] p-6">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-white"><Sparkles className="h-5 w-5 text-amber-300" /> Start a career</h2>
        <p className="mt-1 text-sm text-white/55">
          You start broke with a grant. Spend it on boosters at today's market prices, open them, build a 100-card Commander deck,
          and grind tournaments for cash and packs. Cards open from MTGJSON's real print sheets, so the odds are the real odds.
        </p>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <label className="text-sm text-white/70">Starting grant
          <div className="mt-1 flex items-center gap-1"><span className="text-white/40">$</span>
            <input type="number" min={0} step={10} value={budget} onChange={(e) => setBudget(Number(e.target.value))} className="w-28 rounded border border-white/10 bg-black/30 px-2 py-1 text-white" />
          </div>
        </label>
        <label className="text-sm text-white/70">Store buys cards at
          <div className="mt-1 flex items-center gap-1">
            <input type="number" min={5} max={100} step={5} value={sellRate} onChange={(e) => setSellRate(Number(e.target.value))} className="w-20 rounded border border-white/10 bg-black/30 px-2 py-1 text-white" />
            <span className="text-white/40">% of market</span>
          </div>
        </label>
      </div>
      <div>
        <div className="mb-1 flex items-center justify-between text-sm text-white/70">
          <span>Starter sets <span className="text-white/40">(featured in the store, pick any mix)</span></span>
          <input placeholder="Filter sets…" value={filter} onChange={(e) => setFilter(e.target.value)} className="w-48 rounded border border-white/10 bg-black/30 px-2 py-1 text-xs text-white" />
        </div>
        <div className="flex max-h-64 flex-wrap gap-1.5 overflow-y-auto rounded border border-white/5 bg-black/20 p-2">
          {shown.map((s) => {
            const on = picked.includes(s.code)
            return (
              <button key={s.code} onClick={() => setPicked((p) => (on ? p.filter((x) => x !== s.code) : [...p, s.code]))}
                className={`flex items-center gap-1.5 rounded border px-2 py-1 text-xs ${on ? 'border-amber-400/50 bg-amber-500/20 text-amber-100' : 'border-white/10 text-white/60 hover:bg-white/5'}`}>
                {s.icon && <img src={s.icon} className="h-3.5 w-3.5 invert opacity-70" alt="" />}{s.name}<span className="text-white/30">{s.released?.slice(0, 4)}</span>
              </button>
            )
          })}
          {!sets && <span className="text-xs text-white/40">{setsError ? 'The set list couldn’t be loaded. Check your connection and open this tab again.' : 'Loading sets…'}</span>}
        </div>
      </div>
      <button disabled={busy} onClick={async () => { setBusy(true); try { onStarted(await api().start({ startBudget: budget, starterSets: picked, sellRate: sellRate / 100 })) } finally { setBusy(false) } }}
        className="flex items-center gap-2 rounded-md bg-amber-500/80 px-4 py-2 text-sm font-semibold text-black hover:bg-amber-400 disabled:opacity-50">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Coins className="h-4 w-4" />} Start with {usd(budget || 0)}
      </button>
    </div>
  )
}

// ---------------------------------------------------------------- store

function Store({ save, run, onBought, goStash }: { save: CareerSave; run: Run; onBought: (s: CareerSave) => void; goStash: () => void }): React.JSX.Element {
  const [sets, setSets] = useState<StoreSet[]>([])
  const [filter, setFilter] = useState('')
  const [sel, setSel] = useState<string | null>(null)
  const [offers, setOffers] = useState<PackOffer[] | null>(null)
  const [qty, setQty] = useState(1)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => { void api().storeSets().then((s) => { setSets(s); setSel((cur) => cur ?? s.find((x) => x.starter)?.code ?? null) }) }, [])
  useEffect(() => {
    if (!sel) return
    setOffers(null)
    void run(() => api().storeOffers(sel)).then((o) => setOffers(o ?? []))
  }, [sel, run])
  const starters = sets.filter((s) => s.starter)
  const shown = sets.filter((s) => !s.starter && (!filter || `${s.name} ${s.code}`.toLowerCase().includes(filter.toLowerCase()))).slice(0, 60)
  const current = sets.find((s) => s.code === sel)

  async function buy(kind: PackKind, price: number): Promise<void> {
    if (!sel) return
    setBusy(kind)
    const s = await run(() => api().buy(sel, kind, qty))
    setBusy(null)
    if (s) onBought(s)
    void price
  }

  const SetButton = ({ s }: { s: StoreSet }): React.JSX.Element => (
    <button onClick={() => setSel(s.code)} className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left text-xs ${sel === s.code ? 'bg-amber-500/20 text-amber-100' : 'text-white/65 hover:bg-white/5'}`}>
      {s.icon && <img src={s.icon} className="h-3.5 w-3.5 invert opacity-70" alt="" />}
      <span className="flex-1 truncate">{s.name}</span><span className="text-white/30">{s.released?.slice(0, 4)}</span>
    </button>
  )

  return (
    <div className="grid grid-cols-[260px_1fr] gap-4">
      <div className="rounded-lg border border-white/10 bg-white/[0.02] p-2">
        {starters.length > 0 && <>
          <div className="px-2 pb-1 text-[10px] uppercase tracking-wider text-amber-300/70">Your starter sets</div>
          {starters.map((s) => <SetButton key={s.code} s={s} />)}
          <div className="my-2 border-t border-white/5" />
        </>}
        <input placeholder="Find a set…" value={filter} onChange={(e) => setFilter(e.target.value)} className="mb-1 w-full rounded border border-white/10 bg-black/30 px-2 py-1 text-xs text-white" />
        <div className="max-h-[420px] overflow-y-auto">{shown.map((s) => <SetButton key={s.code} s={s} />)}</div>
      </div>
      <div className="rounded-lg border border-white/10 bg-white/[0.02] p-4">
        {!current ? <div className="text-sm text-white/45">Pick a set to see its boosters.</div> : (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              {current.icon && <img src={current.icon} className="h-8 w-8 invert opacity-80" alt="" />}
              <div><div className="text-lg font-semibold text-white">{current.name}</div><div className="text-xs text-white/40">{current.code.toUpperCase()} · released {current.released}</div></div>
              <label className="ml-auto flex items-center gap-2 text-xs text-white/60">Qty
                <input type="number" min={1} max={36} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(36, Number(e.target.value) || 1)))} className="w-16 rounded border border-white/10 bg-black/30 px-2 py-1 text-white" />
              </label>
            </div>
            {offers === null ? <div className="flex items-center gap-2 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Checking prices…</div> : (
              <div className="grid grid-cols-2 gap-3">
                {offers.map((o) => {
                  const total = o.price * qty
                  const afford = total <= save.cash + 1e-9
                  return (
                    <div key={o.kind} className={`rounded-lg border p-4 ${o.kind === 'collector' ? 'border-fuchsia-400/25 bg-fuchsia-500/[0.05]' : 'border-sky-400/20 bg-sky-500/[0.04]'}`}>
                      <div className="flex items-center gap-2 text-sm font-medium text-white"><Box className="h-4 w-4" />{o.label}</div>
                      <div className="mt-2 text-2xl font-bold text-white">{usd(o.price)}</div>
                      <div className="text-[11px] text-white/40">{o.source === 'market' ? 'TCGplayer market price' : 'MSRP (no market quote)'}</div>
                      <button disabled={!afford || !!busy} onClick={() => void buy(o.kind, o.price)}
                        className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-md bg-amber-500/80 px-3 py-1.5 text-sm font-semibold text-black hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-40">
                        {busy === o.kind ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShoppingCart className="h-4 w-4" />} Buy {qty} · {usd(total)}
                      </button>
                      {!afford && <div className="mt-1 text-[11px] text-rose-300/80">Short {usd(total - save.cash)}</div>}
                    </div>
                  )
                })}
                {!offers.length && <div className="text-sm text-white/45">No boosters on sale for this set.</div>}
              </div>
            )}
            {save.sealed.length > 0 && <button onClick={goStash} className="flex items-center gap-1.5 text-sm text-amber-200 hover:underline"><Package className="h-4 w-4" /> {save.sealed.length} unopened — go open them</button>}
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- stash

function Stash({ save, onOpen }: { save: CareerSave; onOpen: (p: SealedPack) => void }): React.JSX.Element {
  if (!save.sealed.length) return <div className="rounded-lg border border-white/10 bg-white/[0.02] p-6 text-sm text-white/50">No unopened packs. Buy some in the Store.</div>
  return (
    <div className="flex flex-wrap gap-3">
      {save.sealed.map((p) => (
        <button key={p.uid} onClick={() => onOpen(p)}
          className="group flex h-[170px] w-[110px] flex-col items-center justify-between rounded-lg border border-white/15 bg-gradient-to-b from-violet-700 via-indigo-900 to-black p-2 text-center shadow-lg transition hover:-translate-y-1 hover:shadow-violet-700/40">
          <div className="text-[9px] uppercase tracking-widest text-white/50">{p.kind === 'collector' ? 'Collector' : 'Booster'}</div>
          <div className="text-xs font-semibold leading-tight text-white">{p.setName}</div>
          <div className="text-2xl font-black text-white/15 group-hover:text-white/30">{p.set.toUpperCase()}</div>
          <div className="text-[10px] text-white/45">{usd(p.paid)}</div>
        </button>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- binder

function Binder({ save, run, onChanged }: { save: CareerSave; run: Run; onChanged: (s: CareerSave) => void }): React.JSX.Element {
  const [rows, setRows] = useState<BinderRow[] | null>(null)
  const [q, setQ] = useState('')
  const [bulkUnder, setBulkUnder] = useState(0.25)
  const [zoom, setZoom] = useState<BinderRow | null>(null)
  const reload = useCallback(async () => setRows((await run(() => api().binder())) ?? []), [run])
  useEffect(() => { void reload() }, [reload, save])
  const shown = useMemo(() => (rows ?? []).filter((r) => !q || r.card.name.toLowerCase().includes(q.toLowerCase()) || r.card.type.toLowerCase().includes(q.toLowerCase())), [rows, q])
  if (!rows) return <Loader2 className="h-4 w-4 animate-spin text-white/50" />
  if (!rows.length) return <div className="rounded-lg border border-white/10 bg-white/[0.02] p-6 text-sm text-white/50">Your binder is empty — open some packs.</div>
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <input placeholder="Search name or type (e.g. legendary creature)…" value={q} onChange={(e) => setQ(e.target.value)} className="w-80 rounded border border-white/10 bg-black/30 px-2 py-1 text-sm text-white" />
        <span className="text-xs text-white/40">{rows.reduce((n, r) => n + r.n, 0)} cards</span>
        <div className="ml-auto flex items-center gap-2 text-xs text-white/60">
          Sell spare bulk under $<input type="number" step={0.05} min={0} value={bulkUnder} onChange={(e) => setBulkUnder(Number(e.target.value))} className="w-16 rounded border border-white/10 bg-black/30 px-1 py-0.5 text-white" />
          <button onClick={() => void run(async () => { const r = await api().sellBulk(bulkUnder); onChanged(r.save); alert(`Sold ${r.sold} cards for ${usd(r.cash)}. One of each card and anything in a deck was kept.`) })}
            className="rounded bg-white/10 px-2 py-1 text-white hover:bg-white/20">Sell</button>
        </div>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3">
        {shown.slice(0, 300).map((r) => (
          <div key={`${r.card.id}|${r.foil}`} className="group relative">
            <div className={`relative overflow-hidden rounded-[4.5%/3.3%] ${r.foil ? 'ring-1 ring-fuchsia-400/60' : ''}`}>
              {r.card.image ? <img src={r.card.image} alt={r.card.name} loading="lazy" className="w-full cursor-zoom-in" title="Click to enlarge" onClick={() => setZoom(r)} /> : <div className="aspect-[63/88] bg-white/5 p-2 text-xs text-white/60">{r.card.name}</div>}
              {r.n > 1 && <div className="absolute right-1 top-1 rounded bg-black/80 px-1.5 text-xs font-semibold text-white">×{r.n}</div>}
              {r.free < r.n && <div className="absolute left-1 top-1 rounded bg-violet-600/90 px-1.5 text-[10px] text-white">{r.n - r.free} in deck</div>}
            </div>
            <div className="mt-1 flex items-center justify-between text-[11px]">
              <span className={r.value >= 5 ? 'font-semibold text-amber-300' : 'text-white/60'}>{r.foil && '✦ '}{usd(r.value)}</span>
              {r.free > 0 && (
                <button onClick={() => void run(async () => onChanged(await api().sell(r.card.id, r.foil, 1)))}
                  className="rounded px-1.5 text-white/40 opacity-0 hover:bg-white/10 hover:text-emerald-300 group-hover:opacity-100" title={`Sell one for ${usd(r.value * save.config.sellRate)}`}>
                  Sell {usd(r.value * save.config.sellRate)}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {zoom?.card.image && (
        <ImageZoom
          image={{ src: largeOf(zoom.card.image), fallback: zoom.card.image, shape: 'card' }}
          name={zoom.card.name}
          subtitle={`${zoom.foil ? 'Foil · ' : ''}${usd(zoom.value)}${zoom.n > 1 ? ` · ×${zoom.n}` : ''}`}
          onClose={() => setZoom(null)}
        />
      )}
    </div>
  )
}

/** Scryfall serves the same image at a bigger size under /large/. */
const largeOf = (url: string): string => url.replace('/normal/', '/large/')

// ---------------------------------------------------------------- decks

const isCommander = (c: CareerCard): boolean => c.commanderLegal && ((/\bLegendary\b/.test(c.type) && /\bCreature\b/.test(c.type)) || /can be your commander/i.test(c.type))

function Decks({ save, run, onChanged }: { save: CareerSave; run: Run; onChanged: (s: CareerSave) => void }): React.JSX.Element {
  const [open, setOpen] = useState<string | null>(save.decks[0]?.id ?? null)
  const commanders = useMemo(() => {
    const seen = new Set<string>()
    return Object.values(save.binder).map((e) => save.cards[e.id]).filter((c): c is CareerCard => !!c && isCommander(c) && !seen.has(c.name) && !!seen.add(c.name))
  }, [save])
  return (
    <div className="grid grid-cols-[240px_1fr] gap-4">
      <div className="space-y-3">
        <div className="rounded-lg border border-white/10 bg-white/[0.02] p-2">
          <div className="px-2 pb-1 text-[10px] uppercase tracking-wider text-white/40">Your decks</div>
          {save.decks.map((d) => (
            <button key={d.id} onClick={() => setOpen(d.id)} className={`block w-full truncate rounded px-2 py-1 text-left text-sm ${open === d.id ? 'bg-violet-500/20 text-violet-100' : 'text-white/70 hover:bg-white/5'}`}>{d.name}</button>
          ))}
          {!save.decks.length && <div className="px-2 py-1 text-xs text-white/40">No decks yet.</div>}
        </div>
        <div className="rounded-lg border border-white/10 bg-white/[0.02] p-2">
          <div className="px-2 pb-1 text-[10px] uppercase tracking-wider text-white/40">New deck — pick a commander</div>
          {commanders.map((c) => (
            <button key={c.id} onClick={() => void run(async () => { const s = await api().deckCreate(c.id); onChanged(s); setOpen(s.decks[s.decks.length - 1]?.id ?? null) })}
              className="block w-full truncate rounded px-2 py-1 text-left text-xs text-white/65 hover:bg-white/5" title={c.type}>
              <span className="mr-1 text-white/35">{c.ci.join('') || 'C'}</span>{c.name}
            </button>
          ))}
          {!commanders.length && <div className="px-2 py-1 text-xs text-white/40">No legendary creatures in your binder yet. Keep opening.</div>}
        </div>
      </div>
      {open && save.decks.some((d) => d.id === open) ? <CareerDeck key={open} deckId={open} save={save} run={run} onChanged={onChanged} onGone={() => setOpen(null)} /> : <div className="text-sm text-white/45">Pick or start a deck.</div>}
    </div>
  )
}

// ---------------------------------------------------------------- ledger

function Ledger({ save }: { save: CareerSave }): React.JSX.Element {
  return (
    <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3">
      {[...save.ledger].reverse().map((l, i) => (
        <div key={i} className="flex items-center gap-3 border-b border-white/5 py-1 text-sm last:border-0">
          <span className="w-36 text-xs text-white/35">{new Date(l.at).toLocaleString()}</span>
          <span className="flex-1 text-white/75">{l.text}</span>
          <span className={`tabular-nums ${l.amount >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{l.amount >= 0 ? '+' : '−'}{usd(Math.abs(l.amount))}</span>
        </div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- card backs

function Sleeves({ save, run, onChanged }: { save: CareerSave; run: Run; onChanged: (s: CareerSave) => void }): React.JSX.Element {
  const [backs, setBacks] = useState<BackItem[]>([])
  useEffect(() => { void run(() => api().backs()).then((b) => setBacks(b ?? [])) }, [run])
  return (
    <div className="space-y-3">
      <div className="text-sm text-white/55">Your sleeves show in pack openings and on your side of the table in career games. Some are only won at Bracket 3+ events.</div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-4">
        {backs.map((b) => {
          const owned = save.backs.includes(b.id)
          const on = save.back === b.id
          return (
            <div key={b.id} className={`rounded-lg border p-2 ${on ? 'border-amber-400/60 bg-amber-500/[0.06]' : 'border-white/10 bg-white/[0.02]'}`}>
              <img src={careerBackUrl(b.id)} alt={b.name} className={`w-full rounded ${owned ? '' : 'opacity-50 grayscale-[40%]'}`} />
              <div className="mt-2 text-sm text-white">{b.name}</div>
              {on ? <div className="mt-1 flex items-center gap-1 text-xs text-amber-200"><Check className="h-3.5 w-3.5" /> Sleeved up</div>
                : owned ? <button onClick={() => void run(async () => onChanged(await api().equipBack(b.id)))} className="mt-1 rounded bg-white/10 px-2 py-1 text-xs text-white hover:bg-white/20">Use these</button>
                : b.prizeOnly ? <div className="mt-1 text-xs text-fuchsia-200/70">Won at events</div>
                : <button disabled={b.price > save.cash} onClick={() => void run(async () => onChanged(await api().buyBack(b.id)))} className="mt-1 rounded bg-amber-500/80 px-2 py-1 text-xs font-semibold text-black hover:bg-amber-400 disabled:opacity-40">Buy · {usd(b.price)}</button>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

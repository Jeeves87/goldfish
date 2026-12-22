/**
 * A career deck, laid out the way the Decks tab lays out a real one: the list
 * split into Commander / Creatures / Artifacts / … as card pictures (or a
 * compact list), a side preview of whatever you click, the full Commander
 * bracket check, and EDHREC's combos for the commander measured against the
 * career binder. Adding and cutting cards works from any of them.
 */
import { useEffect,useMemo,useState } from 'react'
import { ExternalLink,LayoutGrid,List,Loader2,Minus,Plus,Trash2,Wand2 } from 'lucide-react'
import { ImageZoom } from '../ProductThumb'
import { BracketPanel,CardImg,FlagTags,HoverZoom } from '../DecksTab'
import { scryfallImage } from '../../../lib/mtgImages'
import type { CareerCard,CareerCombo,CareerDeckInfo,CareerSave,DeckView } from './careerTypes'

const api = (): typeof window.atlis.mtg.career => window.atlis.mtg.career
const usd = (n: number | null | undefined): string => (n == null ? '—' : `$${n.toFixed(2)}`)
type Run = <T>(fn: () => Promise<T>) => Promise<T | undefined>

const BASIC: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest', C: 'Wastes' }
const SECTIONS = ['Commander', 'Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment', 'Land', 'Other'] as const
type Section = (typeof SECTIONS)[number]
const PLURAL: Record<Section, string> = {
  Commander: 'Commander', Creature: 'Creatures', Planeswalker: 'Planeswalkers', Battle: 'Battles', Instant: 'Instants',
  Sorcery: 'Sorceries', Artifact: 'Artifacts', Enchantment: 'Enchantments', Land: 'Lands', Other: 'Other'
}

function sectionOf(type: string): Exclude<Section, 'Commander'> {
  const t = type.split(' // ')[0]
  // An artifact land reads as a land in a decklist.
  if (/\bLand\b/.test(t)) return 'Land'
  for (const s of ['Creature', 'Planeswalker', 'Battle', 'Instant', 'Sorcery', 'Artifact', 'Enchantment'] as const) {
    if (new RegExp(`\\b${s}\\b`).test(t)) return s
  }
  return 'Other'
}

const LAYOUT_KEY = 'atlis.career.deck.layout'

/** What the side panel shows. `card` is set when it's a career printing you have. */
type Preview = { key: string; name: string; ext_id: string | null; card?: CareerCard; inDeck: boolean; addId?: string | null }

export default function CareerDeck({ deckId, save, run, onChanged, onGone }: {
  deckId: string; save: CareerSave; run: Run; onChanged: (s: CareerSave) => void; onGone: () => void
}): React.JSX.Element {
  const [v, setV] = useState<DeckView | null>(null)
  const [cands, setCands] = useState<CareerCard[]>([])
  const [info, setInfo] = useState<CareerDeckInfo | null>(null)
  const [infoBusy, setInfoBusy] = useState(true)
  const [pane, setPane] = useState<'cards' | 'combos' | 'add'>('cards')
  const [q, setQ] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [zoomed, setZoomed] = useState(false)
  const [hover, setHover] = useState<{ ext_id: string; name: string; rect: DOMRect } | null>(null)
  const [layout, setLayoutState] = useState<'grid' | 'list'>(() => {
    try { return localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid' } catch { return 'grid' }
  })
  const setLayout = (l: 'grid' | 'list'): void => {
    setLayoutState(l)
    try { localStorage.setItem(LAYOUT_KEY, l) } catch { /* private window */ }
  }

  useEffect(() => {
    void run(async () => { setV(await api().deckView(deckId)); setCands(await api().deckCandidates(deckId)) })
  }, [deckId, save, run])
  // Bracket + combos ask Scryfall and EDHREC, so they load behind the list.
  useEffect(() => {
    let live = true
    setInfoBusy(true)
    api().deckInfo(deckId)
      .then((i) => { if (live) setInfo(i) })
      .catch(() => { if (live) setInfo(null) })
      .finally(() => { if (live) setInfoBusy(false) })
    return () => { live = false }
  }, [deckId, save])

  const grouped = useMemo(() => {
    if (!v) return []
    const out = new Map<Section, CareerCard[]>()
    if (v.commander) out.set('Commander', [v.commander])
    for (const c of v.cards) { const s = sectionOf(c.type); out.set(s, [...(out.get(s) ?? []), c]) }
    for (const [k, list] of out) if (k !== 'Commander') list.sort((a, b) => a.cmc - b.cmc || a.name.localeCompare(b.name))
    return SECTIONS.filter((s) => out.has(s) || (s === 'Land' && Object.values(v.basics).some(Boolean))).map((s) => [s, out.get(s) ?? []] as const)
  }, [v])

  if (!v) return <Loader2 className="h-4 w-4 animate-spin text-white/50" />

  const set = (id: string, on: boolean): void => void run(async () => {
    onChanged(await api().deckSetCard(deckId, id, on))
    setPreview((p) => (p && (p.card?.id === id || p.addId === id) ? { ...p, inDeck: on, addId: on ? null : p.card?.id ?? p.addId } : p))
  })
  const addMany = (ids: string[]): void => void run(async () => {
    let s: CareerSave | undefined
    for (const id of ids) s = await api().deckSetCard(deckId, id, true)
    if (s) onChanged(s)
  })
  const show = (c: CareerCard, inDeck: boolean): void =>
    setPreview({ key: c.id, name: c.name, ext_id: c.id, card: c, inDeck, addId: inDeck ? null : c.id })
  const basicCount = Object.values(v.basics).reduce((a, b) => a + b, 0)
  const maxCurve = Math.max(1, ...v.curve)
  const shownCands = cands.filter((c) => !q || `${c.name} ${c.type}`.toLowerCase().includes(q.toLowerCase())).slice(0, 200)

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="min-w-0 space-y-3">
        {/* header */}
        <div className="flex gap-4 rounded-lg border border-white/10 bg-white/[0.02] p-4">
          {v.commander && (
            <button onClick={() => v.commander && show(v.commander, true)} className="w-28 shrink-0" title="Show the commander">
              <CardImg extId={v.commander.id} name={v.commander.name} />
            </button>
          )}
          <div className="min-w-0 flex-1 space-y-2">
            <input defaultValue={v.deck.name} onBlur={(e) => e.target.value !== v.deck.name && void run(async () => onChanged(await api().deckRename(deckId, e.target.value)))}
              className="w-full bg-transparent text-lg font-semibold text-white outline-none focus:border-b focus:border-white/20" />
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
              <Stat label="Cards" value={`${v.count} / 100`} />
              <Stat label="Real cards" value={String(v.cards.length + (v.commander ? 1 : 0))} />
              <Stat label="Lands" value={`${v.lands}${basicCount ? ` (${basicCount} basic)` : ''}`} />
              <Stat label="Value" value={usd(v.value)} />
              <Stat label="Bracket" value={info?.bracket ? String(Math.max(2, info.bracket.minBracket)) : `${v.bracket}${infoBusy ? '…' : ''}`} />
              <Stat label="Power" value={`${v.power} / 100`} />
            </div>
            {v.problems.map((p) => <div key={p} className="text-xs text-amber-300/80">{p}</div>)}
            <div className="flex flex-wrap gap-2 pt-1">
              <button onClick={() => void run(async () => onChanged(await api().deckAuto(deckId)))} className="flex items-center gap-1.5 rounded-md bg-violet-500/80 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500"><Wand2 className="h-3.5 w-3.5" /> Auto-fill from binder</button>
              <button onClick={() => void run(async () => { await navigator.clipboard.writeText(await api().deckText(deckId)) })} className="rounded-md bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/20">Copy decklist</button>
              <button onClick={() => { if (confirm('Break this deck down? Its cards go back to the binder.')) void run(async () => { onChanged(await api().deckBreak(deckId)); onGone() }) }}
                className="flex items-center gap-1 rounded-md px-3 py-1.5 text-xs text-white/45 hover:bg-white/5 hover:text-rose-300"><Trash2 className="h-3.5 w-3.5" /> Break down</button>
            </div>
          </div>
        </div>

        {/* panes */}
        <div className="flex items-center gap-1 border-b border-white/10">
          {([['cards', `Cards (${v.count})`], ['combos', `Combos${info ? ` (${info.combos.filter((c) => c.status === 'in_deck').length} in deck)` : ''}`], ['add', `Add from binder (${cands.length})`]] as const).map(([id, label]) => (
            <button key={id} onClick={() => setPane(id)}
              className={`-mb-px border-b-2 px-3 py-1.5 text-xs ${pane === id ? 'border-violet-400 text-violet-200' : 'border-transparent text-white/45 hover:text-white/80'}`}>
              {label}
            </button>
          ))}
          {pane === 'cards' && (
            <div className="mb-1 ml-auto flex overflow-hidden rounded border border-white/10">
              {([['grid', LayoutGrid, 'Card pictures — hover one to read it'], ['list', List, 'Compact list']] as const).map(([id, Icon, tip]) => (
                <button key={id} onClick={() => setLayout(id)} title={tip}
                  className={`px-1.5 py-1 ${layout === id ? 'bg-violet-500/20 text-violet-200' : 'text-white/40 hover:bg-white/10'}`}>
                  <Icon className="h-3.5 w-3.5" />
                </button>
              ))}
            </div>
          )}
        </div>

        {pane === 'cards' && (
          <div className="space-y-4">
            {grouped.map(([section, cards]) => (
              <div key={section}>
                <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-white/35">
                  {PLURAL[section]} <span className="text-white/25">{cards.length + (section === 'Land' ? basicCount : 0)}</span>
                </div>
                {layout === 'grid' ? (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(118px,1fr))] gap-2">
                    {cards.map((c) => (
                      <div key={c.id} className="group relative"
                        onMouseEnter={(e) => setHover({ ext_id: c.id, name: c.name, rect: e.currentTarget.getBoundingClientRect() })}
                        onMouseLeave={() => setHover(null)}>
                        <button onClick={() => show(c, true)} className={`block w-full rounded-[7px] ${preview?.key === c.id ? 'ring-2 ring-violet-400' : ''}`}>
                          <CardImg extId={c.id} name={c.name} />
                        </button>
                        {!!info?.flags[c.id]?.length && <span className="pointer-events-none absolute right-1 top-[14%]"><FlagTags flags={info.flags[c.id]} /></span>}
                        <div className="mt-1 flex items-center gap-1 text-[10px] text-white/35">
                          <span className="truncate">{c.setName}</span>
                          <span className="ml-auto tabular-nums">{usd(c.price)}</span>
                        </div>
                        {section !== 'Commander' && (
                          <button onClick={() => set(c.id, false)} title="Take out (back to the binder)"
                            className="absolute bottom-6 right-1 rounded-md bg-black/80 p-1 text-white/60 opacity-0 shadow-lg transition-opacity hover:bg-red-500/40 hover:text-red-100 group-hover:opacity-100">
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                    {section === 'Land' && Object.entries(v.basics).filter(([, n]) => n).map(([k, n]) => (
                      <div key={k} className="flex aspect-[5/7] flex-col items-center justify-center rounded-[6%/4.3%] border border-dashed border-white/15 bg-white/[0.02] text-center">
                        <div className="text-2xl font-semibold tabular-nums text-white/70">{n}×</div>
                        <div className="text-xs text-white/55">{BASIC[k]}</div>
                        <div className="mt-1 text-[10px] text-white/30">basic · free</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="divide-y divide-white/5 rounded-md border border-white/10 bg-white/[0.02]">
                    {cards.map((c) => (
                      <div key={c.id} className={`group flex items-center gap-2 px-2 py-1 text-sm ${preview?.key === c.id ? 'bg-violet-500/10' : 'hover:bg-white/[0.04]'}`}>
                        <button onClick={() => show(c, true)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                          <span className="w-4 shrink-0 text-right text-[10px] text-white/35">{section === 'Land' ? 'L' : c.cmc}</span>
                          <span className="truncate text-white/85">{c.name}</span>
                          <span className="shrink-0 text-[10px] text-white/30">{c.mana.replace(/[{}]/g, '')}</span>
                        </button>
                        <FlagTags flags={info?.flags[c.id]} />
                        <span className="w-14 text-right text-[11px] tabular-nums text-white/35">{usd(c.price)}</span>
                        {section !== 'Commander'
                          ? <button onClick={() => set(c.id, false)} title="Take out" className="rounded p-0.5 text-white/25 opacity-0 hover:text-red-300 group-hover:opacity-100"><Minus className="h-3.5 w-3.5" /></button>
                          : <span className="w-[18px]" />}
                      </div>
                    ))}
                    {section === 'Land' && Object.entries(v.basics).filter(([, n]) => n).map(([k, n]) => (
                      <div key={k} className="flex items-center gap-2 px-2 py-1 text-sm text-white/45">
                        <span className="w-4 text-right text-[10px]">L</span><span>{n}× {BASIC[k]}</span><span className="text-[10px] text-white/30">(free)</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {pane === 'combos' && (
          <Combos info={info} busy={infoBusy} activeName={preview?.name ?? null}
            onPreview={(p) => {
              const card = save.cards[p.ext_id ?? '']
              setPreview({ key: `combo:${p.name}`, name: p.name, ext_id: p.ext_id, card, inDeck: p.in_deck, addId: p.binderId })
            }}
            onAddMany={addMany} />
        )}

        {pane === 'add' && (
          <div>
            <div className="mb-2 flex items-center gap-2">
              <span className="text-xs text-white/45">Binder cards that fit {v.commander?.name ?? 'this commander'}, most played first</span>
              <input placeholder="Filter by name or type…" value={q} onChange={(e) => setQ(e.target.value)}
                className="ml-auto w-48 rounded border border-white/10 bg-black/30 px-2 py-0.5 text-xs text-white" />
            </div>
            {layout === 'grid' ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(118px,1fr))] gap-2">
                {shownCands.map((c) => (
                  <div key={c.id} className="group relative"
                    onMouseEnter={(e) => setHover({ ext_id: c.id, name: c.name, rect: e.currentTarget.getBoundingClientRect() })}
                    onMouseLeave={() => setHover(null)}>
                    <button onClick={() => show(c, false)} className={`block w-full rounded-[7px] ${preview?.key === c.id ? 'ring-2 ring-violet-400' : ''}`}>
                      <CardImg extId={c.id} name={c.name} />
                    </button>
                    <div className="mt-1 flex items-center gap-1 text-[10px] text-white/35">
                      <span className="truncate">{c.rank ? `EDHREC #${c.rank}` : c.setName}</span>
                      {c.gc && <span className="text-amber-300">GC</span>}
                      <span className="ml-auto tabular-nums">{usd(c.price)}</span>
                    </div>
                    <button onClick={() => set(c.id, true)} title="Put it in the deck"
                      className="absolute bottom-6 right-1 rounded-md bg-black/80 p-1 text-white/70 opacity-0 shadow-lg transition-opacity hover:bg-emerald-500/40 hover:text-emerald-100 group-hover:opacity-100">
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="divide-y divide-white/5 rounded-md border border-white/10 bg-white/[0.02]">
                {shownCands.map((c) => (
                  <div key={c.id} className={`group flex items-center gap-2 px-2 py-1 text-sm ${preview?.key === c.id ? 'bg-violet-500/10' : 'hover:bg-white/[0.04]'}`}>
                    <button onClick={() => show(c, false)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                      <span className="w-4 shrink-0 text-right text-[10px] text-white/35">{/\bLand\b/.test(c.type) ? 'L' : c.cmc}</span>
                      <span className="truncate text-white/80">{c.name}</span>
                      <span className="truncate text-[10px] text-white/30">{c.type}</span>
                    </button>
                    {c.gc && <span className="text-[9px] text-amber-300">GC</span>}
                    <span className="w-16 text-right text-[10px] text-white/30">{c.rank ? `#${c.rank}` : ''}</span>
                    <button onClick={() => set(c.id, true)} title="Put it in the deck" className="rounded p-0.5 text-white/40 hover:text-emerald-300"><Plus className="h-3.5 w-3.5" /></button>
                  </div>
                ))}
              </div>
            )}
            {!cands.length && <div className="text-xs text-white/40">Nothing in your binder fits — open more packs in these colors.</div>}
          </div>
        )}
      </div>

      {/* side: preview, bracket, curve */}
      <aside className="space-y-4 xl:sticky xl:top-0 xl:max-h-[calc(100vh-9rem)] xl:self-start xl:overflow-y-auto xl:pr-1">
        {preview ? (
          <div className="mx-auto w-full max-w-[250px] space-y-2">
            <button onClick={() => setZoomed(true)} title="Click to enlarge" className="block w-full">
              <CardImg extId={preview.ext_id} name={preview.name} />
            </button>
            {preview.card && (
              <div className="space-y-0.5 text-[11px] text-white/50">
                <div className="text-sm text-white/85">{preview.card.name} <span className="text-white/35">{preview.card.mana.replace(/[{}]/g, '')}</span></div>
                <div>{preview.card.type}</div>
                <div>{preview.card.setName} · #{preview.card.cn} · <span className="capitalize">{preview.card.rarity}</span></div>
                <div>{usd(preview.card.price)}{preview.card.foilPrice ? ` · foil ${usd(preview.card.foilPrice)}` : ''}{preview.card.rank ? ` · EDHREC #${preview.card.rank}` : ''}</div>
              </div>
            )}
            {!preview.card && !preview.inDeck && <div className="text-[11px] text-white/40">Not in your binder — pull it from a pack to play it.</div>}
            {preview.inDeck && preview.card && preview.card.id !== v.commander?.id && (
              <button onClick={() => preview.card && set(preview.card.id, false)}
                className="flex w-full items-center justify-center gap-1 rounded-md border border-white/10 px-2 py-1 text-xs text-white/60 hover:border-red-400/40 hover:bg-red-500/15 hover:text-red-100">
                <Minus className="h-3.5 w-3.5" /> Take out of the deck
              </button>
            )}
            {!preview.inDeck && preview.addId && (
              <button onClick={() => preview.addId && set(preview.addId, true)}
                className="flex w-full items-center justify-center gap-1 rounded-md border border-violet-400/40 bg-violet-500/20 px-2 py-1 text-xs text-violet-100 hover:bg-violet-500/30">
                <Plus className="h-3.5 w-3.5" /> Add to deck
              </button>
            )}
          </div>
        ) : (
          <div className="rounded-md border border-dashed border-white/10 p-4 text-center text-[11px] text-white/30">Click a card to see it here.</div>
        )}
        <BracketPanel bracket={info?.bracket ?? null} busy={infoBusy}
          onPick={(name) => {
            const c = [v.commander, ...v.cards].find((x) => x?.name === name)
            if (c) show(c, true)
          }} />
        <div className="rounded-md border border-white/10 bg-white/[0.02] p-3">
          <div className="mb-2 text-[10px] font-medium uppercase tracking-wide text-white/40">Mana curve</div>
          <div className="flex h-16 items-end gap-1.5">
            {v.curve.map((n, i) => (
              <div key={i} className="flex flex-1 flex-col items-center gap-0.5">
                <div className="text-[9px] tabular-nums text-white/40">{n || ''}</div>
                <div className="w-full rounded-t bg-violet-400/60" style={{ height: `${(n / maxCurve) * 40}px` }} title={`${n} at ${i}${i === 7 ? '+' : ''}`} />
                <div className="text-[9px] text-white/35">{i === 7 ? '7+' : i}</div>
              </div>
            ))}
          </div>
        </div>
      </aside>
      {hover && (pane === 'cards' || pane === 'add') && layout === 'grid' && <HoverZoom {...hover} />}
      {zoomed && preview?.ext_id && (() => {
        const large = scryfallImage(preview.ext_id, 'large')
        return large ? <ImageZoom image={large} name={preview.name} onClose={() => setZoomed(false)} /> : null
      })()}
    </div>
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

type ComboFilter = 'all' | 'in_deck' | 'ready' | 'one'

function Combos({ info, busy, activeName, onPreview, onAddMany }: {
  info: CareerDeckInfo | null
  busy: boolean
  activeName: string | null
  onPreview: (p: CareerCombo['pieces'][number]) => void
  onAddMany: (ids: string[]) => void
}): React.JSX.Element {
  const [filter, setFilter] = useState<ComboFilter>('all')
  if (!info) {
    return busy
      ? <div className="flex items-center gap-2 text-sm text-white/45"><Loader2 className="h-4 w-4 animate-spin" /> Asking EDHREC for this commander’s combos…</div>
      : <div className="text-sm text-white/40">Couldn’t load combos.</div>
  }
  if (info.note) return <div className="text-sm text-white/45">{info.note}</div>
  const c = info.combos
  const counts = { in_deck: c.filter((x) => x.status === 'in_deck').length, ready: c.filter((x) => x.status === 'ready').length, one: c.filter((x) => x.missing === 1).length }
  const shown = c.filter((x) => filter === 'all' || (filter === 'one' ? x.missing === 1 : x.status === filter))
  const chip = (id: ComboFilter, label: string): React.JSX.Element => (
    <button onClick={() => setFilter(id)}
      className={`rounded-full border px-2.5 py-0.5 text-[11px] ${filter === id ? 'border-violet-400/60 bg-violet-500/20 text-violet-100' : 'border-white/10 text-white/50 hover:bg-white/10'}`}>{label}</button>
  )
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {chip('all', `All ${c.length}`)}
        {chip('in_deck', `In deck ${counts.in_deck}`)}
        {chip('ready', `Binder has the rest ${counts.ready}`)}
        {chip('one', `One card away ${counts.one}`)}
        {info.edhrecUrl && (
          <a href={info.edhrecUrl.replace('/commanders/', '/combos/')} target="_blank" rel="noreferrer"
            className="ml-auto flex items-center gap-1 text-[11px] text-white/40 hover:text-white/70">EDHREC combos <ExternalLink className="h-3 w-3" /></a>
        )}
      </div>
      <div className="space-y-1.5">
        {shown.map((x) => {
          const addable = x.pieces.filter((p) => !p.in_deck && p.binderId).map((p) => p.binderId as string)
          return (
            <div key={x.id} className="rounded-md border border-white/10 bg-white/[0.03] px-3 py-2">
              <div className="mb-1 flex flex-wrap items-center gap-1.5">
                {x.pieces.map((p) => (
                  <button key={p.name} onClick={() => onPreview(p)}
                    title={p.in_deck ? 'In this deck' : p.in_binder ? 'In your binder' : 'Not in your binder'}
                    className={`rounded px-1.5 py-0.5 text-xs ${activeName === p.name ? 'ring-1 ring-violet-400/60' : ''} ${
                      p.in_deck ? 'bg-emerald-500/15 text-emerald-200' : p.in_binder ? 'bg-amber-500/15 text-amber-100' : 'bg-red-500/15 text-red-200'}`}>
                    {p.name}
                  </button>
                ))}
                <span className={`ml-auto rounded px-1.5 py-0.5 text-[10px] ${
                  x.status === 'in_deck' ? 'bg-emerald-500/20 text-emerald-200' : x.status === 'ready' ? 'bg-amber-500/20 text-amber-100' : 'bg-white/10 text-white/50'}`}>
                  {x.status === 'in_deck' ? 'In deck' : x.status === 'ready' ? 'Binder has it' : `${x.missing} to pull`}
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] text-white/40">
                <span className="min-w-0 flex-1 truncate" title={x.results.join(' · ')}>{x.results.slice(0, 3).join(' · ')}</span>
                <span className="shrink-0 tabular-nums">{x.decks.toLocaleString()} decks</span>
                {addable.length > 0 && (
                  <button onClick={() => onAddMany(addable)}
                    className="flex shrink-0 items-center gap-1 rounded border border-white/10 px-1.5 py-0.5 text-white/60 hover:border-violet-400/50 hover:bg-violet-500/20 hover:text-violet-200">
                    <Plus className="h-3 w-3" /> Add {addable.length} from binder
                  </button>
                )}
                <a href={x.url} target="_blank" rel="noreferrer" title="Open on EDHREC" className="shrink-0 text-white/30 hover:text-white/70"><ExternalLink className="h-3 w-3" /></a>
              </div>
            </div>
          )
        })}
        {!shown.length && <p className="text-sm text-white/40">No combos in that group.</p>}
      </div>
      <p className="mt-3 text-[11px] text-white/30">
        EDHREC’s combos for this commander, most-played first. Green is in the deck, amber is a spare copy in your career binder, red you still have to pull.
        Two-card infinite combos raise the deck’s bracket — see the bracket panel.
      </p>
    </div>
  )
}

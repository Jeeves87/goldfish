/**
 * Career events: pick a tier, sign up a deck, then play the rounds — your pod
 * on the Goldfish table (Forge enforces the rules) or quick-simmed, any other pod
 * simmed or watched. Ends with standings, prizes and, with luck, a promo.
 */
import { useCallback,useEffect,useMemo,useState } from 'react'
import { Crown,Eye,Flag,Gift,Loader2,Play,Shuffle,Swords,Trophy,Users } from 'lucide-react'
import { GameTable } from '../game/GameTable'
import { careerBackUrl } from './careerBacks'
import type { CareerCard,CareerSave,Entrant,FinishResult,Pod,Tier } from './careerTypes'

const api = (): typeof window.atlis.mtg.career => window.atlis.mtg.career
const usd = (n: number): string => `$${n.toFixed(2)}`
const ord = (n: number): string => { const t = n % 100; return `${n}${t >= 11 && t <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}` }
type Run = <T>(fn: () => Promise<T>) => Promise<T | undefined>

const COLOR_DOT: Record<string, string> = { W: '#f8f1d8', U: '#3b82f6', B: '#4b4453', R: '#ef4444', G: '#22c55e' }
function Pips({ ci }: { ci: string[] }): React.JSX.Element {
  return <span className="inline-flex gap-0.5">{(ci.length ? ci : ['C']).map((c) => <span key={c} className="h-2 w-2 rounded-full border border-black/40" style={{ background: COLOR_DOT[c] ?? '#9ca3af' }} />)}</span>
}

export default function Events({ save, run, onChanged, onStatus }: { save: CareerSave; run: Run; onChanged: (s: CareerSave) => void; onStatus: (s: string | null) => void }): React.JSX.Element {
  const [finished, setFinished] = useState<FinishResult | null>(null)
  const [table, setTable] = useState<{ pod: number; names: Record<string, string>; spectate: boolean; settled?: boolean } | null>(null)

  const openTable = useCallback(async (pod: number) => {
    const setup = await run(() => api().podSetup(pod))
    if (!setup) return
    const ev = save.event
    if (!ev) return
    const tag = { kind: 'career' as const, eventId: ev.id, round: ev.round, pod, names: setup.names, spectate: setup.spectate }
    const ok = await run(async () => { await window.atlis.mtg.gameStart({ deck: setup.deck, opponents: setup.opponents, spectate: setup.spectate, tag }); return true })
    if (!ok) return
    setTable({ pod, names: setup.names, spectate: setup.spectate })
  }, [run, save.event])

  // A pod game kept running while you were elsewhere in Goldfish: back to its table.
  useEffect(() => {
    void window.atlis.mtg.gameSnapshot().then((s) => {
      const t = s?.tag
      const ev = save.event
      if (t?.kind !== 'career' || !ev || t.eventId !== ev.id || t.round !== ev.round) return
      setTable({ pod: t.pod, names: t.names, spectate: t.spectate, settled: !!ev.pods[t.pod]?.winner })
    })
    // Only on arrival: the table then follows the game itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Settled already (reported before you switched away and came back)? Then the result stands. */
  const alreadySettled = async (pod: number): Promise<boolean> => !!(await api().state())?.event?.pods[pod]?.winner

  if (table) {
    return (
      <GameTable
        onStatus={onStatus}
        cardBack={`career:${save.back}`}
        exitLabel="Back to the event"
        onExit={() => setTable(null)}
        onYouLost={table.spectate ? undefined : () => {
          // Out of the game: the pod is settled now (among the survivors) so you can leave.
          setTable((t) => (t ? { ...t, settled: true } : t))
          void run(async () => {
            if (await alreadySettled(table.pod)) return
            onChanged(await api().resolvePod(table.pod, null, 'played', ['you']))
            onStatus("You're out — the pod is settled among the others. Watch on, or Leave to get back to the event.")
          })
        }}
        onOver={(winner) => {
          if (table.settled) return
          void run(async () => {
            if (await alreadySettled(table.pod)) return
            const id = await api().winnerFromTable(table.names, winner)
            if (id) onChanged(await api().resolvePod(table.pod, id, table.spectate ? 'watched' : 'played'))
            else onStatus('Couldn’t tell who won that game — sim the pod instead.')
          })
        }}
      />
    )
  }

  if (finished) return <Finish result={finished} save={save} run={run} onChanged={onChanged} onDone={() => setFinished(null)} />
  if (save.event) return <Running save={save} run={run} onChanged={onChanged} onFinished={setFinished} onTable={(p) => void openTable(p)} />
  return <Tiers save={save} run={run} onChanged={onChanged} />
}

// ---------------------------------------------------------------- choose an event

function Tiers({ save, run, onChanged }: { save: CareerSave; run: Run; onChanged: (s: CareerSave) => void }): React.JSX.Element {
  const [tiers, setTiers] = useState<Tier[] | null>(null)
  const [pick, setPick] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  useEffect(() => { void run(() => api().tiers()).then((t) => setTiers(t ?? [])) }, [run, save])
  useEffect(() => api().onProgress((m) => setProgress(String(m))), [])
  if (!tiers) return <Loader2 className="h-4 w-4 animate-spin text-white/50" />
  return (
    <div className="space-y-4">
      {!save.decks.length && <div className="rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-100">Build a deck first (Decks tab) — every event needs a 100-card Commander deck.</div>}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {tiers.map((t) => {
          const ok = t.eligible.filter((e) => e.ok)
          const chosen = pick[t.id] ?? ok[0]?.deckId ?? ''
          const afford = t.entry <= save.cash
          return (
            <div key={t.id} className="flex flex-col rounded-lg border border-white/10 bg-gradient-to-b from-white/[0.05] to-transparent p-4">
              <div className="flex items-center gap-2 text-base font-semibold text-white"><Trophy className="h-4 w-4 text-amber-300" />{t.name}</div>
              <div className="mt-1 text-xs text-white/50">{t.blurb}</div>
              <div className="mt-3 grid grid-cols-2 gap-y-1 text-xs text-white/70">
                <span>Bracket</span><span className="text-right font-medium text-white">{t.bracket}</span>
                <span>Entry</span><span className="text-right font-medium text-white">{t.entry ? usd(t.entry) : 'Free'}</span>
                <span>Players</span><span className="text-right">{t.players} · {t.rounds} rounds</span>
              </div>
              <div className="mt-3 space-y-0.5 text-[11px]">
                {t.prizes.map((p, i) => (p.cash || p.packs) ? (
                  <div key={i} className="flex justify-between text-white/60"><span>{ord(i + 1)}</span><span>{[p.cash ? usd(p.cash) : '', p.packs ? `${p.packs} pack${p.packs > 1 ? 's' : ''}` : ''].filter(Boolean).join(' + ')}</span></div>
                ) : null)}
                {t.promo.win > 0 && <div className="pt-1 text-fuchsia-200/80"><Gift className="mr-1 inline h-3 w-3" />Winner: {Math.round(t.promo.win * 100)}% promo chance{t.promo.legendary ? ` · Guru lands possible` : ''}</div>}
              </div>
              <div className="mt-auto space-y-2 pt-4">
                <select value={chosen} onChange={(e) => setPick((p) => ({ ...p, [t.id]: e.target.value }))} className="w-full rounded border border-white/10 bg-black/40 px-2 py-1 text-xs text-white">
                  {t.eligible.map((e) => <option key={e.deckId} value={e.deckId} disabled={!e.ok}>{e.name} · B{e.bracket} · power {e.power}{e.ok ? '' : ' (not eligible)'}</option>)}
                  {!t.eligible.length && <option value="">No decks</option>}
                </select>
                {t.eligible.find((e) => e.deckId === chosen)?.why && <div className="text-[11px] text-rose-300/80">{t.eligible.find((e) => e.deckId === chosen)?.why}</div>}
                <button disabled={!chosen || !afford || !!busy || !t.eligible.find((e) => e.deckId === chosen)?.ok}
                  onClick={async () => { setBusy(t.id); setProgress(null); const s = await run(() => api().enter(t.id, chosen)); setBusy(null); if (s) onChanged(s) }}
                  className="flex w-full items-center justify-center gap-1.5 rounded-md bg-amber-500/80 px-3 py-1.5 text-sm font-semibold text-black hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-40">
                  {busy === t.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Swords className="h-4 w-4" />}{t.entry ? `Enter · ${usd(t.entry)}` : 'Sit down'}
                </button>
                {busy === t.id && <div className="text-[11px] text-white/50">{progress ?? 'Finding opponents…'} (first time takes a minute — decks are looked up and rated)</div>}
                {!afford && <div className="text-[11px] text-rose-300/80">Need {usd(t.entry - save.cash)} more.</div>}
              </div>
            </div>
          )
        })}
      </div>
      {save.results.length > 0 && (
        <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3">
          <div className="mb-2 text-xs font-medium text-white/60">Past events</div>
          {[...save.results].reverse().slice(0, 15).map((r) => (
            <div key={r.id} className="flex items-center gap-3 border-b border-white/5 py-1 text-sm last:border-0">
              <span className={`w-12 font-semibold ${r.place === 1 ? 'text-amber-300' : r.place <= 4 ? 'text-white' : 'text-white/45'}`}>{ord(r.place)}/{r.of}</span>
              <span className="flex-1 text-white/75">{r.name} <span className="text-white/35">· {r.deckName}</span></span>
              <span className="text-xs text-white/55">{[r.prize.cash ? usd(r.prize.cash) : '', r.prize.packs ? `${r.prize.packs} packs` : '', r.prize.promo ? `${r.prize.promo} promo` : ''].filter(Boolean).join(' · ') || '—'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- running event

function Running({ save, run, onChanged, onFinished, onTable }: {
  save: CareerSave; run: Run; onChanged: (s: CareerSave) => void; onFinished: (f: FinishResult) => void; onTable: (pod: number) => void
}): React.JSX.Element {
  const ev = save.event!
  const byId = useMemo(() => new Map(ev.entrants.map((e) => [e.id, e])), [ev])
  const mine = ev.pods.findIndex((p) => p.seats.includes('you'))
  const myDone = mine < 0 || !!ev.pods[mine].winner
  const table = [...ev.entrants].sort((a, b) => b.points - a.points || b.wins - a.wins)
  const last = ev.history[ev.history.length - 1]
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-4 rounded-lg border border-amber-400/20 bg-amber-500/[0.06] px-4 py-3">
        <Trophy className="h-6 w-6 text-amber-300" />
        <div><div className="text-lg font-semibold text-white">{ev.name}</div><div className="text-xs text-white/50">Bracket {ev.bracket} · {ev.entrants.length} players · prize packs: {ev.featuredSetName}</div></div>
        <div className="ml-4 text-2xl font-bold text-white">Round {ev.round}<span className="text-white/40">/{ev.rounds}</span></div>
        <button onClick={() => { if (confirm('Drop from the event? The entry fee is gone and there are no prizes.')) void run(async () => onChanged(await api().drop())) }}
          className="ml-auto flex items-center gap-1 rounded px-2 py-1 text-xs text-white/40 hover:bg-white/5 hover:text-rose-300"><Flag className="h-3.5 w-3.5" /> Drop</button>
      </div>

      {last && (
        <div className="rounded-md border border-white/10 bg-white/[0.02] px-3 py-2 text-xs text-white/60">
          Round {last.round}: {last.pods.map((p, i) => <span key={i} className="mr-3">{byId.get(p.winner ?? '')?.name ?? '?'} won{p.how === 'played' ? ' (played)' : p.how === 'watched' ? ' (watched)' : ''}</span>)}
        </div>
      )}

      <div className="grid grid-cols-[1fr_300px] gap-4">
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {ev.pods.map((p, i) => <PodCard key={`${ev.round}-${i}`} pod={p} idx={i} mine={i === mine} byId={byId} run={run} onChanged={onChanged} onTable={onTable} />)}
        </div>
        <div className="rounded-lg border border-white/10 bg-white/[0.02] p-3">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-white/60"><Users className="h-3.5 w-3.5" /> Standings</div>
          {table.map((e, i) => (
            <div key={e.id} className={`flex items-center gap-2 py-0.5 text-sm ${e.id === 'you' ? 'font-semibold text-amber-200' : 'text-white/70'}`}>
              <span className="w-5 text-right text-[11px] text-white/35">{i + 1}</span>
              <span className="flex-1 truncate">{e.name}</span>
              <span className="text-[11px] text-white/40" title="Deck power">{e.power}</span>
              <span className="w-8 text-right tabular-nums">{e.points}</span>
            </div>
          ))}
          <button disabled={!myDone} onClick={() => void run(async () => { const r = await api().finishRound(); onChanged(r.save); if (r.finished) onFinished(r.finished) })}
            className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-md bg-violet-500/80 px-3 py-2 text-sm font-medium text-white hover:bg-violet-500 disabled:opacity-40">
            <Shuffle className="h-4 w-4" />{ev.round >= ev.rounds ? 'Finish the event' : 'Finish round'}
          </button>
          {!myDone && <div className="mt-1 text-[11px] text-white/40">Play or sim your own pod first. Other pods sim when the round ends, unless you watch them.</div>}
        </div>
      </div>
    </div>
  )
}

function PodCard({ pod, idx, mine, byId, run, onChanged, onTable }: {
  pod: Pod; idx: number; mine: boolean; byId: Map<string, Entrant>; run: Run; onChanged: (s: CareerSave) => void; onTable: (pod: number) => void
}): React.JSX.Element {
  return (
    <div className={`rounded-lg border p-3 ${mine ? 'border-amber-400/40 bg-amber-500/[0.05]' : 'border-white/10 bg-white/[0.02]'}`}>
      <div className="mb-2 flex items-center gap-2 text-xs font-medium text-white/60">Pod {idx + 1}{mine && <span className="rounded bg-amber-500/30 px-1.5 text-amber-100">your table</span>}
        {pod.winner && <span className="ml-auto flex items-center gap-1 text-emerald-300"><Crown className="h-3.5 w-3.5" />{byId.get(pod.winner)?.name}</span>}
      </div>
      <div className="space-y-1.5">
        {pod.seats.map((id) => {
          const e = byId.get(id)
          if (!e) return null
          return (
            <div key={id} className={`flex items-center gap-2 rounded px-1 ${pod.winner === id ? 'bg-emerald-500/10' : ''}`}>
              {e.image ? <img src={e.image} alt="" className="h-9 w-[26px] rounded-sm object-cover object-top" /> : <div className="h-9 w-[26px] rounded-sm bg-white/10" />}
              <div className="min-w-0 flex-1">
                <div className={`truncate text-sm ${id === 'you' ? 'font-semibold text-amber-100' : 'text-white/85'}`}>{e.name} <Pips ci={e.ci} /></div>
                <div className="truncate text-[11px] text-white/45">{e.deckName}</div>
              </div>
              <div className="text-right text-[11px] text-white/45" title="Deck power, 0–100">⚡{e.power}</div>
            </div>
          )
        })}
      </div>
      {!pod.winner && (
        <div className="mt-3 flex gap-2">
          {mine ? (
            <>
              <button onClick={() => onTable(idx)} className="flex items-center gap-1.5 rounded-md bg-amber-500/80 px-3 py-1.5 text-xs font-semibold text-black hover:bg-amber-400"><Play className="h-3.5 w-3.5" /> Play it</button>
              <button onClick={() => void run(async () => onChanged(await api().resolvePod(idx, null, 'sim')))} className="rounded-md bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/20">Sim my game</button>
            </>
          ) : (
            <button onClick={() => onTable(idx)} className="flex items-center gap-1.5 rounded-md bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/20"><Eye className="h-3.5 w-3.5" /> Watch in Forge</button>
          )}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- finish + promo

function Finish({ result, save, run, onChanged, onDone }: { result: FinishResult; save: CareerSave; run: Run; onChanged: (s: CareerSave) => void; onDone: () => void }): React.JSX.Element {
  const [promo, setPromo] = useState<{ card: CareerCard; value: number; rarity: string } | null | undefined>(undefined)
  const [flipped, setFlipped] = useState(false)
  const owed = save.results[save.results.length - 1]?.prize.promo
  useEffect(() => {
    if (!owed) { setPromo(null); return }
    void run(async () => {
      const p = await api().claimPromo()
      setPromo(p)
      onChanged((await api().state()) as CareerSave)
      setTimeout(() => setFlipped(true), 900)
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const glow = promo?.rarity === 'legendary' ? 'rgba(255,200,60,.95)' : promo?.rarity === 'rare' ? 'rgba(200,120,255,.9)' : 'rgba(120,200,255,.8)'
  return (
    <div className="mx-auto max-w-2xl space-y-5 rounded-xl border border-white/10 bg-white/[0.03] p-6 text-center">
      <Trophy className={`mx-auto h-12 w-12 ${result.place === 1 ? 'text-amber-300' : 'text-white/50'}`} />
      <div className="text-3xl font-bold text-white">{ord(result.place)} of {result.of}</div>
      <div className="flex justify-center gap-6 text-sm text-white/70">
        <span>{result.cash ? <b className="text-emerald-300">+{usd(result.cash)}</b> : 'No cash'}</span>
        <span>{result.packs ? <b className="text-amber-200">{result.packs} prize pack{result.packs > 1 ? 's' : ''}</b> : 'No packs'}</span>
        {result.back && <span className="text-fuchsia-200">New card back unlocked!</span>}
      </div>
      {owed && (
        <div className="flex flex-col items-center gap-2">
          <div className="text-sm text-fuchsia-200"><Gift className="mr-1 inline h-4 w-4" />{owed === 'legendary' ? 'A legendary promo!' : owed === 'rare' ? 'A rare promo!' : 'A promo card!'}</div>
          <style>{`.pr-card{perspective:1000px}.pr-inner{position:relative;width:100%;height:100%;transition:transform .8s cubic-bezier(.2,.8,.2,1);transform-style:preserve-3d}.pr-flip .pr-inner{transform:rotateY(180deg)}.pr-face{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:4.5%/3.3%;overflow:hidden}.pr-front{transform:rotateY(180deg)}`}</style>
          <div className={`pr-card aspect-[63/88] w-56 ${flipped ? 'pr-flip' : ''}`}>
            <div className="pr-inner">
              <div className="pr-face"><img src={careerBackUrl(save.back)} alt="" className="h-full w-full" /></div>
              <div className="pr-face pr-front bg-black" style={{ boxShadow: `0 0 30px 6px ${glow}` }}>
                {promo?.card.image ? <img src={promo.card.image} alt={promo.card.name} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-white/50" /></div>}
              </div>
            </div>
          </div>
          {flipped && promo && <div className="text-sm text-white">{promo.card.name} <span className="text-white/45">· {promo.card.setName}</span> · <b className="text-amber-300">{usd(promo.value)}</b></div>}
          {promo === null && <div className="text-xs text-white/40">Couldn’t reach Scryfall for the promo — it stays owed and arrives next time.</div>}
        </div>
      )}
      <div className="mx-auto max-w-sm text-left">
        {result.standings.slice(0, 8).map((e, i) => (
          <div key={e.id} className={`flex justify-between py-0.5 text-sm ${e.id === 'you' ? 'font-semibold text-amber-200' : 'text-white/60'}`}><span>{i + 1}. {e.name} <span className="text-white/35">· {e.commander}</span></span><span>{e.points}</span></div>
        ))}
      </div>
      <button onClick={onDone} className="rounded-md bg-white/10 px-4 py-2 text-sm text-white hover:bg-white/20">Back to events</button>
    </div>
  )
}

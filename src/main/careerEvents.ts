/**
 * Career tournaments: the field, the pods, the results, the prizes.
 *
 * RIVALS are real decks with names on them, gathered once and kept across
 * careers (setting `career_rivals_v1`):
 *  - "pack" rivals built the way you build — from simulated packs of the
 *    career's sets — so the kitchen-table tier is a fair fight;
 *  - Forge's bundled Commander precons, the Bracket 2 regulars;
 *  - EDHREC average decks for popular commanders at Bracket 3 and 4 — a
 *    typical real build at exactly that bracket.
 * Every rival is power-rated from its actual cards (career.powerOf) and its
 * bracket is checked by Game Changer count; one that turns out stronger than
 * an event allows is not seated there.
 *
 * PODS are four players (three when the field divides that way). Round one is
 * random, later rounds pair by points, Swiss style. A pod you're in is played
 * in Forge on the Goldfish table, or quick-simmed; every other pod is simmed —
 * win chance by power with plenty of luck — unless you choose to watch it
 * play out in Forge, in which case Forge's result stands.
 */
import { randomUUID } from 'crypto'
import { existsSync,mkdirSync,readFileSync,writeFileSync } from 'fs'
import { join } from 'path'
import * as db from './db'
import * as mtg from './mtg'
import * as edhrec from './edhrec'
import * as forgeGame from './forgeGame'
import { drawPack,loadBoosterModel } from './boosters'
import { fullBracket } from './careerDeckInfo'
import {
basicsFor,canCommand,deckView,isBasic,load,money,must,powerOf,save,toCareerCard,
type ActiveEvent,type CareerCard,type CareerSave
} from './career'

const RIVALS_KEY = 'career_rivals_v1'

// ---------------------------------------------------------------- tiers

export interface Prize { cash: number; packs: number }
export interface Tier {
  id: string
  name: string
  blurb: string
  bracket: number
  entry: number
  players: number
  rounds: number
  /** Prizes for 1st, 2nd, 3rd, 4th. */
  prizes: Prize[]
  rivals: Array<Rival['source']>
  /** Chance the winner (and, smaller, the rest of the top 4) takes a promo, and how rare it can be. */
  promo: { win: number; top4: number; rare: number; legendary: number }
}

export const TIERS: Tier[] = [
  {
    id: 'kitchen', name: 'Kitchen Table', blurb: 'Free. Three friends who also just cracked packs.',
    bracket: 2, entry: 0, players: 4, rounds: 2,
    prizes: [{ cash: 6, packs: 1 }, { cash: 2, packs: 0 }, { cash: 0, packs: 0 }, { cash: 0, packs: 0 }],
    rivals: ['pack'], promo: { win: 0.1, top4: 0, rare: 0, legendary: 0 }
  },
  {
    id: 'fnm', name: 'Friday Night Commander', blurb: 'Bracket 2 at the local store. Precons and their owners.',
    bracket: 2, entry: 5, players: 8, rounds: 3,
    prizes: [{ cash: 30, packs: 2 }, { cash: 15, packs: 1 }, { cash: 6, packs: 1 }, { cash: 3, packs: 0 }],
    rivals: ['precon', 'pack'], promo: { win: 0.35, top4: 0.05, rare: 0.15, legendary: 0.02 }
  },
  {
    id: 'upgraded', name: 'Upgraded Night', blurb: 'Bracket 3. Real decks, up to three Game Changers.',
    bracket: 3, entry: 15, players: 12, rounds: 3,
    prizes: [{ cash: 80, packs: 4 }, { cash: 40, packs: 2 }, { cash: 20, packs: 1 }, { cash: 10, packs: 1 }],
    rivals: ['edhrec3', 'precon'], promo: { win: 0.6, top4: 0.15, rare: 0.3, legendary: 0.06 }
  },
  {
    id: 'open', name: 'Bracket 4 Open', blurb: 'High power, no holds barred (short of cEDH). Big purse.',
    bracket: 4, entry: 35, players: 16, rounds: 4,
    prizes: [{ cash: 250, packs: 6 }, { cash: 120, packs: 3 }, { cash: 60, packs: 2 }, { cash: 30, packs: 1 }],
    rivals: ['edhrec4', 'edhrec3'], promo: { win: 1, top4: 0.3, rare: 0.5, legendary: 0.15 }
  }
]

// ---------------------------------------------------------------- card backs

/** Sleeve designs. Prices in career dollars; `prizeOnly` ones come from promos at bigger events. */
export const BACKS: Array<{ id: string; name: string; price: number; prizeOnly?: boolean }> = [
  { id: 'classic', name: 'Classic Brown', price: 0 },
  { id: 'arcane', name: 'Arcane Violet', price: 4 },
  { id: 'ember', name: 'Ember', price: 4 },
  { id: 'tide', name: 'Tidecaller', price: 4 },
  { id: 'verdant', name: 'Verdant', price: 4 },
  { id: 'obsidian', name: 'Obsidian & Gold', price: 10 },
  { id: 'sigil', name: 'Planeswalker Sigil', price: 15 },
  { id: 'prism', name: 'Guru Prism', price: 0, prizeOnly: true },
  { id: 'champion', name: "Champion's Crest", price: 0, prizeOnly: true }
]

export function buyBack(id: string): CareerSave {
  const s = must()
  const b = BACKS.find((x) => x.id === id)
  if (!b) throw new Error('No such card back.')
  if (b.prizeOnly) throw new Error(`${b.name} isn't for sale — it's won at events.`)
  if (s.backs.includes(id)) throw new Error('You already own that one.')
  if (b.price > s.cash) throw new Error(`${b.name} costs $${b.price.toFixed(2)}.`)
  s.backs.push(id)
  money(s, -b.price, `Card back: ${b.name}`)
  save(s)
  return s
}

export function equipBack(id: string): CareerSave {
  const s = must()
  if (!s.backs.includes(id)) throw new Error("You don't own that card back.")
  s.back = id
  save(s)
  return s
}

// ---------------------------------------------------------------- rivals

export interface Rival {
  id: string
  /** The person. */
  name: string
  deckName: string
  source: 'pack' | 'precon' | 'edhrec3' | 'edhrec4'
  bracket: number
  power: number
  commander: string
  image: string | null
  ci: string[]
  /** Forge .dck path. */
  path: string
  /** Card name key → Scryfall id, for art on the table. */
  art: Record<string, string>
}

const FIRST = ['Mara', 'Dev', 'Jun', 'Priya', 'Tomas', 'Kenji', 'Ada', 'Rafa', 'Noor', 'Eli', 'Sasha', 'Owen', 'Lena', 'Marcus', 'Ivy', 'Theo',
  'Bea', 'Kofi', 'Rosa', 'Felix', 'Yuki', 'Dana', 'Omar', 'Wren', 'Gus', 'Tess', 'Hank', 'Zoe', 'Ravi', 'Mel', 'Cal', 'Nia']
const LAST = ['V.', 'K.', 'R.', 'O.', 'T.', 'M.', 'S.', 'B.', 'L.', 'D.', 'P.', 'H.']
const personName = (): string => `${FIRST[Math.floor(Math.random() * FIRST.length)]} ${LAST[Math.floor(Math.random() * LAST.length)]}`

function rivals(): Record<string, Rival> {
  try {
    return JSON.parse(db.getSetting(RIVALS_KEY) || '{}') as Record<string, Rival>
  } catch {
    return {}
  }
}
function saveRivals(r: Record<string, Rival>): void {
  db.setSetting(RIVALS_KEY, JSON.stringify(r))
}

let careerDir = ''
export function setDataDir(dir: string): void {
  careerDir = join(dir, 'career')
}
function decksDir(): string {
  const d = join(careerDir || '.', 'decks')
  if (!existsSync(d)) mkdirSync(d, { recursive: true })
  return d
}

/** Forge's name for a card: the front face of a double-faced card. */
const forgeName = (name: string): string => name.split(' // ')[0]

function writeDck(id: string, title: string, commander: string, main: Array<{ name: string; n: number }>): string {
  const file = join(decksDir(), `${id}.dck`)
  const text = ['[metadata]', `Name=${title}`, '[Commander]', `1 ${forgeName(commander)}`, '[Main]', ...main.map((c) => `${c.n} ${forgeName(c.name)}`), ''].join('\r\n')
  writeFileSync(file, text, 'utf8')
  return file
}

const bracketOf = (cards: Array<{ gc: boolean }>): number => {
  const gc = cards.filter((c) => c.gc).length
  return gc > 3 ? 4 : gc > 0 ? 3 : 2
}

/** Rate a named decklist against Scryfall; null when its commander can't be found. */
async function rateList(commanderName: string, names: string[]): Promise<{ cards: CareerCard[]; commander: CareerCard; power: number; bracket: number } | null> {
  const { found } = await mtg.cardsByNames([commanderName, ...names])
  const byName = new Map(found.map((c) => [forgeName(c.name).toLowerCase(), toCareerCard(c)]))
  const commander = byName.get(forgeName(commanderName).toLowerCase())
  if (!commander) return null
  const cards = names.map((n) => byName.get(forgeName(n).toLowerCase())).filter((c): c is CareerCard => !!c)
  const all = [commander, ...cards]
  return { cards, commander, power: powerOf(all), bracket: bracketOf(all) }
}

function artOf(cards: CareerCard[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const c of cards) out[db.cardNameKey(c.name)] = c.id
  return out
}

async function preconRival(taken: Set<string>): Promise<Rival | null> {
  const all = (await forgeGame.listDecks()).filter((d) => d.kind === 'precon' && !taken.has(d.path))
  if (!all.length) return null
  const d = all[Math.floor(Math.random() * all.length)]
  let commander = ''
  const names: string[] = []
  let section = ''
  for (const raw of readFileSync(d.path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (/^\[.*\]$/.test(line)) { section = line.toLowerCase(); continue }
    const m = /^(\d+)\s+([^|]+)/.exec(line)
    if (!m) continue
    if (section === '[commander]' && !commander) commander = m[2].trim()
    else if (section === '[main]') names.push(m[2].trim())
  }
  if (!commander) return null
  const r = await rateList(commander, names)
  if (!r) return null
  return {
    id: randomUUID(), name: personName(), deckName: d.name, source: 'precon', bracket: Math.max(2, r.bracket), power: r.power,
    commander: r.commander.name, image: r.commander.image, ci: r.commander.ci, path: d.path, art: {}
  }
}

async function edhrecRival(bracket: 3 | 4, taken: Set<string>): Promise<Rival | null> {
  const pool = db.listTopCommanderStats(300).filter((c) => !taken.has(c.name))
  for (let attempt = 0; attempt < 4 && pool.length; attempt++) {
    const pick = pool.splice(Math.floor(Math.random() * pool.length), 1)[0]
    const list = await edhrec.averageDeck({ commanders: [pick.name], bracket }).catch(() => null)
    if (!list || list.commanders.length !== 1) continue
    const main = list.cards.filter((c) => c.board === 'main')
    const r = await rateList(list.commanders[0], main.map((c) => c.name))
    if (!r) continue
    const id = randomUUID()
    const path = writeDck(id, `${list.commanders[0]} (B${bracket})`, r.commander.name, main.map((c) => ({ name: c.name, n: c.quantity })))
    return {
      id, name: personName(), deckName: `${r.commander.name} — average B${bracket}`, source: bracket === 3 ? 'edhrec3' : 'edhrec4',
      bracket: Math.max(bracket, r.bracket), power: r.power, commander: r.commander.name, image: r.commander.image, ci: r.commander.ci,
      path, art: artOf([r.commander, ...r.cards])
    }
  }
  return null
}

/** Someone who opened ~14 packs of these sets and built the best Commander deck they could. */
async function packRival(sets: string[]): Promise<Rival | null> {
  const pulled: Array<{ id: string; foil: boolean }> = []
  for (let i = 0; i < 14; i++) {
    const model = await loadBoosterModel(sets[Math.floor(Math.random() * sets.length)], 'play')
    if (model) drawPack(model, pulled)
  }
  if (!pulled.length) return null
  const found = await mtg.cardsByIds(pulled.map((p) => p.id))
  const pool = [...found.values()].map(toCareerCard)
  const commanders = pool.filter(canCommand).sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9))
  for (const cmd of commanders.slice(0, 3)) {
    const seen = new Set([cmd.name])
    const picks = pool
      .filter((c) => !isBasic(c) && c.commanderLegal && c.ci.every((x) => cmd.ci.includes(x)) && !seen.has(c.name) && !!seen.add(c.name))
      .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9))
      .slice(0, 62)
    if (picks.length < 20) continue
    const basics = basicsFor(cmd, picks)
    const BASIC: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest', C: 'Wastes' }
    const id = randomUUID()
    const main = [...picks.map((c) => ({ name: c.name, n: 1 })), ...Object.entries(basics).filter(([, n]) => n).map(([k, n]) => ({ name: BASIC[k], n }))]
    const path = writeDck(id, `${cmd.name} (pack-built)`, cmd.name, main)
    return {
      id, name: personName(), deckName: `${cmd.name} — pack-built`, source: 'pack', bracket: bracketOf([cmd, ...picks]),
      power: powerOf([cmd, ...picks]), commander: cmd.name, image: cmd.image, ci: cmd.ci, path, art: artOf([cmd, ...picks])
    }
  }
  return null
}

function careerSets(s: CareerSave): string[] {
  if (s.config.starterSets.length) return s.config.starterSets
  const fromBinder = [...new Set(Object.values(s.binder).map((e) => s.cards[e.id]?.set).filter((x): x is string => !!x))]
  return fromBinder.length ? fromBinder.slice(0, 4) : ['fdn']
}

/**
 * Seat `need` rivals for a tier: reuse ones already gathered (pack rivals are
 * reused only for the same sets), make new ones for the rest.
 */
async function gatherField(tier: Tier, need: number, s: CareerSave, onProgress: (msg: string) => void): Promise<Rival[]> {
  const pool = rivals()
  const sets = careerSets(s)
  const setsKey = sets.slice().sort().join(',')
  const fits = (r: Rival): boolean => tier.rivals.includes(r.source) && r.bracket <= tier.bracket && existsSync(r.path) &&
    (r.source !== 'pack' || (r as Rival & { sets?: string }).sets === setsKey)
  const reuse = Object.values(pool).filter(fits).sort(() => Math.random() - 0.5)
  // Keep the field fresh: at most two thirds familiar faces once the pool is deep.
  const picked = reuse.slice(0, Math.min(need, Math.ceil(need * (reuse.length > need * 2 ? 0.67 : 1))))
  const taken = new Set<string>([...picked.map((r) => r.path), ...picked.map((r) => r.commander)])
  let fails = 0
  while (picked.length < need && fails < 8) {
    const source = tier.rivals[picked.length % tier.rivals.length]
    onProgress(`Finding opponents… ${picked.length}/${need}`)
    let r: Rival | null = null
    try {
      r = source === 'precon' ? await preconRival(taken)
        : source === 'pack' ? await packRival(sets)
        : await edhrecRival(source === 'edhrec4' ? 4 : 3, taken)
    } catch { r = null }
    if (!r || r.bracket > tier.bracket) { fails++; continue }
    if (source === 'pack') (r as Rival & { sets?: string }).sets = setsKey
    pool[r.id] = r
    taken.add(r.path).add(r.commander)
    picked.push(r)
  }
  // Short on fresh decks (offline, no Forge): fill from anything already rated that fits the bracket.
  for (const r of Object.values(pool)) {
    if (picked.length >= need) break
    if (r.bracket <= tier.bracket && existsSync(r.path) && !taken.has(r.path)) { picked.push(r); taken.add(r.path) }
  }
  saveRivals(pool)
  if (picked.length < need) throw new Error(`Couldn't find enough ${tier.name} opponents (${picked.length}/${need}). Is Forge installed, and are you online?`)
  return picked
}

// ---------------------------------------------------------------- events

export interface TierView extends Tier { eligible: Array<{ deckId: string; name: string; bracket: number; power: number; ok: boolean; why: string | null }> }

export async function tiers(): Promise<TierView[]> {
  const s = load()
  // The full bracket check (combos, land denial, extra turns, tutors as well
  // as Game Changers); Game Changers alone when Scryfall/EDHREC are offline.
  const decks = await Promise.all((s?.decks ?? []).map(async (d) => ({ d, v: deckView(d.id, s as CareerSave), full: await fullBracket(d.id) })))
  return TIERS.map((t) => ({
    ...t,
    eligible: decks.map(({ d, v, full }) => {
      const why = !v.commander ? 'Its commander is missing.'
        : full.bracket > t.bracket ? `Bracket ${full.bracket} (${full.why ?? `${v.gameChangers.length} Game Changers`}) — this event is Bracket ${t.bracket}.`
        : null
      return { deckId: d.id, name: d.name, bracket: full.bracket, power: v.power, ok: !why, why }
    })
  }))
}

export async function enter(tierId: string, deckId: string, onProgress: (msg: string) => void = () => undefined): Promise<CareerSave> {
  const tier = TIERS.find((t) => t.id === tierId)
  if (!tier) throw new Error('No such event.')
  let s = must()
  if (s.event) throw new Error(`You're already in ${s.event.name}. Finish or drop it first.`)
  const deck = s.decks.find((d) => d.id === deckId)
  if (!deck) throw new Error('Pick one of your decks.')
  const v = deckView(deckId, s)
  const full = await fullBracket(deckId)
  if (full.bracket > tier.bracket) throw new Error(`${deck.name} is Bracket ${full.bracket} (${full.why ?? `${v.gameChangers.length} Game Changers`}); ${tier.name} is Bracket ${tier.bracket}. See the deck's bracket panel for what to cut.`)
  if (tier.entry > s.cash) throw new Error(`Entry is $${tier.entry.toFixed(2)} — you have $${s.cash.toFixed(2)}.`)
  const field = await gatherField(tier, tier.players - 1, s, onProgress)
  const sets = careerSets(s)
  const featured = sets[Math.floor(Math.random() * sets.length)]
  s = must() // re-read after the long wait
  const ev: ActiveEvent = {
    id: randomUUID(),
    tier: tier.id,
    name: tier.name,
    bracket: tier.bracket,
    deckId,
    featuredSet: featured,
    featuredSetName: db.listMtgSets().find((x) => x.code === featured)?.name ?? featured.toUpperCase(),
    rounds: tier.rounds,
    round: 0,
    entrants: [
      { id: 'you', name: 'You', deckName: deck.name, rivalId: null, points: 0, wins: 0, power: v.power, commander: v.commander?.name ?? '?', image: v.commander?.image ?? null, ci: v.commander?.ci ?? [] },
      ...field.map((r) => ({ id: r.id, name: r.name, deckName: r.deckName, rivalId: r.id, points: 0, wins: 0, power: r.power, commander: r.commander, image: r.image, ci: r.ci }))
    ],
    pods: [],
    history: [],
    startedAt: Date.now()
  }
  if (tier.entry) money(s, -tier.entry, `Entry: ${tier.name}`)
  s.event = ev
  pair(ev)
  save(s)
  return s
}

function shuffle<T>(a: T[]): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/** Pods of 4 (a field of 6 or 9 can't, so some pods take 3). Round 1 random, then by points. */
function pair(ev: ActiveEvent): void {
  ev.round++
  const order = ev.round === 1
    ? shuffle(ev.entrants.map((e) => e.id))
    : shuffle(ev.entrants.slice()).sort((a, b) => b.points - a.points).map((e) => e.id)
  const n = order.length
  // Fours where possible; 4k+3 adds one three, 4k+2 two, 4k+1 three.
  const threes = [0, 3, 2, 1][n % 4]
  const sizes = [...Array(Math.max(0, (n - threes * 3) / 4)).fill(4), ...Array(threes).fill(3)] as number[]
  ev.pods = []
  let i = 0
  for (const size of sizes) { ev.pods.push({ seats: order.slice(i, i + size), winner: null, how: null }); i += size }
}

/** Who wins a pod, by power with a lot of luck: e^(power/15) shares. */
function simWinner(ev: ActiveEvent, seats: string[]): string {
  const w = seats.map((id) => Math.exp((ev.entrants.find((e) => e.id === id)?.power ?? 30) / 15))
  let roll = Math.random() * w.reduce((a, b) => a + b, 0)
  for (let i = 0; i < seats.length; i++) { roll -= w[i]; if (roll <= 0) return seats[i] }
  return seats[seats.length - 1]
}

export function myPodIndex(ev: ActiveEvent): number {
  return ev.pods.findIndex((p) => p.seats.includes('you'))
}

/**
 * Settle one pod. `winner` is an entrant id from a Forge game (played or
 * watched); null simulates it. When every pod of the round is settled, the
 * round scores and the next is paired — or the event ends and pays out.
 */
export function resolvePod(podIdx: number, winner: string | null, how: 'played' | 'watched' | 'sim' = winner ? 'played' : 'sim', out: string[] = []): CareerSave {
  const s = must()
  const ev = s.event
  if (!ev) throw new Error('No event running.')
  const pod = ev.pods[podIdx]
  if (!pod) throw new Error('No such pod.')
  if (pod.winner) throw new Error('That pod is already settled.')
  if (winner && !pod.seats.includes(winner)) throw new Error("That winner wasn't at this table.")
  // Knocked out (or conceded) in a game still going: the rest of the pod is simmed among the survivors.
  const alive = pod.seats.filter((id) => !out.includes(id))
  pod.winner = winner ?? simWinner(ev, alive.length ? alive : pod.seats)
  pod.how = how
  save(s)
  return s
}

/** Sim every unsettled pod except yours, then score the round once yours is in. */
export function finishRound(): { save: CareerSave; finished: FinishResult | null } {
  const s = must()
  const ev = s.event
  if (!ev) throw new Error('No event running.')
  const mine = myPodIndex(ev)
  if (mine >= 0 && !ev.pods[mine].winner) throw new Error('Play (or sim) your own pod first.')
  for (const p of ev.pods) if (!p.winner) { p.winner = simWinner(ev, p.seats); p.how = 'sim' }
  for (const p of ev.pods) {
    const e = ev.entrants.find((x) => x.id === p.winner)
    // Beating two people is a little less than beating three, so 3-pods don't skew the top.
    if (e) { e.points += p.seats.length === 3 ? 2.75 : 3; e.wins++ }
  }
  ev.history.push({ round: ev.round, pods: ev.pods.map((p) => ({ seats: p.seats, winner: p.winner, how: p.how })) })
  if (ev.round >= ev.rounds) {
    const finished = payOut(s)
    save(s)
    return { save: s, finished }
  }
  pair(ev)
  save(s)
  return { save: s, finished: null }
}

export function drop(): CareerSave {
  const s = must()
  if (s.event) s.ledger.push({ at: Date.now(), text: `Dropped from ${s.event.name}`, amount: 0 })
  s.event = null
  save(s)
  return s
}

/** Final standings: points, then wins, then the points of the people you beat (opponents' strength). */
export function standings(ev: ActiveEvent): ActiveEvent['entrants'] {
  const strength = new Map<string, number>()
  for (const r of ev.history) for (const p of r.pods) {
    for (const id of p.seats) {
      const opp = p.seats.filter((x) => x !== id).reduce((n, x) => n + (ev.entrants.find((e) => e.id === x)?.points ?? 0), 0)
      strength.set(id, (strength.get(id) ?? 0) + opp)
    }
  }
  return ev.entrants.slice().sort((a, b) => b.points - a.points || b.wins - a.wins || (strength.get(b.id) ?? 0) - (strength.get(a.id) ?? 0))
}

// ---------------------------------------------------------------- prizes

export interface FinishResult {
  place: number
  of: number
  cash: number
  packs: number
  promo: { card: CareerCard; value: number } | null
  back: string | null
  standings: ActiveEvent['entrants']
}

function payOut(s: CareerSave): FinishResult {
  const ev = s.event as ActiveEvent
  const tier = TIERS.find((t) => t.id === ev.tier) as Tier
  const table = standings(ev)
  const place = table.findIndex((e) => e.id === 'you') + 1
  const prize = tier.prizes[place - 1] ?? { cash: 0, packs: 0 }
  if (prize.cash) money(s, prize.cash, `${ordinal(place)} at ${tier.name}`)
  for (let i = 0; i < prize.packs; i++) {
    s.sealed.push({ uid: randomUUID(), set: ev.featuredSet, setName: ev.featuredSetName, kind: 'play', paid: 0, boughtAt: Date.now() })
  }
  // Promo and prize-only card backs are decided here; the card itself is fetched by claimPromo (network).
  let promoRoll: 'common' | 'rare' | 'legendary' | null = null
  const chance = place === 1 ? tier.promo.win : place <= 4 ? tier.promo.top4 : 0
  if (Math.random() < chance) {
    const r = Math.random()
    promoRoll = r < tier.promo.legendary ? 'legendary' : r < tier.promo.legendary + tier.promo.rare ? 'rare' : 'common'
  }
  let back: string | null = null
  if (place === 1 && tier.bracket >= 3) {
    const want = promoRoll === 'legendary' ? 'prism' : 'champion'
    if (!s.backs.includes(want) && Math.random() < (tier.id === 'open' ? 0.6 : 0.25)) { s.backs.push(want); back = want }
  }
  s.results.push({ id: ev.id, name: tier.name, tier: tier.id, place, of: ev.entrants.length, deckName: ev.entrants[0].deckName, prize: { cash: prize.cash, packs: prize.packs, promo: promoRoll }, at: Date.now() })
  s.event = null
  return { place, of: table.length, cash: prize.cash, packs: prize.packs, promo: null, back, standings: table }
}

/** Scryfall searches for each promo rarity. Guru lands are the grail. */
const PROMO_POOLS: Record<'common' | 'rare' | 'legendary', string[]> = {
  common: ['set:pdci', 'set:p30a', 'set:pss3', 'set:pf20'],
  rare: ['is:judge_gift'],
  legendary: ['set:pgru']
}

/** Award the promo decided at payout (if any) — a real promo printing into the binder. */
export async function claimPromo(): Promise<{ card: CareerCard; value: number; rarity: string } | null> {
  // The roll is saved with the result, so a promo survives a restart before it's claimed.
  const owed = must().results.slice().reverse().find((r) => r.prize.promo && !r.claimed)
  const rarity = owed?.prize.promo as 'common' | 'rare' | 'legendary' | undefined
  if (!owed || !rarity) return null
  const queries = PROMO_POOLS[rarity]
  const hits = await mtg.searchCards(`${queries[Math.floor(Math.random() * queries.length)]} game:paper`)
  if (!hits.length) return null
  const pick = hits[Math.floor(Math.random() * hits.length)]
  const card = toCareerCard(pick)
  const s = must()
  const res = s.results.find((r) => r.id === owed.id)
  if (res) res.claimed = true
  s.cards[card.id] = card
  const foil = !card.price && !!card.foilPrice
  const key = `${card.id}|${foil ? 'f' : 'n'}`
  const e = (s.binder[key] ??= { id: card.id, foil, n: 0 })
  e.n++
  s.promos.push(card.id)
  const value = (foil ? card.foilPrice : card.price) ?? card.foilPrice ?? 0
  s.ledger.push({ at: Date.now(), text: `Promo: ${card.name} (${card.setName})`, amount: 0 })
  if (!s.stats.bestPull || value > s.stats.bestPull.value) s.stats.bestPull = { id: card.id, foil, value }
  save(s)
  return { card, value, rarity }
}

const ordinal = (n: number): string => {
  const t = n % 100
  return `${n}${t >= 11 && t <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

// ---------------------------------------------------------------- Forge

/**
 * Get a pod onto the Goldfish table: write your career deck as a .dck, register
 * every seat's deck with the game module, and return the paths to start.
 */
export function podSetup(podIdx: number): { deck: string; opponents: string[]; spectate: boolean; names: Record<string, string> } {
  const s = must()
  const ev = s.event
  if (!ev) throw new Error('No event running.')
  const pod = ev.pods[podIdx]
  if (!pod) throw new Error('No such pod.')
  const pool = rivals()
  forgeGame.clearRegistered()
  const pathOf = new Map<string, string>()
  /** Seat name as the table will report it → entrant id. */
  const names: Record<string, string> = {}
  for (const id of pod.seats) {
    const e = ev.entrants.find((x) => x.id === id)
    if (!e) continue
    if (id === 'you') {
      const v = deckView(ev.deckId, s)
      if (!v.commander) throw new Error('Your deck has no commander.')
      const BASIC: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest', C: 'Wastes' }
      const main = [...v.cards.map((c) => ({ name: c.name, n: 1 })), ...Object.entries(v.basics).filter(([, n]) => n).map(([k, n]) => ({ name: BASIC[k], n }))]
      const path = writeDck(`you-${ev.deckId}`, v.deck.name, v.commander.name, main)
      forgeGame.registerDeck({ path, name: 'You', kind: 'atlis' }, artOf([v.commander, ...v.cards]))
      pathOf.set(id, path)
      names.You = id
      continue
    }
    const r = pool[e.rivalId ?? '']
    if (!r || !existsSync(r.path)) throw new Error(`${e.name}'s deck file is gone — sim this pod instead.`)
    // Seat name = the person, so the result maps back to them.
    forgeGame.registerDeck({ path: r.path, name: e.name, kind: 'precon' }, r.art)
    pathOf.set(id, r.path)
    names[e.name] = id
  }
  const spectate = !pod.seats.includes('you')
  const ordered = spectate ? pod.seats : ['you', ...pod.seats.filter((x) => x !== 'you')]
  const paths = ordered.map((id) => pathOf.get(id) as string)
  return { deck: paths[0], opponents: paths.slice(1), spectate, names }
}

/** Map the table's winner name ("Mara V. (AI 2)", "You") to an entrant id. */
export function winnerFromTable(names: Record<string, string>, winner: string | null): string | null {
  if (!winner) return null
  if (names[winner]) return names[winner]
  for (const [n, id] of Object.entries(names)) if (winner.startsWith(n)) return id
  return null
}

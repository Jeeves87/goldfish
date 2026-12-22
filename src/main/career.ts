/**
 * Career mode — the whole collect → build → compete loop, played with
 * pretend money against real data.
 *
 * You start broke, with a starting grant (tweakable) to spend on boosters of
 * whatever sets you like. Packs cost what they cost on TCGplayer today (MSRP
 * when nobody is quoting one), and they open off MTGJSON's real print sheets
 * through the same sampler the EV board uses (boosters.ts) — so a chase
 * printing turns up exactly as rarely here as it does at the counter.
 *
 * What you open lands in a career BINDER, kept apart from the real collection
 * on purpose: a career is a game, and Owned is a ledger of things you hold.
 * From the binder you build 100-card singleton Commander decks (empty slots
 * fill with basics, which are free), sell cards to the store at a buylist
 * rate, and break decks back down.
 *
 * Tournaments, prize support, promos and card backs build on this save.
 *
 * Saved as one JSON document in settings (`career_save_v1`): a career is a few
 * thousand cards at most, and keeping it in one place means a save slot is a
 * row, not a schema.
 */
import { randomUUID } from 'crypto'
import * as db from './db'
import * as mtg from './mtg'
import { drawPack,loadBoosterModel,type SheetBoosterType } from './boosters'

const SAVE_KEY = 'career_save_v1'

export type PackKind = SheetBoosterType

export interface CareerConfig {
  /** Cash granted when the career starts. */
  startBudget: number
  /** Sets the store features up front (the "starter" sets). Any set can still be bought. */
  starterSets: string[]
  /** Share of market price the store pays when you sell a card. */
  sellRate: number
}

export const DEFAULT_CONFIG: CareerConfig = { startBudget: 100, starterSets: [], sellRate: 0.5 }

/** Everything the career needs to know about a printing, captured when it is first opened. */
export interface CareerCard {
  id: string
  name: string
  set: string
  setName: string
  cn: string
  rarity: string
  image: string | null
  price: number | null
  foilPrice: number | null
  ci: string[]
  type: string
  cmc: number
  mana: string
  gc: boolean
  rank: number | null
  commanderLegal: boolean
}

export interface BinderEntry { id: string; foil: boolean; n: number }

export interface CareerDeck {
  id: string
  name: string
  commander: string
  /** Card ids of the 99 (non-basic), singleton by name. */
  cards: string[]
  createdAt: number
}

export interface SealedPack { uid: string; set: string; setName: string; kind: PackKind; paid: number; boughtAt: number }

export interface LedgerLine { at: number; text: string; amount: number }

/** A tournament in progress (see careerEvents.ts). Kept loose here so the save stays one shape. */
export interface ActiveEvent {
  id: string
  tier: string
  name: string
  bracket: number
  deckId: string
  featuredSet: string
  featuredSetName: string
  rounds: number
  round: number
  entrants: Array<{ id: string; name: string; deckName: string; rivalId: string | null; points: number; wins: number; power: number; commander: string; image: string | null; ci: string[] }>
  pods: Array<{ seats: string[]; winner: string | null; how: 'sim' | 'played' | 'watched' | null }>
  history: Array<{ round: number; pods: Array<{ seats: string[]; winner: string | null; how: string | null }> }>
  startedAt: number
}

export interface EventResult {
  id: string
  name: string
  tier: string
  place: number
  of: number
  deckName: string
  prize: { cash: number; packs: number; promo: string | null }
  at: number
  /** The promo has been fetched into the binder. */
  claimed?: boolean
}

export interface CareerSave {
  v: 1
  createdAt: number
  config: CareerConfig
  cash: number
  binder: Record<string, BinderEntry>
  cards: Record<string, CareerCard>
  sealed: SealedPack[]
  decks: CareerDeck[]
  ledger: LedgerLine[]
  stats: { packsOpened: number; spent: number; bestPull: { id: string; foil: boolean; value: number } | null }
  event: ActiveEvent | null
  results: EventResult[]
  /** Card-back designs owned (ids from careerEvents BACKS) and the one sleeved up. */
  backs: string[]
  back: string
  /** Card ids that arrived as prize promos. */
  promos: string[]
}

// ---------------------------------------------------------------- save

export function load(): CareerSave | null {
  const raw = db.getSetting(SAVE_KEY)
  if (!raw) return null
  try {
    const s = JSON.parse(raw) as CareerSave
    // Saves from before events existed.
    s.event ??= null
    s.results ??= []
    s.backs ??= ['classic']
    s.back ??= 'classic'
    s.promos ??= []
    return s
  } catch {
    return null
  }
}

export function save(s: CareerSave): void {
  s.ledger = s.ledger.slice(-300)
  db.setSetting(SAVE_KEY, JSON.stringify(s))
}

export function must(): CareerSave {
  const s = load()
  if (!s) throw new Error('No career yet — start one first.')
  return s
}

export const cents = (n: number): number => Math.round(n * 100) / 100

export function money(s: CareerSave, amount: number, text: string): void {
  s.cash = cents(s.cash + amount)
  s.ledger.push({ at: Date.now(), text, amount: cents(amount) })
}

export function state(): CareerSave | null {
  return load()
}

export function newCareer(cfg: Partial<CareerConfig>): CareerSave {
  const config: CareerConfig = {
    startBudget: clampNum(cfg.startBudget, 0, 100_000, DEFAULT_CONFIG.startBudget),
    starterSets: Array.isArray(cfg.starterSets) ? cfg.starterSets.map((c) => String(c).toLowerCase()).slice(0, 12) : [],
    sellRate: clampNum(cfg.sellRate, 0.05, 1, DEFAULT_CONFIG.sellRate)
  }
  const s: CareerSave = {
    v: 1,
    createdAt: Date.now(),
    config,
    cash: 0,
    binder: {},
    cards: {},
    sealed: [],
    decks: [],
    ledger: [],
    stats: { packsOpened: 0, spent: 0, bestPull: null },
    event: null,
    results: [],
    backs: ['classic'],
    back: 'classic',
    promos: []
  }
  money(s, config.startBudget, 'Starting grant')
  save(s)
  return s
}

export function abandon(): void {
  db.setSetting(SAVE_KEY, '')
}

function clampNum(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = Number(v)
  return isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt
}

// ---------------------------------------------------------------- store

/** Set types that sell boosters worth opening for Commander. */
const BOOSTER_SET_TYPES = new Set(['expansion', 'core', 'masters', 'draft_innovation', 'funny'])

export interface StoreSet { code: string; name: string; released: string | null; type: string | null; icon: string | null; starter: boolean }

export function storeSets(): StoreSet[] {
  const s = load()
  const starter = new Set(s?.config.starterSets ?? [])
  const today = new Date().toISOString().slice(0, 10)
  return db
    .listMtgSets()
    .filter((x) => !x.digital && BOOSTER_SET_TYPES.has(x.set_type ?? '') && !!x.released_at && x.released_at <= today)
    .sort((a, b) => (b.released_at ?? '').localeCompare(a.released_at ?? ''))
    .map((x) => ({ code: x.code, name: x.name, released: x.released_at, type: x.set_type, icon: x.icon_svg_uri, starter: starter.has(x.code) }))
}

export interface PackOffer { set: string; kind: PackKind; label: string; price: number; source: 'market' | 'msrp' }

/** MTGJSON sealed subtypes that stand in for each kind of pack, best first. */
const SUBTYPES: Record<PackKind, string[]> = { play: ['play', 'draft', 'set'], collector: ['collector'] }
const offerCache = new Map<string, { at: number; offers: PackOffer[] }>()
const OFFER_TTL = 6 * 3600_000

function msrp(kind: PackKind, released: string | null): number {
  if (kind === 'collector') return 24.99
  // Play Boosters replaced draft/set boosters with Murders at Karlov Manor.
  return released && released >= '2024-02-09' ? 5.49 : 4.49
}

export async function storeOffers(setCode: string): Promise<PackOffer[]> {
  const code = setCode.toLowerCase()
  const hit = offerCache.get(code)
  if (hit && Date.now() - hit.at < OFFER_TTL) return hit.offers
  const set = db.listMtgSets().find((x) => x.code === code)
  if (!db.mtgSealedSetSynced(code)) await mtg.syncSealedForSet(code).catch(() => 0)
  const packs = db.listSealedForSet(code).filter((r) => r.category === 'booster_pack')
  const offers: PackOffer[] = []
  for (const kind of ['play', 'collector'] as PackKind[]) {
    let row: db.MtgSealed | undefined
    for (const sub of SUBTYPES[kind]) {
      row = packs.find((p) => p.subtype === sub && !/jumbo|sample|japanese/i.test(p.name))
      if (row) break
    }
    const label = kind === 'collector' ? 'Collector Booster' : row?.subtype === 'draft' ? 'Draft Booster' : row?.subtype === 'set' ? 'Set Booster' : 'Play Booster'
    const market = row?.tcgplayer_product_id ? await mtg.tcgSealedPrice(row.tcgplayer_product_id) : null
    // Old sets have no collector boosters at all; offer one only when it exists.
    if (kind === 'collector' && !row) continue
    offers.push({ set: code, kind, label, price: cents(market ?? msrp(kind, set?.released_at ?? null)), source: market ? 'market' : 'msrp' })
  }
  offerCache.set(code, { at: Date.now(), offers })
  return offers
}

export async function buyPacks(setCode: string, kind: PackKind, count: number): Promise<CareerSave> {
  const code = setCode.toLowerCase()
  const n = Math.max(1, Math.min(36, Math.floor(count)))
  const offer = (await storeOffers(code)).find((o) => o.kind === kind)
  if (!offer) throw new Error('The store has no such pack for that set.')
  // Check the print sheets exist BEFORE taking money: a pack we can't open is a refund waiting to happen.
  const model = await loadBoosterModel(code, kind)
  if (!model) throw new Error(`MTGJSON publishes no print sheets for ${code.toUpperCase()} ${offer.label}s, so they can't be opened honestly.`)
  const s = must()
  const total = cents(offer.price * n)
  if (total > s.cash + 1e-9) throw new Error(`That's $${total.toFixed(2)} — you have $${s.cash.toFixed(2)}.`)
  const setName = db.listMtgSets().find((x) => x.code === code)?.name ?? code.toUpperCase()
  for (let i = 0; i < n; i++) s.sealed.push({ uid: randomUUID(), set: code, setName, kind, paid: offer.price, boughtAt: Date.now() })
  money(s, -total, `${n}× ${setName} ${offer.label}`)
  s.stats.spent = cents(s.stats.spent + total)
  save(s)
  return s
}

// ---------------------------------------------------------------- opening

export interface PulledCard { card: CareerCard; foil: boolean; value: number }
export interface OpenResult { pack: SealedPack; cards: PulledCard[]; value: number; save: CareerSave }

export function toCareerCard(c: mtg.ScryfallCard): CareerCard {
  return {
    id: c.id,
    name: c.name,
    set: c.set,
    setName: c.set_name,
    cn: c.collector_number,
    rarity: c.rarity,
    image: mtg.imageOf(c, 'normal'),
    price: mtg.priceOf(c, 'nonfoil'),
    foilPrice: mtg.priceOf(c, 'foil'),
    ci: c.color_identity ?? [],
    type: c.type_line ?? '',
    cmc: c.cmc ?? 0,
    mana: c.mana_cost ?? '',
    gc: !!c.game_changer,
    rank: c.edhrec_rank ?? null,
    commanderLegal: c.legalities?.commander === 'legal'
  }
}

/** A printing's value in the binder: its finish's price, falling back to the other finish. */
export function valueOf(c: CareerCard, foil: boolean): number {
  return (foil ? c.foilPrice ?? c.price : c.price ?? c.foilPrice) ?? 0
}

async function ensureCards(s: CareerSave, ids: string[]): Promise<void> {
  const missing = ids.filter((id) => !s.cards[id])
  if (!missing.length) return
  const found = await mtg.cardsByIds(missing)
  for (const [id, c] of found) s.cards[id] = toCareerCard(c)
}

export async function openPack(uid: string): Promise<OpenResult> {
  const before = must()
  const pack = before.sealed.find((p) => p.uid === uid)
  if (!pack) throw new Error('That pack is not in your stash.')
  const model = await loadBoosterModel(pack.set, pack.kind)
  if (!model) throw new Error('No print sheets for this pack.')
  const drawn: Array<{ id: string; foil: boolean }> = []
  drawPack(model, drawn)
  // Re-read after the network waits, so a parallel buy isn't overwritten.
  const s = must()
  const idx = s.sealed.findIndex((p) => p.uid === uid)
  if (idx < 0) throw new Error('That pack was already opened.')
  await ensureCards(s, drawn.map((d) => d.id))
  s.sealed.splice(idx, 1)
  const cards: PulledCard[] = []
  for (const d of drawn) {
    const card = s.cards[d.id]
    if (!card) continue
    const key = `${d.id}|${d.foil ? 'f' : 'n'}`
    const e = (s.binder[key] ??= { id: d.id, foil: d.foil, n: 0 })
    e.n++
    const value = valueOf(card, d.foil)
    cards.push({ card, foil: d.foil, value })
    if (!s.stats.bestPull || value > s.stats.bestPull.value) s.stats.bestPull = { id: d.id, foil: d.foil, value }
  }
  s.stats.packsOpened++
  // Reveal order: commons first, the best card last — the way people open packs.
  const rank: Record<string, number> = { common: 0, uncommon: 1, rare: 2, mythic: 3, special: 3, bonus: 3 }
  cards.sort((a, b) => (rank[a.card.rarity] ?? 0) - (rank[b.card.rarity] ?? 0) || a.value - b.value)
  save(s)
  return { pack, cards, value: cents(cards.reduce((n, c) => n + c.value, 0)), save: s }
}

// ---------------------------------------------------------------- binder

export const isBasic = (c: CareerCard): boolean => /\bBasic\b/.test(c.type) && /\bLand\b/.test(c.type)

/**
 * Copies of each card id that decks need kept (commander included). Decks
 * SHARE the binder — you only ever sit down with one deck, so one copy can
 * sit in every deck at once. A card needs as many copies as the most any
 * single deck uses (one, for singleton Commander), not one per deck.
 */
function allocated(s: CareerSave, exceptDeck?: string): Map<string, number> {
  const out = new Map<string, number>()
  for (const d of s.decks) {
    if (d.id === exceptDeck) continue
    const here = new Map<string, number>()
    for (const id of [d.commander, ...d.cards]) here.set(id, (here.get(id) ?? 0) + 1)
    for (const [id, n] of here) out.set(id, Math.max(out.get(id) ?? 0, n))
  }
  return out
}

/** Copies of a printing you hold, either finish. */
export function ownedCopies(s: CareerSave, id: string): number {
  return (s.binder[`${id}|n`]?.n ?? 0) + (s.binder[`${id}|f`]?.n ?? 0)
}

/** How many copies of a printing no deck needs — what's safe to sell. */
export function freeCopies(s: CareerSave, id: string, exceptDeck?: string): number {
  return ownedCopies(s, id) - (allocated(s, exceptDeck).get(id) ?? 0)
}

export function sellCard(id: string, foil: boolean, count = 1): CareerSave {
  const s = must()
  const key = `${id}|${foil ? 'f' : 'n'}`
  const e = s.binder[key]
  const card = s.cards[id]
  if (!e || !card) throw new Error('Not in your binder.')
  const n = Math.max(1, Math.min(e.n, Math.floor(count)))
  if (freeCopies(s, id) < n) throw new Error(`${card.name} is in a deck — take it out (or break the deck down) first.`)
  const each = cents(valueOf(card, foil) * s.config.sellRate)
  e.n -= n
  if (e.n <= 0) delete s.binder[key]
  money(s, cents(each * n), `Sold ${n}× ${card.name}${foil ? ' (foil)' : ''}`)
  save(s)
  return s
}

/** Sell every unallocated card under a price — clearing bulk. Keeps one of each by default. */
export function sellBulk(under: number, keepOne = true): { sold: number; cash: number; save: CareerSave } {
  const s = must()
  // Copies still owed to decks, per printing: nonfoils cover them first.
  const owed = allocated(s)
  let sold = 0
  let cash = 0
  const seenName = new Set<string>()
  const entries = Object.entries(s.binder).sort(([, a], [, b]) => Number(a.foil) - Number(b.foil))
  for (const [key, e] of entries) {
    const card = s.cards[e.id]
    if (!card || isBasic(card)) continue
    const inDecks = Math.min(e.n, owed.get(e.id) ?? 0)
    owed.set(e.id, (owed.get(e.id) ?? 0) - inDecks)
    let keep = inDecks
    if (keepOne && !seenName.has(card.name)) { keep = Math.max(keep, 1); seenName.add(card.name) }
    const v = valueOf(card, e.foil)
    if (v >= under) continue
    const n = e.n - Math.min(e.n, keep)
    if (n <= 0) continue
    e.n -= n
    if (e.n <= 0) delete s.binder[key]
    sold += n
    cash += v * s.config.sellRate * n
  }
  if (sold) money(s, cents(cash), `Sold ${sold} bulk cards under $${under.toFixed(2)}`)
  save(s)
  return { sold, cash: cents(cash), save: s }
}

// ---------------------------------------------------------------- decks

const COLORS = ['W', 'U', 'B', 'R', 'G'] as const
const BASIC_NAME: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest', C: 'Wastes' }

export function canCommand(c: CareerCard): boolean {
  if (!c.commanderLegal) return false
  return (/\bLegendary\b/.test(c.type) && /\bCreature\b/.test(c.type)) || /can be your commander/i.test(c.type)
}

function within(ci: string[], commander: CareerCard): boolean {
  return ci.every((x) => commander.ci.includes(x))
}

export interface DeckView {
  deck: CareerDeck
  commander: CareerCard | null
  cards: CareerCard[]
  basics: Record<string, number>
  count: number
  lands: number
  value: number
  gameChangers: string[]
  bracket: number
  bracketNote: string
  curve: number[]
  problems: string[]
  /** 0–100 strength estimate (see powerOf). */
  power: number
}

/** Basics to reach 99, split by the coloured pips in the deck's mana costs. */
export function basicsFor(commander: CareerCard, cards: CareerCard[]): Record<string, number> {
  const need = Math.max(0, 99 - cards.length)
  if (!need) return {}
  if (!commander.ci.length) return { C: need }
  const pips: Record<string, number> = {}
  for (const c of [commander, ...cards]) for (const m of c.mana.matchAll(/\{([WUBRG])(?:\/[WUBRGP])?\}/g)) pips[m[1]] = (pips[m[1]] ?? 0) + 1
  const cols = commander.ci.filter((x) => (COLORS as readonly string[]).includes(x))
  const weights = cols.map((x) => (pips[x] ?? 0) + 1)
  const sum = weights.reduce((a, b) => a + b, 0)
  const out: Record<string, number> = {}
  let given = 0
  cols.forEach((x, i) => { out[x] = Math.floor((need * weights[i]) / sum); given += out[x] })
  for (let i = 0; given < need; i = (i + 1) % cols.length, given++) out[cols[i]]++
  return out
}

export function deckView(deckId: string, s: CareerSave = must()): DeckView {
  const deck = s.decks.find((d) => d.id === deckId)
  if (!deck) throw new Error('No such deck.')
  const commander = s.cards[deck.commander] ?? null
  const cards = deck.cards.map((id) => s.cards[id]).filter((c): c is CareerCard => !!c)
  const basics = commander ? basicsFor(commander, cards) : {}
  const basicCount = Object.values(basics).reduce((a, b) => a + b, 0)
  const lands = cards.filter((c) => /\bLand\b/.test(c.type)).length + basicCount
  const gameChangers = [commander, ...cards].filter((c): c is CareerCard => !!c?.gc).map((c) => c.name)
  const curve = [0, 0, 0, 0, 0, 0, 0, 0]
  for (const c of cards) if (!/\bLand\b/.test(c.type)) curve[Math.min(7, Math.floor(c.cmc))]++
  const problems: string[] = []
  if (!commander) problems.push('The commander is missing from your binder.')
  if (lands < 33) problems.push(`Only ${lands} lands — most Commander decks run 35–38.`)
  if (lands > 45) problems.push(`${lands} lands is a lot: ${cards.length} real cards, the rest basics. Open more packs to fill it out.`)
  // Brackets here count Game Changers only; extra turns, mass land denial and
  // combos need the deck-tab analysis, which reads saved decks. Said plainly.
  const gc = gameChangers.length
  const bracket = gc > 3 ? 4 : gc > 0 ? 3 : 2
  const bracketNote = gc > 3 ? `${gc} Game Changers — Bracket 4.` : gc > 0 ? `${gc} Game Changer${gc > 1 ? 's' : ''} — Bracket 3 at least.` : 'No Game Changers — fits Bracket 2 (only Game Changers are checked so far).'
  const value = cents([commander, ...cards].reduce((n, c) => n + (c ? valueOf(c, false) : 0), 0))
  const power = commander ? powerOf([commander, ...cards]) : 0
  return { deck, commander, cards, basics, count: 1 + cards.length + basicCount, lands, value, gameChangers, bracket, bracketNote, curve, problems, power }
}

export function createDeck(commanderId: string, name?: string): CareerSave {
  const s = must()
  const c = s.cards[commanderId]
  if (!c) throw new Error('Not in your binder.')
  if (!canCommand(c)) throw new Error(`${c.name} can't be a commander — it needs to be a legendary creature (or say it can be your commander).`)
  if (ownedCopies(s, commanderId) < 1) throw new Error(`You don't have ${c.name} any more.`)
  s.decks.push({ id: randomUUID(), name: (name || c.name).slice(0, 60), commander: commanderId, cards: [], createdAt: Date.now() })
  save(s)
  return s
}

export function renameDeck(deckId: string, name: string): CareerSave {
  const s = must()
  const d = s.decks.find((x) => x.id === deckId)
  if (d && name.trim()) d.name = name.trim().slice(0, 60)
  save(s)
  return s
}

/** Break a deck down. Its cards never left the binder; any no other deck uses become sellable again. */
export function breakDeck(deckId: string): CareerSave {
  const s = must()
  s.decks = s.decks.filter((d) => d.id !== deckId)
  save(s)
  return s
}

/** Why a card can't go in a deck, in plain words, or null when it can. */
function refuse(s: CareerSave, deck: CareerDeck, c: CareerCard): string | null {
  const cmd = s.cards[deck.commander]
  if (!cmd) return 'The deck has no commander.'
  if (!c.commanderLegal) return `${c.name} is banned in Commander.`
  if (isBasic(c)) return 'Basic lands are added for free — no need to use your copies.'
  if (!within(c.ci, cmd)) return `${c.name}'s color identity (${c.ci.join('') || 'colorless'}) isn't inside ${cmd.name}'s (${cmd.ci.join('') || 'colorless'}). Every card's mana symbols — even in its rules text — must be in your commander's colors.`
  const names = new Set([cmd.name, ...deck.cards.map((id) => s.cards[id]?.name)])
  if (names.has(c.name)) return `Commander is singleton: only one ${c.name} per deck.`
  if (deck.cards.length >= 99) return 'The deck already has 99 cards plus its commander.'
  if (ownedCopies(s, c.id) < 1) return `You don't have ${c.name} any more.`
  return null
}

export function setDeckCard(deckId: string, cardId: string, include: boolean): CareerSave {
  const s = must()
  const d = s.decks.find((x) => x.id === deckId)
  if (!d) throw new Error('No such deck.')
  if (!include) {
    d.cards = d.cards.filter((id) => id !== cardId)
  } else {
    const c = s.cards[cardId]
    if (!c) throw new Error('Not in your binder.')
    const why = refuse(s, d, c)
    if (why) throw new Error(why)
    d.cards.push(cardId)
  }
  save(s)
  return s
}

/** Binder cards that could go into this deck right now. */
export function deckCandidates(deckId: string): CareerCard[] {
  const s = must()
  const d = s.decks.find((x) => x.id === deckId)
  if (!d) return []
  const seen = new Set<string>()
  const out: CareerCard[] = []
  for (const e of Object.values(s.binder)) {
    const c = s.cards[e.id]
    if (!c || seen.has(c.name)) continue
    if (!refuse(s, d, c)) { out.push(c); seen.add(c.name) }
  }
  return out.sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9))
}

/**
 * Fill a deck from the binder: the best-ranked cards on EDHREC that fit, with
 * a rough shape (≈62 spells, nonbasic lands up to 37) and basics for the rest.
 * Keeps what's already in the deck.
 */
export function autoBuild(deckId: string): CareerSave {
  const s = must()
  const d = s.decks.find((x) => x.id === deckId)
  if (!d) throw new Error('No such deck.')
  const pool = deckCandidates(deckId)
  const isLand = (c: CareerCard): boolean => /\bLand\b/.test(c.type)
  let spells = d.cards.filter((id) => s.cards[id] && !isLand(s.cards[id])).length
  let lands = d.cards.length - spells
  const curveCap = [0, 12, 14, 14, 10, 7, 5, 4]
  const curve = [0, 0, 0, 0, 0, 0, 0, 0]
  for (const id of d.cards) { const c = s.cards[id]; if (c && !isLand(c)) curve[Math.min(7, Math.floor(c.cmc))]++ }
  for (const c of pool) {
    if (d.cards.length >= 99) break
    if (isLand(c)) {
      if (lands < 37) { d.cards.push(c.id); lands++ }
      continue
    }
    const slot = Math.min(7, Math.max(1, Math.floor(c.cmc)))
    if (spells >= 62 || curve[slot] >= curveCap[slot]) continue
    d.cards.push(c.id)
    curve[slot]++
    spells++
  }
  // Second pass ignores the curve, so a thin binder still fills every real slot it can.
  for (const c of pool) {
    if (d.cards.length >= 99 || spells >= 62 || d.cards.includes(c.id) || isLand(c)) continue
    d.cards.push(c.id)
    spells++
  }
  save(s)
  return s
}

/**
 * How strong a deck is, 0–100, from the real cards in it (basics count for
 * nothing). EDHREC rank stands in for card quality — a card in thousands of
 * decks is there for a reason — over the ~64 spell slots a deck has, so a
 * list padded with basics is honestly weak. Game Changers add on top; a top-
 * heavy curve takes off. A typical precon lands in the 30s, an EDHREC
 * average Bracket 3 list in the 50s–60s, a tuned Bracket 4 deck in the 70s+.
 */
export function powerOf(cards: Array<Pick<CareerCard, 'type' | 'rank' | 'gc' | 'cmc'>>): number {
  const isLand = (c: { type: string }): boolean => /\bLand\b/.test(c.type)
  const spells = cards.filter((c) => !isLand(c))
  const q = (rank: number | null): number => (rank ? Math.min(1, Math.max(0.05, (5.3 - Math.log10(rank)) / 4.3)) : 0.08)
  const top = spells.map((c) => q(c.rank)).sort((a, b) => b - a).slice(0, 64)
  let score = top.reduce((a, b) => a + b, 0) / 64
  const nonbasicLands = cards.filter((c) => isLand(c) && !/\bBasic\b/.test(c.type)).length
  score += Math.min(nonbasicLands, 15) * 0.003
  score += Math.min(6, cards.filter((c) => c.gc).length) * 0.04
  const avg = spells.length ? spells.reduce((n, c) => n + c.cmc, 0) / spells.length : 0
  if (avg > 3.5) score -= (avg - 3.5) * 0.05
  return Math.round(100 * Math.min(1, Math.max(0, score)))
}

/** Plain decklist, Forge/Moxfield style, for playing a career deck outside the career. */
export function deckText(deckId: string): string {
  const v = deckView(deckId)
  const lines = [`1 ${v.commander?.name ?? '?'} *CMDR*`, ...v.cards.map((c) => `1 ${c.name}`)]
  for (const [k, n] of Object.entries(v.basics)) if (n) lines.push(`${n} ${BASIC_NAME[k]}`)
  return lines.join('\n')
}

// ---------------------------------------------------------------- binder view

export interface BinderRow { card: CareerCard; foil: boolean; n: number; free: number; value: number }

export function binder(): BinderRow[] {
  const s = must()
  const alloc = allocated(s)
  return Object.values(s.binder)
    .map((e) => {
      const card = s.cards[e.id]
      if (!card) return null
      const used = alloc.get(e.id) ?? 0
      // Decks draw nonfoil copies first, so foils stay sellable longest.
      const nonfoil = s.binder[`${e.id}|n`]?.n ?? 0
      const usedHere = e.foil ? Math.max(0, used - nonfoil) : Math.min(e.n, used)
      return { card, foil: e.foil, n: e.n, free: e.n - usedHere, value: valueOf(card, e.foil) }
    })
    .filter((r): r is BinderRow => !!r)
    .sort((a, b) => b.value - a.value)
}

export function summary(): { cash: number; binderValue: number; cards: number; packs: number } | null {
  const s = load()
  if (!s) return null
  let value = 0
  let cards = 0
  for (const e of Object.values(s.binder)) {
    const c = s.cards[e.id]
    if (c) value += valueOf(c, e.foil) * e.n
    cards += e.n
  }
  return { cash: s.cash, binderValue: cents(value), cards, packs: s.sealed.length }
}

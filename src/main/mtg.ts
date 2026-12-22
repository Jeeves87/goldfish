/**
 * Scryfall (cards, sets, prices) and MTGJSON (precon decklists, booster contents).
 *
 * Scryfall is free and keyless but blocks clients that omit a descriptive
 * User-Agent or Accept header, so every request goes through sfetch(). Its
 * prices are a once-daily snapshot, so asking more often gains nothing.
 */
import * as db from './db'
import { parseCardList,type ListLine } from './collectionList'

const UA = 'Goldfish/1.0 (Commander deck library)'
const API = 'https://api.scryfall.com'

// Scryfall asks for <10 req/s sustained; /cards/collection is hard-capped at
// 2/s. 120ms left no headroom once EV scanning began walking set after set —
// a real 429 came back during testing — so the gap is well inside the limit.
const GAP_MS = 200
const COLLECTION_GAP_MS = 550
const COLLECTION_BATCH = 75

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export interface ScryfallCard {
  id: string
  name: string
  set: string
  set_name: string
  collector_number: string
  rarity: string
  released_at?: string
  scryfall_uri?: string
  image_uris?: { normal?: string; small?: string; large?: string; art_crop?: string }
  card_faces?: Array<{ image_uris?: { normal?: string; small?: string; large?: string; art_crop?: string } }>
  finishes?: string[]
  promo_types?: string[]
  frame_effects?: string[]
  /** False when this printing is found in NO booster pack — promos, serialized. */
  booster?: boolean
  prices?: Record<string, string | null>
  oracle_id?: string
  mana_cost?: string
  cmc?: number
  type_line?: string
  oracle_text?: string
  color_identity?: string[]
  colors?: string[]
  keywords?: string[]
  legalities?: Record<string, string>
  edhrec_rank?: number
  reserved?: boolean
  /** True when this card was printed in some earlier set. */
  reprint?: boolean
  set_type?: string
  /** On the Commander Brackets "Game Changers" list (Scryfall keeps this current). */
  game_changer?: boolean
  tcgplayer_id?: number
  /**
   * Goldfish-added, not Scryfall: TCGplayer's separate surge foil product for a
   * card Scryfall files with plain nonfoil/foil (see addSurgeFoils).
   */
  atlis_surge?: { price: number | null; low: number | null; listings: number; url: string }
}

interface ScryfallList<T> {
  data?: T[]
  not_found?: unknown[]
  object?: string
  details?: string
}

/**
 * GET/POST JSON from Scryfall with the headers it requires. Throws on !ok.
 *
 * A 429 is backed off and retried rather than thrown, because Scryfall's own
 * warning is that ignoring rate limits earns a NETWORK BLOCK — which would
 * take the whole Magic feature offline, not just one request. An EV scan walks
 * many sets in a row and each set is several paginated calls, so this is
 * reachable in normal use, not just in testing.
 */
async function sfetch<T>(path: string, init?: RequestInit, attempt = 0): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      'User-Agent': UA,
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {})
    }
  })
  if (res.status === 429 && attempt < 4) {
    const retryAfter = Number(res.headers.get('retry-after'))
    const waitMs = isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2_000 * Math.pow(2, attempt)
    await sleep(Math.min(waitMs, 60_000))
    return sfetch<T>(path, init, attempt + 1)
  }
  if (!res.ok) {
    let detail = ''
    try {
      detail = ((await res.json()) as { details?: string }).details ?? ''
    } catch {
      /* non-JSON error body */
    }
    throw new Error(`Scryfall ${res.status} on ${path}${detail ? `: ${detail}` : ''}`)
  }
  return (await res.json()) as T
}

/** Which prices key holds this variant's USD price. */
function priceKey(variant: string): string {
  // A surge foil Scryfall files as its own printing prices under that printing's foil.
  return variant === 'foil' || variant === 'surgefoil' ? 'usd_foil' : variant === 'etched' ? 'usd_etched' : 'usd'
}

/** USD price for a variant, or null when Scryfall has no quote for that finish. */
export function priceOf(card: ScryfallCard, variant: string): number | null {
  const raw = card.prices?.[priceKey(variant)]
  const n = raw == null ? NaN : Number(raw)
  return isFinite(n) ? n : null
}

export function imageOf(card: ScryfallCard, size: 'normal' | 'large' | 'art_crop' = 'normal'): string | null {
  // Double-faced cards carry their images per face, not at the top level.
  const src = card.image_uris ?? card.card_faces?.[0]?.image_uris
  return src?.[size] ?? src?.normal ?? null
}

// ---------------------------------------------------------------- search

/** Free-text card search (Scryfall syntax works verbatim, e.g. `set:hoc rarity:mythic`). */
export async function searchCards(query: string, unique: 'prints' | 'cards' = 'prints'): Promise<ScryfallCard[]> {
  const q = query.trim()
  if (!q) return []
  const qs = new URLSearchParams({ q, unique, order: 'released', dir: 'desc' })
  try {
    const r = await sfetch<ScryfallList<ScryfallCard>>(`/cards/search?${qs}`)
    return r.data ?? []
  } catch (err) {
    // A no-match search is a 404 here, not an empty list — that is not an error.
    if (err instanceof Error && /\b404\b/.test(err.message)) return []
    throw err
  }
}

/**
 * Plain-English search.
 *
 * Scryfall ANDs bare words as CARD-NAME substrings, so "arcane signet hobbit"
 * returns nothing — "hobbit" isn't in the card's name, it's the set. Since we
 * already cache every set name, we can resolve that ourselves: pull the set
 * phrase out of the query, turn it into a set: filter, drop cosmetic words
 * that only describe a treatment, and retry.
 *
 * Anyone who types real Scryfall syntax gets it passed through untouched.
 */

// Words that describe a printing's treatment, not its name. Scryfall has no
// single filter covering all of these, and leaving them in guarantees zero
// hits — dropping them plus a set filter lands the user on the right grid.
const COSMETIC = new Set([
  'foil', 'nonfoil', 'non-foil', 'etched', 'surge', 'borderless', 'extended',
  'showcase', 'retro', 'serialized', 'gilded', 'textured', 'halo', 'confetti',
  'galaxy', 'oilslick', 'step-and-compleat', 'dwarvish', 'elvish', 'phyrexian',
  'gleaming', 'gold', 'fullart', 'full-art', 'alt', 'alternate', 'art', 'promo',
  'version', 'edition', 'variant', 'treatment', 'card', 'mtg', 'magic'
])

// Too generic to identify a set on their own.
const SET_STOPWORDS = new Set([
  'the', 'of', 'and', 'a', 'an', 'in', 'to', 'commander', 'edition', 'tokens',
  'token', 'promos', 'promo', 'art', 'series', 'magic', 'set', 'cards', 'card'
])

// Articles left behind after a set phrase is lifted out ("arcane signet THE
// hobbit"). Scryfall ANDs name words, so dropping these only ever loosens the
// match — "smaug magnificent" still finds "Smaug the Magnificent".
const ARTICLES = new Set(['the', 'a', 'an', 'of', 'and'])

// Set types that hold no cards a collector would track.
const NON_CARD_SET_TYPES = new Set(['token', 'memorabilia', 'minigame', 'art_series', 'vanguard'])

const normalize = (s: string): string =>
  s.toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^the\s+/, '')

/**
 * Whole-word containment. Both sides are already normalized to lowercase,
 * single-spaced words, so padding with spaces beats escaping a regex.
 */
const containsWords = (haystack: string, needle: string): boolean =>
  ` ${haystack} `.includes(` ${needle} `)

/** Every string a set can be recognised by: full name plus each colon-separated half. */
function setAliases(s: db.MtgSet): string[] {
  const parts = s.name.split(':')
  return [...new Set([s.name, ...parts].map(normalize).filter(Boolean))]
}

interface SetMatch { phrase: string; codes: string[]; names: string[] }

// A card is very often in the sibling product rather than the headline set —
// LTR's Sol Rings are in the Commander deck (LTC), the Hobbit's Arcane Signet
// is in the Eternal sheet (HOC). Matching one code has to pull in the family.
const PRIMARY_SET_TYPES = ['expansion', 'core', 'commander', 'draft_innovation', 'masters']
const MAX_SET_CLAUSES = 8

/** Matched sets plus their parents and children, best-first and capped. */
function expandSetFamily(codes: string[], sets: db.MtgSet[]): db.MtgSet[] {
  const byCode = new Map(sets.map((s) => [s.code, s]))
  const chosen = new Set(codes)
  for (const c of codes) {
    const parent = byCode.get(c)?.parent_set_code
    if (parent && byCode.has(parent)) chosen.add(parent)
  }
  for (const s of sets) {
    if (s.parent_set_code && chosen.has(s.parent_set_code)) chosen.add(s.code)
  }
  return [...chosen]
    .map((c) => byCode.get(c))
    .filter((s): s is db.MtgSet => !!s)
    .sort((a, b) => {
      const rank = (s: db.MtgSet): number => {
        const i = PRIMARY_SET_TYPES.indexOf(s.set_type ?? '')
        return i === -1 ? PRIMARY_SET_TYPES.length : i
      }
      return rank(a) - rank(b) || (b.card_count ?? 0) - (a.card_count ?? 0)
    })
    .slice(0, MAX_SET_CLAUSES)
}

/** Longest contiguous run of query words that names a real set. */
function matchSetPhrase(words: string[]): SetMatch | null {
  const sets = db.listMtgSets().filter((s) => !s.digital && !NON_CARD_SET_TYPES.has(s.set_type ?? ''))
  if (!sets.length) return null
  const index = sets.map((s) => ({ set: s, aliases: setAliases(s) }))

  // Longest n-gram first so "lord of the rings" beats "rings".
  for (let len = Math.min(5, words.length); len >= 1; len--) {
    for (let i = 0; i + len <= words.length; i++) {
      const gram = words.slice(i, i + len).join(' ')
      if (gram.length < 4) continue
      if (len === 1 && SET_STOPWORDS.has(gram)) continue
      // A run of pure treatment words is never a set reference, even though
      // real sets are named things like "Unfinity Foil Edition".
      if (words.slice(i, i + len).every((w) => COSMETIC.has(w))) continue
      const hits = index.filter(({ aliases }) => aliases.some((a) => containsWords(a, gram)))
      if (!hits.length) continue
      const family = expandSetFamily(hits.map((h) => h.set.code), sets)
      return {
        phrase: gram,
        codes: family.map((s) => s.code),
        names: family.map((s) => s.name)
      }
    }
  }
  return null
}

export interface SmartSearch {
  cards: ScryfallCard[]
  sent: string
  rewritten: boolean
  note: string | null
}

/** True when the user typed actual Scryfall syntax and we should not touch it. */
const isExpertQuery = (q: string): boolean => /[:!<>="]/.test(q)

export async function smartSearch(query: string): Promise<SmartSearch> {
  const raw = query.trim()
  if (!raw) return { cards: [], sent: raw, rewritten: false, note: null }

  // Expert syntax, or a plain query that already works — send it as typed.
  if (isExpertQuery(raw)) {
    return { cards: await searchCards(raw), sent: raw, rewritten: false, note: null }
  }
  const direct = await searchCards(raw)
  if (direct.length) return { cards: direct, sent: raw, rewritten: false, note: null }

  // Nothing matched: try to read it as "<card name> <set name> <treatment>".
  const words = normalize(raw).split(' ').filter(Boolean)
  const setMatch = matchSetPhrase(words)
  const setWords = new Set(setMatch ? setMatch.phrase.split(' ') : [])
  const nameWords = words.filter((w) => !setWords.has(w) && !COSMETIC.has(w) && !ARTICLES.has(w))

  if (!setMatch && nameWords.length === words.length) {
    // Nothing to rewrite — it genuinely doesn't match anything.
    return { cards: [], sent: raw, rewritten: false, note: null }
  }

  const setFilter = setMatch
    ? setMatch.codes.length === 1
      ? `set:${setMatch.codes[0]}`
      : `(${setMatch.codes.map((c) => `set:${c}`).join(' or ')})`
    : ''
  const sent = [nameWords.join(' '), setFilter].filter(Boolean).join(' ').trim()
  if (!sent) return { cards: [], sent: raw, rewritten: false, note: null }

  const cards = await searchCards(sent)
  const bits: string[] = []
  if (setMatch) bits.push(`set “${setMatch.phrase}” → ${setMatch.names.slice(0, 3).join(', ')}`)
  const dropped = words.filter((w) => COSMETIC.has(w) && !setWords.has(w))
  if (dropped.length) bits.push(`ignored treatment word${dropped.length > 1 ? 's' : ''} ${dropped.map((d) => `“${d}”`).join(', ')}`)

  return {
    cards,
    sent,
    rewritten: true,
    note: bits.length ? `Searched \`${sent}\` — ${bits.join('; ')}.` : `Searched \`${sent}\`.`
  }
}

/** Batch card lookup by Scryfall id, respecting the 75-per-call / 2-per-second limits. */
export async function cardsByIds(ids: string[]): Promise<Map<string, ScryfallCard>> {
  const out = new Map<string, ScryfallCard>()
  const unique = [...new Set(ids.filter(Boolean))]
  for (let i = 0; i < unique.length; i += COLLECTION_BATCH) {
    const slice = unique.slice(i, i + COLLECTION_BATCH)
    const r = await sfetch<ScryfallList<ScryfallCard>>('/cards/collection', {
      method: 'POST',
      body: JSON.stringify({ identifiers: slice.map((id) => ({ id })) })
    })
    for (const c of r.data ?? []) out.set(c.id, c)
    if (i + COLLECTION_BATCH < unique.length) await sleep(COLLECTION_GAP_MS)
  }
  return out
}

/**
 * Look printings up by set code + collector number — what Forge reports for
 * a card in play. Keyed "set:number" (lowercase set). Misses are omitted.
 */
export async function cardsBySetNumber(items: Array<{ set: string; cn: string }>): Promise<Map<string, ScryfallCard>> {
  const out = new Map<string, ScryfallCard>()
  const unique = [...new Map(items.map((i) => [`${i.set.toLowerCase()}:${i.cn}`, i])).values()]
  for (let i = 0; i < unique.length; i += COLLECTION_BATCH) {
    const slice = unique.slice(i, i + COLLECTION_BATCH)
    const r = await sfetch<ScryfallList<ScryfallCard>>('/cards/collection', {
      method: 'POST',
      body: JSON.stringify({ identifiers: slice.map((x) => ({ set: x.set.toLowerCase(), collector_number: x.cn })) })
    })
    for (const c of r.data ?? []) out.set(`${c.set.toLowerCase()}:${c.collector_number}`, c)
    if (i + COLLECTION_BATCH < unique.length) await sleep(COLLECTION_GAP_MS)
  }
  return out
}

/**
 * Every distinct art Scryfall has for a token: single-faced token printings
 * (`layout:token` — a DFC token's front would be the wrong creature) matching
 * the query. Empty when nothing matches.
 */
export async function tokenArtIds(query: string): Promise<string[]> {
  try {
    const r = await sfetch<ScryfallList<ScryfallCard>>(`/cards/search?unique=art&q=${encodeURIComponent(`layout:token ${query}`)}`)
    return (r.data ?? []).map((c) => c.id)
  } catch (e) {
    if (/Scryfall 404/.test(String(e))) return [] // no matches
    throw e
  }
}

/**
 * Look cards up by exact name — what a pasted decklist gives you. Scryfall
 * returns one representative printing per name; names it cannot match come
 * back in `notFound` so the caller can say which lines were dropped.
 */
export async function cardsByNames(names: string[]): Promise<{ found: ScryfallCard[]; notFound: string[] }> {
  const found: ScryfallCard[] = []
  const notFound: string[] = []
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))]
  for (let i = 0; i < unique.length; i += COLLECTION_BATCH) {
    const slice = unique.slice(i, i + COLLECTION_BATCH)
    const r = await sfetch<ScryfallList<ScryfallCard>>('/cards/collection', {
      method: 'POST',
      // Scryfall matches the front face only for double-faced cards.
      body: JSON.stringify({ identifiers: slice.map((name) => ({ name: name.split(' // ')[0] })) })
    })
    found.push(...(r.data ?? []))
    for (const nf of (r.not_found ?? []) as Array<{ name?: string }>) if (nf.name) notFound.push(nf.name)
    if (i + COLLECTION_BATCH < unique.length) await sleep(COLLECTION_GAP_MS)
  }
  return { found, notFound }
}

/**
 * Card names starting with (or containing) what was typed — Scryfall's
 * autocomplete, which is built for type-ahead and returns names only.
 */
export async function autocompleteNames(query: string): Promise<string[]> {
  const q = query.trim()
  if (q.length < 2) return []
  const r = await sfetch<{ data?: string[] }>(`/cards/autocomplete?q=${encodeURIComponent(q)}`)
  return (r.data ?? []).slice(0, 12)
}

// ------------------------------------------------------------- card metadata

/**
 * Colour identity as sorted WUBRG letters — 'B,G' for Golgari, '' for colourless.
 *
 * Sorted in WUBRG order rather than alphabetically because that is the order
 * every Magic player and every other tool prints it in, and stored joined so
 * an "exactly these colours" filter is one string compare.
 */
const WUBRG = ['W', 'U', 'B', 'R', 'G']
export function identityKey(letters: string[] | undefined): string {
  if (!letters?.length) return ''
  return WUBRG.filter((c) => letters.includes(c)).join(',')
}

/**
 * Cache Scryfall facts for every owned card that lacks them.
 *
 * Incremental by design: the vault stores a scryfall id per card but nothing
 * about what the card *is*, and refetching the whole collection to answer a
 * colour filter would be both slow and rude to a free API. Only the gap is
 * pulled, so the steady state after the first run is zero or one batch.
 *
 * Double-faced cards carry mana cost and oracle text per face; the top-level
 * type_line still describes the whole card, so the faces are joined with the
 * same ' // ' separator Scryfall uses in the name.
 */
export async function syncOwnedCardMeta(): Promise<{ fetched: number; missing: number }> {
  const gaps = db.listMtgCardMetaGaps()
  if (!gaps.length) return { fetched: 0, missing: 0 }

  const found = await cardsByIds(gaps)
  for (const [id, c] of found) {
    const faces = c.card_faces as Array<{ mana_cost?: string; oracle_text?: string }> | undefined
    db.upsertMtgCardMeta({
      ext_id: id,
      oracle_id: c.oracle_id ?? null,
      name: c.name,
      set_code: c.set ?? null,
      set_name: c.set_name ?? null,
      collector_number: c.collector_number ?? null,
      rarity: c.rarity ?? null,
      mana_cost: c.mana_cost ?? faces?.map((f) => f.mana_cost ?? '').filter(Boolean).join(' // ') ?? null,
      cmc: c.cmc ?? null,
      type_line: c.type_line ?? null,
      oracle_text: c.oracle_text ?? faces?.map((f) => f.oracle_text ?? '').filter(Boolean).join('\n//\n') ?? null,
      color_identity: identityKey(c.color_identity),
      colors: identityKey(c.colors),
      keywords: c.keywords?.length ? JSON.stringify(c.keywords) : null,
      legal_commander: c.legalities?.commander === 'legal' ? 1 : 0,
      edhrec_rank: c.edhrec_rank ?? null,
      reserved: c.reserved ? 1 : 0
    })
  }
  // A gap Scryfall did not return is a dead id (deleted printing, or a
  // tcgplayer-sourced row). Reported rather than retried forever in silence.
  return { fetched: found.size, missing: gaps.length - found.size }
}

// ---------------------------------------------------------------- sets / calendar

interface ScryfallSet {
  code: string
  name: string
  set_type?: string
  released_at?: string
  card_count?: number
  digital?: boolean
  icon_svg_uri?: string
  scryfall_uri?: string
  parent_set_code?: string
}

/** Refresh the cached set list from Scryfall. Returns how many sets were stored. */
export async function syncSets(): Promise<{ count: number }> {
  const r = await sfetch<ScryfallList<ScryfallSet>>('/sets')
  const sets = (r.data ?? []).filter((s) => !s.digital)
  for (const s of sets) {
    db.upsertMtgSet({
      code: s.code,
      name: s.name,
      set_type: s.set_type ?? null,
      released_at: s.released_at ?? null,
      card_count: s.card_count ?? null,
      digital: s.digital ? 1 : 0,
      icon_svg_uri: s.icon_svg_uri ?? null,
      scryfall_uri: s.scryfall_uri ?? null,
      parent_set_code: s.parent_set_code ?? null
    })
  }
  await sleep(GAP_MS)
  return { count: sets.length }
}

// ---------------------------------------------------------------- sealed products

/**
 * Sealed products (booster boxes, bundles, Secret Lair drops).
 *
 * Scryfall has no concept of sealed product at all, and MTGJSON — which does
 * have the catalogue — has no sealed PRICES (feature request #928, still open;
 * verified by scanning AllPricesToday end to end, sealed uuids are absent).
 * So the two halves come from different places: catalogue from MTGJSON per-set
 * files, price from the TCGplayer product id those files carry.
 *
 * The catalogue is pulled lazily per set rather than up front, because there is
 * no combined sealed download short of AllPrintings (~hundreds of MB).
 */
const MTGJSON = 'https://mtgjson.com/api/v5'

interface MtgjsonSealed {
  uuid: string
  name: string
  category?: string
  subtype?: string
  releaseDate?: string
  identifiers?: Record<string, string>
}

/** Pull one set's sealed catalogue into the local table. Safe to call repeatedly. */
export async function syncSealedForSet(setCode: string): Promise<number> {
  const res = await fetch(`${MTGJSON}/${setCode.toUpperCase()}.json`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' }
  })
  // Scryfall and MTGJSON set codes mostly agree, but not always — a miss here
  // just means this set has no MTGJSON counterpart, not that anything broke.
  if (!res.ok) return 0
  const body = (await res.json()) as { data?: { sealedProduct?: MtgjsonSealed[] } }
  const products = body.data?.sealedProduct ?? []
  for (const p of products) {
    db.upsertMtgSealed({
      uuid: p.uuid,
      name: p.name,
      set_code: setCode.toLowerCase(),
      category: p.category ?? null,
      subtype: p.subtype ?? null,
      release_date: p.releaseDate ?? null,
      tcgplayer_product_id: p.identifiers?.tcgplayerProductId ?? null,
      card_kingdom_id: p.identifiers?.cardKingdomId ?? null
    })
  }
  return products.length
}

interface MtgjsonDeckCard {
  count?: number
  isFoil?: boolean
  /** Present on set-file deck entries, which are uuid stubs. */
  uuid?: string
  name?: string
  number?: string
  setCode?: string
  rarity?: string
  identifiers?: { scryfallId?: string }
  /** Set by deckCards/setFileDeckCards for the deck's command zone. */
  isCommander?: boolean
}
/**
 * Set files and the deck index are big and rarely change, so they are held in
 * memory — but not for the whole run. MTGJSON publishes a new Secret Lair
 * commander decklist days or weeks after the product appears, and Goldfish stays
 * open for days; a per-run cache would keep answering "no list" until restart.
 * MTGJSON rebuilds daily, so half a day loses nothing.
 */
const MTGJSON_FILE_TTL_MS = 12 * 60 * 60_000
let deckIndex: Array<{ code: string; fileName: string; name: string; type?: string; releaseDate?: string }> | null = null
let deckIndexAt = 0

async function loadDeckIndex(): Promise<void> {
  if (!deckIndex || Date.now() - deckIndexAt >= MTGJSON_FILE_TTL_MS) {
    try {
      const r = await fetch(`${MTGJSON}/DeckList.json`, { headers: { 'User-Agent': UA, Accept: 'application/json' } })
      if (r.ok) {
        deckIndex = ((await r.json()) as { data?: typeof deckIndex }).data ?? []
        deckIndexAt = Date.now()
      }
    } catch {
      /* keep the last good index; retried on the next lookup */
    }
    deckIndex ??= []
  }
}

export interface PreconHit {
  fileName: string
  name: string
  code: string
  setName: string | null
  releaseDate: string | null
  /** Why it matched: the deck's own name, its set's name, or a commander printed in its set. */
  matchedBy: 'name' | 'set' | 'commander'
}

/**
 * Find a preconstructed commander deck by deck name ("mutant menace"), set
 * name ("fallout"), or commander ("mothman"). The last is the one people
 * actually remember and MTGJSON's index doesn't carry, so it goes through
 * Scryfall: the sets a matching commander was printed in are the sets whose
 * decks are offered.
 */
export async function searchPrecons(query: string): Promise<PreconHit[]> {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  if (!words.length) return []
  await loadDeckIndex()
  const decks = (deckIndex ?? []).filter((d) => d.type === 'Commander Deck')
  // Set names come from the Scryfall set cache; fill it if it has never synced.
  if (!db.listMtgSets().length) await syncSets().catch(() => undefined)
  const setNames = new Map(db.listMtgSets().map((s) => [s.code.toUpperCase(), s.name]))
  const fold = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ')
  const hit = (d: (typeof decks)[number], matchedBy: PreconHit['matchedBy']): PreconHit => ({
    fileName: d.fileName, name: d.name, code: d.code,
    setName: setNames.get(d.code) ?? null, releaseDate: d.releaseDate ?? null, matchedBy
  })

  const out = new Map<string, PreconHit>()
  for (const d of decks) {
    if (words.every((w) => fold(d.name).includes(w))) out.set(d.fileName, hit(d, 'name'))
  }
  for (const d of decks) {
    if (out.has(d.fileName)) continue
    const hay = fold(`${d.name} ${setNames.get(d.code) ?? ''} ${d.code}`)
    if (words.every((w) => hay.includes(w))) out.set(d.fileName, hit(d, 'set'))
  }
  if (out.size < 40) {
    try {
      const printings = await searchCards(`${words.join(' ')} is:commander`, 'prints')
      const codes = new Set(printings.slice(0, 40).map((c) => c.set.toUpperCase()))
      for (const d of decks) {
        if (!out.has(d.fileName) && codes.has(d.code)) out.set(d.fileName, hit(d, 'commander'))
      }
    } catch {
      // Scryfall unreachable: name/set matches still stand
    }
  }
  const rank = { name: 0, commander: 1, set: 2 }
  // A commander reprinted in a catch-all set (Secret Lair holds dozens of
  // decks) is far less likely to be from there than from its own 4-deck
  // product, so smaller sets come first among commander matches.
  const perSet = new Map<string, number>()
  for (const d of decks) perSet.set(d.code, (perSet.get(d.code) ?? 0) + 1)
  return [...out.values()]
    .sort((a, b) =>
      rank[a.matchedBy] - rank[b.matchedBy] ||
      (a.matchedBy === 'commander' ? (perSet.get(a.code) ?? 0) - (perSet.get(b.code) ?? 0) : 0) ||
      (b.releaseDate ?? '').localeCompare(a.releaseDate ?? ''))
    .slice(0, 40)
}

/** One precon's list straight from its MTGJSON deck file, command zone marked. */
export async function preconDecklist(fileName: string): Promise<ProductDecklist | null> {
  await loadDeckIndex()
  const entry = (deckIndex ?? []).find((d) => d.fileName === fileName)
  try {
    const r = await fetch(`${MTGJSON}/decks/${encodeURIComponent(fileName)}.json`, { headers: { 'User-Agent': UA, Accept: 'application/json' } })
    if (!r.ok) return null
    const d = (await r.json()) as { data?: { name?: string; commander?: MtgjsonDeckCard[]; mainBoard?: MtgjsonDeckCard[] } }
    const toCard = (c: MtgjsonDeckCard, commander: boolean): ProductDecklist['cards'][number] | null =>
      c.identifiers?.scryfallId ? { scryfallId: c.identifiers.scryfallId, name: c.name ?? '', count: c.count ?? 1, commander } : null
    const cards = [
      ...(d.data?.commander ?? []).map((c) => toCard(c, true)),
      ...(d.data?.mainBoard ?? []).map((c) => toCard(c, false))
    ].filter((c): c is ProductDecklist['cards'][number] => c != null)
    if (!cards.length) return null
    return { name: d.data?.name ?? entry?.name ?? fileName, source: 'mtgjson', url: null, cards }
  } catch {
    return null
  }
}

/**
 * The commander deck a free-text product name refers to — for an owned
 * sealed row that has no catalogue link ("Fallout Commander Deck Mutant
 * Menace" typed by hand). Longest deck name contained in the product name wins.
 */
export async function preconByProductName(productName: string): Promise<string | null> {
  await loadDeckIndex()
  const fold = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
  const target = fold(productName)
  let best: { fileName: string; len: number } | null = null
  for (const d of deckIndex ?? []) {
    if (d.type !== 'Commander Deck') continue
    const k = fold(d.name)
    // Very short names ("Science!") must not match inside unrelated words.
    if (k.length < 5 || !target.includes(k)) continue
    if (!best || k.length > best.len) best = { fileName: d.fileName, len: k.length }
  }
  return best?.fileName ?? null
}

/** One named decklist inside a sealed product, with its command zone marked. */
export interface ProductDecklist {
  name: string
  source: 'mtgjson' | 'edhrec'
  url: string | null
  /** `name` is empty for EDHREC lists, which carry only printing ids. */
  cards: Array<{ scryfallId: string; name: string; count: number; commander: boolean }>
}

/**
 * Sealed price via TCGplayer's own price-points endpoint.
 *
 * NOTE: this is the undocumented endpoint tcgplayer.com itself calls. It needs
 * no key and answers reliably today, but it is NOT part of their published API
 * programme — no stability or ToS guarantee, and it can start requiring auth
 * without warning. Treated as best-effort: a failure degrades to "no quote"
 * and the agent-appraisal path stays available. The sanctioned replacement is
 * a TCGplayer partner API key, which slots in behind this same function.
 */
export async function tcgSealedPrice(productId: string): Promise<number | null> {
  try {
    const res = await fetch(`https://mpapi.tcgplayer.com/v2/product/${productId}/pricepoints`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' }
    })
    if (!res.ok) return null
    const rows = (await res.json()) as Array<{
      printingType?: string
      marketPrice?: number | null
      listedMedianPrice?: number | null
    }>
    if (!Array.isArray(rows)) return null
    // Sealed product has no foil/nonfoil split — "Normal" is the real row.
    const ordered = [...rows].sort((a, b) => (a.printingType === 'Normal' ? -1 : 0) - (b.printingType === 'Normal' ? -1 : 0))
    for (const r of ordered) {
      const v = r.marketPrice ?? r.listedMedianPrice
      if (typeof v === 'number' && isFinite(v) && v > 0) return v
    }
    return null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------- collection import

export interface CollectionRow {
  name: string
  ext_id: string
  set_code: string
  set_name: string
  collector_number: string
  variant: 'nonfoil' | 'foil' | 'etched'
  quantity: number
  /** Scryfall's price today for that finish; null when it has none. */
  price: number | null
  /** The line named no printing (or one Scryfall doesn't have), so a standard printing stands in. */
  guessed: boolean
}

export interface CollectionPreview {
  rows: CollectionRow[]
  /** Lines that matched no card, as written. */
  notFound: string[]
  lines: number
  cards: number
  value: number
  guessed: number
}

const MAX_LIST_LINES = 20_000

async function cardsByIdentifiers(idents: Array<Record<string, string>>): Promise<ScryfallCard[]> {
  const out: ScryfallCard[] = []
  for (let i = 0; i < idents.length; i += COLLECTION_BATCH) {
    const r = await sfetch<ScryfallList<ScryfallCard>>('/cards/collection', {
      method: 'POST',
      body: JSON.stringify({ identifiers: idents.slice(i, i + COLLECTION_BATCH) })
    })
    out.push(...(r.data ?? []))
    if (i + COLLECTION_BATCH < idents.length) await sleep(COLLECTION_GAP_MS)
  }
  return out
}

/**
 * Match a card list against Scryfall without adding anything: the exact
 * printing where the line gives one (Scryfall id, or set + collector number,
 * or set alone), otherwise Scryfall's standard printing for the name. A
 * printing that turns out to be a different card than the line names is not
 * trusted — set codes differ between sites — and the name decides instead.
 */
export async function previewCollection(text: string): Promise<CollectionPreview> {
  const lines = parseCardList(text)
  if (lines.length > MAX_LIST_LINES) throw new Error(`That list has ${lines.length} lines; split it into files of ${MAX_LIST_LINES} or fewer.`)
  const empty: CollectionPreview = { rows: [], notFound: [], lines: lines.length, cards: 0, value: 0, guessed: 0 }
  if (!lines.length) return empty

  const byId = new Map<string, ScryfallCard>()
  const bySetCn = new Map<string, ScryfallCard>()
  const byNameSet = new Map<string, ScryfallCard>()
  const identOf = (l: ListLine): Record<string, string> | null =>
    l.scryfallId ? { id: l.scryfallId }
      : l.set && l.collectorNumber ? { set: l.set, collector_number: l.collectorNumber }
        : l.set && l.name ? { name: l.name.split(' // ')[0], set: l.set }
          : null
  const idents = [...new Map(lines.map(identOf).filter((x): x is Record<string, string> => !!x).map((x) => [JSON.stringify(x), x])).values()]
  for (const c of await cardsByIdentifiers(idents)) {
    byId.set(c.id, c)
    bySetCn.set(`${c.set}:${c.collector_number}`.toLowerCase(), c)
    byNameSet.set(`${db.cardNameKey(c.name)}|${c.set.toLowerCase()}`, c)
  }
  const exactOf = (l: ListLine): ScryfallCard | undefined => {
    const key = l.name ? db.cardNameKey(l.name) : ''
    const c = l.scryfallId ? byId.get(l.scryfallId)
      : l.set && l.collectorNumber ? bySetCn.get(`${l.set}:${l.collectorNumber}`.toLowerCase())
        : l.set ? byNameSet.get(`${key}|${l.set}`)
          : undefined
    // An id is the card, whatever the name column says; a set + number must agree with the name.
    return c && (l.scryfallId || !key || db.cardNameKey(c.name) === key) ? c : undefined
  }

  const byName = new Map<string, ScryfallCard>()
  const names = lines.filter((l) => l.name && !exactOf(l)).map((l) => l.name)
  if (names.length) {
    if (idents.length) await sleep(COLLECTION_GAP_MS)
    for (const c of (await cardsByNames(names)).found) byName.set(db.cardNameKey(c.name), c)
  }

  const rows = new Map<string, CollectionRow>()
  const notFound: string[] = []
  for (const l of lines) {
    const exact = exactOf(l)
    const card = exact ?? (l.name ? byName.get(db.cardNameKey(l.name)) : undefined)
    if (!card) { notFound.push(l.raw); continue }
    const finishes = (card.finishes?.length ? card.finishes : ['nonfoil']) as Array<CollectionRow['variant']>
    const want = l.variant ?? 'nonfoil'
    const variant = finishes.includes(want) ? want : finishes[0]
    const quote = Number(card.prices?.[variant === 'foil' ? 'usd_foil' : variant === 'etched' ? 'usd_etched' : 'usd'])
    const key = `${card.id}:${variant}`
    const row = rows.get(key)
    if (row) { row.quantity += l.quantity; continue }
    rows.set(key, {
      name: card.name, ext_id: card.id, set_code: card.set, set_name: card.set_name, collector_number: card.collector_number,
      variant, quantity: l.quantity, price: isFinite(quote) && quote > 0 ? quote : null, guessed: !exact
    })
  }
  const list = [...rows.values()]
  return {
    rows: list,
    notFound,
    lines: lines.length,
    cards: list.reduce((n, r) => n + r.quantity, 0),
    value: Math.round(list.reduce((n, r) => n + (r.price ?? 0) * r.quantity, 0) * 100) / 100,
    guessed: list.filter((r) => r.guessed).length
  }
}

/** Put the rows of a checked list into Owned. */
export function addCollection(input: unknown): { created: number; merged: number; cards: number } {
  const rows = (Array.isArray(input) ? input : []) as Array<Partial<CollectionRow>>
  const clean = rows
    .filter((r) => typeof r?.ext_id === 'string' && /^[0-9a-f-]{36}$/i.test(r.ext_id) && typeof r.name === 'string' && r.name)
    .map((r) => ({
      name: String(r.name),
      maker: r.set_code ? `${String(r.set_code).toUpperCase()}${r.collector_number ? ` #${r.collector_number}` : ''}` : '',
      quantity: Math.min(9999, Math.max(1, Math.round(Number(r.quantity)) || 1)),
      ext_id: String(r.ext_id),
      variant: r.variant === 'foil' || r.variant === 'etched' ? r.variant : 'nonfoil'
    }))
  if (!clean.length) throw new Error('Nothing to add.')
  return { ...db.addMtgOwnedCards(clean), cards: clean.reduce((n, r) => n + r.quantity, 0) }
}

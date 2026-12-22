/**
 * cEDH tournament play rate for owned cards — "does this show up in a ton of
 * top-tier decks?"
 *
 * WHY EDHTOP16: it aggregates real decklists from competitive Commander
 * tournaments, and its public GraphQL API answers per card with
 * `playRateLastYear`. EDHREC (already used for commander popularity) counts
 * every casual deck anyone uploads, which measures how often a card is played
 * rather than how often it is played to WIN.
 *
 * WHAT THE NUMBER IS: the share of the last year's cEDH tournament decks that
 * ran the card. Probed 2026-10-11: Rhystic Study 0.88, Mental Misstep 0.87,
 * Swords to Plowshares 0.45, Sol Ring 0.42, Sensei's Divining Top 0.04,
 * Grizzly Bears 0.00007. Treat it as a ranking signal rather than an exact
 * share: the denominator is EDHTop16's, not ours (Sol Ring sitting below
 * Rhystic Study says the base isn't simply "every deck").
 *
 * COST: one request answers up to BATCH cards (GraphQL aliases), so a
 * collection of 1,500 distinct cards is ~38 requests. Rates move slowly, so a
 * card is re-asked weekly at most. A card EDHTop16 has never seen comes back
 * as an error for that alias alone; it is stored as null so it isn't re-asked.
 *
 * No key, no published rate limit — hence the courteous gap.
 *
 * OUTAGE (2026-11-01): every plain-text query now gets "Only persisted queries
 * are allowed in production". That is the default of Pastoria, the framework
 * EDHTop16 runs on (`persistedQueriesOnlyInProduction ?? true`), and the site
 * still advertises the API as public and keyless, so it looks like an upgrade
 * side effect rather than a policy. The only queries it accepts are the site's
 * own page queries, sent by hash (`extensions: { 'pastoria-id': … }`). Those
 * hashes change whenever a page's query changes and none of them asks about
 * one card, so they are not a route to build on. Until EDHTop16 re-opens the
 * API, playRates() falls back as described there. The documented alternative
 * is TopDeck.gg's v2 API (free key, attribution required), which would mean
 * computing play rates locally from raw decklists.
 *
 * SINCE 2026-11-15 that alternative is built (topdeck.ts): with a TopDeck.gg
 * key saved, both syncOwned() and playRates() answer from TopDeck's
 * tournaments and never ask EDHTop16. The number means the same thing — share
 * of tournament decklists running the card — over the last six months rather
 * than EDHTop16's year, so expect it to differ a little from the old figures.
 * Without a key the EDHTop16 path below still runs, for the day it re-opens.
 */
import * as db from './db'
import * as topdeck from './topdeck'

const API = 'https://edhtop16.com/api/graphql'
const UA = 'Goldfish/1.0 (Commander deck library)'
const BATCH = 40
const GAP_MS = 400
const FRESH_MS = 7 * 24 * 60 * 60_000
const LAST_SYNC_KEY = 'cedh_last_sync_at'
/** When EDHTop16 last refused plain queries; the automatic sync leaves it alone for a day after. */
const BLOCKED_KEY = 'cedh_blocked_at'
const BLOCKED_RETRY_MS = 24 * 60 * 60_000

/** What to tell the user when EDHTop16 refuses the query itself, not a card in it. */
export const BLOCKED_MESSAGE =
  'EDHTop16 has closed its public API (it now answers "Only persisted queries are allowed"), so cEDH play rates can\u2019t be refreshed. ' +
  'Nothing is wrong with your cards; the rates already stored stay as they are. ' +
  'To switch to TopDeck.gg\u2019s tournament data, add a free API key on the Decks tab\u2019s cEDH finder.'

/**
 * EDHTop16's error text. It has sent errors both as GraphQL objects
 * ({ message }) and, since the persisted-query lockdown, as bare strings.
 */
export function gqlError(errors: unknown): string | null {
  const first = Array.isArray(errors) ? errors[0] : null
  if (typeof first === 'string') return first
  const m = (first as { message?: unknown } | null)?.message
  return typeof m === 'string' ? m : null
}
export const isBlocked = (message: string): boolean => /persisted queries/i.test(message)

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export interface CedhSyncResult {
  asked: number
  /** Cards EDHTop16 has a play rate for. */
  played: number
  failed: string[]
  /** EDHTop16 refused the query outright (API closed), as opposed to a batch failing. */
  blocked?: boolean
  /** Where the rates came from this run. */
  source?: 'topdeck' | 'edhtop16'
}

/** Rates for every owned card from TopDeck.gg's tournaments, refreshed weekly (hourly at most when forced). */
async function syncOwnedFromTopdeck(force: boolean): Promise<CedhSyncResult> {
  const out: CedhSyncResult = { asked: 0, played: 0, failed: [], source: 'topdeck' }
  const before = topdeck.cached()?.at ?? 0
  try {
    const data = await topdeck.refresh(force ? 60 * 60_000 : FRESH_MS)
    // Unchanged data and nothing new in the collection: nothing to write.
    const names = db.listCedhStaleNames(data.at === before && !force ? data.at : Number.MAX_SAFE_INTEGER)
    const rows = names.map((name) => ({ name, play_rate: topdeck.rateOf(data, name) }))
    for (let i = 0; i < rows.length; i += 500) db.upsertCedhStats(rows.slice(i, i + 500))
    out.asked = rows.length
    out.played = rows.filter((r) => r.play_rate != null).length
    db.setSetting(LAST_SYNC_KEY, String(Date.now()))
  } catch (e) {
    out.failed.push(e instanceof Error ? e.message : String(e))
  }
  return out
}

async function askBatch(names: string[]): Promise<Array<number | null>> {
  const defs = names.map((_, i) => `$n${i}: String!`).join(', ')
  const sel = names.map((_, i) => `c${i}: card(name: $n${i}) { playRateLastYear }`).join(' ')
  const variables = Object.fromEntries(names.map((n, i) => [`n${i}`, n]))
  const r = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
    body: JSON.stringify({ query: `query Cards(${defs}) { ${sel} }`, variables })
  })
  if (!r.ok) throw new Error(`EDHTop16 answered HTTP ${r.status}`)
  const j = (await r.json()) as {
    data?: Record<string, { playRateLastYear?: number | null } | null> | null
    errors?: unknown
  }
  // Per-alias "Query returned no rows" just means an unplayed card. Anything
  // else, with no data at all, is a real failure (a schema change, an outage).
  if (!j.data) throw new Error(gqlError(j.errors) ?? 'EDHTop16 returned no data')
  return names.map((_, i) => {
    const v = j.data?.[`c${i}`]?.playRateLastYear
    return typeof v === 'number' && Number.isFinite(v) ? v : null
  })
}

/** Ask about every owned card that is missing a rate or older than a week. */
export async function syncOwned(force = false): Promise<CedhSyncResult> {
  if (topdeck.hasKey()) return syncOwnedFromTopdeck(force)
  const out: CedhSyncResult = { asked: 0, played: 0, failed: [] }
  // Refused within the last day: the automatic sync doesn't ask again (a
  // manual refresh still does, which is how a re-opened API gets noticed).
  if (!force && Date.now() - Number(db.getSetting(BLOCKED_KEY) || 0) < BLOCKED_RETRY_MS) return { ...out, blocked: true }
  const names = db.listCedhStaleNames(force ? Number.MAX_SAFE_INTEGER : Date.now() - FRESH_MS)
  for (let i = 0; i < names.length; i += BATCH) {
    const chunk = names.slice(i, i + BATCH)
    try {
      const rates = await askBatch(chunk)
      db.upsertCedhStats(chunk.map((name, k) => ({ name, play_rate: rates[k] })))
      out.asked += chunk.length
      out.played += rates.filter((x) => x != null && x > 0).length
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      // The API itself is closed: every batch would fail the same way, and
      // naming the batch's first card makes it look like that card's fault.
      if (isBlocked(message)) {
        db.setSetting(BLOCKED_KEY, String(Date.now()))
        return { ...out, failed: [BLOCKED_MESSAGE], blocked: true }
      }
      out.failed.push(`batch starting at ${chunk[0]}: ${message}`)
      // An outage fails every batch the same way; stop rather than hammer it.
      if (out.failed.length >= 2) break
    }
    if (i + BATCH < names.length) await sleep(GAP_MS)
  }
  if (!out.failed.length) {
    db.setSetting(LAST_SYNC_KEY, String(Date.now()))
    db.setSetting(BLOCKED_KEY, '0')
  }
  return out
}

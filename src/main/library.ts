/**
 * The card library: what you own, one row per printing and finish.
 *
 * Decks are matched against it by card name, so it can stay empty: decks can
 * be built, imported and played without owning anything. Prices are Scryfall's
 * daily quotes, stored one per card per day.
 */
import * as db from './db'
import * as mtg from './mtg'
import { attachDeckUsage } from './decks'
import { syncCommanderStats } from './edhrec'

const DAY_MS = 24 * 60 * 60_000
const PRICED_KEY = 'library_priced_on'
const SETS_KEY = 'sets_synced_at'
const COMMANDERS_TTL = 30 * DAY_MS

function today(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export const list = (): ReturnType<typeof attachDeckUsage> => attachDeckUsage(db.listMtgOwnedStacked())

/** Add rows from a checked list or a search result, then fill in card facts and a price. */
export async function add(rows: unknown): Promise<{ created: number; merged: number; cards: number }> {
  const r = mtg.addCollection(rows)
  // Offline is fine: the cards are in, and the next refresh fills the gaps.
  await mtg.syncOwnedCardMeta().catch(() => undefined)
  await refreshPrices().catch(() => undefined)
  return r
}

/** Today's price for every owned card. Returns how many were quoted. */
export async function refreshPrices(): Promise<{ checked: number; priced: number }> {
  const owned = db.listMtgOwnedStacked().filter((o) => o.ext_source === 'scryfall' && o.ext_id)
  if (!owned.length) return { checked: 0, priced: 0 }
  const cards = await mtg.cardsByIds(owned.map((o) => o.ext_id as string))
  let priced = 0
  for (const o of owned) {
    const card = cards.get(o.ext_id as string)
    const price = card ? mtg.priceOf(card, o.variant ?? 'nonfoil') : null
    if (price == null) continue
    db.recordMtgPrice({ ext_id: o.ext_id as string, variant: o.variant ?? 'nonfoil', price, source: 'scryfall', observed_on: today() })
    priced++
  }
  db.setSetting(PRICED_KEY, today())
  return { checked: owned.length, priced }
}

let setsRunning: Promise<void> | null = null
/** The set list behind search and the career store: fetched on first use, then twice a day. */
export function ensureSets(): Promise<void> {
  const have = db.listMtgSets().length > 0
  if (have && Date.now() - Number(db.getSetting(SETS_KEY) || 0) < DAY_MS / 2) return Promise.resolve()
  setsRunning ??= mtg.syncSets()
    .then(() => db.setSetting(SETS_KEY, String(Date.now())))
    .catch((e) => { if (!have) throw e })
    .finally(() => { setsRunning = null })
  return setsRunning
}

let commandersRunning: Promise<void> | null = null
/** EDHREC's popular commanders, for Explore and the stronger career rivals. Takes under a minute the first time. */
export function ensureCommanders(): Promise<void> {
  const c = db.countCommanderStats()
  if (c.rows > 0 && Date.now() - (c.synced_at ?? 0) < COMMANDERS_TTL) return Promise.resolve()
  commandersRunning ??= syncCommanderStats()
    .then((r) => { if (!r.commanders && !c.rows) throw new Error('EDHREC couldn’t be reached for its commander list.') })
    .finally(() => { commandersRunning = null })
  return commandersRunning
}

/** Background upkeep: once at startup, then hourly for as long as the app is open. */
export function startUpkeep(changed: () => void): () => void {
  const tick = async (): Promise<void> => {
    await ensureSets().catch(() => undefined)
    if (db.getSetting(PRICED_KEY) !== today()) await refreshPrices().catch(() => undefined)
    changed()
    await ensureCommanders().catch(() => undefined)
  }
  const first = setTimeout(() => void tick(), 1500)
  const every = setInterval(() => void tick(), 60 * 60_000)
  return () => { clearTimeout(first); clearInterval(every) }
}

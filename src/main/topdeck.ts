/**
 * cEDH tournament data from TopDeck.gg — the replacement for EDHTop16's
 * GraphQL API, which stopped accepting plain queries on 2026-11-01 (see
 * cedh.ts). TopDeck.gg is where most cEDH tournaments are actually run, and
 * EDHTop16 itself is built on this same data.
 *
 * The difference in shape: EDHTop16 answered "how often is this card played"
 * per card. TopDeck.gg hands over raw tournaments — every player's standing
 * and decklist — so the play rate is computed here: the share of submitted
 * decklists, across the window, that run the card.
 *
 * WHAT IS PULLED: Magic / EDH (TopDeck's name for cEDH) events of
 * MIN_PLAYERS or more, over the last WINDOWS × WINDOW_DAYS days, one request
 * per window. The bulk endpoint allows 5 requests a minute, hence the gap; a
 * full refresh is about a minute and a half and is kept on disk afterwards
 * (userData/topdeck-cache.json — megabytes of lists do not belong in the
 * settings table, which is shipped whole to the renderer).
 *
 * KEY: free, from https://topdeck.gg/developers, sent as the Authorization
 * header. TERMS: any project using the API must show a visible credit and a
 * link back to TopDeck.gg — the Decks tab's cEDH finder and the Owned header
 * carry it.
 *
 * NOT VERIFIED AGAINST A LIVE RESPONSE (written without a key): the OpenAPI
 * spec documents `deckObj` only as an object with `Commanders` and
 * `Mainboard`. deckCards() therefore reads it loosely (card names as keys)
 * and falls back to the text decklist, whose "~~Commanders~~ / ~~Mainboard~~"
 * layout the spec does show.
 */
import { app } from 'electron'
import { existsSync,readFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as db from './db'

const API = 'https://topdeck.gg/api/v2/tournaments'
const UA = 'Goldfish/1.0 (Commander deck library)'
export const KEY_SETTING = 'topdeck_api_key'
const WINDOW_DAYS = 30
const WINDOWS = 6
/** Events smaller than this are left out of the play rate: kitchen-table pods, not a tournament field. */
const MIN_PLAYERS = 16
/** Top-16 lists are only kept from events at least this big, and this recent. */
const LIST_MIN_PLAYERS = 32
const LIST_DAYS = 90
const LIST_PER_COMMANDER = 8
/** 5 requests a minute on the bulk endpoint. */
const GAP_MS = 13_000

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export interface TopdeckList {
  entry_id: string
  commander: string
  commanders: string[]
  main: string[]
  standing: number
  player: string | null
  tournament: string | null
  tournament_size: number
  tournament_date: string | null
  url: string | null
}

export interface TopdeckCache {
  at: number
  days: number
  tournaments: number
  /** Submitted, readable decklists: the play rate's denominator. */
  decks: number
  /** Folded card name → decklists running it. */
  counts: Record<string, number>
  /** Commander (as TopDeck names it) → decklists led by it over LIST_DAYS, for "most played". */
  commanders: Record<string, number>
  lists: TopdeckList[]
}

export const hasKey = (): boolean => !!db.getSetting(KEY_SETTING)

/**
 * A pasted key, down to the key: no "Bearer " or "Authorization:" prefix, no
 * quotes, no spaces or line breaks from the copy. TopDeck wants the bare key
 * as the whole Authorization header and answers anything else "Invalid API key".
 */
export function cleanKey(raw: string): string {
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .replace(/^authorization\s*[:=]\s*/i, '')
    .replace(/^bearer\s+/i, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, '')
}

/** The key as it would be sent, described without revealing it: length and both ends. */
const describeKey = (k: string): string =>
  k.length > 8 ? `${k.length} characters, starting \u201C${k.slice(0, 3)}\u201D and ending \u201C${k.slice(-3)}\u201D` : `${k.length} characters`

/**
 * Try a key against TopDeck before keeping it, with the smallest request the
 * bulk endpoint takes, and save it only when it is accepted. A refusal
 * reports TopDeck's own words and what was actually sent, so a bad paste can
 * be told from a key that isn't active.
 */
export async function setKey(raw: string): Promise<{ ok: boolean; message: string }> {
  const key = cleanKey(raw)
  if (!key) return { ok: false, message: 'That box was empty once spaces and quotes were removed.' }
  // A key is one run of plain letters, digits and - _ . — anything else is
  // some other text off the clipboard (a sentence, an error message), and a
  // non-ASCII character cannot even be put in a request header.
  if (!/^[A-Za-z0-9._~+/=-]+$/.test(key)) {
    const start = raw.trim().slice(0, 24)
    return {
      ok: false,
      message: `That isn’t an API key — the box held ${raw.trim().length} characters of other text, beginning “${start}${raw.trim().length > 24 ? '…' : ''}”. ` +
        'Your clipboard probably still had something else on it. Copy the key itself from topdeck.gg/developers and paste again. Not saved.'
    }
  }
  let r: Response
  try {
    const nowSec = Math.floor(Date.now() / 1000)
    r = await fetch(API, {
      method: 'POST',
      headers: { Authorization: key, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ game: 'Magic: The Gathering', format: 'EDH', start: nowSec - 86_400, end: nowSec, participantMin: 500, columns: ['name'] })
    })
  } catch (e) {
    return { ok: false, message: `Couldn\u2019t reach TopDeck.gg to check the key (${e instanceof Error ? e.message : String(e)}). Not saved.` }
  }
  if (r.status === 401 || r.status === 403) {
    let said = ''
    try { said = ((await r.json()) as { error?: string }).error ?? '' } catch { /* not JSON */ }
    return {
      ok: false,
      message: `TopDeck.gg refused this key${said ? ` (\u201C${said}\u201D)` : ''}. What was sent: ${describeKey(key)}. ` +
        'If that doesn\u2019t match the key on topdeck.gg/developers, copy it again; if it does, the key may not be active yet or may have been regenerated there. Not saved.'
    }
  }
  // 429 means the key was recognised and is merely being paced; anything else that isn't an auth refusal is not the key's fault.
  db.setSetting(KEY_SETTING, key)
  return { ok: true, message: r.ok || r.status === 429 ? 'TopDeck.gg accepted the key.' : `Key saved; TopDeck.gg answered HTTP ${r.status} to the check, which is not about the key.` }
}

// ---------------------------------------------------------------- reading decklists

interface Standing {
  name?: string
  id?: string
  decklist?: string | null
  deckObj?: Record<string, unknown> | null
  leader?: string
}
interface Tournament {
  TID?: string
  tournamentName?: string
  startDate?: number
  standings?: Standing[]
}

const SECTION = /^~~\s*(.+?)\s*~~$/
const stripCount = (line: string): string => line.replace(/^\d+\s*x?\s+/i, '').trim()

/** Card names of one section of `deckObj`: an object keyed by name, or a list of names / { name }. */
function sectionNames(v: unknown): string[] {
  if (!v) return []
  if (Array.isArray(v)) {
    return v.map((x) => (typeof x === 'string' ? x : typeof (x as { name?: unknown })?.name === 'string' ? (x as { name: string }).name : ''))
      .filter(Boolean)
  }
  return typeof v === 'object' ? Object.keys(v as object) : []
}

/**
 * A standing's deck as card names, or null when there is nothing readable (no
 * deck submitted, or only a link to another site).
 */
export function deckCards(s: Standing): { commanders: string[]; main: string[] } | null {
  const obj = s.deckObj
  if (obj && typeof obj === 'object') {
    const commanders = sectionNames(obj.Commanders)
    const main = sectionNames(obj.Mainboard)
    if (main.length) return { commanders, main }
  }
  const text = typeof s.decklist === 'string' ? s.decklist : ''
  if (!text || /^https?:\/\//i.test(text.trim())) return null
  const commanders: string[] = []
  const main: string[] = []
  let into: string[] | null = main
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const h = SECTION.exec(line)
    if (h) {
      const name = h[1].toLowerCase()
      into = name.startsWith('commander') ? commanders : name.startsWith('main') ? main : null
      continue
    }
    const card = stripCount(line)
    if (card && into) into.push(card)
  }
  return main.length ? { commanders, main } : null
}

/** Everything one batch of tournaments adds to the running totals. */
export function tally(cache: TopdeckCache, tournaments: Tournament[], now = Date.now()): void {
  const listFloor = now / 1000 - LIST_DAYS * 86_400
  for (const t of tournaments) {
    const standings = Array.isArray(t.standings) ? t.standings : []
    if (standings.length < MIN_PLAYERS) continue
    cache.tournaments++
    const recent = (t.startDate ?? 0) >= listFloor
    standings.forEach((s, i) => {
      const deck = deckCards(s)
      if (!deck) return
      cache.decks++
      const keys = new Set([...deck.commanders, ...deck.main].map((n) => db.cardNameKey(n)).filter(Boolean))
      for (const k of keys) cache.counts[k] = (cache.counts[k] ?? 0) + 1
      const commanders = deck.commanders.length ? [...deck.commanders].sort() : (s.leader ?? '').split(' / ').filter(Boolean)
      if (!commanders.length || !recent) return
      const commander = commanders.join(' / ')
      cache.commanders[commander] = (cache.commanders[commander] ?? 0) + 1
      if (i >= 16 || standings.length < LIST_MIN_PLAYERS || !t.TID) return
      const commanderKeys = new Set(commanders.map((n) => db.cardNameKey(n)))
      cache.lists.push({
        entry_id: `td:${t.TID}:${s.id ?? i}`,
        commander,
        commanders,
        main: deck.main.filter((n) => !commanderKeys.has(db.cardNameKey(n))),
        standing: i + 1,
        player: s.name ?? null,
        tournament: t.tournamentName ?? null,
        tournament_size: standings.length,
        tournament_date: t.startDate ? new Date(t.startDate * 1000).toISOString().slice(0, 10) : null,
        url: `https://topdeck.gg/bracket/${t.TID}`
      })
    })
  }
}

/** Keep each commander's best finishes only, so the cache stays a few hundred lists. */
function trimLists(cache: TopdeckCache): void {
  const by = new Map<string, TopdeckList[]>()
  for (const l of cache.lists) by.set(l.commander, [...(by.get(l.commander) ?? []), l])
  cache.lists = [...by.values()].flatMap((ls) =>
    ls.sort((a, b) => a.standing - b.standing || b.tournament_size - a.tournament_size).slice(0, LIST_PER_COMMANDER))
}

// ---------------------------------------------------------------- fetching + cache

async function fetchWindow(key: string, start: number, end: number, attempt = 0): Promise<Tournament[]> {
  const r = await fetch(API, {
    method: 'POST',
    headers: { Authorization: key, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
    body: JSON.stringify({
      game: 'Magic: The Gathering', format: 'EDH', start, end, participantMin: MIN_PLAYERS,
      columns: ['name', 'id', 'decklist', 'wins', 'draws', 'losses']
    })
  })
  if (r.status === 429 && attempt < 3) {
    await sleep(20_000 * (attempt + 1))
    return fetchWindow(key, start, end, attempt + 1)
  }
  if (r.status === 401) {
    let said = ''
    try { said = ((await r.json()) as { error?: string }).error ?? '' } catch { /* not JSON */ }
    throw new Error(`TopDeck.gg rejected the saved API key${said ? ` (\u201C${said}\u201D)` : ''}: ${describeKey(key)}. Use \u201CChange key\u201D on the Decks tab\u2019s cEDH finder to paste it again; it is checked before it is saved.`)
  }
  if (r.status === 429) throw new Error('TopDeck.gg is rate-limiting this key (or its daily budget is spent) — try again later.')
  if (!r.ok) {
    let detail = ''
    try { detail = ((await r.json()) as { error?: string }).error ?? '' } catch { /* not JSON */ }
    throw new Error(`TopDeck.gg answered HTTP ${r.status}${detail ? `: ${detail}` : ''}`)
  }
  const j = (await r.json()) as unknown
  return Array.isArray(j) ? (j as Tournament[]) : []
}

const cacheFile = (): string => join(app.getPath('userData'), 'topdeck-cache.json')
let memo: TopdeckCache | null | undefined

/** The last refresh, from memory or disk; null when there has never been one. */
export function cached(): TopdeckCache | null {
  if (memo !== undefined) return memo
  try {
    memo = existsSync(cacheFile()) ? (JSON.parse(readFileSync(cacheFile(), 'utf8')) as TopdeckCache) : null
  } catch {
    memo = null
  }
  return memo
}

let running: Promise<TopdeckCache> | null = null

/**
 * The tournament data, refreshed when older than maxAgeMs. Two callers asking
 * at once (Owned opening while the finder syncs) share one pull.
 */
export function refresh(maxAgeMs: number): Promise<TopdeckCache> {
  const have = cached()
  if (have && Date.now() - have.at < maxAgeMs) return Promise.resolve(have)
  if (running) return running
  // Keys saved before pasted keys were cleaned may still carry a prefix or quotes.
  const key = cleanKey(db.getSetting(KEY_SETTING) ?? '')
  if (!key) return Promise.reject(new Error('No TopDeck.gg API key yet — add one on the Decks tab’s cEDH finder (free at topdeck.gg/developers).'))
  running = (async () => {
    const next: TopdeckCache = { at: Date.now(), days: WINDOWS * WINDOW_DAYS, tournaments: 0, decks: 0, counts: {}, commanders: {}, lists: [] }
    const nowSec = Math.floor(Date.now() / 1000)
    for (let w = 0; w < WINDOWS; w++) {
      const end = nowSec - w * WINDOW_DAYS * 86_400
      tally(next, await fetchWindow(key, end - WINDOW_DAYS * 86_400 + 1, end))
      if (w + 1 < WINDOWS) await sleep(GAP_MS)
    }
    if (!next.decks) throw new Error('TopDeck.gg returned no readable cEDH decklists for the last six months.')
    trimLists(next)
    memo = next
    try { writeFileSync(cacheFile(), JSON.stringify(next)) } catch { /* kept in memory for this run */ }
    return next
  })().finally(() => { running = null })
  return running
}

/** Share of the cached decklists running this card; null when it appears in none. */
export function rateOf(cache: TopdeckCache, name: string): number | null {
  const n = cache.counts[db.cardNameKey(name)] ?? 0
  return n && cache.decks ? n / cache.decks : null
}

export function status(): { hasKey: boolean; syncedAt: number | null; decks: number; tournaments: number; days: number } {
  const c = cached()
  return { hasKey: hasKey(), syncedAt: c?.at ?? null, decks: c?.decks ?? 0, tournaments: c?.tournaments ?? 0, days: c?.days ?? WINDOWS * WINDOW_DAYS }
}

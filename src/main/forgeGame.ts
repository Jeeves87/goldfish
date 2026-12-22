/**
 * Hosts a Commander game: Forge's engine runs headless in the forge-bridge
 * Java process, Goldfish draws the table.
 *
 * The bridge speaks JSON lines (see forge-bridge/src/atlis/bridge/Protocol.java):
 * it sends "ready", "state" snapshots, "request"s it is blocked on, and
 * notices; Goldfish sends {"cmd": ...} actions and {"cmd":"answer"} replies.
 * This module spawns it, relays both directions, and adds one thing the
 * engine doesn't know: art. Each card in a snapshot gets `art` = a Scryfall
 * printing id — the exact printing from the Goldfish deck when the card came
 * from one, otherwise Forge's set + collector number resolved via Scryfall.
 *
 * One bridge per game: a fresh JVM can't carry state from the last match.
 * Electron-free; the caller supplies where events go.
 */
import { spawn,type ChildProcessWithoutNullStreams } from 'child_process'
import { createWriteStream,existsSync,mkdirSync,readdirSync,statSync,unlinkSync,type WriteStream,writeFileSync } from 'fs'
import { delimiter,join } from 'path'
import { createInterface } from 'readline'
import * as db from './db'
import * as forge from './forge'
import { FORGE } from './engine'
import * as mtg from './mtg'

/** Same as Electron's app.isPackaged, without importing Electron. */
const isPackaged = !!process.resourcesPath && !process.defaultApp

export type GameEvent = Record<string, unknown> & { type: string }

export interface DeckOption {
  path: string
  name: string
  kind: 'atlis' | 'precon' | 'goldfish'
  /** Saved-deck id for Goldfish decks (exact printings for art). */
  deckId?: string
  set?: string
  year?: string
}

export interface StartOptions {
  /** Your deck file path (from listDecks): a saved Goldfish deck or a Forge precon. */
  deck: string
  /** Opponent deck file paths (from listDecks), 1–3 of them. */
  opponents: string[]
  /** Every seat is Forge's AI and you watch (career pods you're not in). `deck` is then just the first AI seat. */
  spectate?: boolean
  /** Who started this game and how to find it again (e.g. a career pod), handed back by snapshot(). */
  tag?: GameTag
}

/** Enough for whoever started a game to re-open its table after navigating away. */
export type GameTag =
  | { kind: 'free' }
  | { kind: 'career'; eventId: string; round: number; pod: number; names: Record<string, string>; spectate: boolean }

/**
 * Decks that live outside Forge's folders and Goldfish's saved decks — career
 * decks and rivals (careerEvents.ts) — offered to start() by path, with the
 * exact printing for each card name so the table shows the cards you pulled.
 */
const extraDecks = new Map<string, DeckOption & { art?: Record<string, string> }>()
export function registerDeck(d: DeckOption, art?: Record<string, string>): void {
  extraDecks.set(d.path, { ...d, art })
}
export function clearRegistered(): void {
  extraDecks.clear()
}

let child: ChildProcessWithoutNullStreams | null = null
let emit: (e: GameEvent) => void = () => undefined
/** Card name (folded) → Scryfall printing id, from the Goldfish decks in this game. */
let nameArt = new Map<string, string>()
/** Card name (folded) → the finish of the copy you own, for the cards of YOUR deck that you hold in foil. */
let nameFoil = new Map<string, FoilKind>()
/** Your deck's rows that are split across printings: name → one printing per listed copy, shuffled. */
let mixArt = new Map<string, string[]>()
/** Card id → the printing it drew from mixArt, so a land keeps its picture all game. */
let mixPick = new Map<number, string>()
let mixNext = new Map<string, number>()
type FoilKind = 'foil' | 'etched' | 'surge'
const FOIL_OF: Record<string, FoilKind> = { foil: 'foil', etched: 'etched', surgefoil: 'surge' }
const FOIL_RANK: FoilKind[] = ['foil', 'etched', 'surge']

/**
 * Which cards of a deck shine on the table: the ones whose copy in Owned is a
 * foil. The copy of the printing the deck lists decides when you own it;
 * otherwise any copy by that name does. Holding both, the foil is the one
 * that gets sleeved.
 */
function foilsOf(deckId: string): Map<string, FoilKind> {
  const owned = new Map<string, Array<{ ext_id: string | null; foil: FoilKind | null }>>()
  for (const r of db.listMtgOwnedCardFacts()) {
    const key = db.cardNameKey(r.name)
    owned.set(key, [...(owned.get(key) ?? []), { ext_id: r.ext_id, foil: FOIL_OF[r.variant ?? ''] ?? null }])
  }
  const out = new Map<string, FoilKind>()
  for (const c of db.listMtgDeckCards(deckId)) {
    const copies = owned.get(c.name_key) ?? []
    const exact = copies.filter((o) => c.ext_id && o.ext_id === c.ext_id)
    const best = (exact.length ? exact : copies)
      .map((o) => o.foil)
      .filter((f): f is FoilKind => !!f)
      .sort((a, b) => FOIL_RANK.indexOf(b) - FOIL_RANK.indexOf(a))[0]
    if (best) out.set(c.name_key, best)
  }
  return out
}
/** "set:cn" (Scryfall set, lowercase) → Scryfall printing id; persists across games. */
const printingArt = new Map<string, string | null>()
let forgeToSf = new Map<string, string>()
/** Token search ("Goblin|R|1/1") → every Scryfall art for it; [] = none. Persists across games. */
const tokenArts = new Map<string, string[]>()
/** Token card id → the art it drew, so a token keeps its picture while it lives. Per game. */
let tokenPick = new Map<number, string>()
let lastState: GameEvent | null = null
/** The game survives the table being closed (switching apps): these let a re-opened table pick up where it was. */
let tag: GameTag | null = null
const pending = new Map<number, GameEvent>()
let lastExit: GameEvent | null = null
let resolving = false
/** Every message both ways for the current game, one JSON line each — for diagnosing "what happened?". */
let traffic: WriteStream | null = null

const KEEP_LOGS = 10
/** No first snapshot by then = the bridge is stuck (see the watchdog in start). Generous for a Steam Deck's slower boot. */
const STALL_MS = 90_000

function openTrafficLog(appRoot: string): string | null {
  try {
    const dir = join(appRoot, 'forge-bridge', 'logs')
    mkdirSync(dir, { recursive: true })
    const old = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()
    for (const f of old.slice(0, Math.max(0, old.length - (KEEP_LOGS - 1)))) {
      try { unlinkSync(join(dir, f)) } catch { /* in use */ }
    }
    const file = join(dir, `game-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`)
    traffic = createWriteStream(file, { flags: 'a' })
    return file
  } catch {
    traffic = null
    return null
  }
}

function record(dir: 'in' | 'out', line: string): void {
  traffic?.write(`{"t":${Date.now()},"dir":"${dir}","msg":${line}}\n`)
}

// ---------------------------------------------------------------- setup

/**
 * The compiled bridge. A packaged app carries its own (extraResources);
 * <appRoot>/forge-bridge/build is the source tree in development, and the
 * user-data folder as a fallback when packaged.
 */
export function bridgeJar(appRoot: string): string | null {
  const own = isPackaged ? newestJar(join(process.resourcesPath, 'forge-bridge')) : null
  return own ?? newestJar(join(appRoot, 'forge-bridge', 'build'))
}

/** Builds are timestamped (a running game keeps its jar locked), so pick the latest. */
function newestJar(dir: string): string | null {
  if (!existsSync(dir)) return null
  const jars = readdirSync(dir).filter((f) => /^atlis-forge-bridge.*\.jar$/.test(f))
    .map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
  return jars[0] ? join(dir, jars[0].f) : null
}

function forgeJar(dir: string): string | null {
  const f = readdirSync(dir).find((x) => /^forge-gui-desktop-.*jar-with-dependencies\.jar$/.test(x))
  return f ? join(dir, f) : null
}

export function readiness(appRoot: string): { ok: boolean; problems: string[] } {
  const problems: string[] = []
  const { dir } = forge.installDir()
  if (!dir) problems.push('The rules engine (Forge) isn’t installed yet.')
  else if (!forgeJar(dir)) problems.push('The Forge folder has no desktop jar.')
  const builtFor = bridgeJar(appRoot) ? FORGE.version : null
  const have = forge.installedVersion(dir)
  if (dir && builtFor && have && have !== builtFor) problems.push(`Forge ${have} is installed, and this version of Goldfish needs Forge ${builtFor}. Your own copy stays as it is.`)
  if (forge.javaExe() === 'java') problems.push('Java 17 or newer wasn’t found.')
  if (!bridgeJar(appRoot)) problems.push(isPackaged ? 'The Forge bridge is missing from this install. Reinstall Goldfish.' : 'The Forge bridge isn’t built: run “npm run bridge” (needs a JDK 17+).')
  return { ok: problems.length === 0, problems }
}

let dataDir = ''
export function setDataDir(dir: string): void {
  dataDir = dir
}

/**
 * An opponent that never does anything, for playing a deck out on its own:
 * 99 Wastes and a commander that colorless mana can't cast.
 */
function goldfishDeck(): DeckOption | null {
  if (!dataDir) return null
  const path = join(dataDir, 'goldfish-opponent.dck')
  if (!existsSync(path)) {
    writeFileSync(path, ['[metadata]', 'Name=Goldfish', '[Commander]', '1 Isamaru, Hound of Konda', '[Main]', '99 Wastes', ''].join('\r\n'), 'utf8')
  }
  return { path, name: 'Goldfish', kind: 'goldfish' }
}

/**
 * Your saved decks and Forge's bundled Commander precons — names and file
 * paths only. Exporting your decks to Forge (Scryfall lookups for every card)
 * waits for a game to start, and then covers only the decks at the table.
 */
export async function listDecks(): Promise<DeckOption[]> {
  const out: DeckOption[] = []
  const fish = goldfishDeck()
  if (fish) out.push(fish)
  for (const d of forge.playableDecks()) out.push({ path: d.path, name: d.name, kind: 'atlis', deckId: d.deckId })
  const { dir } = forge.installDir()
  const preconDir = dir ? join(dir, 'res', 'quest', 'commanderprecons') : null
  if (preconDir && existsSync(preconDir)) {
    for (const f of readdirSync(preconDir)) {
      if (!f.endsWith('.dck')) continue
      // "Ahoy Mateys [LCC] [2023].dck"
      const m = /^(.*?) \[([A-Z0-9]+)\] \[(\d{4})\]\.dck$/.exec(f)
      out.push({ path: join(preconDir, f), name: m?.[1] ?? f.slice(0, -4), kind: 'precon', set: m?.[2], year: m?.[3] })
    }
  }
  return out
}

export async function start(appRoot: string, opts: StartOptions, onEvent: (e: GameEvent) => void): Promise<void> {
  stop()
  const r = readiness(appRoot)
  if (!r.ok) throw new Error(r.problems.join(' '))
  // Registered decks first: a career rival seated with a Forge precon plays under the rival's name.
  const all = [...extraDecks.values(), ...(await listDecks())]
  const you = all.find((d) => d.path === opts.deck)
  if (!you) throw new Error('That deck needs a commander before it can be played (Decks tab → crown a card).')
  const opps = opts.opponents.map((p) => all.find((d) => d.path === p)).filter((d): d is DeckOption => !!d)
  if (!opps.length) throw new Error('Pick at least one opponent.')
  // Write the saved decks at this table (and only those) so a deck edited a
  // minute ago plays as edited. Unchanged ones are left as they are.
  const atTable = [...new Set([you, ...opps].map((d) => d.deckId).filter((x): x is string => !!x))]
  if (atTable.length) {
    const r = await forge.exportDecks({ only: atTable })
    const missing = [you, ...opps].filter((d) => d.deckId && !r.files[d.deckId])
    if (missing.length) throw new Error(`Couldn't prepare ${missing.map((d) => d.name).join(', ')} for Forge: ${r.skipped.map((s) => s.reason).join('; ') || 'unknown reason'}.`)
  }

  emit = onEvent
  lastState = null
  pending.clear()
  lastExit = null
  tag = opts.tag ?? { kind: 'free' }
  forgeToSf = forge.forgeToScryfallSets()
  tokenPick = new Map()
  // Exact printings for every Goldfish deck at the table.
  nameArt = new Map()
  for (const d of [you, ...opps]) {
    const extra = extraDecks.get(d.path)
    if (extra?.art) for (const [k, id] of Object.entries(extra.art)) nameArt.set(k, id)
    if (!d.deckId) continue
    for (const c of db.listMtgDeckCards(d.deckId)) if (c.ext_id) nameArt.set(c.name_key, c.ext_id)
  }
  nameFoil = you.deckId ? foilsOf(you.deckId) : new Map()
  mixArt = new Map()
  mixPick = new Map()
  mixNext = new Map()
  if (you.deckId) {
    for (const c of db.listMtgDeckCards(you.deckId)) {
      const split = db.deckCardSplit(c)
      if (!split.length) continue
      const list = split.flatMap((p) => Array.from({ length: p.qty }, () => p.ext_id))
      // Copies left as "any copy" take the row's picture.
      while (c.ext_id && list.length < c.quantity) list.push(c.ext_id)
      if (new Set(list).size < 2) continue
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[list[i], list[j]] = [list[j], list[i]]
      }
      mixArt.set(c.name_key, list)
    }
  }

  const dir = forge.installDir().dir as string
  traffic?.end()
  const logFile = openTrafficLog(appRoot)
  const proc = spawn(forge.javaExe(), [
    '-Xmx4096m', '-Dio.netty.tryReflectionSetAccessible=true', '-Dfile.encoding=UTF-8',
    '-cp', `${bridgeJar(appRoot)}${delimiter}${forgeJar(dir)}`, 'atlis.bridge.Main',
    // The bridge reports this back in "ready" and uses it as Forge's version.
    ...(forge.installedVersion(dir) ? [forge.installedVersion(dir) as string] : [])
  ], { cwd: dir, windowsHide: true })
  child = proc

  const players = opts.spectate
    ? [you, ...opps].map((o) => ({ deck: o.path, name: o.name, ai: true }))
    : [
        { deck: you.path, name: 'You', ai: false },
        ...opps.map((o, i) => ({ deck: o.path, name: opps.length > 1 ? `${o.name} (AI ${i + 1})` : `${o.name} (AI)`, ai: true }))
      ]
  // Watchdog: a bridge that never reaches the first table snapshot is broken,
  // not slow (boot is ~10 s, the first snapshot follows within seconds). The
  // classic cause is a bridge built for a different Forge version: it hits a
  // removed method on an engine thread, prints a stack trace to stderr, and
  // otherwise goes silent — the table used to sit on "Shuffling up…" forever.
  let errTail = ''
  let sawReady = false
  let stalled = false
  /** The Forge version the bridge was compiled against (from its "ready"); null for bridges older than the stamp. */
  let builtFor: string | null = null
  const installed = forge.installedVersion(dir)
  const mismatch = (): string | null =>
    builtFor && installed && builtFor !== installed
      ? `This version of Goldfish was built for Forge ${builtFor}, but Forge ${installed} is installed. Open the Setup tab to install the matching Forge.`
      : null
  const jarUsed = bridgeJar(appRoot) ?? '(none)'
  const stall = setTimeout(() => {
    if (child !== proc) return
    const trace = errTail.split('\n').filter((l) => /Exception|Error|^\s+at (forge|atlis)\./.test(l)).slice(0, 6).join('\n')
    const detail = [
      sawReady ? 'Forge loaded its cards but never dealt the game.' : 'Forge never finished loading.',
      `Bridge: ${jarUsed.split(/[\\/]/).pop()} (built for Forge ${builtFor ?? 'an unrecorded version'}) · Forge ${installed ?? '?'} installed`,
      mismatch() ??
        (/NoSuchMethod|AbstractMethod|NoClassDefFound|IncompatibleClassChange/.test(errTail)
          ? 'The bridge was built for a different Forge version. Open the Setup tab to install the matching one.'
          : null),
      trace || errTail.trim().split('\n').slice(-6).join('\n') || 'Nothing on stderr.'
    ].filter(Boolean).join('\n')
    record('in', JSON.stringify({ type: 'watchdog', detail }))
    stalled = true
    stop()
    lastExit = { type: 'exited', code: -1, detail }
    emit(lastExit)
  }, STALL_MS)
  createInterface({ input: proc.stdout }).on('line', (line) => {
    let msg: GameEvent
    try { msg = JSON.parse(line) as GameEvent } catch { return }
    record('in', line)
    if (msg.type === 'ready') {
      sawReady = true
      builtFor = typeof msg.builtFor === 'string' ? msg.builtFor : null
      // Say it now; the game may still work (not every Forge release breaks the bridge).
      const m = mismatch()
      if (m) emit({ type: 'error', message: m })
    }
    if (msg.type === 'state' && (msg as { turn?: number }).turn != null) clearTimeout(stall)
    if (msg.type === 'ready') {
      send({ cmd: 'start', players })
      emit({ type: 'booted', bootMs: msg.bootMs })
      return
    }
    if (msg.type === 'state') {
      lastState = msg
      attachArt(msg)
      const tokens = tokensWanted
      emit(msg)
      void resolveMissingArt()
      void resolveTokenArt(tokens)
      return
    }
    if (msg.type === 'request' || msg.type === 'reveal') {
      // Options can be cards from hidden zones (a tutor lists your library),
      // which no snapshot has carried yet. Their art is looked up before the
      // question is shown, so the picker is pictures, not a list of names.
      void withOptionArt(msg).then((m) => {
        if (m.type === 'request') pending.set(Number((m as { rid?: number }).rid), m)
        emit(m)
      })
      return
    }
    emit(msg)
  })
  proc.stderr.on('data', (d: Buffer) => { errTail = (errTail + d.toString()).slice(-4000) })
  proc.on('exit', (code) => {
    clearTimeout(stall)
    if (child === proc) { child = null; traffic?.end(); traffic = null }
    // The watchdog already explained this exit (it killed the bridge).
    if (stalled) return
    const ev: GameEvent = { type: 'exited', code, detail: code ? errTail.split('\n').filter((l) => /Exception|Error/.test(l)).slice(-3).join('\n') : null }
    if (code) lastExit = ev
    emit(ev)
  })
  emit({ type: 'booting', logFile })
}

export function send(cmd: Record<string, unknown>): void {
  const line = JSON.stringify(cmd)
  record('out', line)
  if (cmd.cmd === 'answer') pending.delete(Number(cmd.rid))
  child?.stdin.write(line + '\n')
}

/**
 * The game in progress (or just finished, until Leave), for a table re-opening
 * after you switched away: null = no game to go back to.
 */
export function snapshot(): { live: boolean; state: GameEvent | null; requests: GameEvent[]; tag: GameTag | null; exited: GameEvent | null } | null {
  if (!child && !lastState && !lastExit) return null
  return { live: child != null, state: lastState, requests: [...pending.values()], tag, exited: lastExit }
}

export function stop(): void {
  lastState = null
  pending.clear()
  tag = null
  lastExit = null
  const c = child
  child = null
  if (!c) return
  try { c.stdin.write('{"cmd":"quit"}\n') } catch { /* already gone */ }
  setTimeout(() => { try { c.kill() } catch { /* exited */ } }, 1500)
}

// ---------------------------------------------------------------- art

interface SnapCard {
  id: number; name?: string; set?: string; cn?: string; hidden?: boolean; token?: boolean; text?: string | null; art?: string | null
  owner?: number | null; foil?: FoilKind
  colors?: string; power?: number | null; toughness?: number | null; creature?: boolean
}

function printingKey(c: SnapCard): string | null {
  if (!c.set || !c.cn) return null
  const sf = forgeToSf.get(c.set.toLowerCase()) ?? c.set.toLowerCase()
  return `${sf}:${c.cn}`
}

/**
 * What a token looks like for an art search: its name (Forge says "Goblin
 * Token"), colors, and base-ish P/T for creatures. Noncreature tokens (Food,
 * Treasure, Clue) go by name alone.
 */
function tokenKey(c: SnapCard): string | null {
  const name = c.name?.replace(/\s+Token$/i, '').trim()
  if (!name) return null
  return [name, c.colors ?? '', c.creature && c.power != null ? `${c.power}/${c.toughness}` : ''].join('|')
}

/** Scryfall searches for a token key, most specific first. */
function tokenQueries(key: string): string[] {
  const [name, colors, pt] = key.split('|')
  const exact = `!"${name.replace(/"/g, '')}"`
  const color = `c=${colors || 'c'}`
  const [p, t] = pt ? pt.split('/') : []
  return [...new Set([
    pt ? `${exact} ${color} pow=${p} tou=${t}` : `${exact} ${color}`,
    `${exact} ${color}`, // pumped / anthem'd: P/T won't match a printing
    exact
  ])]
}

/** Art for each token we already know art for; returns the token keys still to search. */
function attachTokenArt(c: SnapCard): string | null {
  const picked = tokenPick.get(c.id)
  if (picked) { c.art = picked; return null }
  const key = tokenKey(c)
  if (!key) return null
  const pool = tokenArts.get(key)
  if (pool === undefined) return key
  if (pool.length) {
    // A random printing each time a token is made — there's a lot of good token art.
    const art = pool[Math.floor(Math.random() * pool.length)]
    tokenPick.set(c.id, art)
    c.art = art
  }
  return null
}

let tokenSearching = false
/** Search Scryfall for token keys we haven't seen, then re-send the latest state with their art. */
async function resolveTokenArt(keys: string[]): Promise<void> {
  if (tokenSearching || !keys.length) return
  tokenSearching = true
  try {
    for (const key of new Set(keys)) {
      let ids: string[] = []
      for (const q of tokenQueries(key)) {
        ids = await mtg.tokenArtIds(q)
        if (ids.length) break
        await new Promise((r) => setTimeout(r, 120)) // Scryfall asks for ~10 requests/s at most
      }
      // A token copy of a real card (Spark Double-style, "token that's a copy of"):
      // no token printing exists, so use the card's own art.
      if (!ids.length) {
        const card = (await mtg.cardsByNames([key.split('|')[0]])).found[0]
        if (card) ids = [card.id]
      }
      tokenArts.set(key, ids)
    }
    if (lastState && child) {
      attachArt(lastState)
      emit(lastState)
    }
  } catch {
    // offline: tokens stay text frames; try again on a later state
  } finally {
    tokenSearching = false
  }
}

/** Fill `art` on every visible card we can already answer for. */
/** Copied card name → its art, remembered after the original leaves the table. */
const copyArt = new Map<string, string>()

/** Token keys the last attachArt() couldn't answer yet. */
let tokensWanted: string[] = []

function attachArt(state: GameEvent): string[] {
  const cards = (state.cards ?? {}) as Record<string, SnapCard>
  const you = typeof state.you === 'number' ? state.you : null
  const missing: string[] = []
  tokensWanted = []
  // A copy (Imposter Mech as Thor, Clone, Spark Double) keeps the PRINTING of
  // the card it really is, so its printing art would be the wrong picture.
  // Forge marks copies with "Cloned by:" in their text; give them the art of
  // a non-copy with the same name on the table instead.
  const isCopy = (c: SnapCard): boolean => typeof c.text === 'string' && c.text.includes('Cloned by:')
  const copies: SnapCard[] = []
  for (const c of Object.values(cards)) {
    if (c.hidden || !c.name) continue
    if (isCopy(c)) copies.push(c)
    // Your own cards shine if the copy you own is a foil. Tokens and copies are not that card.
    if (you != null && c.owner === you && !c.token && !isCopy(c)) {
      const foil = nameFoil.get(db.cardNameKey(c.name))
      if (foil) c.foil = foil
    }
    // A row of yours split across printings: each physical card takes the next one and keeps it.
    const mix = you != null && c.owner === you && !c.token ? mixArt.get(db.cardNameKey(c.name)) : undefined
    if (mix) {
      let art = mixPick.get(c.id)
      if (!art) {
        const key = db.cardNameKey(c.name)
        const n = mixNext.get(key) ?? 0
        art = mix[n % mix.length]
        mixNext.set(key, n + 1)
        mixPick.set(c.id, art)
      }
      c.art = art
      continue
    }
    const own = nameArt.get(db.cardNameKey(c.name))
    if (own) { c.art = own; continue }
    if (c.token) {
      const want = attachTokenArt(c)
      if (want) tokensWanted.push(want)
      continue
    }
    const key = printingKey(c)
    if (!key) continue
    const hit = printingArt.get(key)
    if (hit !== undefined) c.art = hit
    else missing.push(key)
  }
  if (copies.length) {
    const byName = new Map<string, string>()
    for (const c of Object.values(cards)) if (c.name && c.art && !isCopy(c)) byName.set(c.name, c.art as string)
    for (const c of copies) {
      const art = byName.get(c.name as string) ?? copyArt.get(c.name as string)
      if (art) { c.art = art; copyArt.set(c.name as string, art) }
    }
  }
  return missing
}

/** Fill art on a request's option cards, fetching unknown printings first (one Scryfall call). */
async function withOptionArt(msg: GameEvent): Promise<GameEvent> {
  const opts = (msg.options ?? []) as Array<{ cardData?: SnapCard }>
  const holder: GameEvent = { type: 'x', cards: Object.fromEntries(opts.filter((o) => o.cardData).map((o, i) => [String(i), o.cardData])) }
  const missing = attachArt(holder)
  if (missing.length) {
    try {
      const keys = [...new Set(missing)]
      const found = await mtg.cardsBySetNumber(keys.map((k) => { const i = k.indexOf(':'); return { set: k.slice(0, i), cn: k.slice(i + 1) } }))
      for (const k of keys) printingArt.set(k, found.get(k)?.id ?? null)
      attachArt(holder)
    } catch {
      // offline: show names
    }
  }
  return msg
}

/** Look up printings we haven't seen, then re-send the latest state with their art. */
async function resolveMissingArt(): Promise<void> {
  if (resolving || !lastState) return
  const missing = attachArt(lastState)
  if (!missing.length) return
  resolving = true
  try {
    const items = [...new Set(missing)].map((k) => { const i = k.indexOf(':'); return { set: k.slice(0, i), cn: k.slice(i + 1) } })
    const found = await mtg.cardsBySetNumber(items)
    for (const k of new Set(missing)) printingArt.set(k, found.get(k)?.id ?? null)
    if (lastState && child) {
      attachArt(lastState)
      emit(lastState)
    }
  } catch {
    // offline: cards render as text frames
  } finally {
    resolving = false
  }
}

/**
 * The deck tab's analysis for a career deck: the full Commander bracket check
 * (Game Changers, two-card combos, mass land denial, extra turns, tutors) and
 * EDHREC's combos for the commander, measured against the career BINDER
 * rather than the real collection.
 *
 * Career decks live in the career save, not the deck tables, so this hands
 * decks.ts a plain card list. Results are cached per deck by its contents.
 */
import * as db from './db'
import * as edhrec from './edhrec'
import { bracketOfList,type DeckBracket } from './decks'
import { deckView,load,must,ownedCopies,type CareerSave } from './career'

export type CareerFlag = DeckBracket['flags'][string][number]

export interface CareerComboPiece {
  name: string
  /** The career printing when you have one, else EDHREC's Scryfall id (for the picture). */
  ext_id: string | null
  /** A binder card id that could go in, when you hold one. */
  binderId: string | null
  in_deck: boolean
  in_binder: boolean
}

export interface CareerCombo {
  id: string
  pieces: CareerComboPiece[]
  results: string[]
  decks: number
  url: string
  /** in_deck: every piece is in the deck; ready: the binder has the rest; missing: you need to pull something. */
  status: 'in_deck' | 'ready' | 'missing'
  missing: number
}

export interface CareerDeckInfo {
  bracket: DeckBracket | null
  /** Bracket flags keyed by career card id, for tagging cards. */
  flags: Record<string, CareerFlag[]>
  combos: CareerCombo[]
  edhrecUrl: string | null
  note: string | null
}

function listOf(s: CareerSave, deckId: string): Array<{ id: string; name: string; ext_id: string; board: 'commander' | 'main' }> {
  const v = deckView(deckId, s)
  return [
    ...(v.commander ? [{ id: v.commander.id, name: v.commander.name, ext_id: v.commander.id, board: 'commander' as const }] : []),
    ...v.cards.map((c) => ({ id: c.id, name: c.name, ext_id: c.id, board: 'main' as const }))
  ]
}

/** The full bracket check for a career deck; null when Scryfall can't be reached. */
export async function careerBracket(deckId: string, s: CareerSave = must()): Promise<DeckBracket | null> {
  try {
    return await bracketOfList(`career:${deckId}`, listOf(s, deckId))
  } catch {
    return null
  }
}

export async function deckInfo(deckId: string): Promise<CareerDeckInfo> {
  const s = must()
  const list = listOf(s, deckId)
  const bracket = await careerBracket(deckId, s)
  const flags: Record<string, CareerFlag[]> = {}
  if (bracket) for (const c of list) { const f = bracket.flags[db.cardNameKey(c.name)]; if (f?.length) flags[c.id] = f }

  const commander = list.find((c) => c.board === 'commander')
  if (!commander) return { bracket, flags, combos: [], edhrecUrl: null, note: 'The commander is missing from your binder.' }
  let page: edhrec.CommanderPage | null = null
  try { page = await edhrec.commanderPage([commander.name]) } catch { page = null }
  if (!page) return { bracket, flags, combos: [], edhrecUrl: null, note: `Couldn't reach EDHREC's page for ${commander.name} — combos not checked.` }

  const inDeck = new Map(list.map((c) => [db.cardNameKey(c.name), c.id]))
  // Binder printings by name.
  const binder = new Map<string, { id: string; free: number }>()
  for (const e of Object.values(s.binder)) {
    const card = s.cards[e.id]
    if (!card) continue
    const key = db.cardNameKey(card.name)
    // Decks share the binder, so any copy you hold can go in.
    const free = ownedCopies(s, e.id)
    const had = binder.get(key)
    if (!had || free > had.free) binder.set(key, { id: e.id, free })
  }

  const combos: CareerCombo[] = page.combos.map((c) => {
    const pieces: CareerComboPiece[] = c.cards.map((x) => {
      const key = db.cardNameKey(x.name)
      const deckId_ = inDeck.get(key)
      const b = binder.get(key)
      return {
        name: x.name,
        ext_id: deckId_ ?? b?.id ?? x.scryfallId,
        binderId: !deckId_ && b && b.free > 0 ? b.id : null,
        in_deck: !!deckId_,
        in_binder: !!deckId_ || (!!b && b.free > 0)
      }
    })
    const missing = pieces.filter((p) => !p.in_binder).length
    const status: CareerCombo['status'] = pieces.every((p) => p.in_deck) ? 'in_deck' : missing ? 'missing' : 'ready'
    return { id: c.id, pieces, results: c.results, decks: c.count, url: c.url, status, missing }
  })
  const order = { in_deck: 0, ready: 1, missing: 2 }
  combos.sort((a, b) => order[a.status] - order[b.status] || a.missing - b.missing || b.decks - a.decks)
  return { bracket, flags, combos, edhrecUrl: page.url, note: null }
}

/** Lowest bracket a deck fits: the full check when it can run, Game Changers only when offline. */
export async function fullBracket(deckId: string): Promise<{ bracket: number; why: string | null }> {
  const s = load()
  if (!s) return { bracket: 2, why: null }
  const v = deckView(deckId, s)
  const b = await careerBracket(deckId, s)
  if (!b) return { bracket: v.bracket, why: null }
  // Career decks are never below Bracket 2 (the events start there).
  const n = Math.max(2, b.minBracket)
  const parts = [
    b.gameChangers.length && `${b.gameChangers.length} Game Changer${b.gameChangers.length > 1 ? 's' : ''}`,
    b.combos?.length && `${b.combos.length} two-card combo${b.combos.length > 1 ? 's' : ''}`,
    b.landDenial.length && 'mass land denial',
    b.extraTurns.length >= 3 && `${b.extraTurns.length} extra-turn cards`,
    b.tutors.length > 3 && `${b.tutors.length} tutors`
  ].filter(Boolean)
  return { bracket: n, why: n > 2 && parts.length ? parts.join(', ') : null }
}


export interface ScryfallCard {
  id: string
  name: string
  set: string
  set_name: string
  collector_number: string
  rarity: string
  released_at?: string
  scryfall_uri?: string
  // Scryfall sends every size; the search IPC passes the row through untouched,
  // so the big ones are here whether or not the UI asks for them.
  image_uris?: { normal?: string; small?: string; large?: string; art_crop?: string }
  card_faces?: Array<{ image_uris?: { normal?: string; small?: string; large?: string; art_crop?: string } }>
  finishes?: string[]
  promo_types?: string[]
  prices?: Record<string, string | null>
  /** True when this card was printed in some earlier set. */
  reprint?: boolean
  /** Added by Goldfish: TCGplayer's separate surge foil product, when Scryfall lumps surge in with foil. */
  atlis_surge?: { price: number | null; low: number | null; listings: number; url: string }
}

/** Price at each lookback, measured from the newest observed day (db.attachPeriodPrices). */
export interface MtgPeriodPrices {
  last_on: string | null
  p7: number | null
  p7_on: string | null
  p30: number | null
  p30_on: string | null
  p90: number | null
  p90_on: string | null
}

/** A Vault item carrying a live price handle — an owned card or sealed product. */
export interface MtgOwnedItem extends MtgPeriodPrices {
  id: string
  name: string
  category: string
  quantity: number
  maker: string | null
  ext_source: string | null
  ext_id: string | null
  variant: string | null
  purchase_price: number | null
  last_price: number | null
  /** How many days of price history exist for it in mtg_prices. */
  points: number
  /** How many separate vault rows this line represents (1 unless stacked). */
  entries: number
  /** Newest observed day, YYYY-MM-DD. */
  last_on: string | null
  /** Price on the previous observed day — null until there are two points. */
  prev_price: number | null
  prev_on: string | null
  /** Sorted WUBRG letters ('B,G'), '' for colourless, null until synced. */
  color_identity: string | null
  type_line: string | null
  mana_cost: string | null
  cmc: number | null
  oracle_id: string | null
  set_code: string | null
  rarity: string | null
  /** EDHTop16 cEDH tournament play rate, 0..1 — null when unplayed or not yet synced. */
  cedh_play_rate: number | null
  /** 1 once EDHTop16 has been asked about this card. */
  cedh_synced: number
  /** Saved decks holding copies of THIS row (this printing and finish). Empty = every copy is loose. */
  decks?: string[]
  /** How many copies of this row each of those decks holds. */
  deck_claims?: Array<{ deck: string; qty: number }>
  /** Copies of this row that are in decks; the rest (quantity − in_decks) are loose. */
  in_decks?: number
  /** Every saved deck running this card under any printing. */
  name_decks?: string[]
  /** Copies the decks want beyond everything owned under this name; 0 when covered. */
  short?: number
}
export type MtgDeckBoard = 'commander' | 'main'
export interface MtgDeckCardView {
  name: string
  name_key: string
  board: MtgDeckBoard
  quantity: number
  ext_id: string | null
  type_line: string | null
  mana_cost: string | null
  cmc: number | null
  color_identity: string | null
  price: number | null
  /** Copies owned across all printings. */
  owned: number
  basic: boolean
  other_decks: string[]
  /** Copies all saved decks want between them. More than `owned` = over-committed. */
  needed_all: number
  in_identity: boolean
  /** The printings of this card you hold, fanciest first. Saved decks only. */
  printings: MtgOwnedPrinting[]
}
export interface MtgCollectionRow {
  name: string
  ext_id: string
  set_code: string
  set_name: string
  collector_number: string
  variant: 'nonfoil' | 'foil' | 'etched'
  quantity: number
  price: number | null
  /** No exact printing was named or found; a standard printing stands in. */
  guessed: boolean
}
export interface MtgCollectionPreview {
  rows: MtgCollectionRow[]
  notFound: string[]
  lines: number
  cards: number
  value: number
  guessed: number
}
export interface MtgOwnedPrinting {
  ext_id: string
  set_code: string | null
  set_name: string | null
  collector_number: string | null
  copies: number
  /** Copies of this printing the deck has picked for itself. */
  used: number
  finishes: Array<{ variant: string; qty: number }>
  price: number | null
  /** Other saved decks holding copies of this printing. */
  elsewhere: Array<{ deck: string; qty: number }>
  current: boolean
}
export type MtgBracketFlag = 'gc' | 'turns' | 'mld' | 'tutor' | 'combo'
/** What to pull out of a physical precon and put in to match the saved deck (main/decks.ts preconSwaps). */
export interface MtgPreconSwapCard {
  name: string
  name_key: string
  ext_id: string | null
  quantity: number
  board: 'commander' | 'main'
  basic: boolean
}
export interface MtgPreconSwaps {
  take_out: MtgPreconSwapCard[]
  put_in: Array<MtgPreconSwapCard & { owned: number; other_decks: string[] }>
  base_count: number
  recovered_from: string | null
}

/** What a deck runs against the Commander Brackets limits (main/decks.ts deckBracket). */
export interface MtgDeckBracket {
  gameChangers: Array<{ name: string; ext_id: string | null }>
  extraTurns: Array<{ name: string; ext_id: string | null }>
  landDenial: Array<{ name: string; ext_id: string | null }>
  tutors: Array<{ name: string; ext_id: string | null }>
  combos: Array<{ pieces: string[]; results: string[]; url: string }> | null
  minBracket: number
  reasons: string[]
  flags: Record<string, MtgBracketFlag[]>
  unknown: string[]
}
export interface MtgDeckSummary {
  id: string
  name: string
  kind: 'custom' | 'precon' | 'cedh' | 'edhrec'
  color_identity: string
  commanders: string[]
  commander_ext_id: string | null
  card_count: number
  owned_count: number
  missing_cost: number
  value: number
  source_url: string | null
  updated_at: number
}
export interface MtgDeckDetail extends MtgDeckSummary {
  notes: string | null
  cards: MtgDeckCardView[]
  note: string | null
}
export interface MtgDeckRow {
  id: string
  name: string
  kind: 'custom' | 'precon' | 'cedh' | 'edhrec'
  color_identity: string
}
// ---- Play in Goldfish: the Forge bridge's wire format (forge-bridge/…/Snapshot.java) ----
export interface GameCard {
  id: number
  hidden?: boolean
  owner: number | null
  name?: string
  controller?: number | null
  zone?: string | null
  tapped?: boolean
  sick?: boolean
  attacking?: boolean
  blocking?: boolean
  token?: boolean
  commander?: boolean
  faceDown?: boolean
  damage?: number
  type?: string | null
  manaCost?: string | null
  text?: string | null
  land?: boolean
  creature?: boolean
  power?: number
  toughness?: number
  /** Printed (pre-counter, pre-pump) P/T, for colouring what's been raised or lowered. */
  basePower?: number
  baseToughness?: number
  loyalty?: string
  defense?: string
  counters?: Record<string, number>
  attachedTo?: number
  /** Forge's current input lets you click it. */
  selectable?: boolean
  /** You can act on it right now (cast, play, activate). */
  playable?: boolean
  /** Forge's auto-pay would tap it for the cost being paid. */
  autoTap?: boolean
  /** Targeted / referenced by the current prompt. */
  highlighted?: boolean
  canAttack?: boolean
  canBlock?: boolean
  /** During blocks: the attackers (coming at you) this creature may legally block. */
  blocks?: number[]
  /** In your hand or command zone: the permanents whose rules stop it being cast right now (Rule of Law, Teferi…). */
  cantCast?: Array<{ id: number; name: string; text: string }>
  /** On your battlefield: the permanents stopping every non-mana activated ability it has (Damping Matrix, Cursed Totem…). */
  cantActivate?: Array<{ id: number; name: string; text: string; controller?: string | null }>
  /** Must attack this combat (goad, "attacks each combat if able"); Forge rejects declarations without it. */
  mustAttack?: boolean
  /** Players who goaded it: it must attack someone else if it can. */
  goadedBy?: string
  /** UI only: you clicked this creature to block with; it waits for you to pick the attacker. */
  armed?: boolean
  set?: string
  cn?: string
  /** Scryfall printing id, filled in by Goldfish. */
  art?: string | null
  /** Filled in by Goldfish for your own cards: the copy you own is this kind of foil. */
  foil?: 'foil' | 'etched' | 'surge'
}
export interface GamePlayer {
  id: number
  name: string
  ai: boolean
  life: number
  lost: boolean
  priority: boolean
  landsPlayed: number
  maxLands: number
  counters: Record<string, number>
  highlighted: boolean
  mana: Record<'W' | 'U' | 'B' | 'R' | 'G' | 'C', number>
  commanders: number[]
  /** Commander id → times cast from the command zone (tax = 2 × this). */
  commanderCast: Record<string, number>
  /** Commander id → combat damage THIS player has taken from it. */
  commanderDamage: Record<string, number>
  library: number
  /** Top card of the library, when Forge lets you see it (Vesuvan Drifter, Conspicuous Snoop, revealed tops). */
  libraryTop?: number
  zones: { hand: number[]; battlefield: number[]; graveyard: number[]; exile: number[]; command: number[] }
}
export interface GameStackItem {
  id: number
  text: string
  trigger: boolean
  ability: boolean
  source?: number
  controller: number | null
  targetCards: number[]
  targetPlayers: number[]
}
export interface GameState {
  type: 'state'
  turn: number
  phase: string | null
  activePlayer: number | null
  mulligan: boolean
  gameOver: boolean
  winner: string | null
  you: number | null
  players: GamePlayer[]
  stack: GameStackItem[]
  combat: Array<{ attacker: number; defender?: number; defenderIsPlayer?: boolean; blockers: number[] }>
  prompt: { message: string; card: number | null; okLabel: string; cancelLabel: string; okEnabled: boolean; cancelEnabled: boolean; min: number; max: number }
  /** Forge's game log, oldest first (phase changes omitted). */
  log?: Array<{ type: string; text: string; card?: number }>
  cards: Record<string, GameCard>
}
export interface GameRequest {
  type: 'request'
  kind: 'choose' | 'confirm' | 'option' | 'input' | 'ability' | 'order' | 'assign'
  rid: number
  title: string
  min: number
  max: number
  card?: number
  default?: number
  initial?: string
  numeric?: boolean
  top?: string
  /** cardData: the option's card in full, for cards not on the table (library during a search). */
  /** assign: the total to divide, whether each option needs at least 1, and the unit ("mana", "damage"…). */
  amount?: number
  atLeastOne?: boolean
  unit?: string
  options?: Array<{ i: number; label: string; card?: number; player?: number; canPlay?: boolean; cardData?: GameCard; max?: number; color?: string }>
}
/** Who started a game, so its table can be re-opened after switching away (see forgeGame.GameTag). */
export type GameTag =
  | { kind: 'free' }
  | { kind: 'career'; eventId: string; round: number; pod: number; names: Record<string, string>; spectate: boolean }
export type GameEvent =
  | GameState
  | GameRequest
  | { type: 'booting' | 'started' | 'gameOver' | 'invalid' }
  | { type: 'booted'; bootMs: number }
  | { type: 'message'; title: string; message: string }
  | { type: 'reveal'; title: string; options: Array<{ i: number; label: string; card?: number; player?: number }> }
  | { type: 'error'; message: string }
  | { type: 'exited'; code: number | null; detail: string | null }
export interface GameDeckOption {
  path: string
  name: string
  kind: 'atlis' | 'precon' | 'goldfish'
  deckId?: string
  set?: string
  year?: string
}
export interface ForgeStatus {
  installDir: string | null
  detected: boolean
  javaVersion: string | null
  javaMajor: number | null
  decksDir: string
  exported: string[]
  launchable: boolean
  latestRelease: string
  /** The installed Forge's version, and the one this app's bridge was built for. */
  forgeVersion: string | null
  wantedVersion: string
  canInstall: boolean
}
export interface MtgPreconHit {
  fileName: string
  name: string
  code: string
  setName: string | null
  releaseDate: string | null
  matchedBy: 'name' | 'set' | 'commander'
}
export interface MtgComboPiece {
  name: string
  ext_id: string | null
  in_deck: boolean
  owned: boolean
  price: number | null
}
export interface MtgCombo {
  id: string
  pieces: MtgComboPiece[]
  results: string[]
  decks: number
  url: string
  /** Against the collection: in_deck = in the list and all owned; ready = all owned; missing = something to buy. */
  status: 'in_deck' | 'ready' | 'missing'
  /** Every piece is in the list, owned or not. */
  in_list: boolean
  /** Pieces not owned, including ones already in the list. */
  missing_count: number
  missing_cost: number
}
export interface MtgUpgrade {
  name: string
  ext_id: string | null
  category: string
  inclusion: number
  synergy: number
  owned: boolean
  price: number | null
  combos: number
  completes: number
  score: number
  type_group: string
}
export interface MtgCut {
  name: string
  ext_id: string | null
  type_group: string
  inclusion: number
  synergy: number | null
  unlisted: boolean
  combo_piece: boolean
  price: number | null
  score: number
}
export interface MtgDeckRecs {
  commanders: string[]
  edhrec_url: string | null
  edhrec_decks: number | null
  combos: MtgCombo[]
  owned_adds: MtgUpgrade[]
  buys: MtgUpgrade[]
  cuts: MtgCut[]
  swaps: Array<{ cut: MtgCut; add: MtgUpgrade }>
  note: string | null
}
export interface MtgShoppingItem {
  name: string
  ext_id: string | null
  price: number | null
  score: number
  completes: number
  decks: Array<{ id: string; name: string }>
}
export interface MtgExploreCommander {
  name: string
  num_decks: number
  color_slug: string
  rank_in_color: number
  owned: boolean
  in_decks: string[]
}
export interface MtgExploreFilter {
  commanders: string[]
  bracket?: number | null
  theme?: string | null
}
export type MtgExploreRef =
  | ({ kind: 'average' } & MtgExploreFilter)
  | { kind: 'user'; hash: string }
export interface MtgExploreDeckRow {
  hash: string
  saved: string | null
  price: number | null
  salt: number | null
  bracket: number | null
  tags: string[]
}
export interface MtgExplorePage {
  commander: string
  slug: string
  url: string
  header: string
  num_decks: number | null
  matching: number
  bracket_counts: Record<string, number>
  themes: Array<{ slug: string; label: string; count: number }>
  similar: string[]
  decks: MtgExploreDeckRow[]
}
export interface MtgCedhMatch {
  entry_id: string
  commander: string
  color_identity: string
  standing: number | null
  player: string | null
  tournament: string | null
  tournament_size: number | null
  tournament_date: string | null
  decklist_url: string | null
  deck_price: number | null
  card_count: number
  owned_count: number
  owned_pct: number
  missing_cost: number
  own_commander: boolean
  synced_at: number
}
export interface MtgSmartSearch {
  cards: ScryfallCard[]
  /** The query actually sent to Scryfall — differs from your input when rewritten. */
  sent: string
  rewritten: boolean
  /** Plain-English explanation of the rewrite, for showing under the search box. */
  note: string | null
}

/** One-click setup of Forge and Java (main/engine.ts). */
export interface EngineProgress {
  phase: 'download' | 'unpack' | 'done' | 'error'
  label: string
  fraction: number | null
  message: string
}

declare global {
  interface Window {
    atlis: {
      settings: {
        getAll(): Promise<Record<string, string>>
        set(key: string, value: string): Promise<void>
      }
      engine: {
        progress(): Promise<EngineProgress | null>
        install(): Promise<void>
        cancel(): Promise<void>
        onProgress(cb: (p: EngineProgress) => void): () => void
      }
      mtg: {
        search(query: string): Promise<MtgSmartSearch>
        /** Type-ahead card names from Scryfall; [] when offline or under two letters. */
        cardNames(query: string): Promise<string[]>
        owned(): Promise<MtgOwnedItem[]>
        syncCedh(force?: boolean): Promise<{ asked: number; played: number; failed: string[]; blocked?: boolean; source?: 'topdeck' | 'edhtop16' }>
        /** TopDeck.gg, the cEDH tournament source: whether a key is saved and what the last pull held. */
        topdeckStatus(): Promise<{ hasKey: boolean; syncedAt: number | null; decks: number; tournaments: number; days: number }>
        /** Check a pasted key with TopDeck.gg and save it only if accepted. */
        topdeckSetKey(key: string): Promise<{ ok: boolean; message: string }>
        decks(): Promise<MtgDeckSummary[]>
        deck(id: string): Promise<MtgDeckDetail | null>
        deckCreate(input: { name: string; commanders?: Array<{ name: string; ext_id?: string | null }> }): Promise<MtgDeckRow>
        deckImport(name: string, text: string): Promise<{ deck: MtgDeckRow; note: string | null }>
        deckSetCard(id: string, card: { name: string; ext_id?: string | null; quantity: number; board: MtgDeckBoard }): Promise<void>
        deckMoveCard(id: string, name: string, to: MtgDeckBoard): Promise<void>
        /** Split a deck row's copies across the printings held (capped at copies owned). */
        deckSetPrintings(id: string, name: string, board: MtgDeckBoard, split: Array<{ ext_id: string; qty: number }>): Promise<void>
        deckRename(id: string, name: string): Promise<void>
        deckDelete(id: string): Promise<void>
        searchPrecons(query: string): Promise<MtgPreconHit[]>
        deckFromPrecon(fileName: string): Promise<MtgDeckRow>
        gameReadiness(): Promise<{ ok: boolean; problems: string[] }>
        gameDecks(): Promise<GameDeckOption[]>
        gameStart(opts: { deck: string; opponents: string[]; spectate?: boolean; tag?: GameTag }): Promise<void>
        /** The game still running (or just over) after its table was closed; null = none. */
        gameSnapshot(): Promise<{ live: boolean; state: GameState | null; requests: GameRequest[]; tag: GameTag | null; exited: { type: 'exited'; code: number | null; detail: string | null } | null } | null>
        gameSend(cmd: { cmd: string; [k: string]: unknown }): Promise<void>
        gameStop(): Promise<void>
        onGameEvent(cb: (e: GameEvent) => void): () => void
        career: import('./components/mtg/career/careerTypes').CareerApi
        soundLibrary(): Promise<{ settings: unknown; forge: string[]; custom: string[] }>
        soundSave(settings: unknown): Promise<void>
        soundImport(): Promise<string[]>
        soundRemove(name: string): Promise<void>
        tableLook(): Promise<{ look: unknown; mats: string[]; backs: string[] }>
        tableSaveLook(look: unknown): Promise<void>
        tableImportMat(): Promise<string[]>
        tableRemoveMat(name: string): Promise<void>
        tableImportBack(): Promise<string[]>
        tableRemoveBack(name: string): Promise<void>
        forgeStatus(): Promise<ForgeStatus>
        forgeChooseDir(): Promise<{ ok: boolean; message: string | null }>
        forgeExport(): Promise<{ decksDir: string; written: string[]; skipped: Array<{ name: string; reason: string }>; unmatchedSets: number; offline?: string }>
        forgeLaunch(): Promise<{ ok: boolean; message: string }>
        forgeOpenUrl(url: string): Promise<void>
        deckRecs(id: string): Promise<MtgDeckRecs | null>
        deckBracket(id: string): Promise<MtgDeckBracket | null>
        deckPreconSwaps(id: string): Promise<MtgPreconSwaps>
        shoppingList(): Promise<{ items: MtgShoppingItem[]; decks: number; skipped: string[] }>
        cedhMatches(): Promise<MtgCedhMatch[]>
        cedhList(entryId: string): Promise<MtgDeckDetail>
        cedhSaveDeck(entryId: string): Promise<MtgDeckRow>
        exploreCommanders(limit?: number): Promise<MtgExploreCommander[]>
        exploreCommander(f: MtgExploreFilter): Promise<MtgExplorePage>
        exploreDeck(ref: MtgExploreRef): Promise<MtgDeckDetail>
        exploreSaveDeck(ref: MtgExploreRef): Promise<MtgDeckRow>
        syncCedhLists(opts?: { commanders?: number; perCommander?: number }): Promise<{ commanders: number; lists: number; failed: string[] }>
        /** Match a pasted card list against Scryfall; adds nothing. */
        collectionPreview(text: string): Promise<MtgCollectionPreview>
        /** Put a checked list's rows into Owned. */
        collectionAdd(rows: MtgCollectionRow[]): Promise<{ created: number; merged: number; cards: number }>
        refreshPrices(): Promise<{ checked: number; priced: number }>
        onChanged(cb: () => void): () => void
        ownedSetQuantity(extId: string, variant: string, quantity: number): Promise<void>
      }
    }
  }
}

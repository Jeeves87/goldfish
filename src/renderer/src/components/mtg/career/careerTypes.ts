/** Renderer-side shapes of src/main/career.ts. Keep in step with it. */
import type { MtgBracketFlag,MtgDeckBracket } from '../../../types';
export type PackKind = 'play' | 'collector'

export interface CareerConfig { startBudget: number; starterSets: string[]; sellRate: number }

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

export interface CareerDeck { id: string; name: string; commander: string; cards: string[]; createdAt: number }
export interface SealedPack { uid: string; set: string; setName: string; kind: PackKind; paid: number; boughtAt: number }

export interface CareerSave {
  v: 1
  createdAt: number
  config: CareerConfig
  cash: number
  binder: Record<string, { id: string; foil: boolean; n: number }>
  cards: Record<string, CareerCard>
  sealed: SealedPack[]
  decks: CareerDeck[]
  ledger: Array<{ at: number; text: string; amount: number }>
  stats: { packsOpened: number; spent: number; bestPull: { id: string; foil: boolean; value: number } | null }
  event: ActiveEvent | null
  results: EventResult[]
  backs: string[]
  back: string
  promos: string[]
}

export interface Entrant { id: string; name: string; deckName: string; rivalId: string | null; points: number; wins: number; power: number; commander: string; image: string | null; ci: string[] }
export interface Pod { seats: string[]; winner: string | null; how: 'sim' | 'played' | 'watched' | null }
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
  entrants: Entrant[]
  pods: Pod[]
  history: Array<{ round: number; pods: Pod[] }>
  startedAt: number
}
export interface EventResult { id: string; name: string; tier: string; place: number; of: number; deckName: string; prize: { cash: number; packs: number; promo: string | null }; at: number; claimed?: boolean }
export interface Tier {
  id: string
  name: string
  blurb: string
  bracket: number
  entry: number
  players: number
  rounds: number
  prizes: Array<{ cash: number; packs: number }>
  rivals: string[]
  promo: { win: number; top4: number; rare: number; legendary: number }
  eligible: Array<{ deckId: string; name: string; bracket: number; power: number; ok: boolean; why: string | null }>
}
export interface FinishResult { place: number; of: number; cash: number; packs: number; promo: null; back: string | null; standings: Entrant[] }
export interface BackItem { id: string; name: string; price: number; prizeOnly?: boolean }

export interface StoreSet { code: string; name: string; released: string | null; type: string | null; icon: string | null; starter: boolean }
export interface PackOffer { set: string; kind: PackKind; label: string; price: number; source: 'market' | 'msrp' }
export interface PulledCard { card: CareerCard; foil: boolean; value: number }
export interface OpenResult { pack: SealedPack; cards: PulledCard[]; value: number; save: CareerSave }
export interface BinderRow { card: CareerCard; foil: boolean; n: number; free: number; value: number }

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
  power: number
}

export type CareerFlag = MtgBracketFlag
export interface CareerComboPiece { name: string; ext_id: string | null; binderId: string | null; in_deck: boolean; in_binder: boolean }
export interface CareerCombo { id: string; pieces: CareerComboPiece[]; results: string[]; decks: number; url: string; status: 'in_deck' | 'ready' | 'missing'; missing: number }
export interface CareerDeckInfo { bracket: MtgDeckBracket | null; flags: Record<string, CareerFlag[]>; combos: CareerCombo[]; edhrecUrl: string | null; note: string | null }

export interface CareerApi {
  state(): Promise<CareerSave | null>
  summary(): Promise<{ cash: number; binderValue: number; cards: number; packs: number } | null>
  start(cfg: Partial<CareerConfig>): Promise<CareerSave>
  abandon(): Promise<void>
  storeSets(): Promise<StoreSet[]>
  storeOffers(set: string): Promise<PackOffer[]>
  buy(set: string, kind: PackKind, count: number): Promise<CareerSave>
  open(uid: string): Promise<OpenResult>
  binder(): Promise<BinderRow[]>
  sell(id: string, foil: boolean, n: number): Promise<CareerSave>
  sellBulk(under: number): Promise<{ sold: number; cash: number; save: CareerSave }>
  deckView(id: string): Promise<DeckView>
  deckCreate(commander: string, name?: string): Promise<CareerSave>
  deckRename(id: string, name: string): Promise<CareerSave>
  deckBreak(id: string): Promise<CareerSave>
  deckSetCard(id: string, card: string, on: boolean): Promise<CareerSave>
  deckCandidates(id: string): Promise<CareerCard[]>
  deckAuto(id: string): Promise<CareerSave>
  deckText(id: string): Promise<string>
  deckInfo(id: string): Promise<CareerDeckInfo>
  tiers(): Promise<Tier[]>
  enter(tier: string, deckId: string): Promise<CareerSave>
  resolvePod(pod: number, winner: string | null, how: 'played' | 'watched' | 'sim', out?: string[]): Promise<CareerSave>
  finishRound(): Promise<{ save: CareerSave; finished: FinishResult | null }>
  drop(): Promise<CareerSave>
  standings(): Promise<Entrant[]>
  claimPromo(): Promise<{ card: CareerCard; value: number; rarity: string } | null>
  podSetup(pod: number): Promise<{ deck: string; opponents: string[]; spectate: boolean; names: Record<string, string> }>
  winnerFromTable(names: Record<string, string>, winner: string | null): Promise<string | null>
  backs(): Promise<BackItem[]>
  buyBack(id: string): Promise<CareerSave>
  equipBack(id: string): Promise<CareerSave>
  onProgress(cb: (msg: unknown) => void): () => void
}

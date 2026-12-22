import { DatabaseSync } from 'node:sqlite'
import { app } from 'electron'
import { join } from 'path'
import { existsSync,renameSync } from 'fs'
import { randomUUID } from 'crypto'

let db: DatabaseSync

/**
 * Open the DB, verifying it actually reads. A corrupt WAL journal blocks every
 * future boot with "database disk image is malformed" even when the base file
 * is intact (seen 2026-07-02, 4MB WAL) — so on corruption, quarantine the
 * -wal/-shm files and retry from the last checkpointed state instead of
 * refusing to launch. Rethrows if the base file itself is corrupt.
 */
function openWithRecovery(dbPath: string): DatabaseSync {
  const attempt = (): DatabaseSync => {
    const d = new DatabaseSync(dbPath)
    try {
      d.exec('PRAGMA journal_mode = WAL')
      const row = d.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined
      if (row?.quick_check !== 'ok') throw new Error(`quick_check: ${row?.quick_check ?? 'no result'}`)
      return d
    } catch (err) {
      try { d.close() } catch { /* already unusable */ }
      throw err
    }
  }
  try {
    return attempt()
  } catch (err) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    try {
      for (const suffix of ['-wal', '-shm']) {
        const file = dbPath + suffix
        if (existsSync(file)) renameSync(file, `${file}.corrupt-${stamp}`)
      }
    } catch (renameErr) {
      // EBUSY here means another Goldfish instance still holds the journal —
      // don't yank it out from under a live process.
      throw new Error(
        `Database failed to open (${err instanceof Error ? err.message : err}) and its journal could not be quarantined (${renameErr instanceof Error ? renameErr.message : renameErr}). Is another Goldfish instance running?`
      )
    }
    console.error(`goldfish.db failed to open (${err instanceof Error ? err.message : err}); quarantined WAL/SHM as *.corrupt-${stamp} and retrying from last checkpoint`)
    return attempt()
  }
}

/** Where the live database file sits — for read-only side connections (agent/dbquery.ts). */
export function dbFilePath(): string {
  return join(app.getPath('userData'), 'goldfish.db')
}

export function initDb(): void {
  db = openWithRecovery(dbFilePath())
  db.exec('PRAGMA foreign_keys = ON')
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- The library: owned cards, one row per printing and finish.
    CREATE TABLE IF NOT EXISTS vault_items (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL DEFAULT 'mtg_card',
      name TEXT NOT NULL,
      maker TEXT,                              -- "CMM #367"
      quantity INTEGER NOT NULL DEFAULT 1,
      purchase_price REAL,
      ext_source TEXT NOT NULL DEFAULT 'scryfall',
      ext_id TEXT NOT NULL,                    -- Scryfall printing id
      variant TEXT NOT NULL DEFAULT 'nonfoil', -- nonfoil | foil | etched
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (ext_id, variant)
    );

    -- Cached Scryfall set list; drives the release calendar and set pickers.
    CREATE TABLE IF NOT EXISTS mtg_sets (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      set_type TEXT,                           -- expansion | core | commander | masters | ...
      released_at TEXT,                        -- YYYY-MM-DD (street date)
      card_count INTEGER,
      digital INTEGER NOT NULL DEFAULT 0,
      icon_svg_uri TEXT,
      scryfall_uri TEXT,
      parent_set_code TEXT,                    -- e.g. HOC's parent is HOB
      synced_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mtg_sets_released ON mtg_sets(released_at);

    -- Daily price history, keyed by card+finish+day so a re-run overwrites
    -- rather than duplicating. Scryfall only moves once a day upstream.
    CREATE TABLE IF NOT EXISTS mtg_prices (
      id TEXT PRIMARY KEY,
      ext_id TEXT NOT NULL,
      variant TEXT NOT NULL,
      price REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'usd',
      source TEXT NOT NULL DEFAULT 'scryfall',
      observed_on TEXT NOT NULL,               -- YYYY-MM-DD, local
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_mtg_prices_day ON mtg_prices(ext_id, variant, source, observed_on);
    -- The read path: "newest / previous / N-days-ago price for this card".
    -- idx_mtg_prices_day has source between the card and the day, so it finds
    -- a card's rows but not in date order, and every such lookup sorted the
    -- card's whole history. With ~1k owned cards that made the Owned list a
    -- ~1s query run on the main thread; this index brings it to ~20ms.
    CREATE INDEX IF NOT EXISTS idx_mtg_prices_card_day ON mtg_prices(ext_id, variant, observed_on);

    -- Scryfall card facts for cards Goldfish already references (owned rows,
    -- watchlist). vault_items only stores a name and a scryfall id, which is
    -- enough to price a card but not enough to ask "which of my cards could go
    -- in a Golgari deck" — colour identity, type line and oracle text all live
    -- up at Scryfall. Cached rather than fetched per question because the
    -- answers never change for a given printing: a card's colour identity is
    -- fixed at print time, unlike its price.
    --
    -- Keyed by printing (scryfall id) because that is what vault_items holds,
    -- but oracle_id is carried alongside: deckbuilding is an oracle-level
    -- question, where a Sol Ring is a Sol Ring regardless of which of the
    -- fifty printings is in the box.
    CREATE TABLE IF NOT EXISTS mtg_card_meta (
      ext_id TEXT PRIMARY KEY,                 -- scryfall printing id
      oracle_id TEXT,                          -- stable across printings
      name TEXT NOT NULL,
      -- Punctuation-folded name, so joining to EDHREC's spelling is an index
      -- lookup rather than something SQLite cannot express. See cardNameKey().
      name_key TEXT NOT NULL DEFAULT '',
      set_code TEXT,
      set_name TEXT,
      collector_number TEXT,
      rarity TEXT,
      mana_cost TEXT,
      cmc REAL,
      type_line TEXT,
      oracle_text TEXT,
      -- Sorted, joined letters: '' = colourless, 'B,G' = Golgari. Stored
      -- sorted so an exact-identity match is a string compare, not set logic.
      color_identity TEXT NOT NULL DEFAULT '',
      colors TEXT NOT NULL DEFAULT '',
      keywords TEXT,                           -- JSON string[]
      legal_commander INTEGER NOT NULL DEFAULT 0,
      edhrec_rank INTEGER,
      reserved INTEGER NOT NULL DEFAULT 0,
      synced_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mtg_card_meta_oracle ON mtg_card_meta(oracle_id);
    CREATE INDEX IF NOT EXISTS idx_mtg_card_meta_name ON mtg_card_meta(name);
    CREATE INDEX IF NOT EXISTS idx_mtg_card_meta_name_key ON mtg_card_meta(name_key);

    -- How many real decks run each commander, from EDHREC's per-colour top
    -- lists. Answers the question a collection cannot: a Legendary Creature in
    -- the box might be a format staple or a card nobody has ever built around,
    -- and nothing on the card itself says which.
    --
    -- Coverage is deliberately partial. EDHREC publishes the top ~100 per
    -- colour identity, so ABSENCE from this table is itself the useful signal
    -- — it means the card is outside the top 100 of its colours, not that the
    -- sync failed. Rows are a mirror of an upstream list, so a sync replaces
    -- a colour's rows wholesale rather than merging: a commander that falls
    -- out of the top 100 should stop claiming a rank.
    CREATE TABLE IF NOT EXISTS mtg_commander_stats (
      name_key TEXT PRIMARY KEY,               -- lowercased, punctuation-folded name
      name TEXT NOT NULL,                      -- as EDHREC spells it
      slug TEXT,                               -- edhrec url slug
      num_decks INTEGER NOT NULL DEFAULT 0,
      potential_decks INTEGER,
      color_slug TEXT NOT NULL,                -- golgari | mono-white | five-color | ...
      rank_in_color INTEGER NOT NULL,          -- 1 = most-built in that identity
      synced_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mtg_commander_stats_decks ON mtg_commander_stats(num_decks DESC);

    -- cEDH tournament play rate per card, from EDHTop16 (see cedh.ts). Keyed
    -- by Scryfall's full card name, which is what EDHTop16 matches on — the
    -- " // " of a double-faced card included. play_rate NULL means EDHTop16
    -- has no record of the card in any tournament deck: stored, so a card
    -- nobody plays is not re-asked about on every sync.
    CREATE TABLE IF NOT EXISTS mtg_cedh_stats (
      name TEXT PRIMARY KEY,
      play_rate REAL,                          -- 0..1, last 12 months
      synced_at INTEGER NOT NULL
    );

    -- Sealed product catalogue from MTGJSON (booster boxes, bundles, Secret
    -- Lair drops). Scryfall has no concept of sealed product, and MTGJSON has
    -- no sealed PRICES — this is the catalogue half only; prices come from the
    -- tcgplayer_product_id.
    CREATE TABLE IF NOT EXISTS mtg_sealed (
      uuid TEXT PRIMARY KEY,                   -- MTGJSON sealed product uuid
      name TEXT NOT NULL,
      set_code TEXT NOT NULL,
      category TEXT,                           -- box_set | booster_box | bundle | ...
      subtype TEXT,                            -- secret_lair | collector | draft | ...
      release_date TEXT,
      tcgplayer_product_id TEXT,               -- the only usable price handle
      card_kingdom_id TEXT,
      synced_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mtg_sealed_set ON mtg_sealed(set_code);
    CREATE INDEX IF NOT EXISTS idx_mtg_sealed_name ON mtg_sealed(name);

    -- Commander decks: built by hand from owned cards, a precon's list, or a
    -- saved cEDH tournament list. Cards are stored by NAME (with an optional
    -- preferred printing), because a deck asks "do I own a Sol Ring", not
    -- "do I own that Sol Ring" — ownership is matched across printings.
    CREATE TABLE IF NOT EXISTS mtg_decks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'custom',     -- custom | precon | cedh | edhrec
      color_identity TEXT NOT NULL DEFAULT '', -- sorted WUBRG, from the commander(s)
      source_ref TEXT,                         -- sealed vault id / product name / EDHTop16 entry id
      source_url TEXT,
      notes TEXT,
      base_list TEXT,                          -- precons: JSON [{name, ext_id, quantity, board}] as it came in the box
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mtg_deck_cards (
      deck_id TEXT NOT NULL REFERENCES mtg_decks(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL,                  -- cardNameKey(name)
      ext_id TEXT,                             -- preferred Scryfall printing, when known
      quantity INTEGER NOT NULL DEFAULT 1,
      board TEXT NOT NULL DEFAULT 'main',      -- commander | main
      printings TEXT,                          -- JSON [{ext_id, qty}]: copies split across printings (mixed basics)
      PRIMARY KEY (deck_id, name_key, board)
    );
    CREATE INDEX IF NOT EXISTS idx_mtg_deck_cards_key ON mtg_deck_cards(name_key);

    -- Card facts for cards the collection does NOT hold — a precon reprint or a
    -- cEDH staple has no mtg_card_meta row until it is owned, and a deck view
    -- still needs its type, curve slot and price. Keyed by folded name; the
    -- price is one representative printing's, not the cheapest.
    CREATE TABLE IF NOT EXISTS mtg_card_info (
      name_key TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      ext_id TEXT,
      type_line TEXT,
      mana_cost TEXT,
      cmc REAL,
      color_identity TEXT NOT NULL DEFAULT '',
      price REAL,
      source TEXT NOT NULL,                    -- scryfall | edhtop16
      synced_at INTEGER NOT NULL
    );

    -- EDHREC commander pages (recommended cards + combos), parsed and cached
    -- per commander slug so a deck's upgrade view is not two fetches per open.
    CREATE TABLE IF NOT EXISTS mtg_edhrec_pages (
      slug TEXT PRIMARY KEY,
      data TEXT NOT NULL,                      -- JSON CommanderPage
      fetched_at INTEGER NOT NULL
    );

    -- Recent high-finishing cEDH tournament lists from EDHTop16, mirrored so
    -- "which of these could I finish" is a local query. Replaced wholesale on
    -- each sync, like the commander popularity table.
    CREATE TABLE IF NOT EXISTS mtg_cedh_lists (
      entry_id TEXT PRIMARY KEY,
      commander TEXT NOT NULL,                 -- "Kraum, Ludevic's Opus / Tymna the Weaver"
      color_identity TEXT NOT NULL DEFAULT '',
      standing INTEGER,
      player TEXT,
      tournament TEXT,
      tournament_size INTEGER,
      tournament_date TEXT,
      decklist_url TEXT,
      deck_price REAL,
      cards TEXT NOT NULL,                     -- JSON CedhCard[], commanders included
      synced_at INTEGER NOT NULL
    );
  `)
}

const now = () => Date.now()

// node:sqlite's parameter typing requires an index signature; our row objects
// are plain string/number/null so the cast is safe.
type SqlParams = Record<string, string | number | bigint | null>
const params = (o: object): SqlParams => o as SqlParams

// ---------- settings ----------
const SECRET_SETTINGS = new Set(['topdeck_api_key'])

function normalizeSetting(key: string, value: string): string {
  // API tokens are often pasted with a trailing newline/space; trim secrets only.
  return SECRET_SETTINGS.has(key) ? value.trim() : value
}

export function getSetting(key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  const value = row?.value == null ? null : normalizeSetting(key, row.value)
  return value || null
}

export function setSetting(key: string, value: string): void {
  const normalized = normalizeSetting(key, value)
  // An empty secret is almost always an accidental clear (a blurred input, a
  // failed paste) and would silently sign the user out of a provider.
  if (SECRET_SETTINGS.has(key) && normalized === '') return
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, normalized)
}

export function getAllSettings(): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM settings').all() as unknown as { key: string; value: string }[]
  return Object.fromEntries(rows.map((r) => [r.key, normalizeSetting(r.key, r.value)]))
}

// ---------- mtg ----------
export interface MtgSet {
  code: string
  name: string
  set_type: string | null
  released_at: string | null
  card_count: number | null
  digital: number
  icon_svg_uri: string | null
  scryfall_uri: string | null
  parent_set_code: string | null
  synced_at: number
}

export interface MtgSealed {
  uuid: string
  name: string
  set_code: string
  category: string | null
  subtype: string | null
  release_date: string | null
  tcgplayer_product_id: string | null
  card_kingdom_id: string | null
  synced_at: number
}

/** One owned MTG row, joined to its newest observed price. */
export interface MtgOwnedRow {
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
  points: number
  /** How many separate vault rows this line represents (1 unless stacked). */
  entries: number
  /** Newest observed day, YYYY-MM-DD. */
  last_on: string | null
  /** Price on the previous observed day — null until there are two points. */
  prev_price: number | null
  prev_on: string | null
  /** Sorted WUBRG letters, '' for colourless. Null when the card is unsynced. */
  color_identity: string | null
  type_line: string | null
  mana_cost: string | null
  cmc: number | null
  oracle_id: string | null
  set_code: string | null
  rarity: string | null
  /** EDHTop16 cEDH play rate, 0..1. Null = not synced yet OR never played (see cedh_synced). */
  cedh_play_rate: number | null
  /** 1 once EDHTop16 has been asked about this card. */
  cedh_synced: number
}

/** cEDH play rates, keyed by Scryfall card name. */
export function upsertCedhStats(rows: Array<{ name: string; play_rate: number | null }>): void {
  const at = now()
  const ins = db.prepare(`INSERT INTO mtg_cedh_stats (name, play_rate, synced_at) VALUES (@name, @play_rate, @synced_at)
    ON CONFLICT(name) DO UPDATE SET play_rate = excluded.play_rate, synced_at = excluded.synced_at`)
  db.exec('BEGIN')
  try {
    for (const r of rows) ins.run(params({ ...r, synced_at: at }))
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/**
 * Owned card names (Scryfall's spelling) whose cEDH rate is missing or older
 * than staleBefore. Sealed rows have no card name to ask about.
 */
export function listCedhStaleNames(staleBefore: number): string[] {
  const rows = db.prepare(`
    SELECT DISTINCT m.name FROM vault_items v
    JOIN mtg_card_meta m ON m.ext_id = v.ext_id
    LEFT JOIN mtg_cedh_stats c ON c.name = m.name
    WHERE v.ext_source = 'scryfall' AND v.category != 'mtg_sealed'
      AND (c.name IS NULL OR c.synced_at < ?)
    ORDER BY m.name`).all(staleBefore) as unknown as Array<{ name: string }>
  return rows.map((r) => r.name)
}

/** One cached Scryfall printing. Mirrors the mtg_card_meta columns. */
export interface MtgCardMetaRow {
  ext_id: string
  oracle_id: string | null
  name: string
  name_key: string
  set_code: string | null
  set_name: string | null
  collector_number: string | null
  rarity: string | null
  mana_cost: string | null
  cmc: number | null
  type_line: string | null
  oracle_text: string | null
  color_identity: string
  colors: string
  keywords: string | null
  legal_commander: number
  edhrec_rank: number | null
  reserved: number
  synced_at: number
}

/**
 * Fold a card name to a comparison key.
 *
 * EDHREC, Scryfall and the vault do not agree on punctuation — curly vs
 * straight apostrophes, accented letters, and the " // " of a double-faced
 * card whose front face is the only name EDHREC lists. Everything that varies
 * is stripped so "Lim-Dul the Necromancer" and "Lim-Dûl the Necromancer" are
 * the same commander.
 */
export function cardNameKey(name: string): string {
  const front = name.split(' // ')[0]
  return front
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')   // drop combining accents
    .replace(/[‘’ʼ]/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export interface MtgCommanderStat {
  name_key: string
  name: string
  slug: string | null
  num_decks: number
  potential_decks: number | null
  color_slug: string
  rank_in_color: number
  synced_at: number
}

/**
 * Replace one colour's commander rankings.
 *
 * Wholesale rather than upsert: the upstream list is a top-100 snapshot, so a
 * commander that has dropped off it must lose its row, not keep a stale rank
 * forever. Wrapped in a transaction so a mid-sync failure cannot leave a
 * colour with no rows at all.
 */
export function replaceCommanderStats(colorSlug: string, rows: Omit<MtgCommanderStat, 'color_slug' | 'synced_at'>[]): void {
  const at = now()
  const del = db.prepare('DELETE FROM mtg_commander_stats WHERE color_slug = ?')
  const ins = db.prepare(`INSERT INTO mtg_commander_stats (name_key, name, slug, num_decks, potential_decks, color_slug, rank_in_color, synced_at)
    VALUES (@name_key, @name, @slug, @num_decks, @potential_decks, @color_slug, @rank_in_color, @synced_at)
    ON CONFLICT(name_key) DO UPDATE SET
      name = excluded.name, slug = excluded.slug, num_decks = excluded.num_decks,
      potential_decks = excluded.potential_decks, color_slug = excluded.color_slug,
      rank_in_color = excluded.rank_in_color, synced_at = excluded.synced_at`)
  db.exec('BEGIN')
  try {
    del.run(colorSlug)
    for (const r of rows) ins.run(params({ ...r, color_slug: colorSlug, synced_at: at }))
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/** The most-built commanders across every colour, for the deck explorer. */
export function listTopCommanderStats(limit: number): MtgCommanderStat[] {
  return db.prepare('SELECT * FROM mtg_commander_stats ORDER BY num_decks DESC LIMIT ?')
    .all(Math.max(1, Math.min(5000, Math.floor(limit)))) as unknown as MtgCommanderStat[]
}

export function countCommanderStats(): { rows: number; synced_at: number | null } {
  const r = db.prepare('SELECT COUNT(*) AS rows, MAX(synced_at) AS synced_at FROM mtg_commander_stats')
    .get() as unknown as { rows: number; synced_at: number | null }
  return r
}

export function upsertMtgCardMeta(m: Omit<MtgCardMetaRow, 'synced_at' | 'name_key'>): void {
  db.prepare(`INSERT INTO mtg_card_meta (ext_id, oracle_id, name, name_key, set_code, set_name, collector_number, rarity,
      mana_cost, cmc, type_line, oracle_text, color_identity, colors, keywords, legal_commander, edhrec_rank, reserved, synced_at)
    VALUES (@ext_id, @oracle_id, @name, @name_key, @set_code, @set_name, @collector_number, @rarity,
      @mana_cost, @cmc, @type_line, @oracle_text, @color_identity, @colors, @keywords, @legal_commander, @edhrec_rank, @reserved, @synced_at)
    ON CONFLICT(ext_id) DO UPDATE SET
      oracle_id = excluded.oracle_id, name = excluded.name, name_key = excluded.name_key, set_code = excluded.set_code,
      set_name = excluded.set_name, collector_number = excluded.collector_number, rarity = excluded.rarity,
      mana_cost = excluded.mana_cost, cmc = excluded.cmc, type_line = excluded.type_line,
      oracle_text = excluded.oracle_text, color_identity = excluded.color_identity, colors = excluded.colors,
      keywords = excluded.keywords, legal_commander = excluded.legal_commander,
      edhrec_rank = excluded.edhrec_rank, reserved = excluded.reserved, synced_at = excluded.synced_at`)
    .run(params({ ...m, name_key: cardNameKey(m.name), synced_at: now() }))
}

/**
 * Owned scryfall ids with no cached metadata yet.
 *
 * Drives the sync: only the gap is fetched, so adding one card to the vault
 * costs one Scryfall call rather than re-pulling the whole collection.
 */
export function listMtgCardMetaGaps(): string[] {
  return (db.prepare(`
    SELECT DISTINCT v.ext_id FROM vault_items v
    LEFT JOIN mtg_card_meta m ON m.ext_id = v.ext_id
    WHERE v.ext_id IS NOT NULL AND v.ext_id != '' AND v.ext_source = 'scryfall'
      AND v.category != 'mtg_sealed' AND m.ext_id IS NULL
  `).all() as unknown as { ext_id: string }[]).map((r) => r.ext_id)
}

export function upsertMtgSet(s: Omit<MtgSet, 'synced_at'>): void {
  db.prepare(`INSERT INTO mtg_sets (code, name, set_type, released_at, card_count, digital, icon_svg_uri, scryfall_uri, parent_set_code, synced_at)
    VALUES (@code, @name, @set_type, @released_at, @card_count, @digital, @icon_svg_uri, @scryfall_uri, @parent_set_code, @synced_at)
    ON CONFLICT(code) DO UPDATE SET
      name = excluded.name, set_type = excluded.set_type, released_at = excluded.released_at,
      card_count = excluded.card_count, digital = excluded.digital, icon_svg_uri = excluded.icon_svg_uri,
      scryfall_uri = excluded.scryfall_uri, parent_set_code = excluded.parent_set_code,
      synced_at = excluded.synced_at`).run(params({ ...s, synced_at: now() }))
}

export function listMtgSets(): MtgSet[] {
  return db.prepare('SELECT * FROM mtg_sets ORDER BY released_at DESC').all() as unknown as MtgSet[]
}

/**
 * Record one day's price. The day-keyed unique index means a re-run inside the
 * same day overwrites rather than appending, which is what keeps an hourly
 * scheduler from producing 24 identical points.
 */
export function recordMtgPrice(p: {
  ext_id: string; variant: string; price: number; currency?: string; source?: string; observed_on: string
}): void {
  db.prepare(`INSERT INTO mtg_prices (id, ext_id, variant, price, currency, source, observed_on, created_at)
    VALUES (@id, @ext_id, @variant, @price, @currency, @source, @observed_on, @created_at)
    ON CONFLICT(ext_id, variant, source, observed_on) DO UPDATE SET
      price = excluded.price, created_at = excluded.created_at`).run(params({
    id: randomUUID(),
    ext_id: p.ext_id,
    variant: p.variant,
    price: Number(p.price),
    currency: p.currency ?? 'usd',
    source: p.source ?? 'scryfall',
    observed_on: p.observed_on,
    created_at: now()
  }))
}

/**
 * The owned list with identical copies collapsed into one line.
 *
 * Adding four copies of a card as four separate vault rows — which is what
 * happens when you log them one at a time out of a box — makes the Owned page
 * four identical tiles deep. Stacking them is purely a display concern, so it
 * lives here rather than in listMtgOwned(): the per-row version is still the
 * truth, and rebuildHistory depends on seeing every vault id to backfill it.
 *
 * The key is (printing, finish), NOT card name. Two Sol Rings from different
 * sets have different prices and different histories, and collapsing them
 * would mean picking one price to show for both. Cards that merely share a
 * name still list separately, which is also what you want when the whole page
 * is about what each holding is worth.
 *
 * quantity and purchase_price add up across the stack; the price columns are
 * identical for every row in a group by construction, since the group key is
 * exactly what mtg_prices is keyed on.
 */
export function listMtgOwnedStacked(): MtgOwnedRow[] {
  return db.prepare(`
    WITH rows AS (
      SELECT v.id, v.name, v.category, v.quantity, v.maker, v.ext_source, v.ext_id, v.variant,
        v.purchase_price,
        (SELECT p.price FROM mtg_prices p
          WHERE p.ext_id = v.ext_id AND p.variant = v.variant
          ORDER BY p.observed_on DESC LIMIT 1) AS last_price,
        (SELECT COUNT(*) FROM mtg_prices p
          WHERE p.ext_id = v.ext_id AND p.variant = v.variant) AS points,
        (SELECT p.observed_on FROM mtg_prices p
          WHERE p.ext_id = v.ext_id AND p.variant = v.variant
          ORDER BY p.observed_on DESC LIMIT 1) AS last_on,
        (SELECT p.price FROM mtg_prices p
          WHERE p.ext_id = v.ext_id AND p.variant = v.variant
            AND p.observed_on < (SELECT MAX(p2.observed_on) FROM mtg_prices p2
                                  WHERE p2.ext_id = v.ext_id AND p2.variant = v.variant)
          ORDER BY p.observed_on DESC LIMIT 1) AS prev_price,
        (SELECT p.observed_on FROM mtg_prices p
          WHERE p.ext_id = v.ext_id AND p.variant = v.variant
            AND p.observed_on < (SELECT MAX(p2.observed_on) FROM mtg_prices p2
                                  WHERE p2.ext_id = v.ext_id AND p2.variant = v.variant)
          ORDER BY p.observed_on DESC LIMIT 1) AS prev_on
      FROM vault_items v
      WHERE v.ext_id IS NOT NULL AND v.ext_id != '' AND v.ext_source IN ('scryfall','tcgplayer')
    )
    SELECT r.keep_id AS id, r.name, r.category, r.qty AS quantity, r.maker, r.ext_source, r.ext_id, r.variant,
      r.paid AS purchase_price, r.last_price, r.points, r.entries, r.last_on, r.prev_price, r.prev_on,
      m.color_identity, m.type_line, m.mana_cost, m.cmc, m.oracle_id, m.set_code, m.rarity,
      c.play_rate AS cedh_play_rate, (c.name IS NOT NULL) AS cedh_synced
    FROM (
      SELECT *, SUM(quantity) AS qty, COUNT(*) AS entries,
        -- Cost basis only when EVERY copy in the stack has one. SUM() skips
        -- NULLs, so a stack where two of four copies recorded a price would
        -- otherwise report half the money spent and an invented gain.
        CASE WHEN COUNT(purchase_price) = COUNT(*) THEN SUM(purchase_price) END AS paid,
        -- The lone min/max aggregate: SQLite then resolves every bare column
        -- above to THAT row, so the id, name and set shown belong together
        -- instead of being picked independently.
        MIN(id) AS keep_id
      FROM rows
      GROUP BY ext_id, variant
    ) r
    LEFT JOIN mtg_card_meta m ON m.ext_id = r.ext_id
    LEFT JOIN mtg_cedh_stats c ON c.name = m.name
    -- Same ordering rule as the unstacked list: holding value, not unit price.
    ORDER BY (COALESCE(r.last_price, 0) * r.qty) DESC, r.name
  `).all() as unknown as MtgOwnedRow[]
}

/**
 * Add a batch of cards to the collection (a pasted or opened list). Copies of
 * a printing and finish already held are added to that row rather than
 * starting a second one. One transaction: a list goes in whole or not at all.
 */
export function addMtgOwnedCards(cards: {
  name: string
  maker: string
  quantity: number
  ext_id: string
  variant: string
}[]): { created: number; merged: number } {
  const find = db.prepare('SELECT id FROM vault_items WHERE ext_id = ? AND variant = ?')
  const bump = db.prepare('UPDATE vault_items SET quantity = quantity + ?, updated_at = ? WHERE id = ?')
  const insert = db.prepare(`INSERT INTO vault_items (id, name, maker, quantity, ext_id, variant, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  let created = 0
  let merged = 0
  db.exec('BEGIN')
  try {
    for (const c of cards) {
      const hit = find.get(c.ext_id, c.variant) as { id: string } | undefined
      if (hit) {
        bump.run(c.quantity, now(), hit.id)
        merged++
      } else {
        insert.run(randomUUID(), c.name, c.maker, c.quantity, c.ext_id, c.variant, now(), now())
        created++
      }
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  return { created, merged }
}

/** Set how many copies of a printing you own; 0 takes it out of the library. */
export function setMtgOwnedQuantity(extId: string, variant: string, quantity: number): void {
  if (quantity <= 0) db.prepare('DELETE FROM vault_items WHERE ext_id = ? AND variant = ?').run(extId, variant)
  else db.prepare('UPDATE vault_items SET quantity = ?, updated_at = ? WHERE ext_id = ? AND variant = ?').run(quantity, now(), extId, variant)
}


export function upsertMtgSealed(p: Omit<MtgSealed, 'synced_at'>): void {
  db.prepare(`INSERT INTO mtg_sealed (uuid, name, set_code, category, subtype, release_date, tcgplayer_product_id, card_kingdom_id, synced_at)
    VALUES (@uuid, @name, @set_code, @category, @subtype, @release_date, @tcgplayer_product_id, @card_kingdom_id, @synced_at)
    ON CONFLICT(uuid) DO UPDATE SET
      name = excluded.name, set_code = excluded.set_code, category = excluded.category,
      subtype = excluded.subtype, release_date = excluded.release_date,
      tcgplayer_product_id = excluded.tcgplayer_product_id, card_kingdom_id = excluded.card_kingdom_id,
      synced_at = excluded.synced_at`).run(params({ ...p, synced_at: now() }))
}

/**
 * Whether a set's sealed catalogue has been pulled at least once — or, with
 * maxAgeMs, pulled recently enough. Ongoing sets (SLD gains drops every month)
 * need the age check; a one-shot pull leaves them frozen at first search.
 */
export function mtgSealedSetSynced(setCode: string, maxAgeMs?: number): boolean {
  const r = db.prepare('SELECT COUNT(*) c, MAX(synced_at) last FROM mtg_sealed WHERE set_code = ?').get(setCode) as unknown as {
    c: number
    last: number | null
  }
  if (r.c === 0) return false
  return maxAgeMs == null || (r.last ?? 0) >= Date.now() - maxAgeMs
}

export function listSealedForSet(setCode: string): MtgSealed[] {
  return db.prepare(`SELECT * FROM mtg_sealed
    WHERE set_code = ? AND tcgplayer_product_id IS NOT NULL AND tcgplayer_product_id != ''
    ORDER BY name`).all(setCode.toLowerCase()) as unknown as MtgSealed[]
}

// ---------------------------------------------------------------- mtg decks

export interface MtgDeck {
  id: string
  name: string
  kind: 'custom' | 'precon' | 'cedh' | 'edhrec'
  color_identity: string
  source_ref: string | null
  source_url: string | null
  notes: string | null
  /** Precons: the list as it came in the box (JSON MtgDeckBaseCard[]). Read it with mtgDeckBaseList(). */
  base_list?: string | null
  created_at: number
  updated_at: number
}

export interface MtgDeckBaseCard { name: string; ext_id: string | null; quantity: number; board: 'commander' | 'main' }

/** A precon's original list, or null when it was never recorded. */
export function mtgDeckBaseList(d: Pick<MtgDeck, 'base_list'>): MtgDeckBaseCard[] | null {
  if (!d.base_list) return null
  try {
    const raw = JSON.parse(d.base_list) as unknown
    return Array.isArray(raw) ? (raw as MtgDeckBaseCard[]) : null
  } catch {
    return null
  }
}

export function setMtgDeckBaseList(id: string, cards: DeckCardInput[]): void {
  db.prepare('UPDATE mtg_decks SET base_list = ? WHERE id = ?').run(JSON.stringify(baseListOf(cards)), id)
}

function baseListOf(cards: DeckCardInput[]): MtgDeckBaseCard[] {
  return cards
    .filter((c) => c.name && (c.quantity ?? 1) > 0)
    .map((c) => ({ name: c.name, ext_id: c.ext_id ?? null, quantity: Math.round(c.quantity ?? 1), board: c.board === 'commander' ? 'commander' : 'main' }))
}

export interface MtgDeckCard {
  deck_id: string
  name: string
  name_key: string
  ext_id: string | null
  quantity: number
  board: 'commander' | 'main'
  /** JSON [{ext_id, qty}] — read it with deckCardSplit(). */
  printings?: string | null
}

/**
 * How a deck row's copies are split across printings ("10 of these Forests,
 * 6 of those"). Never adds up to more than the row's quantity; copies it
 * leaves over are "any copy". Empty for a row with no split.
 */
export function deckCardSplit(c: Pick<MtgDeckCard, 'printings' | 'quantity'>): Array<{ ext_id: string; qty: number }> {
  if (!c.printings) return []
  let raw: unknown
  try { raw = JSON.parse(c.printings) } catch { return [] }
  if (!Array.isArray(raw)) return []
  const out: Array<{ ext_id: string; qty: number }> = []
  let room = c.quantity
  for (const p of raw as Array<{ ext_id?: unknown; qty?: unknown }>) {
    const id = typeof p?.ext_id === 'string' ? p.ext_id : ''
    const n = Math.min(room, Math.max(0, Math.round(Number(p?.qty) || 0)))
    if (!id || n <= 0) continue
    out.push({ ext_id: id, qty: n })
    room -= n
  }
  return out
}

/** Save a row's split across printings. The printing with the most copies becomes the row's picture. */
export function setMtgDeckCardPrintings(deckId: string, name: string, board: 'commander' | 'main', split: Array<{ ext_id: string; qty: number }>): void {
  const merged = new Map<string, number>()
  for (const p of split) {
    const n = Math.max(0, Math.round(Number(p.qty) || 0))
    if (p.ext_id && n > 0) merged.set(p.ext_id, (merged.get(p.ext_id) ?? 0) + n)
  }
  const clean = [...merged].map(([ext_id, qty]) => ({ ext_id, qty }))
  const main = [...clean].sort((a, b) => b.qty - a.qty)[0]?.ext_id ?? null
  db.prepare(`UPDATE mtg_deck_cards SET printings = ?, ext_id = COALESCE(?, ext_id)
    WHERE deck_id = ? AND name_key = ? AND board = ?`).run(clean.length ? JSON.stringify(clean) : null, main, deckId, cardNameKey(name), board)
  touchMtgDeck(deckId)
}

type DeckCardInput = { name: string; ext_id?: string | null; quantity?: number; board?: 'commander' | 'main' }

export function listMtgDecks(): MtgDeck[] {
  return db.prepare('SELECT * FROM mtg_decks ORDER BY updated_at DESC').all() as unknown as MtgDeck[]
}

export function getMtgDeck(id: string): MtgDeck | undefined {
  return db.prepare('SELECT * FROM mtg_decks WHERE id = ?').get(id) as MtgDeck | undefined
}

export function findMtgDeckBySource(sourceRef: string): MtgDeck | undefined {
  return db.prepare('SELECT * FROM mtg_decks WHERE source_ref = ? LIMIT 1').get(sourceRef) as MtgDeck | undefined
}

export function listMtgDeckCards(deckId?: string): MtgDeckCard[] {
  return (deckId
    ? db.prepare("SELECT * FROM mtg_deck_cards WHERE deck_id = ? ORDER BY board = 'main', name").all(deckId)
    : db.prepare('SELECT * FROM mtg_deck_cards').all()) as unknown as MtgDeckCard[]
}

/**
 * Create a deck with its whole list in one transaction. Duplicate names on
 * the same board merge into one row with the counts added, since imports
 * routinely list a card once per printing.
 */
export function createMtgDeck(
  d: { name: string; kind?: MtgDeck['kind']; color_identity?: string; source_ref?: string | null; source_url?: string | null; notes?: string | null },
  cards: DeckCardInput[] = []
): MtgDeck {
  const row: MtgDeck = {
    id: randomUUID(),
    name: d.name.trim() || 'Untitled deck',
    kind: d.kind ?? 'custom',
    color_identity: d.color_identity ?? '',
    source_ref: d.source_ref ?? null,
    source_url: d.source_url ?? null,
    notes: d.notes ?? null,
    base_list: d.kind === 'precon' ? JSON.stringify(baseListOf(cards)) : null,
    created_at: now(),
    updated_at: now()
  }
  db.exec('BEGIN')
  try {
    db.prepare(`INSERT INTO mtg_decks (id, name, kind, color_identity, source_ref, source_url, notes, base_list, created_at, updated_at)
      VALUES (@id, @name, @kind, @color_identity, @source_ref, @source_url, @notes, @base_list, @created_at, @updated_at)`).run(params(row))
    for (const c of cards) upsertDeckCardRow(row.id, c, true)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  return row
}

/** `add` sums onto an existing row (imports); otherwise the count is set, and 0 removes. */
function upsertDeckCardRow(deckId: string, c: DeckCardInput, add: boolean): void {
  const key = cardNameKey(c.name)
  if (!key) return
  const qty = Math.max(0, Math.round(Number(c.quantity ?? 1)) || 0)
  const board = c.board === 'commander' ? 'commander' : 'main'
  if (!add && qty === 0) {
    db.prepare('DELETE FROM mtg_deck_cards WHERE deck_id = ? AND name_key = ? AND board = ?').run(deckId, key, board)
    return
  }
  const merge = add ? 'mtg_deck_cards.quantity + excluded.quantity' : 'excluded.quantity'
  db.prepare(`INSERT INTO mtg_deck_cards (deck_id, name, name_key, ext_id, quantity, board)
    VALUES (@deck_id, @name, @name_key, @ext_id, @quantity, @board)
    ON CONFLICT(deck_id, name_key, board) DO UPDATE SET
      quantity = ${merge},
      ext_id = COALESCE(excluded.ext_id, mtg_deck_cards.ext_id)`).run(
    params({ deck_id: deckId, name: c.name.trim(), name_key: key, ext_id: c.ext_id ?? null, quantity: Math.max(1, qty), board })
  )
}

/** Set one card's count on a board (0 removes it). */
export function setMtgDeckCard(deckId: string, c: DeckCardInput & { quantity: number }): void {
  upsertDeckCardRow(deckId, c, false)
  touchMtgDeck(deckId)
}

/** Move a card between the command zone and the 99. */
export function moveMtgDeckCard(deckId: string, name: string, to: 'commander' | 'main'): void {
  const key = cardNameKey(name)
  const from = to === 'commander' ? 'main' : 'commander'
  const row = db.prepare('SELECT * FROM mtg_deck_cards WHERE deck_id = ? AND name_key = ? AND board = ?')
    .get(deckId, key, from) as MtgDeckCard | undefined
  if (!row) return
  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM mtg_deck_cards WHERE deck_id = ? AND name_key = ? AND board = ?').run(deckId, key, from)
    upsertDeckCardRow(deckId, { name: row.name, ext_id: row.ext_id, quantity: 1, board: to }, false)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  touchMtgDeck(deckId)
}

export function updateMtgDeck(id: string, patch: Partial<Pick<MtgDeck, 'name' | 'notes' | 'color_identity' | 'kind'>>): void {
  const sets: string[] = []
  const p: Record<string, unknown> = { id }
  for (const k of ['name', 'notes', 'color_identity', 'kind'] as const) {
    if (patch[k] === undefined) continue
    sets.push(`${k} = @${k}`)
    p[k] = patch[k]
  }
  if (!sets.length) return
  sets.push('updated_at = @updated_at')
  p.updated_at = now()
  db.prepare(`UPDATE mtg_decks SET ${sets.join(', ')} WHERE id = @id`).run(params(p))
}

function touchMtgDeck(id: string): void {
  db.prepare('UPDATE mtg_decks SET updated_at = ? WHERE id = ?').run(now(), id)
}

export function deleteMtgDeck(id: string): void {
  // Cards go with it via ON DELETE CASCADE.
  db.prepare('DELETE FROM mtg_decks WHERE id = ?').run(id)
}

/**
 * Every owned single, one row per vault row, with the facts a deck view needs.
 * The name comes from the metadata cache when synced (Scryfall's spelling,
 * which decklists use) and from the vault row otherwise.
 */
export interface MtgOwnedCardFact {
  vault_id: string
  name: string
  ext_id: string | null
  ext_source: string | null
  quantity: number
  variant: string | null
  type_line: string | null
  mana_cost: string | null
  cmc: number | null
  color_identity: string | null
  last_price: number | null
  set_code: string | null
  set_name: string | null
  collector_number: string | null
}

export function listMtgOwnedCardFacts(): MtgOwnedCardFact[] {
  return db.prepare(`
    SELECT v.id AS vault_id, COALESCE(m.name, v.name) AS name, v.ext_id, v.ext_source, v.quantity, v.variant,
      m.type_line, m.mana_cost, m.cmc, m.color_identity, m.set_code, m.set_name, m.collector_number,
      (SELECT p.price FROM mtg_prices p
        WHERE p.ext_id = v.ext_id AND p.variant = v.variant
        ORDER BY p.observed_on DESC LIMIT 1) AS last_price
    FROM vault_items v
    LEFT JOIN mtg_card_meta m ON m.ext_id = v.ext_id
    WHERE v.category = 'mtg_card'
  `).all() as unknown as MtgOwnedCardFact[]
}

export interface MtgCardInfo {
  name_key: string
  name: string
  ext_id: string | null
  type_line: string | null
  mana_cost: string | null
  cmc: number | null
  color_identity: string
  price: number | null
  source: string
  synced_at: number
}

export function getMtgCardInfo(keys: string[]): Map<string, MtgCardInfo> {
  const out = new Map<string, MtgCardInfo>()
  const stmt = db.prepare('SELECT * FROM mtg_card_info WHERE name_key = ?')
  for (const k of new Set(keys)) {
    const r = stmt.get(k) as MtgCardInfo | undefined
    if (r) out.set(k, r)
  }
  return out
}

export function upsertMtgCardInfo(rows: Array<Omit<MtgCardInfo, 'synced_at' | 'name_key'>>): void {
  if (!rows.length) return
  const at = now()
  const ins = db.prepare(`INSERT INTO mtg_card_info (name_key, name, ext_id, type_line, mana_cost, cmc, color_identity, price, source, synced_at)
    VALUES (@name_key, @name, @ext_id, @type_line, @mana_cost, @cmc, @color_identity, @price, @source, @synced_at)
    ON CONFLICT(name_key) DO UPDATE SET name = excluded.name, ext_id = COALESCE(excluded.ext_id, mtg_card_info.ext_id),
      type_line = excluded.type_line, mana_cost = excluded.mana_cost, cmc = excluded.cmc,
      color_identity = excluded.color_identity, price = COALESCE(excluded.price, mtg_card_info.price),
      source = excluded.source, synced_at = excluded.synced_at`)
  db.exec('BEGIN')
  try {
    for (const r of rows) {
      const key = cardNameKey(r.name)
      if (key) ins.run(params({ ...r, name_key: key, synced_at: at }))
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export interface MtgCedhListRow {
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
  /** JSON CedhCard[], commanders included. */
  cards: string
  synced_at: number
}

export function replaceMtgCedhLists(rows: Array<Omit<MtgCedhListRow, 'synced_at'>>): void {
  const at = now()
  const ins = db.prepare(`INSERT INTO mtg_cedh_lists (entry_id, commander, color_identity, standing, player, tournament,
      tournament_size, tournament_date, decklist_url, deck_price, cards, synced_at)
    VALUES (@entry_id, @commander, @color_identity, @standing, @player, @tournament, @tournament_size,
      @tournament_date, @decklist_url, @deck_price, @cards, @synced_at)`)
  db.exec('BEGIN')
  try {
    db.exec('DELETE FROM mtg_cedh_lists')
    for (const r of rows) ins.run(params({ ...r, synced_at: at }))
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function listMtgCedhLists(): MtgCedhListRow[] {
  return db.prepare('SELECT * FROM mtg_cedh_lists').all() as unknown as MtgCedhListRow[]
}

export function getMtgEdhrecPage(slug: string): { data: string; fetched_at: number } | undefined {
  return db.prepare('SELECT data, fetched_at FROM mtg_edhrec_pages WHERE slug = ?').get(slug) as
    | { data: string; fetched_at: number }
    | undefined
}

export function putMtgEdhrecPage(slug: string, data: string): void {
  db.prepare(`INSERT INTO mtg_edhrec_pages (slug, data, fetched_at) VALUES (?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at`).run(slug, data, now())
}

export function getMtgCedhList(entryId: string): MtgCedhListRow | undefined {
  return db.prepare('SELECT * FROM mtg_cedh_lists WHERE entry_id = ?').get(entryId) as MtgCedhListRow | undefined
}

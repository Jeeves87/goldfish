/**
 * Reading a pasted or opened card list into "this many of this card".
 *
 * Two shapes cover what card sites hand out:
 *  - text, one card a line: "4 Forest", "1x Sol Ring", and the fuller
 *    "1 Arcane Signet (CMM) 367 *F*" that Moxfield / Archidekt / Arena write,
 *    which names the printing and the finish;
 *  - CSV with a header row (Moxfield, ManaBox, Deckbox, TCGplayer, Archidekt,
 *    Dragon Shield): the columns are found by name, in any order.
 *
 * No lookups here — this only says what each line asks for.
 */

export interface ListLine {
  quantity: number
  name: string
  /** Set code as written, lowercase. */
  set: string | null
  collectorNumber: string | null
  /** Finish the line names; null when it says nothing (a plain copy). */
  variant: 'foil' | 'etched' | null
  scryfallId: string | null
  /** The line as written, for reporting what could not be matched. */
  raw: string
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SECTION = /^(commanders?|deck|main(board)?|sideboard|maybeboard|considering|companion|tokens?|lands?|creatures?|artifacts?|enchantments?|instants?|sorcer(y|ies)|planeswalkers?|battles?)\s*:?\s*(\(\d+\))?$/i

/** One CSV record; handles quoted fields with commas and doubled quotes. */
function splitCsv(line: string, sep: string): string[] {
  const out: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++ }
      else if (ch === '"') quoted = false
      else cur += ch
    } else if (ch === '"') quoted = true
    else if (ch === sep) { out.push(cur); cur = '' }
    else cur += ch
  }
  out.push(cur)
  return out.map((s) => s.trim())
}

const COLS: Array<[keyof Cols, RegExp]> = [
  ['qty', /^(count|quantity|qty|amount|total quantity|trade quantity|add to quantity)$/],
  ['name', /^(name|card name|card|product name)$/],
  ['setCode', /^(set code|edition code|set|edition|expansion code)$/],
  ['cn', /^(collector number|card number|collector #|number)$/],
  ['foil', /^(foil|finish|printing|is foil)$/],
  ['sfid', /^(scryfall id|scryfall_id|scryfallid)$/]
]
interface Cols { qty: number; name: number; setCode: number; cn: number; foil: number; sfid: number }

function header(fields: string[]): Cols | null {
  const cols: Cols = { qty: -1, name: -1, setCode: -1, cn: -1, foil: -1, sfid: -1 }
  fields.forEach((f, i) => {
    const h = f.toLowerCase().replace(/[_-]+/g, ' ').trim()
    for (const [key, re] of COLS) if (cols[key] < 0 && re.test(h)) { cols[key] = i; break }
  })
  return cols.name >= 0 || cols.sfid >= 0 ? cols : null
}

const finishOf = (s: string): 'foil' | 'etched' | null => {
  const v = s.toLowerCase()
  if (!v || v === 'normal' || v === 'nonfoil' || v === 'non-foil' || v === 'false' || v === '0' || v === 'no') return null
  return v.includes('etched') ? 'etched' : 'foil'
}

function parseCsv(lines: string[], sep: string, cols: Cols): ListLine[] {
  const out: ListLine[] = []
  for (const raw of lines) {
    const f = splitCsv(raw, sep)
    const name = cols.name >= 0 ? f[cols.name] ?? '' : ''
    const id = cols.sfid >= 0 ? f[cols.sfid] ?? '' : ''
    if (!name && !UUID.test(id)) continue
    const set = cols.setCode >= 0 ? f[cols.setCode] ?? '' : ''
    out.push({
      quantity: Math.max(1, Math.round(Number(cols.qty >= 0 ? f[cols.qty] : 1)) || 1),
      name,
      // "Edition" is a code on some sites and the full set name on others; only a code is usable.
      set: /^[A-Za-z0-9]{2,6}$/.test(set) ? set.toLowerCase() : null,
      collectorNumber: (cols.cn >= 0 ? f[cols.cn] : '') || null,
      variant: cols.foil >= 0 ? finishOf(f[cols.foil] ?? '') : null,
      scryfallId: UUID.test(id) ? id.toLowerCase() : null,
      raw
    })
  }
  return out
}

function parseText(lines: string[]): ListLine[] {
  const out: ListLine[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith('//') || line.startsWith('#') || SECTION.test(line)) continue
    const m = /^(\d+)\s*x?\s+(.+)$/i.exec(line)
    let rest = (m ? m[2] : line).trim()
    const variant = /\*E\*|\(etched\)/i.test(rest) ? 'etched' : /\*F\*|\(foil\)|\bfoil$/i.test(rest) ? 'foil' : null
    rest = rest
      .replace(/\s*\[[^\]]*\]/g, '')      // [Commander{top}] categories
      .replace(/\s*\^[^^]*\^/g, '')       // Archidekt ^tags^
      .replace(/\s*\*[A-Z]+\*/g, '')      // *F* *E* *CMDR*
      .replace(/\s*\((foil|etched)\)/gi, '')
      .trim()
    // "(SET) 123" — the printing. A bare "(SET)" names the set alone.
    const p = /\s+\(([A-Za-z0-9]{2,6})\)(?:\s+([\w★†-]+))?\s*$/.exec(rest)
    if (p) rest = rest.slice(0, p.index).trim()
    if (!rest) continue
    out.push({
      quantity: m ? Math.max(1, Number(m[1])) : 1,
      name: rest,
      set: p ? p[1].toLowerCase() : null,
      collectorNumber: p?.[2] ?? null,
      variant,
      scryfallId: null,
      raw: line
    })
  }
  return out
}

export function parseCardList(text: string): ListLine[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim())
  if (!lines.length) return []
  const first = lines[0]
  // A header row has no leading count and names a card-name (or Scryfall id) column.
  if (!/^\s*\d/.test(first)) {
    for (const sep of [',', '\t', ';']) {
      if (!first.includes(sep)) continue
      const cols = header(splitCsv(first, sep))
      if (cols) return parseCsv(lines.slice(1), sep, cols)
    }
  }
  return parseText(lines)
}

/**
 * "Add a list" — paste or open a card list and put the lot in the library.
 *
 * Two steps on purpose: the list is checked against Scryfall first and shown
 * back (what matched, which printing, what didn't), and nothing is added
 * until that is confirmed. A few hundred cards landing in the collection
 * from a mis-pasted file is not something to find out about afterwards.
 */
import { useRef,useState } from 'react'
import { FileUp,Loader2,X } from 'lucide-react'
import type { MtgCollectionPreview } from '../../types'

const money = (n: number | null): string => (n == null ? '—' : `$${n.toFixed(2)}`)
const FINISH: Record<string, string> = { nonfoil: '', foil: 'Foil', etched: 'Etched' }

export default function AddCollection({ onClose, onAdded }: {
  onClose: () => void
  onAdded: (message: string) => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<MtgCollectionPreview | null>(null)
  const [busy, setBusy] = useState<'check' | 'add' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const file = useRef<HTMLInputElement>(null)

  const check = async (): Promise<void> => {
    if (!text.trim() || busy) return
    setBusy('check')
    setProblem(null)
    try {
      const r = await window.atlis.mtg.collectionPreview(text)
      if (!r.lines) setProblem('No card lines found. Put one card per line, like “4 Forest”, or open a CSV with a Name column.')
      else setPreview(r)
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  const add = async (): Promise<void> => {
    if (!preview?.rows.length || busy) return
    setBusy('add')
    setProblem(null)
    try {
      const r = await window.atlis.mtg.collectionAdd(preview.rows)
      onAdded(
        `Added ${r.cards} card${r.cards === 1 ? '' : 's'} to your library (${r.created} new printing${r.created === 1 ? '' : 's'}` +
        (r.merged ? `, ${r.merged} added to copies you already had` : '') + ').' +
        (preview.notFound.length ? ` ${preview.notFound.length} line${preview.notFound.length === 1 ? ' was' : 's were'} not matched and skipped.` : '')
      )
      onClose()
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e))
      setBusy(null)
    }
  }

  const open = async (f: File | undefined): Promise<void> => {
    if (!f) return
    setText(await f.text())
    setPreview(null)
    setProblem(null)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={onClose}>
      <div className="flex max-h-full w-full max-w-2xl flex-col rounded-lg border border-white/10 bg-[#17171d] shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <h2 className="text-sm font-medium">Add a list</h2>
          <button onClick={onClose} className="rounded p-1 text-white/40 hover:bg-white/10 hover:text-white/80"><X className="h-4 w-4" /></button>
        </div>

        {!preview ? (
          <div className="space-y-3 overflow-y-auto p-4">
            <p className="text-xs leading-relaxed text-white/50">
              Paste a card list, one card per line, or open a file. Plain lists (“4 Forest”) work, and so do the fuller lines
              card sites export (“1 Arcane Signet (CMM) 367 *F*”), which pick the exact printing and the foil. CSV exports
              from Moxfield, ManaBox, Archidekt, Deckbox and TCGplayer are read by their column names.
            </p>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              spellCheck={false}
              placeholder={'10 Forest (P02) 163\n1 Sol Ring\n1 Arcane Signet (CMM) 367 *F*'}
              className="h-64 w-full resize-y rounded-md border border-white/10 bg-black/30 p-2 font-mono text-xs text-white/85 placeholder:text-white/20 focus:border-violet-400/50 focus:outline-none"
            />
            {problem && <p className="text-xs text-red-200">{problem}</p>}
            <div className="flex items-center gap-2">
              <input ref={file} type="file" accept=".csv,.txt,.tsv,.dek,.dec,text/plain,text/csv" className="hidden"
                onChange={(e) => { void open(e.target.files?.[0]); e.target.value = '' }} />
              <button onClick={() => file.current?.click()}
                className="flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-xs text-white/60 hover:bg-white/10">
                <FileUp className="h-3.5 w-3.5" /> Open file…
              </button>
              <span className="text-[11px] text-white/30">A line with no set uses a standard printing of the card.</span>
              <button onClick={() => void check()} disabled={!text.trim() || !!busy}
                className="ml-auto flex items-center gap-1.5 rounded-md border border-violet-400/40 bg-violet-500/20 px-3 py-1.5 text-xs text-violet-100 hover:bg-violet-500/30 disabled:opacity-40">
                {busy === 'check' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {busy === 'check' ? 'Checking…' : 'Check list'}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-col gap-3 p-4">
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-white/60">
              <span><span className="text-sm text-white/90">{preview.cards}</span> card{preview.cards === 1 ? '' : 's'}</span>
              <span>{preview.rows.length} printing{preview.rows.length === 1 ? '' : 's'}</span>
              <span>{money(preview.value)} at Scryfall’s price today</span>
              {preview.guessed > 0 && (
                <span className="text-amber-200/80" title="These lines named no printing, or one Scryfall doesn’t have, so a standard printing was used.">
                  {preview.guessed} without an exact printing
                </span>
              )}
            </div>
            {preview.notFound.length > 0 && (
              <div className="rounded-md border border-red-400/20 bg-red-500/10 p-2 text-[11px] text-red-100/90">
                <div className="mb-1 font-medium">{preview.notFound.length} line{preview.notFound.length === 1 ? '' : 's'} not matched — {preview.notFound.length === 1 ? 'it' : 'they'} will be skipped:</div>
                <div className="max-h-24 overflow-y-auto font-mono text-red-100/70">
                  {preview.notFound.map((l, i) => <div key={i} className="truncate">{l}</div>)}
                </div>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-white/10">
              <table className="w-full text-xs">
                <tbody className="divide-y divide-white/5">
                  {preview.rows.map((r) => (
                    <tr key={`${r.ext_id}:${r.variant}`}>
                      <td className="w-10 px-2 py-1 text-right tabular-nums text-white/50">{r.quantity}</td>
                      <td className="max-w-0 truncate px-2 py-1 text-white/85">{r.name}</td>
                      <td className="whitespace-nowrap px-2 py-1 uppercase text-white/40" title={r.set_name}>
                        {r.set_code} #{r.collector_number}{r.guessed ? ' ?' : ''}
                      </td>
                      <td className="w-14 px-2 py-1 text-violet-200/80">{FINISH[r.variant] ?? r.variant}</td>
                      <td className="w-16 px-2 py-1 text-right tabular-nums text-white/50">{money(r.price)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {problem && <p className="text-xs text-red-200">{problem}</p>}
            <div className="flex items-center gap-2">
              <button onClick={() => { setPreview(null); setProblem(null) }} disabled={!!busy}
                className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-white/60 hover:bg-white/10 disabled:opacity-40">Back</button>
              <button onClick={() => void add()} disabled={!preview.rows.length || !!busy}
                className="ml-auto flex items-center gap-1.5 rounded-md border border-violet-400/40 bg-violet-500/20 px-3 py-1.5 text-xs text-violet-100 hover:bg-violet-500/30 disabled:opacity-40">
                {busy === 'add' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Add {preview.cards} card{preview.cards === 1 ? '' : 's'} to your library
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

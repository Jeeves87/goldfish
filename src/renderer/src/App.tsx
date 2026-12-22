import { useCallback,useEffect,useRef,useState } from 'react'
import { Fish,Layers,Library,Settings2,Swords,Trophy,X } from 'lucide-react'
import LibraryView from './components/LibraryView'
import SetupTab from './components/SetupTab'
import DecksTab from './components/mtg/DecksTab'
import PlayTab from './components/mtg/PlayTab'
import CareerTab from './components/mtg/career/CareerTab'

type Tab = 'library' | 'decks' | 'play' | 'career' | 'setup'
const TABS = [
  ['library', 'Library', Library], ['decks', 'Decks', Layers], ['play', 'Play', Swords],
  ['career', 'Career', Trophy], ['setup', 'Setup', Settings2]
] as const

/** Electron wraps errors from the main process; show only the message inside. */
const plain = (s: string): string => s.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

export default function App(): React.JSX.Element {
  const [tab, setTab] = useState<Tab | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // A new install starts on Setup, since nothing can be played before that.
  useEffect(() => {
    void window.atlis.mtg.gameReadiness().then((r) => setTab(r.ok ? 'decks' : 'setup')).catch(() => setTab('setup'))
  }, [])

  const say = useCallback((s: string | null) => {
    if (timer.current) clearTimeout(timer.current)
    setStatus(s ? plain(s) : null)
    if (s) timer.current = setTimeout(() => setStatus(null), 12_000)
  }, [])
  const goSetup = useCallback(() => setTab('setup'), [])

  return (
    <div className="flex h-full flex-col">
      {/* 40px tall: main/index.ts sizes the window buttons to match. */}
      <header className="titlebar-drag flex h-10 shrink-0 items-center gap-1 border-b border-white/10 pl-3 pr-36">
        <span className="mr-3 flex items-center gap-1.5 text-sm font-semibold text-white/80"><Fish className="h-4 w-4 text-amber-400" /> Goldfish</span>
        {TABS.map(([id, label, Icon]) => (
          <button key={id} onClick={() => setTab(id)} aria-current={tab === id ? 'page' : undefined}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium ${tab === id ? 'bg-violet-500/20 text-violet-200' : 'text-white/50 hover:bg-white/5 hover:text-white/85'}`}>
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto p-5">
        {tab === 'library' && <LibraryView onStatus={say} />}
        {tab === 'decks' && <DecksTab onStatus={say} />}
        {tab === 'play' && <PlayTab onStatus={say} onSetup={goSetup} />}
        {tab === 'career' && <CareerTab onStatus={say} />}
        {tab === 'setup' && <SetupTab onStatus={say} onPlay={() => setTab('play')} />}
      </main>
      {status && (
        <div role="status" className="fixed bottom-4 left-1/2 z-[60] flex max-w-2xl -translate-x-1/2 items-start gap-3 rounded-md border border-white/15 bg-[#1b1b24] px-4 py-2 text-[13px] text-white/85 shadow-2xl">
          <span className="min-w-0 break-words">{status}</span>
          <button onClick={() => say(null)} aria-label="Dismiss" className="text-white/40 hover:text-white/80"><X className="mt-0.5 h-3.5 w-3.5" /></button>
        </div>
      )}
    </div>
  )
}

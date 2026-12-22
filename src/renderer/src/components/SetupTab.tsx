/**
 * Setup: one button that installs Forge and Java (main/engine.ts), plus the
 * manual way for other systems and for a Forge you already have.
 */
import { useCallback,useEffect,useState } from 'react'
import { Check,Download,FolderOpen,Loader2,RefreshCw,Swords,X } from 'lucide-react'
import type { EngineProgress,ForgeStatus } from '../types'

const JAVA_URL = 'https://adoptium.net/temurin/releases/?version=21'
const FORGE_URL = 'https://github.com/Card-Forge/forge/releases/tag/forge-'

const btn = 'inline-flex items-center gap-1.5 rounded-md border border-white/10 px-3 py-1.5 text-xs text-white/70 hover:bg-white/10 disabled:opacity-50'
const primary = 'inline-flex items-center gap-2 rounded-md border border-violet-400/40 bg-violet-500/25 px-4 py-2 text-sm text-violet-100 hover:bg-violet-500/35 disabled:opacity-50'

export default function SetupTab({ onStatus, onPlay }: { onStatus: (s: string | null) => void; onPlay: () => void }): React.JSX.Element {
  const [st, setSt] = useState<ForgeStatus | null>(null)
  const [ready, setReady] = useState<{ ok: boolean; problems: string[] } | null>(null)
  const [prog, setProg] = useState<EngineProgress | null>(null)
  const [checking, setChecking] = useState(false)

  const load = useCallback(async () => {
    setChecking(true)
    try {
      const [s, r] = await Promise.all([window.atlis.mtg.forgeStatus(), window.atlis.mtg.gameReadiness()])
      setSt(s)
      setReady(r)
    } finally {
      setChecking(false)
    }
  }, [])
  useEffect(() => {
    void load()
    void window.atlis.engine.progress().then(setProg)
    return window.atlis.engine.onProgress((p) => {
      setProg(p)
      if (p.phase === 'done') void load()
    })
  }, [load])

  if (!st || !ready) return <div className="flex items-center gap-2 text-sm text-white/50"><Loader2 className="h-4 w-4 animate-spin" /> Checking for Forge and Java…</div>

  const javaOk = st.javaMajor != null && st.javaMajor >= 17
  const forgeOk = !!st.installDir && st.forgeVersion === st.wantedVersion
  const running = prog?.phase === 'download' || prog?.phase === 'unpack'
  // Setup can only fix a missing engine, not a broken copy of this app.
  const canFix = st.canInstall && (!javaOk || !forgeOk)

  const chooseFolder = async (): Promise<void> => {
    const r = await window.atlis.mtg.forgeChooseDir()
    if (r.message) onStatus(r.message)
    void load()
  }

  return (
    <section className="max-w-2xl space-y-4">
      <div>
        <h1 className="text-lg font-medium">{ready.ok ? 'Ready to play' : 'Set up the rules engine'}</h1>
        <p className="mt-1 text-[13px] leading-relaxed text-white/55">
          Games run on Forge, a free open-source Magic engine that enforces the full rules and plays the opponents.
          Goldfish puts its own table on top. Forge runs on Java.
        </p>
      </div>

      <div className="divide-y divide-white/5 rounded-md border border-white/10 bg-white/[0.03]">
        <Row ok={javaOk} name="Java" detail={st.javaVersion ? `Version ${st.javaVersion}${javaOk ? '' : ', which is too old'}` : 'Not found'} />
        <Row ok={forgeOk} name="Forge" detail={!st.installDir ? 'Not found' : forgeOk ? `Version ${st.forgeVersion} in ${st.installDir}` : `Version ${st.forgeVersion ?? 'unknown'} found, but ${st.wantedVersion} is needed`} />
      </div>

      {ready.ok && <button className={primary} onClick={onPlay}><Swords className="h-4 w-4" /> Play a game</button>}

      {!ready.ok && !canFix && (
        <ul className="list-disc space-y-1 pl-5 text-[13px] text-amber-100/80">{ready.problems.map((p) => <li key={p}>{p}</li>)}</ul>
      )}

      {canFix && !running && (
        <div>
          <button className={primary} onClick={() => { setProg(null); void window.atlis.engine.install().catch(() => undefined) }}>
            <Download className="h-4 w-4" /> Install {[!javaOk && 'Java', !forgeOk && 'Forge'].filter(Boolean).join(' and ')}
          </button>
          <p className="mt-2 text-[12px] text-white/40">
            Downloads about {(!forgeOk ? 300 : 0) + (!javaOk ? 50 : 0)} MB from the projects’ own GitHub releases into Goldfish’s data folder. No admin
            rights needed, and nothing else on this computer changes.
          </p>
        </div>
      )}

      {running && prog && (
        <div className="space-y-2 rounded-md border border-violet-400/30 bg-violet-500/[0.06] p-3">
          <div className="flex items-center gap-2 text-[13px]">
            <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
            <span className="flex-1">{prog.message}{prog.fraction != null ? ` — ${Math.round(prog.fraction * 100)}%` : ''}</span>
            <button className={btn} onClick={() => void window.atlis.engine.cancel()}><X className="h-3.5 w-3.5" /> Cancel</button>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <div className={`h-full rounded-full bg-violet-400 ${prog.fraction == null ? 'animate-pulse' : ''}`} style={{ width: `${(prog.fraction ?? 1) * 100}%` }} />
          </div>
        </div>
      )}
      {prog?.phase === 'error' && <p className="rounded-md border border-red-400/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-100">{prog.message}</p>}

      <details className="rounded-md border border-white/10 px-3 py-2 text-[13px] text-white/60" open={!st.canInstall && !ready.ok}>
        <summary className="cursor-pointer text-white/70">Set it up by hand, or use a Forge you already have</summary>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 leading-relaxed">
          <li>Install Java 17 or newer. <button className="text-violet-300 hover:underline" onClick={() => void window.atlis.mtg.forgeOpenUrl(JAVA_URL)}>Temurin 21</button> works.</li>
          <li>Install <button className="text-violet-300 hover:underline" onClick={() => void window.atlis.mtg.forgeOpenUrl(FORGE_URL + st.wantedVersion)}>Forge {st.wantedVersion}</button>. It has to be this version, because the table talks to Forge’s internals.</li>
          <li>Point Goldfish at its folder if it isn’t found by itself.</li>
        </ol>
        <div className="mt-3 flex gap-2">
          <button className={btn} onClick={() => void chooseFolder()}><FolderOpen className="h-3.5 w-3.5" /> Choose Forge folder…</button>
          <button className={btn} disabled={checking} onClick={() => void load()}><RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} /> Check again</button>
        </div>
      </details>
    </section>
  )
}

function Row({ ok, name, detail }: { ok: boolean; name: string; detail: string }): React.JSX.Element {
  return (
    <div className="flex items-center gap-3 px-3 py-2.5 text-sm">
      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${ok ? 'bg-emerald-500/30 text-emerald-100' : 'bg-white/10 text-white/50'}`}>
        {ok ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
      </span>
      <span className="w-14 font-medium">{name}</span>
      <span className="min-w-0 truncate text-[13px] text-white/50" title={detail}>{detail}</span>
    </div>
  )
}

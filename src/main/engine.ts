/**
 * One-click install of what the table runs on: Forge (the rules engine) and a
 * Java runtime for it.
 *
 * Both are fetched from their projects' own GitHub releases, checked against
 * the SHA-256 pinned below, and unpacked into <userData>/engine. Nothing is
 * installed system-wide, no admin rights are needed, and deleting that folder
 * removes them.
 *
 * Forge is pinned, not "latest": the bridge is compiled against Forge's
 * internal classes, which change between releases, so an unmatched pair can
 * hang before the first turn. To move to a new Forge: update FORGE here,
 * rebuild the bridge against it (forge-bridge/build.ps1), and release.
 */
import { spawn } from 'child_process'
import { createHash } from 'crypto'
import { createWriteStream,existsSync,mkdirSync,readdirSync,renameSync,rmSync,statSync } from 'fs'
import { join } from 'path'
import { Readable,Transform } from 'stream'
import { pipeline } from 'stream/promises'

interface Download { label: string; version: string; url: string; sha256: string; size: number; file: string }

export const FORGE: Download = {
  label: 'Forge',
  version: '2.0.16',
  url: 'https://github.com/Card-Forge/forge/releases/download/forge-2.0.16/forge-installer-2.0.16.tar.bz2',
  sha256: 'feb1338c2f4a8c62e9289b6270caa7fcc38f2441d5ec4d7cff237c2c1a3b15d0',
  size: 301_074_823,
  file: 'forge.tar.bz2'
}

const JAVA: Download = {
  label: 'Java',
  version: '21.0.13.1+2',
  url: 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_windows_hotspot_21.0.13.1_2.zip',
  sha256: 'e15ee1e54a5a3b38027a09cedfa87bc3348d7dd3ce50866dd3d9671d7fffc6c1',
  size: 49_108_427,
  file: 'java.zip'
}

/** The packages above are Windows x64; elsewhere Setup points at the manual steps. */
export const supported = process.platform === 'win32' && process.arch === 'x64'

let root = ''
export function setDataDir(dir: string): void {
  root = join(dir, 'engine')
}

const forgeRoot = (): string => join(root, 'forge')
const javaRoot = (): string => join(root, 'java')

/** The Forge this app installed, or null. */
export function managedForge(): string | null {
  return root && existsSync(join(forgeRoot(), 'res', 'editions')) ? forgeRoot() : null
}

/** The java.exe this app installed, or null. The zip holds one versioned folder. */
export function managedJava(): string | null {
  if (!root || !existsSync(javaRoot())) return null
  for (const d of readdirSync(javaRoot())) {
    const exe = join(javaRoot(), d, 'bin', 'java.exe')
    if (existsSync(exe)) return exe
  }
  return null
}

export interface EngineProgress {
  phase: 'download' | 'unpack' | 'done' | 'error'
  label: string
  /** 0..1 across the whole install, while downloading. */
  fraction: number | null
  message: string
}

let running: Promise<void> | null = null
let abort: AbortController | null = null
let last: EngineProgress | null = null

/** Where a running install has got to, for a Setup screen opened midway. */
export const progress = (): EngineProgress | null => (running ? last : null)

/** Stop a running install; the half-finished download is removed. */
export function cancel(): void {
  abort?.abort()
}

async function download(d: Download, to: string, signal: AbortSignal, onBytes: (n: number) => void): Promise<void> {
  const r = await fetch(d.url, { signal, headers: { 'User-Agent': 'Goldfish/1.0' } })
  if (!r.ok || !r.body) throw new Error(`${d.label} download failed: the server answered ${r.status}.`)
  const hash = createHash('sha256')
  const meter = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk)
      onBytes(chunk.length)
      done(null, chunk)
    }
  })
  await pipeline(Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]), meter, createWriteStream(to), { signal })
  const got = hash.digest('hex')
  if (got !== d.sha256) throw new Error(`${d.label} download didn’t match its published checksum, so it was thrown away. Try again.`)
}

/** Windows ships bsdtar, which reads both .zip and .tar.bz2. Named in full so a Git or MSYS tar on PATH isn't used instead. */
export function unpack(archive: string, into: string, signal?: AbortSignal): Promise<void> {
  const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
  return new Promise((resolve, reject) => {
    const p = spawn(tar, ['-xf', archive, '-C', into], { windowsHide: true, signal })
    let err = ''
    p.stderr.on('data', (b: Buffer) => { err = (err + b.toString()).slice(-1000) })
    p.on('error', reject)
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Unpacking failed: ${err.trim() || `tar exited with ${code}`}`))))
  })
}

/** Forge's archive may hold its files directly or inside one folder; find the level with res/. */
export function forgeHome(dir: string): string | null {
  if (existsSync(join(dir, 'res', 'editions'))) return dir
  for (const f of readdirSync(dir)) {
    const sub = join(dir, f)
    if (statSync(sub).isDirectory() && existsSync(join(sub, 'res', 'editions'))) return sub
  }
  return null
}

/** Install whatever is missing. A second call while one runs joins it. */
export function install(need: { forge: boolean; java: boolean }, onProgress: (p: EngineProgress) => void): Promise<void> {
  if (running) return running
  if (!supported) return Promise.reject(new Error('Automatic setup is for 64-bit Windows. Use the manual steps below.'))
  const say = (p: EngineProgress): void => { last = p; onProgress(p) }
  const jobs = [...(need.java ? [JAVA] : []), ...(need.forge ? [FORGE] : [])]
  const total = jobs.reduce((n, j) => n + j.size, 0)
  const ctl = (abort = new AbortController())
  const work = join(root, 'unpacking')

  running = (async () => {
    rmSync(work, { recursive: true, force: true })
    mkdirSync(work, { recursive: true })
    let done = 0
    let shown = 0
    for (const j of jobs) {
      const archive = join(work, j.file)
      await download(j, archive, ctl.signal, (n) => {
        done += n
        if (done - shown < 2_000_000 && done < total) return
        shown = done
        say({ phase: 'download', label: j.label, fraction: Math.min(1, done / total), message: `Downloading ${j.label} ${j.version}` })
      })
      say({ phase: 'unpack', label: j.label, fraction: null, message: j === FORGE ? 'Unpacking Forge (about a minute)' : 'Unpacking Java' })
      const out = join(work, `${j.label}-files`)
      mkdirSync(out)
      await unpack(archive, out, ctl.signal)
      const from = j === FORGE ? forgeHome(out) : out
      if (!from) throw new Error('The Forge download didn’t contain what was expected.')
      const to = j === FORGE ? forgeRoot() : javaRoot()
      // Only ever this app's own copy inside <userData>/engine.
      rmSync(to, { recursive: true, force: true })
      renameSync(from, to)
    }
    say({ phase: 'done', label: '', fraction: 1, message: 'Ready to play.' })
  })()
    .catch((e: unknown) => {
      const message = ctl.signal.aborted ? 'Setup was cancelled.' : e instanceof Error ? e.message : String(e)
      say({ phase: 'error', label: '', fraction: null, message })
      throw new Error(message)
    })
    .finally(() => {
      try { rmSync(work, { recursive: true, force: true }) } catch { /* removed on the next run */ }
      running = null
      abort = null
    })
  return running
}

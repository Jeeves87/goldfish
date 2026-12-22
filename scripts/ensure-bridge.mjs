// The compiled Forge bridge is checked in. This makes sure it was built from
// the source next to it, for the Forge release the app installs (npm run dist
// runs it first). With --record, written by forge-bridge/build.ps1 and
// build.sh, it notes what was just built.
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const bridge = join(root, 'forge-bridge')
const build = join(bridge, 'build')
const src = join(bridge, 'src', 'atlis', 'bridge')
const manifest = join(build, 'bridge.json')

/** Line endings are normalised, so a Windows checkout hashes the same as any other. */
function sourceHash() {
  const h = createHash('sha256')
  for (const f of readdirSync(src).filter((x) => x.endsWith('.java')).sort()) {
    h.update(f).update(readFileSync(join(src, f), 'utf8').replace(/\r\n/g, '\n'))
  }
  return h.digest('hex')
}
const fileHash = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
const jars = readdirSync(build).filter((f) => /^atlis-forge-bridge.*\.jar$/.test(f)).sort()

if (process.argv.includes('--record')) {
  const jar = jars.at(-1)
  const forge = readFileSync(join(build, 'classes', 'atlis', 'bridge', 'forge-version.txt'), 'utf8').trim()
  writeFileSync(manifest, JSON.stringify({ jar, forge, source: sourceHash(), sha256: fileHash(join(build, jar)) }, null, 2) + '\n')
  process.exit(0)
}

const pinned = /version: '([\d.]+)'/.exec(readFileSync(join(root, 'src', 'main', 'engine.ts'), 'utf8'))?.[1]
const m = JSON.parse(readFileSync(manifest, 'utf8'))
const problems = []
if (jars.length !== 1 || jars[0] !== m.jar) problems.push(`expected only ${m.jar} in forge-bridge/build, found ${jars.join(', ') || 'no jar'}`)
else if (fileHash(join(build, m.jar)) !== m.sha256) problems.push(`${m.jar} is not the jar that was recorded`)
if (m.source !== sourceHash()) problems.push('the bridge source changed since the jar was built')
if (m.forge !== pinned) problems.push(`the jar was built for Forge ${m.forge}, but the app installs Forge ${pinned}`)
if (problems.length) {
  console.error(`Forge bridge: ${problems.join('; ')}.\nRebuild it with forge-bridge/build.ps1 (needs a JDK 17+ and Forge ${pinned}).`)
  process.exit(1)
}
console.log(`Forge bridge ready (Forge ${m.forge})`)

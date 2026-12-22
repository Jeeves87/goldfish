import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { FORGE, cancel, forgeHome, install, managedForge, setDataDir, supported, unpack } from '../src/main/engine.ts'

const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')

test('unpacks both archive types and finds Forge inside', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'goldfish-'))
  try {
    mkdirSync(join(dir, 'in', 'forge-x', 'res', 'editions'), { recursive: true })
    writeFileSync(join(dir, 'in', 'forge-x', 'res', 'editions', 'a.txt'), 'hi')
    for (const [name, flags] of [['a.tar.bz2', '-cjf'], ['a.zip', '-acf']]) {
      const out = join(dir, `out-${name}`)
      mkdirSync(out)
      assert.equal(spawnSync(tar, [flags, join(dir, name), '-C', join(dir, 'in'), '.']).status, 0)
      await unpack(join(dir, name), out)
      assert.equal(forgeHome(out), join(out, 'forge-x'))
      assert.equal(forgeHome(join(out, 'forge-x')), join(out, 'forge-x'))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a damaged archive is an error, and a folder without Forge is null', { skip: process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'goldfish-'))
  try {
    writeFileSync(join(dir, 'bad.zip'), 'not an archive')
    await assert.rejects(unpack(join(dir, 'bad.zip'), dir), /Unpacking failed/)
    assert.equal(forgeHome(dir), null)
    assert.ok(existsSync(dir))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('install checks the download, unpacks it, and can be cancelled', { skip: !supported }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'goldfish-'))
  const real = { ...FORGE }
  mkdirSync(join(dir, 'in', 'res', 'editions'), { recursive: true })
  writeFileSync(join(dir, 'in', 'res', 'editions', 'a.txt'), 'hi')
  assert.equal(spawnSync(tar, ['-cjf', join(dir, 'forge.tar.bz2'), '-C', join(dir, 'in'), '.']).status, 0)
  const body = readFileSync(join(dir, 'forge.tar.bz2'))
  const server = createServer((req, res) => {
    if (req.url === '/slow') { res.write(body.subarray(0, 10)); return }
    res.end(body)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const need = { forge: true, java: false }
  try {
    setDataDir(dir)
    Object.assign(FORGE, { url: `${url}/forge`, size: body.length, sha256: '0'.repeat(64) })
    await assert.rejects(install(need, () => undefined), /checksum/)
    assert.equal(managedForge(), null)

    FORGE.url = `${url}/slow`
    const slow = install(need, () => undefined)
    setTimeout(cancel, 200)
    await assert.rejects(slow, /cancelled/)

    Object.assign(FORGE, { url: `${url}/forge`, sha256: createHash('sha256').update(body).digest('hex') })
    const phases: string[] = []
    await install(need, (p) => phases.push(p.phase))
    assert.equal(managedForge(), join(dir, 'engine', 'forge'))
    assert.deepEqual([...new Set(phases)], ['download', 'unpack', 'done'])
    assert.equal(existsSync(join(dir, 'engine', 'unpacking')), false)
  } finally {
    Object.assign(FORGE, real)
    server.closeAllConnections()
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

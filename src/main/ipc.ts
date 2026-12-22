import { app,dialog,ipcMain,shell,type BrowserWindow } from 'electron'
import * as career from './career'
import * as careerDeckInfo from './careerDeckInfo'
import * as careerEvents from './careerEvents'
import * as cedh from './cedh'
import * as db from './db'
import * as decks from './decks'
import * as engine from './engine'
import * as forge from './forge'
import * as forgeGame from './forgeGame'
import * as gameSounds from './gameSounds'
import * as library from './library'
import * as mtg from './mtg'
import * as topdeck from './topdeck'

/** Settings the renderer may read and write; everything else (the TopDeck key included) stays in main. */
const UI_SETTINGS = new Set(['play_favorite_decks'])

export function registerIpc(win: BrowserWindow): void {
  const send = (channel: string, payload: unknown): void => { if (!win.isDestroyed()) win.webContents.send(channel, payload) }
  const changed = (): void => send('mtg:changed', {})
  win.on('closed', library.startUpkeep(changed))

  ipcMain.handle('settings:getAll', () =>
    Object.fromEntries(Object.entries(db.getAllSettings()).filter(([k]) => UI_SETTINGS.has(k))))
  ipcMain.handle('settings:set', (_e, key: string, value: string) => {
    if (UI_SETTINGS.has(String(key))) db.setSetting(String(key), String(value))
  })

  // ---- library ----
  ipcMain.handle('mtg:owned', () => library.list())
  ipcMain.handle('mtg:search', async (_e, query: string) => {
    await library.ensureSets().catch(() => undefined)
    return mtg.smartSearch(String(query ?? ''))
  })
  ipcMain.handle('mtg:cardNames', (_e, query: string) => mtg.autocompleteNames(String(query ?? '')).catch(() => []))
  ipcMain.handle('mtg:collectionPreview', (_e, text: string) => mtg.previewCollection(String(text ?? '')))
  ipcMain.handle('mtg:collectionAdd', async (_e, rows: unknown) => {
    const r = await library.add(rows)
    changed()
    return r
  })
  ipcMain.handle('mtg:ownedSetQuantity', (_e, extId: string, variant: string, quantity: number) => {
    db.setMtgOwnedQuantity(String(extId), String(variant), Math.min(9999, Math.max(0, Math.floor(Number(quantity)) || 0)))
    changed()
  })
  ipcMain.handle('mtg:refreshPrices', async () => {
    const r = await library.refreshPrices()
    await mtg.syncOwnedCardMeta().catch(() => undefined)
    changed()
    return r
  })
  ipcMain.handle('mtg:topdeckStatus', () => topdeck.status())
  ipcMain.handle('mtg:topdeckSetKey', (_e, key: string) => topdeck.setKey(String(key ?? '')))
  ipcMain.handle('mtg:syncCedh', async (_e, force?: boolean) => {
    const r = await cedh.syncOwned(!!force)
    if (r.asked) changed()
    return r
  })

  // ---- engine setup (Forge + Java) ----
  engine.setDataDir(app.getPath('userData'))
  forgeGame.setDataDir(app.getPath('userData'))
  ipcMain.handle('engine:progress', () => engine.progress())
  ipcMain.handle('engine:cancel', () => engine.cancel())
  ipcMain.handle('engine:install', async () => {
    const st = await forge.status()
    await engine.install({ java: (st.javaMajor ?? 0) < 17, forge: st.forgeVersion !== engine.FORGE.version }, (p) => send('engine:progress', p))
    forge.clearInstallDir()
  })

  // ---- play: Forge's engine, our table ----
  // forge-bridge/build (jar) and forge-bridge/logs live next to the source in
  // development; a packaged app's own folder is read-only, so logs go to the
  // user-data folder there.
  const bridgeRoot = (): string => (app.isPackaged ? app.getPath('userData') : app.getAppPath())
  const gameEvent = (e: forgeGame.GameEvent): void => { if (!win.isDestroyed()) win.webContents.send('game:event', e) }
  ipcMain.handle('game:readiness', () => forgeGame.readiness(bridgeRoot()))
  ipcMain.handle('game:decks', () => forgeGame.listDecks())
  ipcMain.handle('game:start', (_e, opts: forgeGame.StartOptions) =>
    forgeGame.start(bridgeRoot(), { deck: String(opts?.deck ?? ''), opponents: Array.isArray(opts?.opponents) ? opts.opponents.map(String).slice(0, 3) : [], spectate: !!opts?.spectate, tag: opts?.tag }, gameEvent))
  ipcMain.handle('game:snapshot', () => forgeGame.snapshot())
  ipcMain.handle('game:send', (_e, cmd: Record<string, unknown>) => { if (cmd && typeof cmd.cmd === 'string') forgeGame.send(cmd) })
  ipcMain.handle('game:stop', () => forgeGame.stop())
  // Career mode (see career.ts): every handler returns fresh state so the UI never guesses.
  ipcMain.handle('career:state', () => career.state())
  ipcMain.handle('career:summary', () => career.summary())
  ipcMain.handle('career:new', (_e, cfg: Partial<career.CareerConfig>) => career.newCareer(cfg ?? {}))
  ipcMain.handle('career:abandon', () => career.abandon())
  ipcMain.handle('career:storeSets', async () => { await library.ensureSets(); return career.storeSets() })
  ipcMain.handle('career:storeOffers', (_e, set: string) => career.storeOffers(String(set)))
  ipcMain.handle('career:buy', (_e, set: string, kind: career.PackKind, count: number) =>
    career.buyPacks(String(set), kind === 'collector' ? 'collector' : 'play', Number(count) || 1))
  ipcMain.handle('career:open', (_e, uid: string) => career.openPack(String(uid)))
  ipcMain.handle('career:binder', () => career.binder())
  ipcMain.handle('career:sell', (_e, id: string, foil: boolean, n: number) => career.sellCard(String(id), !!foil, Number(n) || 1))
  ipcMain.handle('career:sellBulk', (_e, under: number) => career.sellBulk(Number(under) || 0.25))
  ipcMain.handle('career:deckView', (_e, id: string) => career.deckView(String(id)))
  ipcMain.handle('career:deckCreate', (_e, commander: string, name?: string) => career.createDeck(String(commander), name ? String(name) : undefined))
  ipcMain.handle('career:deckRename', (_e, id: string, name: string) => career.renameDeck(String(id), String(name)))
  ipcMain.handle('career:deckBreak', (_e, id: string) => career.breakDeck(String(id)))
  ipcMain.handle('career:deckSetCard', (_e, id: string, card: string, on: boolean) => career.setDeckCard(String(id), String(card), !!on))
  ipcMain.handle('career:deckCandidates', (_e, id: string) => career.deckCandidates(String(id)))
  ipcMain.handle('career:deckAuto', (_e, id: string) => career.autoBuild(String(id)))
  ipcMain.handle('career:deckText', (_e, id: string) => career.deckText(String(id)))
  ipcMain.handle('career:deckInfo', (_e, id: string) => careerDeckInfo.deckInfo(String(id)))
  careerEvents.setDataDir(app.getPath('userData'))
  const careerProgress = (msg: string): void => { if (!win.isDestroyed()) win.webContents.send('career:progress', msg) }
  ipcMain.handle('career:tiers', () => careerEvents.tiers())
  ipcMain.handle('career:enter', async (_e, tier: string, deckId: string) => {
    // The Bracket 3 and 4 rivals are drawn from EDHREC's popular commanders.
    if (tier === 'upgraded' || tier === 'open') {
      careerProgress('Fetching popular commanders…')
      await library.ensureCommanders().catch(() => undefined)
    }
    return careerEvents.enter(String(tier), String(deckId), careerProgress)
  })
  ipcMain.handle('career:resolvePod', (_e, pod: number, winner: string | null, how: 'played' | 'watched' | 'sim', out?: string[]) =>
    careerEvents.resolvePod(Number(pod), winner ? String(winner) : null, how === 'played' || how === 'watched' ? how : 'sim', Array.isArray(out) ? out.map(String) : []))
  ipcMain.handle('career:finishRound', () => careerEvents.finishRound())
  ipcMain.handle('career:drop', () => careerEvents.drop())
  ipcMain.handle('career:standings', () => { const s = career.state(); return s?.event ? careerEvents.standings(s.event) : [] })
  ipcMain.handle('career:claimPromo', () => careerEvents.claimPromo())
  ipcMain.handle('career:podSetup', (_e, pod: number) => careerEvents.podSetup(Number(pod)))
  ipcMain.handle('career:winnerFromTable', (_e, names: Record<string, string>, winner: string | null) => careerEvents.winnerFromTable(names ?? {}, winner ?? null))
  ipcMain.handle('career:backs', () => careerEvents.BACKS)
  ipcMain.handle('career:buyBack', (_e, id: string) => careerEvents.buyBack(String(id)))
  ipcMain.handle('career:equipBack', (_e, id: string) => careerEvents.equipBack(String(id)))
  ipcMain.handle('sounds:library', () => gameSounds.library())
  ipcMain.handle('sounds:save', (_e, settings: unknown) => gameSounds.save(settings))
  ipcMain.handle('sounds:import', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Add sound effects',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'webm'] }]
    })
    if (r.canceled) return []
    return gameSounds.importFiles(r.filePaths)
  })
  ipcMain.handle('sounds:remove', (_e, name: string) => gameSounds.removeCustom(String(name)))
  ipcMain.handle('table:look', () => gameSounds.lookGet())
  ipcMain.handle('table:saveLook', (_e, look: unknown) => gameSounds.lookSave(look))
  ipcMain.handle('table:importMat', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Add a playmat image',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'] }]
    })
    if (r.canceled) return []
    return gameSounds.importMats(r.filePaths)
  })
  ipcMain.handle('table:removeMat', (_e, name: string) => gameSounds.removeMat(String(name)))
  ipcMain.handle('table:importBack', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Add a card back image',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'] }]
    })
    if (r.canceled) return []
    return gameSounds.importBacks(r.filePaths)
  })
  ipcMain.handle('table:removeBack', (_e, name: string) => gameSounds.removeBack(String(name)))
  win.on('closed', () => forgeGame.stop())

  // ---- play (Forge) ----
  ipcMain.handle('forge:status', () => forge.status())
  ipcMain.handle('forge:chooseDir', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Your Forge folder (the one with forge.exe in it)',
      properties: ['openDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return { ok: false, message: null }
    return forge.setInstallDir(r.filePaths[0])
      ? { ok: true, message: null }
      : { ok: false, message: 'That folder doesn’t look like Forge — pick the one containing forge.exe and a res folder.' }
  })
  ipcMain.handle('forge:export', () => forge.exportDecks())
  ipcMain.handle('forge:launch', () => forge.launch())
  ipcMain.handle('forge:openUrl', (_e, url: string) => {
    // Only the two download pages the setup steps link to.
    if (/^https:\/\/(github\.com\/Card-Forge\/forge\/releases|adoptium\.net\/)/.test(String(url))) void shell.openExternal(String(url))
  })

  // ---- decks ----
  ipcMain.handle('mtg:decks', () => decks.listDecks())
  ipcMain.handle('mtg:deck', (_e, id: string) => decks.getDeck(String(id)))
  ipcMain.handle('mtg:deckCreate', (_e, input: { name: string; commanders?: Array<{ name: string; ext_id?: string | null }> }) =>
    decks.createDeck({ name: String(input?.name ?? ''), commanders: Array.isArray(input?.commanders) ? input.commanders : [] }))
  ipcMain.handle('mtg:deckImport', (_e, name: string, text: string) => decks.importDeck(String(name ?? ''), String(text ?? '')))
  ipcMain.handle('mtg:deckSetCard', (_e, id: string, card: { name: string; ext_id?: string | null; quantity: number; board: string }) =>
    decks.setCard(String(id), {
      name: String(card.name),
      ext_id: card.ext_id ?? null,
      quantity: Number(card.quantity) || 0,
      board: card.board === 'commander' ? 'commander' : 'main'
    }))
  ipcMain.handle('mtg:deckSetPrintings', (_e, id: string, name: string, board: string, split: Array<{ ext_id: string; qty: number }>) =>
    decks.setPrintings(id, String(name), board === 'commander' ? 'commander' : 'main', Array.isArray(split) ? split : []))
  ipcMain.handle('mtg:deckMoveCard', (_e, id: string, name: string, to: string) =>
    decks.moveCard(String(id), String(name), to === 'commander' ? 'commander' : 'main'))
  ipcMain.handle('mtg:deckRename', (_e, id: string, name: string) => decks.renameDeck(String(id), String(name ?? '')))
  ipcMain.handle('mtg:deckDelete', (_e, id: string) => decks.deleteDeck(String(id)))
  ipcMain.handle('mtg:searchPrecons', (_e, query: string) => decks.searchPrecons(String(query ?? '')))
  ipcMain.handle('mtg:deckFromPrecon', (_e, fileName: string) => decks.deckFromPrecon(String(fileName)))
  ipcMain.handle('mtg:deckRecs', (_e, id: string) => decks.deckRecs(String(id)))
  ipcMain.handle('mtg:deckBracket', (_e, id: string) => decks.deckBracket(String(id)))
  ipcMain.handle('mtg:deckPreconSwaps', (_e, id: string) => decks.preconSwaps(String(id)))
  ipcMain.handle('mtg:shoppingList', () => decks.shoppingList())
  ipcMain.handle('mtg:cedhMatches', () => decks.cedhMatches())
  ipcMain.handle('mtg:cedhList', (_e, entryId: string) => decks.cedhList(String(entryId)))
  ipcMain.handle('mtg:cedhSaveDeck', (_e, entryId: string) => decks.saveCedhAsDeck(String(entryId)))
  ipcMain.handle('mtg:exploreCommanders', async (_e, limit?: number) => {
    await library.ensureCommanders()
    return decks.exploreCommanders(Number(limit) || 400)
  })
  ipcMain.handle('mtg:exploreCommander', (_e, f: { commanders: string[]; bracket?: number | null; theme?: string | null }) =>
    decks.exploreCommander({ commanders: (f?.commanders ?? []).map(String), bracket: f?.bracket ?? null, theme: f?.theme ?? null }))
  ipcMain.handle('mtg:exploreDeck', (_e, ref: decks.ExploreRef) => decks.exploreDeck(ref))
  ipcMain.handle('mtg:exploreSaveDeck', (_e, ref: decks.ExploreRef) => decks.saveExploreDeck(ref))
  ipcMain.handle('mtg:syncCedhLists', (_e, opts?: { commanders?: number; perCommander?: number }) =>
    decks.syncCedhLists(opts ?? {}))
}

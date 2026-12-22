import { app,BrowserWindow,Menu,protocol,shell } from 'electron'
import { join } from 'path'
import { initDb } from './db'
import { registerIpc } from './ipc'
import { attachWindowLogging,initLogging } from './log'
import * as gameSounds from './gameSounds'
import { installUiZoom,onUiZoom,savedUiZoom } from './uiZoom'

/** The renderer's title bar height, CSS px (App.tsx, h-10). */
const BAR = 40

// Before 'ready': playmats, card backs and table sounds are served from disk.
protocol.registerSchemesAsPrivileged([
  { scheme: gameSounds.SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

// A separate profile for testing, so a trial run never touches the real library.
if (process.env.GOLDFISH_USER_DATA) app.setPath('userData', process.env.GOLDFISH_USER_DATA)

const overlay = (z: number): Electron.TitleBarOverlayOptions => ({ color: '#0b0d12', symbolColor: '#8b93a7', height: Math.round(BAR * z) - 1 })

function createWindow(): BrowserWindow {
  const zoom = savedUiZoom()
  const win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1000,
    minHeight: 680,
    show: false,
    backgroundColor: '#0b0d12',
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(zoom),
    webPreferences: {
      zoomFactor: zoom,
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => win.show())
  const offZoom = onUiZoom((z) => win.setTitleBarOverlay(overlay(z)))
  win.on('closed', offZoom)

  // Links (EDHREC, decklists) open in the system browser; the window itself never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  return win
}

// One copy per profile: two would fight over the same database.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  let main: BrowserWindow | null = null
  app.on('second-instance', () => {
    if (!main) return
    if (main.isMinimized()) main.restore()
    main.focus()
  })
  void app.whenReady().then(() => {
    initLogging()
    initDb()
    gameSounds.registerProtocol()
    if (app.isPackaged) Menu.setApplicationMenu(null)
    main = createWindow()
    installUiZoom(main)
    attachWindowLogging(main)
    registerIpc(main)
    if (process.env.ELECTRON_RENDERER_URL) void main.loadURL(process.env.ELECTRON_RENDERER_URL)
    else void main.loadFile(join(__dirname, '../renderer/index.html'))
  })
  app.on('window-all-closed', () => app.quit())
}

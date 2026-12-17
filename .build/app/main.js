'use strict'

const { app, Menu } = require('electron')
const fs = require('fs')
const path = require('path')
const { SettingsStore } = require('./app/settings')
const { SessionLogger } = require('./app/logger')
const { JobManager } = require('./app/jobs')
const { DeviceProbe } = require('./app/probe')
const { AndroidBridge } = require('./app/android')
const { WindowManager } = require('./app/windows')
const { registerIpc } = require('./app/ipc')

app.setName('SoC-Forge')
app.setAppUserModelId('com.socforge.toolkit')
app.setPath('userData', path.join(app.getPath('appData'), 'Shelby Recovery Tool'))

const ROOT = __dirname
const BIN = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(ROOT, 'bin')
const DRIVERS = app.isPackaged ? path.join(process.resourcesPath, 'drivers') : path.join(ROOT, 'drivers')
const USER_DATA = app.getPath('userData')
const LOG_DIR = path.join(USER_DATA, 'logs')
const TMP = path.join(app.getPath('temp'), 'soc-forge')
const ARGV = process.argv.slice(1)

let windows = null
let logger = null
let jobs = null
let settings = null

function ensureDirs () {
  fs.mkdirSync(LOG_DIR, { recursive: true })
  fs.mkdirSync(TMP, { recursive: true })
}

function fatal (label, error) {
  const text = error && error.stack ? error.stack : String(error)
  console.error(`${label}:`, text)
  if (logger) logger.write('FATAL', `${label}: ${text.replace(/\s+/g, ' ').slice(0, 4000)}`)
}

async function boot () {
  ensureDirs()
  settings = new SettingsStore(USER_DATA)
  logger = new SessionLogger(LOG_DIR)
  logger.setAutoSave(settings.get().autoSaveLog !== false)
  logger.info(`SoC-Forge v${app.getVersion()} starting`)
  logger.info(`Tools: ${BIN}`)
  logger.info(`Settings: ${settings.file}`)

  const probe = new DeviceProbe(BIN)
  const android = new AndroidBridge(BIN)
  jobs = new JobManager({
    binDir: BIN,
    workDir: TMP,
    logger,
    send: (channel, payload) => {
      if (windows) windows.send(channel, payload)
    },
  })
  windows = new WindowManager({
    root: ROOT,
    preload: path.join(ROOT, 'preload.js'),
    settings,
    logger,
    isPackaged: app.isPackaged,
  })

  registerIpc({
    app,
    windows,
    settings,
    logger,
    jobs,
    probe,
    android,
    root: ROOT,
    bin: BIN,
    drivers: DRIVERS,
    tmp: TMP,
    logDir: LOG_DIR,
  })

  Menu.setApplicationMenu(null)
  windows.createMain(ARGV)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!windows || !windows.main) return
    if (windows.main.isMinimized()) windows.main.restore()
    windows.main.focus()
  })

  app.whenReady().then(boot).catch((error) => {
    fatal('Startup failed', error)
    app.quit()
  })

  app.on('activate', () => {
    if (!windows || !windows.main) return
    windows.main.show()
    windows.main.focus()
  })

  app.on('window-all-closed', () => app.quit())

  app.on('before-quit', () => {
    if (jobs) jobs.stopAll()
    if (logger) {
      logger.info('Application closing')
      logger.close()
    }
  })
}

process.on('uncaughtException', (error) => fatal('Uncaught exception', error))
process.on('unhandledRejection', (error) => fatal('Unhandled rejection', error))

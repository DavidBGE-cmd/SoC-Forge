'use strict'

const fs = require('fs')
const fsp = fs.promises
const crypto = require('crypto')
const path = require('path')
const { ipcMain, dialog, shell, BrowserWindow } = require('electron')
const { execP } = require('./probe')
const { parseScatterFile, buildScatterFile } = require('./scatter')
const { inspectBackend } = require('./backend')
const { COMMANDS } = require('../shared/antumbra')
const driverTools = require('./drivers')


function psQuote (value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function normalizeFilters (filters) {
  if (!Array.isArray(filters)) return []
  return filters
    .filter((filter) => filter && typeof filter === 'object')
    .map((filter) => ({
      name: String(filter.name || 'Files').slice(0, 80),
      extensions: Array.isArray(filter.extensions)
        ? filter.extensions.map((extension) => String(extension).replace(/[^A-Za-z0-9*]/g, '')).filter(Boolean).slice(0, 20)
        : ['*'],
    }))
    .filter((filter) => filter.extensions.length)
}

function registerIpc (context) {
  const { app, windows, settings, logger, jobs, probe, android, root, bin, tmp, drivers: driversDir } = context
  let adminCache = null
  let adminPromise = null

  async function isAdmin () {
    if (adminCache !== null) return adminCache
    if (!adminPromise) {
      const script = "[bool](([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
      adminPromise = execP('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 10000 })
        .then((result) => {
          adminCache = /true/i.test(result.stdout)
          return adminCache
        })
        .finally(() => { adminPromise = null })
    }
    return adminPromise
  }

  ipcMain.handle('app:info', async () => {
    if (adminCache === null) isAdmin().catch(() => {})
    return {
      name: 'SoC-Forge',
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      admin: adminCache === true,
      bin,
      root,
      tmp,
      userDir: app.getPath('userData'),
      logDir: context.logDir,
      sessionLog: context.logger.file,
      platform: process.platform,
      packaged: app.isPackaged,
    }
  })

  ipcMain.handle('app:admin', () => isAdmin())

  /* MediaTek USB drivers: SP driver, Penumbra WinUSB pack, then the BROM repack. */
  ipcMain.handle('drivers:status', async () => {
    let store = ''
    try { store = await driverTools.driverStore() } catch { store = '' }
    return driverTools.state(driversDir, store)
  })
  ipcMain.handle('drivers:install', async () => {
    logger.write('INFO', 'Driver install requested from the title bar')
    const result = await driverTools.install(driversDir)
    const summary = (result.steps || []).map((step) => `${step.name}: exit ${step.exit}`).join(', ')
    const system = result.state?.system || {}
    const winusb = system.winusb || { staged: [], expected: [] }
    const ready = result.ok
      ? 'port + adb + WinUSB ready'
      : `incomplete (port ${system.portDriver ? 'ok' : 'missing'}, adb ${system.adbDriver ? 'ok' : 'missing'}, WinUSB ${winusb.staged?.length ?? 0}/${winusb.expected?.length ?? 0})`
    const verb = result.skipped ? 'already installed' : (result.ok ? 'finished' : 'did not finish')
    logger.write(result.ok ? 'INFO' : 'WARN', `Driver install ${verb} - ${ready}${summary ? ` (${summary})` : ''}${result.reason ? ` - ${result.reason}` : ''}`)
    return result
  })

  ipcMain.handle('settings:get', () => settings.get())
  ipcMain.handle('settings:set', (_event, patch) => {
    const next = settings.save(patch)
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'autoSaveLog')) {
      logger.setAutoSave(next.autoSaveLog)
    }
    return next
  })

  ipcMain.handle('dialog:open', async (event, options = {}) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const properties = options.directory ? ['openDirectory'] : ['openFile']
    if (options.multiple) properties.push('multiSelections')
    const result = await dialog.showOpenDialog(parent, {
      title: String(options.title || (options.directory ? 'Select folder' : 'Select file')).slice(0, 160),
      defaultPath: options.defaultPath ? String(options.defaultPath) : undefined,
      properties,
      filters: normalizeFilters(options.filters),
    })
    if (result.canceled) return null
    return options.multiple ? result.filePaths : result.filePaths[0]
  })

  ipcMain.handle('dialog:save', async (event, options = {}) => {
    const parent = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showSaveDialog(parent, {
      title: String(options.title || 'Save file').slice(0, 160),
      defaultPath: options.defaultPath ? String(options.defaultPath) : undefined,
      filters: normalizeFilters(options.filters),
    })
    return result.canceled ? null : result.filePath
  })

  ipcMain.handle('fs:readText', async (_event, file) => {
    const stat = await fsp.stat(file)
    if (stat.size > 24 * 1024 * 1024) throw new Error('File is too large (maximum 24 MB).')
    const buffer = await fsp.readFile(file)
    if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) return buffer.subarray(2).toString('utf16le')
    if (buffer.length >= 2 && buffer[0] === 0xFE && buffer[1] === 0xFF) {
      const swapped = Buffer.from(buffer.subarray(2))
      swapped.swap16()
      return swapped.toString('utf16le')
    }
    return buffer.toString('utf8')
  })

  ipcMain.handle('fs:readBase64', async (_event, file) => {
    const stat = await fsp.stat(file)
    if (stat.size > 64 * 1024 * 1024) throw new Error('File is too large (maximum 64 MB).')
    return (await fsp.readFile(file)).toString('base64')
  })

  ipcMain.handle('fs:readHead', async (_event, file, length) => {
    const requested = Math.max(1, Math.min(4 * 1024 * 1024, Number(length) || 1024 * 1024))
    const handle = await fsp.open(file, 'r')
    try {
      const stat = await handle.stat()
      const size = Math.min(requested, stat.size)
      const buffer = Buffer.alloc(size)
      const read = size ? await handle.read(buffer, 0, size, 0) : { bytesRead: 0 }
      return buffer.subarray(0, read.bytesRead).toString('base64')
    } finally {
      await handle.close()
    }
  })

  ipcMain.handle('fs:hashFile', async (_event, file, limit) => {
    const maximum = Math.max(0, Number(limit) || 0)
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash('sha256')
      let read = 0
      const options = maximum > 0 ? { start: 0, end: maximum - 1 } : {}
      const stream = fs.createReadStream(file, options)
      stream.on('data', (chunk) => {
        read += chunk.length
        hash.update(chunk)
      })
      stream.on('error', reject)
      stream.on('end', () => resolve({ sha256: hash.digest('hex'), bytes: read }))
    })
  })

  ipcMain.handle('fs:ensureDir', async (_event, directory) => {
    const resolved = path.resolve(String(directory || ''))
    if (!resolved) throw new Error('No folder path was supplied.')
    await fsp.mkdir(resolved, { recursive: true })
    return resolved
  })

  ipcMain.handle('fs:writeText', async (_event, file, text) => {
    const value = String(text == null ? '' : text)
    if (value.length > 48 * 1024 * 1024) throw new Error('Text output is too large.')
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, value, 'utf8')
    return true
  })

  ipcMain.handle('fs:writeBase64', async (_event, file, base64) => {
    const buffer = Buffer.from(String(base64 || ''), 'base64')
    if (buffer.length > 128 * 1024 * 1024) throw new Error('Binary output is too large.')
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, buffer)
    return true
  })

  ipcMain.handle('fs:remove', async (_event, file) => {
    try {
      await fsp.unlink(file)
      return true
    } catch {
      return false
    }
  })

  ipcMain.handle('fs:exists', async (_event, file) => {
    try { await fsp.access(file); return true } catch { return false }
  })

  ipcMain.handle('fs:stat', async (_event, file) => {
    try {
      const stat = await fsp.stat(file)
      return { exists: true, size: stat.size, mtime: stat.mtimeMs, dir: stat.isDirectory() }
    } catch {
      return { exists: false, size: 0, mtime: 0, dir: false }
    }
  })

  ipcMain.handle('fs:readDir', async (_event, directory) => {
    try {
      const items = await fsp.readdir(directory, { withFileTypes: true })
      return items.map((item) => ({ name: item.name, dir: item.isDirectory() }))
    } catch {
      return []
    }
  })

  ipcMain.handle('fs:openPath', async (_event, target) => shell.openPath(target))
  ipcMain.handle('fs:showItem', async (_event, target) => {
    shell.showItemInFolder(target)
    return true
  })

  ipcMain.handle('probe:ports', async (_event, force) => probe.ports(Boolean(force)))
  ipcMain.handle('probe:all', async (_event, force) => probe.all(Boolean(force)))
  ipcMain.handle('device:androidInfo', () => android.androidInfo())
  ipcMain.handle('device:fastbootInfo', () => android.fastbootInfo())

  ipcMain.handle('adb:packages', () => android.adbPackages())
  ipcMain.handle('adb:install', (_event, file) => android.adbInstall(file))
  ipcMain.handle('adb:uninstall', (_event, packageName) => android.adbUninstall(packageName))
  ipcMain.handle('adb:reboot', (_event, target) => android.adbReboot(target))
  ipcMain.handle('adb:logcat', (_event, lines) => android.adbLogcat(lines))
  ipcMain.handle('adb:push', (_event, localFile, remotePath) => android.adbPush(localFile, remotePath))
  ipcMain.handle('adb:pull', (_event, remotePath, localDirectory) => android.adbPull(remotePath, localDirectory))
  ipcMain.handle('fastboot:reboot', (_event, target) => android.fastbootReboot(target))

  ipcMain.handle('scatter:parse', async (_event, file) => parseScatterFile(file))
  ipcMain.handle('scatter:build', async (_event, payload) => buildScatterFile(payload || {}))

  ipcMain.handle('run:start', (_event, job) => jobs.start(job))
  ipcMain.handle('run:cancel', () => jobs.cancel())
  ipcMain.handle('run:active', () => jobs.activeId())

  ipcMain.handle('logs:info', () => logger.list())
  ipcMain.handle('logs:read', (_event, name) => logger.read(name))
  ipcMain.handle('logs:openDir', () => shell.openPath(context.logDir))

  ipcMain.on('logs:append', (_event, payload) => {
    const lines = Array.isArray(payload) ? payload : [payload]
    for (const line of lines.slice(0, 400)) logger.ui(line)
  })

  /* Legacy entry point kept for the bridge surface: it now runs the same full
     driver install as the title-bar button instead of launching a bare
     Penumbra loop on its own. */
  ipcMain.handle('tools:installDrivers', async () => {
    const result = await driverTools.install(driversDir)
    return Boolean(result.ok)
  })

  ipcMain.handle('tools:backend', async () => ({
    ...(await inspectBackend(bin)),
    commands: Object.keys(COMMANDS),
  }))

  ipcMain.handle('tools:versions', async () => {
    const read = async (name, args) => {
      const file = path.join(bin, name)
      if (!fs.existsSync(file)) return 'missing'
      const result = await execP(file, args, { timeout: 8000 })
      return String(result.stdout || result.stderr || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || 'unknown'
    }
    return {
      antumbra: await read('antumbra.exe', ['--version']),
      adb: await read('adb.exe', ['version']),
      fastboot: await read('fastboot.exe', ['--version']),
      drivers: fs.existsSync(path.join(driversDir, driverTools.PENUMBRA_NAME)),
    }
  })

  ipcMain.handle('app:restartAdmin', async () => {
    const portable = process.env.PORTABLE_EXECUTABLE_FILE
    const executable = app.isPackaged && portable && fs.existsSync(portable) ? portable : process.execPath
    const args = app.isPackaged ? [] : [path.join(root, 'main.js')]
    const argList = args.length ? ` -ArgumentList ${psQuote(args.map((value) => `"${value}"`).join(' '))}` : ''
    const command = `Start-Process -FilePath ${psQuote(executable)}${argList} -Verb RunAs`
    const result = await execP('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 15000 })
    if (result.error) throw new Error(result.stderr.trim() || result.error.message)
    logger.info('Restarting with administrator privileges.')
    setTimeout(() => app.quit(), 250)
    return true
  })

  ipcMain.handle('app:openExternal', async (_event, url) => {
    const value = String(url || '')
    if (!/^https?:\/\//i.test(value)) throw new Error('Only http(s) links are allowed.')
    await shell.openExternal(value)
    return true
  })

  ipcMain.handle('app:openBin', () => shell.openPath(bin))

  ipcMain.handle('about:open', () => {
    windows.openAbout()
    return true
  })
  ipcMain.handle('about:close', () => {
    windows.closeAbout()
    return true
  })

  ipcMain.handle('win:minimize', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window) window.minimize()
  })
  ipcMain.handle('win:toggleMaximize', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return false
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
    return window.isMaximized()
  })
  ipcMain.handle('win:close', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window) window.close()
  })
  ipcMain.handle('win:isMaximized', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    return window ? window.isMaximized() : false
  })
}

module.exports = { registerIpc }

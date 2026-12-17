'use strict'

/* Event wiring for every data-act, data-change and data-input control.
   Handlers call the real operation modules; nothing here fakes a result. */

import { state } from './state.js'
import { bus } from './bus.js'
import { logInfo, logOk, logWarn, logError, logDim, setProgress, clearLog, exportLogText } from './log.js'
import { $, basename, base64ToBytes } from './format.js'
import { toast, confirmDialog } from './modal.js'
import { cancelActive, isBusy } from './jobs.js'
import {
  scanForDevice, selectPort, setHint, detectActiveSlot, refreshAndroidInfo, verifyConnection, cancelScan,
} from './device.js'
import {
  FLASH_MODES,
} from './plans.js'
import {
  readPartitions, erasePartitions, writePartition, flashFirmware, flashCurrent,
  bootInfo, rebootDa, resetFrp, factoryReset, nvErase, nvBackup, nvRestore,
  switchSlot, bootloaderOperation, rebootMeta, adbToMeta,
  seccfgOperation, daSwitchSlot,
  fastbootReadInfo, fastbootRebootTo, fastbootFlashing, fastbootOemUnlock,
  fastbootEraseFrp, fastbootFactoryReset, fastbootSetActive, fastbootEraseNv,
  rootOperation, flashGsi, rebootToFastbootd, refreshFastboot,
} from './operations.js'
import {
  refreshAdbState, loadAdbPackages, pickAdbApk, uninstallAdbPackage, rebootAdb,
  saveAdbLogcat, pickAdbPushFile, pushAdbFile, pickAdbPullFolder, pullAdbFile,
  fastbootReboot, readMetaInfo,
} from './adb.js'
import { readGpt, exportGpt, clearGpt, filteredGptEntries } from './gpt.js'
import { loadScatter, clearScatter, firmwareEntries } from './scatter.js'
import {
  rememberFile, forgetFile, saveOptions, saveOutput, saveGptPartition,
  saveRootDefaults,
} from './settings.js'

const FILE_DIALOGS = {
  da: {
    title: 'Select a Download Agent (DA)',
    filters: [
      { name: 'Download Agent', extensions: ['bin', 'da', 'img'] },
      { name: 'All files', extensions: ['*'] },
    ],
  },
  auth: {
    title: 'Select an authentication file (optional)',
    filters: [
      { name: 'Auth file', extensions: ['auth'] },
      { name: 'All files', extensions: ['*'] },
    ],
  },
  scatter: {
    title: 'Select a MediaTek scatter file (.txt from the firmware folder)',
    filters: [
      { name: 'MediaTek scatter (.txt)', extensions: ['txt'] },
      { name: 'Compatible scatter (.xml)', extensions: ['xml'] },
      { name: 'All files', extensions: ['*'] },
    ],
  },
  preloader: {
    title: 'Select a preloader for the BROM handshake (optional)',
    filters: [
      { name: 'Preloader image', extensions: ['bin', 'img'] },
      { name: 'All files', extensions: ['*'] },
    ],
  },
}

function api () {
  return window.api
}

function busyToast () {
  toast('warn', 'Operation in progress', 'Wait for the current operation to finish or press STOP first.')
}

async function browseFile (kind) {
  const config = FILE_DIALOGS[kind]
  if (!config) return
  const current = state.settings?.[kind] || ''
  const file = await api().openFile({
    title: config.title,
    defaultPath: current || state.info?.userDir || undefined,
    filters: config.filters,
  })
  if (!file) return
  if (kind === 'scatter') {
    if (isBusy()) return busyToast()
    const ok = await loadScatter(file, { silent: false })
    if (ok) await rememberFile('scatter', file)
    else await forgetFile('scatter')
    bus.render()
    return
  }
  await rememberFile(kind, file)
  logInfo(`Selected ${kind}: ${basename(file)}`)
  if (kind === 'da') logInfo('The DA is used on the next Scan / DA handshake. Selecting a file does not connect to the phone.')
  if (kind === 'preloader') logInfo('The preloader is used on the next BROM handshake. Selecting a file does not connect to the phone.')
  bus.render()
}

async function clearFile (kind) {
  if (kind === 'scatter') {
    clearScatter()
    await forgetFile('scatter')
    bus.render()
    return
  }
  await forgetFile(kind)
  logDim(`Cleared ${kind} file.`)
  bus.render()
}

async function pickBootImage () {
  const file = await api().openFile({
    title: 'Select a boot image (patched for root, stock for unroot)',
    defaultPath: state.root.boot || state.output || state.info?.userDir || undefined,
    filters: [
      { name: 'Boot images', extensions: ['img', 'bin'] },
      { name: 'All files', extensions: ['*'] },
    ],
  })
  if (!file) return
  const stat = await api().stat(file)
  state.root.boot = file
  state.root.bootStat = stat
  state.root.bootValidation = null
  if (!stat.exists || stat.size === 0) {
    toast('error', 'Boot image unavailable', 'The selected file is missing or empty.')
  } else {
    try {
      const head = base64ToBytes(await api().readHead(file, 64 * 1024))
      const validation = window.ShelbyValidation.validateBootImage(head)
      state.root.bootValidation = validation
      if (validation.ok) logOk(`Boot image validated: ${validation.format}.`)
      else {
        logWarn(`Boot image rejected: ${validation.issue}`)
        toast('warn', 'Boot image not valid', validation.issue)
      }
    } catch (error) {
      state.root.bootValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
      toast('error', 'Boot image could not be read', String(error.message || error))
    }
  }
  bus.renderOperation()
  bus.renderActions()
  bus.renderStatus()
}

async function pickVbmetaImage () {
  const file = await api().openFile({
    title: 'Select a vbmeta image (optional, advanced)',
    defaultPath: state.root.vbmeta || state.output || state.info?.userDir || undefined,
    filters: [
      { name: 'vbmeta / AVB images', extensions: ['img', 'bin'] },
      { name: 'All files', extensions: ['*'] },
    ],
  })
  if (!file) return
  const stat = await api().stat(file)
  state.root.vbmeta = file
  state.root.vbmetaStat = stat
  state.root.vbmetaValidation = null
  if (!stat.exists || stat.size === 0) {
    toast('error', 'vbmeta image unavailable', 'The selected file is missing or empty.')
  } else {
    try {
      const head = base64ToBytes(await api().readHead(file, 64 * 1024))
      const validation = window.ShelbyValidation.validateVbmetaImage(head)
      state.root.vbmetaValidation = validation
      if (validation.ok) logOk('vbmeta image validated.')
      else {
        logWarn(`vbmeta image rejected: ${validation.issue}`)
        toast('warn', 'vbmeta image not valid', validation.issue)
      }
    } catch (error) {
      state.root.vbmetaValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
      toast('error', 'vbmeta image could not be read', String(error.message || error))
    }
  }
  bus.renderOperation()
  bus.renderActions()
  bus.renderStatus()
}

async function pickGsiImage () {
  const file = await api().openFile({
    title: 'Select a raw GSI image',
    defaultPath: state.gsi.image || state.output || state.info?.userDir || undefined,
    filters: [
      { name: 'GSI images', extensions: ['img'] },
      { name: 'All files', extensions: ['*'] },
    ],
  })
  if (!file) return
  const stat = await api().stat(file)
  state.gsi.image = file
  state.gsi.imageStat = stat
  state.gsi.imageValidation = null
  if (!stat.exists || stat.size === 0) {
    toast('error', 'GSI image unavailable', 'The selected file is missing or empty.')
  } else {
    try {
      const head = base64ToBytes(await api().readHead(file, 64 * 1024))
      const validation = window.ShelbyValidation.validateGsiImage(head, file)
      state.gsi.imageValidation = validation
      if (validation.ok) logOk(`Image validated: ${validation.format}.`)
      else {
        logWarn(`Image rejected: ${validation.issue}`)
        toast('warn', 'GSI image not valid', validation.issue)
      }
    } catch (error) {
      state.gsi.imageValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
      toast('error', 'GSI image could not be read', String(error.message || error))
    }
  }
  bus.renderOperation()
  bus.renderActions()
  bus.renderStatus()
}

async function pickGsiBootImage () {
  const file = await api().openFile({
    title: 'Select a root-patched boot image (optional)',
    defaultPath: state.gsi.boot || state.root.boot || state.output || state.info?.userDir || undefined,
    filters: [
      { name: 'Boot images', extensions: ['img', 'bin'] },
      { name: 'All files', extensions: ['*'] },
    ],
  })
  if (!file) return
  const stat = await api().stat(file)
  state.gsi.boot = file
  state.gsi.bootStat = stat
  state.gsi.bootValidation = null
  if (!stat.exists || stat.size === 0) {
    toast('error', 'Boot image unavailable', 'The selected file is missing or empty.')
  } else {
    try {
      const head = base64ToBytes(await api().readHead(file, 64 * 1024))
      const validation = window.ShelbyValidation.validateBootImage(head)
      state.gsi.bootValidation = validation
      if (validation.ok) logOk(`Boot image validated: ${validation.format}.`)
      else {
        logWarn(`Boot image rejected: ${validation.issue}`)
        toast('warn', 'Boot image not valid', validation.issue)
      }
    } catch (error) {
      state.gsi.bootValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
      toast('error', 'Boot image could not be read', String(error.message || error))
    }
  }
  bus.renderOperation()
  bus.renderActions()
  bus.renderStatus()
}

async function pickGsiVbmetaImage () {
  const file = await api().openFile({
    title: 'Select a vbmeta image (optional)',
    defaultPath: state.gsi.vbmeta || state.root.vbmeta || state.output || state.info?.userDir || undefined,
    filters: [
      { name: 'vbmeta / AVB images', extensions: ['img', 'bin'] },
      { name: 'All files', extensions: ['*'] },
    ],
  })
  if (!file) return
  const stat = await api().stat(file)
  state.gsi.vbmeta = file
  state.gsi.vbmetaStat = stat
  state.gsi.vbmetaValidation = null
  if (!stat.exists || stat.size === 0) {
    toast('error', 'vbmeta image unavailable', 'The selected file is missing or empty.')
  } else {
    try {
      const head = base64ToBytes(await api().readHead(file, 64 * 1024))
      const validation = window.ShelbyValidation.validateVbmetaImage(head)
      state.gsi.vbmetaValidation = validation
      if (validation.ok) logOk('vbmeta image validated.')
      else {
        logWarn(`vbmeta image rejected: ${validation.issue}`)
        toast('warn', 'vbmeta image not valid', validation.issue)
      }
    } catch (error) {
      state.gsi.vbmetaValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
      toast('error', 'vbmeta image could not be read', String(error.message || error))
    }
  }
  bus.renderOperation()
  bus.renderActions()
  bus.renderStatus()
}

function switchTab (tab) {
  if (!tab || state.tab === tab) return
  state.tab = tab
  if (state.tab !== 'mtk' && state.subtab === '') state.subtab = 'flashtool'
  bus.renderTab()
  if (tab === 'adb' && !state.adbTools.busy && !state.android?.ok && !state.adbDevices.length) {
    refreshAdbState({ quiet: true }).catch(() => {})
  }
}

function switchSubTab (sub) {
  if (state.tab !== 'mtk') return
  if (!sub || state.subtab === sub) return
  state.subtab = sub
  bus.renderTab()
}

async function selectRows (checked, master, pool = 'gpt') {
  if (!master) return
  const entries = pool === 'firmware' ? firmwareEntries() : filteredGptEntries()
  for (const entry of entries) {
    if (checked) {
      state.selection.add(entry.name)
      state.flashPick.add(entry.name)
    } else {
      state.selection.delete(entry.name)
      state.flashPick.delete(entry.name)
    }
  }
  bus.renderOperation()
  bus.renderActions()
}

function toggleRow (name, checked) {
  if (!name) return
  if (checked) {
    state.selection.add(name)
    state.flashPick.add(name)
  } else {
    state.selection.delete(name)
    state.flashPick.delete(name)
  }
  bus.renderOperation()
  bus.renderActions()
}

async function onChange (event) {
  const target = event.target
  if (!(target instanceof HTMLElement)) return

  if (target.matches('[data-option]')) {
    const key = target.getAttribute('data-option')
    if (key === 'readInfo') state.options.readInfo = target.checked
    if (key === 'autoReboot') state.options.autoReboot = target.checked
    await saveOptions()
    bus.renderOptions()
    bus.renderActions()
    bus.renderStatus()
    return
  }

  if (target.id === 'portSelect') {
    const port = selectPort(target.value)
    if (port && port.mtk) await verifyConnection(port)
    return
  }

  const fileSelects = {
    daSelect: 'da',
    authSelect: 'auth',
    preloaderSelect: 'preloader',
    scatterSelect: 'scatter',
  }
  if (fileSelects[target.id]) {
    const kind = fileSelects[target.id]
    const value = target.value || ''
    if (isBusy()) {
      busyToast()
      bus.renderFiles()
      return
    }
    if (kind === 'scatter') {
      if (!value) {
        clearScatter()
        await forgetFile('scatter')
        bus.render()
      } else {
        const ok = await loadScatter(value, { silent: false })
        if (ok) await rememberFile('scatter', value)
        else await forgetFile('scatter')
        bus.render()
      }
      return
    }
    if (value) await rememberFile(kind, value)
    else await forgetFile(kind)
    bus.renderFiles()
    bus.renderActions()
    bus.renderStatus()
    return
  }

  if (target.matches('[data-change]')) {
    const change = target.getAttribute('data-change')
    if (change === 'root-mode') {
      state.root.mode = target.value === 'unroot' ? 'unroot' : 'root'
      await saveRootDefaults()
      bus.renderOperation()
      bus.renderActions()
    }
    if (change === 'root-slot') {
      state.root.slot = ['auto', 'a', 'b'].includes(target.value) ? target.value : 'auto'
      await saveRootDefaults()
      bus.renderOperation()
      bus.renderActions()
    }
    if (change === 'gsi-method') {
      state.gsi.method = target.value === 'empty' ? 'empty' : 'normal'
      bus.renderOperation()
      bus.renderActions()
    }
    if (change === 'partition-pick') {
      const name = target.value
      target.value = ''
      if (name && state.gpt.entries.some((entry) => entry.name === name)) {
        if (state.selection.has(name)) {
          logInfo(`Partition ${name} is already selected.`)
        } else {
          state.selection.add(name)
          state.flashPick.add(name)
          logInfo(`Partition ${name} selected for read / erase / write.`)
        }
      }
      bus.renderOperation()
      bus.renderActions()
      return
    }
    if (change === 'adb-package') {
      state.adbTools.selectedPackage = target.value
      bus.renderOperation()
    }
    return
  }

  if (target.matches('input[data-role]')) {
    const role = target.getAttribute('data-role')
    if (role === 'master') {
      await selectRows(target.checked, true, target.getAttribute('data-pool') || 'gpt')
    } else if (role === 'row') {
      toggleRow(target.getAttribute('data-name') || '', target.checked)
    }
  }
}

function onInput (event) {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const input = target.getAttribute('data-input')
  if (input === 'filter') {
    state.filter = target.value
    bus.renderTable()
    return
  }
  if (input === 'gpt-partition') {
    state.gpt.partition = target.value
  }
  if (input === 'adb-remote') {
    state.adbTools.remotePath = target.value
  }
  if (input === 'adb-pull-remote') {
    state.adbTools.pullRemote = target.value
  }
  if (input === 'adb-log-lines') {
    state.adbTools.logLines = Math.max(100, Math.min(5000, Number(target.value) || 2000))
  }
}

async function onKeyDown (event) {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const input = target.getAttribute('data-input')
  if (input === 'gpt-partition' && event.key === 'Enter') {
    event.preventDefault()
    await saveGptPartition(target.value)
    await readGpt()
    return
  }
  if (input === 'gpt-partition' && event.key === 'Escape') {
    target.value = state.gpt.partition || 'pgpt'
    return
  }
  if (input === 'filter' && event.key === 'Escape') {
    state.filter = ''
    target.value = ''
    bus.renderTable()
  }
}

function setFlashMode (mode) {
  if (!['download', 'upgrade', 'format'].includes(mode)) return
  if (state.flash) state.flash.mode = mode
  const label = FLASH_MODES.find((item) => item.id === mode)?.label || mode
  logOk(`Flash method set to ${label}.`)
  setHint(`Flash method: ${label}`)
  bus.renderOperation()
}

async function onClick (event) {
  const target = event.target
  if (!(target instanceof HTMLElement)) return
  const tabButton = target.closest('[data-tab]')
  if (tabButton && !target.closest('[data-act]')) {
    switchTab(tabButton.getAttribute('data-tab') || '')
    return
  }
  const subButton = target.closest('[data-subtab]')
  if (subButton && !target.closest('[data-act]')) {
    switchSubTab(subButton.getAttribute('data-subtab') || '')
    return
  }
  const button = target.closest('[data-act]')
  if (!button) return
  if (button.hasAttribute('disabled')) {
    /* A press must never vanish: say why the button is inert right now. */
    logWarn('That button is inactive at the moment — finish or stop the current operation first.')
    return
  }
  const act = button.getAttribute('data-act')
  if (!act) return
  logDim(`Action received: ${act}.`)

  const guarded = ['read', 'erase', 'write', 'flash', 'boot-info']
  if (guarded.includes(act)) {
    /* Plan readiness (device wait, scatter and GPT checks) is enforced inside
       the operation itself so a missing device triggers the TMT-style wait
       instead of an instant toast. Only a running operation blocks here. */
    if (isBusy()) return busyToast()
  }

  switch (act) {
    case 'about-open': {
      const overlay = $('#aboutOverlay')
      if (overlay) overlay.hidden = false
      return
    }
    case 'about-close': {
      const overlay = $('#aboutOverlay')
      if (overlay) overlay.hidden = true
      return
    }
    case 'about-github': {
      logInfo('Project GitHub opens in the default browser.')
      await window.api.openExternal('https://github.com/gopinqth12/Shelby-portable-Tool-AdvancedMTK-Flashing-Recovery-Utility')
      return
    }
    case 'win-min': await api().win.minimize(); return
    case 'win-max': await api().win.toggleMaximize(); return
    case 'win-close': await api().win.close(); return

    case 'refresh-ports':
      await scanForDevice({ timeoutMs: 20000, silent: false })
      return

    case 'browse-da': await browseFile('da'); return
    case 'browse-auth': await browseFile('auth'); return
    case 'browse-scatter': await browseFile('scatter'); return
    case 'browse-preloader': await browseFile('preloader'); return
    case 'clear-da': await clearFile('da'); return
    case 'clear-auth': await clearFile('auth'); return
    case 'clear-scatter': await clearFile('scatter'); return
    case 'clear-preloader': await clearFile('preloader'); return

    case 'browse-output': {
      const directory = await api().openDir({
        title: 'Choose an output folder',
        defaultPath: state.output || state.info?.userDir || undefined,
      })
      if (directory) {
        await saveOutput(directory)
        logInfo(`Output folder: ${directory}`)
        bus.render()
      }
      return
    }
    case 'open-output':
      if (!state.output) return
      {
        const error = await api().openPath(state.output)
        if (error) toast('error', 'Folder could not be opened', String(error))
      }
      return

    case 'toggle-device-details': {
      const open = !document.body.classList.contains('show-device-details')
      document.body.classList.toggle('show-device-details', open)
      button.setAttribute('aria-expanded', open ? 'true' : 'false')
      button.textContent = open ? 'Hide details' : 'All details'
      button.title = open ? 'Show only the main device fields' : 'Show every device field'
      return
    }
    case 'log-copy': {
      const text = exportLogText()
      if (!text.trim()) {
        toast('warn', 'Log is empty', 'There is nothing to copy yet.')
        return
      }
      try {
        await navigator.clipboard.writeText(text)
      } catch {
        const area = document.createElement('textarea')
        area.value = text
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        area.remove()
      }
      toast('ok', 'Execution log copied', `${text.split(/\r?\n/).length} lines copied to the clipboard.`)
      return
    }
    case 'log-save': {
      const text = exportLogText()
      if (!text.trim()) {
        toast('warn', 'Log is empty', 'There is nothing to save yet.')
        return
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const target = await api().saveFile({
        title: 'Save the execution log',
        defaultPath: `${state.info?.logDir || state.info?.userDir || ''}\\shelby-log-${stamp}.txt`,
        filters: [{ name: 'Text log', extensions: ['txt', 'log'] }],
      })
      if (!target) return
      await api().writeText(target, text)
      logOk(`Execution log saved to ${target}`)
      toast('ok', 'Execution log saved', target)
      return
    }
    case 'log-clear':
      clearLog()
      logDim('Execution log cleared by the user.')
      return

    case 'reload-scatter':
      if (!state.scatter) return
      if (isBusy()) return busyToast()
      await loadScatter(state.scatter.path, { silent: false })
      bus.render()
      return

    case 'read-gpt':
      await readGpt()
      return
    case 'boot-info':
      await bootInfo()
      bus.renderOperation()
      return
    case 'reboot-da': {
      if (isBusy()) return busyToast()
      await rebootDa()
      bus.renderOperation()
      return
    }
    case 'read-gpt-details':
      // Reuse the on-screen table only when it came from the device table. A
      // GPT-only fallback must not be re-labelled as device-reported sizes.
      await readGpt({
        details: true,
        useCurrentTable: state.gpt.source === 'device-table',
        preserveSelection: true,
      })
      return
    case 'export-gpt':
      await exportGpt(button.getAttribute('data-format') || 'csv')
      return
    case 'clear-gpt':
      clearGpt()
      return
    case 'clear-filter':
      state.filter = ''
      bus.renderOperation()
      return
    case 'select-none':
      state.selection.clear()
      state.flashPick.clear()
      bus.renderOperation()
      bus.renderActions()
      return

    case 'detect-slot': {
      if (!state.connection || state.connection !== 'CONNECTED') {
        toast('warn', 'Not connected', 'Verify the DA connection before detecting the active slot.')
        return
      }
      const slot = await detectActiveSlot({ silent: false })
      if (slot) toast('ok', 'Active slot', `Slot ${slot} is reported by the device.`)
      else toast('warn', 'Slot not detected', 'The backend reported no active slot. Choose Slot A or Slot B manually.')
      bus.renderOperation()
      return
    }

    case 'browse-boot': await pickBootImage(); return
    case 'clear-boot':
      state.root.boot = ''
      state.root.bootStat = null
      state.root.bootValidation = null
      bus.renderOperation()
      bus.renderActions()
      return
    case 'browse-vbmeta': await pickVbmetaImage(); return
    case 'clear-vbmeta':
      state.root.vbmeta = ''
      state.root.vbmetaStat = null
      state.root.vbmetaValidation = null
      bus.renderOperation()
      bus.renderActions()
      return

    case 'browse-gsi': await pickGsiImage(); return
    case 'clear-gsi':
      state.gsi.image = ''
      state.gsi.imageStat = null
      state.gsi.imageValidation = null
      bus.renderOperation()
      bus.renderActions()
      return
    case 'browse-gsi-boot': await pickGsiBootImage(); return
    case 'clear-gsi-boot':
      state.gsi.boot = ''
      state.gsi.bootStat = null
      state.gsi.bootValidation = null
      bus.renderOperation()
      bus.renderActions()
      return
    case 'browse-gsi-vbmeta': await pickGsiVbmetaImage(); return
    case 'clear-gsi-vbmeta':
      state.gsi.vbmeta = ''
      state.gsi.vbmetaStat = null
      state.gsi.vbmetaValidation = null
      bus.renderOperation()
      bus.renderActions()
      return

    case 'reboot-fastbootd':
      await rebootToFastbootd()
      bus.renderOperation()
      return
    case 'refresh-fastboot':
      await refreshFastboot()
      bus.renderOperation()
      bus.renderActions()
      return

    case 'adb-refresh':
      await refreshAdbState({ quiet: false })
      return
    case 'meta-read-info':
      await readMetaInfo()
      return
    case 'adb-reboot':
      await rebootAdb(button.getAttribute('data-target') || '')
      return
    case 'adb-load-packages':
      await loadAdbPackages()
      return
    case 'adb-install':
      await pickAdbApk()
      return
    case 'adb-uninstall':
      await uninstallAdbPackage()
      return
    case 'adb-logcat':
      await saveAdbLogcat()
      return
    case 'adb-pick-push':
      await pickAdbPushFile()
      return
    case 'adb-push':
      await pushAdbFile()
      return
    case 'adb-pick-pull-folder':
      await pickAdbPullFolder()
      return
    case 'adb-pull':
      await pullAdbFile()
      return
    case 'fastboot-reboot':
      await fastbootReboot(button.getAttribute('data-target') || '')
      return

    case 'mtk-factory-frp': await factoryReset({ frp: true }); bus.renderOperation(); return
    case 'mtk-frp': await resetFrp(); bus.renderOperation(); return
    case 'mtk-unlock': await bootloaderOperation('unlock'); bus.renderOperation(); return
    case 'mtk-relock': await bootloaderOperation('lock'); bus.renderOperation(); return
    case 'mtk-slot-a': await switchSlot('a'); bus.renderOperation(); return
    case 'mtk-slot-b': await switchSlot('b'); bus.renderOperation(); return
    case 'mtk-nv-backup': await nvBackup(); bus.renderOperation(); return
    case 'mtk-nv-restore': await nvRestore(); bus.renderOperation(); return
    case 'mtk-nv-erase': await nvErase(); bus.renderOperation(); return
    case 'mtk-meta-brom': await rebootMeta({ preloader: false }); bus.renderOperation(); return
    case 'mtk-meta-pl': await rebootMeta({ preloader: true }); bus.renderOperation(); return
    case 'mtk-meta-adb': await adbToMeta(); bus.renderOperation(); return

    case 'mtk-anticrack': await seccfgOperation('unlock'); bus.renderOperation(); return
    case 'mtk-seccfg-lock': await seccfgOperation('lock'); bus.renderOperation(); return
    case 'mtk-da-slot-a': await daSwitchSlot('a'); bus.renderOperation(); return
    case 'mtk-da-slot-b': await daSwitchSlot('b'); bus.renderOperation(); return

    case 'fb-info': await fastbootReadInfo(); bus.renderOperation(); return
    case 'fb-reboot': await fastbootRebootTo('system'); bus.renderOperation(); return
    case 'fb-sideload': await fastbootRebootTo('sideload'); bus.renderOperation(); return
    case 'fb-unlock-flashing': await fastbootFlashing('unlock'); bus.renderOperation(); return
    case 'fb-unlock-oem': await fastbootOemUnlock(); bus.renderOperation(); return
    case 'fb-relock': await fastbootFlashing('lock', { oemFallback: false }); bus.renderOperation(); return
    case 'fb-erase-frp': await fastbootEraseFrp(); bus.renderOperation(); return
    case 'fb-factory-reset': await fastbootFactoryReset(); bus.renderOperation(); return
    case 'fb-erase-nv': await fastbootEraseNv(); bus.renderOperation(); return
    case 'fb-slot-a': await fastbootSetActive('a'); bus.renderOperation(); return
    case 'fb-slot-b': await fastbootSetActive('b'); bus.renderOperation(); return

    case 'stop':
      if (!isBusy() && state.scan.active) {
        cancelScan()
        return
      }
      if (!isBusy()) return
      {
        const confirmed = await confirmDialog({
          title: 'Stop the running operation?',
          message: 'The backend process will be terminated. A write or erase that has already started may leave the target partition in an incomplete state.',
          confirmText: 'Stop operation',
          cancelText: 'Keep running',
          danger: true,
        })
        if (confirmed) cancelActive()
      }
      return

    case 'read': await readPartitions(); bus.renderOperation(); return
    case 'erase': await erasePartitions(); bus.renderOperation(); return
    case 'write': await writePartition(); bus.renderOperation(); return
    case 'flash': await flashCurrent(); bus.renderOperation(); return
    case 'flash-mode': {
      if (isBusy()) return busyToast()
      setFlashMode(button.getAttribute('data-mode') || 'download')
      return
    }
    case 'conn-type': {
      const conn = button.getAttribute('data-conn') || 'auto'
      if (!['auto', 'preloader', 'brom'].includes(conn)) return
      state.options.connectionType = conn
      const label = conn === 'brom'
        ? 'BROM (bootrom handshake without the preloader file; a scatter flash still uses it)'
        : conn === 'preloader'
          ? 'Preloader (the handshake is pinned to a preloader file)'
          : 'Auto (plain handshake; the preloader file is only used by a scatter flash)'
      logOk(`Connection type set to ${label}.`)
      await saveOptions()
      bus.renderOptions()
      return
    }
    case 'install-drivers': {
      if (state.driversBusy) {
        toast('info', 'Drivers', 'The driver installer is already running.')
        return
      }
      const proceed = await confirmDialog({
        title: 'Install MediaTek USB drivers',
        message: 'Installs three packages: the MediaTek SP driver (VCOM port + Android WinUSB), the Penumbra WinUSB pack antumbra opens the device through, then the BROM port package. Windows asks for administrator approval once. Reconnect the phone afterwards so Windows binds the drivers.',
        confirmText: 'Install',
      })
      if (!proceed) {
        logInfo('Driver install cancelled.')
        return
      }
      state.driversBusy = true
      logInfo('Installing MediaTek USB drivers: SP driver, then the Penumbra WinUSB pack, then the BROM port package. Approve the Windows prompt.')
      try {
        const result = await api().drivers.install()
        if (result.skipped) {
          logOk('Every driver this tool uses is already installed — nothing was changed.')
        }
        for (const step of result.steps || []) {
          const code = Number(step.exit)
          if (code === 0) logOk(`${step.name} finished${step.note ? ` (${step.note})` : ' (exit 0)'}.`)
          else logWarn(`${step.name} returned exit ${code}${step.note || step.error ? `: ${step.note || step.error}` : ''}.`)
        }
        for (const note of result.notes || []) logInfo(note)
        const system = result.state?.system || {}
        const winusb = system.winusb || { staged: [], expected: [] }
        logOk(`Driver check: MediaTek port driver ${system.portDriver ? 'present' : 'missing'} · Android WinUSB ${system.adbDriver ? 'present' : 'missing'} · Penumbra WinUSB ${winusb.staged.length}/${winusb.expected.length} MediaTek ids · SP driver ${system.spFolder ? 'installed' : 'missing'}.`)
        if (winusb.ready) logOk(`antumbra can open the device: WinUSB is staged for ${winusb.staged.join(', ')}.`)
        if (result.ok) {
          toast('ok', 'Drivers ready', 'VCOM, ADB and WinUSB are installed. Reconnect the phone so Windows binds them.')
        } else {
          logWarn(result.reason || 'The driver set is incomplete on this machine.')
          toast('warn', 'Drivers', result.reason || 'The driver set is incomplete on this machine.')
        }
      } catch (error) {
        logError(`Driver install failed: ${error.message || error}`)
        toast('error', 'Driver install failed', String(error.message || error))
      } finally {
        state.driversBusy = false
      }
      return
    }
    default:
      logWarn(`No handler is registered for '${act}'.`)
  }
}

export function attachActions () {
  document.addEventListener('click', (event) => {
    onClick(event).catch((error) => {
      logInfo(`${error.message || error}`)
      toast('error', 'Action failed', String(error.message || error))
    })
  })
  document.addEventListener('change', (event) => {
    onChange(event).catch((error) => {
      toast('error', 'Action failed', String(error.message || error))
    })
  })
  document.addEventListener('input', onInput)
  document.addEventListener('keydown', (event) => {
    onKeyDown(event).catch(() => {})
  })

  document.addEventListener('dragover', (event) => event.preventDefault())
  document.addEventListener('drop', (event) => {
    event.preventDefault()
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.txt') || lower.endsWith('.xml')) {
      if (isBusy()) return busyToast()
      const path = file.path
      if (!path) {
        toast('warn', 'Drop not supported', 'Use the Browse button to select the scatter file.')
        return
      }
      loadScatter(path, { silent: false }).then((ok) => {
        if (ok) rememberFile('scatter', path)
        bus.render()
      })
    } else {
      toast('warn', 'Unsupported file', 'Drop a MediaTek scatter .txt or .xml file, or use the Browse buttons.')
    }
  })

  window.addEventListener('beforeunload', () => {
    if (isBusy()) cancelActive()
  })
}

export const ACTION_HELPERS = { $, refreshAndroidInfo, setProgress }

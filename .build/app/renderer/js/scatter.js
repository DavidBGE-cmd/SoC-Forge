'use strict'

import { state } from './state.js'
import { bus } from './bus.js'
import { logInfo, logOk, logWarn, logError, logDim } from './log.js'
import { basename, formatBytes, joinPath } from './format.js'
import { toast } from './modal.js'

export async function loadScatter (file, { silent = false } = {}) {
  if (!file) return false
  try {
    const parsed = await window.api.scatter.parse(file)
    state.scatter = parsed
    state.scatterError = ''
    state.selection.clear()
    if (!silent) {
      logOk(`Loaded ${basename(file)} — ${parsed.entries.length} partitions, storage ${storageText(parsed.meta)}.`)
      if (parsed.meta.platform && parsed.meta.platform !== 'N/A') logInfo(`Platform ${parsed.meta.platform} · project ${parsed.meta.project || 'N/A'}.`)
      if (parsed.meta.extraLayouts?.length) {
        logInfo(`Vendor scatter also carries a ${parsed.meta.extraLayouts.join(' and ')} layout — the ${parsed.meta.storage} layout is used, matching the first storage declared in the file.`)
      }
      if (parsed.meta.preloaderCount) logInfo(`${parsed.meta.preloaderCount} preloader entr${parsed.meta.preloaderCount === 1 ? 'y is' : 'ies are'} listed in the firmware table; they write in Firmware upgrade / Format + Download, never in Download only.`)
      if (parsed.meta.missing) logWarn(`${parsed.meta.missing} downloadable image${parsed.meta.missing === 1 ? ' is' : 's are'} missing next to the scatter file.`)
      for (const issue of parsed.issues.slice(0, 12)) {
        logWarn(issue.message)
      }
      if (parsed.issues.length > 12) logWarn(`${parsed.issues.length - 12} more validation messages are available in the table.`)
    }
    bus.render()
    return true
  } catch (error) {
    state.scatter = null
    state.scatterError = String(error.message || error)
    state.selection.clear()
    logError(state.scatterError)
    toast('error', 'Scatter could not be loaded', state.scatterError)
    bus.render()
    return false
  }
}

export function clearScatter () {
  state.scatter = null
  state.scatterError = ''
  state.selection.clear()
  logDim(`Scatter cleared.`)
  bus.render()
}

export function storageText (meta) {
  if (!meta) return 'N/A'
  if (meta.storage === 'MIXED') return 'eMMC + UFS'
  return window.ShelbyValidation.storageLabel(meta.storage)
}

/* The firmware table shows EVERY partition row the scatter carries — nothing
   is hidden. The flash mode (and per-row ticks) decide what FLASH writes. */
export function firmwareEntries () {
  return state.scatter ? state.scatter.entries.slice() : []
}

export function allEntries () {
  return state.scatter ? state.scatter.entries : []
}

export function flashModeValue () {
  return (state.flash && state.flash.mode) || 'download'
}

export function entryStatus (entry) {
  const mode = flashModeValue()
  if (entry.isPreloader) {
    return mode === 'download'
      ? { text: 'Preloader · skips Download only', tone: 'dim' }
      : { text: 'Preloader · whole-firmware write', tone: 'green' }
  }
  if (!entry.download) return { text: 'Not downloadable', tone: 'dim' }
  if (isDataLike(entry.name)) {
    return mode === 'upgrade'
      ? ({ text: 'Ready (upgrade)', tone: 'green' })
      : { text: 'Userdata · skipped here', tone: 'dim' }
  }
  if (!entry.file) return { text: 'No image name', tone: 'red' }
  if (!entry.exists) return { text: 'Image missing', tone: 'red' }
  if (!entry.fileSize) return { text: 'Empty image', tone: 'red' }
  if (entry.size > 0 && entry.fileSize > entry.size) return { text: 'Larger than partition', tone: 'red' }
  return { text: 'Ready', tone: 'green' }
}

function isDataLike (name) {
  return /^userdata$/i.test(String(name || '').replace(/_[ab]$/i, ''))
}

export function entryProtected (entry) {
  return entry.isPreloader || window.ShelbyValidation.isProtectedPartition(entry.name).protected
}

export function scatterTotalBytes (entries = firmwareEntries()) {
  return entries.reduce((sum, entry) => sum + (Number(entry.fileSize) || 0), 0)
}

export async function buildFirmwareScatter (writeRows = firmwareEntries()) {
  if (!state.scatter) throw new Error('No scatter file is loaded.')
  const rows = Array.isArray(writeRows) && writeRows.length ? writeRows : firmwareEntries()
  const selected = rows
    .filter((entry) => entry.download && entry.exists && entry.fileSize > 0 && entry.size > 0 && entry.fileSize <= entry.size)
    .map((entry) => entry.index)
  if (!selected.length) throw new Error('No valid firmware partitions are available to write.')
  const destination = joinPath(state.info?.tmp || '', `firmware-${Date.now()}.xml`)
  const result = await window.api.scatter.build({
    sourcePath: state.scatter.path,
    selectedIndexes: selected,
    destinationPath: destination,
    absolutePaths: true,
  })
  logInfo(`Prepared a trimmed scatter with ${result.selectedCount} partitions for the write.`)
  return result.path
}

export function formatEntrySize (value) {
  return value ? formatBytes(value) : 'N/A'
}

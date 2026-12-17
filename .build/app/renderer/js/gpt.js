'use strict'

import { state } from './state.js'
import { bus } from './bus.js'
import { logInfo, logOk, logWarn, logError, logDim } from './log.js'
import { base64ToBytes, fileStamp, formatBytes, formatNumber, joinPath, safeFileName, unique } from './format.js'
import { toast } from './modal.js'
import { runAntumbra, isBusy } from './jobs.js'
import { requireConnection, markDisconnected } from './device.js'
import { saveGptPartition } from './settings.js'

function gptApi () {
  return window.ShelbyGpt
}

export function gptPartitionName () {
  return (state.gpt.partition || 'pgpt').trim() || 'pgpt'
}

function installGpt (entries, meta, { previousSelection, partition, path, source }) {
  state.gpt.entries = entries
  state.gpt.meta = meta
  state.gpt.path = path
  state.gpt.source = source
  state.gpt.partition = partition
  state.gpt.readAt = Date.now()
  state.gpt.error = ''
  state.gpt.loading = false
  state.outputResults = []

  const names = new Set(entries.map((entry) => entry.name))
  state.selection = previousSelection.size
    ? new Set(Array.from(previousSelection).filter((name) => names.has(name)))
    : new Set()

  bus.render()
}

function sizeTotal (entries) {
  return (entries || []).reduce((sum, entry) => sum + (Number(entry.size) || 0), 0)
}

export async function readGpt ({ preserveSelection = false, silent = false, details = false, useCurrentTable = false } = {}) {
  if (state.gpt.loading) return false
  if (!(await requireConnection('Reading the partition table'))) return false
  if (isBusy()) {
    toast('warn', 'Operation in progress', 'Wait for the current operation to finish before reading the GPT.')
    return false
  }

  const previousSelection = preserveSelection ? new Set(state.selection) : new Set()
  const candidates = unique([gptPartitionName(), 'pgpt', 'gpt'])
  state.gpt.loading = true
  state.gpt.error = ''
  bus.render()

  // The backend's own partition table is the authoritative source for byte
  // sizes. It is queried first so the table is still usable when uploading and
  // parsing the GPT partition is not possible on a particular device.
  let table = { partitions: [], issues: [] }
  let tableError = ''
  if (useCurrentTable && state.gpt.entries.length) {
    table.partitions = state.gpt.entries.map((entry) => ({
      name: entry.name,
      address: Number.isFinite(Number(entry.start)) ? Number(entry.start) : 0,
      size: Number(entry.size) || 0,
      section: entry.section || '',
    }))
    if (!silent) logInfo(`Reusing the ${table.partitions.length} partitions already on screen; the table is not read again.`)
  } else {
    if (!silent) logInfo('Querying the device partition table (device pgpt)…')
    try {
      const result = await runAntumbra(['pgpt'], [], {
        name: 'Read device partition table',
        progressLabel: 'Reading partition table',
        timeoutMs: 120000,
      })
      if (result.cancelled) {
        state.gpt.loading = false
        state.gpt.error = 'The partition-table read was stopped by the user.'
        logWarn(`${state.gpt.error}`)
        bus.render()
        return false
      }
      if (result.code === 0) {
        table = gptApi().parsePgptOutput(result.lines)
        for (const issue of table.issues.slice(0, 6)) logWarn(`${issue}`)
        if (!table.partitions.length) {
          tableError = 'The backend returned no parsable partitions.'
          logWarn(`device pgpt: ${tableError}`)
        } else {
          logOk(`Device table: ${table.partitions.length} partitions, ${formatBytes(sizeTotal(table.partitions))} total.`)
        }
      } else {
        tableError = result.lines.slice(-3).join(' ').trim() || 'The device partition-table query failed.'
        logWarn(`The device partition table could not be read. ${tableError}`)
        if (/disconnect|removed|usb.*(lost|gone)/i.test(result.lines.join('\n'))) {
          state.gpt.loading = false
          state.gpt.error = 'The device disconnected while reading the partition table.'
          markDisconnected(state.gpt.error)
          bus.render()
          return false
        }
      }
    } catch (error) {
      tableError = String(error.message || error)
      logWarn(`The device partition table could not be read: ${tableError}`)
    }
  }

  // Show the device-reported table as soon as the device pgpt query returns. This
  // is the fast path: names, addresses and byte sizes are available after a single
  // backend handshake, so the user does not wait for the optional GPT upload
  // before seeing the partition list.
  let quickInstalled = false
  if (table.partitions.length) {
    const names = new Set(table.partitions.map((row) => String(row.name).toLowerCase()))
    const cached = state.gpt.entries.filter((entry) => entry.first != null && names.has(String(entry.name).toLowerCase()))
    const quick = gptApi().mergePgptEntries(cached, table.partitions)
    if (state.gpt.path && state.gpt.source === 'device') await window.api.remove(state.gpt.path).catch(() => {})
    installGpt(quick.entries, {
      valid: true,
      sectorSize: 0,
      count: quick.entries.length,
      headerOffset: -1,
      entriesOffset: -1,
      entryCount: quick.entries.length,
      entrySize: 0,
      totalSectors: 0,
      issues: [...table.issues, ...quick.issues],
      pgptCount: table.partitions.length,
      sizeSource: 'device',
      metadataPending: details,
    }, {
      previousSelection,
      partition: gptPartitionName(),
      path: '',
      source: 'device-table',
    })
    quickInstalled = true
    for (const issue of quick.issues.slice(0, 6)) logWarn(`${issue}`)
    if (!details) {
      state.gpt.meta = { ...(state.gpt.meta || {}), metadataPending: false }
      await saveGptPartition(state.gpt.partition || gptPartitionName())
      bus.render()
      if (!silent) logOk(`${quick.entries.length} partitions loaded from the device table. Sizes are device-reported; use Details for GPT type and attribute metadata.`)
      return true
    }
    if (!silent) logOk(`${quick.entries.length} partitions available now. Reading GPT metadata…`)
  }

  // Uploading the GPT partition provides type GUIDs, attributes and LBA
  // geometry. This is only done when Details is requested, or when the device
  // table was unavailable, so the normal READ GPT path stays fast.
  let parsed = null
  let parsedName = ''
  let parsedPath = ''
  let lastError = tableError

  for (const name of candidates) {
    const target = joinPath(state.info?.tmp || '', `gpt-${Date.now()}-${safeFileName(name, 'pgpt')}.bin`)
    if (!silent) logInfo(`Reading partition '${name}' from the device for GPT metadata…`)
    let result
    try {
      result = await runAntumbra(['upload', name, target], {
        name: `Read GPT (${name})`,
        progressLabel: `Reading GPT (${name})`,
        timeoutMs: 180000,
      })
    } catch (error) {
      lastError = String(error.message || error)
      logWarn(`${name}: ${lastError}`)
      break
    }
    if (result.cancelled) {
      lastError = 'The GPT read was stopped by the user.'
      logWarn(`${lastError}`)
      break
    }
    if (result.code !== 0) {
      lastError = result.lines.slice(-3).join(' ').trim() || `The backend could not read '${name}'.`
      logWarn(`Partition '${name}' could not be read. ${lastError}`)
      if (/disconnect|removed|usb.*(lost|gone)/i.test(result.lines.join('\n'))) {
        await window.api.remove(target).catch(() => {})
        markDisconnected('The device disconnected while reading the GPT.')
        break
      }
      await window.api.remove(target).catch(() => {})
      continue
    }

    const stat = await window.api.stat(target)
    if (!stat.exists || stat.size === 0) {
      lastError = `The backend reported success but wrote no data for '${name}'.`
      logWarn(`${lastError}`)
      await window.api.remove(target).catch(() => {})
      continue
    }

    try {
      const base64 = await window.api.readBase64(target)
      parsed = gptApi().parseGptBuffer(base64ToBytes(base64))
      parsedName = name
      parsedPath = target
      break
    } catch (error) {
      lastError = String(error.message || error)
      logWarn(`'${name}' was uploaded but is not a parsable GPT: ${lastError}`)
      await window.api.remove(target).catch(() => {})
    }
  }

  if (parsed) {
    const merged = gptApi().mergePgptEntries(parsed.entries, table.partitions)
    const issues = [...parsed.meta.issues, ...merged.issues]
    if (state.gpt.path && state.gpt.source === 'device') await window.api.remove(state.gpt.path).catch(() => {})
    installGpt(merged.entries, {
      ...parsed.meta,
      count: merged.entries.length,
      issues,
      pgptCount: table.partitions.length,
      sizeSource: table.partitions.length ? 'device' : 'gpt',
      metadataPending: false,
    }, {
      previousSelection,
      partition: parsedName,
      path: parsedPath,
      source: 'device',
    })
    await saveGptPartition(parsedName)

    if (table.partitions.length) {
      logOk(`${merged.entries.length} partitions loaded. Sizes are reported by the device table; GPT metadata supplied type and attribute details.`)
    } else {
      logOk(`${merged.entries.length} partitions parsed from '${parsedName}' (${parsed.meta.sectorSize}-byte sectors). Sizes are calculated from the GPT entries.`)
    }
    for (const issue of issues.slice(0, 6)) logWarn(`${issue}`)
    if (issues.length > 6) logWarn(`${issues.length - 6} more GPT/size warnings.`)
    return true
  }

  if (table.partitions.length) {
    if (quickInstalled && state.gpt.entries.length) {
      state.gpt.meta = {
        ...(state.gpt.meta || {}),
        metadataPending: false,
        issues: state.gpt.meta?.issues || table.issues,
      }
      bus.render()
      logWarn(`Keeping the ${state.gpt.entries.length} device-reported partitions; GPT metadata could not be read.`)
      return true
    }
    const merged = gptApi().mergePgptEntries([], table.partitions)
    const issues = [...table.issues, ...merged.issues]
    if (state.gpt.path && state.gpt.source === 'device') await window.api.remove(state.gpt.path).catch(() => {})
    installGpt(merged.entries, {
      valid: true,
      sectorSize: 0,
      count: merged.entries.length,
      headerOffset: -1,
      entriesOffset: -1,
      entryCount: merged.entries.length,
      entrySize: 0,
      totalSectors: 0,
      issues,
      pgptCount: table.partitions.length,
      sizeSource: 'device',
      metadataPending: false,
    }, {
      previousSelection,
      partition: state.gpt.partition || gptPartitionName(),
      path: '',
      source: 'device-table',
    })
    await saveGptPartition(state.gpt.partition || gptPartitionName())

    logOk(`${merged.entries.length} partitions loaded from the device table. Names, addresses and sizes are device-reported; GPT metadata could not be parsed.`)
    for (const issue of issues.slice(0, 6)) logWarn(`${issue}`)
    if (issues.length > 6) logWarn(`${issues.length - 6} more table warnings.`)
    return true
  }

  if (state.gpt.path && state.gpt.source === 'device') await window.api.remove(state.gpt.path).catch(() => {})
  state.gpt.entries = []
  state.gpt.meta = null
  state.gpt.path = ''
  state.gpt.source = ''
  state.gpt.readAt = 0
  state.gpt.error = lastError || 'No GPT partition could be read.'
  state.gpt.loading = false
  if (!preserveSelection) state.selection.clear()
  logError(`${state.gpt.error}`)
  toast('error', 'GPT could not be read', `${state.gpt.error} The partition name may differ; set it in PGPT Mode.`)
  bus.render()
  return false
}

export function gptEntryByName (name) {
  const target = String(name || '').toLowerCase()
  return state.gpt.entries.find((entry) => entry.name.toLowerCase() === target) || null
}

export function gptEntryProtected (entry) {
  return window.ShelbyValidation.isProtectedPartition(entry.name)
}

export function gptSummary () {
  if (!state.gpt.entries.length) return 'No GPT loaded'
  const meta = state.gpt.meta || {}
  const total = sizeTotal(state.gpt.entries)
  const parts = [`${state.gpt.entries.length} partitions`]
  if (total > 0) parts.push(formatBytes(total))
  if (meta.metadataPending) parts.push('reading GPT details')
  else if (meta.sectorSize) parts.push(`${meta.sectorSize}-byte sectors`)
  else parts.push('device-reported sizes')
  parts.push(state.gpt.partition || 'pgpt')
  return parts.join(' · ')
}

export function filteredGptEntries () {
  const query = String(state.filter || '').trim().toLowerCase()
  if (!query) return state.gpt.entries
  return state.gpt.entries.filter((entry) => entry.name.toLowerCase().includes(query) || String(entry.index).includes(query))
}

export async function exportGpt (format = 'csv') {
  if (!state.gpt.entries.length) {
    toast('warn', 'No partition table', 'Read the GPT before exporting a report.')
    return
  }
  const extension = format === 'txt' ? 'txt' : 'csv'
  const defaultPath = joinPath(state.output || state.info?.tmp || '', `gpt-report-${fileStamp()}.${extension}`)
  const file = await window.api.saveFile({
    title: `Export GPT report (${extension.toUpperCase()})`,
    defaultPath,
    filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
  })
  if (!file) return
  let text
  if (extension === 'csv') {
    text = gptApi().toCsv(state.gpt.entries)
  } else {
    const meta = state.gpt.meta || {}
    const value = (item) => (item == null || item === '' ? 'N/A' : item)
    const source = meta.sizeSource === 'device'
      ? 'device partition table (device pgpt)'
      : meta.sizeSource === 'gpt' ? 'GPT entry LBAs' : 'N/A'
    const lines = [
      'SoC-Forge v3.0.1.0 — GPT report',
      `Generated: ${new Date().toISOString()}`,
      `Source partition: ${state.gpt.partition || 'N/A'}`,
      `Table source: ${state.gpt.source === 'device-table' ? 'device partition table' : 'uploaded GPT'}`,
      `Sector size: ${meta.sectorSize || 'N/A'}`,
      `Size source: ${source}`,
      `Entries: ${state.gpt.entries.length}`,
      `Total size: ${formatBytes(sizeTotal(state.gpt.entries))}`,
      `Total sectors: ${meta.totalSectors || 'N/A'}`,
      `Device: ${state.device.brand || 'N/A'} ${state.device.model || ''}`.trim(),
      '',
      ['Index', 'Name', 'Type', 'Section', 'Start', 'First LBA', 'Last LBA', 'Size', 'Size bytes', 'Size source', 'Attributes'].join('\t'),
      ...state.gpt.entries.map((entry) => [
        entry.index,
        entry.name,
        entry.typeName,
        entry.section || 'N/A',
        value(entry.start),
        value(entry.first),
        value(entry.last),
        formatBytes(entry.size),
        value(entry.size),
        entry.sizeSource || 'N/A',
        entry.attributes || '',
      ].join('\t')),
    ]
    text = lines.join('\r\n')
  }
  try {
    await window.api.writeText(file, text)
    logOk(`Report exported to ${file}`)
    toast('ok', 'GPT report exported', file)
  } catch (error) {
    logError(`Export failed: ${error.message || error}`)
    toast('error', 'Export failed', String(error.message || error))
  }
}

export function clearGpt () {
  state.gpt.entries = []
  state.gpt.meta = null
  state.gpt.path = ''
  state.gpt.source = ''
  state.gpt.error = ''
  state.gpt.readAt = 0
  state.selection.clear()
  logDim('Partition table cleared.')
  bus.render()
}

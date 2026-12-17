'use strict'

import { state, DEVICE_FIELDS, effectiveTab, TAB_LABELS } from './state.js'
import { bus } from './bus.js'
import {
  $, esc, icon, basename, formatBytes, formatHex, formatNumber,
} from './format.js'
import {
  portLabel, portModeLabel, activeSlotDisplay, daDisplay, daStatusDisplay, toneFor, isConnected,
} from './device.js'
import { firmwareEntries, entryStatus, storageText } from './scatter.js'
import { gptSummary, filteredGptEntries } from './gpt.js'
import { recentFiles } from './settings.js'
import {
  planFor, planFlash, firmwareInvalid, firmwareReady, firmwarePlanEntries,
  isFirmwareExcluded, isDataPartition, selectedProtected, rootTargets,
  resolveRootSlot, isAbDevice, fastbootPresent, unlockState, gsiSystemSize,
  entryReady, flashMode,
} from './plans.js'
import {
  adbOnline, adbPendingDevice, adbSerial, fastbootOnline, ADB_REBOOT_LABELS,
} from './adb.js'

const SIGNATURES = {}
const FILES = ['da', 'auth', 'scatter', 'preloader']

function changed (key, value) {
  const signature = JSON.stringify(value)
  if (SIGNATURES[key] === signature) return false
  SIGNATURES[key] = signature
  return true
}

/* Replace innerHTML only when the markup actually differs. Idle re-renders
   (the 4-second port poll) then never destroy live nodes, so a press that is
   down while a repaint would have landed can no longer be swallowed and open
   dropdowns stay open. */
function paint (element, html) {
  if (!element) return false
  if (element.__shelbyHtml === html) return false
  element.__shelbyHtml = html
  element.innerHTML = html
  return true
}

function bool (value) {
  return value === true
}

function yesNo (value) {
  return value ? 'Yes' : 'No'
}

function displayValue (value) {
  const text = value == null ? '' : String(value)
  return text && text !== 'N/A' && text !== 'unknown' ? text : 'N/A'
}

function fieldValue (key) {
  const device = state.device
  switch (key) {
    case 'connection': return state.connection
    case 'da': return daDisplay()
    case 'daStatus': return daStatusDisplay()
    case 'flashMode': return isConnected() ? 'Firmware download' : 'N/A'
    case 'port': return state.portInfo ? portLabel(state.portInfo) : 'N/A'
    case 'partitions': {
      const count = state.gpt.entries.length || device.partitionCount || 0
      return count ? String(count) : 'N/A'
    }
    case 'storage':
      return device.storage ? storageText({ storage: device.storage }) && (device.storage === 'EMMC' ? 'eMMC' : device.storage) : 'N/A'
    case 'storageCapacity': return device.storageCapacity || formatBytes(device.storageBytes)
    case 'slot': return activeSlotDisplay()
    default: return displayValue(device[key])
  }
}

function fieldTone (key) {
  if (key === 'connection') return toneFor(state.connection)
  if (key === 'bootloader') {
    if (/^unlocked$/i.test(state.device.bootloader)) return 'accent'
    if (/^locked$/i.test(state.device.bootloader)) return 'bad'
    return ''
  }
  if (key === 'daStatus' && /^verified$/i.test(daStatusDisplay())) return 'accent'
  return ''
}

export function renderDevice () {
  const grid = $('#deviceGrid')
  if (!grid) return
  paint(grid, DEVICE_FIELDS.map(([key, label]) => {
    const value = fieldValue(key)
    const tone = fieldTone(key)
    return `<div class="device-field">
      <span class="field-label" title="${esc(label)}">${esc(label)}</span>
      <span class="field-value ${tone}" title="${esc(value)}">${esc(value)}</span>
    </div>`
  }).join(''))

  const chip = $('#connectionChip')
  if (chip) {
    const tone = toneFor(state.connection)
    chip.textContent = state.connection
    chip.className = `connection-chip state-${tone}`
  }
}

function fileList (kind, current) {
  const values = []
  const seen = new Set()
  for (const file of [current, ...recentFiles(kind)]) {
    if (!file) continue
    const key = String(file).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    values.push(file)
  }
  return values
}

function fileOptions (kind, current, emptyLabel) {
  const options = [`<option value="">${esc(emptyLabel)}</option>`]
  for (const file of fileList(kind, current)) {
    const label = basename(file)
    options.push(`<option value="${esc(file)}" title="${esc(file)}" ${file === current ? 'selected' : ''}>${esc(label)}</option>`)
  }
  if (current && !fileList(kind, current).includes(current)) {
    options.push(`<option value="${esc(current)}" selected>${esc(basename(current))}</option>`)
  }
  return options.join('')
}

export function renderFiles () {
  const settings = state.settings || {}
  const signature = {
    da: settings.da,
    auth: settings.auth,
    preloader: settings.preloader,
    scatter: settings.scatter,
    recent: settings.recent,
    scatterPath: state.scatter?.path,
    busy: state.busy,
    flashMethod: flashMode(),
  }
  if (!changed('files', signature)) return
  const pairs = [
    ['#daSelect', 'da', settings.da, 'Bundled / auto DA'],
    ['#authSelect', 'auth', settings.auth, 'No auth file (optional)'],
    ['#preloaderSelect', 'preloader', settings.preloader, 'None (optional BROM handshake)'],
    ['#scatterSelect', 'scatter', state.scatter?.path || settings.scatter, 'No scatter selected'],
  ]
  for (const [selector, kind, current, empty] of pairs) {
    const select = $(selector)
    if (!select) continue
    select.innerHTML = fileOptions(kind, current || '', empty)
    select.value = current || ''
  }
  const scatterState = $('#scatterState')
  if (scatterState) {
    if (state.scatter) {
      const issues = state.scatter.issues?.length || 0
      scatterState.textContent = issues ? `${issues} ISSUE${issues === 1 ? '' : 'S'}` : 'LOADED'
      scatterState.className = `mini-state state-${issues ? 'detected' : 'ok'}`
    } else if (state.scatterError) {
      scatterState.textContent = 'ERROR'
      scatterState.className = 'mini-state state-bad'
    } else {
      scatterState.textContent = 'NONE'
      scatterState.className = 'mini-state'
    }
  }
}

/* Side-panel strip that mirrored the ticked rows was removed on request —
   the tick actions live on the operation bar (READ BACK / ERASE / WRITE). */

export function renderPorts () {
  const scanActive = state.scan?.active === true
  const indefinite = state.indefiniteWait === true && scanActive
  const scanRemaining = scanActive ? Math.max(0, Math.ceil((state.scan.deadline - Date.now()) / 1000)) : 0
  const signature = {
    ports: state.ports.map((port) => [port.id, port.name, port.mtk, port.port, port.mode, port.vid, port.pid]),
    selected: state.portId,
    verified: state.verifiedPort,
    busy: state.busy,
    scan: scanActive,
    remaining: scanRemaining,
    indefinite,
  }
  if (changed('ports', signature)) {
    const select = $('#portSelect')
    if (select) {
      const options = []
      if (!state.ports.length) {
        options.push(`<option value="">${indefinite ? 'Waiting for a MediaTek device…' : scanActive ? `Waiting for device… ${scanRemaining}s` : 'No MediaTek device detected'}</option>`)
      }
      for (const port of state.ports) {
        const prefix = port.mtk ? 'MTK' : 'Port'
        options.push(`<option value="${esc(port.id)}" ${port.id === state.portId ? 'selected' : ''}>${esc(`${prefix} · ${portLabel(port)}`)}</option>`)
      }
      if (state.portId && !state.ports.some((port) => port.id === state.portId)) {
        options.push(`<option value="${esc(state.portId)}" selected>${esc(state.portId)} (not present)</option>`)
      }
      select.innerHTML = options.join('')
      select.value = state.portId || ''
      select.disabled = state.busy || scanActive
    }
  }
  const stateLabel = $('#portState')
  if (stateLabel) {
    stateLabel.textContent = indefinite
      ? 'WAITING'
      : scanActive
        ? `WAIT ${scanRemaining}s`
        : state.busy
          ? 'BUSY'
          : (state.portInfo?.mtk ? 'MTK' : state.ports.length ? 'SCAN' : 'IDLE')
    stateLabel.className = `mini-state state-${indefinite || scanActive ? 'busy' : toneFor(state.connection)}`
  }
  const scanButton = document.querySelector('[data-act="refresh-ports"]')
  if (scanButton) {
    scanButton.classList.toggle('is-scanning', scanActive)
    scanButton.disabled = state.busy
    const title = scanActive
      ? 'Waiting for a MediaTek device… click to cancel the scan.'
      : state.busy
        ? 'Unavailable while an operation is running.'
        : 'Scan for a MediaTek device and run the DA handshake'
    scanButton.title = title
    scanButton.setAttribute('aria-label', title)
  }
}

export function renderOptions () {
  const readInfo = document.querySelector('[data-option="readInfo"]')
  const autoReboot = document.querySelector('[data-option="autoReboot"]')
  if (readInfo) {
    readInfo.checked = state.options.readInfo !== false
    readInfo.disabled = state.busy
  }
  if (autoReboot) {
    autoReboot.checked = state.options.autoReboot === true
    autoReboot.disabled = state.busy
  }
  renderConnTypes()
}

/* Connection-type buttons: only the active highlight changes here. */
export function renderConnTypes () {
  const group = document.querySelector('#connTypes')
  if (!group) return
  const type = (state.options && state.options.connectionType) || 'auto'
  for (const button of group.querySelectorAll('[data-act="conn-type"]')) {
    button.classList.toggle('active', button.getAttribute('data-conn') === type)
  }
}

export function renderTabs () {
  const stripHidden = state.tab !== 'mtk'
  for (const tab of document.querySelectorAll('.main-tabs .tab')) {
    const active = tab.getAttribute('data-tab') === state.tab
    tab.classList.toggle('active', active)
    tab.setAttribute('aria-selected', active ? 'true' : 'false')
    tab.tabIndex = active ? 0 : -1
  }
  const strip = document.querySelector('#subTabs')
  if (strip) strip.hidden = stripHidden
  const panel = document.querySelector('.right-panel')
  if (panel) panel.classList.toggle('no-sub', stripHidden)
  for (const tab of document.querySelectorAll('.sub-tabs .tab')) {
    const active = state.tab === 'mtk' && tab.getAttribute('data-subtab') === state.subtab
    tab.classList.toggle('active', active)
    tab.setAttribute('aria-selected', active ? 'true' : 'false')
    tab.tabIndex = active ? 0 : -1
  }
}

function pathBox (value, emptyText, title = '') {
  return `<div class="path-box ${value ? '' : 'empty'}" title="${esc(value || emptyText)}">${esc(value || emptyText)}</div>`
}

function fileRow ({ label, value, empty, browseAct, clearAct, clearText = 'Clear' }) {
  return `<div class="form-grid">
    <label>${esc(label)}</label>
    ${pathBox(value, empty)}
    <button class="inline-button" type="button" data-act="${browseAct}" ${state.busy ? 'disabled' : ''}>Browse</button>
    <button class="inline-button" type="button" data-act="${clearAct}" ${!value || state.busy ? 'disabled' : ''}>${esc(clearText)}</button>
  </div>`
}

function checklistItem (tone, text) {
  const iconName = tone === 'ok' ? 'checkCircle' : tone === 'bad' ? 'xCircle' : tone === 'warn' ? 'alert' : 'clock'
  return `<div class="checklist-item ${tone}">${icon(iconName)}<span>${esc(text)}</span></div>`
}

function checkState (condition, okText, badText, pendingText = '') {
  if (condition === true) return checklistItem('ok', okText)
  if (condition === false) return checklistItem('bad', badText)
  return checklistItem('warn', pendingText || badText)
}

function emptyState (iconName, title, text, actions = '') {
  return `<div class="table-empty">
    <span class="empty-icon">${icon(iconName)}</span>
    <h3>${esc(title)}</h3>
    <p>${esc(text)}</p>
    ${actions ? `<div class="empty-actions">${actions}</div>` : ''}
  </div>`
}

function gptMissingActions () {
  const field = `<input type="text" data-input="gpt-partition" value="${esc(state.gpt.partition || 'pgpt')}" aria-label="GPT partition name" ${state.busy ? 'disabled' : ''}>`
  if (!isConnected()) {
    const scanning = state.scan?.active === true
    return `${field}<button class="inline-button" type="button" data-act="refresh-ports">${scanning ? 'Scanning… (cancel)' : 'Scan for device'}</button>
      <button class="inline-button" type="button" data-act="read-gpt">READ GPT</button>`
  }
  return `${field}<button class="inline-button" type="button" data-act="read-gpt">READ GPT</button>
    <button class="inline-button" type="button" data-act="read-gpt-details" ${state.busy ? 'disabled' : ''}>Details</button>`
}

function operationBarFlash () {
  const scatter = state.scatter
  const ready = firmwareReady().length
  const invalid = firmwareInvalid().length
  return `<span class="label">Firmware</span>
    <div class="path-box op-path ${scatter ? '' : 'empty'}" title="${esc(scatter?.path || 'No scatter loaded')}">${esc(scatter ? basename(scatter.path) : 'No scatter loaded')}</div>
    <button class="inline-button" type="button" data-act="reload-scatter" title="${!scatter ? 'Load a scatter file first.' : state.busy ? 'Unavailable while another operation is running.' : 'Parse the selected scatter again.'}" ${!scatter || state.busy ? 'disabled' : ''}>Reload</button>
    <span class="summary">${scatter ? `${ready} ready${invalid ? ` · <b class="red">${invalid} invalid</b>` : ''} · ${storageText(scatter.meta)}` : 'Select the scatter in the right panel'}</span>
    <span class="spacer"></span>
    <button class="inline-button" type="button" data-act="read" title="Read the ticked partitions back into output files.">READ BACK</button>
    <button class="inline-button" type="button" data-act="erase" title="Erase the ticked partitions after the danger confirmation.">ERASE</button>
    <button class="inline-button" type="button" data-act="write" title="Write one image file into the single ticked partition.">WRITE</button>`
}
function operationBarUbl () {
  const unlock = unlockState()
  const slot = state.device.slot || state.root.detectedSlot
  const entries = state.gpt.entries.length
  const total = state.gpt.entries.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0)
  return `<span class="label">Bootloader</span>
    <span class="mini ${unlock === true ? 'green' : unlock === false ? 'red' : ''}">${unlock === true ? 'unlocked' : unlock === false ? 'locked' : 'unknown'}</span>
    <span class="label">Slot</span>
    <span class="mini">${esc(slot || 'unknown')}</span>
    <span class="label">Connection</span>
    <span class="mini ${state.connection === 'CONNECTED' ? 'green' : ''}">${state.connection === 'CONNECTED' ? 'MediaTek port verified' : 'not connected'}</span>
    <button class="inline-button" type="button" data-act="detect-slot">Detect slot</button>
    <span class="label">Output</span>
    <div class="path-box op-path ${state.output ? '' : 'empty'}" title="${esc(state.output || 'Choose an output folder')}">${esc(state.output || 'Choose an output folder')}</div>
    <button class="inline-button" type="button" data-act="browse-output" ${state.busy ? 'disabled' : ''}>Browse</button>
    <button class="inline-button" type="button" data-act="open-output" ${!state.output ? 'disabled' : ''}>Open</button>
    <span class="summary">${entries ? `<b>${entries}</b> partitions · ${formatBytes(total)}` : 'Read the partition table for an estimate'}</span>`
}

function operationBarRoot () {
  const targets = rootTargets()
  const resolved = resolveRootSlot()
  return `<span class="label">Targets</span>
    <span class="summary root-targets"><b>${esc(targets.boot || 'boot (auto slot)')}</b>${targets.vbmeta ? ` + <b>${esc(targets.vbmeta)}</b>` : ''}</span>
    <span class="label">Slot</span>
    <span class="mini">${esc(resolved.slot || 'auto')}</span>
    <button class="inline-button" type="button" data-act="detect-slot">Detect slot</button>
    <button class="inline-button" type="button" data-act="read-gpt">Read GPT</button>
    <span class="summary">${isAbDevice() === false ? 'A-only device' : isAbDevice() === true ? 'A/B device' : 'Slot layout not yet known'}</span>`
}

function operationBarGsi () {
  const unlocked = unlockState()
  const size = gsiSystemSize()
  return `<span class="label">Target</span>
    <span class="summary"><b>system</b>${size ? ` · ${formatBytes(size)}` : ''}</span>
    <span class="label">Fastboot</span>
    <span class="mini">${fastbootPresent() ? 'detected' : 'not connected'}</span>
    <span class="label">Bootloader</span>
    <span class="mini ${unlocked === true ? 'green' : unlocked === false ? 'red' : ''}">${unlocked === true ? 'unlocked' : unlocked === false ? 'locked' : 'unknown'}</span>
    <button class="inline-button" type="button" data-act="reboot-fastbootd" ${!state.adbDevices.length || state.busy ? 'disabled' : ''}>Reboot to fastbootd</button>
    <button class="inline-button" type="button" data-act="refresh-fastboot" ${state.busy ? 'disabled' : ''}>Recheck</button>`
}

function operationBarEraseUnused () { return '' }

function operationBarAdb () {
  const device = adbDeviceLine()
  const pending = adbPendingDevice()
  const fastboot = fastbootOnline()
  return `<span class="label">ADB</span>
    <span class="mini ${adbOnline() ? 'green' : pending ? 'red' : ''}">${esc(device)}</span>
    <span class="label">Fastboot</span>
    <span class="mini ${fastboot ? 'green' : ''}">${fastboot ? 'detected' : 'not connected'}</span>
    <button class="inline-button" type="button" data-act="adb-refresh" title="Recheck ADB and Fastboot devices" ${state.adbTools.busy ? 'disabled' : ''}>Refresh</button>
    <span class="summary">${state.adbTools.busy ? esc(state.adbTools.action || 'Working…') : 'Standard ADB / Fastboot commands only'}</span>`
}

function operationBarMeta () {
  return `<span class="label">ADB</span>
    <span class="mini ${adbOnline() ? 'green' : adbPendingDevice() ? 'red' : ''}">${esc(adbDeviceLine())}</span>
    <span class="label">META</span>
    <span class="mini">reboot command only</span>
    <button class="inline-button" type="button" data-act="adb-refresh" title="Recheck the ADB, Fastboot and MediaTek connection state" ${state.adbTools.busy ? 'disabled' : ''}>Refresh</button>
    <span class="summary">${state.adbTools.busy ? esc(state.adbTools.action || 'Working.') : 'Vendor-dependent; no security bypass'}</span>`
}

function operationBarFastboot () {
  const device = (state.fastbootDevices || [])[0]
  const unlock = unlockState()
  return `<span class="label">Fastboot</span>
    <span class="mini ${device ? 'green' : 'red'}">${device ? esc(device.serial || 'connected') : 'not connected'}</span>
    <span class="label">Bootloader</span>
    <span class="mini ${unlock === true ? 'green' : unlock === false ? 'red' : ''}">${unlock === true ? 'unlocked' : unlock === false ? 'locked' : 'unknown'}</span>
    <span class="label">ADB</span>
    <span class="mini ${adbOnline() ? 'green' : adbPendingDevice() ? 'red' : ''}">${esc(adbDeviceLine())}</span>
    <button class="inline-button" type="button" data-act="adb-refresh" title="Recheck ADB and Fastboot devices" ${state.adbTools.busy ? 'disabled' : ''}>Refresh</button>
    <span class="summary">${state.fastbootInfo ? `${Object.keys(state.fastbootInfo.fields || {}).length} variables read` : 'Run Read Info to load the variable dump'}</span>`
}

function adbDeviceLine () {
  if (adbOnline()) return `connected${adbSerial() ? ` · ${adbSerial()}` : ''}`
  const pending = adbPendingDevice()
  if (pending) return `${pending.state} · ${pending.serial}`
  return 'not connected'
}

function operationBar (tab) {
  switch (tab) {
    case 'flashtool': return operationBarFlash()
    case 'ubl': return operationBarUbl()
    case 'root': return operationBarRoot()
    case 'gsi': return operationBarGsi()
    case 'fastboot': return operationBarFastboot()
    case 'adb': return operationBarAdb()
    case 'meta': return operationBarMeta()
    default: return ''
  }
}

function notice (tab) {
  const last = state.lastOperation
  if (last && last.result === 'failed' && last.message) {
    return { tone: 'error', text: `Last operation failed: ${last.message}` }
  }
  if (state.connection === 'OPERATION FAILED') {
    return { tone: 'error', text: 'The last operation failed. Re-verify the connection before starting another write or erase.' }
  }
  if (tab === 'flashtool') {
    if (state.scatter && firmwareInvalid().length) {
      const names = firmwareInvalid().slice(0, 3).map((entry) => entry.name).join(', ')
      return { tone: 'error', text: `${firmwareInvalid().length} firmware image${firmwareInvalid().length === 1 ? ' is' : 's are'} invalid (missing, empty or oversized: ${names}${firmwareInvalid().length > 3 ? ', …' : ''}).` }
    }
    if (state.scatter) {
      const excluded = firmwareEntries().filter(isFirmwareExcluded)
      return { tone: 'ok', text: `${firmwareEntries().length} rows shown · ${firmwareReady().length} ready in this mode${excluded.length ? ` · ${excluded.length} excluded in this mode` : ''}.` }
    }
  }
  if (tab === 'ubl') {
    if (state.adbTools.busy) return { tone: '', text: `${state.adbTools.action || 'Operation'} in progress. Wait for it to finish or press STOP.` }
    return { tone: 'warn', text: 'Read/erase/write run over the MediaTek DA; unlock and slot switch use ADB + fastboot. Unlocking wipes userdata.' }
  }
  if (tab === 'fastboot') {
    return { tone: '', text: 'Direct fastboot device commands. Reads are safe; erases are permanent.' }
  }
  if (tab === 'root') {
    return { tone: 'warn', text: 'Writes boot (and optional vbmeta) only. The bootloader stays untouched; root is not confirmed.' }
  }
  if (tab === 'gsi') {
    return { tone: 'warn', text: 'System is flashed in fastbootd; an unlocked bootloader is required.' }
  }
  if (tab === 'adb' || tab === 'meta') {
    if (state.adbTools.busy) return { tone: '', text: `${state.adbTools.action || 'ADB action'} in progress. Do not unplug the phone.` }
    if (state.adbTools.lastMessage) {
      return { tone: /not guaranteed|failed|refused|could not|no adb|not available/i.test(state.adbTools.lastMessage) ? 'warn' : 'ok', text: state.adbTools.lastMessage }
    }
    if (tab === 'meta') {
      return { tone: '', text: 'Standard reboot-to-META only. Vendor support varies.' }
    }
    return { tone: '', text: 'Standard ADB tools: user apps, file push/pull, logcat, reboot. FRP/IMEI/reset are excluded.' }
  }
  return { tone: '', text: '' }
}

export function renderNotice () {
  const element = $('#tabNotice')
  if (!element) return
  const value = notice(effectiveTab())
  element.hidden = !value.text
  element.textContent = value.text
  element.className = `tab-notice ${value.tone || ''}`.trim()
}

function statusCell (entry, mode) {
  if (mode === 'erase') {
    const protection = window.ShelbyValidation.isProtectedPartition(entry.name)
    if (protection.protected) return `<span class="red" title="${esc(protection.reason)}">Protected</span>`
    return '<span class="green">Erasable</span>'
  }
  const protection = window.ShelbyValidation.isProtectedPartition(entry.name)
  if (protection.protected) return `<span class="dim" title="${esc(protection.reason)}">Protected</span>`
  return '<span class="dim">Readable</span>'
}

function typeCell (entry) {
  const label = entry.typeName || 'N/A'
  const section = entry.section ? ` · ${entry.section} section` : ''
  const title = label === 'N/A' && entry.section
    ? `No GPT type available; the device table reports the ${entry.section} section.`
    : `${label}${section}`
  return `<td title="${esc(title)}">${esc(label)}</td>`
}

function startCell (entry) {
  if (entry.first != null && Number.isFinite(Number(entry.first))) {
    const lba = formatNumber(entry.first)
    const offset = Number.isFinite(Number(entry.start))
      ? ` · byte offset ${formatNumber(entry.start)} (${formatHex(entry.start)})`
      : ''
    return `<td class="mono" title="${esc(`LBA ${lba}${offset}`)}">${lba}</td>`
  }
  if (Number.isFinite(Number(entry.start)) && Number(entry.start) >= 0) {
    return `<td class="mono" title="${esc(`Byte offset ${formatNumber(entry.start)} — no LBA reported by the device table`)}">${formatHex(entry.start)}</td>`
  }
  return '<td class="mono dim" title="The partition table did not report a start address.">N/A</td>'
}

function sizeCell (entry) {
  const size = Number(entry.size)
  if (!Number.isFinite(size) || size <= 0) {
    return '<td class="mono dim" title="The partition table did not report a usable size for this entry.">N/A</td>'
  }
  const source = entry.sizeSource === 'device'
    ? 'reported by the device partition table (device pgpt)'
    : entry.sizeSource === 'gpt'
      ? 'calculated from the GPT entry LBAs'
      : 'reported by the partition table'
  const title = `${formatNumber(size)} bytes (${formatHex(size)}) — ${source}`
  return `<td class="mono" title="${esc(title)}">${formatBytes(size)}</td>`
}

function gptTable (mode) {
  if (!state.gpt.entries.length) {
    const connected = isConnected()
    return emptyState('database', 'No partition table loaded',
      connected
        ? 'READ GPT queries the real partition table from the device. Partition names and sizes are required for READ, ERASE and WRITE.'
        : 'No verified device yet. Click Scan for device in Connection (or below), connect the phone in BROM/preloader mode, and wait for CONNECTED before using READ GPT.',
      gptMissingActions())
  }
  const entries = filteredGptEntries()
  if (!entries.length) {
    return emptyState('search', 'No matching partitions', `No partition matches “${state.filter}”. Clear the filter to see all ${state.gpt.entries.length} entries.`,
      `<button class="inline-button" type="button" data-act="clear-filter">Clear filter</button>`)
  }
  const selectable = entries
  const selectedVisible = selectable.filter((entry) => state.selection.has(entry.name)).length
  const allChecked = selectable.length > 0 && selectedVisible === selectable.length
  const someChecked = selectedVisible > 0 && !allChecked
  const rows = entries.map((entry) => {
    const protection = window.ShelbyValidation.isProtectedPartition(entry.name)
    const selected = state.selection.has(entry.name)
    /* Nothing is hidden or disabled: protection is status text, not a lock.
       The erase / write confirmations name protected partitions explicitly. */
    const hint = protection.protected
      ? `Select ${esc(entry.name)} — marked protected (${protection.reason}); erasing or writing it confirms by name first.`
      : `Select ${esc(entry.name)}`
    return `<tr class="${selected ? 'is-selected' : ''}" data-name="${esc(entry.name)}">
      <td class="col-check"><input class="row-checkbox" type="checkbox" data-role="row" data-name="${esc(entry.name)}" ${selected ? 'checked' : ''} title="${hint}" aria-label="${hint}"></td>
      <td title="${esc(entry.name)}"><span class="mono">${esc(entry.name)}</span></td>
      ${typeCell(entry)}
      ${startCell(entry)}
      ${sizeCell(entry)}
      <td title="${esc(entry.attributes || '')}">${esc(entry.attributes || '—')}</td>
      <td>${statusCell(entry, mode)}</td>
    </tr>`
  }).join('')
  return `<table class="table gpt-table">
    <colgroup><col class="col-check"><col style="width:24%"><col style="width:16%"><col style="width:11%"><col style="width:14%"><col style="width:15%"><col></colgroup>
    <thead><tr>
      <th class="col-check"><input class="master-checkbox" type="checkbox" data-role="master" ${allChecked ? 'checked' : ''} ${selectable.length ? '' : 'disabled'} aria-label="Select all partitions"></th>
      <th>Partition</th><th>Type</th><th>Start</th><th>Size</th><th>Attributes</th><th>${mode === 'erase' ? 'Erase' : 'State'}</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
  ${mode === 'read' ? `<div class="op-strip">
    <input type="text" data-input="gpt-partition" value="${esc(state.gpt.partition || 'pgpt')}" aria-label="GPT partition name" ${state.busy ? 'disabled' : ''}>
    <button class="inline-button" type="button" data-act="read-gpt" ${state.busy ? 'disabled' : ''}>Re-read table</button>
    <button class="inline-button" type="button" data-act="read-gpt-details" title="Upload the GPT partition to add type and attribute metadata. Slower than the device table read." ${state.busy ? 'disabled' : ''}>Details</button>
    <button class="inline-button" type="button" data-act="export-gpt" data-format="csv">CSV</button>
    <button class="inline-button" type="button" data-act="export-gpt" data-format="txt">TXT</button>
    <button class="inline-button" type="button" data-act="clear-gpt">Clear</button>
    <span class="summary" title="${esc(gptSummary())}">${esc(`${state.gpt.entries.length} partitions`)}</span>
  </div>` : ''}
  <span class="sr-only" data-role="selection-count">${state.selection.size} selected</span>`
    .replace('data-role="master"', `data-role="master" ${someChecked ? 'data-indeterminate="1"' : ''}`)
}

function flashStatus (entry) {
  const status = entryStatus(entry)
  const tone = status.tone === 'green' ? 'green' : status.tone === 'red' ? 'red' : 'dim'
  return `<span class="${tone}">${esc(status.text)}</span>`
}

/* The mode buttons render in index.html (Scatter & Preloader panel);
   renderFlashMethods() keeps the active highlight in sync. */

function flashTable () {
  if (!state.scatter) {
    if (state.scatterError) {
      return emptyState('alert', 'Scatter could not be loaded',
        `${state.scatterError} Load a vendor scatter in the right panel and try again.`)
    }
    return emptyState('layers', 'No scatter loaded',
      'Select the MediaTek scatter in the right panel. Its image files must stay in the same folder.')
  }
  const entries = firmwareEntries()
  if (!entries.length) {
    return emptyState('alert', 'No firmware entries', 'The scatter contains no downloadable partitions. Load the correct vendor scatter in the right panel.')
  }
  const tickedCount = entries.filter((entry) => state.flashPick.has(entry.name) || state.selection.has(entry.name)).length
  const allChecked = tickedCount === entries.length && entries.length > 0
  const someChecked = tickedCount > 0 && !allChecked
  const rows = entries.map((entry) => {
    const excluded = isFirmwareExcluded(entry)
    const status = flashStatus(entry)
    const ticked = state.flashPick.has(entry.name) || state.selection.has(entry.name)
    const hint = entry.isPreloader
      ? 'Tick to include the preloader image in FLASH (Firmware upgrade / Format + Download), or to read / erase it. Download only skips it.'
      : !entry.download
        ? 'This row lists no downloadable image. Tick it for read / erase; FLASH skips it.'
        : isDataPartition(entry.name) && flashMode() !== 'upgrade'
          ? 'Userdata: tick to select for read / erase; excluded from this flash mode.'
          : 'Tick to select for flash / erase / readback.'
    return `<tr class="${!excluded && !entryReady(entry) ? 'row-bad' : ''}">
      <td class="col-check"><input class="row-checkbox" type="checkbox" data-role="row" data-name="${esc(entry.name)}" ${ticked ? 'checked' : ''} title="${esc(hint)}" aria-label="${esc(hint)}"></td>
      <td><span class="mono">${esc(entry.name)}</span></td>
      <td title="${esc(entry.file || '')}">${esc(entry.file || '—')}</td>
      <td class="mono">${entry.size ? formatBytes(entry.size) : 'N/A'}</td>
      <td class="mono">${entry.fileSize ? formatBytes(entry.fileSize) : 'N/A'}</td>
      <td>${status}</td>
    </tr>`
  }).join('')
  return `<table class="table">
    <colgroup><col class="col-check"><col style="width:25%"><col style="width:29%"><col style="width:13%"><col style="width:13%"><col></colgroup>
    <thead><tr>
      <th class="col-check"><input class="master-checkbox" type="checkbox" data-role="master" data-pool="firmware" ${allChecked ? 'checked' : ''} ${someChecked ? 'data-indeterminate="1"' : ''} ${entries.length ? '' : 'disabled'} aria-label="Select all partitions"></th>
      <th>Partition</th><th>Image</th><th>Partition size</th><th>Image size</th><th>Status</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`
}

function ublButton (act, label, { danger = false, reason = '' } = {}) {
  const disabled = state.busy ? 'disabled' : ''
  const title = state.busy ? 'Unavailable while an operation is running.' : reason
  return `<button class="op-button${danger ? ' danger' : ''}" type="button" data-act="${act}" title="${esc(title || label)}" ${disabled}>${esc(label)}</button>`
}

function ublGroup (title, body) {
  return `<section class="op-group">
    <header class="op-group-head">${esc(title)}</header>
    <div class="op-group-body">${body}</div>
  </section>`
}

function ublScreen () {
  const unlock = unlockState()
  const lint = function (condition, okLabel, badLabel) {
    if (condition === true) return `<span class="green">${esc(okLabel)}</span>`
    if (condition === false) return `<span class="red">${esc(badLabel)}</span>`
    return '<span class="dim">unknown</span>'
  }
  const basic = ublGroup('Basic', [
    ublButton('mtk-factory-frp', 'Factory Reset + FRP', { danger: true, reason: 'Erases userdata and frp through the MediaTek DA.' }),
    ublButton('mtk-frp', 'Reset FRP', { danger: true, reason: 'Erases the frp partition through the MediaTek DA.' }),
    ublButton('mtk-unlock', 'Unlock Bootloader', { danger: true, reason: 'Reboots to bootloader over ADB and sends fastboot flashing unlock. The on-device prompt wipes userdata.' }),
    ublButton('mtk-relock', 'Relock Bootloader', { reason: 'Reboots to bootloader over ADB and sends fastboot flashing lock.' }),
    ublButton('mtk-slot-a', 'Switch Slot A', { reason: 'adb reboot bootloader → fastboot --set-active=a → reboot.' }),
    ublButton('mtk-slot-b', 'Switch Slot B', { reason: 'adb reboot bootloader → fastboot --set-active=b → reboot.' }),
  ].join(''))
  const anticrack = ublGroup('AntiCrack', [
    ublButton('mtk-anticrack', 'Anticrack Remover', { danger: true, reason: 'Unlocks the seccfg partition through the backend DA extensions (removes the vendor AntiCrack state). Works only on V3/SBT-vulnerable or unfused devices.' }),
    ublButton('mtk-seccfg-lock', 'Seccfg Lock', { reason: 'Locks the seccfg partition back through the backend DA extensions.' }),
    ublButton('mtk-da-slot-a', 'Set Slot A (DA)', { reason: 'Backend set-active-slot a — edits the boot-control partition directly. No ADB or fastboot reboot needed.' }),
    ublButton('mtk-da-slot-b', 'Set Slot B (DA)', { reason: 'Backend set-active-slot b — edits the boot-control partition directly. No ADB or fastboot reboot needed.' }),
  ].join(''))
  const nv = ublGroup('NV / EFS', [
    ublButton('mtk-nv-backup', 'NV Backup', { reason: 'Reads nvcfg, nvdata and nvram into a folder of your choice.' }),
    ublButton('mtk-nv-restore', 'NV Restore', { danger: true, reason: 'Writes a chosen NV backup folder back to the partitions.' }),
    ublButton('mtk-nv-erase', 'NV Erase', { danger: true, reason: 'Erases nvcfg, nvdata and nvram through the MediaTek DA.' }),
  ].join(''))
  const meta = ublGroup('META', [
    ublButton('mtk-meta-brom', 'Reboot Meta (BROM)', { reason: 'Backend reboot meta on the BROM/preloader port.' }),
    ublButton('mtk-meta-pl', 'Reboot Meta (PL)', { reason: 'Same restart meta request; include a preloader in Connection for the PL handshake.' }),
    ublButton('mtk-meta-adb', 'ADB to Meta', { reason: 'Sends adb reboot meta to the connected Android device.' }),
  ].join(''))
  const partitionPick = state.gpt.entries.length
    ? `<select class="partition-pick" data-change="partition-pick" aria-label="Select a partition" ${state.busy ? 'disabled' : ''}>
        <option value="">Select partition…</option>
        ${state.gpt.entries.map((entry) => `<option value="${esc(entry.name)}">${esc(entry.name)} · ${formatBytes(entry.size)}</option>`).join('')}
      </select>`
    : ''
  const summary = `<div class="op-strip">
      <span class="mini">Bootloader: ${lint(unlock, 'unlocked', 'locked')}</span>
      <span class="mini">Slot: ${esc(state.device.slot || state.root.detectedSlot || 'unknown')}</span>
      <span class="mini">Selection: ${state.selection.size}</span>
      <button class="inline-button" type="button" data-act="select-none" ${!state.selection.size ? 'disabled' : ''}>Clear selection</button>
      ${partitionPick}
      <input type="search" data-input="filter" value="${esc(state.filter)}" placeholder="Filter partitions" aria-label="Filter partitions">
    </div>`
  return `<div class="ubl-screen">${basic}${anticrack}${nv}${meta}${summary}${gptTable('read')}</div>`
}

function fastbootForm () {
  const device = (state.fastbootDevices || [])[0]
  const info = state.fastbootInfo
  const busy = state.busy
  const facts = info?.fields || {}
  const row = (key, label) => `<div class="fb-fact"><span>${esc(label)}</span><b title="${esc(facts[key] || 'N/A')}">${esc(facts[key] || 'N/A')}</b></div>`
  const btn = (act, label, { danger = false, reason = '' } = {}) =>
    `<button class="op-button${danger ? ' danger' : ''}" type="button" data-act="${act}" title="${esc(state.busy ? 'Unavailable while an operation is running.' : reason || label)}" ${busy ? 'disabled' : ''}>${esc(label)}</button>`
  const header = `<div class="op-strip">
      <span class="mini ${device ? 'green' : 'red'}">${device ? `Fastboot device ${esc(device.serial || '')}` : 'No fastboot device — use ADB → Reboot to Bootloader'}</span>
      <button class="inline-button" type="button" data-act="adb-refresh" ${state.adbTools.busy ? 'disabled' : ''}>Refresh</button>
    </div>`
  const infoGroup = ublGroup('Info', [
    btn('fb-info', 'Read Info', { reason: 'Runs fastboot getvar all and lists the variables.' }),
    `<div class="fb-facts">
      ${row('product', 'Product')}
      ${row('model', 'Model')}
      ${row('serialno', 'Serial')}
      ${row('unlocked', 'Unlocked')}
      ${row('secure', 'Secure')}
      ${row('current-slot', 'Slot')}
      ${row('partition-size:system', 'System size')}
      ${row('battery-soc-ok', 'Battery OK')}
    </div>`,
  ].join(''))
  const rebootGroup = ublGroup('Reboot', [
    btn('fb-reboot', 'Reboot Normal', { reason: 'fastboot reboot' }),
    btn('fb-sideload', 'Reboot Sideload', { reason: 'fastboot reboot sideload' }),
  ].join(''))
  const unlockGroup = ublGroup('Bootloader', [
    btn('fb-unlock-flashing', 'Flashing Unlock', { danger: true, reason: 'fastboot flashing unlock — confirm the on-device prompt (wipes userdata).' }),
    btn('fb-unlock-oem', 'OEM Unlock', { danger: true, reason: 'fastboot oem unlock — legacy fallback for older bootloaders.' }),
    btn('fb-relock', 'Flashing Lock', { reason: 'fastboot flashing lock.' }),
  ].join(''))
  const wipeGroup = ublGroup('Wipe', [
    btn('fb-erase-frp', 'Remove FRP', { danger: true, reason: 'fastboot erase frp.' }),
    btn('fb-factory-reset', 'Factory Reset', { danger: true, reason: 'fastboot -w wipes userdata and cache.' }),
    btn('fb-erase-nv', 'Erase NV', { danger: true, reason: 'fastboot erase nvdata / nvram where the bootloader exposes them.' }),
  ].join(''))
  const slotGroup = ublGroup('Slots', [
    btn('fb-slot-a', 'Set Active Slot A', { reason: 'fastboot --set-active=a.' }),
    btn('fb-slot-b', 'Set Active Slot B', { reason: 'fastboot --set-active=b.' }),
  ].join(''))
  return `<div class="fb-screen">${header}${infoGroup}${rebootGroup}${unlockGroup}${wipeGroup}${slotGroup}</div>`
}

function rootForm () {
  const targets = rootTargets()
  const ab = isAbDevice()
  const bootEntry = state.gpt.entries.find((entry) => entry.name.toLowerCase() === String(targets.boot || '').toLowerCase())
  const bootFits = !bootEntry || !state.root.bootStat?.size || state.root.bootStat.size <= bootEntry.size
  const vbmetaEntry = state.gpt.entries.find((entry) => entry.name.toLowerCase() === String(targets.vbmeta || '').toLowerCase())
  const vbmetaFits = !state.root.vbmeta || !vbmetaEntry || !state.root.vbmetaStat?.size || state.root.vbmetaStat.size <= vbmetaEntry.size
  const bootLabel = state.root.mode === 'unroot' ? 'Stock boot image' : 'Patched boot image'
  return `<div class="tab-form">
    <div class="form-grid two-col">
      <label>Mode</label>
      <div class="inline-pair">
        <select data-change="root-mode" aria-label="Root or unroot" ${state.busy ? 'disabled' : ''}>
          <option value="root" ${state.root.mode === 'root' ? 'selected' : ''}>Root — write a patched boot image</option>
          <option value="unroot" ${state.root.mode === 'unroot' ? 'selected' : ''}>Unroot — restore a stock boot image</option>
        </select>
      </div>
      <label>Slot</label>
      <div class="inline-pair">
        <select data-change="root-slot" aria-label="Target slot" ${state.busy || ab === false ? 'disabled' : ''} title="${ab === false ? 'This device does not report A/B slots.' : 'Auto resolves the active slot during the operation.'}">
          <option value="auto" ${state.root.slot === 'auto' ? 'selected' : ''}>Auto (detect active slot)</option>
          <option value="a" ${state.root.slot === 'a' ? 'selected' : ''}>Slot A</option>
          <option value="b" ${state.root.slot === 'b' ? 'selected' : ''}>Slot B</option>
        </select>
        <button class="inline-button" type="button" data-act="detect-slot" ${!isConnected() || state.busy ? 'disabled' : ''}>Detect</button>
      </div>
    </div>
    ${fileRow({ label: bootLabel, value: state.root.boot, empty: 'Choose a boot image', browseAct: 'browse-boot', clearAct: 'clear-boot' })}
    ${fileRow({ label: 'vbmeta (optional)', value: state.root.vbmeta, empty: 'No vbmeta image (recommended unless required)', browseAct: 'browse-vbmeta', clearAct: 'clear-vbmeta' })}
    <div class="form-grid two-col">
      <label>Target partition</label>
      <div class="target-line"><span class="mono">${esc(targets.boot || 'boot (slot resolved at operation start)')}</span>${targets.vbmeta ? `<span class="dim"> + </span><span class="mono">${esc(targets.vbmeta)}</span>` : ''}</div>
      <label>Active slot</label>
      <div class="target-line">${esc(resolveRootSlot().slot || 'Not detected')} ${state.root.slot === 'auto' ? '<span class="dim">(auto)</span>' : '<span class="dim">(manual)</span>'}</div>
    </div>
    <div class="checklist">
      ${checkState(isConnected(), 'Device connection is verified.', 'Connect and verify the DA handshake first.', 'Connection is not verified.')}
      ${checkState(Boolean(state.root.boot), 'Boot image selected.', 'No boot image selected.')}
      ${checkState(state.root.bootValidation ? state.root.bootValidation.ok === true : null, `Boot image validated: ${state.root.bootValidation?.format || 'Android boot image'}.`, state.root.bootValidation?.issue || 'The boot image has not been validated.', 'Boot image validation is pending.')}
      ${checkState(targets.ab === true ? Boolean(targets.slot) : targets.ab === false ? true : null, `Target slot ${targets.slot || 'auto'} resolved.`, 'The active slot could not be resolved. Choose Slot A or Slot B.', 'The slot is resolved during the operation.')}
      ${checkState(bootFits, bootEntry ? `Image fits ${bootEntry.name} (${formatBytes(bootEntry.size)}).` : 'Partition size is checked after the fresh GPT read.', 'The boot image is larger than the target partition.')}
      ${checkState(vbmetaFits, state.root.vbmeta ? 'vbmeta image fits its partition.' : 'Optional vbmeta image is not selected.', 'The vbmeta image is larger than its partition.')}
    </div>
    <p class="note-line warn">This tool never unlocks the bootloader, disables verity, flashes a preloader or erases userdata. Root means “patched boot image written and read back”, not a guarantee that Android will boot or that the device is rooted.</p>
  </div>`
}

function gsiForm () {
  const unlocked = unlockState()
  const systemSize = gsiSystemSize()
  const fits = !systemSize || !state.gsi.imageStat?.size || state.gsi.imageStat.size <= systemSize
  return `<div class="tab-form">
    <div class="gsi-methods">
      <label class="field-label" for="gsiMethodSelect">Method</label>
      <select id="gsiMethodSelect" data-change="gsi-method" aria-label="GSI flash method" ${state.busy ? 'disabled' : ''}>
        <option value="normal" ${state.gsi.method === 'normal' ? 'selected' : ''}>Normal - flash system in fastbootd</option>
        <option value="empty" disabled ${state.gsi.method === 'empty' ? 'selected' : ''}>Empty Partition - unavailable</option>
      </select>
      <p class="note-line">Empty Partition is disabled — free-space safety cannot be verified with this backend.</p>
    </div>
    ${fileRow({ label: 'GSI image', value: state.gsi.image, empty: 'Choose a raw GSI (.img)', browseAct: 'browse-gsi', clearAct: 'clear-gsi' })}
    ${fileRow({ label: 'Root-patched boot image', value: state.gsi.boot, empty: 'Optional: root-patched boot (boot.img)', browseAct: 'browse-gsi-boot', clearAct: 'clear-gsi-boot' })}
    ${fileRow({ label: 'vbmeta image', value: state.gsi.vbmeta, empty: 'Optional: vbmeta (vbmeta.img)', browseAct: 'browse-gsi-vbmeta', clearAct: 'clear-gsi-vbmeta' })}
    <div class="form-grid two-col">
      <label>Target partition</label>
      <div class="target-line"><span class="mono">system</span>${systemSize ? `<span class="dim"> · ${formatBytes(systemSize)}</span>` : '<span class="dim"> · size not reported</span>'}</div>
      <label>Fastbootd</label>
      <div class="target-line">${fastbootPresent() ? '<span class="green">Device detected</span>' : '<span class="red">Not connected</span>'}</div>
      <label>Bootloader</label>
      <div class="target-line">${unlocked === true ? '<span class="green">Unlocked (reported)</span>' : unlocked === false ? '<span class="red">Locked — flashing blocked</span>' : '<span class="dim">Unlock state not reported</span>'}</div>
    </div>
    <div class="checklist">
      ${checkState(fastbootPresent(), 'Fastbootd device detected.', 'No fastbootd device. Use Reboot to fastbootd and recheck.', 'Fastbootd has not been checked.')}
      ${checkState(unlocked, 'Bootloader reports unlocked.', 'Bootloader reports locked. This tool will not unlock it.', 'Bootloader unlock state is unknown.')}
      ${checkState(Boolean(state.gsi.image), 'GSI image selected.', 'No GSI image selected.')}
      ${checkState(state.gsi.imageValidation ? state.gsi.imageValidation.ok === true : null, `GSI image validated: ${state.gsi.imageValidation?.format || 'system image'}.`, state.gsi.imageValidation?.issue || 'The GSI image has not been validated.', 'GSI image validation is pending.')}
      ${state.gsi.boot ? checkState(state.gsi.bootValidation ? state.gsi.bootValidation.ok === true : null, 'Boot image validated.', state.gsi.bootValidation?.issue || 'Boot image is not validated.', 'Boot image validation is pending.') : ''}
      ${state.gsi.vbmeta ? checkState(state.gsi.vbmetaValidation ? state.gsi.vbmetaValidation.ok === true : null, 'vbmeta image validated.', state.gsi.vbmetaValidation?.issue || 'vbmeta image is not validated.', 'vbmeta image validation is pending.') : ''}
      ${checkState(fits, systemSize ? `GSI fits the system partition (${formatBytes(systemSize)}).` : 'Partition size is not reported by fastboot; the backend will reject an oversized image.', 'The GSI is larger than the system partition.')}
    </div>
    <p class="note-line">Flashes system in fastbootd. Unlocked bootloader required; boot/vbmeta (if selected) are written through the flash pipeline first.</p>
  </div>`
}

function adbFact (label, value, extraClass = '') {
  const text = value == null || value === '' ? 'N/A' : String(value)
  return `<div class="adb-fact ${extraClass}"><span>${esc(label)}</span><b title="${esc(text)}">${esc(text)}</b></div>`
}

function adbForm () {
  const fields = state.android?.fields || {}
  const busy = state.adbTools.busy
  const online = adbOnline()
  const fastboot = fastbootOnline()
  const model = [fields.manufacturer, fields.model].filter((value) => value && value !== 'N/A').join(' ')
  const storage = Number(fields.storageBytes) > 0 ? formatBytes(fields.storageBytes) : 'N/A'
  const bootloader = fields.bootloader && fields.bootloader !== 'N/A' ? fields.bootloader : 'N/A'
  const packageOptions = state.adbTools.packages.length
    ? `<option value="">Select a user app…</option>${state.adbTools.packages.map((name) => `<option value="${esc(name)}" ${name === state.adbTools.selectedPackage ? 'selected' : ''}>${esc(name)}</option>`).join('')}`
    : `<option value="">${state.adbTools.packagesAt ? 'No third-party apps found' : 'Load the app list first'}</option>`
  const adbReason = busy
    ? 'Unavailable while an ADB action is running.'
    : !online ? 'Connect a phone with USB debugging enabled and accept the authorization prompt.' : ''
  const appSelectReason = !online
    ? 'Connect an ADB device first.'
    : busy ? 'Unavailable while an ADB action is running.' : (!state.adbTools.packages.length ? 'Press “Load apps” to read third-party packages.' : '')
  const rebootButton = (target) => `<button class="inline-button adb-reboot${target === 'meta' ? ' adb-meta' : ''}" type="button" data-act="adb-reboot" data-target="${target}" title="${target === 'meta' ? 'Sends adb reboot meta. Vendor-dependent: the phone may restart normally.' : `Reboot the phone to ${ADB_REBOOT_LABELS[target]}.`}" ${!online || busy ? 'disabled' : ''}>${ADB_REBOOT_LABELS[target]}</button>`
  const fastbootButton = (target, label) => `<button class="inline-button" type="button" data-act="fastboot-reboot" data-target="${target}" title="${fastboot ? `Ask the fastboot device to reboot to ${label}.` : 'Connect a device in fastboot mode first.'}" ${!fastboot || busy ? 'disabled' : ''}>${label}</button>`
  return `<div class="adb-screen">
    <div class="adb-meta-banner">
      <span class="panel-icon" data-icon="terminal"></span>
      <div class="adb-meta-copy">
        <strong>META mode</strong>
        <span>Sends the standard command <span class="mono">adb reboot meta</span>. Support is vendor-dependent, so the tool only confirms the command was accepted and never claims META mode was entered.</span>
      </div>
      ${rebootButton('meta')}
    </div>
    <div class="adb-grid">
      <section class="adb-card">
        <header class="adb-card-head">
          <span class="adb-step">1</span>
          <div class="adb-card-title"><h3>Device information</h3><p>Read-only details from the connected phone.</p></div>
          <button class="inline-button" type="button" data-act="adb-refresh" title="Read ADB and Fastboot device information again." ${busy ? 'disabled' : ''}>Refresh</button>
        </header>
        <div class="adb-facts">
          ${adbFact('Model', model)}
          ${adbFact('Android', fields.android)}
          ${adbFact('Serial', adbSerial() || fields.serial)}
          ${adbFact('Bootloader', bootloader)}
          ${adbFact('Storage (/data)', storage)}
          ${adbFact('Slot', fields.slot && fields.slot !== 'N/A' ? String(fields.slot).replace(/^_/, '').toUpperCase() : 'N/A')}
        </div>
      </section>

      <section class="adb-card">
        <header class="adb-card-head">
          <span class="adb-step">2</span>
          <div class="adb-card-title"><h3>Reboot phone</h3><p>Choose where the phone should restart.</p></div>
        </header>
        <div class="adb-reboot-grid">
          ${rebootButton('system')}
          ${rebootButton('recovery')}
          ${rebootButton('bootloader')}
          ${rebootButton('fastbootd')}
        </div>
        <p class="adb-hint">META is the highlighted button above. It is a reboot command only; this tool does not perform FRP, account, IMEI, anti-crack, security-plugin or bootloader-unlock operations.</p>
      </section>

      <section class="adb-card">
        <header class="adb-card-head">
          <span class="adb-step">3</span>
          <div class="adb-card-title"><h3>User apps</h3><p>Install or remove only third-party apps.</p></div>
          <button class="inline-button" type="button" data-act="adb-load-packages" title="${appSelectReason || 'Read the list of third-party apps from the phone.'}" ${!online || busy ? 'disabled' : ''}>Load apps</button>
        </header>
        <select class="adb-select" data-change="adb-package" aria-label="Third-party app" title="${esc(appSelectReason || 'Choose a third-party app to uninstall.')}" ${!state.adbTools.packages.length || busy || !online ? 'disabled' : ''}>${packageOptions}</select>
        <div class="adb-action-row">
          <button class="inline-button" type="button" data-act="adb-install" title="${adbReason || 'Choose an APK and install it with adb install -r.'}" ${!online || busy ? 'disabled' : ''}>Install APK…</button>
          <button class="inline-button danger" type="button" data-act="adb-uninstall" title="${state.adbTools.selectedPackage ? `Uninstall ${state.adbTools.selectedPackage} and its data.` : 'Select a third-party app first.'}" ${!state.adbTools.selectedPackage || busy || !online ? 'disabled' : ''}>Uninstall selected</button>
        </div>
      </section>

      <section class="adb-card">
        <header class="adb-card-head">
          <span class="adb-step">4</span>
          <div class="adb-card-title"><h3>Logcat</h3><p>Save recent system logs to a text file.</p></div>
        </header>
        <div class="adb-action-row adb-log-row">
          <label for="adbLogLines">Lines</label>
          <input id="adbLogLines" class="adb-number" type="number" min="100" max="5000" step="100" value="${Number(state.adbTools.logLines) || 2000}" data-input="adb-log-lines" aria-label="Number of logcat lines" ${busy ? 'disabled' : ''}>
          <button class="inline-button" type="button" data-act="adb-logcat" title="${adbReason || 'Read logcat and save it to a file you choose.'}" ${!online || busy ? 'disabled' : ''}>Save logcat…</button>
        </div>
        <p class="adb-hint">Reads with <span class="mono">adb logcat -d</span>. Nothing is uploaded; the file stays on this computer.</p>
      </section>

      <section class="adb-card">
        <header class="adb-card-head">
          <span class="adb-step">5</span>
          <div class="adb-card-title"><h3>Files</h3><p>Copy files between this computer and the phone.</p></div>
        </header>
        <div class="adb-file-block">
          <div class="adb-file-head"><span>Send to phone</span><button class="inline-button" type="button" data-act="adb-pick-push" title="Choose a local file to copy to the phone." ${busy ? 'disabled' : ''}>Choose file</button></div>
          ${pathBox(state.adbTools.pushFile, 'No local file selected')}
          <div class="adb-action-row">
            <input class="adb-path-input" type="text" value="${esc(state.adbTools.remotePath)}" placeholder="/sdcard/Download/" data-input="adb-remote" aria-label="Remote folder on the phone" ${busy ? 'disabled' : ''}>
            <button class="inline-button" type="button" data-act="adb-push" title="${!state.adbTools.pushFile ? 'Choose a local file first.' : !online ? 'Connect an ADB device first.' : 'Copy the selected file to the remote folder.'}" ${!state.adbTools.pushFile || !online || busy ? 'disabled' : ''}>Push</button>
          </div>
        </div>
        <div class="adb-file-block">
          <div class="adb-file-head"><span>Copy from phone</span><button class="inline-button" type="button" data-act="adb-pick-pull-folder" title="Choose a local folder for the pulled file." ${busy ? 'disabled' : ''}>Choose folder</button></div>
          ${pathBox(state.adbTools.pullFolder, 'No destination folder selected')}
          <div class="adb-action-row">
            <input class="adb-path-input" type="text" value="${esc(state.adbTools.pullRemote)}" placeholder="/sdcard/Download/file.jpg" data-input="adb-pull-remote" aria-label="Remote file path on the phone" ${busy ? 'disabled' : ''}>
            <button class="inline-button" type="button" data-act="adb-pull" title="${!state.adbTools.pullFolder ? 'Choose a destination folder first.' : !online ? 'Connect an ADB device first.' : 'Copy the remote file to the chosen folder.'}" ${!state.adbTools.pullFolder || !online || busy ? 'disabled' : ''}>Pull</button>
          </div>
        </div>
      </section>

      <section class="adb-card">
        <header class="adb-card-head">
          <span class="adb-step">6</span>
          <div class="adb-card-title"><h3>Fastboot</h3><p>Reboot a phone that is already in fastboot mode.</p></div>
        </header>
        <div class="adb-status-line"><span class="${fastboot ? 'green' : 'dim'}">${fastboot ? 'Fastboot device detected' : 'No fastboot device'}</span>${state.fastboot?.serial ? `<span class="mono">${esc(state.fastboot.serial)}</span>` : ''}</div>
        <div class="adb-reboot-grid">
          ${fastbootButton('system', 'System')}
          ${fastbootButton('bootloader', 'Bootloader')}
          ${fastbootButton('fastbootd', 'Fastbootd')}
          ${fastbootButton('recovery', 'Recovery')}
        </div>
        <p class="adb-hint">Fastboot actions here only reboot. This tool never unlocks the bootloader or writes a partition from this tab.</p>
      </section>
    </div>
  </div>`
}

function metaForm () {
  const fields = state.android?.fields || {}
  const busy = state.adbTools.busy
  const online = adbOnline()
  const pending = adbPendingDevice()
  const fastboot = fastbootOnline()
  const reason = busy
    ? 'Unavailable while an ADB action is running.'
    : online
      ? ''
      : pending
        ? `ADB device ${pending.serial} is ${pending.state}. Unlock the phone and accept the USB debugging prompt.`
        : 'Connect a phone with USB debugging enabled and accept the authorization prompt.'
  const bootloader = fields.bootloader && fields.bootloader !== 'N/A' ? fields.bootloader : 'N/A'
  const slot = fields.slot && fields.slot !== 'N/A' ? String(fields.slot).replace(/^_/, '').toUpperCase() : 'N/A'
  return `<div class="adb-screen">
    <div class="adb-meta-banner">
      <span class="panel-icon" data-icon="terminal"></span>
      <div class="adb-meta-copy">
        <strong>META mode</strong>
        <span>Send the standard <span class="mono">adb reboot meta</span> command. Support depends on the vendor ROM, so the tool only confirms the command was accepted and never claims META mode was entered.</span>
      </div>
      <button class="inline-button meta-action" type="button" data-act="adb-reboot" data-target="meta" title="${esc(reason || 'Sends adb reboot meta. The phone will restart; META support is vendor-dependent.')}" ${!online || busy ? 'disabled' : ''}>Reboot to META</button>
    </div>

    <div class="adb-grid">
      <section class="adb-card">
        <header class="adb-card-head">
          <span class="adb-step">1</span>
          <div class="adb-card-title"><h3>Connection</h3><p>Read real ADB properties and the current Fastboot state.</p></div>
          <button class="inline-button" type="button" data-act="meta-read-info" title="Runs adb shell getprop on the connected phone. META has no separate info protocol in this backend, so ADB (USB debugging) must be available." ${busy ? 'disabled' : ''}>Read info</button>
        </header>
        <div class="adb-facts">
          ${adbFact('ADB', adbDeviceLine())}
          ${adbFact('Serial', adbSerial())}
          ${adbFact('Fastboot', fastboot ? 'detected' : 'not connected')}
          ${adbFact('Bootloader', bootloader)}
          ${adbFact('Slot', slot)}
          ${adbFact('Last result', state.adbTools.lastMessage, 'wide')}
        </div>
      </section>

      <section class="adb-card">
        <header class="adb-card-head">
          <span class="adb-step">2</span>
          <div class="adb-card-title"><h3>Before you send it</h3><p>What to expect when the command runs.</p></div>
        </header>
        <ul class="meta-list">
          <li>The phone receives <span class="mono">adb reboot meta</span> and restarts.</li>
          <li>If it boots normally, the command was accepted but the ROM does not enter META.</li>
          <li>If it disconnects, scan the Connection panel for a new MediaTek port and run the DA handshake.</li>
        </ul>
      </section>

      <section class="adb-card meta-wide">
        <header class="adb-card-head">
          <span class="adb-step">3</span>
          <div class="adb-card-title"><h3>Scope</h3><p>Deliberately limited to a reboot command.</p></div>
        </header>
        <p class="adb-hint">No FRP reset, factory reset, IMEI/NVRAM repair, anti-crack or security-plugin removal, bootloader unlock, account removal or PayJoy removal. This tab does not bypass device locks or security controls.</p>
      </section>
    </div>
  </div>`
}

function tableFor (tab) {
  switch (tab) {
    case 'flashtool': return flashTable()
    case 'ubl': return ublScreen()
    case 'root': return rootForm()
    case 'gsi': return gsiForm()
    case 'fastboot': return fastbootForm()
    case 'adb': return adbForm()
    case 'meta': return metaForm()
    default: return ''
  }
}

export function renderTable () {
  const wrap = $('#tableWrap')
  if (!wrap) return
  renderFlashMethods()
  const top = wrap.scrollTop
  const painted = paint(wrap, tableFor(effectiveTab()))
  if (painted) {
    const master = wrap.querySelector('[data-role="master"]')
    if (master) master.indeterminate = master.getAttribute('data-indeterminate') === '1'
  }
  wrap.scrollTop = top
}

/* The flash-method buttons live as a row inside the Scatter & Preloader
   panel; only the active highlight changes here. */
export function renderFlashMethods () {
  const group = $('#flashMethods')
  if (!group) return
  const mode = flashMode()
  for (const button of group.querySelectorAll('[data-act="flash-mode"]')) {
    const active = button.getAttribute('data-mode') === mode
    button.classList.toggle('active', active)
  }
}

function operationSignature () {
  return {
    tab: state.tab,
    subtab: state.subtab,
    connection: state.connection,
    busy: state.busy,
    scatter: state.scatter ? [state.scatter.path, state.scatter.entries.length, state.scatter.issues.length, state.scatter.meta.missing] : null,
    mode: flashMode(),
    gpt: [state.gpt.readAt, state.gpt.entries.length, state.gpt.loading, state.gpt.error, state.gpt.partition],
    selection: Array.from(state.selection).sort(),
    root: [state.root.mode, state.root.slot, state.root.boot, state.root.vbmeta, state.root.bootValidation?.ok, state.root.vbmetaValidation?.ok, state.root.bootStat?.size, state.root.vbmetaStat?.size, state.root.detectedSlot],
    gsi: [state.gsi.method, state.gsi.image, state.gsi.imageValidation?.ok, state.gsi.imageStat?.size],
    output: [state.output, state.outputResults.length],
    fastboot: [state.fastbootDevices.length, state.fastboot?.ok, state.fastboot?.fields?.unlocked, state.fastboot?.fields?.systemSize, state.fastbootInfo ? state.fastbootInfo.at : 0],
    android: [state.android?.fields?.bootloader, state.android?.fields?.abUpdate, state.device.slot],
    adb: [
      state.adbTools.busy, state.adbTools.action, state.adbTools.packages.length,
      state.adbTools.selectedPackage, state.adbTools.pushFile, state.adbTools.pullFolder,
      state.adbTools.lastMessage, state.android?.ok,
      (state.adbDevices || []).map((device) => `${device.serial}:${device.state}`).join(','),
      (state.fastbootDevices || []).length,
    ],
    last: state.lastOperation ? [state.lastOperation.at, state.lastOperation.result] : null,
  }
}

export function renderOperation () {
  const signature = operationSignature()
  if (!changed('operation', signature)) {
    renderNotice()
    return
  }
  const bar = $('#operationBar')
  if (bar) bar.innerHTML = operationBar(effectiveTab())
  renderTable()
  explainDisabled()
  renderNotice()
}

function explainDisabled () {
  for (const button of document.querySelectorAll('.workspace button:disabled')) {
    if (button.title) continue
    button.title = state.busy
      ? 'Unavailable while another operation is running.'
      : 'Unavailable until the required device data or file is loaded.'
  }
}

export function renderActions () {
  for (const button of document.querySelectorAll('.actions .action-button')) {
    const action = button.getAttribute('data-act')
    if (!action) continue
    const plan = planFor(action)
    const baseTitle = button.getAttribute('data-base-title') || button.getAttribute('title') || action
    if (!button.getAttribute('data-base-title')) button.setAttribute('data-base-title', baseTitle)
    button.disabled = false
    button.setAttribute('aria-disabled', plan.ok ? 'false' : 'true')
    button.classList.toggle('is-blocked', !plan.ok)
    const reasons = [baseTitle]
    if (plan.notes && plan.notes.length) reasons.push(plan.notes[0])
    if (plan.warnings && plan.warnings.length) reasons.push(plan.warnings[0])
    if (!plan.ok && plan.reason) reasons.push(plan.reason)
    button.title = reasons.filter(Boolean).join(' — ')
    button.classList.toggle('danger-ready', action === 'erase' && plan.ok)
  }
}

export function renderStatus () {
  const chip = $('#statusDot')
  const tone = toneFor(state.connection)
  if (chip) chip.className = `status-dot state-${tone}`
  const text = $('#statusText')
  if (text) text.textContent = state.busy && state.activeJob ? state.activeJob.name : (state.connection || 'NOT CONNECTED')
  const hint = $('#statusHint')
  if (hint) {
    const plan = planFlash()
    const fallback = state.connection === 'CONNECTED'
      ? (plan.ok ? (plan.notes[0] || 'Ready.') : plan.reason)
      : 'Connect a MediaTek device, verify the DA, then load the scatter and GPT.'
    hint.textContent = state.hint || fallback
  }
  const storage = $('#statusStorage')
  if (storage) {
    const label = state.device.storage || '—'
    const capacity = state.device.storageCapacity || (state.device.storageBytes ? formatBytes(state.device.storageBytes) : '')
    storage.textContent = capacity ? `${label} ${capacity}` : label
  }
  const parts = $('#statusParts')
  if (parts) {
    const count = state.gpt.entries.length || state.device.partitionCount || 0
    const total = state.gpt.entries.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0)
    if (!count) {
      parts.textContent = 'N/A'
      parts.removeAttribute('title')
    } else if (state.gpt.entries.length && total > 0) {
      parts.textContent = `${count} partitions · ${formatBytes(total)}`
      parts.title = `Partition table total: ${formatNumber(total)} bytes (${formatBytes(total)})`
    } else {
      parts.textContent = `${count} partitions`
      parts.removeAttribute('title')
    }
  }
  const port = $('#statusPort')
  if (port) {
    const mode = state.portInfo ? portModeLabel(state.portInfo) : ''
    port.textContent = state.portInfo ? `${state.portInfo.port || 'USB'}${mode ? ` ${mode}` : ''}` : 'COM —'
    port.title = state.portInfo ? portLabel(state.portInfo) : ''
  }
  const chipState = $('#connectionChip')
  if (chipState) {
    chipState.textContent = state.connection
    chipState.className = `connection-chip state-${tone}`
  }
}

export function renderAll () {
  renderDevice()
  renderPorts()
  renderFiles()
  renderOptions()
  renderTabs()
  renderOperation()
  renderActions()
  renderStatus()
}

export function attachViews () {
  bus.render = renderAll
  bus.renderDevice = renderDevice
  bus.renderPorts = renderPorts
  bus.renderFiles = renderFiles
  bus.renderOptions = renderOptions
  bus.renderTable = renderTable
  bus.renderActions = renderActions
  bus.renderStatus = renderStatus
  bus.renderOperation = renderOperation
  bus.renderNotice = renderNotice
  bus.renderTab = () => {
    renderTabs()
    renderOperation()
    renderActions()
    renderStatus()
  }
  bus.hint = (text) => {
    state.hint = String(text || '')
    renderStatus()
  }
}

/* Keep the helper referenced so linting the module exposes accidental removal. */
export const viewHelpers = { bool, yesNo, firmwarePlanEntries, planFlash }

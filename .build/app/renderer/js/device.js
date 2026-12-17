'use strict'

import { state } from './state.js'
import { bus } from './bus.js'
import { logInfo, logOk, logWarn, logError, logDim, logProgress, setProgress, setStopEnabled } from './log.js'
import { basename, formatBytes, sleep } from './format.js'
import { toast } from './modal.js'
import { runAntumbra, isBusy } from './jobs.js'
import { saveSettings } from './settings.js'

const STATES = () => window.ShelbyConnection.STATES

const SCAN_TIMEOUT_MS = 20000
const SCAN_POLL_MS = 1000
let scanToken = 0
/* Fingerprint of the last rendered probe result. Idle polls compare against
   it so an unchanged scan never repaints the workspace. */
let lastProbeKey = ''

function connectionApi () {
  return window.ShelbyConnection
}

export function toneFor (connectionState) {
  return connectionApi().statusTone(connectionState)
}

export function portModeLabel (port) {
  const mode = String(port?.mode || '').toLowerCase()
  if (mode === 'brom') return 'BROM'
  if (mode === 'preloader') return 'PreLoader'
  if (mode === 'da') return 'DA'
  return ''
}

export function portLabel (port) {
  if (!port) return 'COM —'
  const head = port.port ? `${port.port}` : 'USB'
  const name = port.name || (port.mtk ? 'MediaTek device' : 'Port')
  const mode = portModeLabel(port)
  const alreadyNamed = mode && new RegExp(mode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(name)
  return `${head} · ${mode && !alreadyNamed ? `${mode} · ` : ''}${name}`
}

export function selectedPort () {
  return state.ports.find((port) => port.id === state.portId) || null
}

export function setHint (text) {
  state.hint = String(text || '')
  bus.renderStatus()
}

export function setConnection (nextState, options = {}) {
  const previous = state.connection
  state.connection = nextState
  if (nextState === STATES().CONNECTED) {
    if (options.verifiedPort) state.verifiedPort = options.verifiedPort
    if (!state.verifiedAt || previous !== STATES().CONNECTED) state.verifiedAt = Date.now()
    state.deviceStale = false
  } else if (nextState !== STATES().OPERATION_RUNNING) {
    if ([STATES().DISCONNECTED, STATES().NOT_CONNECTED, STATES().HANDSHAKE_FAILED, STATES().AUTH_REQUIRED, STATES().UNSUPPORTED_DEVICE].includes(nextState)) {
      state.verifiedPort = ''
      state.verifiedAt = 0
    }
  }
  if (options.hint != null) state.hint = String(options.hint)
  if (options.port) state.portInfo = options.port
  bus.renderDevice()
  bus.renderStatus()
  bus.renderActions()
}

export function isConnected () {
  return state.connection === STATES().CONNECTED
}

export async function requireConnection (actionLabel = 'This operation') {
  if (isConnected()) return true
  if (isBusy()) {
    const message = state.connection === STATES().OPERATION_FAILED
      ? 'Re-verify the device connection before starting another destructive operation.'
      : state.connection === STATES().AUTH_REQUIRED
        ? 'The device requires a valid authentication file before it can continue.'
        : 'Scan the port, complete the DA handshake, and wait for CONNECTED.'
    toast('warn', `${actionLabel} needs a verified device`, message)
    setHint(message)
    return false
  }
  return waitForDeviceConnection('mtk', actionLabel)
}

const WAIT_POLL_MS = 1000
const WAIT_HEARTBEAT_MS = 10000

/* TMT Pro style: every start of work first logs the selected function, method
   and files, then the wait-for-device line. */
function selectedFilesSummary () {
  const parts = []
  if (state.scatter && state.scatter.path) parts.push(`scatter: ${basename(state.scatter.path)}`)
  else parts.push('scatter: none loaded')
  if (state.settings && state.settings.preloader) parts.push(`preloader: ${basename(state.settings.preloader)}`)
  else parts.push('preloader: optional not set')
  if (state.settings && state.settings.auth) parts.push(`auth: ${basename(state.settings.auth)}`)
  else parts.push('auth: none')
  return parts.join(' · ')
}

function logSelection (kind, actionLabel) {
  const methodLabel = kind === 'mtk'
    ? 'MediaTek DA (flash backend)'
    : kind === 'adb'
      ? 'ADB (Android platform tools)'
      : 'Fastboot protocol'
  logInfo(`Selected operation: ${actionLabel}.`)
  logInfo(`Selected method: ${methodLabel}.`)
  logInfo(`Selected files: ${selectedFilesSummary()}.`)
}

/* TMT-style waiting for device. Every work action starts here when no device is
   verified yet: the log prints "waiting for device", the connection panel shows
   WAITING, and polling continues until the port appears or the user presses
   STOP. kind = 'mtk' | 'adb' | 'fastboot'. Returns true when the device is
   ready (for mtk: after a completed DA handshake). */
export async function waitForDeviceConnection (kind = 'mtk', actionLabel = 'This operation', { timeoutMs = 0 } = {}) {
  if (kind === 'mtk' && isConnected()) return true
  if (isBusy()) {
    toast('warn', 'Operation in progress', 'Press STOP to end the current operation before starting another one.')
    return false
  }

  const kinds = {
    mtk: 'MediaTek device',
    adb: 'ADB device',
    fastboot: 'fastboot device',
  }
  const expectation = {
    mtk: 'connect the phone in BROM or preloader mode — the DA handshake starts automatically on detection',
    adb: 'enable USB debugging, accept the authorization prompt and connect the phone',
    fastboot: 'boot the phone into fastboot (bootloader) mode',
  }

  const token = ++scanToken
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity
  state.scan.active = true
  state.scan.deadline = timeoutMs > 0 ? deadline : Date.now() + 24 * 60 * 60 * 1000
  state.scan.startedAt = Date.now()
  const startedAt = Date.now()
  logSelection(kind, actionLabel)
  setConnection(STATES().WAITING, {
    hint: `Waiting for a ${kinds[kind]} — ${expectation[kind]}. Press STOP to cancel the wait.`,
  })
  logInfo(`Waiting for a ${kinds[kind]}… ${expectation[kind]}.`)
  if (timeoutMs <= 0) state.indefiniteWait = true
  setStopEnabled(true)
  bus.render()

  try {
    let lastHeartbeat = Date.now()
    while (Date.now() < deadline) {
      if (token !== scanToken || !state.scan.active) {
        logWarn(`Waiting was cancelled by the user — ${actionLabel} was not started.`)
        setConnection(STATES().NOT_CONNECTED, { hint: 'Waiting for device was cancelled. Start the action again to wait once more.' })
        return false
      }

      let probe
      try {
        probe = await window.api.probe.all(true)
      } catch (error) {
        state.probeError = String(error.message || error)
        await sleep(WAIT_POLL_MS)
        continue
      }
      if (token !== scanToken || !state.scan.active) {
        logWarn(`Waiting was cancelled by the user — ${actionLabel} was not started.`)
        setConnection(STATES().NOT_CONNECTED, { hint: 'Waiting for device was cancelled. Start the action again to wait once more.' })
        return false
      }

      state.adbDevices = Array.isArray(probe.adb) ? probe.adb : []
      state.fastbootDevices = Array.isArray(probe.fastboot) ? probe.fastboot : []
      if (kind === 'mtk') {
        applyProbe(probe, { silent: true, preserveState: true })
        const chosen = selectedPort()
        /* A port chosen earlier, or restored from a previous session, can outlive
           the device it belonged to. While the wait is explicitly for a MediaTek
           device, a real MediaTek port wins over that stale selection — otherwise
           the loop would sit on a dead port with the phone already connected. */
        const port = chosen && chosen.mtk ? chosen : (state.ports.find((item) => item.mtk) || null)
        if (port && port.mtk) {
          logInfo(`MediaTek USB port detected: ${portLabel(port)}.`)
          logProgress('Running the DA handshake…')
          return await verifyConnection(port)
        }
        setConnection(STATES().WAITING, {
          hint: `Waiting for a MediaTek device… connect the phone in BROM or preloader mode. Press STOP to cancel the wait.`,
        })
      } else if (kind === 'adb') {
        const ready = state.adbDevices.find((device) => device.state === 'device')
        if (ready) {
          logOk(`ADB device detected: ${ready.serial} (${ready.state}).`)
          await refreshAndroidInfo({ silent: true })
          bus.render()
          return true
        }
        setConnection(STATES().WAITING, {
          hint: 'Waiting for an ADB device… enable USB debugging, accept the authorization prompt and connect the phone. Press STOP to cancel the wait.',
        })
      } else if (kind === 'fastboot') {
        const ready = (state.fastbootDevices || [])[0]
        if (ready) {
          logOk(`Fastboot device detected: ${ready.serial || '(first device)'}.`)
          bus.render()
          return true
        }
        setConnection(STATES().WAITING, {
          hint: 'Waiting for a fastboot device… boot the phone into fastboot (bootloader) mode. Press STOP to cancel the wait.',
        })
      }
      bus.renderPorts()
      bus.renderStatus()
      bus.renderActions()
      if (Date.now() - lastHeartbeat >= WAIT_HEARTBEAT_MS) {
        lastHeartbeat = Date.now()
        logInfo(`Still waiting for a ${kinds[kind]}… (${Math.round((Date.now() - startedAt) / 1000)} s elapsed).`)
      }
      await sleep(WAIT_POLL_MS)
    }

    finishScan()
    const plural = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
    logWarn(`No ${kinds[kind]} appeared within ${plural} s — ${actionLabel} was not started. Press the action again to keep waiting.`)
    setConnection(STATES().NOT_CONNECTED, { hint: `No ${kinds[kind]} was detected within ${plural} s. Start the action again to wait once more.` })
    bus.render()
    return false
  } finally {
    state.indefiniteWait = false
    setStopEnabled(false)
    finishScan()
  }
}

function clearPartitionData () {
  state.gpt.entries = []
  state.gpt.meta = null
  state.gpt.path = ''
  state.gpt.source = ''
  state.gpt.error = ''
  state.gpt.readAt = 0
  state.gpt.loading = false
  state.selection.clear()
  state.outputResults = []
}

export function resetDeviceInfo () {
  for (const key of Object.keys(state.device)) {
    state.device[key] = typeof state.device[key] === 'number' ? 0 : ''
  }
  state.deviceStale = false
  state.android = null
  state.fastboot = null
  state.root.detectedSlot = ''
}

export function markDisconnected (reason = 'The MediaTek device was removed.') {
  const wasActive = state.connection === STATES().CONNECTED ||
    state.connection === STATES().OPERATION_RUNNING ||
    state.connection === STATES().OPERATION_COMPLETED
  state.portInfo = null
  setConnection(STATES().DISCONNECTED, { hint: reason })
  state.deviceStale = true
  clearPartitionData()
  if (wasActive) {
    logWarn(`${reason}`)
    toast('warn', 'Device disconnected', reason)
  }
  bus.render()
}

function choosePort (ports) {
  if (!Array.isArray(ports) || !ports.length) return ''
  if (state.portId && ports.some((port) => port.id === state.portId)) return state.portId
  const mtk = ports.find((port) => port.mtk)
  if (mtk) {
    state.portExplicit = false
    return mtk.id
  }
  return ''
}

export function applyProbe (data, { silent = true, preserveState = false } = {}) {
  const portData = data && data.ports ? data.ports : { ports: [], error: '' }
  const ports = Array.isArray(portData.ports) ? portData.ports : []
  state.ports = ports
  state.probeError = portData.error || ''
  state.adbDevices = Array.isArray(data?.adb) ? data.adb : []
  state.fastbootDevices = Array.isArray(data?.fastboot) ? data.fastboot : []

  const nextPortId = choosePort(ports)
  if (nextPortId !== state.portId) {
    state.portId = nextPortId
    saveSettings({ port: nextPortId }).catch(() => {})
  }
  state.portInfo = selectedPort()

  const verified = state.verifiedPort
    ? ports.find((port) => port.id === state.verifiedPort && port.mtk)
    : null
  const running = preserveState || state.connection === STATES().OPERATION_RUNNING
  if (verified) {
    state.portInfo = verified
  } else if (verified === null && state.verifiedPort) {
    markDisconnected('The verified MediaTek device is no longer present.')
    return
  }

  if (!running) {
    if (!ports.length) {
      if (state.connection !== STATES().DISCONNECTED || !state.deviceStale) {
        setConnection(STATES().NOT_CONNECTED, { hint: 'Connect a MediaTek device in BROM or preloader mode, then scan again.' })
      }
    } else if (state.portInfo && state.portInfo.mtk) {
      if (state.connection !== STATES().CONNECTED) {
        setConnection(STATES().PORT_DETECTED, { hint: 'MediaTek port detected. Click the refresh button to run the DA handshake.' })
      }
    } else if (state.portExplicit && state.portInfo) {
      setConnection(STATES().UNSUPPORTED_DEVICE, { hint: 'The selected port does not identify as a MediaTek device.' })
    } else if (state.connection !== STATES().CONNECTED) {
      setConnection(STATES().NOT_CONNECTED, { hint: 'No MediaTek port detected. Other serial ports are listed below.' })
    }
  }

  if (!silent) {
    logInfo(`Port scan: ${ports.length} serial/USB port${ports.length === 1 ? '' : 's'}, ${ports.filter((port) => port.mtk).length} MediaTek.`)
    if (portData.error) logWarn(`Port enumeration warning: ${portData.error}`)
  }
  /* Idle polls must not repaint anything: a 4-second repaint landing between
     mousedown and mouseup cancels the click and closes open dropdowns (the
     "first press does nothing" report). Repaint only when the probe result or
     the connection state actually changed. */
  const probeKey = JSON.stringify({
    ports: ports.map((port) => [port.id, port.mtk, port.name, port.mode]),
    adb: state.adbDevices.map((device) => [device.serial, device.state]),
    fastboot: state.fastbootDevices.map((device) => [device.serial, device.state]),
    port: state.portId,
    connection: state.connection,
    error: state.probeError,
    stale: state.deviceStale,
  })
  if (probeKey === lastProbeKey && silent && !preserveState) return ports
  lastProbeKey = probeKey
  bus.renderPorts()
  bus.render()
  return ports
}

function finishScan () {
  state.scan.active = false
  state.scan.deadline = 0
  state.scan.startedAt = 0
}

export function cancelScan (reason = 'Device scan stopped by the user.') {
  if (!state.scan.active) return false
  scanToken++
  finishScan()
  setConnection(STATES().NOT_CONNECTED, { hint: reason })
  logWarn(`${reason}`)
  bus.render()
  return true
}

function probeSummary (data) {
  const ports = Array.isArray(state.ports) ? state.ports : []
  const mtk = ports.filter((port) => port.mtk)
  const adb = Array.isArray(data?.adb) ? data.adb : []
  const parts = [`${ports.length} serial/USB port${ports.length === 1 ? '' : 's'}`]
  parts.push(mtk.length ? `${mtk.length} MediaTek` : '0 MediaTek')
  if (state.probeError) parts.push(`enumeration warning: ${state.probeError}`)
  if (adb.length) parts.push(`ADB: ${adb.map((device) => `${device.serial} (${device.state})`).join(', ')}`)
  return parts.join(' · ')
}

export async function scanForDevice ({ timeoutMs = SCAN_TIMEOUT_MS, silent = false } = {}) {
  if (state.scan.active) {
    cancelScan()
    return false
  }
  if (isBusy()) {
    toast('warn', 'Operation in progress', 'Wait for the current operation to finish before scanning ports.')
    return false
  }
  const connectedPort = selectedPort()
  if (isConnected() && connectedPort && connectedPort.mtk) {
    logInfo(`Re-verifying the connected port ${portLabel(connectedPort)}.`)
    return verifyConnection(connectedPort)
  }

  const token = ++scanToken
  const seconds = Math.max(1, Math.round(timeoutMs / 1000))
  state.scan.active = true
  state.scan.deadline = Date.now() + timeoutMs
  state.scan.startedAt = Date.now()
  setConnection(STATES().WAITING, {
    hint: `Waiting for a MediaTek device… connect the phone in BROM or preloader mode. Scanning for up to ${seconds} s.`,
  })
  logInfo(`Waiting for a MediaTek device (up to ${seconds} s). Connect the phone in BROM or preloader mode.`)
  bus.render()

  let lastSummary = ''
  while (state.scan.active && token === scanToken && Date.now() < state.scan.deadline) {
    let data
    try {
      data = await window.api.probe.all(true)
    } catch (error) {
      state.probeError = String(error.message || error)
      if (state.probeError !== lastSummary) {
        lastSummary = state.probeError
        logWarn(`Scan attempt failed: ${state.probeError}`)
      }
      await sleep(800)
      continue
    }
    if (token !== scanToken || !state.scan.active) return false

    applyProbe(data, { silent: true, preserveState: true })
    const port = selectedPort()
    if (port && port.mtk) {
      finishScan()
      logOk(`MediaTek device detected: ${portLabel(port)}. Starting the DA handshake.`)
      bus.render()
      return verifyConnection(port)
    }

    const summary = probeSummary(data)
    if (summary !== lastSummary) {
      lastSummary = summary
      logInfo(`Still waiting: ${summary}.`)
    }
    const remaining = Math.max(0, Math.ceil((state.scan.deadline - Date.now()) / 1000))
    setConnection(STATES().WAITING, {
      hint: `Waiting for a MediaTek device… ${remaining} s remaining. Connect the phone in BROM or preloader mode; the tool will handshake automatically when it appears.`,
    })
    bus.renderPorts()
    await sleep(SCAN_POLL_MS)
  }

  if (token !== scanToken || !state.scan.active) return false
  finishScan()

  const details = []
  if (!state.ports.length) details.push('Windows reports no COM or USB serial port.')
  else details.push(`${state.ports.length} serial/USB port${state.ports.length === 1 ? ' was' : 's were'} found, but none identify as MediaTek.`)
  if (state.adbDevices.length) {
    details.push(`ADB device${state.adbDevices.length === 1 ? '' : 's'} detected (${state.adbDevices.map((device) => `${device.serial} ${device.state}`).join(', ')}); ADB is not a BROM/preloader port.`)
  }
  if (state.probeError) details.push(`Port enumeration warning: ${state.probeError}`)
  const message = `No MediaTek device appeared within ${seconds} s. ${details.join(' ')} Check the USB data cable, install the MediaTek drivers from About, and put the phone in BROM or preloader mode.`
  setConnection(STATES().NOT_CONNECTED, { hint: message })
  logWarn(`${message}`)
  toast('warn', 'No MediaTek device found', message)
  bus.render()
  return false
}

export function selectPort (id) {
  state.portId = String(id || '')
  state.portExplicit = true
  state.portInfo = selectedPort()
  state.verifiedPort = ''
  saveSettings({ port: state.portId }).catch(() => {})
  if (!state.portId) {
    setConnection(STATES().NOT_CONNECTED, { hint: 'Select a MediaTek port and scan again.' })
    return null
  }
  if (!state.portInfo) {
    setConnection(STATES().NOT_CONNECTED, { hint: 'The selected port is no longer present.' })
    return null
  }
  if (!state.portInfo.mtk) {
    setConnection(STATES().UNSUPPORTED_DEVICE, { hint: 'The selected port does not identify as a MediaTek device.' })
    return state.portInfo
  }
  setConnection(STATES().PORT_DETECTED, { hint: 'Port selected. Starting the DA handshake…' })
  logInfo(`Selected ${portLabel(state.portInfo)}.`)
  bus.renderPorts()
  return state.portInfo
}

export async function pollPorts () {
  if (state.busy || state.scan.active || document.hidden) return
  try {
    const data = await window.api.probe.all(false)
    applyProbe(data, { silent: true })
  } catch (error) {
    state.probeError = String(error.message || error)
    bus.renderStatus()
  }
}

function cleanBackendLines (lines) {
  const list = Array.isArray(lines) ? lines : [lines]
  return list
    .map((line) => String(line == null ? '' : line).replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '').trim())
    .filter(Boolean)
}

function backendFailureDetail (lines) {
  const cleaned = cleanBackendLines(lines)
  if (!cleaned.length) return ''
  const useful = cleaned.filter((line) => /error|fail|denied|timeout|timed out|auth|handshake|preloader|brom|download agent|no device|cannot|unable|not found|unsupported|invalid|usb|da\b/i.test(line))
  const pool = useful.length ? useful : cleaned
  return pool.slice(-4).join(' | ').slice(0, 600)
}

export async function verifyConnection (port) {
  if (!port || !port.mtk) {
    toast('warn', 'Select a MediaTek port', 'The selected port is not identified as a MediaTek device.')
    return false
  }
  if (isBusy()) {
    toast('warn', 'Operation in progress', 'Wait for the current operation to finish first.')
    return false
  }
  resetDeviceInfo()
  clearPartitionData()
  state.portInfo = port
  setConnection(STATES().CONNECTING, { hint: `Opening ${port.port || 'USB'} and preparing the DA session…` })
  logInfo(`Connecting to ${portLabel(port)}.`)
  await sleep(120)
  setConnection(STATES().HANDSHAKING, { hint: 'Sending the DA and waiting for a storage response…' })

  let result
  try {
    result = await runAntumbra(['storage-info'], [], {
      name: 'Connection test',
      progressLabel: 'DA handshake',
      timeoutMs: 180000,
      onLine: (line) => applyStorageLine(line),
    })
  } catch (error) {
    const detail = String(error.message || error)
    const message = `The DA handshake could not start: ${detail}`
    setConnection(STATES().HANDSHAKE_FAILED, { hint: message })
    logError(`${message}`)
    toast('error', 'Connection failed', message)
    return false
  }

  if (result.cancelled) {
    setConnection(STATES().NOT_CONNECTED, { hint: 'Connection test stopped by the user.' })
    logWarn('Connection test stopped.')
    return false
  }

  const output = result.lines.join('\n')
  if (result.code === 0) {
    applyStorageInfo(result.lines)
    state.verifiedPort = port.id
    setConnection(STATES().CONNECTED, {
      verifiedPort: port.id,
      port,
      hint: 'Connected. Device storage responded through the DA.',
    })
    state.verifiedAt = Date.now()
    logOk('DA handshake completed. Connection verified.')
    toast('ok', 'Device connected', 'The DA handshake and storage query completed.')
    if (state.options.readInfo) await refreshAndroidInfo({ silent: true })
    bus.render()
    return true
  }

  const detail = backendFailureDetail(result.lines)
  const classified = connectionApi().classifyFailure(result.lines, { handshake: true })
  let message = 'The DA handshake failed. Check the cable, drivers, DA and auth files.'
  if (/no download agent|da file|da not found|no compatible da/i.test(output)) {
    message = 'The backend could not load a DA. Select a compatible DA file for this chip.'
  } else if (classified === STATES().AUTH_REQUIRED) {
    message = 'The device requires a valid .auth file (DAA/SLA). Select one and try again.'
  } else if (classified === STATES().UNSUPPORTED_DEVICE) {
    message = 'The backend reports an unsupported chip or device.'
  } else if (classified === STATES().HANDSHAKE_FAILED && /preloader/i.test(output)) {
    message = 'The device may need its matching preloader file for a BROM handshake.'
  }
  const fullMessage = detail ? `${message} Backend: ${detail}` : message
  setConnection(classified, { hint: fullMessage })
  logError(`${fullMessage}`)
  toast('error', 'Connection failed', fullMessage)
  if (classified === STATES().DISCONNECTED) clearPartitionData()
  bus.render()
  return false
}

function storageLabel (value) {
  const normalized = window.ShelbyValidation.normalizeStorage(value)
  if (normalized === 'EMMC') return 'eMMC'
  if (normalized === 'UFS') return 'UFS'
  if (normalized === 'NAND') return 'NAND'
  return value || ''
}

function applyStorageLine (line) {
  const text = String(line || '').trim()
  if (!text) return
  const type = text.match(/Storage Type:\s*([A-Za-z0-9_]+)/i)
  if (type) {
    state.device.storage = storageLabel(type[1])
    bus.renderDevice()
  }
  const count = text.match(/Number of Partitions:\s*(\d+)/i)
  if (count) {
    state.device.partitionCount = Number(count[1]) || 0
    bus.renderDevice()
  }
  // The backend prints "    Total Size: 0x<hex>" with no unit word, so the
  // optional "bytes" suffix and the optional human-readable parenthetical are
  // both tolerated instead of required.
  const total = text.match(/Total Size:\s*(0x[0-9a-f]+|\d+)(?:\s+bytes)?(?:\s*\(([^)]+)\))?/i)
  if (total) {
    const bytes = /^0x/i.test(total[1]) ? Number.parseInt(total[1].slice(2), 16) : Number(total[1])
    if (Number.isFinite(bytes) && bytes > 0) {
      state.device.storageBytes = bytes
      state.device.storageCapacity = total[2] || formatBytes(bytes)
    }
    bus.renderDevice()
  }
}

export function applyStorageInfo (lines) {
  for (const line of lines || []) {
    applyStorageLine(line)
    const cid = String(line || '').match(/(?:EMMC|UFS) CID:\s*([0-9A-Fa-f]+)/i)
    if (cid) state.device.cid = cid[1]
  }
  bus.renderDevice()
}

function cleanValue (value) {
  return value && value !== 'N/A' ? String(value) : ''
}

function applyAndroidFields (result) {
  if (!result || !result.ok || !result.fields) return
  const fields = result.fields
  state.device.manufacturer = cleanValue(fields.manufacturer) || state.device.manufacturer
  state.device.brand = cleanValue(fields.brand) || state.device.brand
  state.device.model = cleanValue(fields.model) || state.device.model
  state.device.chipset = cleanValue(fields.soc) || state.device.chipset
  state.device.platform = cleanValue(fields.platform) || state.device.platform
  state.device.hardware = cleanValue(fields.hardware) || state.device.hardware
  state.device.android = cleanValue(fields.android) || state.device.android
  state.device.build = cleanValue(fields.build) || state.device.build
  state.device.securityPatch = cleanValue(fields.securityPatch) || state.device.securityPatch
  state.device.bootloader = cleanValue(fields.bootloader) || state.device.bootloader
  state.device.serial = cleanValue(fields.serial) || state.device.serial
  state.device.dataBytes = Number(fields.storageBytes) || state.device.dataBytes
  if (fields.slot && fields.slot !== 'N/A') {
    const letter = String(fields.slot).replace(/^_/, '').toUpperCase()
    state.device.slot = letter === 'A' || letter === 'B' ? letter : ''
    if (state.device.slot) state.root.detectedSlot = state.device.slot
  }
  state.android = result
  bus.renderDevice()
}

function applyFastbootFields (result) {
  if (!result || !result.ok || !result.fields) return
  const fields = result.fields
  if (fields.currentSlot && fields.currentSlot !== 'N/A') {
    const letter = String(fields.currentSlot).replace(/^_/, '').toUpperCase()
    if (!state.device.slot && (letter === 'A' || letter === 'B')) {
      state.device.slot = letter
      state.root.detectedSlot = letter
    }
  }
  if (!state.device.bootloader && fields.unlocked) {
    if (/^yes$/i.test(fields.unlocked)) state.device.bootloader = 'Unlocked'
    else if (/^no$/i.test(fields.unlocked)) state.device.bootloader = 'Locked'
  }
  state.fastboot = result
  bus.renderDevice()
}

export async function refreshAndroidInfo ({ silent = false } = {}) {
  const [androidResult, fastbootResult] = await Promise.allSettled([
    window.api.device.androidInfo(),
    window.api.device.fastbootInfo(),
  ])
  if (androidResult.status === 'fulfilled') {
    const value = androidResult.value
    if (value && value.ok) {
      applyAndroidFields(value)
      if (!silent) logInfo(`Android device ${value.serial}: ${state.device.brand} ${state.device.model}`.trim())
    } else if (!silent && value?.error && !/no adb device/i.test(value.error)) {
      logDim(`ADB: ${value.error}`)
    }
  }
  if (fastbootResult.status === 'fulfilled') {
    const value = fastbootResult.value
    if (value && value.ok) {
      applyFastbootFields(value)
      if (!silent) logInfo(`Fastboot device ${value.serial} detected.`)
    }
  }
  bus.render()
  return {
    android: androidResult.status === 'fulfilled' ? androidResult.value : null,
    fastboot: fastbootResult.status === 'fulfilled' ? fastbootResult.value : null,
  }
}

export async function detectActiveSlot ({ silent = false } = {}) {
  const known = state.device.slot || state.root.detectedSlot
  if (known === 'A' || known === 'B') return known
  if (!isConnected() || isBusy()) return ''
  try {
    const result = await runAntumbra(['get-active-slot'], [], {
      name: 'Detect active slot',
      progressLabel: 'Reading active slot',
      timeoutMs: 120000,
    })
    if (result.code !== 0) {
      if (!silent) logWarn('The backend could not determine the active slot.')
      return ''
    }
    for (const line of result.lines) {
      const match = String(line).match(/Active slot:\s*([ab])/i)
      if (match) {
        const letter = match[1].toUpperCase()
        state.root.detectedSlot = letter
        state.device.slot = letter
        bus.render()
        if (!silent) logOk(`Active slot: ${letter}`)
        return letter
      }
    }
    if (!silent) logWarn('The backend returned no active slot. Select Slot A or Slot B explicitly.')
    return ''
  } catch (error) {
    if (!silent) logWarn(`${error.message || error}`)
    return ''
  }
}

export function beginOperation (label) {
  if (!isConnected()) return false
  state.operation = { label, started: Date.now() }
  state.connection = STATES().OPERATION_RUNNING
  setProgress(label, null, 'busy')
  bus.render()
  return true
}

export function endOperation (result, message = '') {
  const label = state.operation?.label || 'Operation'
  state.lastOperation = {
    result,
    label,
    message: String(message || ''),
    at: Date.now(),
  }
  state.operation = null
  const present = Boolean(selectedPort()?.mtk || (state.portInfo && state.portInfo.mtk))
  if (result === 'completed') {
    if (present) {
      state.verifiedPort = state.verifiedPort || state.portId
      setConnection(STATES().CONNECTED, {
        verifiedPort: state.verifiedPort,
        port: state.portInfo,
        hint: message || `${label} completed.`,
      })
    } else {
      markDisconnected('The device disconnected after the operation.')
    }
  } else if (result === 'cancelled') {
    if (present) {
      setConnection(STATES().CONNECTED, {
        verifiedPort: state.verifiedPort,
        port: state.portInfo,
        hint: 'Operation stopped. Review the log before continuing.',
      })
    } else {
      markDisconnected('The device disconnected during the operation.')
    }
  } else {
    if (present) {
      setConnection(STATES().OPERATION_FAILED, {
        hint: message || `${label} failed. Re-verify the connection before continuing.`,
      })
    } else {
      markDisconnected('The device disconnected during the operation.')
    }
  }
  /* After every operation the tool says out loud that it is ready again —
     the wait engine and the action rail stay fully alive. */
  if (result === 'completed') logOk(`${label} finished — every function is ready to run again.`)
  else if (result === 'cancelled') logInfo(`${label} was stopped — the tool is ready for the next action.`)
  else logWarn(`${label} ended with errors — the other functions stay available; fix the reported condition before repeating this one.`)
  bus.render()
}

export function activeSlotDisplay () {
  const slot = state.root.detectedSlot || state.device.slot
  return slot === 'A' || slot === 'B' ? slot : 'N/A'
}

export function deviceIsAb () {
  const ab = state.android?.fields?.abUpdate
  if (ab === 'true') return true
  if (ab === 'false') return false
  const slot = state.root.detectedSlot || state.device.slot
  if (slot === 'A' || slot === 'B') return true
  return null
}

export function daDisplay () {
  const file = state.settings?.da
  return file ? basename(file) : 'Built-in'
}

export function daStatusDisplay () {
  if (state.connection === STATES().CONNECTED || state.connection === STATES().OPERATION_RUNNING) return 'Verified'
  if (state.connection === STATES().HANDSHAKING || state.connection === STATES().CONNECTING) return 'Handshaking'
  return 'Not verified'
}

'use strict'

import { state } from './state.js'
import { bus } from './bus.js'
import { setProgress, setStopEnabled, logProgress, logError, logWarn, logLine, classifyLine } from './log.js'
import { percentFromLine } from './format.js'

let active = null
let sequence = 0
let listening = false

/* Backend output must stay internal-safe: any tool name is rewritten to a
   neutral label before a line is shown in the log panel. */
function scrubLine (line) {
  return String(line).replace(/antumbra/gi, 'backend')
}

/*
 * The engine narrates the handshake in plain console lines ("Found MTK port:
 * COM3", "Starting handshake...", "Uploading XML DA1..."). Dropping those left
 * the panel blind for the whole handshake, so a stall looked like a freeze with
 * no stage attached to it. Each known stage is translated into one tagged line;
 * anything unrecognised stays out of the panel so the console never leaks raw.
 */
const ENGINE_STAGES = [
  [/waiting for mtk device/i, 'info', () => 'Waiting for a MediaTek device…'],
  [/found mtk port:?\s*(.+)$/i, 'ok', (m) => `MediaTek device answered on ${m[1].trim()}.`],
  [/initializing device/i, 'progress', () => 'Initializing the device…'],
  [/starting handshake/i, 'progress', () => 'Sending the bootrom handshake…'],
  [/handshake completed/i, 'ok', () => 'Handshake completed.'],
  [/auth sent successfully/i, 'ok', () => 'Auth file accepted.'],
  [/^chip:\s*(.+)$/i, 'info', (m) => `Chip: ${m[1].trim()}`],
  [/^hw code:\s*(.+)$/i, 'info', (m) => `Hardware code ${m[1].trim()}.`],
  [/^hw subcode:\s*(.+)$/i, 'info', (m) => `Hardware subcode ${m[1].trim()}.`],
  [/^sbc:\s*(.+)$/i, 'info', (m) => `Secure boot: ${m[1].trim()}.`],
  [/^sla:\s*(.+)$/i, 'info', (m) => `SLA: ${m[1].trim()}.`],
  [/^daa:\s*(.+)$/i, 'info', (m) => `DAA: ${m[1].trim()}.`],
  [/uploading xml da1/i, 'progress', () => 'Uploading the first DA stage…'],
  [/sent da1/i, 'progress', () => 'First DA stage sent — jumping to it.'],
  [/uploading xml da2/i, 'progress', () => 'Uploading the second DA stage…'],
  [/booted to xml da2/i, 'ok', () => 'Download agent is running on the device.'],
  [/da sla is enabled/i, 'info', () => 'DA security policy is active.'],
  [/signature accepted/i, 'info', () => 'DA signature accepted.'],
  [/booted xml extensions/i, 'ok', () => 'DA extensions booted.'],
  [/da extensions uploaded/i, 'ok', () => 'DA extensions loaded.'],
  [/retrieving partition information/i, 'progress', () => 'Reading the partition table…'],
  [/^partition table/i, 'progress', () => 'Partition table received.'],
  [/^\[exploit\]\s*(.+)$/i, 'info', (m) => `Exploit: ${m[1].trim()}`],
]

function translateStage (line) {
  const text = String(line || '')
    .replace(/^.*?✦\s*/, '')
    .replace(/^\s*antumbra\s*/i, '')
    .replace(/^[^A-Za-z0-9[]+/, '')
    .trim()
  if (!text) return null
  for (const [pattern, level, render] of ENGINE_STAGES) {
    const match = text.match(pattern)
    if (match) return { level, text: scrubLine(render(match)) }
  }
  return null
}

function antumbraApi () {
  const api = window.ShelbyBackend || window.ShelbyAntumbra
  if (!api) throw new Error('The flash backend contract is not available.')
  return api
}

export function deviceArgs () {
  return antumbraApi().buildDeviceArgs(state.settings || {}, { preloader: false })
}

/* Connection type drives the backend handshake inputs:
   auto      — plain handshake, no preloader file. This is the path the engine
               takes on its own and the one that answers on a BROM serial port.
   preloader — require a preloader file and pin the handshake to it.
   brom      — bootrom handshake; drop the preloader file even when one is selected.
   A scatter flash always carries the preloader file regardless of this setting,
   because that is the only path that boots through it. */
function connectionSettings () {
  const type = (state.options && state.options.connectionType) || 'auto'
  const settings = { ...(state.settings || {}) }
  if (type === 'brom') {
    if (settings.preloader) logWarn('Connection type BROM: the selected preloader file is kept for a scatter flash, but it is not used for the handshake.')
    settings.preloaderRequired = false
  } else if (type === 'preloader') {
    if (!settings.preloader) throw new Error('Connection type Preloader needs a preloader file selected in the Scatter & Preloader panel first.')
    settings.preloaderRequired = true
  }
  return settings
}

export function antumbraCommand (command, args = []) {
  return {
    exe: 'antumbra.exe',
    args: antumbraApi().buildCommandArgs(command, args, connectionSettings()),
  }
}

export function runAntumbra (command, args = [], options = {}) {
  try {
    const built = antumbraCommand(command, args)
    return runJob({ ...options, exe: built.exe, args: built.args })
  } catch (error) {
    logError(`${error.message || error}`)
    return Promise.reject(error)
  }
}

export function runAdb (args, options = {}) {
  return runJob({ ...options, exe: 'adb.exe', args })
}

export function runFastboot (args, options = {}) {
  return runJob({ ...options, exe: 'fastboot.exe', args })
}

export function isBusy () {
  return state.busy === true
}

export function activeJobId () {
  return active ? active.id : ''
}

export function initJobs () {
  if (listening) return
  listening = true
  window.api.run.onLog((payload) => {
    if (!active || !payload || payload.id !== active.id) return
    const line = String(payload.line == null ? '' : payload.line)
    if (!line) return
    active.lines.push(line)
    if (active.lines.length > 24000) active.lines.splice(0, active.lines.length - 24000)
    const level = payload.stream === 'stderr' ? 'error' : classifyLine(line)
    // Backend console discipline: a line that carries an explicit severity tag
    // is forwarded as-is. A plain console line is never shown raw — but the
    // handshake stages the engine narrates are translated into tagged lines, so
    // a stall always has a named stage attached to it instead of a dead panel.
    const tagged = /^\s*\[(INFO|DEBUG|TRACE|OK|SUCCESS|WARN(?:ING)?|ERROR|PROGRESS)\]/i.test(line)
    if (tagged) {
      logLine(level, scrubLine(line))
    } else {
      // If the engine ever falls back to its full-screen menu, the command was
      // never sent to the phone. Say that once instead of going silent.
      if (!active.menuWarned && /Enter DA Mode|SelectAuthfile/i.test(line)) {
        active.menuWarned = true
        logError('The backend opened its interactive menu instead of running the command, so nothing was sent to the device. Stop this operation and run it again; if it repeats, the console wrapper next to the backend binary is missing.')
      }
      const stage = translateStage(line)
      if (stage) {
        logLine(stage.level, stage.text)
        if (stage.level === 'progress') setProgress(stage.text.replace(/…$/, ''), null, 'busy')
      }
    }
    if (typeof active.onLine === 'function') {
      try {
        active.onLine(line, payload.stream || 'stdout')
      } catch (error) {
        logError(`${error.message || error}`)
      }
    }
  })
  window.api.run.onExit((payload) => {
    if (!active || !payload || payload.id !== active.id) return
    finish(active, payload)
  })
}

function finish (record, payload) {
  if (record.finished) return
  record.finished = true
  if (record.timer) clearTimeout(record.timer)
  const code = Number.isFinite(Number(payload.code)) ? Number(payload.code) : -1
  const duration = Number(payload.duration) || (Date.now() - record.started)
  const signal = payload.signal || null
  const cancelled = record.cancelled === true
  const result = {
    code,
    signal,
    duration,
    cancelled,
    lines: record.lines.slice(),
    id: record.id,
    name: record.name,
  }
  if (cancelled) logWarn(`${record.name} was stopped. No result can be trusted; run the operation again.`)
  else if (code === 0) logOk(`${record.name} completed in ${(duration / 1000).toFixed(1)} s.`)
  else logError(`${record.name} failed (exit code ${code}${signal ? `, signal ${signal}` : ''}).`)

  active = null
  state.busy = false
  state.activeJob = null
  setStopEnabled(false)
  if (cancelled) {
    setProgress('Stopped', state.progress.percent == null ? 0 : state.progress.percent, 'failed')
  } else if (code === 0) {
    setProgress('Completed', 100, 'complete')
  } else {
    setProgress('Failed', state.progress.percent == null ? 0 : state.progress.percent, 'failed')
  }
  bus.renderActions()
  if (typeof record.resolve === 'function') record.resolve(result)
}

export function runJob ({
  exe = 'antumbra.exe',
  args = [],
  name = 'Operation',
  timeoutMs = 0,
  progressLabel = '',
  onLine = null,
} = {}) {
  if (active) {
    return Promise.reject(new Error('Another operation is already running. Wait for it to finish or stop it first.'))
  }
  if (!window.api?.run?.start) {
    return Promise.reject(new Error('The application bridge is not available.'))
  }
  const id = `job-${Date.now()}-${++sequence}`
  const record = {
    id,
    name: String(name),
    exe,
    args,
    lines: [],
    onLine,
    started: Date.now(),
    cancelled: false,
    finished: false,
    menuWarned: false,
    resolve: null,
    timer: null,
  }
  active = record
  state.busy = true
  state.activeJob = { id, name: record.name }
  setProgress(progressLabel || name, null, 'busy')
  setStopEnabled(true)
  bus.renderActions()
  logProgress(`Running: ${record.name}…`)

  return new Promise((resolve) => {
    record.resolve = resolve
    window.api.run.start({
      id,
      exe,
      args: args.map((value) => String(value)),
      name: record.name,
      timeoutMs: Number(timeoutMs) > 0 ? Number(timeoutMs) : 0,
    }).catch((error) => {
      logError(`${error.message || error}`)
      finish(record, { id, code: -1, signal: null, duration: Date.now() - record.started })
    })
  })
}

export function parseProgressLine (line, label = '') {
  const percent = percentFromLine(line)
  if (percent != null) setProgress(label || state.progress.label, percent, 'busy')
  return percent
}

export function cancelActive () {
  if (!active) return false
  active.cancelled = true
  logWarn('Stop requested. The backend process will be terminated.')
  setProgress('Stopping…', null, 'busy')
  setStopEnabled(false)
  window.api.run.cancel().catch((error) => {
    logError(`${error.message || error}`)
  })
  return true
}

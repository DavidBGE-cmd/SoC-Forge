'use strict'

import { state } from './state.js'
import { $, esc, timeString } from './format.js'

const MAX_ENTRIES = 4000
const MAX_DOM_LINES = 2200
const LEVEL_CLASS = {
  info: 'log-info',
  ok: 'log-ok',
  warn: 'log-warn',
  error: 'log-error',
  cmd: 'log-cmd',
  progress: 'log-progress',
  dim: 'log-dim',
}

/* TMT Portable severity labels shown in the panel for every level. */
const SEVERITY_TAG = {
  info: '[INFO]',
  ok: '[OK]',
  warn: '[WARN]',
  error: '[ERROR]',
  progress: '[PROGRESS]',
  dim: '[INFO]',
  cmd: '[INFO]',
}

const LEVEL_FROM_TAG = {
  info: 'info',
  debug: 'info',
  trace: 'info',
  ok: 'ok',
  success: 'ok',
  warn: 'warn',
  warning: 'warn',
  error: 'error',
  progress: 'progress',
}

/* Internal topic markers must never reach the user panel. Severity labels are
   preserved for the backend-tag branch; every other leading bracketed token
   (cmd, device, ports, hash, … no matter what future code adds) is stripped. */
const TOPIC_TOKEN = /^\[([A-Za-z][A-Za-z0-9_-]{0,20})\]\s*/
const SEVERITY_WORDS = new Set(['INFO', 'DEBUG', 'TRACE', 'OK', 'SUCCESS', 'WARN', 'WARNING', 'ERROR', 'PROGRESS'])

function stripTopicPrefixes (value) {
  let text = String(value || '')
  let prev = ''
  let guard = 0
  while (prev !== text && guard++ < 8) {
    prev = text
    const match = text.match(TOPIC_TOKEN)
    if (!match) break
    if (SEVERITY_WORDS.has(match[1].toUpperCase())) break
    text = text.replace(TOPIC_TOKEN, '')
  }
  return text.trim()
}

/* A severity tag already carried by backend output is trusted and re-coloured. */
const BACKEND_TAG = /^\[(INFO|DEBUG|TRACE|OK|SUCCESS|WARN(?:ING)?|ERROR|PROGRESS)\]/i

function normalizeLine (raw, requestedLevel) {
  let level = requestedLevel === 'auto' ? 'info'
    : LEVEL_CLASS[requestedLevel] ? requestedLevel : 'info'
  let text = stripTopicPrefixes(raw)
  const tag = text.match(BACKEND_TAG)
  if (tag) {
    // The backend owns the severity for tagged lines; re-map the label word.
    const key = tag[1].toUpperCase() === 'WARNING'
      ? 'warning'
      : tag[1].toUpperCase() === 'SUCCESS' ? 'success'
        : tag[1].toUpperCase() === 'DEBUG' ? 'debug'
          : tag[1].toUpperCase() === 'TRACE' ? 'trace'
            : tag[1].toUpperCase()
    const mapped = LEVEL_FROM_TAG[key] || 'info'
    text = text.replace(BACKEND_TAG, '')
    return { level: mapped, text: `${SEVERITY_TAG[mapped]} ${text.trim()}` }
  }
  // Directive arrows and any stray "> command" marker are display-discipline
  // violations; they never appear in a TMT panel.
  text = text.replace(/^>\s*/, '')
  return { level, text: `${SEVERITY_TAG[level]} ${text.trim()}` }
}

let terminal = null
let pendingPersist = []
let persistTimer = null
let scrollFrame = 0

export function classifyLine (text) {
  const value = String(text || '')
  if (/^\s*\[ERROR\]|\berror\b|can't continue|cannot continue|no signer|failed|not found on device|exceeds partition size/i.test(value)) return 'error'
  if (/^\s*\[WARN(ING)?\]|\bwarning\b|skipping|skipped/i.test(value)) return 'warn'
  if (/^\s*\[(OK|SUCCESS)\]|successfully|completed|readback complete|saved partition|active slot:/i.test(value)) return 'ok'
  if (/^\s*\[(INFO|DEBUG|TRACE)\]|storage information|reading partition|flashing partition|writing/i.test(value)) return 'info'
  if (/^\s*>/.test(value)) return 'cmd'
  return 'info'
}

export function initLog () {
  terminal = $('#terminal')
  if (!terminal) return
  terminal.addEventListener('scroll', () => {
    const remaining = terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight
    state.autoScroll = remaining < 28
    updateLogMeta()
  }, { passive: true })
  window.addEventListener('beforeunload', flushPersist)
  updateLogMeta()
}

function updateLogMeta () {
  const meta = $('#logMeta')
  if (!meta) return
  const count = state.logs.length
  meta.textContent = `${count} line${count === 1 ? '' : 's'} · ${state.autoScroll === false ? 'scroll paused' : 'auto-scroll'}`
}

export function clearLog () {
  if (terminal) terminal.innerHTML = ''
  state.logs = []
  state.autoScroll = true
  updateLogMeta()
}

function appendLine (level, text) {
  if (!terminal) return
  const line = document.createElement('span')
  line.className = `terminal-line ${LEVEL_CLASS[level] || LEVEL_CLASS.info}`
  const time = document.createElement('span')
  time.className = 'terminal-time'
  time.textContent = timeString()
  const body = document.createElement('span')
  body.textContent = text
  line.append(time, body)
  terminal.appendChild(line)
  while (terminal.childElementCount > MAX_DOM_LINES) terminal.firstElementChild?.remove()
  updateLogMeta()
  if (state.autoScroll) scrollSoon()
}

function scrollSoon () {
  if (scrollFrame) return
  scrollFrame = requestAnimationFrame(() => {
    scrollFrame = 0
    if (state.autoScroll && terminal) terminal.scrollTop = terminal.scrollHeight
  })
}

export function logLine (level, text, options = {}) {
  const raw = String(text == null ? '' : text).replace(/\r/g, '')
  if (!raw || !raw.trim()) return
  for (const part of raw.split('\n')) {
    if (!part.trim()) continue
    const clean = normalizeLine(part, level)
    state.logs.push({ level: clean.level, text: clean.text, at: Date.now() })
    if (state.logs.length > MAX_ENTRIES) state.logs.splice(0, state.logs.length - MAX_ENTRIES)
    appendLine(clean.level, clean.text)
    if (options.persist !== false) persist(clean.text)
  }
}

export const logInfo = (text, options) => logLine('info', text, options)
export const logOk = (text, options) => logLine('ok', text, options)
export const logWarn = (text, options) => logLine('warn', text, options)
export const logError = (text, options) => logLine('error', text, options)
export const logDim = (text, options) => logLine('info', text, options)
export const logProgress = (text, options) => logLine('progress', text, options)

function persist (line) {
  if (!window.api?.logs?.append) return
  pendingPersist.push(line)
  if (pendingPersist.length >= 50) {
    flushPersist()
    return
  }
  if (!persistTimer) persistTimer = setTimeout(flushPersist, 140)
}

export function flushPersist () {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  if (!pendingPersist.length) return
  const lines = pendingPersist
  pendingPersist = []
  try {
    window.api.logs.append(lines)
  } catch {
    /* Logging must never break an operation. */
  }
}

export function setProgress (label, percent = null, mode = 'busy') {
  state.progress = {
    label: String(label || ''),
    percent: percent == null || !Number.isFinite(Number(percent)) ? null : Math.max(0, Math.min(100, Number(percent))),
    mode,
  }
  const labelElement = $('#progressLabel')
  const percentElement = $('#progressPercent')
  const bar = $('#progressBar')
  if (labelElement) labelElement.textContent = state.progress.label || 'Ready'
  if (percentElement) percentElement.textContent = state.progress.percent == null ? '—' : `${Math.round(state.progress.percent)}%`
  if (bar) {
    bar.classList.toggle('indeterminate', state.progress.percent == null && mode === 'busy')
    bar.classList.toggle('complete', mode === 'complete')
    bar.classList.toggle('failed', mode === 'failed')
    bar.style.width = state.progress.percent == null ? (mode === 'busy' ? '35%' : '0%') : `${state.progress.percent}%`
  }
}

export function setStopEnabled (enabled) {
  const button = $('#stopButton')
  if (button) {
    button.disabled = !enabled
    button.title = enabled ? 'Stop the running operation safely' : 'No operation is running'
  }
}

export function exportLogText () {
  return state.logs
    .map((entry) => `[${timeString(new Date(entry.at || Date.now()))}] ${entry.text}`)
    .join('\r\n')
}

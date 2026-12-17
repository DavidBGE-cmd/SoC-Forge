'use strict'

import { state } from './state.js'
import { bus } from './bus.js'
import { $, hydrateIcons, timeString, sleep } from './format.js'
import {
  initLog, logInfo, logWarn, logError, logOk, setProgress, setStopEnabled,
} from './log.js'
import { initJobs } from './jobs.js'
import { initSettings, rememberFile } from './settings.js'
import { applyProbe, pollPorts, refreshAndroidInfo } from './device.js'
import { attachViews } from './views.js'
import { attachActions } from './actions.js'
import { loadScatter } from './scatter.js'

let clockTimer = null
let pollTimer = null

function updateClock () {
  const clock = $('#statusClock')
  if (clock) clock.textContent = timeString()
}

function startClock () {
  updateClock()
  if (clockTimer) clearInterval(clockTimer)
  clockTimer = setInterval(updateClock, 1000)
}

function startPolling () {
  if (pollTimer) clearInterval(pollTimer)
  if (state.settings.pollPorts === false) return
  pollTimer = setInterval(() => {
    pollPorts().catch((error) => logWarn(`${error.message || error}`))
  }, 4000)
}

/* The scatter is the firmware table, so it must be loaded before the first
   press instead of being picked by hand every session. The persisted path is
   tried first, then the recent list — clearing the field only clears it for the
   current session, and the last firmware comes back on the next start as long
   as the file is still on disk. */
async function restoreScatter () {
  const candidates = []
  const push = (file) => {
    if (typeof file !== 'string' || !file) return
    if (candidates.some((item) => item.toLowerCase() === file.toLowerCase())) return
    candidates.push(file)
  }
  push(state.settings?.scatter)
  const recent = Array.isArray(state.settings?.recent?.scatter) ? state.settings.recent.scatter : []
  for (const file of recent) push(file)
  if (!candidates.length) return

  let missing = ''
  for (const file of candidates) {
    let exists = false
    try {
      exists = await window.api.exists(file)
    } catch {
      exists = false
    }
    if (!exists) {
      if (!missing) missing = file
      continue
    }
    const ok = await loadScatter(file, { silent: true })
    if (!ok) {
      logWarn(`The last scatter could not be parsed and was not restored: ${file}`)
      return
    }
    await rememberFile('scatter', file)
    logInfo(`Restored the last scatter: ${file}`)
    return
  }
  if (missing) logWarn(`The last scatter is no longer present: ${missing}`)
}

async function initialScan () {
  try {
    const data = await window.api.probe.all(true)
    applyProbe(data, { silent: false })
    if (!data.adb?.length && !data.fastboot?.length) {
      logInfo('No ADB or fastboot device detected. Connect a MediaTek device in BROM or preloader mode.')
    }
  } catch (error) {
    logWarn(`Initial scan failed: ${error.message || error}`)
    state.probeError = String(error.message || error)
    bus.renderStatus()
  }
}

function attachWindowState () {
  if (!window.api?.win?.onState) return
  window.api.win.onState((payload) => {
    const maxButton = document.querySelector('[data-act="win-max"]')
    if (!maxButton) return
    const maximized = payload && payload.maximized === true
    maxButton.title = maximized ? 'Restore' : 'Maximize'
    maxButton.setAttribute('aria-label', maximized ? 'Restore' : 'Maximize')
  })
  window.api.win.isMaximized().then((maximized) => {
    const maxButton = document.querySelector('[data-act="win-max"]')
    if (!maxButton) return
    maxButton.title = maximized ? 'Restore' : 'Maximize'
    maxButton.setAttribute('aria-label', maximized ? 'Restore' : 'Maximize')
  }).catch(() => {})
}

function attachGlobalErrors () {
  window.addEventListener('error', (event) => {
    if (event && event.message) logError(`${event.message}`)
  })
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason
    logError(`${reason && reason.message ? reason.message : String(reason || 'Unhandled promise rejection')}`)
  })
}

async function boot () {
  state.autoScroll = true
  state.ready = false

  hydrateIcons()
  initLog()
  initJobs()
  attachViews()
  attachActions()
  attachGlobalErrors()

  setStopEnabled(false)
  setProgress('Ready', null, 'idle')

  try {
    await initSettings()
  } catch (error) {
    logError(`Settings could not be loaded: ${error.message || error}`)
  }

  try {
    state.info = await window.api.info()
    if (state.info?.version) {
      state.version = state.info.version
      document.title = `SoC-Forge v${state.info.version}`
    }
  } catch (error) {
    logError(`Application information is unavailable: ${error.message || error}`)
    state.info = { tmp: '', userDir: '', version: '' }
  }

  window.__shelby = { state, render: () => bus.render(), version: state.info?.version || '' }
  bus.render()

  try {
    await restoreScatter()
  } catch (error) {
    logWarn(`${error.message || error}`)
  }

  bus.render()
  startClock()
  attachWindowState()

  const scan = initialScan()
  await Promise.race([scan, sleep(6000)])

  startPolling()
  window.__shelbyReady = true
  state.ready = true
  logInfo('Interface ready. Device data is only shown after a real backend query.')

  refreshAndroidInfo({ silent: true })
    .then(() => bus.render())
    .catch((error) => logWarn(`${error.message || error}`))
}

boot().catch((error) => {
  setProgress('Startup failed', null, 'failed')
  logError(`Startup failed: ${error.message || error}`)
  state.ready = false
  window.__shelbyReady = true
  window.__shelby = { state, error: String(error.message || error) }
})

export { boot }

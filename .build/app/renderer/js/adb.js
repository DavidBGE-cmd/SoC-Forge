'use strict'

/* Safe ADB / Fastboot actions used by the ADB Tools tab. Every function calls a
   real backend command, logs the outcome and never reports more than the
   backend confirmed. Destructive actions ask for confirmation first. */

import { state } from './state.js'
import { bus } from './bus.js'
import { logInfo, logOk, logWarn, logDim, logProgress } from './log.js'
import { basename } from './format.js'
import { toast, confirmDialog } from './modal.js'
import { isBusy } from './jobs.js'
import { refreshAndroidInfo } from './device.js'

const ADB_REBOOT_LABELS = {
  system: 'System',
  recovery: 'Recovery',
  bootloader: 'Bootloader',
  fastbootd: 'Fastbootd',
  meta: 'META',
}

const FASTBOOT_REBOOT_LABELS = {
  system: 'System',
  bootloader: 'Bootloader',
  fastbootd: 'Fastbootd',
  recovery: 'Recovery',
}

const FASTBOOT_REBOOT_ARGS = {
  system: ['reboot'],
  bootloader: ['reboot', 'bootloader'],
  fastbootd: ['reboot', 'fastboot'],
  recovery: ['reboot', 'recovery'],
}

function api () {
  return window.api
}

export function adbDevice () {
  return (state.adbDevices || []).find((device) => device.state === 'device') || null
}

export function adbPendingDevice () {
  return (state.adbDevices || []).find((device) => device.state !== 'device') || null
}

export function adbOnline () {
  return Boolean(adbDevice() || state.android?.ok)
}

export function fastbootOnline () {
  return Boolean((state.fastbootDevices || []).length || state.fastboot?.ok)
}

export function adbSerial () {
  return adbDevice()?.serial || state.android?.serial || ''
}

function shownSerial (serial) {
  return serial || adbSerial() || '<auto>'
}

const ADB_STAGE = {
  devices: 'device survey',
  shell: 'ADB step',
  'getprop': 'Android property survey',
  'pm': 'package list',
  install: 'APK install',
  uninstall: 'app uninstall',
  reboot: 'ADB reboot',
  logcat: 'logcat capture',
  push: 'file push',
  pull: 'file pull',
}

const FASTBOOT_STAGE = {
  devices: 'device survey',
  getvar: 'fastboot variable survey',
  reboot: 'fastboot reboot',
  boot: 'fastboot boot',
  flash: 'fastboot flash',
  erase: 'fastboot erase',
  oem: 'fastboot OEM step',
  flashing: 'bootloader unlock step',
  'get-state': 'fastboot state survey',
  set_active: 'slot switch',
}

function logAdb (serial, args) {
  const stage = ADB_STAGE[String(args?.[0] || '')] || 'ADB step'
  logProgress(`Running ADB: ${stage}…`)
}

function logFastboot (serial, args) {
  const stage = FASTBOOT_STAGE[String(args?.[0] || '')] || 'fastboot step'
  logProgress(`Running fastboot: ${stage}…`)
}

function quoteArg (value) {
  const text = String(value || '')
  return /\s/.test(text) ? `"${text}"` : text
}

function logOutput (result, limit = 10) {
  const text = String(result?.output || '').replace(/\r/g, '')
  const lines = text.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim())
  if (!lines.length) return
  const failures = lines.filter((line) => /\b(error|failed|refused|no devices|not found|aborted|denied)\b/i.test(line))
  if (failures.length) {
    for (const line of failures.slice(-limit)) logWarn(`Device tool reported: ${line}`)
    return
  }
  logOk(`Device tool finished (${lines.length} output line${lines.length === 1 ? '' : 's'}${lines.length > limit ? `, last ${limit} kept internally` : ''}).`)
}

function guard (label) {
  if (isBusy()) {
    toast('warn', 'Device operation running', 'Wait for the current flash or read operation to finish first.')
    return false
  }
  if (state.adbTools.busy) {
    toast('warn', 'ADB action running', `Wait for “${state.adbTools.action || 'the current action'}” to finish.`)
    return false
  }
  state.adbTools.busy = true
  state.adbTools.action = label
  bus.renderOperation()
  return true
}

function finish () {
  state.adbTools.busy = false
  state.adbTools.action = ''
  bus.renderOperation()
}

function failure (title, message) {
  logWarn(message)
  toast('error', title, message)
}

export async function refreshAdbState ({ quiet = false } = {}) {
  if (state.adbTools.busy) return
  state.adbTools.busy = true
  state.adbTools.action = 'Refreshing ADB and Fastboot'
  bus.renderOperation()
  try {
    if (!quiet) {
      logProgress('Surveying ADB and fastboot devices…')
    }
    await refreshAndroidInfo({ silent: quiet })
    state.adbTools.lastMessage = adbOnline()
      ? `ADB ready: ${adbSerial() || 'device connected'}`
      : (fastbootOnline() ? 'Fastboot device connected. ADB is not available.' : 'No ADB or Fastboot device detected.')
    if (!quiet) {
      if (state.adbTools.lastMessage.startsWith('ADB ready')) logOk(state.adbTools.lastMessage)
      else logInfo(state.adbTools.lastMessage)
    }
  } finally {
    finish()
  }
}

/*
 * Read-only device information for the META tab. The backend exposes only
 * `adb reboot meta`; it has no separate META info protocol. This action
 * therefore reads real Android properties with `adb shell getprop` and
 * reports the exact error when ADB is unavailable.
 */
export async function readMetaInfo () {
  if (!guard('Reading device info')) return
  try {
    logProgress('Reading Android properties for META info…')
    const result = await refreshAndroidInfo({ silent: false })
    const info = result && result.android
    if (!info || !info.ok) {
      const message = info?.error || 'No ADB device is available. Read info needs USB debugging; it cannot read through the META protocol.'
      state.adbTools.lastMessage = message
      failure('Device info unavailable', message)
      return
    }
    const fields = info.fields || {}
    const name = [fields.brand, fields.model].filter((value) => value && value !== 'N/A').join(' ') || 'connected device'
    state.adbTools.lastMessage = `Read info from ${info.serial || adbSerial() || name}: ${name}, Android ${fields.android || 'N/A'}, build ${fields.build || 'N/A'}.`
    logOk(state.adbTools.lastMessage)
    toast('ok', 'Device info read', state.adbTools.lastMessage)
  } catch (error) {
    failure('Device info read failed', String(error.message || error))
  } finally {
    finish()
  }
}

async function readPackages () {
  logAdb('', ['shell', 'pm', 'list', 'packages', '-3'])
  logInfo('Reading third-party packages…')
  const result = await api().adb.packages()
  if (!result?.ok) {
    failure('Could not list apps', result?.error || 'ADB returned no package list.')
    return false
  }
  state.adbTools.packages = Array.isArray(result.packages) ? result.packages : []
  state.adbTools.packagesAt = Date.now()
  state.adbTools.selectedPackage = state.adbTools.packages.includes(state.adbTools.selectedPackage)
    ? state.adbTools.selectedPackage
    : ''
  state.adbTools.lastMessage = `${state.adbTools.packages.length} user app${state.adbTools.packages.length === 1 ? '' : 's'} on ${result.serial}.`
  logOk(state.adbTools.lastMessage)
  for (const name of state.adbTools.packages.slice(0, 15)) logDim(`Package: ${name}`)
  if (state.adbTools.packages.length > 15) {
    logDim(`… ${state.adbTools.packages.length - 15} more package(s) shown in the app list.`)
  }
  return true
}

export async function loadAdbPackages () {
  if (!guard('Loading installed apps')) return
  try {
    await readPackages()
  } catch (error) {
    failure('Could not list apps', String(error.message || error))
  } finally {
    finish()
  }
}

export async function pickAdbApk () {
  const file = await api().openFile({
    title: 'Select an APK to install',
    defaultPath: state.info?.userDir || undefined,
    filters: [
      { name: 'Android packages', extensions: ['apk'] },
      { name: 'All files', extensions: ['*'] },
    ],
  })
  if (!file) return
  const stat = await api().stat(file)
  if (!stat.exists || !stat.size) {
    toast('error', 'APK unavailable', 'The selected APK is missing or empty.')
    return
  }
  const confirmed = await confirmDialog({
    title: 'Install this APK?',
    message: `${basename(file)} will be installed on the connected phone with “adb install -r”. Only install apps you trust.`,
    confirmText: 'Install APK',
    cancelText: 'Cancel',
    danger: false,
  })
  if (!confirmed) return
  if (!guard('Installing APK')) return
  try {
    logAdb('', ['install', '-r', quoteArg(file)])
    logInfo(`Installing ${basename(file)} (${stat.size} bytes)…`)
    const result = await api().adb.install(file)
    logOutput(result)
    if (!result?.ok) {
      failure('Install failed', result?.error || 'adb install did not report Success.')
      return
    }
    state.adbTools.lastMessage = `Installed ${basename(file)}.`
    logOk(`${state.adbTools.lastMessage}`)
    toast('ok', 'APK installed', basename(file))
    await readPackages()
  } catch (error) {
    failure('Install failed', String(error.message || error))
  } finally {
    finish()
  }
}

export async function uninstallAdbPackage () {
  const name = state.adbTools.selectedPackage
  if (!name) {
    toast('warn', 'No app selected', 'Refresh the app list and select a third-party app first.')
    return
  }
  const confirmed = await confirmDialog({
    title: 'Uninstall this app?',
    message: `${name} and its app data will be removed from the phone. System apps are not listed and cannot be removed here.`,
    confirmText: 'Uninstall',
    cancelText: 'Keep app',
    danger: true,
  })
  if (!confirmed) return
  if (!guard('Uninstalling app')) return
  try {
    logAdb('', ['uninstall', '--user', '0', name])
    logInfo(`Uninstalling ${name}…`)
    const result = await api().adb.uninstall(name)
    logOutput(result)
    if (!result?.ok) {
      failure('Uninstall failed', result?.error || 'adb uninstall did not report Success.')
      return
    }
    state.adbTools.lastMessage = `Uninstalled ${name}.`
    logOk(`${state.adbTools.lastMessage}`)
    toast('ok', 'App uninstalled', name)
    await readPackages()
  } catch (error) {
    failure('Uninstall failed', String(error.message || error))
  } finally {
    finish()
  }
}

export async function rebootAdb (target) {
  const reason = String(target || '').toLowerCase()
  const label = ADB_REBOOT_LABELS[reason]
  if (!label) return
  const message = reason === 'meta'
    ? 'The command “adb reboot meta” will be sent. META mode support is vendor-dependent: the phone may restart normally instead. This tool will only confirm that the command was accepted.'
    : `The phone will reboot to ${label.toLowerCase()}. Save your work on the phone first.`
  const confirmed = await confirmDialog({
    title: `Reboot to ${label}?`,
    message,
    confirmText: reason === 'meta' ? 'Send META command' : `Reboot to ${label}`,
    cancelText: 'Cancel',
    danger: true,
  })
  if (!confirmed) return
  if (!guard(`Reboot to ${label}`)) return
  try {
    logAdb('', reason === 'system' ? ['reboot'] : ['reboot', reason])
    logInfo(`Sending reboot ${reason}…`)
    const result = await api().adb.reboot(reason)
    logOutput(result)
    if (!result?.ok) {
      failure('Reboot command refused', result?.error || 'The device did not accept the reboot command.')
      return
    }
    state.adbTools.lastMessage = reason === 'meta'
      ? 'META reboot command accepted. Entering META mode is not guaranteed and is not reported as success.'
      : `${label} reboot command accepted.`
    logOk(`${state.adbTools.lastMessage}`)
    toast('ok', 'Reboot command sent', state.adbTools.lastMessage)
    state.adbDevices = []
    state.android = null
    bus.renderDevice()
  } catch (error) {
    failure('Reboot command failed', String(error.message || error))
  } finally {
    finish()
  }
}

export async function saveAdbLogcat () {
  const target = await api().saveFile({
    title: 'Save logcat',
    defaultPath: state.output
      ? `${state.output}\\logcat-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`
      : undefined,
    filters: [{ name: 'Text log', extensions: ['txt', 'log'] }],
  })
  if (!target) return
  if (!guard('Saving logcat')) return
  try {
    logAdb('', ['logcat', '-d', '-t', String(state.adbTools.logLines)])
    logInfo(`Reading up to ${state.adbTools.logLines} logcat lines…`)
    const result = await api().adb.logcat(state.adbTools.logLines)
    if (!result?.ok) {
      failure('Logcat failed', result?.error || 'Could not read logcat.')
      return
    }
    const header = [
      `SoC-Forge ${state.info?.version || '3.0.1.0'} - logcat`,
      `Device: ${result.serial || 'N/A'}`,
      `Saved: ${new Date().toISOString()}`,
      `Lines: ${result.lines}`,
      '',
    ].join('\r\n')
    await api().writeText(target, header + result.text)
    state.adbTools.lastMessage = `Saved ${result.lines} logcat lines to ${basename(target)}.`
    logOk(`${state.adbTools.lastMessage}`)
    const tail = String(result.text || '').split(/\r?\n/).filter(Boolean).slice(-5)
    for (const line of tail) logDim(`${line}`)
    toast('ok', 'Logcat saved', target)
  } catch (error) {
    failure('Logcat failed', String(error.message || error))
  } finally {
    finish()
  }
}

export async function pickAdbPushFile () {
  const file = await api().openFile({
    title: 'Select a file to copy to the phone',
    defaultPath: state.info?.userDir || undefined,
    filters: [{ name: 'All files', extensions: ['*'] }],
  })
  if (!file) return
  state.adbTools.pushFile = file
  bus.renderOperation()
}

export async function pushAdbFile () {
  const file = state.adbTools.pushFile
  if (!file) {
    toast('warn', 'No file selected', 'Choose a local file to push first.')
    return
  }
  const remote = String(state.adbTools.remotePath || '').trim()
  if (!remote) {
    toast('warn', 'Remote path required', 'Enter a folder on the phone, for example /sdcard/Download/.')
    return
  }
  if (!guard('Copying file to phone')) return
  try {
    logAdb('', ['push', quoteArg(file), remote])
    logInfo(`Pushing ${basename(file)} to ${remote}…`)
    const result = await api().adb.push(file, remote)
    logOutput(result)
    if (!result?.ok) {
      failure('Push failed', result?.error || 'adb push failed.')
      return
    }
    state.adbTools.lastMessage = `Copied ${basename(file)} to ${remote}.`
    logOk(`${state.adbTools.lastMessage}`)
    toast('ok', 'File copied to phone', remote)
  } catch (error) {
    failure('Push failed', String(error.message || error))
  } finally {
    finish()
  }
}

export async function pickAdbPullFolder () {
  const directory = await api().openDir({
    title: 'Choose a folder for the pulled file',
    defaultPath: state.adbTools.pullFolder || state.output || state.info?.userDir || undefined,
  })
  if (!directory) return
  state.adbTools.pullFolder = directory
  bus.renderOperation()
}

export async function pullAdbFile () {
  const folder = state.adbTools.pullFolder
  if (!folder) {
    toast('warn', 'No destination folder', 'Choose a local folder for the pulled file first.')
    return
  }
  const remote = String(state.adbTools.pullRemote || '').trim()
  if (!remote) {
    toast('warn', 'Remote path required', 'Enter a file path on the phone, for example /sdcard/Download/photo.jpg.')
    return
  }
  if (!guard('Copying file from phone')) return
  try {
    logAdb('', ['pull', remote, quoteArg(folder)])
    logInfo(`Pulling ${remote}…`)
    const result = await api().adb.pull(remote, folder)
    logOutput(result)
    if (!result?.ok) {
      failure('Pull failed', result?.error || 'adb pull failed.')
      return
    }
    state.adbTools.lastMessage = `Copied ${remote} to ${folder}.`
    logOk(`${state.adbTools.lastMessage}`)
    toast('ok', 'File copied from phone', folder)
  } catch (error) {
    failure('Pull failed', String(error.message || error))
  } finally {
    finish()
  }
}

export async function fastbootReboot (target) {
  const reason = String(target || '').toLowerCase()
  const label = FASTBOOT_REBOOT_LABELS[reason]
  if (!label) return
  const confirmed = await confirmDialog({
    title: `Fastboot reboot to ${label}?`,
    message: `The connected fastboot device will be asked to reboot to ${label.toLowerCase()}. No bootloader unlock or partition write is performed.`,
    confirmText: `Reboot to ${label}`,
    cancelText: 'Cancel',
    danger: true,
  })
  if (!confirmed) return
  if (!guard(`Fastboot reboot to ${label}`)) return
  try {
    logFastboot('', FASTBOOT_REBOOT_ARGS[reason] || ['reboot'])
    logInfo(`Sending reboot ${reason}…`)
    const result = await api().fastboot.reboot(reason)
    logOutput(result, 10)
    if (!result?.ok) {
      failure('Fastboot reboot refused', result?.error || 'The device did not accept the reboot command.')
      return
    }
    state.adbTools.lastMessage = `Fastboot ${label.toLowerCase()} reboot command accepted.`
    logOk(`${state.adbTools.lastMessage}`)
    toast('ok', 'Reboot command sent', state.adbTools.lastMessage)
    state.fastbootDevices = []
    state.fastboot = null
    bus.renderDevice()
  } catch (error) {
    failure('Fastboot reboot failed', String(error.message || error))
  } finally {
    finish()
  }
}

export function clearAdbMessage () {
  state.adbTools.lastMessage = ''
  state.adbTools.packages = []
  state.adbTools.packagesAt = 0
  state.adbTools.selectedPackage = ''
  bus.renderOperation()
}

export { ADB_REBOOT_LABELS, FASTBOOT_REBOOT_LABELS }

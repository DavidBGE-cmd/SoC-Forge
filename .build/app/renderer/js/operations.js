'use strict'

/* Real operations. Every command runs through the bundled backend binaries in
   bin/. Nothing here fabricates progress, device data or success: a step is only
   reported as verified when a read-back hash matches, and a step that cannot be
   verified is reported as unverified instead. */

import { state, TAB_LABELS, effectiveTab } from './state.js'
import { bus } from './bus.js'
import { logInfo, logOk, logWarn, logError, logDim, logProgress, setProgress } from './log.js'
import {
  basename, formatBytes, formatNumber, joinPath, fileStamp, safeFileName,
  percentFromLine, base64ToBytes, sleep,
} from './format.js'
import { toast, confirmDialog } from './modal.js'
import { runAntumbra, runAdb, runFastboot, isBusy } from './jobs.js'
import {
  isConnected, requireConnection, beginOperation, endOperation,
  detectActiveSlot, refreshAndroidInfo, waitForDeviceConnection,
} from './device.js'
import {
  planRead, planErase, planWrite, planFirmware, planRoot, planGsi, planReadGpt,
  planNamedErase, planSlotSwitch, planBootloader, planNv, planMeta, planFastboot,
  planSeccfg, planDaSlot, planUblReflash,
  selectedEntries, selectedProtected, firmwareReady, firmwareInvalid,
  firmwarePlanEntries, isFirmwareExcluded, isDataPartition, rootTargets, flashMode,
  isAbDevice, resolveRootSlot, gsiSystemSize,
} from './plans.js'
import { readGpt, gptEntryByName } from './gpt.js'
import { buildFirmwareScatter } from './scatter.js'
import { saveOutput } from './settings.js'

const VERIFY_LIMIT = 768 * 1024 * 1024
const HASH_LIMIT = 1024 * 1024 * 1024

const FAILURE_LINE = /\b(failed|failure|fatal|aborted|abort|error:|cannot|can't|unable to|not found|no such|mismatch|too large|exceeds|invalid)\b/i

function api () {
  return window.api
}

async function planAllowed (plan, replan = null) {
  let gate = plan
  let hop = 0
  while (!gate.ok && gate.waitFor && hop < 4) {
    hop++
    const ready = await waitForDeviceConnection(gate.waitFor, gate.waitLabel || 'This operation')
    if (!ready) return false
    if (!replan) break
    gate = replan()
  }
  if (gate.ok) return true
  const reason = gate.reason || 'The operation is not ready.'
  toast('warn', 'Not ready', reason)
  bus.hint(reason)
  return false
}

function fail (message, { ended = false } = {}) {
  const text = String(message || 'Unknown failure.')
  logError(text)
  toast('error', 'Operation stopped', text)
  if (ended) endOperation('failed', text)
  return false
}

function lastLines (result, count = 3) {
  return (result && Array.isArray(result.lines) ? result.lines : [])
    .slice(-count).join(' ').replace(/antumbra/gi, 'backend').replace(/\s+/g, ' ').trim()
}

function commandFailed (resultOrLines) {
  const lines = Array.isArray(resultOrLines)
    ? resultOrLines
    : Array.isArray(resultOrLines?.lines) ? resultOrLines.lines : []
  return lines.some((line) => FAILURE_LINE.test(String(line || '')))
}

function progressHandler (label) {
  return (line) => {
    const text = String(line || '')
    const percent = percentFromLine(text)
    if (percent != null) {
      setProgress(label, percent, 'busy')
      return
    }
    // Stable textual milestones: turned into TMT [PROGRESS] events so the
    // panel shows the stage without ever exposing the backend console.
    if (/\bpreloader\b.*\b(?:done|sent|loaded)\b|handshake (?:ok|complete)/i.test(text)) {
      logProgress(`${label}: preloader stage done.`)
    }
  }
}

async function tempPath (label, extension = 'img') {
  const tmp = state.info?.tmp || ''
  if (tmp) await api().ensureDir(tmp)
  return joinPath(tmp, `shelby-${safeFileName(label, 'tmp')}-${Date.now()}.${extension}`)
}

async function uniqueSubdir (root, name) {
  const base = await api().ensureDir(root)
  let candidate = joinPath(base, name)
  let index = 2
  while (await api().exists(candidate)) candidate = joinPath(base, `${name}-${index++}`)
  await api().ensureDir(candidate)
  return candidate
}

async function hashOf (file, limit = 0) {
  try {
    return await api().hashFile(file, limit)
  } catch (error) {
    logWarn(`${basename(file)} could not be hashed: ${error.message || error}`)
    return null
  }
}

function detectImageKind (bytes) {
  const has = (offset, magic) => magic.every((value, index) => bytes[offset + index] === value)
  if (!bytes || bytes.length < 16) return 'unknown image'
  if (has(0, [0x3A, 0xFF, 0x26, 0xED])) return 'Android sparse image'
  if (has(0, [0x41, 0x4E, 0x44, 0x52, 0x4F, 0x49, 0x44, 0x21])) return 'Android boot image'
  if (has(0, [0x41, 0x56, 0x42, 0x30])) return 'AVB image'
  if (has(1080, [0x53, 0xEF])) return 'ext4 filesystem'
  if (has(1024, [0xE2, 0xE1, 0xF5, 0xE0])) return 'EROFS filesystem'
  return 'raw data'
}

async function headOf (file) {
  try {
    return base64ToBytes(await api().readHead(file, 64 * 1024))
  } catch (error) {
    logWarn(`${basename(file)} could not be read: ${error.message || error}`)
    return new Uint8Array(0)
  }
}

async function freshGptGuard (names = []) {
  logInfo('Re-reading the GPT immediately before the operation…')
  const ok = await readGpt({ preserveSelection: true, silent: true })
  if (!ok) throw new Error(state.gpt.error || 'The GPT could not be re-read, so the operation was not started.')
  for (const name of names) {
    if (!gptEntryByName(name)) throw new Error(`The GPT no longer lists the partition '${name}'.`)
  }
  return state.gpt.entries
}

async function verifyPartitionWrite (partition, source, size, expectedHash = '') {
  if (!size || size > VERIFY_LIMIT) {
    return { status: 'skipped', detail: `Read-back verification skipped for ${formatBytes(size)} (limit ${formatBytes(VERIFY_LIMIT)}).` }
  }
  const temp = await tempPath(`verify-${partition}`)
  const result = await runAntumbra(['upload', partition, temp], {
    name: `Verify ${partition}`,
    progressLabel: `Verifying ${partition}`,
    timeoutMs: 0,
    onLine: progressHandler(`Verifying ${partition}`),
  })
  if (result.cancelled) {
    await api().remove(temp).catch(() => {})
    return { status: 'cancelled', detail: 'Read-back verification was stopped by the user.' }
  }
  if (result.code !== 0 || commandFailed(result)) {
    await api().remove(temp).catch(() => {})
    return { status: 'unavailable', detail: lastLines(result) || 'The backend could not read the partition back.' }
  }
  const stat = await api().stat(temp)
  if (!stat.exists || stat.size < size) {
    await api().remove(temp).catch(() => {})
    return { status: 'unavailable', detail: `The read-back file is missing or shorter than the written image (${stat.size} < ${size} bytes).` }
  }
  const expected = expectedHash
    ? { sha256: expectedHash, bytes: size }
    : await hashOf(source, size)
  const actual = await hashOf(temp, size)
  await api().remove(temp).catch(() => {})
  if (!expected || !actual) return { status: 'unavailable', detail: 'SHA-256 could not be calculated for the read-back comparison.' }
  if (expected.sha256 === actual.sha256) {
    return { status: 'verified', detail: `SHA-256 ${actual.sha256}` }
  }
  return {
    status: 'mismatch',
    detail: `Read-back SHA-256 differs. Source ${expected.sha256.slice(0, 16)}…, device ${actual.sha256.slice(0, 16)}…`,
  }
}

async function autoReboot (kind = 'da') {
  if (!state.options.autoReboot) return
  try {
    const result = kind === 'fastboot'
      ? await runFastboot(['reboot'], { name: 'Auto reboot', progressLabel: 'Rebooting', timeoutMs: 90000 })
      : await runAntumbra(['reboot', 'normal'], { name: 'Auto reboot', progressLabel: 'Rebooting', timeoutMs: 120000 })
    if (result.cancelled) {
      logWarn('Auto reboot was stopped by the user.')
    } else if (result.code === 0) {
      logOk('Reboot requested after the successful operation.')
    } else {
      logWarn(`The backend could not request a reboot. ${lastLines(result)}`)
    }
  } catch (error) {
    logWarn(`${error.message || error}`)
  }
}

function finishProgress (label, ok) {
  setProgress(ok ? `${label} complete` : `${label} failed`, ok ? 100 : null, ok ? 'complete' : 'failed')
}

async function chooseOutputDirectory (title) {
  if (state.output) return state.output
  const chosen = await api().openDir({ title, defaultPath: state.info?.userDir || undefined })
  if (!chosen) return ''
  await saveOutput(chosen)
  return chosen
}

/* ------------------------------------------------------------------ */
/* READ selected partitions                                            */
/* ------------------------------------------------------------------ */

export async function readPartitions () {
  const plan = planRead()
  if (!(await planAllowed(plan, () => planRead()))) return false
  if (!(await requireConnection('Reading partitions'))) return false
  const entries = selectedEntries()
  if (!entries.length) return fail('No partitions are selected.')

  const output = await chooseOutputDirectory('Choose a folder for the partition backup')
  if (!output) return false
  const directory = await uniqueSubdir(output, `ShelbyRead-${fileStamp()}`)

  const confirmed = await confirmDialog({
    title: 'Read selected partitions',
    message: `${entries.length} partition${entries.length === 1 ? '' : 's'} will be read into a new folder. This operation does not modify the device.`,
    details: `${directory}\n\n${entries.map((entry) => `${entry.name} — ${formatBytes(entry.size)}`).join('\n')}`,
    confirmText: 'Start read',
    danger: false,
  })
  if (!confirmed) return false
  if (!beginOperation('Read partitions')) return fail('The device connection is no longer verified.')

  const results = []
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    const label = `Reading ${entry.name}`
    setProgress(label, Math.round((index / entries.length) * 100), 'busy')
    const file = joinPath(directory, `${safeFileName(entry.name, 'partition')}.img`)
    let result
    try {
      result = await runAntumbra(['upload', entry.name, file], {
        name: label,
        progressLabel: label,
        timeoutMs: 0,
        onLine: progressHandler(label),
      })
    } catch (error) {
      results.push({ name: entry.name, status: 'failed', message: String(error.message || error), file })
      endOperation('failed', String(error.message || error))
      return false
    }
    if (result.cancelled) {
      results.push({ name: entry.name, status: 'failed', message: 'Stopped by the user.', file })
      state.read = { directory, results }
      endOperation('cancelled', 'The partition read was stopped by the user.')
      return false
    }
    if (result.code !== 0 || commandFailed(result)) {
      const message = lastLines(result) || `The backend reported failure while reading '${entry.name}'.`
      results.push({ name: entry.name, status: 'failed', message, file })
      state.read = { directory, results }
      return fail(message, { ended: true })
    }
    const stat = await api().stat(file)
    if (!stat.exists || stat.size === 0) {
      const message = `The backend reported success but wrote no data for '${entry.name}'.`
      results.push({ name: entry.name, status: 'missing', message, file })
      state.read = { directory, results }
      return fail(message, { ended: true })
    }
    let digest = ''
    if (stat.size <= HASH_LIMIT) {
      const hash = await hashOf(file)
      if (hash) digest = hash.sha256
    }
    results.push({ name: entry.name, status: 'ok', size: stat.size, file, sha256: digest })
    const sizeNote = stat.size === Number(entry.size)
      ? formatBytes(stat.size)
      : `${formatBytes(stat.size)} (GPT size ${formatBytes(entry.size)})`
    logOk(`${entry.name}: ${sizeNote}${digest ? ` · SHA-256 ${digest}` : ''}`)
  }

  state.read = { directory, results }
  const failed = results.filter((item) => item.status !== 'ok').length
  const message = `${results.length - failed}/${results.length} partitions read into ${directory}`
  finishProgress('Read partitions', failed === 0)
  endOperation('completed', message)
  toast('ok', 'Partition read finished', message)
  bus.render()
  return failed === 0
}

/* ------------------------------------------------------------------ */
/* ERASE selected partitions                                           */
/* ------------------------------------------------------------------ */

export async function erasePartitions () {
  const plan = planErase()
  if (!(await planAllowed(plan, () => planErase()))) return false
  if (!(await requireConnection('Erasing partitions'))) return false
  const entries = selectedEntries()
  if (!entries.length) return fail('No partitions are selected.')
  const protectedEntries = selectedProtected()

  try {
    await freshGptGuard(entries.map((entry) => entry.name))
  } catch (error) {
    return fail(String(error.message || error))
  }

  const confirmed = await confirmDialog({
    title: 'Erase selected partitions',
    message: 'Erasing is permanent. The selected partitions will be erased after this confirmation. There is no undo.',
    details: [
      ...entries.map((entry) => `${entry.name} — ${formatBytes(entry.size)}`),
      ...(protectedEntries.length
        ? ['', `Protected partitions in this list: ${protectedEntries.map((entry) => entry.name).join(', ')}.`,
            'They are marked protected by the validation layer; erase will be attempted exactly as requested.']
        : []),
      '',
      'A fresh GPT read already confirmed these partitions exist.',
    ].join('\n'),
    confirmText: 'Erase permanently',
    danger: true,
  })
  if (!confirmed) return false
  if (!beginOperation('Erase partitions')) return fail('The device connection is no longer verified.')

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    const label = `Erasing ${entry.name}`
    setProgress(label, Math.round((index / entries.length) * 100), 'busy')
    let result
    try {
      result = await runAntumbra(['erase', entry.name], {
        name: label,
        progressLabel: label,
        timeoutMs: 0,
        onLine: progressHandler(label),
      })
    } catch (error) {
      return fail(String(error.message || error), { ended: true })
    }
    if (result.cancelled) {
      endOperation('cancelled', 'The erase operation was stopped by the user.')
      return false
    }
    if (result.code !== 0 || commandFailed(result)) {
      return fail(lastLines(result) || `The backend reported failure while erasing '${entry.name}'.`, { ended: true })
    }
    logOk(`${entry.name}: the backend reported the erase as successful.`)
  }

  const message = `${entries.length} partition${entries.length === 1 ? '' : 's'} erased (backend reported success; erase has no read-back check).`
  finishProgress('Erase partitions', true)
  endOperation('completed', message)
  toast('ok', 'Erase finished', message)
  state.deviceStale = true
  await autoReboot('da')
  bus.render()
  return true
}

/* ------------------------------------------------------------------ */
/* WRITE a single image                                                */
/* ------------------------------------------------------------------ */

export async function writePartition () {
  const plan = planWrite()
  if (!(await planAllowed(plan, () => planWrite()))) return false
  if (!(await requireConnection('Writing an image'))) return false
  const [entry] = selectedEntries()
  if (!entry) return fail('Select exactly one target partition.')

  const file = await api().openFile({
    title: `Select an image for ${entry.name}`,
    defaultPath: state.output || state.info?.userDir || undefined,
    filters: [
      { name: 'Disk images', extensions: ['img', 'bin', 'raw'] },
      { name: 'All files', extensions: ['*'] },
    ],
  })
  if (!file) return false

  const stat = await api().stat(file)
  if (!stat.exists || stat.size === 0) return fail(`The selected image is missing or empty: ${file}`)
  const sizeCheck = window.ShelbyValidation.validatePartitionImageSize(stat.size, entry.size)
  if (!sizeCheck.ok) return fail(sizeCheck.issue)

  const head = await headOf(file)
  const kind = detectImageKind(head)
  let digest = ''
  if (stat.size <= HASH_LIMIT) {
    const hash = await hashOf(file)
    if (hash) digest = hash.sha256
  }

  try {
    await freshGptGuard([entry.name])
  } catch (error) {
    return fail(String(error.message || error))
  }
  const current = gptEntryByName(entry.name)
  if (!current) return fail(`The GPT no longer lists '${entry.name}'.`)
  if (stat.size > current.size) return fail(`The image is larger than ${current.name} (${stat.size} > ${current.size} bytes).`)

  const confirmed = await confirmDialog({
    title: `Write to ${current.name}`,
    message: 'The image will be written to the partition below. This modifies the device and cannot be undone.',
    details: [
      `Partition: ${current.name}`,
      `Partition size: ${formatBytes(current.size)}`,
      `Image: ${basename(file)}`,
      `Image size: ${formatBytes(stat.size)}`,
      `Detected format: ${kind}`,
      `SHA-256: ${digest || 'not calculated (large file)'}`,
      sizeCheck.level === 'warn' ? `Note: ${sizeCheck.issue}` : '',
      'Read-back verification is attempted after the write.',
    ].filter(Boolean).join('\n'),
    confirmText: 'Write image',
    danger: true,
  })
  if (!confirmed) return false
  if (!beginOperation(`Write ${current.name}`)) return fail('The device connection is no longer verified.')

  const label = `Writing ${current.name}`
  let result
  try {
    result = await runAntumbra(['download', current.name, file], {
      name: label,
      progressLabel: label,
      timeoutMs: 0,
      onLine: progressHandler(label),
    })
  } catch (error) {
    return fail(String(error.message || error), { ended: true })
  }
  if (result.cancelled) {
    endOperation('cancelled', 'The write was stopped by the user.')
    return false
  }
  if (result.code !== 0 || commandFailed(result)) {
    return fail(lastLines(result) || `The backend reported failure while writing '${current.name}'.`, { ended: true })
  }

  const verification = await verifyPartitionWrite(current.name, file, stat.size, digest)
  if (verification.status === 'cancelled') {
    endOperation('cancelled', 'The write finished but read-back verification was stopped.')
    return false
  }
  if (verification.status === 'mismatch') {
    return fail(verification.detail, { ended: true })
  }
  if (verification.status === 'verified') {
    logOk(`${current.name} read-back verified · ${verification.detail}`)
  } else {
    logWarn(`${current.name}: ${verification.detail}`)
  }

  const message = verification.status === 'verified'
    ? `${current.name} written and read-back verified (${formatBytes(stat.size)}).`
    : `${current.name} written; the backend reported success but read-back verification is unavailable.`
  finishProgress(`Write ${current.name}`, true)
  endOperation('completed', message)
  toast('ok', 'Write finished', message)
  state.deviceStale = true
  await autoReboot('da')
  bus.render()
  return true
}

/* ------------------------------------------------------------------ */
/* FLASH firmware from a scatter                                       */
/* ------------------------------------------------------------------ */

/* FLASH on the Main Unlock (UBL) page: re-write the scatter's images into
   every ticked partition through the backend, with read-back verification. */
export async function ublReflash () {
  const plan = planUblReflash()
  if (!(await planAllowed(plan, () => planUblReflash()))) return false
  if (!(await requireConnection('Reflashing partitions'))) return false
  const entries = selectedEntries()
  if (!entries.length) return fail('No partitions are ticked.')

  try {
    await freshGptGuard(entries.length === 1 ? [entries[0].name] : [])
  } catch (error) {
    return fail(String(error.message || error))
  }

  const scatterBy = new Map((state.scatter?.entries || []).map((entry) => [entry.name, entry]))
  const writes = []
  for (const entry of entries) {
    const image = scatterBy.get(entry.name)
    const device = gptEntryByName(entry.name)
    if (!device) return fail(`The device GPT does not list '${entry.name}'.`)
    const stat = image.filePath ? await api().stat(image.filePath) : { exists: false, size: 0 }
    if (!stat.exists || !stat.size) {
      return fail(`The image for '${entry.name}' is missing in the scatter folder: ${image.file || '(none)'}.`)
    }
    if (stat.size > device.size) {
      return fail(`The image for '${entry.name}' is larger than the partition (${stat.size} > ${device.size} bytes).`)
    }
    writes.push({ name: entry.name, file: image.filePath, size: stat.size })
  }

  const confirmed = await confirmDialog({
    title: 'Reflash ticked partitions',
    message: 'The images that ship with the loaded scatter are re-written to the ticked partitions. This modifies the device and cannot be undone.',
    details: [
      ...writes.map((write) => `${write.name} — ${basename(write.file)} (${formatBytes(write.size)})`),
      'Read-back verification is attempted after every write.',
    ].join('\n'),
    confirmText: 'Reflash',
    danger: true,
  })
  if (!confirmed) return false
  if (!beginOperation('Reflash ticked partitions')) {
    return fail('The device connection is no longer verified.')
  }

  const done = []
  for (const write of writes) {
    const label = `Writing ${write.name}`
    const hash = write.size <= HASH_LIMIT ? (await hashOf(write.file))?.sha256 || '' : ''
    let result
    try {
      result = await runAntumbra(['download', write.name, write.file], {
        name: label,
        progressLabel: label,
        timeoutMs: 0,
        onLine: progressHandler(label),
      })
    } catch (error) {
      const prefix = done.length ? `${done.join(', ')} finished. ` : ''
      return fail(`${prefix}${error.message || error}`, { ended: true })
    }
    if (result.cancelled) {
      const message = done.length
        ? `${done.join(', ')} finished. The ${write.name} write was stopped by the user. The device may be in a mixed state.`
        : `The ${write.name} write was stopped by the user.`
      endOperation('cancelled', message)
      logError(message)
      return false
    }
    if (result.code !== 0 || commandFailed(result)) {
      const prefix = done.length ? `${done.join(', ')} finished. ` : ''
      return fail(`${prefix}The backend reported failure while writing '${write.name}'. ${lastLines(result)}`, { ended: true })
    }

    const verify = await verifyPartitionWrite(write.name, write.file, write.size, hash)
    if (verify.status === 'cancelled') {
      const message = done.length
        ? `${done.join(', ')} finished and verified. Read-back verification of ${write.name} was stopped.`
        : `Read-back verification of ${write.name} was stopped.`
      endOperation('cancelled', message)
      logError(message)
      return false
    }
    if (verify.status === 'mismatch') {
      return fail(`${write.name} read-back failed: ${verify.detail}`, { ended: true })
    }
    if (verify.status === 'verified') logOk(`${write.name} read-back verified · ${verify.detail}`)
    else logWarn(`${write.name}: ${verify.detail}`)
    done.push(write.name)
  }

  const message = `${done.length} partition${done.length === 1 ? '' : 's'} re-written from the scatter images.`
  finishProgress('Reflash ticked partitions', true)
  endOperation('completed', message)
  toast('ok', 'Reflash finished', message)
  state.deviceStale = true
  await autoReboot('da')
  bus.render()
  return true
}

export async function flashFirmware () {
  const plan = planFirmware()
  if (!(await planAllowed(plan, () => planFirmware()))) return false
  if (!(await requireConnection('Flashing firmware'))) return false
  if (!state.scatter) return fail('No scatter file is loaded.')
  const mode = plan.flashMode || flashMode()
  const ready = firmwareReady(mode)
  if (!ready.length) return fail('No valid firmware partitions are available to flash.')
  const invalid = firmwareInvalid(mode)
  if (invalid.length) return fail(`${invalid.length} firmware image(s) are missing, empty or larger than the partition.`)

  try {
    await freshGptGuard()
  } catch (error) {
    return fail(String(error.message || error))
  }

  const matched = []
  const unmatched = []
  for (const entry of ready) {
    const deviceEntry = gptEntryByName(entry.name)
    if (!deviceEntry) unmatched.push(entry.name)
    else if (Number(entry.fileSize) > Number(deviceEntry.size)) return fail(`Firmware image '${entry.file}' is larger than the device partition '${deviceEntry.name}'.`)
    else matched.push(entry.name)
  }
  if (unmatched.length) {
    logWarn(`${unmatched.length} scatter partition${unmatched.length === 1 ? '' : 's'} not found in the GPT: ${unmatched.slice(0, 8).join(', ')}${unmatched.length > 8 ? ', …' : ''}. The backend will fail if the name is wrong.`)
  }

  let scatterPath = ''
  try {
    scatterPath = await buildFirmwareScatter(ready)
  } catch (error) {
    return fail(String(error.message || error))
  }

  const total = ready.reduce((sum, entry) => sum + (Number(entry.fileSize) || 0), 0)
  const excluded = state.scatter.entries.filter((entry) => isFirmwareExcluded(entry, mode))
  const methodLabel = mode === 'upgrade'
    ? 'firmware upgrade (whole firmware: preloader + userdata included)'
    : mode === 'format'
      ? 'format + download (whole firmware, userdata erased after the write)'
      : 'firmware download (no preloader, no userdata)'
  const confirmed = await confirmDialog({
    title: 'Flash firmware',
    message: mode === 'format'
      ? 'The vendor scatter will be flashed after a fresh GPT check, then userdata and cache are erased (Format + Download). All user data is lost.'
      : mode === 'upgrade'
        ? 'The whole firmware will be flashed after a fresh GPT check (firmware upgrade): preloader regions, every valid image and the userdata image from the scatter.'
        : 'The vendor scatter will be flashed after a fresh GPT check. Preloader and userdata are excluded from the trimmed write plan.',
    details: [
      `Method: ${methodLabel}`,
      `${ready.length} partitions · ${formatBytes(total)}`,
      `GPT-matched partitions: ${matched.length}`,
      unmatched.length ? `Not found in the GPT (backend may reject): ${unmatched.join(', ')}` : '',
      excluded.length ? `Excluded from the write plan: ${excluded.map((entry) => entry.name).join(', ')}` : '',
      `Scatter: ${basename(state.scatter.path)}`,
      'Firmware writes report backend success; per-partition read-back is not performed.',
    ].filter(Boolean).join('\n'),
    confirmText: 'Flash firmware',
    danger: true,
  })
  if (!confirmed) {
    await api().remove(scatterPath).catch(() => {})
    return false
  }
  if (!beginOperation('Flash firmware')) {
    await api().remove(scatterPath).catch(() => {})
    return fail('The device connection is no longer verified.')
  }

  let result
  try {
    result = await runAntumbra(['scatter', scatterPath], {
      name: 'Flash firmware',
      progressLabel: 'Flashing firmware',
      timeoutMs: 0,
      onLine: progressHandler('Flashing firmware'),
    })
  } catch (error) {
    await api().remove(scatterPath).catch(() => {})
    return fail(String(error.message || error), { ended: true })
  }
  await api().remove(scatterPath).catch(() => {})

  if (result.cancelled) {
    endOperation('cancelled', 'The firmware flash was stopped by the user.')
    return false
  }
  if (result.code !== 0 || commandFailed(result)) {
    return fail(lastLines(result) || 'The backend reported a firmware flash failure.', { ended: true })
  }

  let formatNote = ''
  if (mode === 'format') {
    for (const name of ['cache', 'userdata']) {
      const deviceEntry = gptEntryByName(name)
      if (!deviceEntry) {
        logDim(`Format target '${name}' is not in the device GPT — skipped.`)
        continue
      }
      const run = await runAntumbra(['erase', name], {
        name: `Format ${name}`,
        progressLabel: `Erasing ${name}`,
        timeoutMs: 0,
        onLine: progressHandler(`Erasing ${name}`),
      })
      if (run.cancelled) break
      if (run.code === 0 && !commandFailed(run)) {
        logOk(`${name} erased (format + download).`)
        formatNote += ` ${name} erased.`
      } else {
        logWarn(`Erasing ${name} failed — format + download finished as a partial format. ${lastLines(run) || ''}`)
        formatNote += ` ${name} erase failed.`
      }
    }
    state.deviceStale = true
  }

  const message = mode === 'format'
    ? `Format + download finished: firmware written for ${ready.length} partitions.${formatNote || ' No listed format target was erased.'} The backend reported no fatal errors.`
    : `Firmware scatter completed for ${ready.length} partitions. The backend reported no fatal errors; per-partition content was not read back.`
  finishProgress('Flash firmware', true)
  endOperation('completed', message)
  state.deviceStale = true
  toast('ok', 'Firmware flash finished', message)
  await autoReboot('da')
  bus.render()
  return true
}

/* ------------------------------------------------------------------ */
/* BOOT INFO (partition table + active slot)                           */
/* ------------------------------------------------------------------ */

export async function bootInfo () {
  const plan = planReadGpt()
  if (!(await planAllowed(plan, () => planReadGpt()))) return false
  const ok = await readGpt({ silent: false })
  if (!ok) return fail(state.gpt.error || 'The partition table could not be read.')
  await detectActiveSlot()
  finishProgress('Boot Info', true)
  return true
}

/* ------------------------------------------------------------------ */
/* Named erases (FRP / factory reset / NV)                             */
/* ------------------------------------------------------------------ */

export async function eraseNamedPartitions (names, {
  title = 'Erase partitions',
  message = 'The listed partitions will be erased after this confirmation. There is no undo.',
  operationLabel = 'Erase partitions',
} = {}) {
  const plan = planNamedErase(names, `an erase of ${names.join(', ')}`)
  if (!(await planAllowed(plan, () => planNamedErase(names, `an erase of ${names.join(', ')}`)))) return false
  if (!(await requireConnection('Erasing partitions'))) return false

  const candidates = []
  const skipped = []
  for (const name of names) {
    const entry = gptEntryByName(name)
    if (entry) candidates.push(entry)
    else skipped.push(name)
  }
  if (!candidates.length) {
    return fail(`The device GPT does not list any of the target partitions (${skipped.length ? skipped.join(', ') : names.join(', ')}).`)
  }

  try {
    await freshGptGuard(candidates.map((entry) => entry.name))
  } catch (error) {
    return fail(String(error.message || error))
  }

  const confirmed = await confirmDialog({
    title,
    message,
    details: `${candidates.map((entry) => `${entry.name} — ${formatBytes(entry.size)}`).join('\n')}\n\nA fresh GPT read already confirmed these partitions exist.${skipped.length ? `\nSkipped (not present): ${skipped.join(', ')}` : ''}`,
    confirmText: 'Erase permanently',
    danger: true,
  })
  if (!confirmed) return false
  if (!beginOperation(operationLabel)) return fail('The device connection is no longer verified.')

  for (let index = 0; index < candidates.length; index++) {
    const entry = candidates[index]
    const label = `Erasing ${entry.name}`
    setProgress(label, Math.round((index / candidates.length) * 100), 'busy')
    let result
    try {
      result = await runAntumbra(['erase', entry.name], {
        name: label,
        progressLabel: label,
        timeoutMs: 0,
        onLine: progressHandler(label),
      })
    } catch (error) {
      return fail(String(error.message || error), { ended: true })
    }
    if (result.cancelled) {
      endOperation('cancelled', `${operationLabel} was stopped by the user.`)
      return false
    }
    if (result.code !== 0 || commandFailed(result)) {
      return fail(lastLines(result) || `The backend reported failure while erasing '${entry.name}'.`, { ended: true })
    }
    logOk(`${entry.name}: the backend reported the erase as successful.`)
  }

  const text = `${candidates.length} partition${candidates.length === 1 ? '' : 's'} erased (backend reported success; erase has no read-back check).`
  finishProgress(operationLabel, true)
  endOperation('completed', text)
  toast('ok', `${operationLabel} finished`, text)
  state.deviceStale = true
  await autoReboot('da')
  bus.render()
  return true
}

export function resetFrp () {
  return eraseNamedPartitions(['frp'], {
    title: 'Reset FRP',
    message: 'The frp partition will be erased. FRP protection data is removed; the next boot is treated as a post-flash boot. There is no undo.',
    operationLabel: 'Reset FRP',
  })
}

export function factoryReset ({ frp = true } = {}) {
  return eraseNamedPartitions(frp ? ['userdata', 'frp'] : ['userdata'], {
    title: frp ? 'Factory Reset + FRP' : 'Factory Reset',
    message: 'userdata' + (frp ? ' and frp' : '') + ' will be erased. All user data is lost and FRP protection data is removed. There is no undo.',
    operationLabel: frp ? 'Factory Reset + FRP' : 'Factory Reset',
  })
}

export function nvErase () {
  return eraseNamedPartitions(['nvcfg', 'nvdata', 'nvram'], {
    title: 'NV Erase',
    message: 'nvcfg, nvdata and nvram (whichever exist) will be erased. Network calibration and vendor configuration data will be lost. There is no undo.',
    operationLabel: 'NV Erase',
  })
}

const NV_PARTITIONS = ['nvcfg', 'nvdata', 'nvram']

export async function nvBackup () {
  const plan = planNv('backup')
  if (!(await planAllowed(plan, () => planNv('backup')))) return false
  if (!(await requireConnection('Backing up NV data'))) return false
  const entries = NV_PARTITIONS.map((name) => gptEntryByName(name)).filter(Boolean)
  if (!entries.length) return fail('The device GPT has no nvcfg, nvdata or nvram partition.')
  const nvNames = entries.map((entry) => entry.name)
  try {
    await freshGptGuard(nvNames)
  } catch (error) {
    return fail(String(error.message || error))
  }
  const output = await chooseOutputDirectory('Choose a folder for the NV backup')
  if (!output) return false
  const directory = await uniqueSubdir(output, `ShelbyNV-${fileStamp()}`)
  const confirmed = await confirmDialog({
    title: 'NV Backup',
    message: `${entries.length} NV partition${entries.length === 1 ? '' : 's'} will be read into a new folder. This operation does not modify the device.`,
    details: `${directory}\n\n${entries.map((entry) => `${entry.name} — ${formatBytes(entry.size)}`).join('\n')}`,
    confirmText: 'Start backup',
    danger: false,
  })
  if (!confirmed) return false
  if (!beginOperation('NV Backup')) return fail('The device connection is no longer verified.')

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    const label = `Backing up ${entry.name}`
    setProgress(label, Math.round((index / entries.length) * 100), 'busy')
    const file = joinPath(directory, `${safeFileName(entry.name, 'nv')}.img`)
    let result
    try {
      result = await runAntumbra(['upload', entry.name, file], {
        name: label,
        progressLabel: label,
        timeoutMs: 0,
        onLine: progressHandler(label),
      })
    } catch (error) {
      return fail(String(error.message || error), { ended: true })
    }
    if (result.cancelled) {
      endOperation('cancelled', 'The NV backup was stopped by the user.')
      return false
    }
    if (result.code !== 0 || commandFailed(result)) {
      return fail(lastLines(result) || `The backend reported failure while reading '${entry.name}'.`, { ended: true })
    }
    const stat = await api().stat(file)
    if (!stat.exists || stat.size === 0) {
      return fail(`The backend reported success but wrote no data for '${entry.name}'.`, { ended: true })
    }
    logOk(`${entry.name}: ${formatBytes(stat.size)} saved.`)
  }
  state.outputResults = entries.map((entry) => ({ name: entry.name, file: joinPath(directory, `${safeFileName(entry.name, 'nv')}.img`) }))

  const message = `${entries.length} NV partition${entries.length === 1 ? '' : 's'} backed up into ${directory}`
  finishProgress('NV Backup', true)
  endOperation('completed', message)
  toast('ok', 'NV Backup finished', message)
  bus.render()
  return true
}

export async function nvRestore () {
  const plan = planNv('restore')
  if (!(await planAllowed(plan, () => planNv('restore')))) return false
  if (!(await requireConnection('Restoring NV data'))) return false
  const directory = await api().openDir({ title: 'Choose the folder with the NV backup images', defaultPath: state.output || undefined })
  if (!directory) return false
  const entries = []
  const skipped = []
  for (const name of NV_PARTITIONS) {
    const entry = gptEntryByName(name)
    if (!entry) { skipped.push(name); continue }
    let fileName = `${name}.img`
    let exists = await api().exists(joinPath(directory, fileName))
    if (!exists) {
      // accept alternative extensions .bin/.raw
      for (const ext of ['bin', 'raw']) {
        exists = await api().exists(joinPath(directory, `${name}.${ext}`))
        if (exists) {
          fileName = `${name}.${ext}`
          break
        }
      }
    }
    if (!exists) { skipped.push(name); continue }
    entries.push({ entry, file: joinPath(directory, fileName), fileName })
  }
  if (!entries.length) {
    return fail(`No NV backup files found in ${directory}. Expected nvcfg.img, nvdata.img and/or nvram.img.`)
  }
  try {
    await freshGptGuard(entries.map((item) => item.entry.name))
  } catch (error) {
    return fail(String(error.message || error))
  }
  const details = []
  for (const item of entries) {
    const stat = await api().stat(item.file)
    if (!stat.exists || stat.size === 0) return fail(`The image for ${item.entry.name} is missing or empty.`)
    if (stat.size > item.entry.size) {
      return fail(`The image for ${item.entry.name} (${stat.size} bytes) is larger than the partition (${item.entry.size} bytes).`)
    }
    details.push(`${item.entry.name} ← ${basename(item.file)} (${formatBytes(stat.size)})`)
  }
  const confirmed = await confirmDialog({
    title: 'NV Restore',
    message: 'The backup images will be written to their NV partitions. This modifies the device and cannot be undone.',
    details: details.join('\n') + (skipped.length ? `\n\nSkipped (not present on the device): ${skipped.join(', ')}` : ''),
    confirmText: 'Restore NV images',
    danger: true,
  })
  if (!confirmed) return false
  if (!beginOperation('NV Restore')) return fail('The device connection is no longer verified.')

  for (let index = 0; index < entries.length; index++) {
    const item = entries[index]
    const label = `Restoring ${item.entry.name}`
    setProgress(label, Math.round((index / entries.length) * 100), 'busy')
    let result
    try {
      result = await runAntumbra(['download', item.entry.name, item.file], {
        name: label,
        progressLabel: label,
        timeoutMs: 0,
        onLine: progressHandler(label),
      })
    } catch (error) {
      return fail(String(error.message || error), { ended: true })
    }
    if (result.cancelled) {
      endOperation('cancelled', 'The NV restore was stopped by the user.')
      return false
    }
    if (result.code !== 0 || commandFailed(result)) {
      return fail(lastLines(result) || `The backend reported failure while writing '${item.entry.name}'.`, { ended: true })
    }
    logOk(`${item.entry.name}: restored from ${basename(item.file)}.`)
  }

  const message = `${entries.length} NV partition${entries.length === 1 ? '' : 's'} restored.`
  finishProgress('NV Restore', true)
  endOperation('completed', message)
  toast('ok', 'NV Restore finished', message)
  state.deviceStale = true
  await autoReboot('da')
  bus.render()
  return true
}

/* ------------------------------------------------------------------ */
/* SLOT / BOOTLOADER (ADB + fastboot)                                  */
/* ------------------------------------------------------------------ */

async function rebootAndAwaitFastboot () {
  const device = (state.adbDevices || []).find((entry) => entry.state === 'device')
  if (!device) throw new Error('No ADB device with USB debugging authorization is connected.')
  const serial = device.serial
  const result = await runAdb(['-s', serial, 'reboot', 'bootloader'], {
    name: 'Reboot to bootloader',
    progressLabel: 'Rebooting to bootloader',
    timeoutMs: 60000,
  })
  if (result.cancelled) return false
  if (result.code !== 0) throw new Error(lastLines(result) || 'adb could not reboot the device to the bootloader.')
  logInfo('Waiting for the fastboot device…')
  setProgress('Waiting for bootloader', null, 'busy')
  for (let attempt = 0; attempt < 10; attempt++) {
    await sleep(2500)
    if (isBusy() === false && state.fastbootDevices.length > 0) {
      logOk('Fastboot device detected.')
      return true
    }
    const probe = await api().probe.all(true)
    state.fastbootDevices = Array.isArray(probe.fastboot) ? probe.fastboot : []
  }
  throw new Error('No fastboot device appeared after the reboot. Check USB drivers or the phone screen.')
}

export async function switchSlot (slot) {
  const target = String(slot).toLowerCase() === 'b' ? 'b' : 'a'
  const plan = planSlotSwitch(target)
  if (!(await planAllowed(plan, () => planSlotSwitch(target)))) return false
  const confirmed = await confirmDialog({
    title: `Switch active slot to ${target.toUpperCase()}`,
    message: `The phone will reboot to the bootloader, the active A/B slot will be set to ${target.toUpperCase()} with fastboot, and the phone will reboot into the new slot.`,
    details: `adb reboot bootloader → fastboot --set-active=${target} → fastboot reboot`,
    confirmText: `Switch to slot ${target.toUpperCase()}`,
    danger: false,
  })
  if (!confirmed) return false
  if (!beginOperation(`Switch slot ${target.toUpperCase()}`)) return fail('The device connection is no longer verified.')

  try {
    const present = await rebootAndAwaitFastboot()
    if (!present) {
      endOperation('cancelled', 'The slot switch was stopped.')
      return false
    }
    const serial = (state.fastbootDevices || [])[0]?.serial
    const args = serial ? ['-s', serial, `--set-active=${target}`] : [`--set-active=${target}`]
    const result = await runFastboot(args, {
      name: `Set active slot ${target.toUpperCase()}`,
      progressLabel: `Setting slot ${target.toUpperCase()}`,
      timeoutMs: 60000,
    })
    if (result.cancelled) {
      endOperation('cancelled', 'The slot switch was stopped by the user.')
      return false
    }
    if (result.code !== 0 || /FAILED|error/i.test(result.lines.join('\n'))) {
      throw new Error(lastLines(result) || `fastboot could not set the active slot to ${target}.`)
    }
    const reboot = await runFastboot(serial ? ['-s', serial, 'reboot'] : ['reboot'], {
      name: 'Reboot after slot switch',
      progressLabel: 'Rebooting',
      timeoutMs: 60000,
    })
    if (reboot.cancelled) {
      endOperation('cancelled', 'The slot was set, but the reboot was stopped. Reboot the phone manually.')
      return false
    }
  } catch (error) {
    return fail(String(error.message || error), { ended: true })
  }

  const message = `Active slot set to ${target.toUpperCase()} and the phone was rebooted.`
  finishProgress(`Switch slot ${target.toUpperCase()}`, true)
  endOperation('completed', message)
  toast('ok', 'Slot switched', message)
  state.deviceStale = true
  bus.render()
  return true
}

export async function bootloaderOperation (mode = 'unlock') {
  const action = mode === 'lock' ? 'Relock bootloader' : 'Unlock bootloader'
  const plan = planBootloader(mode)
  if (!(await planAllowed(plan, () => planBootloader(mode)))) return false
  const confirmed = await confirmDialog({
    title: action,
    message: mode === 'unlock'
      ? 'The phone reboots to the bootloader and the unlock request is sent. The device will erase userdata when you confirm the unlock on the phone screen. There is no undo.'
      : 'The phone reboots to the bootloader and the relock request is sent. Confirm it on the phone screen if asked.',
    details: mode === 'unlock'
      ? 'adb reboot bootloader → fastboot flashing unlock\n\nUnlocking wipes userdata. ' +
        'If the fastboot request is refused, an OEM unlock fallback is sent, which some bootloaders accept.'
      : 'adb reboot bootloader → fastboot flashing lock',
    confirmText: action,
    danger: true,
  })
  if (!confirmed) return false
  if (!beginOperation(action)) return fail('The device connection is no longer verified.')

  try {
    const present = await rebootAndAwaitFastboot()
    if (!present) {
      endOperation('cancelled', `${action} was stopped.`)
      return false
    }
    const serial = (state.fastbootDevices || [])[0]?.serial
    const base = serial ? ['-s', serial] : []
    let result
    try {
      result = await runFastboot([...base, 'flashing', mode], {
        name: action,
        progressLabel: 'Waiting for the on-device confirmation',
        timeoutMs: 120000,
      })
    } catch (error) {
      if (mode === 'unlock') {
        logWarn('flashing unlock failed; trying the oem unlock fallback…')
        result = await runFastboot([...base, 'oem', 'unlock'], {
          name: `${action} (oem fallback)`,
          progressLabel: 'Waiting for the on-device confirmation',
          timeoutMs: 120000,
        })
      } else {
        throw error
      }
    }
    if (result.cancelled) {
      endOperation('cancelled', `${action} was stopped by the user.`)
      return false
    }
    if (result.code !== 0 || /FAILED(?! \(status)/i.test(result.lines.join('\n'))) {
      throw new Error(lastLines(result, 4) || `fastboot did not accept the ${mode} request.`)
    }
    /* The unlock/lock decision lives on the phone, not in the exit code.
       `fastboot getvar unlocked` re-verified after the reboot gives the truth. */
    logInfo('Request submitted. Read the state on the phone screen or with Read Info after rebooting.')
    const reboot = await runFastboot([...base, 'reboot'], {
      name: 'Reboot after bootloader request',
      progressLabel: 'Rebooting',
      timeoutMs: 60000,
    })
    if (reboot.cancelled) {
      endOperation('cancelled', `${action} was submitted; the reboot was stopped. Reboot the phone manually.`)
      return false
    }
  } catch (error) {
    return fail(String(error.message || error), { ended: true })
  }

  const message = mode === 'unlock'
    ? 'Unlock request submitted. Confirm on the phone prompt and wait for the wipe to finish.'
    : 'Relock request submitted. The phone reports the real state after the reboot.'
  finishProgress(action, true)
  endOperation('completed', message)
  toast('ok', `${action} submitted`, message)
  state.fastbootDevices = []
  state.fastboot = null
  state.deviceStale = true
  bus.render()
  return true
}

/* ------------------------------------------------------------------ */
/* ANTICRACK (seccfg) + DA slot switch                                 */
/* ------------------------------------------------------------------ */

export async function seccfgOperation (mode = 'unlock') {
  const action = mode === 'lock' ? 'Seccfg Lock' : 'AntiCrack Remover'
  const plan = planSeccfg(mode)
  if (!(await planAllowed(plan, () => planSeccfg(mode)))) return false
  if (!(await requireConnection(action))) return false
  const confirmed = await confirmDialog({
    title: action,
    message: mode === 'lock'
      ? 'The backend will lock the seccfg partition through its DA extensions.'
      : 'The backend will unlock the seccfg partition (remove the AntiCrack / vendor protection state) through its DA extensions. This only works when the exploit path is available on this device.',
    details: `antumbra seccfg ${mode}`.replace(/antumbra/gi, 'backend') +
      (mode === 'lock' ? '' : '\n\nDevice must be in DA mode; the backend decides if the exploit applies.'),
    confirmText: action,
    danger: true,
  })
  if (!confirmed) return false
  if (!beginOperation(action)) return fail('The device connection is no longer verified.')

  let result
  try {
    result = await runAntumbra(['seccfg', mode], {
      name: action,
      progressLabel: 'Running seccfg request',
      timeoutMs: 180000,
      onLine: progressHandler('Running seccfg request'),
    })
  } catch (error) {
    return fail(String(error.message || error), { ended: true })
  }
  if (result.cancelled) {
    endOperation('cancelled', `${action} was stopped by the user.`)
    return false
  }
  const text = (result.lines || []).join('\n')
  const unlocked = /unlocked seccfg|unlock successful|removed anticrack/i.test(text)
  const locked = /locked seccfg|lock successful/i.test(text)
  const ok = result.code === 0 && !commandFailed(result) && (mode === 'unlock' ? unlocked : locked)
  if (ok) {
    const message = mode === 'unlock'
      ? 'seccfg unlocked — the backend reported the AntiCrack state as removed.'
      : 'seccfg locked — the backend reported the protection state as restored.'
    finishProgress(action, true)
    endOperation('completed', message)
    logOk(message)
    toast('ok', `${action} finished`, message)
    state.deviceStale = true
    bus.render()
    return true
  }
  if (/already/i.test(text)) {
    const message = mode === 'unlock'
      ? 'The backend reported seccfg as already unlocked — nothing to remove.'
      : 'The backend reported seccfg as already locked.'
    finishProgress(action, true)
    endOperation('completed', message)
    logOk(message)
    toast('ok', action, message)
    return true
  }
  return fail(lastLines(result, 5) ||
    (mode === 'unlock'
      ? 'The backend could not unlock seccfg — "Failed to unlock seccfg or already unlocked". The exploit path is not available on this device (fused or patched security).'
      : 'The backend could not lock seccfg.'), { ended: true })
}

export async function daSwitchSlot (slot) {
  const target = String(slot).toLowerCase() === 'b' ? 'b' : 'a'
  const action = `Set Active Slot ${target.toUpperCase()} (DA)`
  const plan = planDaSlot(target)
  if (!(await planAllowed(plan, () => planDaSlot(target)))) return false
  if (!(await requireConnection(action))) return false
  const confirmed = await confirmDialog({
    title: action,
    message: `The backend edits the boot-control partition through the DA and sets slot ${target.toUpperCase()} as active. The change applies on the next device restart.`,
    details: `backend set-active-slot ${target}`,
    confirmText: `Set slot ${target.toUpperCase()}`,
    danger: false,
  })
  if (!confirmed) return false
  if (!beginOperation(action)) return fail('The device connection is no longer verified.')
  let result
  try {
    result = await runAntumbra(['set-active-slot', target], {
      name: action,
      progressLabel: 'Setting active slot',
      timeoutMs: 120000,
    })
  } catch (error) {
    return fail(String(error.message || error), { ended: true })
  }
  if (result.cancelled) {
    endOperation('cancelled', 'The slot switch was stopped by the user.')
    return false
  }
  const text = (result.lines || []).join('\n')
  const ok = result.code === 0 && !commandFailed(result) && !/already|failed|error/i.test(text)
  if (ok) {
    finishProgress(action, true)
    endOperation('completed', `Active slot set to ${target.toUpperCase()} through the DA.`)
    logOk(`The backend set the active slot to ${target.toUpperCase()}.`)
    toast('ok', action, `Slot ${target.toUpperCase()} becomes active on the next restart.`)
    state.device.slot = target
    bus.render()
    return true
  }
  if (/already/i.test(text)) {
    const message = `The backend reported slot ${target.toUpperCase()} is already active.`
    finishProgress(action, true)
    endOperation('completed', message)
    logOk(message)
    toast('ok', action, message)
    state.device.slot = target
    bus.render()
    return true
  }
  return fail(lastLines(result, 4) || 'The backend could not set the active slot.', { ended: true })
}

/* ------------------------------------------------------------------ */
/* META reboots                                                        */
/* ------------------------------------------------------------------ */

export async function rebootMeta ({ preloader = false } = {}) {
  const plan = planMeta(preloader ? 'pl' : 'brom')
  if (!(await planAllowed(plan, () => planMeta(preloader ? 'pl' : 'brom')))) return false
  const label = preloader ? 'Reboot Meta (PL)' : 'Reboot Meta (BROM)'
  const confirmed = await confirmDialog({
    title: label,
    message: 'The backend sends its reboot meta command. META support is vendor-dependent; the phone may restart normally instead. The tool only confirms the command completed.',
    details: preloader && state.settings.preloader
      ? `Preloader file: ${basename(state.settings.preloader)} is included in the handshake automatically.`
      : 'MediaTek BROM / preloader port must be visible on USB.',
    confirmText: label,
    danger: false,
  })
  if (!confirmed) return false
  const result = await runAntumbra(['reboot', 'meta'], {
    name: label,
    progressLabel: 'Sending reboot meta',
    timeoutMs: 120000,
  })
  if (result.cancelled) {
    logWarn('Reboot request was stopped.')
    return false
  }
  const ok = result.code === 0 && !commandFailed(result)
  if (ok) {
    finishProgress(label, true)
    logOk('The backend reported the reboot meta command as accepted.')
    toast('ok', label, 'Command completed. Watch the phone — META entry is not guaranteed.')
  } else {
    finishProgress(label, false)
    fail(lastLines(result) || 'The backend could not complete the reboot meta command.')
  }
  return ok
}

export async function adbToMeta () {
  const plan = planMeta('adb')
  if (!(await planAllowed(plan, () => planMeta('adb')))) return false
  const device = (state.adbDevices || []).find((entry) => entry.state === 'device')
  if (!device) return fail('No authorized ADB device is connected.')
  const confirmed = await confirmDialog({
    title: 'ADB to META',
    message: 'The command adb reboot meta will be sent to the connected phone. META entry is vendor-dependent.',
    details: `ADB serial: ${device.serial}`,
    confirmText: 'Send META command',
    danger: false,
  })
  if (!confirmed) return false
  const result = await runAdb(['-s', device.serial, 'reboot', 'meta'], {
    name: 'ADB to META',
    progressLabel: 'Sending adb reboot meta',
    timeoutMs: 60000,
  })
  if (result.cancelled) return false
  const ok = result.code === 0
  if (ok) {
    finishProgress('ADB to META', true)
    logOk('adb reboot meta accepted by the device.')
    toast('ok', 'ADB to META', 'Command sent. META entry is not guaranteed.')
  } else {
    fail(lastLines(result) || 'adb did not accept the reboot meta command.')
  }
  state.adbDevices = []
  state.android = null
  bus.render()
  return ok
}

/* ------------------------------------------------------------------ */
/* FASTBOOT page operations                                            */
/* ------------------------------------------------------------------ */

function fastbootBase () {
  const serial = (state.fastbootDevices || [])[0]?.serial
  return serial ? ['-s', serial] : []
}

export async function fastbootReadInfo () {
  const plan = planFastboot('Reading info')
  if (!(await planAllowed(plan, () => planFastboot('Reading info')))) return false
  const result = await runFastboot([...fastbootBase(), 'getvar', 'all'], {
    name: 'Fastboot Read Info',
    progressLabel: 'Reading fastboot variables',
    timeoutMs: 60000,
  })
  if (result.cancelled) return false
  if (result.code !== 0 && !result.lines.length) {
    return fail(lastLines(result) || 'fastboot getvar all returned nothing.')
  }
  const fields = parseFastbootFields(result.lines)
  state.fastbootInfo = {
    at: Date.now(),
    serial: (state.fastbootDevices || [])[0]?.serial || '',
    fields,
  }
  const highlights = ['product', 'model', 'serialno', 'unlocked', 'secure', 'current-slot', 'partition-size:system']
    .map((key) => (fields[key] ? `${key}=${fields[key]}` : ''))
    .filter(Boolean)
  logOk(`${highlights.length ? highlights.join(' · ') : 'Variable dump read.'}`)
  finishProgress('Fastboot Read Info', true)
  return true
}

export function parseFastbootFields (lines) {
  const fields = {}
  for (const raw of lines) {
    let line = String(raw).trim()
    if (!line) continue
    line = line.replace(/^\(bootloader\)\s*/i, '')
    const match = line.match(/^([^:#\s][^:]*?)\s*:\s*(.*\S)\s*$/)
    if (match) {
      const key = match[1].trim()
      const value = match[2].trim()
      if (key && key.length < 64 && value) fields[key] = value
    }
  }
  return fields
}

export async function fastbootRebootTo (kind = 'system') {
  const plan = planFastboot('a reboot')
  if (!(await planAllowed(plan, () => planFastboot('a reboot')))) return false
  const args = kind === 'sideload' ? ['reboot', 'sideload'] : ['reboot']
  const label = kind === 'sideload' ? 'Reboot Sideload' : 'Reboot Normal'
  const result = await runFastboot([...fastbootBase(), ...args], {
    name: label,
    progressLabel: 'Rebooting',
    timeoutMs: 60000,
  })
  if (result.cancelled) return false
  const ok = result.code === 0
  if (ok) {
    finishProgress(label, true)
    logOk(`${label} command accepted.`)
    toast('ok', label, 'The phone was asked to reboot.')
  } else {
    fail(lastLines(result) || 'fastboot did not accept the reboot request.')
  }
  state.fastbootDevices = []
  state.fastboot = null
  bus.render()
  return ok
}

export async function fastbootFlashing (mode = 'unlock', { oemFallback = true } = {}) {
  const plan = planFastboot(`a bootloader ${mode}`)
  if (!(await planAllowed(plan, () => planFastboot(`a bootloader ${mode}`)))) return false
  const action = mode === 'lock' ? 'Flashing Lock' : 'Flashing Unlock'
  const confirmed = await confirmDialog({
    title: action,
    message: mode === 'unlock'
      ? 'The unlock request will be sent to the fastboot device. Confirming the on-device prompt wipes userdata. There is no undo.'
      : 'The relock request will be sent to the fastboot device. Confirm on the phone screen if asked.',
    details: 'fastboot flashing ' + mode + (oemFallback && mode === 'unlock' ? '\n\nIf refused, one oem unlock attempt follows.' : ''),
    confirmText: action,
    danger: true,
  })
  if (!confirmed) return false
  let result
  try {
    result = await runFastboot([...fastbootBase(), 'flashing', mode], {
      name: action,
      progressLabel: 'Waiting for the on-device confirmation',
      timeoutMs: 120000,
    })
    if (mode === 'unlock' && oemFallback && (result.code !== 0 || /FAILED/i.test(result.lines.join('\n')))) {
      logWarn('flashing unlock failed; trying the oem unlock fallback…')
      result = await runFastboot([...fastbootBase(), 'oem', 'unlock'], {
        name: `${action} (oem fallback)`,
        progressLabel: 'Waiting for the on-device confirmation',
        timeoutMs: 120000,
      })
    }
  } catch (error) {
    return fail(String(error.message || error))
  }
  if (result.cancelled) return false
  const ok = result.code === 0 && !/FAILED(?! \(status)/i.test(result.lines.join('\n'))
  if (ok) {
    finishProgress(action, true)
    logOk(`${action} request accepted. Confirm the phone screen if one appeared.`)
    toast('ok', action, 'Request sent. Read the state with Read Info after rebooting.')
  } else {
    fail(lastLines(result, 4) || `fastboot did not accept the ${mode} request.`)
  }
  return ok
}

export async function fastbootOemUnlock () {
  const plan = planFastboot('an OEM unlock')
  if (!(await planAllowed(plan, () => planFastboot('an OEM unlock')))) return false
  const confirmed = await confirmDialog({
    title: 'OEM Unlock',
    message: 'The command fastboot oem unlock will be sent. On bootloaders that accept it, confirming the on-device prompt wipes userdata. There is no undo.',
    details: 'fastboot oem unlock',
    confirmText: 'Send OEM unlock',
    danger: true,
  })
  if (!confirmed) return false
  const result = await runFastboot([...fastbootBase(), 'oem', 'unlock'], {
    name: 'OEM Unlock',
    progressLabel: 'Waiting for the on-device confirmation',
    timeoutMs: 120000,
  })
  if (result.cancelled) return false
  const ok = result.code === 0 && !/FAILED(?: \(status\))?|error:/i.test(result.lines.join('\n'))
  if (ok) {
    finishProgress('OEM Unlock', true)
    logOk('oem unlock accepted. Confirm the phone screen if one appeared.')
    toast('ok', 'OEM Unlock', 'Request sent. Read the state with Read Info after rebooting.')
  } else {
    fail(lastLines(result, 4) || 'The bootloader refused oem unlock; this device may need flashing unlock instead.')
  }
  return ok
}

export async function fastbootEraseNamed (names, { title, message } = {}) {
  const plan = planFastboot(`an erase of ${names.join(', ')}`)
  if (!(await planAllowed(plan, () => planFastboot(`an erase of ${names.join(', ')}`)))) return false
  const confirmed = await confirmDialog({
    title,
    message,
    details: names.map((name) => `fastboot erase ${name}`).join('\n') + '\n\nErase is permanent. There is no undo.',
    confirmText: 'Erase permanently',
    danger: true,
  })
  if (!confirmed) return false
  for (const name of names) {
    const result = await runFastboot([...fastbootBase(), 'erase', name], {
      name: `Erase ${name}`,
      progressLabel: `Erasing ${name}`,
      timeoutMs: 120000,
    })
    if (result.cancelled) return false
    if (result.code !== 0 || /FAILED|error:/i.test(result.lines.join('\n'))) {
      return fail(lastLines(result) || `fastboot erase ${name} failed.`)
    }
    logOk(`${name} erased.`)
  }
  finishProgress(title, true)
  toast('ok', title, `${names.join(', ')} erased (fastboot reported OKAY).`)
  return true
}

export function fastbootEraseFrp () {
  return fastbootEraseNamed(['frp'], {
    title: 'Remove FRP (fastboot)',
    message: 'The frp partition will be erased from fastboot. FRP protection data is removed. There is no undo.',
  })
}

export async function fastbootFactoryReset () {
  const plan = planFastboot('a factory reset')
  if (!(await planAllowed(plan, () => planFastboot('a factory reset')))) return false
  const confirmed = await confirmDialog({
    title: 'Factory Reset (fastboot)',
    message: 'The command fastboot -w will erase userdata and cache. All user data on the device is lost. There is no undo.',
    details: 'fastboot -w',
    confirmText: 'Wipe device',
    danger: true,
  })
  if (!confirmed) return false
  const result = await runFastboot([...fastbootBase(), '-w'], {
    name: 'Factory Reset',
    progressLabel: 'Wiping userdata',
    timeoutMs: 0,
    onLine: progressHandler('Wiping userdata'),
  })
  if (result.cancelled) return false
  const ok = result.code === 0 && !/FAILED|error:/i.test(result.lines.join('\n'))
  if (ok) {
    finishProgress('Factory Reset', true)
    toast('ok', 'Factory Reset', 'fastboot -w reported OKAY.')
  } else {
    fail(lastLines(result) || 'fastboot -w did not complete.')
  }
  return ok
}

export async function fastbootSetActive (slot) {
  const target = String(slot).toLowerCase() === 'b' ? 'b' : 'a'
  const plan = planFastboot(`a switch to slot ${target.toUpperCase()}`)
  if (!(await planAllowed(plan, () => planFastboot(`a switch to slot ${target.toUpperCase()}`)))) return false
  const confirmed = await confirmDialog({
    title: `Set Active Slot ${target.toUpperCase()}`,
    message: `fastboot --set-active=${target} will be sent to the fastboot device.`,
    confirmText: `Set slot ${target.toUpperCase()}`,
    danger: false,
  })
  if (!confirmed) return false
  const result = await runFastboot([...fastbootBase(), `--set-active=${target}`], {
    name: `Set Active Slot ${target.toUpperCase()}`,
    progressLabel: `Setting slot ${target.toUpperCase()}`,
    timeoutMs: 60000,
  })
  if (result.cancelled) return false
  const ok = result.code === 0 && !/FAILED|error:/i.test(result.lines.join('\n'))
  if (ok) {
    finishProgress(`Set Active Slot ${target.toUpperCase()}`, true)
    logOk(`Active slot set to ${target.toUpperCase()}.`)
    toast('ok', 'Slot set', `Active slot is now ${target.toUpperCase()}.`)
  } else {
    fail(lastLines(result) || `fastboot could not set the active slot to ${target}.`)
  }
  return ok
}

export async function rebootDa () {
  if (!(await requireConnection('REBOOT'))) return false
  const result = await runAntumbra(['reboot', 'normal'], {
    name: 'REBOOT device',
    progressLabel: 'Rebooting device',
    timeoutMs: 90000,
  })
  if (result.cancelled) return false
  const ok = result.code === 0 && !commandFailed(result)
  if (ok) {
    finishProgress('REBOOT device', true)
    logOk('The backend reported the reboot command as accepted.')
    toast('ok', 'REBOOT sent', 'The device was asked to reboot through the MediaTek port.')
  } else {
    fail(lastLines(result) || 'The backend could not complete the reboot command.')
  }
  return ok
}

export async function fastbootEraseNv () {
  const plan = planFastboot('an NV erase')
  if (!(await planAllowed(plan, () => planFastboot('an NV erase')))) return false
  const confirmed = await confirmDialog({
    title: 'Erase NV (fastboot)',
    message: 'The nvdata and nvram partitions will be erased from fastboot where they are accepted as fastboot targets. Network and vendor configuration data is lost. There is no undo.',
    details: 'fastboot erase nvdata\nfastboot erase nvram',
    confirmText: 'Erase NV',
    danger: true,
  })
  if (!confirmed) return false
  for (const name of ['nvdata', 'nvram']) {
    const result = await runFastboot([...fastbootBase(), 'erase', name], {
      name: `Erase ${name}`,
      progressLabel: `Erasing ${name}`,
      timeoutMs: 120000,
    })
    if (result.cancelled) return false
    const ok = result.code === 0 && !/FAILED|error:/i.test(result.lines.join('\n'))
    if (ok) logOk(`${name} erased.`)
    else logWarn(`${name}: ${lastLines(result) || 'erase refused — this bootloader may not expose it.'}`)
  }
  finishProgress('Erase NV (fastboot)', true)
  toast('ok', 'Erase NV', 'Requested from fastboot; refused targets were reported in the log.')
  return true
}

/* ------------------------------------------------------------------ */
/* ROOT / UNROOT                                                       */
/* ------------------------------------------------------------------ */

function resolveBootTarget (targets) {
  if (targets.boot && !targets.boot.includes('/')) return targets.boot
  const names = new Set(state.gpt.entries.map((entry) => entry.name))
  if (names.has('boot')) return 'boot'
  const slot = targets.slot
  if (slot && names.has(`boot_${slot.toLowerCase()}`)) return `boot_${slot.toLowerCase()}`
  return ''
}

function resolveVbmetaTarget (targets) {
  if (targets.vbmeta && !targets.vbmeta.includes('/')) return targets.vbmeta
  const names = new Set(state.gpt.entries.map((entry) => entry.name))
  if (names.has('vbmeta')) return 'vbmeta'
  const slot = targets.slot
  if (slot && names.has(`vbmeta_${slot.toLowerCase()}`)) return `vbmeta_${slot.toLowerCase()}`
  return ''
}

async function validateBootFile (file, validator, label) {
  const stat = await api().stat(file)
  if (!stat.exists || stat.size === 0) throw new Error(`The ${label} image is missing or empty.`)
  const head = await headOf(file)
  const validation = validator(head)
  if (!validation.ok) throw new Error(validation.issue || `The ${label} image did not pass validation.`)
  return { stat, validation }
}

export async function rootOperation () {
  const plan = planRoot()
  if (!(await planAllowed(plan, () => planRoot()))) return false
  if (!(await requireConnection('Writing a boot image'))) return false
  if (!state.root.boot) return fail('Select a boot image first.')

  if (isAbDevice() === true && state.root.slot === 'auto') {
    const detected = await detectActiveSlot()
    if (!detected) {
      return fail('This device uses A/B slots but the active slot could not be resolved. Select Slot A or Slot B explicitly, or stop here.')
    }
  }

  let bootCheck
  let vbmetaCheck = null
  try {
    bootCheck = await validateBootFile(state.root.boot, window.ShelbyValidation.validateBootImage, 'boot')
    state.root.bootStat = bootCheck.stat
    state.root.bootValidation = bootCheck.validation
    if (state.root.vbmeta) {
      vbmetaCheck = await validateBootFile(state.root.vbmeta, window.ShelbyValidation.validateVbmetaImage, 'vbmeta')
      state.root.vbmetaStat = vbmetaCheck.stat
      state.root.vbmetaValidation = vbmetaCheck.validation
    }
  } catch (error) {
    return fail(String(error.message || error))
  }

  try {
    await freshGptGuard()
  } catch (error) {
    return fail(String(error.message || error))
  }

  const targets = rootTargets()
  if (targets.ab === true && !targets.slot) {
    return fail('The active slot is still unresolved. Choose Slot A or Slot B explicitly before writing a boot image.')
  }
  const bootTarget = resolveBootTarget(targets)
  if (!bootTarget) return fail('The GPT contains no boot partition for this device.')
  const bootEntry = gptEntryByName(bootTarget)
  if (!bootEntry) return fail(`The GPT has no '${bootTarget}' partition.`)
  if (bootCheck.stat.size > bootEntry.size) {
    return fail(`The boot image is larger than ${bootEntry.name} (${bootCheck.stat.size} > ${bootEntry.size} bytes).`)
  }

  let vbmetaTarget = ''
  let vbmetaEntry = null
  if (state.root.vbmeta && vbmetaCheck) {
    vbmetaTarget = resolveVbmetaTarget(targets)
    if (!vbmetaTarget) return fail('The GPT contains no vbmeta partition, but a vbmeta image was selected.')
    vbmetaEntry = gptEntryByName(vbmetaTarget)
    if (!vbmetaEntry) return fail(`The GPT has no '${vbmetaTarget}' partition.`)
    if (vbmetaCheck.stat.size > vbmetaEntry.size) return fail(`The vbmeta image is larger than ${vbmetaEntry.name}.`)
  }

  const mode = state.root.mode === 'unroot' ? 'Unroot' : 'Root'
  const bootHash = bootCheck.stat.size <= HASH_LIMIT ? (await hashOf(state.root.boot))?.sha256 || '' : ''
  const confirmed = await confirmDialog({
    title: `${mode}: write ${bootTarget}`,
    message: state.root.mode === 'unroot'
      ? 'The selected image will replace the current boot partition. It must be the stock boot image for this exact build; the tool cannot verify that it is stock.'
      : 'The selected patched boot image will replace the current boot partition. This tool does not unlock the bootloader and cannot guarantee that the image is compatible with this build.',
    details: [
      `Mode: ${mode}`,
      `Target: ${bootTarget} (${formatBytes(bootEntry.size)})`,
      `Image: ${basename(state.root.boot)} (${formatBytes(bootCheck.stat.size)})`,
      `Boot image: ${bootCheck.validation.format}`,
      `SHA-256: ${bootHash || 'not calculated (large file)'}`,
      vbmetaTarget ? `Also write: ${vbmetaTarget} (${formatBytes(vbmetaEntry.size)})` : '',
      vbmetaTarget ? 'Writing vbmeta can disable Android verified boot or make the device unbootable if the image does not match.' : '',
      'A read-back SHA-256 check is attempted for every written partition.',
    ].filter(Boolean).join('\n'),
    confirmText: `Write ${bootTarget}`,
    danger: true,
  })
  if (!confirmed) return false
  if (!beginOperation(`${mode} ${bootTarget}`)) return fail('The device connection is no longer verified.')

  const bootLabel = `Writing ${bootTarget}`
  let result
  try {
    result = await runAntumbra(['download', bootTarget, state.root.boot], {
      name: bootLabel,
      progressLabel: bootLabel,
      timeoutMs: 0,
      onLine: progressHandler(bootLabel),
    })
  } catch (error) {
    return fail(String(error.message || error), { ended: true })
  }
  if (result.cancelled) {
    endOperation('cancelled', 'The boot image write was stopped by the user.')
    return false
  }
  if (result.code !== 0 || commandFailed(result)) {
    return fail(lastLines(result) || `The backend reported failure while writing '${bootTarget}'.`, { ended: true })
  }

  const bootVerify = await verifyPartitionWrite(bootTarget, state.root.boot, bootCheck.stat.size, bootHash)
  if (bootVerify.status === 'cancelled') {
    endOperation('cancelled', 'The boot write finished but read-back verification was stopped.')
    return false
  }
  if (bootVerify.status === 'mismatch') return fail(bootVerify.detail, { ended: true })
  if (bootVerify.status === 'verified') logOk(`${bootTarget} read-back verified · ${bootVerify.detail}`)
  else logWarn(`${bootTarget}: ${bootVerify.detail}`)

  if (vbmetaTarget && vbmetaCheck) {
    const vbmetaLabel = `Writing ${vbmetaTarget}`
    const vbmetaHash = vbmetaCheck.stat.size <= HASH_LIMIT ? (await hashOf(state.root.vbmeta))?.sha256 || '' : ''
    let vbmetaResult
    try {
      vbmetaResult = await runAntumbra(['download', vbmetaTarget, state.root.vbmeta], {
        name: vbmetaLabel,
        progressLabel: vbmetaLabel,
        timeoutMs: 0,
        onLine: progressHandler(vbmetaLabel),
      })
    } catch (error) {
      return fail(`${bootTarget} was written and verified, but vbmeta failed: ${error.message || error}`, { ended: true })
    }
    if (vbmetaResult.cancelled) {
      endOperation('cancelled', `${bootTarget} was written; the vbmeta write was stopped. The device may be in a mixed state.`)
      return false
    }
    if (vbmetaResult.code !== 0 || commandFailed(vbmetaResult)) {
      return fail(`${bootTarget} was written and verified, but the vbmeta write failed. ${lastLines(vbmetaResult)}`, { ended: true })
    }
    const vbmetaVerify = await verifyPartitionWrite(vbmetaTarget, state.root.vbmeta, vbmetaCheck.stat.size, vbmetaHash)
    if (vbmetaVerify.status === 'mismatch') {
      return fail(`${bootTarget} was written and verified, but vbmeta read-back failed: ${vbmetaVerify.detail}`, { ended: true })
    }
    if (vbmetaVerify.status === 'verified') logOk(`${vbmetaTarget} read-back verified · ${vbmetaVerify.detail}`)
    else logWarn(`${vbmetaTarget}: ${vbmetaVerify.detail}`)
  }

  const verified = bootVerify.status === 'verified'
  const message = verified
    ? `${bootTarget} written and read-back verified. The tool does not confirm that Android is rooted or that the device will boot.`
    : `${bootTarget} written; the backend reported success but read-back verification is unavailable. Root is not confirmed.`
  finishProgress(`${mode} ${bootTarget}`, true)
  endOperation('completed', message)
  toast('ok', `${mode} image written`, message)
  state.deviceStale = true
  await autoReboot('da')
  bus.render()
  return true
}

/* ------------------------------------------------------------------ */
/* GSI (fastbootd)                                                     */
/* ------------------------------------------------------------------ */

function fastbootTarget () {
  const devices = state.fastbootDevices || []
  if (devices.length === 1) return devices[0].serial || ''
  return ''
}

function parseVar (text, name) {
  const pattern = new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*([^\\r\\n]+)`, 'i')
  const match = String(text || '').match(pattern)
  return match ? match[1].trim() : ''
}

export async function refreshFastbootState ({ silent = false } = {}) {
  let data
  try {
    data = await api().probe.all(true)
  } catch (error) {
    if (!silent) toast('error', 'Fastboot scan failed', String(error.message || error))
    return false
  }
  state.adbDevices = Array.isArray(data.adb) ? data.adb : []
  state.fastbootDevices = Array.isArray(data.fastboot) ? data.fastboot : []
  if (!state.fastbootDevices.length) {
    state.fastboot = null
    bus.render()
    if (!silent) toast('warn', 'No fastboot device', 'Reboot the device into fastbootd, then press Recheck.')
    return false
  }
  if (state.fastbootDevices.length > 1) {
    state.fastboot = { ok: false, error: 'Multiple fastboot devices are connected. Disconnect extras before flashing.' }
    bus.render()
    if (!silent) toast('warn', 'Multiple fastboot devices', state.fastboot.error)
    return false
  }
  const serial = fastbootTarget()
  const args = serial ? ['-s', serial] : []
  let unlocked = 'N/A'
  let systemSize = 0
  let currentSlot = ''
  try {
    const result = await runFastboot([...args, 'getvar', 'unlocked'], {
      name: 'Fastboot unlock state',
      progressLabel: 'Checking fastboot',
      timeoutMs: 60000,
    })
    const text = result.lines.join('\n')
    const value = parseVar(text, 'unlocked')
    if (/^(yes|true)$/i.test(value)) unlocked = 'yes'
    else if (/^(no|false)$/i.test(value)) unlocked = 'no'
    else if (/^(yes|true)$/i.test(parseVar(text, 'Device unlocked'))) unlocked = 'yes'
    else if (/^(no|false)$/i.test(parseVar(text, 'Device unlocked'))) unlocked = 'no'
  } catch (error) {
    logWarn(`Unlock state could not be read: ${error.message || error}`)
  }
  try {
    const result = await runFastboot([...args, 'getvar', 'partition-size:system'], {
      name: 'Fastboot system size',
      progressLabel: 'Checking fastboot',
      timeoutMs: 60000,
    })
    const text = result.lines.join('\n')
    const raw = parseVar(text, 'partition-size:system') || parseVar(text, 'partition-size')
    const parsed = /^0x/i.test(raw) ? Number.parseInt(raw.slice(2), 16) : Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) systemSize = parsed
    currentSlot = parseVar(text, 'current-slot')
  } catch (error) {
    logWarn(`System size could not be read: ${error.message || error}`)
  }
  state.fastboot = {
    ok: true,
    serial,
    fields: {
      unlocked,
      systemSize,
      currentSlot: currentSlot || 'N/A',
      partitionType: 'N/A',
      partitionSize: systemSize,
    },
  }
  if (currentSlot === 'a' || currentSlot === 'b') {
    state.root.detectedSlot = currentSlot.toUpperCase()
    if (!state.device.slot) state.device.slot = currentSlot.toUpperCase()
  }
  if (!silent) {
    logInfo(`Device ${serial || '(first)'} · unlock ${unlocked}${systemSize ? ` · system ${formatBytes(systemSize)}` : ''}.`)
  }
  bus.render()
  return true
}

function fastbootArgs () {
  const serial = fastbootTarget()
  return serial ? ['-s', serial] : []
}

function finishFastbootOperation (label, ok, message) {
  const text = String(message || '')
  state.lastOperation = { result: ok ? 'completed' : 'failed', label, message: text, at: Date.now() }
  state.operation = null
  if (ok) {
    setProgress(`${label} complete`, 100, 'complete')
    toast('ok', `${label} finished`, text)
  } else {
    setProgress(`${label} failed`, null, 'failed')
    logError(`${text}`)
    toast('error', `${label} failed`, text)
  }
  bus.hint(text)
  bus.render()
}

/* Stage 1 of the GSI flow: the optional root-patched boot and vbmeta images
   are written through the flash pipeline on the MediaTek port, because
   fastbootd (userspace) can no longer reach the DA. Write plus read-back
   verification mirror the Root & Unroot flow. */
async function writeGsiExtras (picks) {
  if (state.fastbootDevices.length) {
    /* fastbootd cannot reach the flash pipeline: bounce through Android. */
    logInfo('The device is in fastbootd. Rebooting to Android so boot/vbmeta can be written through the flash pipeline…')
    try {
      const reboot = await runFastboot([...fastbootArgs(), 'reboot'], {
        name: 'Reboot to Android',
        progressLabel: 'Rebooting',
        timeoutMs: 60000,
      })
      if (reboot.cancelled) {
        logWarn('The reboot was stopped by the user.')
        return false
      }
      if (reboot.code !== 0) return fail(lastLines(reboot) || 'fastboot could not reboot the device.')
    } catch (error) {
      return fail(String(error.message || error))
    }
    if (!(await waitForDeviceConnection('adb', 'Writing boot and vbmeta'))) return false
  }

  if (!(await requireConnection('Writing boot and vbmeta'))) return false

  if (isAbDevice() === true && state.root.slot === 'auto') {
    const detected = await detectActiveSlot()
    if (!detected) {
      return fail('This device uses A/B slots but the active slot could not be resolved. Select Slot A or Slot B on the Root & Unroot page.')
    }
  }
  try {
    await freshGptGuard()
  } catch (error) {
    return fail(String(error.message || error))
  }

  const targets = rootTargets()
  if (targets.ab === true && !targets.slot) {
    return fail('The active slot is still unresolved. Choose Slot A or Slot B on the Root & Unroot page before writing boot/vbmeta.')
  }

  const writes = []
  for (const pick of picks) {
    const target = pick.kind === 'boot' ? resolveBootTarget(targets) : resolveVbmetaTarget(targets)
    if (!target) return fail(`The GPT contains no ${pick.kind} partition for this device.`)
    const entry = gptEntryByName(target)
    if (!entry) return fail(`The GPT has no '${target}' partition.`)
    if (pick.check.stat.size > entry.size) {
      return fail(`The ${pick.kind} image is larger than ${target} (${pick.check.stat.size} > ${entry.size} bytes).`)
    }
    writes.push({ ...pick, target, entry })
  }

  if (!beginOperation('Write boot/vbmeta')) {
    return fail('The device connection is no longer verified.')
  }

  const done = []
  for (const write of writes) {
    const label = `Writing ${write.target}`
    const hash = write.check.stat.size <= HASH_LIMIT ? (await hashOf(write.file))?.sha256 || '' : ''
    let result
    try {
      result = await runAntumbra(['download', write.target, write.file], {
        name: label,
        progressLabel: label,
        timeoutMs: 0,
        onLine: progressHandler(label),
      })
    } catch (error) {
      const prefix = done.length ? `${done.join(' and ')} ${done.length === 1 ? 'was' : 'were'} written. ` : ''
      return fail(`${prefix}${error.message || error}`, { ended: true })
    }
    if (result.cancelled) {
      const message = done.length
        ? `${done.join(' and ')} ${done.length === 1 ? 'was' : 'were'} written. The ${write.kind} write was stopped by the user. The device may be in a mixed state.`
        : `The ${write.kind} write was stopped by the user.`
      endOperation('cancelled', message)
      logError(message)
      return false
    }
    if (result.code !== 0 || commandFailed(result)) {
      const prefix = done.length ? `${done.join(' and ')} ${done.length === 1 ? 'was' : 'were'} written. ` : ''
      return fail(`${prefix}The backend reported failure while writing '${write.target}'. ${lastLines(result)}`, { ended: true })
    }

    const verify = await verifyPartitionWrite(write.target, write.file, write.check.stat.size, hash)
    if (verify.status === 'cancelled') {
      const message = done.length
        ? `${done.join(' and ')} ${done.length === 1 ? 'was' : 'were'} written and verified. Read-back verification of ${write.target} was stopped.`
        : `Read-back verification of ${write.target} was stopped.`
      endOperation('cancelled', message)
      logError(message)
      return false
    }
    if (verify.status === 'mismatch') {
      const prefix = done.length ? `${done.join(' and ')} ${done.length === 1 ? 'was' : 'were'} written (read-back verified). ` : ''
      return fail(`${prefix}${write.target} read-back failed: ${verify.detail}`, { ended: true })
    }
    if (verify.status === 'verified') logOk(`${write.target} read-back verified · ${verify.detail}`)
    else logWarn(`${write.target}: ${verify.detail}`)
    done.push(write.target)
  }

  endOperation('completed', 'The boot/vbmeta stage is complete. The flash continues with fastbootd.')
  logOk('boot/vbmeta written through the flash pipeline.')
  return true
}

export async function flashGsi () {
  const firstPlan = planGsi()
  if (!(await planAllowed(firstPlan, () => planGsi()))) return false

  /* Optional stage 1 images. Validation runs up front so a rejected file
     stops the operation before the device is touched. */
  const picks = []
  if (state.gsi.boot) {
    picks.push({ kind: 'boot', file: state.gsi.boot, validator: window.ShelbyValidation.validateBootImage })
  }
  if (state.gsi.vbmeta) {
    picks.push({ kind: 'vbmeta', file: state.gsi.vbmeta, validator: window.ShelbyValidation.validateVbmetaImage })
  }
  for (const pick of picks) {
    try {
      pick.check = await validateBootFile(pick.file, pick.validator, pick.kind)
    } catch (error) {
      return fail(String(error.message || error))
    }
    state.gsi[`${pick.kind === 'boot' ? 'boot' : 'vbmeta'}Stat`] = pick.check.stat
    state.gsi[`${pick.kind === 'boot' ? 'boot' : 'vbmeta'}Validation`] = pick.check.validation
  }

  await refreshFastbootState()
  const plan = planGsi()
  if (!(await planAllowed(plan, () => planGsi()))) return false

  const stat = await api().stat(state.gsi.image)
  if (!stat.exists || stat.size === 0) return fail('The GSI image is missing or empty.')
  const systemSize = gsiSystemSize()
  if (systemSize > 0 && stat.size > systemSize) {
    return fail(`The GSI image is larger than system (${stat.size} > ${systemSize} bytes).`)
  }

  const head = await headOf(state.gsi.image)
  const validation = window.ShelbyValidation.validateGsiImage(head, state.gsi.image)
  state.gsi.imageValidation = validation
  state.gsi.imageStat = stat
  if (!validation.ok) return fail(validation.issue)

  const extraLines = picks.map((pick) =>
    `Stage 1 — write ${pick.kind} (${basename(pick.file)}, ${pick.check.validation.format}) through the flash pipeline`)
  if (picks.length && state.fastbootDevices.length) {
    extraLines.push('The device is in fastbootd. It reboots to Android first so the flash pipeline can reach it.')
  }

  const confirmed = await confirmDialog({
    title: picks.length ? 'Write boot/vbmeta, then flash GSI' : 'Flash GSI to system',
    message: picks.length
      ? 'The boot/vbmeta images are written through the flash pipeline first, then fastboot flash system overwrites the system partition. The bootloader must already be unlocked.'
      : 'fastboot flash system will overwrite the system partition. The bootloader must already be unlocked; this tool will not unlock it, resize partitions or wipe data.',
    details: [
      `Image: ${basename(state.gsi.image)} (${formatBytes(stat.size)})`,
      `Format: ${validation.format}`,
      `Target: system${systemSize ? ` (${formatBytes(systemSize)})` : ' (size not reported)'}`,
      `Bootloader: unlocked (reported by fastboot)`,
      ...extraLines,
      'A mismatched GSI can bootloop. The flash result is not read back; boot the device to confirm.',
    ].join('\n'),
    confirmText: picks.length ? 'Write and flash GSI' : 'Flash GSI',
    danger: true,
  })
  if (!confirmed) return false

  state.operation = { label: 'Flash GSI', started: Date.now() }
  setProgress('Flashing GSI', null, 'busy')
  bus.render()

  if (picks.length) {
    const written = await writeGsiExtras(picks)
    if (!written) {
      state.operation = null
      setProgress('GSI flash stopped', null, 'failed')
      bus.render()
      return false
    }
    if (!(await enterFastbootd({ fromDa: true }))) {
      state.operation = null
      setProgress('GSI flash stopped', null, 'failed')
      fail('fastbootd did not appear. boot/vbmeta are written; boot the phone with USB debugging enabled and start GSI Flash again.')
      bus.render()
      return false
    }
  }

  let result
  try {
    result = await runFastboot([...fastbootArgs(), 'flash', 'system', state.gsi.image], {
      name: 'Flash GSI',
      progressLabel: 'Flashing system',
      timeoutMs: 0,
      onLine: progressHandler('Flashing system'),
    })
  } catch (error) {
    finishFastbootOperation('Flash GSI', false, String(error.message || error))
    return false
  }

  if (result.cancelled) {
    state.operation = null
    setProgress('GSI flash stopped', null, 'failed')
    logWarn('The GSI flash was stopped by the user.')
    bus.render()
    return false
  }

  const text = result.lines.join('\n')
  const reportedFailure = /FAILED|error:|cannot|not allowed|invalid sparse|partition.*not found/i.test(text)
  const reportedFinish = /Finished|OKAY/i.test(text)
  if (result.code !== 0 || reportedFailure || !reportedFinish) {
    finishFastbootOperation('Flash GSI', false, lastLines(result, 5) || 'fastboot did not report a finished write.')
    return false
  }

  finishFastbootOperation('Flash GSI', true, 'fastboot reported Finished. The system image was not read back; boot the device to confirm the GSI works.')
  logOk('fastboot reported Finished for system.')
  if (state.options.autoReboot) await autoReboot('fastboot')
  return true
}

/* ------------------------------------------------------------------ */
/* Fastboot helpers and dispatch                                       */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Fastboot helpers and dispatch                                       */
/* ------------------------------------------------------------------ */

/* ADB reboot into fastbootd followed by the standard wait-for-fastboot
   engine. Returns true only when a fastboot device is present. */
async function adbRebootToFastbootd () {
  if (!state.adbDevices.length) {
    logWarn('No ADB device appeared, so the reboot into fastbootd cannot be requested.')
    return false
  }
  if (state.adbDevices.length > 1) {
    logWarn('Multiple ADB devices are connected. Leave only the target device connected.')
    return false
  }
  const serial = state.adbDevices[0].serial
  let result
  try {
    result = await runAdb(['-s', serial, 'reboot', 'fastboot'], {
      name: 'Reboot to fastbootd',
      progressLabel: 'Rebooting to fastbootd',
      timeoutMs: 60000,
    })
  } catch (error) {
    logWarn(`The reboot into fastbootd failed: ${error.message || error}`)
    return false
  }
  if (result.cancelled) {
    logWarn('Reboot request was stopped.')
    return false
  }
  if (result.code !== 0) {
    logWarn(lastLines(result) || 'adb could not reboot the device into fastbootd.')
    return false
  }

  logInfo('Reboot requested. Waiting for fastbootd to appear…')
  setProgress('Waiting for fastbootd', null, 'busy')
  return waitForDeviceConnection('fastboot', 'Reboot to fastbootd')
}

/* Puts a fastbootd device in front of the flasher. With fromDa=true (the GSI
   stage after boot/vbmeta writes) the still-connected DA device is rebooted
   to Android first, then handed over to ADB. */
export async function enterFastbootd ({ fromDa = false } = {}) {
  await refreshFastbootState({ silent: true })
  if (state.fastbootDevices.length) return true
  if (fromDa) {
    try {
      await runAntumbra(['reboot', 'normal'], {
        name: 'Reboot device',
        progressLabel: 'Rebooting',
        timeoutMs: 120000,
      })
    } catch (error) {
      logWarn(`The reboot request failed: ${error.message || error}`)
    }
    if (!(await waitForDeviceConnection('adb', 'switching to fastbootd'))) return false
  }
  return adbRebootToFastbootd()
}

export async function rebootToFastbootd () {
  if (!state.adbDevices.length) return fail('No ADB device is connected. Connect Android with USB debugging enabled first.')
  if (state.adbDevices.length > 1) return fail('Multiple ADB devices are connected. Leave only the target device connected.')
  const serial = state.adbDevices[0].serial
  const confirmed = await confirmDialog({
    title: 'Reboot to fastbootd',
    message: 'The Android device will reboot into fastbootd using adb. Save your work on the device first.',
    details: `ADB serial: ${serial}`,
    confirmText: 'Reboot',
    danger: false,
  })
  if (!confirmed) return false

  const found = await adbRebootToFastbootd()
  if (found) {
    setProgress('Fastbootd ready', 100, 'complete')
    logOk('Fastboot device detected.')
    toast('ok', 'Fastbootd ready', 'Recheck fastboot before flashing a GSI.')
  } else {
    setProgress('Fastbootd not detected', null, 'failed')
  }
  bus.render()
  return found
}

export async function refreshFastboot () {
  const present = await refreshFastbootState()
  if (present) {
    const unlocked = state.fastboot?.fields?.unlocked || 'N/A'
    toast('ok', 'Fastboot device detected', `Bootloader unlocked: ${unlocked}.`)
  }
  return present
}

export async function flashCurrent () {
  const tab = effectiveTab()
  switch (tab) {
    case 'flashtool': return flashFirmware()
    case 'ubl': return ublReflash()
    case 'root': return rootOperation()
    case 'gsi': return flashGsi()
    default: {
      const label = TAB_LABELS[tab] || tab
      return fail(`${label} has no FLASH operation. Use the dedicated buttons in its workspace.`)
    }
  }
}

export function operationContext () {
  return {
    connected: isConnected(),
    busy: isBusy(),
    tab: state.tab,
    selection: Array.from(state.selection),
    plan: {
      read: planRead(),
      erase: planErase(),
      write: planWrite(),
      firmware: planFirmware(),
      frp: planNamedErase(['frp'], 'an FRP reset'),
      factory: planNamedErase(['userdata', 'frp'], 'a factory reset'),
      root: planRoot(),
      gsi: planGsi(),
    },
  }
}

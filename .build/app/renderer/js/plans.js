'use strict'

/* Pure readiness rules. Every button in the UI asks this module whether it can
   run and, when it cannot, gets a precise reason that is shown to the user. No
   rule here fabricates a device result. */

import { state, TAB_LABELS, effectiveTab } from './state.js'
import { firmwareEntries } from './scatter.js'

const CONNECTED = 'CONNECTED'

export function isConnected () {
  return state.connection === CONNECTED
}

export function isBusy () {
  return state.busy === true
}

export function selectedEntries () {
  if (!state.gpt.entries.length || !state.selection.size) return []
  return state.gpt.entries.filter((entry) => state.selection.has(entry.name))
}

export function selectedProtected () {
  const validation = window.ShelbyValidation
  if (!validation) return []
  return selectedEntries().filter((entry) => validation.isProtectedPartition(entry.name).protected)
}

export function isDataPartition (name) {
  return /^userdata$/i.test(String(name || '').replace(/_[ab]$/i, ''))
}

/* Everything sits in the table; exclusion is a write-plan concept only, and
   Download only stays the one conservative mode: no preloader, no userdata.
   Firmware upgrade / Format + Download write the whole firmware (SP Flash
   Tool semantics): preloader regions included, userdata image included in
   upgrade (format erases it after the write instead). */
export function isFirmwareExcluded (entry, mode = (state.flash && state.flash.mode) || 'download') {
  if (!entry) return true
  if (!entry.download) return true
  if (entry.isPreloader) return mode === 'download'
  if (isDataPartition(entry.name)) return mode !== 'upgrade'
  return false
}

export function firmwarePlanEntries (mode = (state.flash && state.flash.mode) || 'download') {
  const base = firmwareEntries().filter((entry) => !isFirmwareExcluded(entry, mode))
  /* An explicit tick in the partition table narrows the write plan to those
     partitions; unticked tables flash every valid firmware image. */
  if (state.flashPick && state.flashPick.size) {
    const picked = base.filter((entry) => state.flashPick.has(entry.name))
    if (picked.length) return picked
  }
  return base
}

export function entryReady (entry) {
  return Boolean(entry && entry.download && entry.file && entry.exists &&
    Number(entry.fileSize) > 0 && Number(entry.size) > 0 && Number(entry.fileSize) <= Number(entry.size))
}

export function firmwareInvalid (mode = (state.flash && state.flash.mode) || 'download') {
  return firmwarePlanEntries(mode).filter((entry) => !entryReady(entry))
}

export function firmwareReady (mode = (state.flash && state.flash.mode) || 'download') {
  return firmwarePlanEntries(mode).filter(entryReady)
}

export const FLASH_MODES = [
  { id: 'download', label: 'Download only', hint: 'Flash every valid firmware image once. Preloader and userdata images stay excluded.' },
  { id: 'upgrade', label: 'Firmware upgrade', hint: 'Whole-firmware upgrade (TMT Pro style): preloader, userdata and every valid image write from the scatter.' },
  { id: 'format', label: 'Format + Download', hint: 'Whole firmware including preloader, then erase userdata (and cache when present) through the backend DA.' },
]

export function flashMode () {
  return (state.flash && state.flash.mode) || 'download'
}

function basePlan () {
  return { ok: false, reason: '', warnings: [], notes: [] }
}

function busyPlan (action) {
  const plan = basePlan()
  plan.reason = `Another operation is running. Wait for it to finish or press STOP before starting ${action}.`
  return plan
}

function connectedPlan (action) {
  const plan = basePlan()
  plan.waitFor = 'mtk'
  plan.waitLabel = action
  plan.reason = `${action} waits for a verified connection. Connect the MediaTek device — the DA handshake starts automatically when the port appears.`
  return plan
}

function gptReason (action) {
  return `${action} needs the device partition table. Use READ GPT first so names and sizes are verified.`
}

export function planReadGpt () {
  const plan = basePlan()
  if (isBusy()) return busyPlan('a GPT read')
  if (!isConnected()) return connectedPlan('Reading the GPT')
  if (state.gpt.loading) {
    plan.reason = 'The GPT is already being read.'
    return plan
  }
  plan.ok = true
  plan.notes.push('Reads the real GPT partition from the device; no partition table is invented.')
  return plan
}

export function planRead () {
  const plan = basePlan()
  if (isBusy()) return busyPlan('a partition backup')
  if (!isConnected()) return connectedPlan('Reading partitions')
  if (!state.gpt.entries.length) {
    plan.reason = gptReason('Reading partitions')
    return plan
  }
  if (!state.selection.size) {
    plan.reason = 'Select at least one partition in the partition table first.'
    return plan
  }
  plan.ok = true
  plan.notes.push(`${state.selection.size} selected partition${state.selection.size === 1 ? '' : 's'} will be read one at a time and checked for output files.`)
  if (selectedProtected().length) plan.notes.push('Protected partitions are read safely like any other; writes and erases to them still show a confirmation that names them.')
  return plan
}

export function planErase () {
  const plan = basePlan()
  if (isBusy()) return busyPlan('an erase')
  if (!isConnected()) return connectedPlan('Erasing partitions')
  if (!state.gpt.entries.length) {
    plan.reason = gptReason('Erasing partitions')
    return plan
  }
  if (!state.selection.size) {
    plan.reason = 'Select at least one partition in the partition table first.'
    return plan
  }
  if (state.selection.size > 24) {
    plan.reason = `Too many partitions are selected (${state.selection.size}). Erase at most 24 partitions per operation.`
    return plan
  }
  const blocked = selectedProtected()
  plan.ok = true
  plan.notes.push(`${state.selection.size} partition${state.selection.size === 1 ? '' : 's'} will be erased after a fresh GPT read and confirmation.`)
  if (blocked.length) {
    plan.warnings.push(`Protected partitions are selected (${blocked.map((entry) => entry.name).slice(0, 4).join(', ')}${blocked.length > 4 ? ', …' : ''}). They erase only after the danger confirmation names them again.`)
  }
  return plan
}

export function planWrite () {
  const plan = basePlan()
  if (isBusy()) return busyPlan('a write')
  if (!isConnected()) return connectedPlan('Writing an image')
  if (!state.gpt.entries.length) {
    plan.reason = gptReason('Writing an image')
    return plan
  }
  if (state.selection.size !== 1) {
    plan.reason = 'Select exactly one target partition in the partition table.'
    return plan
  }
  const [entry] = selectedEntries()
  const protection = window.ShelbyValidation.isProtectedPartition(entry.name)
  if (protection.protected) {
    plan.ok = true
    plan.warnings.push(`${entry.name} is marked protected (${protection.reason}). It will be written only after the danger confirmation names it.`)
  }
  plan.notes.push(`WRITE asks for an image, checks its size against ${entry.name}, re-reads the GPT and then writes.`)
  return plan
}

/* FLASH on the Main Unlock (UBL) page: re-write the images that ship with the
   loaded scatter into every ticked partition. */
export function planUblReflash () {
  const plan = basePlan()
  if (isBusy()) return busyPlan('a partition reflash')
  if (!isConnected()) return connectedPlan('A partition reflash')
  if (!state.gpt.entries.length) {
    plan.reason = gptReason('A partition reflash')
    return plan
  }
  const entries = selectedEntries()
  if (!entries.length) {
    plan.reason = 'Tick the partitions to reflash in the partition table first.'
    return plan
  }
  const blocked = selectedProtected()
  if (!state.scatter) {
    plan.reason = 'Reflash uses the images of the loaded scatter. Select the firmware scatter (.txt or .xml) in the right panel first.'
    return plan
  }
  const byName = new Map(state.scatter.entries.map((entry) => [entry.name, entry]))
  const missing = []
  for (const entry of entries) {
    const image = byName.get(entry.name)
    if (!image || !image.exists || !Number(image.fileSize)) missing.push(entry.name)
  }
  if (missing.length) {
    plan.reason = `No valid image for ${missing.join(', ')} in the loaded scatter. Check the scatter folder before reflashing.`
    return plan
  }
  plan.notes.push(`${entries.length} partition${entries.length === 1 ? '' : 's'} will be re-written with the images from the loaded scatter, verified by read-back.`)
  if (blocked.length) {
    plan.warnings.push(`Protected partitions are selected (${blocked.map((entry) => entry.name).slice(0, 4).join(', ')}${blocked.length > 4 ? ', …' : ''}). They re-flash only after the danger confirmation names them.`)
  }
  plan.ok = true
  return plan
}

export function planFirmware (mode = flashMode()) {
  const plan = basePlan()
  plan.flashMode = mode
  if (isBusy()) return busyPlan('a firmware flash')
  if (!isConnected()) return connectedPlan('Flashing firmware')
  if (!state.scatter) {
    plan.reason = 'Load a MediaTek scatter file and place its images in the same folder.'
    return plan
  }
  if (!firmwarePlanEntries(mode).length) {
    const label = (FLASH_MODES.find((item) => item.id === mode) || {}).label || mode
    plan.reason = `No downloadable valid image belongs to the ${label} write plan. Check the firmware folder next to the scatter, or switch flash mode.`
    return plan
  }
  const invalid = firmwareInvalid(mode)
  if (invalid.length) {
    plan.reason = `${invalid.length} firmware image${invalid.length === 1 ? ' is' : 's are'} missing, empty or larger than the partition. Fix the firmware folder before flashing.`
    return plan
  }
  const excluded = firmwareEntries().filter((entry) => isFirmwareExcluded(entry, mode))
  const preloader = excluded.filter((entry) => entry.isPreloader)
  const data = excluded.filter((entry) => !entry.isPreloader && isDataPartition(entry.name))
  if (preloader.length) {
    plan.notes.push(`Preloader skipped in Download only (${preloader.length} entr${preloader.length === 1 ? 'y' : 'ies'}). Firmware upgrade / Format + Download write the whole firmware including it.`)
  }
  if (data.length) {
    if (mode === 'upgrade') {
      plan.notes.push('Firmware upgrade includes the userdata image whenever the scatter lists one.')
    } else {
      plan.notes.push(`Userdata excluded from the write plan (${data.length} entr${data.length === 1 ? 'y' : 'ies'}). This tool does not erase userdata automatically.`)
    }
  }
  if (mode === 'format') {
    plan.notes.push('Format + Download: after the write finishes, userdata — and cache when the device lists it — is erased through the backend DA.')
    plan.warnings.push('Format + Download erases userdata. All apps, settings and files on the device are lost. There is no undo.')
  }
  plan.notes.push(`${firmwareReady(mode).length} partition${firmwareReady(mode).length === 1 ? '' : 's'} will be flashed with the vendor scatter after a fresh GPT check.`)
  if (state.flashPick && state.flashPick.size && firmwarePlanEntries(mode).length !== firmwareEntries().filter((entry) => !isFirmwareExcluded(entry, mode)).length) {
    plan.notes.push('FLASH follows the partitions ticked in the partition table.')
  }
  plan.ok = true
  return plan
}

export function planNamedErase (names = [], action = 'an erase') {
  const plan = basePlan()
  if (isBusy()) return busyPlan(action)
  if (!isConnected()) return connectedPlan(action)
  if (!state.gpt.entries.length) {
    plan.reason = gptReason(action)
    return plan
  }
  const known = []
  const missing = []
  for (const name of names) {
    if (gptEntry(name)) known.push(name)
    else missing.push(name)
  }
  if (!known.length) {
    plan.reason = `The device GPT does not list any of the target partitions (${names.join(', ')}).`
    return plan
  }
  plan.ok = true
  if (missing.length) plan.notes.push(`${missing.join(', ')} not present on this device and will be skipped.`)
  plan.notes.push(`${known.length} partition${known.length === 1 ? '' : 's'} (${known.join(', ')}) will be erased after a fresh GPT re-read and confirmation.`)
  return plan
}

export function planSlotSwitch (slot) {
  const plan = basePlan()
  if (isBusy()) return busyPlan(`a switch to slot ${String(slot || '').toUpperCase()}`)
  if (!(state.adbDevices || []).some((device) => device.state === 'device')) {
    plan.waitFor = 'adb'
    plan.waitLabel = `a switch to slot ${String(slot || '').toUpperCase()}`
    plan.reason = 'Switching the active slot waits for an authorized ADB device. Enable USB debugging and connect the phone.'
    return plan
  }
  plan.ok = true
  plan.notes.push('Bootloader → fastboot --set-active → reboot. Any unsaved work on the phone is kept, but the reboot reboots into the other slot data if the device dual-boots.')
  return plan
}

export function planBootloader (mode = 'unlock') {
  const plan = basePlan()
  if (isBusy()) return busyPlan(`a bootloader ${mode}`)
  if (!(state.adbDevices || []).some((device) => device.state === 'device')) {
    plan.waitFor = 'adb'
    plan.waitLabel = `a bootloader ${mode}`
    plan.reason = 'Unlocking or relocking waits for an authorized ADB device. Enable USB debugging and connect the phone.'
    return plan
  }
  plan.ok = true
  if (mode === 'unlock') {
    plan.warnings.push('Unlocking wipes userdata. Confirm the on-device prompt when the phone asks for it; the tool cannot confirm it for you.')
  } else {
    plan.notes.push('Relocking keeps userdata but only succeeds if the device is currently unlocked.')
  }
  return plan
}

export function planNv (kind = 'backup') {
  const plan = basePlan()
  if (isBusy()) return busyPlan(`an NV ${kind}`)
  if (!isConnected()) return connectedPlan(`an NV ${kind}`)
  if (!state.gpt.entries.length) {
    plan.reason = gptReason(`an NV ${kind}`)
    return plan
  }
  const present = ['nvcfg', 'nvdata', 'nvram'].filter((name) => gptEntry(name))
  if (!present.length) {
    plan.reason = 'The device GPT has no nvcfg, nvdata or nvram partition, so there is nothing to work with.'
    return plan
  }
  if (kind === 'restore') {
    plan.notes.push('You will be asked for the folder that contains the NV backup images (nvcfg.img, nvdata.img, nvram.img).')
  }
  plan.ok = true
  plan.notes.push(`${present.join(', ')} present and will be part of the NV ${kind}.`)
  return plan
}

export function planMeta (kind = 'brom') {
  const plan = basePlan()
  if (isBusy()) return busyPlan('a META reboot')
  if (kind === 'adb' && !(state.adbDevices || []).some((device) => device.state === 'device')) {
    plan.waitFor = 'adb'
    plan.waitLabel = 'a META reboot'
    plan.reason = 'ADB to META waits for a connected Android device with USB debugging enabled.'
    return plan
  }
  plan.ok = true
  if (kind === 'adb') {
    plan.notes.push('adb reboot meta will be sent. Support is vendor-dependent; the tool never claims META was entered.')
  } else {
    plan.notes.push('The backend sends its reboot meta command when a MediaTek BROM or preloader port is visible.')
  }
  return plan
}

export function planSeccfg (mode = 'unlock') {
  const action = mode === 'lock' ? 'seccfg lock' : 'AntiCrack removal (seccfg unlock)'
  const plan = basePlan()
  if (isBusy()) return busyPlan(`an ${action}`)
  if (!isConnected()) return connectedPlan(action)
  plan.ok = true
  if (mode === 'lock') {
    plan.warnings.push('Relocking seccfg restores the vendor protection state. Succeeds only from the state the device is in.')
  } else {
    plan.warnings.push('The backend unlocks the seccfg partition through its DA extensions. This works only when the exploit path is available (V3/SBT security or an unfused device) — the tool reports exactly what the backend prints.')
    plan.notes.push('On success the bootloader reports the vendor protection as removed; a factory reset afterwards is recommended before reflashing.')
  }
  return plan
}

export function planDaSlot (slot) {
  const target = String(slot).toLowerCase() === 'b' ? 'b' : 'a'
  const plan = basePlan()
  if (isBusy()) return busyPlan(`a DA switch to slot ${String(target).toUpperCase()}`)
  if (!isConnected()) return connectedPlan(`a DA switch to slot ${String(target).toUpperCase()}`)
  plan.ok = true
  plan.notes.push(`set-active-slot ${target} edits the device boot-control partition through the backend DA. No ADB or fastboot reboot is needed; the phone boots into slot ${target.toUpperCase()} on the next restart.`)
  return plan
}

export function planFastboot (kind = 'this fastboot action') {
  const plan = basePlan()
  if (isBusy()) return busyPlan(`a fastboot ${kind}`)
  if (!state.fastbootDevices.length) {
    plan.waitFor = 'fastboot'
    plan.waitLabel = `a fastboot ${kind}`
    plan.reason = `${kind} waits for a device in fastboot (bootloader) mode. The ADB Tools page can reboot it there.`
    return plan
  }
  plan.ok = true
  return plan
}

export function isAbDevice () {
  const entries = state.gpt.entries.map((entry) => entry.name)
  if (entries.includes('boot_a') || entries.includes('boot_b')) return true
  const ab = state.android?.fields?.abUpdate
  if (ab === 'true') return true
  if (ab === 'false') return false
  const slot = state.root.detectedSlot || state.device.slot
  if (slot === 'A' || slot === 'B') return true
  return null
}

export function resolveRootSlot () {
  if (state.root.slot === 'a' || state.root.slot === 'b') {
    return { slot: state.root.slot.toUpperCase(), explicit: true, detected: false }
  }
  const detected = state.root.detectedSlot || state.device.slot
  if (detected === 'A' || detected === 'B') return { slot: detected, explicit: false, detected: true }
  return { slot: '', explicit: false, detected: false }
}

export function rootTargets () {
  const ab = isAbDevice()
  const resolved = resolveRootSlot()
  const slot = resolved.slot
  let boot = ''
  let vbmeta = ''
  if (ab === false) {
    boot = 'boot'
    vbmeta = 'vbmeta'
  } else if (ab === true) {
    if (slot) {
      boot = `boot_${slot.toLowerCase()}`
      vbmeta = `vbmeta_${slot.toLowerCase()}`
    } else {
      boot = 'boot_a/boot_b'
      vbmeta = 'vbmeta_a/vbmeta_b'
    }
  } else if (slot) {
    boot = `boot_${slot.toLowerCase()}`
    vbmeta = `vbmeta_${slot.toLowerCase()}`
  }
  return { ab, slot, boot, vbmeta }
}

function gptEntry (name) {
  if (!name) return null
  return state.gpt.entries.find((entry) => entry.name.toLowerCase() === String(name).toLowerCase()) || null
}

export function planRoot () {
  const plan = basePlan()
  if (isBusy()) return busyPlan('a boot image write')
  if (!isConnected()) return connectedPlan('Writing a boot image')
  if (!state.root.boot) {
    plan.reason = 'Select a patched boot image for root, or a stock boot image for unroot.'
    return plan
  }
  if (!state.root.bootValidation || state.root.bootValidation.ok !== true) {
    plan.reason = state.root.bootValidation?.issue || 'The selected boot image has not passed validation yet.'
    return plan
  }
  if (!state.root.bootStat || !state.root.bootStat.exists || !state.root.bootStat.size) {
    plan.reason = 'The selected boot image is missing or empty.'
    return plan
  }
  if (state.root.vbmeta && (!state.root.vbmetaValidation || state.root.vbmetaValidation.ok !== true)) {
    plan.reason = state.root.vbmetaValidation?.issue || 'The optional vbmeta image has not passed validation.'
    return plan
  }
  const targets = rootTargets()
  if (targets.ab === false && state.root.slot !== 'auto') {
    plan.reason = 'This device does not report A/B slots. Use the Auto slot setting.'
    return plan
  }
  if (targets.ab === true && !targets.slot) {
    plan.reason = 'This device uses A/B slots but the active slot could not be resolved. Choose Slot A or Slot B explicitly.'
    return plan
  }
  if (state.gpt.entries.length) {
    if (targets.slot) {
      if (!gptEntry(targets.boot)) {
        plan.reason = `The GPT has no ${targets.boot} partition. Check the device model and active slot.`
        return plan
      }
      if (state.root.vbmeta && !gptEntry(targets.vbmeta)) {
        plan.reason = `The GPT has no ${targets.vbmeta} partition for the optional vbmeta image.`
        return plan
      }
    } else if (targets.ab === true) {
      const hasBoot = gptEntry('boot_a') || gptEntry('boot_b') || gptEntry('boot')
      if (!hasBoot) {
        plan.reason = 'The GPT contains no boot partition for this device.'
        return plan
      }
    }
    const bootEntry = gptEntry(targets.boot.split('/')[0])
    if (bootEntry && state.root.bootStat.size > bootEntry.size) {
      plan.reason = `The boot image is larger than ${bootEntry.name} (${state.root.bootStat.size} > ${bootEntry.size} bytes).`
      return plan
    }
    const vbmetaEntry = gptEntry((targets.vbmeta || '').split('/')[0])
    if (state.root.vbmeta && vbmetaEntry && state.root.vbmetaStat && state.root.vbmetaStat.size > vbmetaEntry.size) {
      plan.reason = `The vbmeta image is larger than ${vbmetaEntry.name}.`
      return plan
    }
  }
  if (state.root.mode === 'unroot') {
    plan.warnings.push('Unroot only installs the image you select. It must be the stock boot image for this exact build; the tool cannot verify that it is stock.')
  } else {
    plan.warnings.push('Root writes the patched boot image you select. It does not unlock the bootloader and it cannot guarantee the image is compatible with this build.')
  }
  if (state.root.vbmeta) {
    plan.warnings.push('Writing vbmeta can disable Android verified boot or leave the device unbootable if the image does not match. This is an advanced step.')
  }
  if (!state.gpt.entries.length) {
    plan.notes.push('READ GPT is performed automatically before writing so the target partition and its size are verified.')
  }
  plan.ok = true
  return plan
}

export function unlockState () {
  const label = state.android?.fields?.bootloader
  if (/^unlocked$/i.test(label)) return true
  if (/^locked$/i.test(label)) return false
  const value = state.fastboot?.fields?.unlocked
  if (/^yes$/i.test(value)) return true
  if (/^no$/i.test(value)) return false
  return null
}

export function fastbootPresent () {
  return state.fastbootDevices.length > 0 || state.fastboot?.ok === true
}

export function gsiSystemSize () {
  const fromFastboot = Number(state.fastboot?.fields?.systemSize) || 0
  if (fromFastboot > 0) return fromFastboot
  const entry = state.gpt.entries.find((item) => /^system(_[ab])?$/i.test(item.name))
  return entry ? Number(entry.size) || 0 : 0
}

export function planGsi () {
  const plan = basePlan()
  if (isBusy()) return busyPlan('a GSI flash')
  if (state.gsi.method === 'empty') {
    plan.reason = 'The Empty Partition method is unavailable: free space and logical-partition resize safety cannot be verified with this backend.'
    return plan
  }
  if (!state.gsi.image) {
    plan.reason = 'Select a raw GSI image (ext4, EROFS or Android sparse).'
    return plan
  }
  if (!state.gsi.imageValidation || state.gsi.imageValidation.ok !== true) {
    plan.reason = state.gsi.imageValidation?.issue || 'The selected GSI image has not passed validation.'
    return plan
  }
  if (!state.gsi.imageStat || !state.gsi.imageStat.exists || !state.gsi.imageStat.size) {
    plan.reason = 'The selected GSI image is missing or empty.'
    return plan
  }
  for (const [kind, file] of [['boot', state.gsi.boot], ['vbmeta', state.gsi.vbmeta]]) {
    if (!file) continue
    const check = kind === 'boot' ? state.gsi.bootValidation : state.gsi.vbmetaValidation
    if (!check || check.ok !== true) {
      plan.reason = check?.issue || `The selected ${kind} image has not passed validation.`
      return plan
    }
  }
  const extras = Boolean(state.gsi.boot || state.gsi.vbmeta)
  if (!fastbootPresent()) {
    /* With boot/vbmeta selected the tool writes them through the flash
       pipeline first and then boots the device into fastbootd itself, so
       waiting for an ADB connection is enough here. */
    if (extras && isConnected()) return plan
    if (extras) {
      plan.waitFor = 'adb'
      plan.waitLabel = 'a GSI flash'
      plan.reason = 'No fastbootd device is connected. The action waits for the phone over ADB (USB debugging), writes boot/vbmeta through the flash pipeline, and then boots into fastbootd automatically.'
      return plan
    }
    const adb = state.adbDevices.length > 0
    plan.waitFor = 'fastboot'
    plan.waitLabel = 'a GSI flash'
    plan.reason = adb
      ? 'No fastbootd device is connected. The action waits for one — use Reboot to fastbootd on the phone, then the flash continues.'
      : 'No fastbootd device is connected. The action waits for one — boot the device into fastbootd and it continues automatically.'
    return plan
  }
  const unlocked = unlockState()
  if (unlocked === false) {
    plan.reason = 'The bootloader reports LOCKED. This tool does not unlock bootloaders; unlock it with the vendor method first.'
    return plan
  }
  if (unlocked === null) {
    plan.reason = 'The bootloader unlock state could not be verified. Run Recheck fastboot; GSI flashing is blocked until it reports unlocked.'
    return plan
  }
  const systemSize = gsiSystemSize()
  if (systemSize > 0 && state.gsi.imageStat.size > systemSize) {
    plan.reason = `The GSI image is larger than the target system partition (${state.gsi.imageStat.size} > ${systemSize} bytes).`
    return plan
  }
  plan.warnings.push('Use a GSI built for this device architecture and partition layout. A mismatched GSI can bootloop; data may need to be wiped separately by you.')
  plan.notes.push('The Normal method flashes system in fastbootd. The backend must report OKAY/Finished to count as written.')
  if (state.gsi.boot || state.gsi.vbmeta) {
    plan.notes.push('Selected boot/vbmeta images are written through the flash pipeline before the system image.')
  }
  plan.ok = true
  return plan
}

export function planFlash () {
  switch (effectiveTab()) {
    case 'flashtool': return planFirmware()
    case 'ubl': return planUblReflash()
    case 'root': return planRoot()
    case 'gsi': return planGsi()
    default: {
      const plan = basePlan()
      const label = TAB_LABELS[effectiveTab()] || effectiveTab()
      plan.reason = `${label} has no FLASH operation. Use the dedicated buttons in its workspace.`
      return plan
    }
  }
}

export function planFor (action) {
  switch (action) {
    case 'read': return planRead()
    case 'erase': return planErase()
    case 'write': return planWrite()
    case 'boot-info': {
      const plan = planReadGpt()
      plan.notes = plan.notes || []
      plan.notes.push('Boot Info reads the partition table, storage layout and active slot.')
      return plan
    }
    case 'flash': return planFlash()
    default: return { ok: true, reason: '', warnings: [], notes: [] }
  }
}

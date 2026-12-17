'use strict'

const fs = require('fs')
const path = require('path')
const { execP } = require('./probe')

function firstDevice (devices, states) {
  return (devices || []).find((device) => states.includes(device.state)) || null
}

function parseGetprop (stdout) {
  const props = {}
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const match = line.match(/^\[([^\]]+)\]:\s*\[(.*)\]\s*$/)
    if (match) props[match[1]] = match[2]
  }
  return props
}

function parseDf (stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  for (let index = lines.length - 1; index >= 0; index--) {
    const parts = lines[index].split(/\s+/)
    if (parts.length < 4) continue
    if (!/\/data$/.test(parts[parts.length - 1])) continue
    const blocks = Number(parts[1])
    if (Number.isFinite(blocks) && blocks > 0) return blocks * 1024
  }
  return 0
}

function bootloaderLabel (value) {
  if (value === '1') return 'Locked'
  if (value === '0') return 'Unlocked'
  return 'N/A'
}

const ADB_REBOOT_TARGETS = new Set(['system', 'recovery', 'bootloader', 'fastbootd', 'meta'])
const FASTBOOT_REBOOT_TARGETS = {
  system: ['reboot'],
  bootloader: ['reboot', 'bootloader'],
  fastbootd: ['reboot', 'fastboot'],
  recovery: ['reboot', 'recovery'],
}

function validPackageName (value) {
  return /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(String(value || ''))
}

function parsePackages (stdout) {
  return String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('package:'))
    .map((line) => line.slice('package:'.length).trim())
    .filter(validPackageName)
    .sort((left, right) => left.localeCompare(right))
}

function validRemotePath (value) {
  const text = String(value || '').trim()
  if (!text || text.includes('\0') || text.includes('..')) return false
  return /^\/(?:sdcard|storage\/emulated\/0|data\/local\/tmp)\/[^\0]+$/.test(text)
}

function cleanAdbOutput (result) {
  const text = `${result.stdout || ''}\n${result.stderr || ''}`.trim()
  return text.slice(-4000)
}

function adbFailure (result, fallback) {
  const text = cleanAdbOutput(result)
  if (text) return text
  if (result.error) return `${fallback} (exit code ${result.code == null ? 1 : result.code}).`
  return fallback
}

class AndroidBridge {
  constructor (binDir) {
    this.binDir = binDir
  }

  async androidInfo () {
    const adb = path.join(this.binDir, 'adb.exe')
    if (!fs.existsSync(adb)) return { ok: false, error: 'adb.exe is missing from the tools folder.', fields: {}, props: {} }

    const devices = await this.adbDevices(adb)
    const device = firstDevice(devices, ['device'])
    if (!device) {
      const pending = firstDevice(devices, ['unauthorized', 'offline', 'recovery', 'sideload'])
      return {
        ok: false,
        error: pending ? `ADB device ${pending.serial} is ${pending.state}.` : 'No ADB device is connected.',
        fields: {},
        props: {},
      }
    }

    const [propsResult, dfResult] = await Promise.all([
      execP(adb, ['-s', device.serial, 'shell', 'getprop'], { timeout: 12000 }),
      execP(adb, ['-s', device.serial, 'shell', 'df', '-k', '/data'], { timeout: 12000 }),
    ])
    if (propsResult.error && !propsResult.stdout.trim()) {
      return { ok: false, serial: device.serial, error: propsResult.stderr.trim() || propsResult.error.message, fields: {}, props: {} }
    }
    const props = parseGetprop(propsResult.stdout)
    const storageBytes = parseDf(dfResult.stdout)
    const fields = {
      manufacturer: props['ro.product.manufacturer'] || props['ro.product.vendor.manufacturer'] || 'N/A',
      brand: props['ro.product.brand'] || props['ro.product.vendor.brand'] || 'N/A',
      model: props['ro.product.model'] || props['ro.product.vendor.model'] || 'N/A',
      device: props['ro.product.device'] || props['ro.product.vendor.device'] || 'N/A',
      product: props['ro.product.name'] || 'N/A',
      soc: props['ro.soc.model'] || props['ro.board.platform'] || props['ro.hardware.chipname'] || props['ro.mediatek.platform'] || 'N/A',
      platform: props['ro.board.platform'] || props['ro.mediatek.platform'] || props['ro.hardware.chipname'] || 'N/A',
      hardware: props['ro.boot.hardware'] || props['ro.hardware'] || 'N/A',
      android: props['ro.build.version.release'] || 'N/A',
      build: props['ro.build.display.id'] || props['ro.build.id'] || 'N/A',
      securityPatch: props['ro.build.version.security_patch'] || 'N/A',
      bootloader: bootloaderLabel(props['ro.boot.flash.locked']),
      verifiedBoot: props['ro.boot.verifiedbootstate'] || 'N/A',
      slot: props['ro.boot.slot_suffix'] || props['ro.boot.slot'] || 'N/A',
      abi: props['ro.product.cpu.abi'] || 'N/A',
      abUpdate: props['ro.build.ab_update'] || 'N/A',
      dynamicPartitions: props['ro.boot.dynamic_partitions'] || 'N/A',
      storageBytes,
      serial: device.serial,
    }
    return { ok: true, serial: device.serial, fields, props, error: '' }
  }

  async adbDevices (adbPath) {
    const adb = adbPath || path.join(this.binDir, 'adb.exe')
    if (!fs.existsSync(adb)) return []
    const result = await execP(adb, ['devices'], { timeout: 8000 })
    if (result.error && !result.stdout.trim()) return []
    return result.stdout.split(/\r?\n/).slice(1).map((line) => line.trim()).filter(Boolean)
      .map((line) => {
        const [serial, state] = line.split(/\s+/)
        return { serial, state }
      })
      .filter((device) => device.serial)
  }

  async adbTarget () {
    const adb = path.join(this.binDir, 'adb.exe')
    if (!fs.existsSync(adb)) return { error: 'adb.exe is missing from the tools folder.' }
    const devices = await this.adbDevices(adb)
    const device = firstDevice(devices, ['device'])
    if (!device) {
      const pending = firstDevice(devices, ['unauthorized', 'offline', 'recovery', 'sideload'])
      return {
        error: pending
          ? `ADB device ${pending.serial} is ${pending.state}. Unlock the phone and accept the USB debugging prompt.`
          : 'No ADB device is connected. Enable USB debugging and authorize this computer.',
      }
    }
    return { adb, serial: device.serial }
  }

  async adbPackages () {
    const target = await this.adbTarget()
    if (target.error) return { ok: false, error: target.error, serial: '', packages: [] }
    const result = await execP(target.adb, ['-s', target.serial, 'shell', 'pm', 'list', 'packages', '-3'], { timeout: 25000 })
    if (result.error && !result.stdout.trim()) {
      return { ok: false, serial: target.serial, error: adbFailure(result, 'Could not list packages.'), packages: [] }
    }
    return { ok: true, serial: target.serial, packages: parsePackages(result.stdout), error: '' }
  }

  async adbInstall (file) {
    const local = String(file || '')
    if (!/\.apk$/i.test(local)) return { ok: false, error: 'Choose an Android .apk file.' }
    let stat
    try {
      stat = fs.statSync(local)
    } catch {
      return { ok: false, error: 'The selected APK is missing or cannot be read.' }
    }
    if (!stat.isFile() || stat.size === 0) return { ok: false, error: 'The selected APK is empty.' }
    const target = await this.adbTarget()
    if (target.error) return { ok: false, error: target.error }
    const result = await execP(target.adb, ['-s', target.serial, 'install', '-r', local], {
      timeout: 240000,
      maxBuffer: 8 * 1024 * 1024,
    })
    const output = cleanAdbOutput(result)
    const ok = result.code === 0 && /Success/i.test(output) && !/^Failure\b/im.test(output)
    return { ok, serial: target.serial, output, error: ok ? '' : output || 'adb install failed.' }
  }

  async adbUninstall (packageName) {
    const name = String(packageName || '').trim()
    if (!validPackageName(name)) return { ok: false, error: 'Select a valid third-party package first.' }
    const target = await this.adbTarget()
    if (target.error) return { ok: false, error: target.error }
    const listed = await this.adbPackages()
    if (!listed.ok) return { ok: false, error: listed.error }
    if (!listed.packages.includes(name)) {
      return { ok: false, error: 'That package is not a third-party app reported by this device. System apps are not removable here.' }
    }
    const result = await execP(target.adb, ['-s', target.serial, 'uninstall', '--user', '0', name], { timeout: 60000 })
    const output = cleanAdbOutput(result)
    const ok = result.code === 0 && /Success/i.test(output) && !/^Failure\b/im.test(output)
    return { ok, serial: target.serial, package: name, output, error: ok ? '' : output || 'adb uninstall failed.' }
  }

  async adbReboot (target) {
    const reason = String(target || '').trim().toLowerCase()
    if (!ADB_REBOOT_TARGETS.has(reason)) return { ok: false, error: 'Unsupported reboot target.' }
    const device = await this.adbTarget()
    if (device.error) return { ok: false, error: device.error }
    const args = ['-s', device.serial, 'reboot']
    if (reason !== 'system') args.push(reason)
    const result = await execP(device.adb, args, { timeout: 12000 })
    const output = cleanAdbOutput(result)
    const ok = result.code === 0
    return {
      ok,
      serial: device.serial,
      requested: reason,
      output,
      error: ok ? '' : (output || 'adb reboot was refused by the device.'),
    }
  }

  async adbLogcat (lines) {
    const count = Math.max(100, Math.min(5000, Number(lines) || 2000))
    const target = await this.adbTarget()
    if (target.error) return { ok: false, error: target.error, text: '', lines: 0 }
    const result = await execP(target.adb, ['-s', target.serial, 'logcat', '-d', '-t', String(count)], {
      timeout: 45000,
      maxBuffer: 16 * 1024 * 1024,
    })
    const text = String(result.stdout || '')
    if (result.error && !text.trim()) {
      return { ok: false, serial: target.serial, error: adbFailure(result, 'Could not read logcat.'), text: '', lines: 0 }
    }
    return {
      ok: true,
      serial: target.serial,
      text,
      lines: text.split(/\r?\n/).filter(Boolean).length,
      error: '',
    }
  }

  async adbPush (localFile, remotePath) {
    const local = String(localFile || '')
    if (!local || !fs.existsSync(local)) return { ok: false, error: 'Choose a local file to push.' }
    const remote = String(remotePath || '').trim()
    if (!validRemotePath(remote)) {
      return { ok: false, error: 'Remote path must be under /sdcard/, /storage/emulated/0/ or /data/local/tmp/.' }
    }
    const target = await this.adbTarget()
    if (target.error) return { ok: false, error: target.error }
    const result = await execP(target.adb, ['-s', target.serial, 'push', local, remote], {
      timeout: 300000,
      maxBuffer: 8 * 1024 * 1024,
    })
    const output = cleanAdbOutput(result)
    return {
      ok: result.code === 0,
      serial: target.serial,
      remote,
      output,
      error: result.code === 0 ? '' : (output || 'adb push failed.'),
    }
  }

  async adbPull (remotePath, localDirectory) {
    const remote = String(remotePath || '').trim()
    if (!validRemotePath(remote)) {
      return { ok: false, error: 'Remote path must be under /sdcard/, /storage/emulated/0/ or /data/local/tmp/.' }
    }
    const directory = String(localDirectory || '')
    let stat
    try {
      stat = fs.statSync(directory)
    } catch {
      return { ok: false, error: 'Choose an existing local folder for the pulled file.' }
    }
    if (!stat.isDirectory()) return { ok: false, error: 'The pull destination must be a folder.' }
    const target = await this.adbTarget()
    if (target.error) return { ok: false, error: target.error }
    const result = await execP(target.adb, ['-s', target.serial, 'pull', remote, directory], {
      timeout: 300000,
      maxBuffer: 8 * 1024 * 1024,
    })
    const output = cleanAdbOutput(result)
    return {
      ok: result.code === 0,
      serial: target.serial,
      remote,
      output,
      error: result.code === 0 ? '' : (output || 'adb pull failed.'),
    }
  }

  async fastbootReboot (target) {
    const reason = String(target || '').trim().toLowerCase()
    const args = FASTBOOT_REBOOT_TARGETS[reason]
    if (!args) return { ok: false, error: 'Unsupported fastboot reboot target.' }
    const fastboot = path.join(this.binDir, 'fastboot.exe')
    if (!fs.existsSync(fastboot)) return { ok: false, error: 'fastboot.exe is missing from the tools folder.' }
    const devices = await execP(fastboot, ['devices'], { timeout: 8000 })
    const line = String(devices.stdout || '').split(/\r?\n/).map((value) => value.trim()).find(Boolean)
    if (!line) return { ok: false, error: 'No fastboot device is connected.' }
    const [serial] = line.split(/\s+/)
    const result = await execP(fastboot, ['-s', serial, ...args], { timeout: 15000 })
    const output = cleanAdbOutput(result)
    return {
      ok: result.code === 0,
      serial,
      requested: reason,
      output,
      error: result.code === 0 ? '' : (output || 'fastboot reboot failed.'),
    }
  }

  async fastbootInfo () {
    const fastboot = path.join(this.binDir, 'fastboot.exe')
    if (!fs.existsSync(fastboot)) return { ok: false, error: 'fastboot.exe is missing from the tools folder.', vars: {}, fields: {} }

    const result = await execP(fastboot, ['devices'], { timeout: 8000 })
    const line = String(result.stdout || '').split(/\r?\n/).map((value) => value.trim()).find(Boolean)
    if (!line) return { ok: false, error: 'No fastboot device is connected.', vars: {}, fields: {} }
    const [serial] = line.split(/\s+/)

    let vars = {}
    const all = await execP(fastboot, ['-s', serial, 'getvar', 'all'], { timeout: 15000 })
    vars = parseFastbootVars(all.stdout)
    if (!Object.keys(vars).length) {
      const keys = [
        'current-slot', 'slot-count', 'is-userspace', 'product', 'unlocked', 'secure',
        'has-slot:boot', 'has-slot:vbmeta', 'partition-size:system', 'partition-size:boot',
      ]
      for (const key of keys) {
        const one = await execP(fastboot, ['-s', serial, 'getvar', key], { timeout: 8000 })
        Object.assign(vars, parseFastbootVars(one.stdout))
      }
    }
    if (!Object.keys(vars).length) {
      return { ok: false, serial, error: all.stderr.trim() || 'Fastboot did not return any variables.', vars: {}, fields: {} }
    }
    return {
      ok: true,
      serial,
      vars,
      fields: {
        product: vars.product || vars['ro.product.device'] || 'N/A',
        currentSlot: vars['current-slot'] || 'N/A',
        slotCount: vars['slot-count'] || 'N/A',
        isUserspace: vars['is-userspace'] || 'N/A',
        unlocked: vars.unlocked || 'N/A',
        secure: vars.secure || 'N/A',
        hasSlotBoot: vars['has-slot:boot'] || 'N/A',
        hasSlotVbmeta: vars['has-slot:vbmeta'] || 'N/A',
        systemSize: Number(vars['partition-size:system']) || 0,
        bootSize: Number(vars['partition-size:boot']) || 0,
      },
      error: '',
    }
  }
}

function parseFastbootVars (stdout) {
  const vars = {}
  for (const line of String(stdout || '').split(/\r?\n/)) {
    let text = line.trim()
    if (!text) continue
    text = text.replace(/^\(bootloader\)\s*/i, '').replace(/^\(fastbootd\)\s*/i, '')
    if (/^(Finished|OKAY|FAILED|Sending|Writing|Erasing)\b/i.test(text)) continue
    const colon = text.indexOf(':')
    if (colon <= 0) continue
    const key = text.slice(0, colon).trim()
    const value = text.slice(colon + 1).trim()
    if (key && value && !(key in vars)) vars[key] = value
  }
  return vars
}

module.exports = {
  AndroidBridge,
  parseGetprop,
  parseFastbootVars,
  parseDf,
  ADB_REBOOT_TARGETS,
  FASTBOOT_REBOOT_TARGETS,
  validPackageName,
  parsePackages,
  validRemotePath,
  cleanAdbOutput,
  adbFailure,
}

'use strict'

/*
 * MediaTek USB driver installer.
 *
 * Three packages ship with the tool:
 *
 *   Transsion_MTK_Driver_Setup.exe   MediaTek SP driver (Inno Setup 5.16.32.04)
 *                                    -> cdc-acm.inf (usb2ser.sys, the VCOM port
 *                                       driver behind preloader / DA handshakes)
 *                                    -> android_winusb.inf (ADB / fastboot)
 *   PenumbraDrivers.exe              Penumbra WinUSB pack (KAERU Labs, NSIS 3.11)
 *                                    -> libwdi WinUSB INFs for the six MediaTek
 *                                       USB ids antumbra opens through nusb
 *   Transsion_BROM_Drivers.exe       Transsion BROM / preloader repack (NSIS)
 *
 * Why all three: antumbra.exe links nusb and calls WinUsb_Initialize directly.
 * When a device node is not bound to WinUSB it fails with "not WinUSB or
 * USBCCGP" / "Could not find DeviceInterfaceGUIDs". The Penumbra pack stages
 * those WinUSB bindings. The SP driver covers the serial/VCOM path and ADB.
 *
 * The Penumbra pack is not a one-shot installer: after staging all thirteen
 * of its INFs it starts the list again and never exits on its own. So it is
 * launched, watched until every MediaTek id it carries is present in the driver
 * store, then stopped. That keeps the driver store from filling with duplicate
 * copies on every press.
 *
 * Readiness is always decided from what is on the machine (usb2ser.sys, the
 * driver store, the staged WinUSB ids), never from an installer exit code.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const { execP } = require('./probe')

const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
const USB2SER = 'C:\\Windows\\System32\\drivers\\usb2ser.sys'
const INF_DIR = 'C:\\Windows\\INF'
const BROM_TIMEOUT_MS = 60000
const WINUSB_TIMEOUT_MS = 240000

const MTK_NAMES = ['Transsion_MTK_Driver_Setup.exe', 'MTK_Driver_Setup.exe']
const BROM_NAMES = ['Transsion_BROM_Drivers.exe', 'TranssionDrivers.exe', 'TranssionToolsDrivers.exe']
const PENUMBRA_NAME = 'PenumbraDrivers.exe'

/* The MediaTek ids the Penumbra pack carries WinUSB bindings for. This is the
   preloader / BROM / DA set antumbra enumerates. */
const MTK_WINUSB_PIDS = ['0003', '2000', '2001', '20FF', '3000', '6000']

function psQuote (value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function firstExisting (dir, names) {
  for (const name of names) {
    const file = path.join(dir || '', name)
    if (dir && fs.existsSync(file)) return file
  }
  return ''
}

function fileInfo (file) {
  if (!file || !fs.existsSync(file)) return { file: file || '', present: false, size: 0 }
  const stat = fs.statSync(file)
  return { file, present: true, size: stat.size, name: path.basename(file) }
}

/* Every WinUSB id already staged in the driver store, read straight from the
   oem*.inf files Windows keeps for installed driver packages. */
function winusbIds () {
  const ids = new Set()
  let names = []
  try {
    names = fs.readdirSync(INF_DIR).filter((name) => /^oem\d+\.inf$/i.test(name))
  } catch {
    return []
  }
  for (const name of names) {
    let text = ''
    try {
      const buf = fs.readFileSync(path.join(INF_DIR, name))
      /* Driver INFs arrive as ANSI, UTF-8 or UTF-16LE depending on who wrote
         them; decode by the byte pattern rather than assuming one. */
      const utf16 = (buf.length > 3 && buf[0] === 0xFF && buf[1] === 0xFE) ||
        (buf.length > 3 && buf[1] === 0x00 && buf[3] === 0x00)
      text = utf16 ? buf.toString('utf16le') : buf.toString('latin1')
    } catch {
      continue
    }
    if (!/libwdi/i.test(text)) continue
    for (const match of text.matchAll(/VID_0E8D&PID_([0-9A-Fa-f]{4})/g)) {
      ids.add(match[1].toUpperCase())
    }
  }
  return [...ids].sort()
}

function winusbState (ids = winusbIds()) {
  const staged = MTK_WINUSB_PIDS.filter((pid) => ids.includes(pid))
  return {
    ids,
    expected: MTK_WINUSB_PIDS,
    staged,
    missing: MTK_WINUSB_PIDS.filter((pid) => !ids.includes(pid)),
    ready: staged.length === MTK_WINUSB_PIDS.length,
  }
}

/* What the machine actually has installed. usb2ser.sys, the driver-store text
   and the staged WinUSB ids are all read off disk; nothing here is inferred
   from an installer's exit code. */
function systemState (driverStoreText = '', ids) {
  const store = String(driverStoreText || '')
  const portDriver = fs.existsSync(USB2SER) || /cdc-acm\.inf/i.test(store)
  const adbDriver = /android_winusb\.inf/i.test(store)
  const winusb = winusbState(ids)
  return {
    portDriver,
    adbDriver,
    winusb,
    spDriver: fs.existsSync(USB2SER),
    spFolder: fs.existsSync('C:\\Program Files\\MediaTek\\SP Driver'),
    ready: portDriver && adbDriver && winusb.ready,
  }
}

function state (driversDir, driverStoreText = '', ids) {
  const dir = driversDir || ''
  const mtk = fileInfo(firstExisting(dir, MTK_NAMES))
  const brom = fileInfo(firstExisting(dir, BROM_NAMES))
  const penumbra = fileInfo(firstExisting(dir, [PENUMBRA_NAME]))
  return {
    dir,
    mtk,
    brom,
    penumbra,
    bundled: Boolean(mtk.present && brom.present && penumbra.present),
    system: systemState(driverStoreText, ids),
  }
}

async function driverStore () {
  const run = await execP('pnputil', ['/enum-drivers'], { timeout: 20000 })
  return `${run.stdout}\n${run.stderr}`
}

function buildInstallerScript (files, resultFile, options) {
  const winusbMs = Number(options.winusbMs) || WINUSB_TIMEOUT_MS
  const bromMs = Number(options.bromMs) || BROM_TIMEOUT_MS
  const wantIds = MTK_WINUSB_PIDS.map((pid) => `VID_0E8D&PID_${pid}`)

  return [
    "$ErrorActionPreference = 'Continue'",
    '$steps = @()',
    `$resultFile = ${psQuote(resultFile)}`,
    '',
    '# 1/3 MediaTek SP driver (Inno Setup, silent): VCOM port + Android WinUSB',
    'try {',
    `  $mtk = Start-Process -FilePath ${psQuote(files.mtk.file)} -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART' -PassThru -Wait`,
    "  $steps += [pscustomobject]@{ name = 'MediaTek SP driver'; exit = [int]$mtk.ExitCode }",
    '} catch {',
    "  $steps += [pscustomobject]@{ name = 'MediaTek SP driver'; exit = -1; note = $_.Exception.Message }",
    '}',
    'Start-Sleep -Seconds 2',
    '',
    '# 2/3 Penumbra WinUSB pack: stages one INF per device id, then loops forever.',
    '#    Watch the driver store and stop it as soon as every MediaTek id is in.',
    `$want = @(${wantIds.map((id) => psQuote(id)).join(',')})`,
    '$winusbDone = $false',
    'try {',
    `  $pen = Start-Process -FilePath ${psQuote(files.penumbra.file)} -ArgumentList '/S' -PassThru`,
    `  $deadline = (Get-Date).AddMilliseconds(${winusbMs})`,
    '  while ($true) {',
    '    Start-Sleep -Seconds 3',
    '    $found = 0',
    '    $infs = Get-ChildItem -LiteralPath $env:SystemRoot\\INF -Filter "oem*.inf" -ErrorAction SilentlyContinue',
    '    foreach ($id in $want) {',
    '      $hit = $infs | Where-Object { (Select-String -LiteralPath $_.FullName -SimpleMatch $id -Quiet -ErrorAction SilentlyContinue) } | Select-Object -First 1',
    '      if ($hit) { $found++ }',
    '    }',
    '    if ($found -ge $want.Count) { $winusbDone = $true; break }',
    '    if ($pen.HasExited) { break }',
    '    if ((Get-Date) -gt $deadline) { break }',
    '  }',
    '  if (-not $pen.HasExited) { try { Stop-Process -Id $pen.Id -Force -ErrorAction SilentlyContinue } catch {} }',
    "  $steps += [pscustomobject]@{ name = 'Penumbra WinUSB pack'; exit = $(if ($winusbDone) { 0 } else { -2 }); note = $(if ($winusbDone) { 'all MediaTek ids staged' } else { 'stopped at the install window' }) }",
    '} catch {',
    "  $steps += [pscustomobject]@{ name = 'Penumbra WinUSB pack'; exit = -1; note = $_.Exception.Message }",
    '}',
    'Start-Sleep -Seconds 2',
    '',
    '# 3/3 BROM port driver package (NSIS repack: /NCRC skips its broken CRC)',
    'try {',
    `  $brom = Start-Process -FilePath ${psQuote(files.brom.file)} -ArgumentList '/NCRC','/S' -PassThru`,
    `  if ($brom.WaitForExit(${bromMs})) {`,
    "    $steps += [pscustomobject]@{ name = 'BROM port driver package'; exit = [int]$brom.ExitCode }",
    '  } else {',
    '    try { Stop-Process -Id $brom.Id -Force -ErrorAction SilentlyContinue } catch {}',
    `    $steps += [pscustomobject]@{ name = 'BROM port driver package'; exit = -2; note = 'stopped after the ${Math.round(bromMs / 1000)} s window' }`,
    '  }',
    '} catch {',
    "  $steps += [pscustomobject]@{ name = 'BROM port driver package'; exit = -1; note = $_.Exception.Message }",
    '}',
    'Start-Sleep -Seconds 3',
    'try { $drv = pnputil /enum-drivers 2>&1 | Out-String } catch { $drv = "" }',
    '[pscustomobject]@{ steps = $steps; drivers = $drv } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $resultFile -Encoding UTF8',
  ].join('\r\n')
}

async function install (driversDir, options = {}) {
  /* The driver store has to be read before the first decision: android_winusb
     only shows up in pnputil output, never on disk by itself. */
  let store = ''
  try { store = await driverStore() } catch { store = '' }
  const info = state(driversDir, store)
  if (!info.bundled) {
    return {
      ok: false,
      reason: 'The driver installers are not next to the tool (resources\\drivers is missing or incomplete).',
      steps: [],
      state: info,
    }
  }

  /* Everything already on the machine: nothing to do, and no driver-store
     duplicates from re-running the Penumbra loop. */
  if (info.system.ready) {
    return {
      ok: true,
      skipped: true,
      steps: [],
      notes: ['Every driver this tool uses is already installed: VCOM port driver, Android WinUSB and the six MediaTek WinUSB ids antumbra opens.'],
      state: info,
    }
  }

  const winusbMs = Number(options.winusbMs) || WINUSB_TIMEOUT_MS
  const bromMs = Number(options.bromMs) || BROM_TIMEOUT_MS
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelby-drivers-'))
  const scriptFile = path.join(workDir, 'install-drivers.ps1')
  const resultFile = path.join(workDir, 'result.json')
  fs.writeFileSync(scriptFile, buildInstallerScript(info, resultFile, { winusbMs, bromMs }), 'utf8')

  const launcher = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  $p = Start-Process -FilePath ${psQuote(POWERSHELL)} -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',${psQuote(scriptFile)} -Verb RunAs -PassThru -Wait`,
    '  exit $p.ExitCode',
    '} catch {',
    '  Write-Error $_.Exception.Message',
    '  exit 2',
    '}',
  ].join('; ')

  const run = await execP(POWERSHELL, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', launcher], {
    timeout: Math.max(winusbMs + bromMs + 240000, 600000),
  })

  const cleaned = `${run.stdout}\n${run.stderr}`
  if (/canceled by the user|cancelled by the user|operation was canceled/i.test(cleaned)) {
    return {
      ok: false,
      reason: 'Administrator approval was declined, so nothing was installed.',
      steps: [],
      state: info,
    }
  }

  let parsed = null
  if (fs.existsSync(resultFile)) {
    try {
      parsed = JSON.parse(fs.readFileSync(resultFile, 'utf8').replace(/^\uFEFF/, ''))
    } catch {
      parsed = null
    }
  }

  const steps = Array.isArray(parsed?.steps) ? parsed.steps : []
  if (!steps.length) {
    return {
      ok: false,
      reason: cleaned.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ') || 'The installer window closed before it reported a result.',
      steps,
      state: info,
    }
  }

  const afterStore = String(parsed?.drivers || '') || store || await driverStore()
  const after = state(driversDir, afterStore)
  const notes = []
  const bromStep = steps.find((step) => /brom/i.test(step.name))
  if (bromStep && Number(bromStep.exit) !== 0 && after.system.portDriver) {
    notes.push('The BROM package did not exit cleanly, but the MediaTek port driver (cdc-acm / usb2ser) is installed, so the handshake path is ready.')
  }
  if (!after.system.adbDriver) {
    notes.push('The Android WinUSB package is not in the driver store; ADB actions will not see the phone until it is.')
  }
  if (!after.system.winusb.ready) {
    notes.push(`WinUSB is staged for ${after.system.winusb.staged.length} of ${after.system.winusb.expected.length} MediaTek ids (missing PID ${after.system.winusb.missing.join(', ')}). antumbra needs all six before it can open the device.`)
  }

  return { ok: after.system.ready, steps, notes, state: after, raw: afterStore }
}

module.exports = {
  state,
  driverStore,
  install,
  winusbIds,
  winusbState,
  MTK_NAMES,
  BROM_NAMES,
  PENUMBRA_NAME,
  MTK_WINUSB_PIDS,
}

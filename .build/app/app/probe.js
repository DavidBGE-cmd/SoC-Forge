'use strict'

const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')

const CACHE_MS = 3000
const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

function execP (file, args, options = {}) {
  return new Promise((resolve) => {
    execFile(file, args, {
      windowsHide: true,
      timeout: 12000,
      maxBuffer: 4 * 1024 * 1024,
      ...options,
    }, (error, stdout, stderr) => {
      resolve({
        error,
        stdout: stdout || '',
        stderr: stderr || '',
        code: error ? (error.code == null ? 1 : error.code) : 0,
      })
    })
  })
}

function normalizePortId (value) {
  return String(value || '').trim().toUpperCase()
}

function isMtkName (name) {
  const text = String(name || '')
  if (/Bluetooth|Wireless|Wi-?Fi|WLAN|802\.11/i.test(text)) return false
  return /MediaTek|PreLoader|BROM|DA Port|VCOM|MTK USB/i.test(text)
}

function classifyPortMode (name) {
  const text = String(name || '')
  if (/\bBROM\b/i.test(text)) return 'brom'
  if (/PreLoader/i.test(text)) return 'preloader'
  if (/\bDA\b|DA Port|DA USB|Download Agent/i.test(text)) return 'da'
  return 'unknown'
}

function parseUsbId (deviceId, prefix) {
  const match = String(deviceId || '').match(new RegExp(`${prefix}_([0-9A-F]{4})`, 'i'))
  return match ? match[1].toUpperCase() : ''
}

function sortPorts (ports) {
  return ports.sort((left, right) => {
    if (left.mtk !== right.mtk) return left.mtk ? -1 : 1
    if (left.kind !== right.kind) return left.kind === 'com' ? -1 : 1
    const leftNumber = Number((left.port.match(/\d+/) || [0])[0])
    const rightNumber = Number((right.port.match(/\d+/) || [0])[0])
    if (leftNumber !== rightNumber) return leftNumber - rightNumber
    return left.name.localeCompare(right.name)
  })
}

function parsePowerShellRows (stdout) {
  const text = String(stdout || '').trim()
  if (!text) return []
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return []
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed]
  const ports = []
  const seen = new Set()

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const name = String(row.name || '').trim()
    const deviceId = String(row.deviceId || row.PNPDeviceID || '').trim()
    const comMatch = name.match(/\((COM\d+)\)/i) || String(row.port || '').match(/^COM\d+$/i)
    const port = comMatch ? normalizePortId(comMatch[1] || comMatch[0]) : ''
    const mtk = Boolean(row.mtk) || /VID_0E8D/i.test(deviceId) || isMtkName(name)
    if (!mtk && !port) continue
    const id = port || `usb:${deviceId || name}`
    if (seen.has(id)) continue
    seen.add(id)
    ports.push({
      id,
      port,
      kind: port ? 'com' : 'usb',
      name: name || port || 'MediaTek USB device',
      deviceId,
      status: String(row.status || 'Present'),
      manufacturer: String(row.manufacturer || ''),
      mtk,
      mode: mtk ? classifyPortMode(name) : 'unknown',
      vid: parseUsbId(deviceId, 'VID'),
      pid: parseUsbId(deviceId, 'PID'),
    })
  }
  return sortPorts(ports)
}

function encodePowerShell (script) {
  return Buffer.from(String(script), 'utf16le').toString('base64')
}

async function enumerateWithPowerShell () {
  const script = [
    "$ProgressPreference='SilentlyContinue'",
    "$ErrorActionPreference='SilentlyContinue'",
    "$rows = New-Object System.Collections.ArrayList",
    "$seen = @{}",
    "$pnp = @(Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\\(COM\\d+\\)' -or $_.PNPDeviceID -match 'VID_0E8D' })",
    "foreach ($item in $pnp) {",
    "  $name = [string]$item.Name",
    "  if ($name -match 'Bluetooth|Wireless|Wi-?Fi|WLAN|802\\.11') { continue }",
    "  $deviceId = [string]$item.PNPDeviceID",
    "  $isMtk = ($deviceId -match 'VID_0E8D') -or ($name -match 'MediaTek|PreLoader|BROM|DA Port|VCOM|MTK USB')",
    "  $com = ''",
    "  if ($name -match '\\((COM\\d+)\\)') { $com = $Matches[1] }",
    "  if (-not $isMtk -and -not $com) { continue }",
    "  $key = if ($com) { $com } else { 'USB:' + $deviceId }",
    "  if ($seen.ContainsKey($key)) { continue }",
    "  $seen[$key] = $true",
    "  [void]$rows.Add([pscustomobject]@{ port=$com; name=$name; deviceId=$deviceId; status=[string]$item.Status; manufacturer=[string]$item.Manufacturer; mtk=$isMtk })",
    "}",
    "$serial = Get-ItemProperty -Path 'HKLM:\\HARDWARE\\DEVICEMAP\\SERIALCOMM' -ErrorAction SilentlyContinue",
    "if ($serial) {",
    "  foreach ($property in $serial.PSObject.Properties) {",
    "    if ($property.Name -like 'PS*') { continue }",
    "    $com = [string]$property.Value",
    "    if (-not $seen.ContainsKey($com)) {",
    "      $seen[$com] = $true",
    "      [void]$rows.Add([pscustomobject]@{ port=$com; name=$com; deviceId=''; status='Present'; manufacturer=''; mtk=$false })",
    "    }",
    "  }",
    "}",
    "if ($rows.Count -gt 0) { $rows | ConvertTo-Json -Compress }",
    "exit 0",
  ].join('; ')
  const encoded = encodePowerShell(script)
  const result = await execP(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { timeout: 12000 })
  if (process.env.SHELBY_DEBUG) {
    console.error('probe debug:', JSON.stringify({ code: result.code, error: result.error && result.error.message, stdout: result.stdout, stderr: result.stderr }))
  }
  if (result.error && !result.stdout.trim()) {
    const detail = String(result.stderr || '').trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || ''
    const clean = detail.replace(/\s+/g, ' ').slice(0, 240)
    return { ports: [], error: `Windows device enumeration failed (code ${result.code})${clean ? `: ${clean}` : '.'}` }
  }
  return { ports: parsePowerShellRows(result.stdout), error: '' }
}

async function enumerateWithRegistry () {
  const result = await execP('reg.exe', ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM'], { timeout: 8000 })
  if (result.code !== 0) return []
  const ports = []
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = line.match(/REG_SZ\s+(COM\d+)\s*$/i)
    if (!match) continue
    const port = normalizePortId(match[1])
    ports.push({
      id: port,
      port,
      kind: 'com',
      name: port,
      deviceId: '',
      status: 'Present',
      manufacturer: '',
      mtk: false,
      mode: 'unknown',
      vid: '',
      pid: '',
    })
  }
  return sortPorts(ports)
}

async function probeMtkPnp () {
  const pnputil = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'pnputil.exe')
  if (!fs.existsSync(pnputil)) return []
  const result = await execP(pnputil, ['/enum-devices', '/connected'], { timeout: 8000 })
  if (result.error) return []
  return result.stdout
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))
    .filter((lines) => {
      const text = lines.join('\n')
      if (!/USB\\|USB\//i.test(text)) return false
      if (/Bluetooth|Wireless|Wi-?Fi|WLAN|802\.11/i.test(text)) return false
      return /VID_0E8D/i.test(text) || /Preloader|BROM|DA Port|VCOM|MTK USB/i.test(text)
    })
    .map((lines) => (lines[1] || lines[0] || '').replace(/^[^:]{1,40}:\s*/, '').trim())
    .filter(Boolean)
}

class DeviceProbe {
  constructor (binDir) {
    this.binDir = binDir
    this.portsCache = null
    this.portsCacheAt = 0
    this.portsPromise = null
    this.allCache = null
    this.allCacheAt = 0
    this.allPromise = null
  }

  async ports (force = false) {
    const now = Date.now()
    if (!force && this.portsCache && now - this.portsCacheAt < CACHE_MS) return this.portsCache
    if (this.portsPromise) return this.portsPromise
    this.portsPromise = (async () => {
      let result = await enumerateWithPowerShell()
      if (!result.ports.length) {
        const fallback = await enumerateWithRegistry()
        if (fallback.length) {
          const mtkNames = await probeMtkPnp()
          for (const port of fallback) {
            const matched = mtkNames.find((name) => name.includes(port.port))
            if (matched) {
              port.mtk = true
              port.mode = classifyPortMode(matched)
            }
            if (mtkNames.length && fallback.length === 1 && !port.mtk) port.note = 'MediaTek USB device present; select the COM port shown by Windows.'
          }
          result = { ports: fallback, error: result.error }
        }
      }
      const value = {
        ports: result.ports,
        mtkCount: result.ports.filter((port) => port.mtk).length,
        error: result.error || '',
        at: Date.now(),
      }
      this.portsCache = value
      this.portsCacheAt = Date.now()
      return value
    })().finally(() => { this.portsPromise = null })
    return this.portsPromise
  }

  async adbDevices () {
    const adb = path.join(this.binDir, 'adb.exe')
    if (!fs.existsSync(adb)) return []
    const result = await execP(adb, ['devices', '-l'], { timeout: 8000 })
    if (result.error && !result.stdout.trim()) return []
    return result.stdout.split(/\r?\n/).slice(1).map((line) => line.trim()).filter(Boolean)
      .map((line) => {
        const parts = line.split(/\s+/)
        const serial = parts.shift() || ''
        const state = parts.shift() || ''
        const extra = {}
        for (const item of parts) {
          const colon = item.indexOf(':')
          if (colon > 0) extra[item.slice(0, colon)] = item.slice(colon + 1)
        }
        return { serial, state, ...extra }
      })
      .filter((device) => device.serial)
  }

  async fastbootDevices () {
    const fastboot = path.join(this.binDir, 'fastboot.exe')
    if (!fs.existsSync(fastboot)) return []
    const result = await execP(fastboot, ['devices'], { timeout: 8000 })
    if (result.error && !result.stdout.trim()) return []
    return result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      .map((line) => {
        const [serial, mode] = line.split(/\s+/)
        return { serial, mode: mode || 'fastboot' }
      })
      .filter((device) => device.serial)
  }

  async all (force = false) {
    const now = Date.now()
    if (!force && this.allCache && now - this.allCacheAt < CACHE_MS) return this.allCache
    if (this.allPromise) return this.allPromise
    this.allPromise = (async () => {
      const [ports, adb, fastboot] = await Promise.all([this.ports(force), this.adbDevices(), this.fastbootDevices()])
      const value = { ports, adb, fastboot, at: Date.now() }
      this.allCache = value
      this.allCacheAt = Date.now()
      return value
    })().finally(() => { this.allPromise = null })
    return this.allPromise
  }
}

module.exports = {
  DeviceProbe,
  execP,
  enumerateWithPowerShell,
  classifyPortMode,
  parseUsbId,
  parsePowerShellRows,
}

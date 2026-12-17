'use strict'

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { execP } = require('./probe')
const { parseVersion } = require('../shared/antumbra')

const POWERSHELL = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

function psQuote (value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

function sha256File (file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/*
 * Get-AuthenticodeSignature is the same check Windows uses for the file's
 * embedded signature. A missing or untrusted signature is reported verbatim;
 * it is never upgraded to a positive result by this tool.
 */
function parseSignatureOutput (stdout) {
  const text = String(stdout || '').trim()
  const empty = { status: 'Unavailable', signer: '', thumbprint: '', trusted: false }
  if (!text) return empty
  let row
  try {
    row = JSON.parse(text)
  } catch {
    return empty
  }
  if (!row || typeof row !== 'object') return empty
  const status = String(row.status || row.Status || '').trim() || 'Unavailable'
  return {
    status,
    signer: String(row.signer || row.Signer || '').trim(),
    thumbprint: String(row.thumbprint || row.Thumbprint || '').trim(),
    trusted: status.toLowerCase() === 'valid',
  }
}

async function signatureInfo (file) {
  if (!fs.existsSync(POWERSHELL)) return parseSignatureOutput('')
  const script = [
    "$module = Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1'",
    "if (Test-Path $module) { Import-Module $module -ErrorAction Stop } else { Import-Module Microsoft.PowerShell.Security -ErrorAction Stop }",
    `$s = Get-AuthenticodeSignature -LiteralPath ${psQuote(file)}`,
    "$signer = ''",
    "$thumbprint = ''",
    'if ($s.SignerCertificate) { $signer = [string]$s.SignerCertificate.Subject; $thumbprint = [string]$s.SignerCertificate.Thumbprint }',
    '[pscustomobject]@{ status = [string]$s.Status; signer = $signer; thumbprint = $thumbprint } | ConvertTo-Json -Compress',
  ].join('; ')
  const result = await execP(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 12000 })
  if (result.error && !String(result.stdout || '').trim()) return parseSignatureOutput('')
  return parseSignatureOutput(result.stdout)
}

async function inspectBackend (binDir) {
  const file = path.join(binDir, 'antumbra.exe')
  const base = {
    name: 'antumbra',
    file,
    present: false,
    version: '',
    size: 0,
    sha256: '',
    signature: { status: 'Unavailable', signer: '', thumbprint: '', trusted: false },
  }
  if (!fs.existsSync(file)) return base

  const stat = fs.statSync(file)
  const [sha256, signature, versionResult] = await Promise.all([
    sha256File(file),
    signatureInfo(file),
    execP(file, ['--version'], { timeout: 10000 }),
  ])
  const output = String(versionResult.stdout || versionResult.stderr || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || ''
  return {
    ...base,
    present: true,
    version: parseVersion(output) || output || 'unknown',
    size: stat.size,
    sha256,
    signature,
  }
}

module.exports = { inspectBackend, sha256File, signatureInfo, parseSignatureOutput }

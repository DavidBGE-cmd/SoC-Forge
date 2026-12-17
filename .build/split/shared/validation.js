(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.ShelbyValidation = factory()
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {


  const SPARSE_MAGIC = [0x3A, 0xFF, 0x26, 0xED]
  const BOOT_MAGIC = [0x41, 0x4E, 0x44, 0x52, 0x4F, 0x49, 0x44, 0x21]
  const AVB_MAGIC = [0x41, 0x56, 0x42, 0x30]
  const EXT4_MAGIC = [0x53, 0xEF]
  const EROFS_MAGIC = [0xE2, 0xE1, 0xF5, 0xE0]

  const PROTECTED_PATTERNS = [
    { pattern: /^preloader/i, reason: 'Preloader boot chain' },
    { pattern: /^(pgpt|gpt)(_|$)/i, reason: 'Partition table' },
    { pattern: /^bootloader/i, reason: 'Bootloader' },
    { pattern: /^sbl/i, reason: 'Secondary boot loader' },
    { pattern: /^tz(_|$)/i, reason: 'TrustZone' },
    { pattern: /^lk(_|$)/i, reason: 'Little kernel' },
    { pattern: /^seccfg$/i, reason: 'Security configuration' },
    { pattern: /^efuse$/i, reason: 'eFuse data' },
    { pattern: /^nvram$/i, reason: 'Radio calibration' },
    { pattern: /^nvdata$/i, reason: 'Radio calibration' },
    { pattern: /^nvcfg$/i, reason: 'Radio configuration' },
    { pattern: /^protect[12]?$/i, reason: 'Protected vendor data' },
    { pattern: /^persist$/i, reason: 'Persistent sensor/calibration data' },
    { pattern: /^md1img/i, reason: 'Modem firmware' },
    { pattern: /^spmfw/i, reason: 'System power firmware' },
    { pattern: /^scp(_|$)/i, reason: 'Sensor coprocessor firmware' },
    { pattern: /^sspm(_|$)/i, reason: 'Secure system power firmware' },
    { pattern: /^mcupm(_|$)/i, reason: 'MCU power firmware' },
    { pattern: /^gz(_|$)/i, reason: 'GZ security firmware' },
    { pattern: /^tee(_|$)/i, reason: 'Trusted execution environment' },
    { pattern: /^boot(_|$)/i, reason: 'Boot image' },
    { pattern: /^init_boot/i, reason: 'Init boot image' },
    { pattern: /^vendor_boot/i, reason: 'Vendor boot image' },
    { pattern: /^vbmeta/i, reason: 'Verified boot metadata' },
    { pattern: /^dtbo/i, reason: 'Device tree overlay' },
    { pattern: /^super$/i, reason: 'Dynamic partition container' },
  ]

  const STORAGE_ORDER = ['EMMC', 'UFS', 'NAND', 'SD']

  function normalizeStorage (value) {
    const text = String(value || '').toUpperCase()
    if (text.includes('UFS')) return 'UFS'
    if (text.includes('EMMC')) return 'EMMC'
    if (text.includes('NAND')) return 'NAND'
    if (/(^|_)SD($|_)|SDCARD/.test(text)) return 'SD'
    return text.replace(/^HW_STORAGE_/, '')
  }

  function sortStorages (values) {
    return Array.from(new Set((values || []).map(normalizeStorage).filter(Boolean)))
      .sort((left, right) => {
        const leftIndex = STORAGE_ORDER.indexOf(left)
        const rightIndex = STORAGE_ORDER.indexOf(right)
        return (leftIndex < 0 ? STORAGE_ORDER.length : leftIndex) - (rightIndex < 0 ? STORAGE_ORDER.length : rightIndex)
      })
  }

  function storageLabel (storage) {
    const value = normalizeStorage(storage)
    if (value === 'MIXED') return 'eMMC + UFS'
    if (value === 'ALL') return 'All storages'
    return value || 'N/A'
  }

  function isProtectedPartition (name) {
    const target = String(name || '').trim()
    for (const entry of PROTECTED_PATTERNS) {
      if (entry.pattern.test(target)) return { protected: true, reason: entry.reason }
    }
    return { protected: false, reason: '' }
  }

  function hasMagic (bytes, offset, magic) {
    if (!bytes || offset < 0 || offset + magic.length > bytes.length) return false
    for (let index = 0; index < magic.length; index++) {
      if (bytes[offset + index] !== magic[index]) return false
    }
    return true
  }

  function isSparse (bytes) {
    return hasMagic(bytes, 0, SPARSE_MAGIC)
  }

  function validateBootImage (bytes) {
    if (!bytes || bytes.length < 16) return { ok: false, format: 'unknown', issue: 'The image is too small to be an Android boot image.' }
    if (hasMagic(bytes, 0, BOOT_MAGIC)) return { ok: true, format: 'Android boot image', issue: '' }
    if (isSparse(bytes)) return { ok: true, format: 'Android sparse image', issue: '' }
    return { ok: false, format: 'unknown', issue: 'No ANDROID! boot magic was found. Select the patched/stock boot image for this device.' }
  }

  function validateVbmetaImage (bytes) {
    if (!bytes || bytes.length < 16) return { ok: false, format: 'unknown', issue: 'The vbmeta image is too small.' }
    if (hasMagic(bytes, 0, AVB_MAGIC)) return { ok: true, format: 'AVB vbmeta image', issue: '' }
    if (isSparse(bytes)) return { ok: true, format: 'Android sparse image', issue: '' }
    return { ok: false, format: 'unknown', issue: 'No AVB0 vbmeta magic was found. Select a compatible vbmeta image.' }
  }

  function validateGsiImage (bytes, fileName) {
    if (!bytes || bytes.length < 16) return { ok: false, format: 'unknown', issue: 'The GSI image is empty or too small.' }
    if (hasMagic(bytes, 1080, EXT4_MAGIC)) return { ok: true, format: 'ext4 system image', issue: '' }
    if (hasMagic(bytes, 1024, EROFS_MAGIC)) return { ok: true, format: 'EROFS system image', issue: '' }
    if (isSparse(bytes)) return { ok: true, format: 'Android sparse image', issue: '' }
    const suffix = String(fileName || '').toLowerCase()
    if (/\.(img|bin)$/.test(suffix)) {
      return {
        ok: false,
        format: 'unknown',
        issue: 'The file is not a raw ext4, EROFS or Android sparse image. Compressed and payload images are not supported.',
      }
    }
    return { ok: false, format: 'unknown', issue: 'Select a raw .img GSI (ext4, EROFS or sparse).' }
  }

  function validateScatterEntries (entries) {
    const issues = []
    const list = Array.isArray(entries) ? entries : []
    const groups = new Map()

    for (const entry of list) {
      if (!entry || !entry.name) continue
      const name = String(entry.name)
      if (entry.download) {
        if (!entry.file) {
          issues.push({ severity: 'error', entryIndex: entry.index, message: `${name}: no image file is defined.` })
        } else if (!entry.exists) {
          issues.push({ severity: 'error', entryIndex: entry.index, message: `${name}: image file is missing.` })
        } else if (entry.fileSize === 0) {
          issues.push({ severity: 'error', entryIndex: entry.index, message: `${name}: image file is empty.` })
        } else if (entry.size > 0 && entry.fileSize > entry.size) {
          issues.push({
            severity: 'error',
            entryIndex: entry.index,
            message: `${name}: image is larger than the partition (${entry.fileSize} > ${entry.size} bytes).`,
          })
        }
        if (!(entry.size > 0)) {
          issues.push({ severity: 'error', entryIndex: entry.index, message: `${name}: partition size is missing or zero.` })
        }
        if (!(entry.start >= 0) || !Number.isFinite(entry.start)) {
          issues.push({ severity: 'error', entryIndex: entry.index, message: `${name}: start address is not a valid number.` })
        } else if (Number.isSafeInteger(entry.size) && !Number.isSafeInteger(entry.start + entry.size - 1)) {
          issues.push({ severity: 'error', entryIndex: entry.index, message: `${name}: partition end address exceeds the safe integer range.` })
        }
      }

      if (!entry.download || !(entry.size > 0) || !(entry.start >= 0)) continue
      const groupKey = `${normalizeStorage(entry.storage) || 'UNKNOWN'}|${String(entry.region || '').trim() || 'default'}`
      if (!groups.has(groupKey)) groups.set(groupKey, [])
      groups.get(groupKey).push(entry)
    }

    for (const [groupKey, group] of groups) {
      const sorted = group.slice().sort((left, right) => left.start - right.start || left.index - right.index)
      let previous = null
      for (const entry of sorted) {
        if (previous && entry.start <= previous.end) {
          issues.push({
            severity: 'warning',
            entryIndex: entry.index,
            message: `${entry.name} overlaps ${previous.name} in ${groupKey.replace('|', ' / ')}.`,
          })
        }
        const end = entry.start + Math.max(0, entry.size) - 1
        if (!previous || end > previous.end) previous = { name: entry.name, end }
      }
    }

    return issues
  }

  function summarizeIssues (issues) {
    const list = Array.isArray(issues) ? issues : []
    return {
      errors: list.filter((issue) => issue.severity === 'error').length,
      warnings: list.filter((issue) => issue.severity === 'warning').length,
    }
  }

  function validatePartitionImageSize (fileSize, partitionSize) {
    const size = Number(fileSize) || 0
    const limit = Number(partitionSize) || 0
    if (!size) return { ok: false, level: 'error', issue: 'The selected image is empty.' }
    if (limit > 0 && size > limit) {
      return { ok: false, level: 'error', issue: `The image is larger than the target partition (${size} > ${limit} bytes).` }
    }
    if (limit > 0 && size < limit) {
      return { ok: true, level: 'warn', issue: `The image is smaller than the target partition (${size} < ${limit} bytes).` }
    }
    return { ok: true, level: 'ok', issue: '' }
  }

  function formatBytes (value) {
    const bytes = Number(value) || 0
    if (!bytes) return 'N/A'
    if (bytes < 1024) return `${bytes} B`
    const units = ['KiB', 'MiB', 'GiB', 'TiB']
    let size = bytes / 1024
    let unit = 0
    while (size >= 1024 && unit < units.length - 1) {
      size /= 1024
      unit += 1
    }
    const digits = size >= 100 || Number.isInteger(size) ? 0 : size >= 10 ? 1 : 2
    return `${size.toFixed(digits)} ${units[unit]}`
  }

  return {
    normalizeStorage,
    sortStorages,
    storageLabel,
    isProtectedPartition,
    validateBootImage,
    validateVbmetaImage,
    validateGsiImage,
    validateScatterEntries,
    summarizeIssues,
    validatePartitionImageSize,
    formatBytes,
  }
})
})()


// ############################################################################
// ## Main process
// ############################################################################

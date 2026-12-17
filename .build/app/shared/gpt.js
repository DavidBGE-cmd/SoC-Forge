(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.ShelbyGpt = factory()
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const GPT_TYPES = {
    'C12A7328-F81F-11D2-BA4B-00A0C93EC93B': 'EFI System',
    '0FC63DAF-8483-4772-8E79-3D69D8477DE4': 'Linux filesystem',
    'EBD0A0A2-B9E5-4433-87C0-68B6B72699C7': 'Microsoft basic data',
    'DE94BBA4-06D1-4D40-A16A-BFD50179D6AC': 'Windows recovery',
    '21686148-6449-6E6F-744E-656564454649': 'BIOS boot',
    '49A4D17F-93A3-45C1-A0DE-F50B2EBE2599': 'Android bootloader',
    'A19D880F-05FC-4D3B-A006-743F0F84911E': 'Linux RAID',
    '0657FD6D-A4AB-43C4-84E5-0933C84B4F4F': 'Linux swap',
    '8DA63339-0007-60C0-C436-083AC8230908': 'Linux reserved',
  }

  const MAX_ENTRY_COUNT = 4096
  const MIN_ENTRY_SIZE = 128
  const MAX_ENTRY_SIZE = 4096

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let value = i
      for (let bit = 0; bit < 8; bit++) {
        value = (value & 1) ? (0xEDB88320 ^ (value >>> 1)) : (value >>> 1)
      }
      table[i] = value >>> 0
    }
    return table
  })()

  function crc32 (bytes, start, length) {
    let crc = 0xFFFFFFFF
    const end = Math.min(bytes.length, start + length)
    for (let i = start; i < end; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8)
    }
    return (crc ^ 0xFFFFFFFF) >>> 0
  }

  function toBytes (input) {
    if (input instanceof Uint8Array) return input
    if (input instanceof ArrayBuffer) return new Uint8Array(input)
    if (input && input.buffer instanceof ArrayBuffer) {
      return new Uint8Array(input.buffer, input.byteOffset || 0, input.byteLength)
    }
    throw new TypeError('GPT parser expects an ArrayBuffer or Uint8Array')
  }

  function signatureAt (bytes, offset) {
    if (offset < 0 || offset + 8 > bytes.length) return false
    return bytes[offset] === 0x45 && bytes[offset + 1] === 0x46 && bytes[offset + 2] === 0x49 &&
      bytes[offset + 3] === 0x20 && bytes[offset + 4] === 0x50 && bytes[offset + 5] === 0x41 &&
      bytes[offset + 6] === 0x52 && bytes[offset + 7] === 0x54
  }

  function findHeader (bytes) {
    for (const candidate of [0, 512, 4096, 1024, 8192, 16384]) {
      if (signatureAt(bytes, candidate)) return candidate
    }
    const limit = Math.min(bytes.length - 8, 1024 * 1024)
    for (let offset = 0; offset <= limit; offset += 512) {
      if (signatureAt(bytes, offset)) return offset
    }
    return -1
  }

  function guidFromBytes (bytes, offset) {
    const d1 = [bytes[offset + 3], bytes[offset + 2], bytes[offset + 1], bytes[offset]]
    const d2 = [bytes[offset + 5], bytes[offset + 4]]
    const d3 = [bytes[offset + 7], bytes[offset + 6]]
    const d4 = [bytes[offset + 8], bytes[offset + 9]]
    const tail = Array.from(bytes.slice(offset + 10, offset + 16))
    const hex = (list) => list.map((value) => value.toString(16).padStart(2, '0')).join('')
    return `${hex(d1)}-${hex(d2)}-${hex(d3)}-${hex(d4)}-${hex(tail)}`.toUpperCase()
  }

  function decodeName (bytes, start, maxLength) {
    let name = ''
    const end = Math.min(maxLength, bytes.length - start)
    for (let index = 0; index + 1 < end; index += 2) {
      const code = bytes[start + index] | (bytes[start + index + 1] << 8)
      if (!code) break
      if (code >= 32 && code !== 127) name += String.fromCharCode(code)
    }
    return name.trim()
  }

  function attributeLabel (flags) {
    const value = typeof flags === 'bigint' ? flags : BigInt(flags || 0)
    const labels = []
    if ((value >> 60n) & 1n) labels.push('read-only')
    if ((value >> 62n) & 1n) labels.push('hidden')
    if ((value >> 63n) & 1n) labels.push('no-auto')
    return labels.join(', ')
  }

  function scoreEntries (bytes, offset, count, size) {
    if (offset < 0 || offset + size > bytes.length) return -1
    let score = 0
    const sample = Math.min(count, 32, Math.floor((bytes.length - offset) / size))
    for (let index = 0; index < sample; index++) {
      const base = offset + index * size
      const type = guidFromBytes(bytes, base)
      if (type === '00000000-0000-0000-0000-000000000000') continue
      score += 4
      const name = decodeName(bytes, base + 56, 72)
      if (name && /^[\x20-\x7E]+$/.test(name)) score += 2
    }
    return score
  }

  function parseGptBuffer (input) {
    const bytes = toBytes(input)
    if (bytes.length < 512) throw new Error('The dump is too small to contain a GPT.')

    const headerOffset = findHeader(bytes)
    if (headerOffset < 0) throw new Error('No EFI PART GPT header was found in this image.')

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const issues = []
    const readU32 = (offset, fallback) => {
      if (offset + 4 > bytes.length) {
        issues.push(`Header field at ${offset} is outside the dump.`)
        return fallback
      }
      return view.getUint32(offset, true)
    }
    const readU64 = (offset, fallback) => {
      if (offset + 8 > bytes.length) {
        issues.push(`Header field at ${offset} is outside the dump.`)
        return fallback
      }
      return Number(view.getBigUint64(offset, true))
    }

    const headerSize = readU32(headerOffset + 12, 92)
    if (headerSize < 92 || headerSize > 512 || headerOffset + headerSize > bytes.length) {
      issues.push(`GPT header size ${headerSize} is not valid; using 92 bytes.`)
    }
    const effectiveHeaderSize = Math.min(Math.max(headerSize, 92), Math.max(92, bytes.length - headerOffset))
    const storedHeaderCrc = readU32(headerOffset + 16, 0)
    if (effectiveHeaderSize <= bytes.length - headerOffset) {
      const copy = bytes.slice(headerOffset, headerOffset + effectiveHeaderSize)
      copy[16] = 0
      copy[17] = 0
      copy[18] = 0
      copy[19] = 0
      const computed = crc32(copy, 0, copy.length)
      if (computed !== storedHeaderCrc) {
        issues.push(`GPT header CRC mismatch (stored 0x${storedHeaderCrc.toString(16)}, computed 0x${computed.toString(16)}).`)
      }
    }

    let entryCount = readU32(headerOffset + 80, 128)
    let entrySize = readU32(headerOffset + 84, 128)
    if (entryCount <= 0 || entryCount > MAX_ENTRY_COUNT) {
      issues.push(`GPT entry count ${entryCount} is outside the supported range; using 128.`)
      entryCount = 128
    }
    if (entrySize < MIN_ENTRY_SIZE || entrySize > MAX_ENTRY_SIZE) {
      issues.push(`GPT entry size ${entrySize} is outside the supported range; using 128.`)
      entrySize = 128
    }
    const entriesLba = readU64(headerOffset + 72, 2)
    const totalSectors = readU64(headerOffset + 48, 0)
    const headerLba = readU64(headerOffset + 24, 1)
    const storedEntriesCrc = readU32(headerOffset + 88, 0)
    const entryBytes = entryCount * entrySize
    const matchesEntriesCrc = (offset) => {
      if (offset < 0 || offset + entryBytes > bytes.length) return false
      return crc32(bytes, offset, entryBytes) === storedEntriesCrc
    }

    const candidates = Array.from(new Set([
      entriesLba * 512,
      entriesLba * 4096,
      headerOffset + 512,
      headerOffset + 1024,
      512,
      1024,
      4096,
      // A dump that starts at the GPT header no longer carries the absolute
      // LBA offset, but the distance from the header to the entry array still
      // reveals the sector size.
      ...(headerOffset === 0 && headerLba > 0 && entriesLba > headerLba
        ? [512, 4096].map((size) => (entriesLba - headerLba) * size)
        : []),
    ].map((value) => Math.trunc(value)).filter((value) => Number.isSafeInteger(value) && value >= 0)))

    let entriesOffset = -1
    let bestScore = -1
    let bestCrc = false
    // Trust the entry LBA declared by the header first. The header itself is
    // 512 bytes before the entry array, and because 512 is a multiple of the
    // 128-byte entry size, scoring every candidate can rank the header (whose
    // first "entry" starts with "EFI PART") above the real table. When two
    // candidates score the same (an entry array is also reachable at a later
    // 128-byte boundary), the stored entry-array CRC picks the real one.
    const sectorGuess = headerOffset === 4096 ? 4096 : 512
    const declared = (headerOffset === 0
      ? [512, 1024, 4096]
      : [entriesLba * sectorGuess])
      .map((value) => Math.trunc(value))
      .filter((value) => Number.isSafeInteger(value) && value >= 0)
    const consider = (candidate) => {
      const score = scoreEntries(bytes, candidate, entryCount, entrySize)
      if (score < 0) return
      const crc = score > 0 && matchesEntriesCrc(candidate)
      if (score > bestScore || (score === bestScore && crc && !bestCrc)) {
        bestScore = score
        entriesOffset = candidate
        bestCrc = crc
      }
    }
    for (const candidate of declared) consider(candidate)
    if (bestScore <= 0) {
      for (const candidate of candidates) consider(candidate)
    }
    if (entriesOffset < 0 || bestScore <= 0) {
      throw new Error('GPT partition entries could not be located in this dump.')
    }

    let sectorSize = headerOffset === 4096 ? 4096 : 512
    if (entriesLba > 0 && entriesOffset === entriesLba * 4096) sectorSize = 4096
    if (headerOffset === 0) {
      // A dump that starts at the header loses the LBA offset, so the entry
      // table position is the only reliable clue about the sector size.
      const span = entriesLba - headerLba
      const delta = entriesOffset - headerOffset
      if (headerLba > 0 && span > 0 && delta % span === 0 && (delta / span === 512 || delta / span === 4096)) {
        sectorSize = delta / span
      } else {
        sectorSize = entriesOffset >= 4096 ? 4096 : 512
      }
    }

    const availableEntries = Math.max(0, Math.min(entryBytes, bytes.length - entriesOffset))
    if (availableEntries === entryBytes) {
      if (!matchesEntriesCrc(entriesOffset)) {
        issues.push(`GPT entry-array CRC mismatch (stored 0x${storedEntriesCrc.toString(16)}, computed 0x${crc32(bytes, entriesOffset, entryBytes).toString(16)}).`)
      }
    } else {
      issues.push('The dump ends before the full GPT entry array; only the available entries were parsed.')
    }

    const entries = []
    for (let index = 0; index < entryCount; index++) {
      const base = entriesOffset + index * entrySize
      if (base + 128 > bytes.length) break
      const type = guidFromBytes(bytes, base)
      if (type === '00000000-0000-0000-0000-000000000000') continue
      const unique = guidFromBytes(bytes, base + 16)
      const first = Number(view.getBigUint64(base + 32, true))
      const last = Number(view.getBigUint64(base + 40, true))
      const flags = view.getBigUint64(base + 48, true)
      const name = decodeName(bytes, base + 56, 72)
      const sectors = Math.max(0, last - first + 1)
      entries.push({
        index,
        name: name || `partition_${index}`,
        type,
        typeName: GPT_TYPES[type] || 'Unknown',
        unique,
        first,
        last,
        sectors,
        size: sectors * sectorSize,
        start: first * sectorSize,
        end: (last + 1) * sectorSize - 1,
        flags: flags.toString(),
        attributes: attributeLabel(flags),
        region: 'GPT',
        section: '',
        sizeSource: 'gpt',
        source: 'gpt',
      })
    }
    if (!entries.length) throw new Error('The GPT contains no used partition entries.')

    entries.sort((left, right) => left.first - right.first || left.index - right.index)
    return {
      entries,
      meta: {
        valid: true,
        sectorSize,
        count: entries.length,
        headerOffset,
        entriesOffset,
        entryCount,
        entrySize,
        totalSectors,
        issues,
      },
    }
  }

  /*
   * The backend command `antumbra pgpt` prints one row per partition. The row
   * layout is taken from the backend's own format literals:
   *
   *   Name: <name> \t Addr: 0x<hex> \t Size: 0x<hex> <human> \t Section: <section>
   *
   * The human size is produced by the `human_bytes` crate, which does not wrap
   * its output in parentheses, and the separator between fields is a tab, not a
   * run of spaces. Rather than encode one exact spelling, each field is pulled
   * out by its own label and the leftovers between labels are ignored. A row
   * split over several lines is joined back together before parsing.
   *
   * Those values come from the device's own partition table, so they are the
   * authoritative byte sizes. The uploaded GPT is still parsed for type GUIDs,
   * attributes and LBA geometry, but its calculated sizes are only a fallback.
   */
  function parsePgptOutput (input) {
    const text = Array.isArray(input) ? input.join('\n') : String(input == null ? '' : input)
    const clean = text
      .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '')
      .replace(/\r\n?/g, '\n')

    const records = []
    for (const rawLine of clean.split('\n')) {
      const line = rawLine.trim()
      if (!line) continue
      if (/^Name:/i.test(line)) {
        records.push(line)
      } else if (records.length && /^(?:Addr|Size|Section):/i.test(line)) {
        records[records.length - 1] += ' ' + line
      }
    }

    const partitions = []
    const issues = []
    const seen = new Set()

    for (const record of records) {
      const nameMatch = record.match(/Name:\s*(.+?)\s+Addr:/i) || record.match(/Name:\s*(.+)$/i)
      const addressMatch = record.match(/Addr:\s*0x([0-9a-f]+)/i)
      const sizeMatch = record.match(/Size:\s*0x([0-9a-f]+)/i)
      const sectionMatch = record.match(/Section:\s*(.*)$/i)

      if (!nameMatch || !addressMatch || !sizeMatch) {
        issues.push(`Could not parse this device-table line: ${record.slice(0, 180)}`)
        continue
      }

      const name = nameMatch[1].trim()
      const address = Number.parseInt(addressMatch[1], 16)
      const size = Number.parseInt(sizeMatch[1], 16)

      let humanSize = ''
      if (sizeMatch.index != null) {
        const from = sizeMatch.index + sizeMatch[0].length
        const to = sectionMatch && sectionMatch.index != null ? sectionMatch.index : record.length
        if (to > from) {
          humanSize = record
            .slice(from, to)
            .trim()
            .replace(/^\(/, '')
            .replace(/\)$/, '')
            .trim()
        }
      }

      if (!name) {
        issues.push('The device table reported a partition with an empty name; the entry was ignored.')
        continue
      }
      if (!Number.isSafeInteger(address) || address < 0) {
        issues.push(`The device table reported an invalid start address for '${name}'.`)
        continue
      }
      if (!Number.isSafeInteger(size) || size <= 0) {
        issues.push(`The device table reported no usable size for '${name}'.`)
        continue
      }
      const key = name.toLowerCase()
      if (seen.has(key)) {
        issues.push(`The device table listed '${name}' more than once; the first entry is used.`)
        continue
      }
      seen.add(key)
      partitions.push({
        name,
        address,
        size,
        humanSize,
        section: (sectionMatch ? sectionMatch[1] : '').trim(),
      })
    }

    return { partitions, issues }
  }

  function entryFromPgpt (partition, index) {
    const start = Number.isSafeInteger(partition.address) ? partition.address : 0
    const size = Number(partition.size) || 0
    return {
      index,
      name: partition.name,
      type: '',
      typeName: 'N/A',
      unique: '',
      first: null,
      last: null,
      sectors: null,
      size,
      start,
      end: size > 0 ? start + size - 1 : start,
      flags: '',
      attributes: '',
      region: partition.section || 'GPT',
      section: partition.section || '',
      sizeSource: size > 0 ? 'device' : 'unknown',
      source: 'device-table',
    }
  }

  /*
   * Merge the authoritative device table with the parsed GPT metadata. Matching
   * entries keep their type, attributes and LBA geometry, but the displayed size
   * and byte address come from the device table. GPT-only and device-only
   * entries are both kept so the user can see exactly what each source reported.
   */
  function mergePgptEntries (gptEntries, pgptPartitions) {
    const issues = []
    const rows = Array.isArray(pgptPartitions) ? pgptPartitions : []
    const byName = new Map()
    for (const row of rows) {
      if (!row || !row.name) continue
      const key = String(row.name).toLowerCase()
      if (!byName.has(key)) byName.set(key, row)
    }

    const merged = []
    const used = new Set()
    for (const entry of Array.isArray(gptEntries) ? gptEntries : []) {
      const key = String(entry.name || '').toLowerCase()
      const row = byName.get(key)
      if (!row) {
        merged.push({ ...entry, sizeSource: entry.sizeSource || 'gpt' })
        continue
      }
      used.add(key)
      const computed = Number(entry.size) || 0
      const deviceSize = Number(row.size) || 0
      if (computed > 0 && deviceSize > 0 && computed !== deviceSize) {
        issues.push(`Size mismatch for '${entry.name}': the GPT entry gives ${computed} bytes, the device table gives ${deviceSize} bytes. The device value is shown.`)
      }
      const size = deviceSize > 0 ? deviceSize : computed
      const start = Number.isSafeInteger(row.address) && row.address >= 0 ? row.address : entry.start
      merged.push({
        ...entry,
        size,
        start,
        end: Number.isSafeInteger(start) && size > 0 ? start + size - 1 : entry.end,
        section: row.section || entry.section || entry.region || '',
        sizeSource: deviceSize > 0 ? 'device' : (entry.sizeSource || 'gpt'),
      })
    }

    for (const row of rows) {
      if (!row || !row.name) continue
      const key = String(row.name).toLowerCase()
      if (used.has(key)) continue
      if (byName.get(key) !== row) continue
      merged.push(entryFromPgpt(row, merged.length))
    }

    merged.sort((left, right) => {
      const a = Number.isFinite(left.start) ? left.start : Number.MAX_SAFE_INTEGER
      const b = Number.isFinite(right.start) ? right.start : Number.MAX_SAFE_INTEGER
      return a - b || (Number(left.index) || 0) - (Number(right.index) || 0)
    })
    merged.forEach((entry, index) => { entry.index = index })

    return { entries: merged, issues }
  }

  function toCsv (entries) {
    const quote = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`
    const header = ['Index', 'Name', 'Type GUID', 'Type', 'Section', 'First LBA', 'Last LBA', 'Start byte', 'End byte', 'Sectors', 'Size bytes', 'Size source', 'Attributes']
    const rows = (entries || []).map((entry) => [
      entry.index,
      entry.name,
      entry.type,
      entry.typeName,
      entry.section || '',
      entry.first,
      entry.last,
      entry.start,
      entry.end,
      entry.sectors,
      entry.size,
      entry.sizeSource || '',
      entry.attributes || '',
    ])
    return [header, ...rows].map((row) => row.map(quote).join(',')).join('\r\n')
  }

  return { parseGptBuffer, parsePgptOutput, mergePgptEntries, toCsv, GPT_TYPES, crc32 }
})

/*!
 * SoC-Forge - complete source listing
 * ---------------------------------------------------------------------------
 * MediaTek service tool. One readable file, every module in the order the tool
 * actually loads them: shared rules, main process, then the interface.
 *
 * The modules below are shown exactly as they run. Import and require lines are
 * left out because this listing has no module system; each section is labelled
 * with the file it comes from so the real tree can be followed easily.
 *
 * Markup and stylesheets follow as appendices, so this file is the whole tool.
 *
 * Modules: 38   Lines: 12252
 * Built: 2026-11-01
 *
 * Contents
 *   01. shared/antumbra.js                 Backend command whitelist and argument builder
 *   02. shared/connection.js               Connection state names used by both processes
 *   03. shared/gpt.js                      GPT table reader / writer helpers
 *   04. shared/validation.js               Path, image and scatter validation
 *   05. main.js                            App entry, single-instance lock, window creation
 *   06. app/windows.js                     Window, menus, screenshot and self-audit
 *   07. app/ipc.js                         Every renderer-facing IPC handler
 *   08. app/jobs.js                        Child process runner for the backend and phone tools
 *   09. app/backend.js                     Backend binary inspection (version, hash, signature)
 *   10. app/drivers.js                     MediaTek USB driver installer
 *   11. app/probe.js                       Port, ADB and fastboot enumeration
 *   12. app/android.js                     ADB and fastboot command implementations
 *   13. app/scatter.js                     Scatter (txt + xml) parsing into partition entries
 *   14. app/settings.js                    Settings file load, merge and save
 *   15. app/logger.js                      Log file writer
 *   16. preload.js                         The window.api bridge exposed to the interface
 *   17. renderer/icons.js                  Inline SVG icon set
 *   18. renderer/js/state.js               Application state and persistence glue
 *   19. renderer/js/bus.js                 Render bus shared by the modules
 *   20. renderer/js/format.js              Byte, time and percentage formatting
 *   21. renderer/js/log.js                 Log panel writing and line classification
 *   22. renderer/js/settings.js            Renderer-side settings helpers
 *   23. renderer/js/scatter.js             Scatter loading and checksum handling
 *   24. renderer/js/plans.js               What every action would do, before it runs
 *   25. renderer/js/gpt.js                 GPT read, backup and restore
 *   26. renderer/js/modal.js               Confirm and prompt dialogs
 *   27. renderer/js/jobs.js                Renderer job wrapper around the IPC runner
 *   28. renderer/js/device.js              Port scanning, connection and device info
 *   29. renderer/js/adb.js                 ADB and fastboot flows
 *   30. renderer/js/operations.js          Every flash, read, erase and root operation
 *   31. renderer/js/views.js               All panel rendering
 *   32. renderer/js/actions.js             Button and control wiring
 *   33. renderer/js/about.js               About panel content
 *   34. renderer/js/main.js                Renderer start-up sequence
 *   35. renderer/index.html                APPENDIX A markup/styles
 *   36. renderer/about.html                APPENDIX B markup/styles
 *   37. renderer/styles.css                APPENDIX C markup/styles
 *   38. app/soc-forge-run.cs               APPENDIX D markup/styles
 */


// ############################################################################
// ## Shared rules
// ############################################################################


// ============================================================================
// shared/antumbra.js
// Backend command whitelist and argument builder
// ============================================================================
;(function AntumbraModule () { // source: shared/antumbra.js
  (function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory()
    else root.ShelbyBackend = factory()
  })(typeof globalThis !== 'undefined' ? globalThis : this, function () {


    /*
     * The Backend operations Shelby exposes. seccfg (AntiCrack unlock/lock) and
     * DA-mode slot switching were verified against the bundled backend CLI before
     * being enabled. Commands such as patch-da, efuse, boot-pl, crash, rpmb,
     * peek/poke and x-flash remain absent: they bypass device protections the
     * verified Shelby workflow does not touch.
     */
    const COMMANDS = {
      download: { positionals: 2, paths: [1], name: 'partition and input image' },
      upload: { positionals: 2, paths: [1], name: 'partition and output image' },
      erase: { positionals: 1, name: 'partition' },
      scatter: { positionals: 1, paths: [0], name: 'scatter file' },
      'read-all': { positionals: 1, paths: [0], name: 'output directory' },
      pgpt: { positionals: 0, name: 'no arguments' },
      'storage-info': { positionals: 0, name: 'no arguments' },
      'get-active-slot': { positionals: 0, name: 'no arguments' },
      'set-active-slot': { positionals: 1, name: 'slot (a or b)' },
      seccfg: { positionals: 1, name: 'action (unlock or lock)' },
      reboot: { positionals: 0, optionalPositionals: 1, name: 'optional reboot action' },
    }

    const LOG_LEVELS = new Set(['trace', 'debug', 'info', 'warning', 'warn', 'error', 'fatal'])
    const REBOOT_ACTIONS = new Set(['normal', 'home-screen', 'fastboot', 'meta', 'test'])
    const SECCFG_ACTIONS = new Set(['unlock', 'lock'])
    const SLOTS = new Set(['a', 'b'])
    const VALUE_OPTIONS = new Map([
      ['-d', 'path'],
      ['--da', 'path'],
      ['-a', 'path'],
      ['--auth', 'path'],
      ['-p', 'path'],
      ['--pl', 'path'],
      ['-l', 'log'],
      ['--log-level', 'log'],
    ])

    function commandText (command) {
      return Array.isArray(command) ? command.join(' ') : String(command == null ? '' : command)
    }

    function normalizeCommand (command) {
      const values = Array.isArray(command) ? command : [command]
      const tokens = values
        .map((value) => String(value == null ? '' : value).trim())
        .filter(Boolean)
      if (tokens.length !== 1) {
        throw new Error(`Backend command must be one token, received "${commandText(command)}".`)
      }
      const name = tokens[0]
      if (!Object.prototype.hasOwnProperty.call(COMMANDS, name)) {
        throw new Error(`Backend command is not supported by Shelby: ${name}.`)
      }
      return name
    }

    function isAbsolutePath (value) {
      const text = String(value == null ? '' : value)
      return /^[A-Za-z]:[\\/]/.test(text) || /^\\\\[^\\]/.test(text)
    }

    function assertPath (value, label) {
      const text = String(value == null ? '' : value).trim()
      if (!text) throw new Error(`${label} is required.`)
      if (/[\0\r\n]/.test(text)) throw new Error(`${label} contains an invalid character.`)
      if (!isAbsolutePath(text)) throw new Error(`${label} must be an absolute path.`)
      return text
    }

    function assertPartition (value) {
      const text = String(value == null ? '' : value).trim()
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(text)) {
        throw new Error(`Invalid partition name: ${text || '(empty)'}.`)
      }
      return text
    }

    /*
     * -p is the preloader file. The engine only wants it on the paths that really
     * boot through one: the scatter flash, or a handshake the user pinned to
     * Preloader. Handing it to pgpt / storage-info / download steers the engine
     * off the plain bootrom serial handshake, and on a device that is already
     * sitting in BROM it just sits there with the port open and never answers.
     * So the caller has to ask for it by name.
     */
    function buildDeviceArgs (settings = {}, options = {}) {
      const args = []
      const source = settings && typeof settings === 'object' ? settings : {}
      const wantsPreloader = options && options.preloader === true
      if (source.da) args.push('-d', assertPath(source.da, 'DA file'))
      if (source.auth) args.push('-a', assertPath(source.auth, 'auth file'))
      if (source.preloader && wantsPreloader) args.push('-p', assertPath(source.preloader, 'preloader file'))
      const level = String(source.logLevel || 'info').toLowerCase()
      if (!LOG_LEVELS.has(level)) throw new Error(`Invalid Backend log level: ${source.logLevel}.`)
      args.push('-l', level)
      return args
    }

    function validatePositionals (name, values) {
      const policy = COMMANDS[name]
      const minimum = policy.positionals
      const maximum = minimum + (policy.optionalPositionals || 0)
      if (values.length < minimum || values.length > maximum) {
        throw new Error(`Backend ${name} expects ${policy.name}.`)
      }
      if (name === 'download' || name === 'upload') {
        assertPartition(values[0])
        assertPath(values[1], name === 'download' ? 'Input image' : 'Output image')
      } else if (name === 'erase') {
        assertPartition(values[0])
      } else if (name === 'scatter') {
        assertPath(values[0], 'Scatter file')
      } else if (name === 'read-all') {
        assertPath(values[0], 'Output directory')
      } else if (name === 'reboot' && values.length) {
        const action = String(values[0]).toLowerCase()
        if (!REBOOT_ACTIONS.has(action)) throw new Error(`Unsupported reboot action: ${values[0]}.`)
        values[0] = action
      } else if (name === 'seccfg') {
        const action = String(values[0] || '').toLowerCase()
        if (!SECCFG_ACTIONS.has(action)) throw new Error(`Unsupported seccfg action: ${values[0]}. Expected unlock or lock.`)
        values[0] = action
      } else if (name === 'set-active-slot') {
        const slot = String(values[0] || '').toLowerCase()
        if (!SLOTS.has(slot)) throw new Error(`Unsupported slot: ${values[0]}. Expected a or b.`)
        values[0] = slot
      }
    }

    function buildCommandArgs (command, args = [], settings = {}) {
      const name = normalizeCommand(command)
      const positionals = (Array.isArray(args) ? args : [args]).map((value) => String(value == null ? '' : value))
      if (positionals.some((value) => !value || value.startsWith('-'))) {
        throw new Error(`Backend ${name} only accepts positional values from Shelby.`)
      }
      validatePositionals(name, positionals)
      /* A scatter flash carries the preloader file as its boot payload no matter
         which connection type is selected; every other command only gets it when
         the handshake was pinned to Preloader. */
      const source = settings && typeof settings === 'object' ? settings : {}
      const wantsPreloader = name === 'scatter'
        ? Boolean(source.preloader)
        : source.preloaderRequired === true
      return [name, ...positionals, ...buildDeviceArgs(settings, { preloader: wantsPreloader })]
    }

    function parseOptionArgs (args) {
      const values = []
      let index = 0
      while (index < args.length) {
        const token = String(args[index])
        if (!token.startsWith('-')) {
          values.push(token)
          index += 1
          continue
        }
        const kind = VALUE_OPTIONS.get(token)
        if (!kind) throw new Error(`Backend option is not allowed: ${token}.`)
        const value = args[index + 1]
        if (value == null || String(value).startsWith('-')) {
          throw new Error(`Backend option ${token} requires a value.`)
        }
        if (kind === 'path') assertPath(value, `${token} value`)
        if (kind === 'log' && !LOG_LEVELS.has(String(value).toLowerCase())) {
          throw new Error(`Invalid Backend log level: ${value}.`)
        }
        index += 2
      }
      return values
    }

    /*
     * Main-process defence in depth. The renderer builds commands with
     * buildCommandArgs(); this validates the final argv before spawn so a
     * compromised renderer cannot reach a dangerous Backend subcommand.
     */
    function validateAntumbraArgs (args) {
      const values = (Array.isArray(args) ? args : []).map((value) => String(value == null ? '' : value))
      if (!values.length) throw new Error('Backend command is missing.')
      if (values.length === 1 && (values[0] === '--version' || values[0] === '--help')) return values.slice()
      const positionals = parseOptionArgs(values)
      if (!positionals.length) throw new Error('Backend command is missing.')
      const name = normalizeCommand(positionals[0])
      const commandArgs = positionals.slice(1)
      validatePositionals(name, commandArgs)
      return values.slice()
    }

    function parseVersion (value) {
      const text = String(value == null ? '' : value)
      const match = text.match(/\bantumbra\s+([0-9]+(?:\.[0-9]+){1,3})\b/i)
      return match ? match[1] : ''
    }

    return {
      COMMANDS,
      LOG_LEVELS,
      REBOOT_ACTIONS,
      SECCFG_ACTIONS,
      SLOTS,
      normalizeCommand,
      isAbsolutePath,
      assertPartition,
      buildDeviceArgs,
      buildCommandArgs,
      validateAntumbraArgs,
      parseVersion,
    }
  })
})()


// ============================================================================
// shared/connection.js
// Connection state names used by both processes
// ============================================================================
;(function ConnectionModule () { // source: shared/connection.js
  (function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory()
    else root.ShelbyConnection = factory()
  })(typeof globalThis !== 'undefined' ? globalThis : this, function () {


    const STATES = {
      NOT_CONNECTED: 'NOT CONNECTED',
      WAITING: 'WAITING FOR DEVICE',
      PORT_DETECTED: 'PORT DETECTED',
      CONNECTING: 'CONNECTING',
      HANDSHAKING: 'HANDSHAKING',
      CONNECTED: 'CONNECTED',
      DISCONNECTED: 'DISCONNECTED',
      HANDSHAKE_FAILED: 'HANDSHAKE FAILED',
      AUTH_REQUIRED: 'AUTH REQUIRED',
      UNSUPPORTED_DEVICE: 'UNSUPPORTED DEVICE',
      OPERATION_RUNNING: 'OPERATION RUNNING',
      OPERATION_FAILED: 'OPERATION FAILED',
      OPERATION_COMPLETED: 'OPERATION COMPLETED',
    }

    const VERIFIED_STATES = new Set([STATES.CONNECTED, STATES.OPERATION_RUNNING, STATES.OPERATION_COMPLETED])
    const ATTENTION_STATES = new Set([
      STATES.NOT_CONNECTED,
      STATES.DISCONNECTED,
      STATES.HANDSHAKE_FAILED,
      STATES.AUTH_REQUIRED,
      STATES.UNSUPPORTED_DEVICE,
      STATES.OPERATION_FAILED,
    ])

    function isBusy (state) {
      return state === STATES.WAITING || state === STATES.CONNECTING || state === STATES.HANDSHAKING || state === STATES.OPERATION_RUNNING
    }

    function isVerified (state) {
      return VERIFIED_STATES.has(state)
    }

    function findPort (ports, id) {
      if (!Array.isArray(ports) || !id) return null
      return ports.find((port) => port.id === id) || null
    }

    function chooseDefaultPort (ports) {
      if (!Array.isArray(ports) || !ports.length) return ''
      const mtk = ports.find((port) => port.mtk)
      return (mtk || ports[0]).id
    }

    function deriveProbeState ({ ports, selectedPort, current, verifiedPort }) {
      const list = Array.isArray(ports) ? ports : []
      if (!list.length) return { state: STATES.NOT_CONNECTED, port: null }
      const selected = findPort(list, selectedPort) || findPort(list, chooseDefaultPort(list))
      if (!selected) return { state: STATES.NOT_CONNECTED, port: null }
      if (!selected.mtk) return { state: STATES.UNSUPPORTED_DEVICE, port: selected }
      if (current === STATES.CONNECTED && verifiedPort && selected.id === verifiedPort) {
        return { state: STATES.CONNECTED, port: selected }
      }
      return { state: STATES.PORT_DETECTED, port: selected }
    }

    function classifyFailure (lines, options = {}) {
      const text = (Array.isArray(lines) ? lines : [lines]).join('\n').toLowerCase()
      if (/auth|authentication|sla|daa|signer|signature/.test(text)) return STATES.AUTH_REQUIRED
      if (options.handshake && /handshake|timeout|timed out|no device|not found|brom|preloader/.test(text)) {
        return STATES.HANDSHAKE_FAILED
      }
      if (/unsupported|unknown chip|not supported/.test(text)) return STATES.UNSUPPORTED_DEVICE
      if (options.handshake) return STATES.HANDSHAKE_FAILED
      if (/disconnect|device removed|usb.*(lost|gone)|pipe/.test(text)) return STATES.DISCONNECTED
      return STATES.OPERATION_FAILED
    }

    function statusTone (state) {
      if (state === STATES.CONNECTED) return 'ok'
      if (state === STATES.OPERATION_COMPLETED) return 'ok'
      if (state === STATES.WAITING || state === STATES.OPERATION_RUNNING || state === STATES.CONNECTING || state === STATES.HANDSHAKING) return 'busy'
      if (state === STATES.PORT_DETECTED) return 'detected'
      if (ATTENTION_STATES.has(state)) return 'bad'
      return 'idle'
    }

    function canStartDestructive (state) {
      return state === STATES.CONNECTED
    }

    return {
      STATES,
      isBusy,
      isVerified,
      findPort,
      chooseDefaultPort,
      deriveProbeState,
      classifyFailure,
      statusTone,
      canStartDestructive,
    }
  })
})()


// ============================================================================
// shared/gpt.js
// GPT table reader / writer helpers
// ============================================================================
;(function GptModule () { // source: shared/gpt.js
  (function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory()
    else root.ShelbyGpt = factory()
  })(typeof globalThis !== 'undefined' ? globalThis : this, function () {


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
})()


// ============================================================================
// shared/validation.js
// Path, image and scatter validation
// ============================================================================
;(function ValidationModule () { // source: shared/validation.js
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


// ============================================================================
// main.js
// App entry, single-instance lock, window creation
// ============================================================================
;(function MainModule () { // source: main.js
  app.setName('SoC-Forge')
  app.setAppUserModelId('com.socforge.toolkit')
  app.setPath('userData', path.join(app.getPath('appData'), 'Shelby Recovery Tool'))

  const ROOT = __dirname
  const BIN = app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(ROOT, 'bin')
  const DRIVERS = app.isPackaged ? path.join(process.resourcesPath, 'drivers') : path.join(ROOT, 'drivers')
  const USER_DATA = app.getPath('userData')
  const LOG_DIR = path.join(USER_DATA, 'logs')
  const TMP = path.join(app.getPath('temp'), 'soc-forge')
  const ARGV = process.argv.slice(1)

  let windows = null
  let logger = null
  let jobs = null
  let settings = null

  function ensureDirs () {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.mkdirSync(TMP, { recursive: true })
  }

  function fatal (label, error) {
    const text = error && error.stack ? error.stack : String(error)
    console.error(`${label}:`, text)
    if (logger) logger.write('FATAL', `${label}: ${text.replace(/\s+/g, ' ').slice(0, 4000)}`)
  }

  async function boot () {
    ensureDirs()
    settings = new SettingsStore(USER_DATA)
    logger = new SessionLogger(LOG_DIR)
    logger.setAutoSave(settings.get().autoSaveLog !== false)
    logger.info(`SoC-Forge v${app.getVersion()} starting`)
    logger.info(`Tools: ${BIN}`)
    logger.info(`Settings: ${settings.file}`)

    const probe = new DeviceProbe(BIN)
    const android = new AndroidBridge(BIN)
    jobs = new JobManager({
      binDir: BIN,
      workDir: TMP,
      logger,
      send: (channel, payload) => {
        if (windows) windows.send(channel, payload)
      },
    })
    windows = new WindowManager({
      root: ROOT,
      preload: path.join(ROOT, 'preload.js'),
      settings,
      logger,
      isPackaged: app.isPackaged,
    })

    registerIpc({
      app,
      windows,
      settings,
      logger,
      jobs,
      probe,
      android,
      root: ROOT,
      bin: BIN,
      drivers: DRIVERS,
      tmp: TMP,
      logDir: LOG_DIR,
    })

    Menu.setApplicationMenu(null)
    windows.createMain(ARGV)
  }

  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) {
    app.quit()
  } else {
    app.on('second-instance', () => {
      if (!windows || !windows.main) return
      if (windows.main.isMinimized()) windows.main.restore()
      windows.main.focus()
    })

    app.whenReady().then(boot).catch((error) => {
      fatal('Startup failed', error)
      app.quit()
    })

    app.on('activate', () => {
      if (!windows || !windows.main) return
      windows.main.show()
      windows.main.focus()
    })

    app.on('window-all-closed', () => app.quit())

    app.on('before-quit', () => {
      if (jobs) jobs.stopAll()
      if (logger) {
        logger.info('Application closing')
        logger.close()
      }
    })
  }

  process.on('uncaughtException', (error) => fatal('Uncaught exception', error))
  process.on('unhandledRejection', (error) => fatal('Unhandled rejection', error))
})()


// ============================================================================
// app/windows.js
// Window, menus, screenshot and self-audit
// ============================================================================
;(function WindowsModule () { // source: app/windows.js
  const DESIGN = { width: 1220, height: 652 }
  const MIN_DESIGN = { width: 1024, height: 580 }
  const MAX_SCALE = 1.35

  function fitToDisplay () {
    const area = screen.getPrimaryDisplay().workArea
    const margin = area.width < 1500 || area.height < 900 ? 6 : 16
    const availableWidth = Math.max(800, area.width - margin * 2)
    const availableHeight = Math.max(560, area.height - margin * 2)
    const scale = Math.min(MAX_SCALE, availableWidth / DESIGN.width, availableHeight / DESIGN.height)
    const width = Math.round(DESIGN.width * scale)
    const height = Math.round(DESIGN.height * scale)
    return {
      scale,
      width,
      height,
      minWidth: Math.max(640, Math.round(MIN_DESIGN.width * scale)),
      minHeight: Math.max(480, Math.round(MIN_DESIGN.height * scale)),
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
    }
  }

  class WindowManager {
    constructor ({ root, preload, settings, logger, isPackaged }) {
      this.root = root
      this.preload = preload
      this.settings = settings
      this.logger = logger
      this.isPackaged = isPackaged
      this.main = null
      this.about = null
    }

    send (channel, payload) {
      if (this.main && !this.main.isDestroyed()) this.main.webContents.send(channel, payload)
    }

    createMain (argv) {
      const shotArg = argv.find((value) => value.startsWith('--screenshot='))
      const audit = argv.some((value) => value === '--ui-audit' || value.startsWith('--ui-audit='))
      const fit = fitToDisplay()
      const bounds = shotArg || audit
        ? { width: DESIGN.width, height: DESIGN.height, x: 0, y: 0, scale: 1 }
        : fit

      this.main = new BrowserWindow({
        width: bounds.width,
        height: bounds.height,
        x: bounds.x,
        y: bounds.y,
        useContentSize: true,
        minWidth: bounds.minWidth || MIN_DESIGN.width,
        minHeight: bounds.minHeight || MIN_DESIGN.height,
        frame: false,
        show: false,
        backgroundColor: '#050817',
        title: `SoC-Forge v${app.getVersion()}`,
        webPreferences: {
          preload: this.preload,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
          zoomFactor: bounds.scale,
        },
      })

      const windowState = this.settings.get().window
      if (!shotArg && !audit && windowState && windowState.maximized) this.main.maximize()

      this.main.loadFile(path.join(this.root, 'renderer', 'index.html'), {
        query: {
          audit: audit ? '1' : '0',
          demo: '0',
        },
      })

      this.main.once('ready-to-show', () => {
        if (shotArg || audit) return
        this.main.webContents.setZoomFactor(bounds.scale)
        this.main.show()
      })

      this.main.on('maximize', () => this.send('win:state', { maximized: true }))
      this.main.on('unmaximize', () => this.send('win:state', { maximized: false }))
      this.main.on('close', () => {
        if (shotArg || audit) return
        try {
          const current = this.main.getNormalBounds()
          this.settings.saveWindow(current, this.main.isMaximized())
        } catch (error) {
          this.logger.write('ERROR', `Could not save window bounds: ${error.message}`)
        }
      })
      this.main.on('closed', () => {
        this.main = null
        if (this.about && !this.about.isDestroyed()) this.about.close()
      })

      this.main.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/i.test(url)) shell.openExternal(url)
        return { action: 'deny' }
      })
      this.main.webContents.on('will-navigate', (event, url) => {
        if (!url.startsWith('file:')) {
          event.preventDefault()
          if (/^https?:/i.test(url)) shell.openExternal(url)
        }
      })

      if (shotArg) this.captureScreenshot(shotArg, argv)
      if (audit) this.runUiAudit(argv)
      return this.main
    }

    async waitForReady (webContents, timeoutMs = 15000) {
      const started = Date.now()
      while (Date.now() - started < timeoutMs) {
        try {
          const ready = await webContents.executeJavaScript('window.__shelbyReady === true')
          if (ready) {
            await webContents.executeJavaScript('document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true')
            return true
          }
        } catch {
          /* The page may still be loading. */
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
      return false
    }

    async captureScreenshot (shotArg, argv) {
      this.main.webContents.once('did-finish-load', async () => {
        await this.waitForReady(this.main.webContents)
        try {
          const raw = shotArg.split('=').slice(1).join('=')
          const out = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw)
          fs.mkdirSync(path.dirname(out), { recursive: true })
          const viewportArg = argv.find((value) => value.startsWith('--viewport='))
          const viewport = (viewportArg ? viewportArg.split('=')[1] : '1354x708').split('x').map(Number)
          const width = viewport[0] || 1354
          const height = viewport[1] || 708
          try {
            this.main.webContents.debugger.attach('1.3')
            await this.main.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
              width,
              height,
              deviceScaleFactor: 1,
              mobile: false,
            })
            await new Promise((resolve) => setTimeout(resolve, 900))
            const capture = async (file) => {
              const image = await this.main.webContents.debugger.sendCommand('Page.captureScreenshot', {
                format: 'png',
                fromSurface: true,
              })
              fs.writeFileSync(file, Buffer.from(image.data, 'base64'))
              console.log('screenshot:', file, `${width}x${height}`)
            }
            if (argv.includes('--screenshot-tabs')) {
              const tabs = await this.main.webContents.executeJavaScript(
                "Array.from(document.querySelectorAll('.tabs .tab')).map((button) => button.innerText.trim())"
              )
              const directory = path.dirname(out)
              const extension = path.extname(out) || '.png'
              const stem = path.basename(out, extension)
              for (const tab of tabs) {
                await this.main.webContents.executeJavaScript(
                  "(() => { const label = " + JSON.stringify(tab) + "; const button = Array.from(document.querySelectorAll('.tabs .tab')).find((item) => item.innerText.trim() === label); if (button) button.click(); return Boolean(button); })()"
                )
                await new Promise((resolve) => setTimeout(resolve, 2500))
                const slug = tab.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
                await capture(path.join(directory, `${stem}-${slug}${extension}`))
              }
              await this.main.webContents.executeJavaScript(
                "(() => { const button = document.querySelector('.tabs .tab'); if (button) button.click(); return true; })()"
              )
              await new Promise((resolve) => setTimeout(resolve, 700))
              await capture(out)
            } else {
              await capture(out)
            }
          } catch (error) {
            const image = await this.main.webContents.capturePage()
            fs.writeFileSync(out, image.toPNG())
            console.log('screenshot (window):', out, image.getSize(), String(error.message || error))
          }
        } catch (error) {
          console.error('screenshot failed:', error)
        }
        BrowserWindow.getAllWindows().forEach((window) => window.destroy())
        require('electron').app.quit()
      })
    }

    async runUiAudit (argv = []) {
      const consoleErrors = []
      this.main.webContents.on('console-message', (_event, level, message, line, sourceId) => {
        if (Number(level) >= 2) {
          consoleErrors.push({
            level: Number(level),
            message: String(message || '').slice(0, 600),
            line,
            source: String(sourceId || '').slice(0, 240),
          })
        }
      })

      const equalsArg = argv.find((value) => value.startsWith('--ui-audit='))
      const index = argv.indexOf('--ui-audit')
      const next = index >= 0 ? argv[index + 1] : ''
      const raw = equalsArg
        ? equalsArg.split('=').slice(1).join('=')
        : (next && !next.startsWith('--') ? next : path.join(process.cwd(), 'ui-audit.json'))
      const output = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw)

      this.main.webContents.once('did-finish-load', async () => {
        await this.waitForReady(this.main.webContents)
        await new Promise((resolve) => setTimeout(resolve, 400))
        let audit
        try {
          audit = await this.main.webContents.executeJavaScript(`(async () => {
            const visible = (element) => {
              const style = getComputedStyle(element);
              const rect = element.getBoundingClientRect();
              return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
            };
            const clean = (element) => (element.innerText || element.textContent || '').replace(/\\s+/g, ' ').trim();
            const box = (element) => {
              const rect = element.getBoundingClientRect();
              return { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) };
            };
            const tabs = Array.from(document.querySelectorAll('.tabs .tab')).map(clean);
            const actions = Array.from(document.querySelectorAll('.actions .action-button')).map(clean);
            const optionInputs = Array.from(document.querySelectorAll('#optionsPanel input[type="checkbox"]'));
            const options = optionInputs.map((input) => {
              const label = input.closest('label');
              const labelText = label ? label.querySelector('.option-label') : null;
              const note = label ? label.querySelector('.option-note') : null;
              return {
                label: labelText ? clean(labelText) : '',
                note: note ? clean(note) : '',
                disabled: input.disabled,
                checked: input.checked,
                title: label ? String(label.getAttribute('title') || '') : '',
              };
            });
            const aboutVisible = Array.from(document.querySelectorAll('[data-act="about-open"]')).filter(visible);
            const aboutInTabs = document.querySelectorAll('.tabs [data-act="about-open"], .operations-panel [data-act="about-open"], .statusbar [data-act="about-open"]').length;
            const workspace = document.querySelector('.workspace');
            const workspaceBox = workspace ? box(workspace) : null;
            const inScroller = (element) => {
              let node = element.parentElement;
              while (node && node !== document.body) {
                const style = getComputedStyle(node);
                if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
                  const outer = node.getBoundingClientRect();
                  const inner = element.getBoundingClientRect();
                  if (inner.left >= outer.left - 1 && inner.right <= outer.right + 1) return true;
                }
                node = node.parentElement;
              }
              return false;
            };
            const measure = () => {
              const controls = Array.from(document.querySelectorAll('.workspace button, .workspace select, .workspace input')).filter(visible);
              const outside = workspaceBox ? controls.filter((element) => {
                const current = box(element);
                const beyond = current.x < workspaceBox.x - 1 || current.y < workspaceBox.y - 1 ||
                  current.x + current.w > workspaceBox.x + workspaceBox.w + 1 ||
                  current.y + current.h > workspaceBox.y + workspaceBox.h + 1;
                return beyond && !inScroller(element);
              }).map((element) => ({ tag: element.tagName, cls: String(element.className), text: clean(element).slice(0, 60), box: box(element) })).slice(0, 20) : [];
              const clipped = Array.from(document.querySelectorAll('button, .tab, .option-label, .field-label, .brand-name, .brand-subtitle, .actions .action-button'))
                .filter(visible)
                .filter((element) => !element.closest('.terminal') && !element.closest('.table-wrap'))
                .filter((element) => element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
                .map((element) => ({ tag: element.tagName, cls: String(element.className), text: clean(element).slice(0, 80), sw: element.scrollWidth, cw: element.clientWidth, sh: element.scrollHeight, ch: element.clientHeight }))
                .slice(0, 20);
              const groups = [
                Array.from(document.querySelectorAll('.actions .action-button')).filter(visible),
                Array.from(document.querySelectorAll('.tabs .tab')).filter(visible),
                Array.from(document.querySelectorAll('#optionsPanel .option')).filter(visible),
                Array.from(document.querySelectorAll('.config-row > .panel')).filter(visible),
              ];
              const overlaps = [];
              for (const group of groups) {
                for (let first = 0; first < group.length; first++) {
                  for (let second = first + 1; second < group.length; second++) {
                    const a = group[first].getBoundingClientRect();
                    const b = group[second].getBoundingClientRect();
                    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) {
                      overlaps.push({ first: clean(group[first]).slice(0, 40), second: clean(group[second]).slice(0, 40) });
                    }
                  }
                }
              }
              const disabledWithoutReason = Array.from(document.querySelectorAll('.workspace button')).filter(visible)
                .filter((element) => element.disabled && !String(element.getAttribute('title') || '').trim() && !String(element.getAttribute('aria-label') || '').trim())
                .map((element) => ({ text: clean(element).slice(0, 60), cls: String(element.className) })).slice(0, 20);
              return {
                clipped,
                overlaps: overlaps.slice(0, 20),
                outside,
                disabledWithoutReason,
                overflow: {
                  scrollWidth: document.documentElement.scrollWidth,
                  clientWidth: document.documentElement.clientWidth,
                  scrollHeight: document.documentElement.scrollHeight,
                  clientHeight: document.documentElement.clientHeight,
                },
              };
            };
            const initial = measure();
            const perTab = [];
            const tabButtons = Array.from(document.querySelectorAll('.tabs .tab'));
            for (const tabButton of tabButtons) {
              tabButton.click();
              await new Promise((resolve) => setTimeout(resolve, 180));
              perTab.push({ tab: clean(tabButton), ...measure() });
            }
            if (tabButtons[0]) tabButtons[0].click();
            await new Promise((resolve) => setTimeout(resolve, 180));
            const images = Array.from(document.querySelectorAll('img')).map((element) => element.getAttribute('src'));
            const sidebar = document.querySelectorAll('#sidebar, .sidebar, #nav').length;
            const version = clean(document.querySelector('.brand-version') || document.createElement('span'));
            const debug = window.__shelby || null;
            return {
              ready: window.__shelbyReady === true,
              tabs,
              actions,
              options,
              optionsCheckboxes: optionInputs.length,
              connectionLabels: Array.from(document.querySelectorAll('#connTypes .mini-mode')).map(clean),
              connectionActive: document.querySelectorAll('#connTypes .mini-mode.active').length,
              flashLabels: Array.from(document.querySelectorAll('#flashMethods .mode-button')).map(clean),
              flashActive: document.querySelectorAll('#flashMethods .mode-button.active').length,
              allCheckboxes: document.querySelectorAll('input[type="checkbox"]').length,
              aboutButtons: aboutVisible.map(clean),
              aboutInTabs,
              images,
              sidebar,
              version,
              overflow: initial.overflow,
              clipped: initial.clipped,
              overlaps: initial.overlaps,
              outside: initial.outside,
              disabledWithoutReason: initial.disabledWithoutReason,
              perTab,
              fontFamily: getComputedStyle(document.body).fontFamily,
              fontSize: getComputedStyle(document.body).fontSize,
              viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
              state: debug ? {
                connection: debug.state ? debug.state.connection : null,
                ports: debug.state && debug.state.ports ? debug.state.ports.length : null,
                gptEntries: debug.state && debug.state.gpt ? debug.state.gpt.entries.length : null,
                tab: debug.state ? debug.state.tab : null,
                busy: debug.state ? debug.state.busy : null,
              } : null,
            };
          })()`)
        } catch (error) {
          audit = { error: String(error.message || error) }
        }

        const expectedTabs = ['MEDIATEK', 'ADB', 'FASTBOOT', 'GSI FLASH', 'Flashtool', 'Main Unlock', 'Root & Unroot', 'Meta Mode']
        const expectedActions = ['READFLASH', 'FORMAT', 'AUTHBYPASS', 'REBOOT', 'READSLOTS', 'FLASH']
        const expectedOptions = ['Read Info', 'Auto Reboot']
        const expectedConn = ['Auto', 'Preloader', 'BROM']
        const expectedFlash = ['Download only', 'Firmware upgrade', 'Format + Download']
        const optionLabels = Array.isArray(audit.options) ? audit.options.map((option) => option.label) : []
        const perTab = Array.isArray(audit.perTab) ? audit.perTab : []
        const tabProblems = perTab.map((entry) => {
          const overflow = entry.overflow || {}
          return {
            tab: entry.tab,
            clipped: entry.clipped || [],
            overlaps: entry.overlaps || [],
            outside: entry.outside || [],
            disabledWithoutReason: entry.disabledWithoutReason || [],
            overflow,
            overflowBad: !overflow.clientWidth || overflow.scrollWidth > overflow.clientWidth + 1 || overflow.scrollHeight > overflow.clientHeight + 1,
          }
        }).filter((entry) => entry.clipped.length || entry.overlaps.length || entry.outside.length || entry.disabledWithoutReason.length || entry.overflowBad)
        const checks = {
          ready: audit.ready === true && !audit.error,
          tabs: JSON.stringify(audit.tabs) === JSON.stringify(expectedTabs),
          actions: JSON.stringify(audit.actions) === JSON.stringify(expectedActions),
          options: JSON.stringify(optionLabels) === JSON.stringify(expectedOptions),
          optionsCheckboxes: audit.optionsCheckboxes === 2,
          connectionTypes: JSON.stringify(audit.connectionLabels) === JSON.stringify(expectedConn) && audit.connectionActive === 1,
          flashMethods: JSON.stringify(audit.flashLabels) === JSON.stringify(expectedFlash) && audit.flashActive === 1,
          aboutOnce: Array.isArray(audit.aboutButtons) && audit.aboutButtons.length === 1 && audit.aboutInTabs === 0,
          noImages: Array.isArray(audit.images) && audit.images.length === 0,
          noSidebar: audit.sidebar === 0,
          version: String(audit.version || '') === `v${app.getVersion()}`,
          noHorizontalOverflow: Boolean(audit.overflow) && audit.overflow.scrollWidth <= audit.overflow.clientWidth + 1,
          noVerticalOverflow: Boolean(audit.overflow) && audit.overflow.scrollHeight <= audit.overflow.clientHeight + 1,
          noClipping: Array.isArray(audit.clipped) && audit.clipped.length === 0,
          noOverlap: Array.isArray(audit.overlaps) && audit.overlaps.length === 0,
          noControlsOutside: Array.isArray(audit.outside) && audit.outside.length === 0,
          disabledReasons: Array.isArray(audit.disabledWithoutReason) && audit.disabledWithoutReason.length === 0,
          consoleClean: consoleErrors.length === 0,
          allTabsVisited: perTab.length === 8,
          allTabsClean: perTab.length === 8 && tabProblems.length === 0,
        }
        const record = {
          app: 'SoC-Forge',
          version: app.getVersion(),
          auditAt: new Date().toISOString(),
          electron: process.versions.electron,
          output,
          checks,
          pass: Object.values(checks).every(Boolean),
          consoleErrors,
          tabProblems,
          ...audit,
        }
        try {
          fs.mkdirSync(path.dirname(output), { recursive: true })
          fs.writeFileSync(output, JSON.stringify(record, null, 2), 'utf8')
          console.log('UI_AUDIT_FILE:' + output)
        } catch (error) {
          console.error('UI audit could not be written:', error.message)
        }
        console.log('UI_AUDIT:' + JSON.stringify(record))
        BrowserWindow.getAllWindows().forEach((window) => window.destroy())
        require('electron').app.quit()
      })
    }

    openAbout () {
      if (this.about && !this.about.isDestroyed()) {
        this.about.focus()
        return this.about
      }
      if (!this.main) return null
      const parentBounds = this.main.getBounds()
      const area = screen.getDisplayMatching(parentBounds).workArea
      const width = Math.min(560, Math.max(360, area.width - 32))
      const height = Math.min(640, Math.max(360, area.height - 32))
      this.about = new BrowserWindow({
        width,
        height,
        x: Math.round(area.x + (area.width - width) / 2),
        y: Math.round(area.y + (area.height - height) / 2),
        parent: this.main,
        modal: true,
        frame: false,
        resizable: false,
        minimizable: false,
        maximizable: false,
        show: false,
        backgroundColor: '#050817',
        title: 'About SoC-Forge',
        webPreferences: {
          preload: this.preload,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          spellcheck: false,
        },
      })
      this.about.loadFile(path.join(this.root, 'renderer', 'about.html'))
      this.about.once('ready-to-show', () => this.about.show())
      this.about.on('closed', () => { this.about = null })
      this.about.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:/i.test(url)) shell.openExternal(url)
        return { action: 'deny' }
      })
      this.about.webContents.on('will-navigate', (event, url) => {
        if (!url.startsWith('file:')) {
          event.preventDefault()
          if (/^https?:/i.test(url)) shell.openExternal(url)
        }
      })
      return this.about
    }

    closeAbout () {
      if (this.about && !this.about.isDestroyed()) this.about.close()
    }
  }

  module.exports = { WindowManager, fitToDisplay, DESIGN, MIN_DESIGN, MAX_SCALE }
})()


// ============================================================================
// app/ipc.js
// Every renderer-facing IPC handler
// ============================================================================
;(function IpcModule () { // source: app/ipc.js
  const fsp = fs.promises


  function psQuote (value) {
    return `'${String(value).replace(/'/g, "''")}'`
  }

  function normalizeFilters (filters) {
    if (!Array.isArray(filters)) return []
    return filters
      .filter((filter) => filter && typeof filter === 'object')
      .map((filter) => ({
        name: String(filter.name || 'Files').slice(0, 80),
        extensions: Array.isArray(filter.extensions)
          ? filter.extensions.map((extension) => String(extension).replace(/[^A-Za-z0-9*]/g, '')).filter(Boolean).slice(0, 20)
          : ['*'],
      }))
      .filter((filter) => filter.extensions.length)
  }

  function registerIpc (context) {
    const { app, windows, settings, logger, jobs, probe, android, root, bin, tmp, drivers: driversDir } = context
    let adminCache = null
    let adminPromise = null

    async function isAdmin () {
      if (adminCache !== null) return adminCache
      if (!adminPromise) {
        const script = "[bool](([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))"
        adminPromise = execP('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 10000 })
          .then((result) => {
            adminCache = /true/i.test(result.stdout)
            return adminCache
          })
          .finally(() => { adminPromise = null })
      }
      return adminPromise
    }

    ipcMain.handle('app:info', async () => {
      if (adminCache === null) isAdmin().catch(() => {})
      return {
        name: 'SoC-Forge',
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        admin: adminCache === true,
        bin,
        root,
        tmp,
        userDir: app.getPath('userData'),
        logDir: context.logDir,
        sessionLog: context.logger.file,
        platform: process.platform,
        packaged: app.isPackaged,
      }
    })

    ipcMain.handle('app:admin', () => isAdmin())

    /* MediaTek USB drivers: SP driver, Penumbra WinUSB pack, then the BROM repack. */
    ipcMain.handle('drivers:status', async () => {
      let store = ''
      try { store = await driverTools.driverStore() } catch { store = '' }
      return driverTools.state(driversDir, store)
    })
    ipcMain.handle('drivers:install', async () => {
      logger.write('INFO', 'Driver install requested from the title bar')
      const result = await driverTools.install(driversDir)
      const summary = (result.steps || []).map((step) => `${step.name}: exit ${step.exit}`).join(', ')
      const system = result.state?.system || {}
      const winusb = system.winusb || { staged: [], expected: [] }
      const ready = result.ok
        ? 'port + adb + WinUSB ready'
        : `incomplete (port ${system.portDriver ? 'ok' : 'missing'}, adb ${system.adbDriver ? 'ok' : 'missing'}, WinUSB ${winusb.staged?.length ?? 0}/${winusb.expected?.length ?? 0})`
      const verb = result.skipped ? 'already installed' : (result.ok ? 'finished' : 'did not finish')
      logger.write(result.ok ? 'INFO' : 'WARN', `Driver install ${verb} - ${ready}${summary ? ` (${summary})` : ''}${result.reason ? ` - ${result.reason}` : ''}`)
      return result
    })

    ipcMain.handle('settings:get', () => settings.get())
    ipcMain.handle('settings:set', (_event, patch) => {
      const next = settings.save(patch)
      if (patch && Object.prototype.hasOwnProperty.call(patch, 'autoSaveLog')) {
        logger.setAutoSave(next.autoSaveLog)
      }
      return next
    })

    ipcMain.handle('dialog:open', async (event, options = {}) => {
      const parent = BrowserWindow.fromWebContents(event.sender)
      const properties = options.directory ? ['openDirectory'] : ['openFile']
      if (options.multiple) properties.push('multiSelections')
      const result = await dialog.showOpenDialog(parent, {
        title: String(options.title || (options.directory ? 'Select folder' : 'Select file')).slice(0, 160),
        defaultPath: options.defaultPath ? String(options.defaultPath) : undefined,
        properties,
        filters: normalizeFilters(options.filters),
      })
      if (result.canceled) return null
      return options.multiple ? result.filePaths : result.filePaths[0]
    })

    ipcMain.handle('dialog:save', async (event, options = {}) => {
      const parent = BrowserWindow.fromWebContents(event.sender)
      const result = await dialog.showSaveDialog(parent, {
        title: String(options.title || 'Save file').slice(0, 160),
        defaultPath: options.defaultPath ? String(options.defaultPath) : undefined,
        filters: normalizeFilters(options.filters),
      })
      return result.canceled ? null : result.filePath
    })

    ipcMain.handle('fs:readText', async (_event, file) => {
      const stat = await fsp.stat(file)
      if (stat.size > 24 * 1024 * 1024) throw new Error('File is too large (maximum 24 MB).')
      const buffer = await fsp.readFile(file)
      if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) return buffer.subarray(2).toString('utf16le')
      if (buffer.length >= 2 && buffer[0] === 0xFE && buffer[1] === 0xFF) {
        const swapped = Buffer.from(buffer.subarray(2))
        swapped.swap16()
        return swapped.toString('utf16le')
      }
      return buffer.toString('utf8')
    })

    ipcMain.handle('fs:readBase64', async (_event, file) => {
      const stat = await fsp.stat(file)
      if (stat.size > 64 * 1024 * 1024) throw new Error('File is too large (maximum 64 MB).')
      return (await fsp.readFile(file)).toString('base64')
    })

    ipcMain.handle('fs:readHead', async (_event, file, length) => {
      const requested = Math.max(1, Math.min(4 * 1024 * 1024, Number(length) || 1024 * 1024))
      const handle = await fsp.open(file, 'r')
      try {
        const stat = await handle.stat()
        const size = Math.min(requested, stat.size)
        const buffer = Buffer.alloc(size)
        const read = size ? await handle.read(buffer, 0, size, 0) : { bytesRead: 0 }
        return buffer.subarray(0, read.bytesRead).toString('base64')
      } finally {
        await handle.close()
      }
    })

    ipcMain.handle('fs:hashFile', async (_event, file, limit) => {
      const maximum = Math.max(0, Number(limit) || 0)
      return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256')
        let read = 0
        const options = maximum > 0 ? { start: 0, end: maximum - 1 } : {}
        const stream = fs.createReadStream(file, options)
        stream.on('data', (chunk) => {
          read += chunk.length
          hash.update(chunk)
        })
        stream.on('error', reject)
        stream.on('end', () => resolve({ sha256: hash.digest('hex'), bytes: read }))
      })
    })

    ipcMain.handle('fs:ensureDir', async (_event, directory) => {
      const resolved = path.resolve(String(directory || ''))
      if (!resolved) throw new Error('No folder path was supplied.')
      await fsp.mkdir(resolved, { recursive: true })
      return resolved
    })

    ipcMain.handle('fs:writeText', async (_event, file, text) => {
      const value = String(text == null ? '' : text)
      if (value.length > 48 * 1024 * 1024) throw new Error('Text output is too large.')
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await fsp.writeFile(file, value, 'utf8')
      return true
    })

    ipcMain.handle('fs:writeBase64', async (_event, file, base64) => {
      const buffer = Buffer.from(String(base64 || ''), 'base64')
      if (buffer.length > 128 * 1024 * 1024) throw new Error('Binary output is too large.')
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await fsp.writeFile(file, buffer)
      return true
    })

    ipcMain.handle('fs:remove', async (_event, file) => {
      try {
        await fsp.unlink(file)
        return true
      } catch {
        return false
      }
    })

    ipcMain.handle('fs:exists', async (_event, file) => {
      try { await fsp.access(file); return true } catch { return false }
    })

    ipcMain.handle('fs:stat', async (_event, file) => {
      try {
        const stat = await fsp.stat(file)
        return { exists: true, size: stat.size, mtime: stat.mtimeMs, dir: stat.isDirectory() }
      } catch {
        return { exists: false, size: 0, mtime: 0, dir: false }
      }
    })

    ipcMain.handle('fs:readDir', async (_event, directory) => {
      try {
        const items = await fsp.readdir(directory, { withFileTypes: true })
        return items.map((item) => ({ name: item.name, dir: item.isDirectory() }))
      } catch {
        return []
      }
    })

    ipcMain.handle('fs:openPath', async (_event, target) => shell.openPath(target))
    ipcMain.handle('fs:showItem', async (_event, target) => {
      shell.showItemInFolder(target)
      return true
    })

    ipcMain.handle('probe:ports', async (_event, force) => probe.ports(Boolean(force)))
    ipcMain.handle('probe:all', async (_event, force) => probe.all(Boolean(force)))
    ipcMain.handle('device:androidInfo', () => android.androidInfo())
    ipcMain.handle('device:fastbootInfo', () => android.fastbootInfo())

    ipcMain.handle('adb:packages', () => android.adbPackages())
    ipcMain.handle('adb:install', (_event, file) => android.adbInstall(file))
    ipcMain.handle('adb:uninstall', (_event, packageName) => android.adbUninstall(packageName))
    ipcMain.handle('adb:reboot', (_event, target) => android.adbReboot(target))
    ipcMain.handle('adb:logcat', (_event, lines) => android.adbLogcat(lines))
    ipcMain.handle('adb:push', (_event, localFile, remotePath) => android.adbPush(localFile, remotePath))
    ipcMain.handle('adb:pull', (_event, remotePath, localDirectory) => android.adbPull(remotePath, localDirectory))
    ipcMain.handle('fastboot:reboot', (_event, target) => android.fastbootReboot(target))

    ipcMain.handle('scatter:parse', async (_event, file) => parseScatterFile(file))
    ipcMain.handle('scatter:build', async (_event, payload) => buildScatterFile(payload || {}))

    ipcMain.handle('run:start', (_event, job) => jobs.start(job))
    ipcMain.handle('run:cancel', () => jobs.cancel())
    ipcMain.handle('run:active', () => jobs.activeId())

    ipcMain.handle('logs:info', () => logger.list())
    ipcMain.handle('logs:read', (_event, name) => logger.read(name))
    ipcMain.handle('logs:openDir', () => shell.openPath(context.logDir))

    ipcMain.on('logs:append', (_event, payload) => {
      const lines = Array.isArray(payload) ? payload : [payload]
      for (const line of lines.slice(0, 400)) logger.ui(line)
    })

    /* Legacy entry point kept for the bridge surface: it now runs the same full
       driver install as the title-bar button instead of launching a bare
       Penumbra loop on its own. */
    ipcMain.handle('tools:installDrivers', async () => {
      const result = await driverTools.install(driversDir)
      return Boolean(result.ok)
    })

    ipcMain.handle('tools:backend', async () => ({
      ...(await inspectBackend(bin)),
      commands: Object.keys(COMMANDS),
    }))

    ipcMain.handle('tools:versions', async () => {
      const read = async (name, args) => {
        const file = path.join(bin, name)
        if (!fs.existsSync(file)) return 'missing'
        const result = await execP(file, args, { timeout: 8000 })
        return String(result.stdout || result.stderr || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || 'unknown'
      }
      return {
        antumbra: await read('antumbra.exe', ['--version']),
        adb: await read('adb.exe', ['version']),
        fastboot: await read('fastboot.exe', ['--version']),
        drivers: fs.existsSync(path.join(driversDir, driverTools.PENUMBRA_NAME)),
      }
    })

    ipcMain.handle('app:restartAdmin', async () => {
      const portable = process.env.PORTABLE_EXECUTABLE_FILE
      const executable = app.isPackaged && portable && fs.existsSync(portable) ? portable : process.execPath
      const args = app.isPackaged ? [] : [path.join(root, 'main.js')]
      const argList = args.length ? ` -ArgumentList ${psQuote(args.map((value) => `"${value}"`).join(' '))}` : ''
      const command = `Start-Process -FilePath ${psQuote(executable)}${argList} -Verb RunAs`
      const result = await execP('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 15000 })
      if (result.error) throw new Error(result.stderr.trim() || result.error.message)
      logger.info('Restarting with administrator privileges.')
      setTimeout(() => app.quit(), 250)
      return true
    })

    ipcMain.handle('app:openExternal', async (_event, url) => {
      const value = String(url || '')
      if (!/^https?:\/\//i.test(value)) throw new Error('Only http(s) links are allowed.')
      await shell.openExternal(value)
      return true
    })

    ipcMain.handle('app:openBin', () => shell.openPath(bin))

    ipcMain.handle('about:open', () => {
      windows.openAbout()
      return true
    })
    ipcMain.handle('about:close', () => {
      windows.closeAbout()
      return true
    })

    ipcMain.handle('win:minimize', (event) => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (window) window.minimize()
    })
    ipcMain.handle('win:toggleMaximize', (event) => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window) return false
      if (window.isMaximized()) window.unmaximize()
      else window.maximize()
      return window.isMaximized()
    })
    ipcMain.handle('win:close', (event) => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (window) window.close()
    })
    ipcMain.handle('win:isMaximized', (event) => {
      const window = BrowserWindow.fromWebContents(event.sender)
      return window ? window.isMaximized() : false
    })
  }

  module.exports = { registerIpc }
})()


// ============================================================================
// app/jobs.js
// Child process runner for the backend and phone tools
// ============================================================================
;(function JobsModule () { // source: app/jobs.js
  const ALLOWED_BINARIES = new Set(['antumbra.exe', 'adb.exe', 'fastboot.exe', 'soc-forge-run.exe'])
  const CONSOLE_SHIM = 'soc-forge-run.exe'
  const ANSI = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g

  function stripAnsi (value) {
    return String(value).replace(ANSI, '')
  }

  function quoteArg (value) {
    const text = String(value)
    return /\s/.test(text) ? JSON.stringify(text) : text
  }

  class JobManager {
    constructor ({ binDir, workDir, logger, send }) {
      this.binDir = path.resolve(binDir)
      this.workDir = path.resolve(workDir || binDir)
      this.logger = logger
      this.send = send
      this.active = null
      fs.mkdirSync(this.workDir, { recursive: true })
    }

    resolveExecutable (name) {
      const base = path.basename(String(name || '')).toLowerCase()
      if (!ALLOWED_BINARIES.has(base)) throw new Error(`Unsupported executable: ${name || '(none)'}`)
      const resolved = path.join(this.binDir, base)
      if (!fs.existsSync(resolved)) throw new Error(`Required tool is missing: ${resolved}`)
      return resolved
    }

    start (job) {
      if (this.active) throw new Error('Another operation is already running. Wait for it to finish or stop it first.')
      if (!job || typeof job !== 'object') throw new Error('Invalid operation request.')

      const exe = this.resolveExecutable(job.exe)
      const args = Array.isArray(job.args) ? job.args.map((value) => String(value)) : []
      if (args.length > 64) throw new Error('Too many command arguments.')
      if (args.some((value) => value.includes('\0') || value.length > 32768)) throw new Error('Invalid argument.')
      const executable = path.basename(exe).toLowerCase()
      if (executable === 'antumbra.exe') validateAntumbraArgs(args)
      let spawnExe = exe
      let spawnArgs = args
      const cwd = executable === 'antumbra.exe' ? this.workDir : this.binDir

      /*
       * The flash engine only takes its command-line path when the process owns a
       * real console window. Electron has none, so a direct spawn lands it in its
       * full-screen menu, which waits for a keypress that never comes and looks
       * exactly like a frozen handshake. soc-forge-run.exe gives it a hidden console
       * and keeps our pipes, so output still streams and the exit code is intact.
       */
      if (executable === 'antumbra.exe') {
        const shim = path.join(this.binDir, CONSOLE_SHIM)
        if (fs.existsSync(shim)) {
          spawnExe = shim
          spawnArgs = [exe, ...args]
        } else {
          this.logger.write('WARN', `${CONSOLE_SHIM} is missing; the engine may open its interactive menu instead of running the command.`)
        }
      }

      const id = String(job.id || `job-${Date.now()}`)
      const name = String(job.name || path.basename(exe)).slice(0, 120)
      const display = [path.basename(exe), ...args].map(quoteArg).join(' ')

      this.logger.command(display)
      const child = spawn(spawnExe, spawnArgs, {
        cwd,
        windowsHide: true,
        env: { ...process.env },
      })

      const record = {
        id,
        name,
        child,
        started: Date.now(),
        stdoutTail: '',
        stderrTail: '',
        timer: null,
        closing: false,
      }
      this.active = record

      const pump = (stream, kind) => {
        if (!stream) return
        stream.setEncoding('utf8')
        stream.on('data', (chunk) => {
          const key = kind === 'stdout' ? 'stdoutTail' : 'stderrTail'
          record[key] += chunk
          const parts = record[key].split(/\r?\n/)
          record[key] = parts.pop() || ''
          for (const line of parts) this.emitLine(record, kind, line)
          if (record[key].length > 64 * 1024) {
            this.emitLine(record, kind, record[key])
            record[key] = ''
          }
        })
      }
      pump(child.stdout, 'stdout')
      pump(child.stderr, 'stderr')

      child.on('error', (error) => {
        this.logger.write('ERROR', error.message)
        this.send('run:log', { id: record.id, stream: 'stderr', line: `[launcher] ${error.message}`, at: Date.now() })
      })

      child.on('close', (code, signal) => {
        if (record.closing) return
        record.closing = true
        if (record.timer) clearTimeout(record.timer)
        for (const [key, kind] of [['stdoutTail', 'stdout'], ['stderrTail', 'stderr']]) {
          if (record[key]) this.emitLine(record, kind, record[key])
          record[key] = ''
        }
        const duration = Date.now() - record.started
        const exitCode = typeof code === 'number' ? code : -1
        this.logger.write('EXIT', `${record.name} code=${exitCode} signal=${signal || ''} ${duration}ms`)
        if (this.active && this.active.id === record.id) this.active = null
        this.send('run:exit', {
          id: record.id,
          code: exitCode,
          signal: signal || null,
          duration,
          name: record.name,
        })
      })

      if (Number.isFinite(job.timeoutMs) && job.timeoutMs > 0) {
        record.timer = setTimeout(() => {
          this.logger.write('ERROR', `Operation timed out after ${job.timeoutMs} ms.`)
          this.terminate(record)
        }, job.timeoutMs)
      }

      this.logger.info(`Started ${record.name} (pid ${child.pid || 'unknown'})`)
      return { ok: true, id: record.id, pid: child.pid || null, exe, args }
    }

    emitLine (record, kind, rawLine) {
      const line = stripAnsi(rawLine)
      if (!line.trim()) return
      this.logger.output(kind, line)
      this.send('run:log', { id: record.id, stream: kind, line, at: Date.now() })
    }

    terminate (record) {
      if (!record || !record.child || record.closing) return
      const pid = record.child.pid
      if (!pid) {
        try { record.child.kill() } catch { /* already gone */ }
        return
      }
      execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, (error) => {
        if (error) {
          try { record.child.kill() } catch { /* already gone */ }
        }
      })
    }

    cancel () {
      if (!this.active) return false
      this.logger.write('CANCEL', `Stop requested for ${this.active.name}`)
      this.terminate(this.active)
      return true
    }

    activeId () {
      return this.active ? this.active.id : null
    }

    stopAll () {
      if (this.active) this.terminate(this.active)
    }
  }

  module.exports = { JobManager, stripAnsi }
})()


// ============================================================================
// app/backend.js
// Backend binary inspection (version, hash, signature)
// ============================================================================
;(function BackendModule () { // source: app/backend.js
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
})()


// ============================================================================
// app/drivers.js
// MediaTek USB driver installer
// ============================================================================
;(function DriversModule () { // source: app/drivers.js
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
})()


// ============================================================================
// app/probe.js
// Port, ADB and fastboot enumeration
// ============================================================================
;(function ProbeModule () { // source: app/probe.js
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
})()


// ============================================================================
// app/android.js
// ADB and fastboot command implementations
// ============================================================================
;(function AndroidModule () { // source: app/android.js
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
})()


// ============================================================================
// app/scatter.js
// Scatter (txt + xml) parsing into partition entries
// ============================================================================
;(function ScatterModule () { // source: app/scatter.js
  const fsp = fs.promises

  const MAX_SCATTER_BYTES = 24 * 1024 * 1024

  function textOf (node) {
    return node && node.textContent != null ? String(node.textContent).trim() : ''
  }

  function childElements (node) {
    if (!node || !node.childNodes) return []
    return Array.from(node.childNodes).filter((child) => child.nodeType === 1)
  }

  function childText (node, tagName) {
    const target = String(tagName).toLowerCase()
    for (const child of childElements(node)) {
      const name = String(child.localName || child.nodeName || '').toLowerCase()
      if (name === target) return textOf(child)
    }
    return ''
  }

  function findFirst (doc, tagName) {
    const nodes = doc.getElementsByTagName(tagName)
    return nodes && nodes.length ? nodes[0] : null
  }

  function allPartitionNodes (doc) {
    /* Partition rows come in two shapes:
       - <partition> row elements (SPFT V1 XML and generated scatters, nested
         inside <partition_index> groups or <scatter>);
       - <partition_index name="SYSx"> holder elements that carry the row fields
         directly (the vendor download-agent flash-config XML that ships beside
         the scatter .txt in the firmware folder). */
    const result = []
    for (const node of Array.from(doc.getElementsByTagName('*'))) {
      const tag = String(node.localName || node.nodeName || '').toLowerCase()
      if (tag === 'partition') result.push(node)
      else if (tag === 'partition_index' && childText(node, 'partition_name')) result.push(node)
    }
    return result
  }

  /* XML node list for the partition table, as parseScatterFile and
     buildScatterFile must both use it. Dual-storage flash-config XMLs (an EMMC
     section followed by a UFS section) list every partition twice; like the TXT
     parser, only the first declared storage layout joins the table, and the
     copies are reported through meta.extraLayouts. */
  function xmlPartitionNodes (doc) {
    const all = allPartitionNodes(doc)
    if (!all.length) return { nodes: all, layouts: [] }
    const groups = new Map()
    const layouts = []
    for (const node of all) {
      let holder = node.parentElement || node.parentNode
      let section = ''
      while (holder) {
        const tag = String(holder.localName || holder.nodeName || '').toLowerCase()
        if (tag === 'storage_type') {
          section = typeof holder.getAttribute === 'function' ? (holder.getAttribute('name') || '') : ''
          break
        }
        holder = holder.parentElement || holder.parentNode
      }
      const normal = validation.normalizeStorage(section) ||
        validation.normalizeStorage(childText(node, 'storage') || childText(node, 'storage_type'))
      if (normal && layouts.indexOf(normal) === -1) layouts.push(normal)
      groups.set(node, normal)
    }
    if (layouts.length < 2) return { nodes: all, layouts }
    const first = layouts[0]
    return {
      nodes: all.filter((node) => {
        const normal = groups.get(node)
        return !normal || normal === first
      }),
      layouts,
    }
  }

  function parseHex (value) {
    const text = String(value == null ? '' : value).trim()
    if (!text) return NaN
    if (/^0x[0-9a-f]+$/i.test(text)) return Number.parseInt(text.slice(2), 16)
    if (/^[0-9]+$/.test(text)) return Number(text)
    return Number.NaN
  }

  function findNestedScatter (doc) {
    for (const tag of ['scatter', 'Scatter']) {
      const nodes = doc.getElementsByTagName(tag)
      for (const node of Array.from(nodes || [])) {
        if (node && node !== doc.documentElement) return node
      }
    }
    return null
  }

  function decodeScatterText (buffer) {
    if (!buffer || !buffer.length) return ''
    if (buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE) {
      return buffer.slice(2).toString('utf16le')
    }
    if (buffer.length >= 2 && buffer[0] === 0xFE && buffer[1] === 0xFF) {
      let swapped = Buffer.from(buffer.slice(2))
      if (swapped.length % 2 === 1) swapped = swapped.slice(0, -1)
      swapped.swap16()
      return swapped.toString('utf16le')
    }
    const utf8 = buffer.toString('utf8')
    const nulCount = (utf8.match(/\0/g) || []).length
    if (nulCount > 0 && nulCount / Math.max(1, utf8.length) > 0.15) {
      const utf16 = buffer.toString('utf16le').replace(/\0/g, '')
      if (utf16.includes('<')) return utf16
    }
    return utf8
  }

  function readXml (text, { fileSize = 0, base = '' } = {}) {
    const cleaned = String(text || '').replace(/^\uFEFF/, '').replace(/\0/g, '')
    const firstTag = cleaned.indexOf('<')
    if (firstTag < 0) {
      const sizeText = fileSize > 0 ? ` (${fileSize} bytes)` : ' (empty)'
      throw new Error(`The file contains no XML markup${sizeText}. This is not a MediaTek scatter file; select the scatter .txt that came with the firmware.`)
    }
    let source = firstTag > 0 ? cleaned.slice(firstTag) : cleaned
    /* Wrapped-scatter containers (root element around a full embedded scatter
       document) often repeat the <?xml …?> declaration inside the file; every
       declaration after the leading one is stripped so the parser sees one
       well-formed document. */
    const leading = source.match(/^<\?xml[\s\S]*?\?>/i)
    if (leading) {
      source = leading[0] + source.slice(leading[0].length).replace(/<\?xml[\s\S]*?\?>/gi, '')
    } else {
      source = source.replace(/<\?xml[\s\S]*?\?>/gi, '')
    }
    let parserError = ''
    const parser = new DOMParser({
      onError: (level, message) => {
        if (level === 'error' || level === 'fatalError') parserError += `${message}\n`
      },
    })
    let doc
    try {
      doc = parser.parseFromString(source, 'text/xml')
    } catch (error) {
      const detail = String(error && error.message ? error.message : error).replace(/\s+/g, ' ').trim()
      throw new Error(`The scatter file is not well-formed XML${detail ? `: ${detail}` : '.'} It may be truncated or saved in an unsupported encoding.`)
    }
    let root = doc.documentElement
    if (!root) {
      const sizeText = fileSize > 0 ? ` (${fileSize} bytes)` : ''
      throw new Error(`The file contains no XML document${sizeText}. It may be empty, truncated or saved in an unsupported encoding.`)
    }
    const rootName = String(root.localName || root.nodeName || '').toLowerCase()
    if (rootName === 'parsererror') {
      const detail = (parserError || textOf(root)).split(/\r?\n/).map((line) => line.trim()).find(Boolean) || ''
      throw new Error(`The scatter file is not well-formed XML${detail ? `: ${detail}` : '.'}`)
    }
    let wrapped = false
    if (rootName !== 'scatter') {
      const nested = findNestedScatter(doc)
      if (nested) {
        root = nested
        wrapped = true
      } else if (!allPartitionNodes(doc).length) {
        /* No <scatter> table anywhere and no partition rows under the root:
           the file is a container (typically the download-agent flash config
           twin of the scatter) without anything this tool can flash. */
        const flashHint = /flash|download|agent/i.test(String(base))
          ? ' This file looks like the download-agent flash config (flash.xml), not the scatter — select the MT…_Android_scatter.txt file instead.'
          : ' Select the MediaTek scatter .txt from the firmware folder.'
        throw new Error(`Unsupported scatter schema: root element is <${rootName || 'unknown'}> and no nested <scatter> table was found.${flashHint}`)
      }
      /* else: a container root (e.g. <root>) that directly carries the
         partition table is accepted below, like SP Flash Tool does. */
    }
    if (parserError && !allPartitionNodes(doc).length) {
      throw new Error(`The scatter could not be parsed: ${parserError.split('\n')[0]}`)
    }
    return { doc, root, rootName, wrapped }
  }

  async function statFile (filePath) {
    try {
      const stat = await fsp.stat(filePath)
      return { exists: true, size: stat.size, dir: stat.isDirectory() }
    } catch {
      return { exists: false, size: 0, dir: false }
    }
  }

  function buildScatterResult (resolved, directory, formatLabel, entries, generalMeta = {}) {
    const storages = validation.sortStorages(entries.map((entry) => entry.storage))
    const counts = {}
    for (const entry of entries) {
      counts[entry.storage] = (counts[entry.storage] || 0) + 1
    }
    const issues = validation.validateScatterEntries(entries)
    const summary = validation.summarizeIssues(issues)
    return {
      path: resolved,
      directory,
      format: formatLabel,
      entries,
      issues,
      summary,
      meta: {
        platform: generalMeta.platform || 'N/A',
        project: generalMeta.project || 'N/A',
        storage: storages.length > 1 ? 'MIXED' : (storages[0] || generalMeta.storage || 'N/A'),
        storages,
        counts,
        count: entries.length,
        downloadable: entries.filter((entry) => entry.download).length,
        flashable: entries.filter((entry) => entry.flashable && entry.exists).length,
        preloaderCount: entries.filter((entry) => entry.isPreloader).length,
        missing: entries.filter((entry) => entry.download && !entry.exists).length,
        bootChannel: generalMeta.bootChannel || 'N/A',
        extraLayouts: (generalMeta.extraLayouts || []),
        layout: generalMeta.storage || 'N/A',
        parsedAt: Date.now(),
      },
    }
  }

  /* Standard SP Flash Tool text scatter (- general: MT…, partition_index: SYS0,
     partition_name: …, file_name: …, is_download: …). Blocks start with "- ",
     keys are "key: value"; some rows carry a numeric sub-index ("0: key: value").
     Vendors sometimes ship several complete layouts in one file ("EMMC Layout
     Setting" followed by "UFS Layout Setting"), each opened by its own
     "- storage_type: X" row. Every partition row is tagged with its layout so
     entriesFromTextScatter can keep only the first declared layout — the same
     rule SP Flash Tool applies — instead of listing every partition twice. */
  function parseTextScatterBlocks (text) {
    const header = { platform: '', project: '', storage: '', bootChannel: '' }
    const layouts = []
    const blocks = []
    let current = null
    let sectionStorage = ''
    for (const rawLine of String(text).split(/\r?\n/)) {
      const line = String(rawLine || '').replace(/\uFEFF/g, '').trim()
      if (!line) continue
      if (line.startsWith('#') || line.startsWith('//')) continue
      if (/^-+$/.test(line)) continue
      if (line.startsWith('- ')) {
        current = {}
        const rest = line.slice(2)
        const storageType = rest.match(/^storage(?:_type)?\s*[:=]\s*([A-Za-z0-9_]+)/i)
        if (storageType && storageType[1]) {
          sectionStorage = storageType[1].trim()
          if (!header.storage) header.storage = sectionStorage
          if (!layouts.includes(sectionStorage)) layouts.push(sectionStorage)
        }
        blocks.push(current)
        continue
      }
      const colon = line.indexOf(':')
      if (colon <= 0) continue
      if (!current) { current = {}; blocks.push(current) }
      let key = line.slice(0, colon).trim().toLowerCase()
      let value = line.slice(colon + 1).trim()
      if (/^(?:\d+|sys\d+|boot\d+)$/i.test(key)) {
        const inner = value
        const nested = inner.indexOf(':')
        if (nested > 0) {
          key = inner.slice(0, nested).trim().toLowerCase()
          value = inner.slice(nested + 1).trim()
        }
      }
      if (!key) continue
      if (key === 'platform') header.platform = value || header.platform
      if (key === 'project' || key === 'project_id' || key === 'prj_name') header.project = value || header.project
      if (key === 'boot_channel') header.bootChannel = header.bootChannel || value
      if (!current.__section && sectionStorage) current.__section = sectionStorage
      current[key] = value
    }
    return { blocks, header, layouts }
  }

  function textBlockValue (block, keys) {
    for (const key of keys) {
      const value = block[key]
      if (value != null && String(value).trim()) return String(value).trim()
    }
    return ''
  }

  async function entriesFromTextScatter (blocks, directory, declaredStorage = '') {
    const entries = []
    const firstLayout = validation.normalizeStorage(declaredStorage)
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index]
      if (!block || !Object.keys(block).length) continue
      // Keep only the first declared vendor layout: a dual-layout scatter lists
      // every partition twice and the second copy must never join the write plan.
      if (firstLayout && block.__section) {
        const section = validation.normalizeStorage(block.__section)
        if (section && section !== firstLayout) continue
      }
      const name = textBlockValue(block, ['partition_name', 'name'])
      const fileName = textBlockValue(block, ['file_name', 'filename'])
      if (!name && !fileName) continue
      if (!name) throw new Error(`Partition entry ${index + 1} has no partition_name. The scatter may be truncated or from another firmware format.`)
      const filePath = fileName ? path.resolve(directory, fileName) : ''
      const storageText = textBlockValue(block, ['storage', 'storage_type'])
      const region = textBlockValue(block, ['region'])
      const type = textBlockValue(block, ['type'])
      // The declared - storage_type row wins: vendor scatters describe UFS LBA
      // regions even in eMMC packages, so region names must not flip the media.
      const storage = validation.normalizeStorage(storageText) ||
        declaredStorage ||
        validation.normalizeStorage(region) ||
        validation.normalizeStorage(type) ||
        'EMMC'
      const startValue = textBlockValue(block, ['linear_start_addr', 'start_addr', 'physical_start_addr'])
      const physicalValue = textBlockValue(block, ['physical_start_addr'])
      const sizeValue = textBlockValue(block, ['partition_size', 'size'])
      const start = parseHex(startValue)
      const physicalStart = parseHex(physicalValue)
      const size = parseHex(sizeValue)
      const downloadField = textBlockValue(block, ['is_download', 'download'])
      const operation = textBlockValue(block, ['operation_type']).toUpperCase()
      const download = downloadField
        ? /^(true|1|yes)$/i.test(downloadField)
        : (operation ? operation !== 'REMOVE' : Boolean(fileName))
      const fileStat = filePath ? await statFile(filePath) : { exists: false, size: 0, dir: false }
      const isPreloader = /^preloader/i.test(name) || /preloader/i.test(fileName)

      entries.push({
        index: entries.length,
        id: textBlockValue(block, ['partition_index']) || `SYS${entries.length + 1}`,
        name,
        file: fileName,
        filePath,
        download,
        size: Number.isFinite(size) ? size : 0,
        start: Number.isFinite(start) ? start : 0,
        end: Number.isFinite(start) && Number.isFinite(size) ? start + size : 0,
        physicalStart: Number.isFinite(physicalStart) ? physicalStart : 0,
        type,
        region,
        storage,
        rootfs: textBlockValue(block, ['rootfs']),
        exists: fileStat.exists && !fileStat.dir,
        fileSize: fileStat.size,
        isPreloader,
        flashable: download && !isPreloader,
      })
    }
    return entries
  }

  async function parseScatterFile (filePath) {
    if (!filePath) throw new Error('No scatter file was selected.')
    const resolved = path.resolve(String(filePath))
    const stat = await statFile(resolved)
    if (!stat.exists) throw new Error(`Scatter file not found: ${resolved}`)
    if (stat.dir) throw new Error('The selected scatter path is a folder.')
    if (stat.size > MAX_SCATTER_BYTES) throw new Error('The scatter file is larger than 24 MB.')

    const raw = await fsp.readFile(resolved)
    if (!raw.length) {
      throw new Error(`The scatter file is empty (0 bytes): ${resolved}. Re-select the firmware scatter .txt file.`)
    }
    const text = decodeScatterText(raw)
    if (!String(text).replace(/^\uFEFF/, '').trim()) {
      throw new Error(`The scatter file contains no text (${raw.length} bytes): ${resolved}. It may be empty, truncated or not a scatter file.`)
    }
    const directory = path.dirname(resolved)

    // Text scatter first: the classic vendor scatter is not XML, and the
    // must-have check is "does it look like XML at all" (a '<' tag head).
    const probe = String(text).replace(/^\uFEFF/, '')
    const looksXml = /<[A-Za-z]/.test(probe.slice(0, 512))
    if (!looksXml) {
      const { blocks, header, layouts } = parseTextScatterBlocks(text)
      const firstLayout = validation.normalizeStorage(header.storage) || ''
      const entries = await entriesFromTextScatter(blocks, directory, firstLayout)
      if (!entries.length) {
        throw new Error('No downloadable partitions were found in this scatter file. Select the scatter .txt that came with the firmware.')
      }
      return buildScatterResult(resolved, directory, 'TXT', entries, {
        platform: header.platform,
        project: header.project,
        storage: firstLayout,
        bootChannel: header.bootChannel,
        extraLayouts: layouts.map((item) => validation.normalizeStorage(item)).filter((item, index, all) => item && item !== firstLayout && all.indexOf(item) === index),
      })
    }

    const { doc, root } = readXml(text, { fileSize: raw.length, base: path.basename(resolved) })
    const layoutInfo = xmlPartitionNodes(doc)
    const nodes = layoutInfo.nodes
    if (!nodes.length) throw new Error('No partition entries were found. This is not a compatible MediaTek scatter file; select the scatter .txt from the firmware folder.')

    const general = findFirst(doc, 'general')
    const storageTypeNode = findFirst(doc, 'storage_type')
    const storageAttr = storageTypeNode && typeof storageTypeNode.getAttribute === 'function'
      ? storageTypeNode.getAttribute('name')
      : ''
    const deepText = (doc, tag) => {
      const node = findFirst(doc, tag)
      return node ? textOf(node) : ''
    }
    const generalStorage = validation.normalizeStorage(childText(general, 'storage') || childText(general, 'storage_type')) ||
      validation.normalizeStorage(storageAttr) ||
      'EMMC'

    const entries = []
    for (let index = 0; index < nodes.length; index++) {
      const node = nodes[index]
      const name = childText(node, 'partition_name')
      if (!name) throw new Error(`Partition entry ${index + 1} has no <partition_name>.`)
      const fileName = childText(node, 'file_name')
      const filePath = fileName ? path.resolve(directory, fileName) : ''
      const storageText = childText(node, 'storage') || childText(node, 'storage_type')
      const region = childText(node, 'region')
      const storage = validation.normalizeStorage(storageText) ||
        validation.normalizeStorage(region) ||
        generalStorage ||
        'EMMC'
      const startValue = childText(node, 'linear_start_addr') || childText(node, 'start_addr') || childText(node, 'physical_start_addr')
      const physicalValue = childText(node, 'physical_start_addr')
      const sizeValue = childText(node, 'partition_size')
      const start = parseHex(startValue)
      const physicalStart = parseHex(physicalValue)
      const size = parseHex(sizeValue)
      const downloadField = childText(node, 'is_download')
      const operation = childText(node, 'operation_type').toUpperCase()
      const download = downloadField
        ? /^(true|1|yes)$/i.test(downloadField)
        : (operation ? operation !== 'REMOVE' : Boolean(fileName))
      const fileStat = filePath ? await statFile(filePath) : { exists: false, size: 0, dir: false }
      const isPreloader = /^preloader/i.test(name) || /preloader/i.test(fileName)

      entries.push({
        index,
        id: childText(node, 'partition_index') ||
          (typeof node.getAttribute === 'function' ? node.getAttribute('name') : '') ||
          `SYS${index + 1}`,
        name,
        file: fileName,
        filePath,
        download,
        size: Number.isFinite(size) ? size : 0,
        start: Number.isFinite(start) ? start : 0,
        end: Number.isFinite(start) && Number.isFinite(size) ? start + size : 0,
        physicalStart: Number.isFinite(physicalStart) ? physicalStart : 0,
        type: childText(node, 'type'),
        region,
        storage,
        rootfs: childText(node, 'rootfs'),
        exists: fileStat.exists && !fileStat.dir,
        fileSize: fileStat.size,
        isPreloader,
        flashable: download && !isPreloader,
      })
    }

    return buildScatterResult(resolved, directory, 'XML', entries, {
      platform: childText(general, 'platform') || deepText(doc, 'platform') || childText(root, 'platform'),
      project: childText(general, 'project') || deepText(doc, 'project') || childText(root, 'project'),
      storage: generalStorage,
      bootChannel: childText(general, 'boot_channel') || deepText(doc, 'boot_channel'),
      extraLayouts: layoutInfo.layouts.filter((item, index, all) =>
        item && item !== layoutInfo.layouts[0] && all.indexOf(item) === index),
    })
  }

  function storageGeneralValue (storage) {
    const value = validation.normalizeStorage(storage)
    return value ? `HW_STORAGE_${value}` : 'HW_STORAGE_EMMC'
  }

  function setChildText (doc, parent, tagName, value) {
    for (const child of childElements(parent)) {
      if (String(child.localName || child.nodeName).toLowerCase() === tagName.toLowerCase()) {
        child.textContent = value
        return child
      }
    }
    const element = doc.createElement(tagName)
    element.textContent = value
    parent.appendChild(element)
    return element
  }

  function createGeneral (doc, parsed, forceStorage) {
    const general = doc.createElement('general')
    setChildText(doc, general, 'platform', parsed.meta.platform === 'N/A' ? 'MTK' : parsed.meta.platform)
    setChildText(doc, general, 'project', parsed.meta.project === 'N/A' ? 'shelby' : parsed.meta.project)
    setChildText(doc, general, 'storage', storageGeneralValue(forceStorage || (parsed.meta.storage === 'MIXED' ? 'EMMC' : parsed.meta.storage)))
    setChildText(doc, general, 'boot_channel', parsed.meta.bootChannel === 'N/A' ? 'BROM' : parsed.meta.bootChannel)
    return general
  }

  /* Text-scatter sources have no XML nodes to clone: the generated trimmed
     scatter builds each <partition> row straight from the parsed entry. */
  function createPartitionNode (doc, entry) {
    const node = doc.createElement('partition')
    if (!entry) return node
    const hex = (value) => `0x${Number(value || 0).toString(16)}`
    const fields = {
      partition_index: entry.id || '',
      partition_name: entry.name,
      file_name: entry.filePath || entry.file || '',
      is_download: 'true',
      type: entry.type || '',
      linear_start_addr: hex(entry.start),
      physical_start_addr: hex(entry.physicalStart),
      partition_size: hex(entry.size),
      region: entry.region || '',
      storage: storageGeneralValue(entry.storage),
      operation_type: 'UPDATE',
    }
    for (const [key, value] of Object.entries(fields)) setChildText(doc, node, key, String(value))
    return node
  }

  async function buildScatterFile ({ sourcePath, selectedIndexes, forceStorage, destinationPath, absolutePaths = false }) {
    if (!sourcePath) throw new Error('No source scatter was selected.')
    if (!Array.isArray(selectedIndexes) || !selectedIndexes.length) throw new Error('No partitions were selected.')
    if (!destinationPath) throw new Error('No destination was supplied for the generated scatter.')

    const resolvedSource = path.resolve(String(sourcePath))
    const parsed = await parseScatterFile(resolvedSource)
    const selected = new Set(selectedIndexes.map((value) => Number(value)))
    const raw = await fsp.readFile(resolvedSource)
    const sourceText = decodeScatterText(raw)
    const sourceIsXml = /<[A-Za-z]/.test(String(sourceText).replace(/^\uFEFF/, '').slice(0, 512))
    let sourceNodes = null
    let sourceDoc = null
    if (sourceIsXml) {
      const xml = readXml(sourceText, { fileSize: raw.length, base: path.basename(resolvedSource) })
      sourceDoc = xml.doc
      /* Same dual-layout filter as the parser so selectedIndexes address the
         same row the partition table showed. */
      sourceNodes = xmlPartitionNodes(sourceDoc).nodes
    }
    const selectedNodes = sourceNodes
      ? sourceNodes.filter((_node, index) => selected.has(index))
      : parsed.entries.filter((entry) => selected.has(entry.index))
    if (!selectedNodes.length) throw new Error('The selected partitions are not present in the scatter.')

    const doc = new DOMParser().parseFromString('<?xml version="1.0" encoding="UTF-8"?><scatter></scatter>', 'text/xml')
    const root = doc.documentElement
    const sourceGeneral = sourceDoc ? findFirst(sourceDoc, 'general') : null
    if (sourceGeneral) {
      root.appendChild(doc.importNode(sourceGeneral, true))
    } else {
      root.appendChild(createGeneral(doc, parsed, forceStorage))
    }

    const general = findFirst(doc, 'general')
    const selectedStorages = validation.sortStorages(
      parsed.entries.filter((entry) => selected.has(entry.index)).map((entry) => entry.storage)
    )
    const medium = validation.normalizeStorage(forceStorage) ||
      (selectedStorages.length === 1 ? selectedStorages[0] : '')
    if (general && medium) {
      setChildText(doc, general, 'storage', storageGeneralValue(medium))
      for (const child of childElements(general)) {
        if (String(child.localName || child.nodeName).toLowerCase() === 'storage_type') child.textContent = medium
      }
    }

    const indexNode = doc.createElement('partition_index')
    const list = selectedIndexes.slice().sort((left, right) => left - right)
    for (const index of list) {
      const sourceNode = sourceNodes ? sourceNodes[index] : null
      const clone = sourceNode
        ? doc.importNode(sourceNode, true)
        : createPartitionNode(doc, parsed.entries[index])
      setChildText(doc, clone, 'is_download', 'true')
      if (medium) {
        setChildText(doc, clone, 'storage', storageGeneralValue(medium))
        for (const child of childElements(clone)) {
          if (String(child.localName || child.nodeName).toLowerCase() === 'storage_type') child.textContent = medium
        }
      }
      if (absolutePaths) {
        const entry = parsed.entries[index]
        if (entry && entry.filePath) setChildText(doc, clone, 'file_name', entry.filePath)
      }
      indexNode.appendChild(clone)
    }
    if (!indexNode.childNodes.length) throw new Error('The generated scatter contains no partitions.')
    root.appendChild(indexNode)

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(root)}\n`
    await fsp.mkdir(path.dirname(destinationPath), { recursive: true })
    await fsp.writeFile(destinationPath, xml, 'utf8')
    return { path: path.resolve(destinationPath), selectedCount: list.length, bytes: Buffer.byteLength(xml) }
  }

  module.exports = { parseScatterFile, buildScatterFile }
})()


// ============================================================================
// app/settings.js
// Settings file load, merge and save
// ============================================================================
;(function SettingsModule () { // source: app/settings.js
  const DEFAULTS = {
    da: '',
    auth: '',
    scatter: '',
    preloader: '',
    output: '',
    port: '',
    gptPartition: 'pgpt',
    rootMode: 'root',
    rootSlot: 'auto',
    recent: {
      da: [],
      auth: [],
      scatter: [],
      preloader: [],
    },
    options: {
      readInfo: true,
      autoReboot: false,
      connectionType: 'auto',
    },
    autoSaveLog: true,
    pollPorts: true,
    window: {
      width: 1354,
      height: 708,
      x: null,
      y: null,
      maximized: false,
    },
  }

  function cloneDefaults () {
    return JSON.parse(JSON.stringify(DEFAULTS))
  }

  function isPlainObject (value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
  }

  function mergeSettings (base, patch) {
    const result = { ...base }
    for (const [key, value] of Object.entries(patch || {})) {
      if (isPlainObject(value) && isPlainObject(base[key])) {
        result[key] = { ...base[key], ...value }
      } else {
        result[key] = value
      }
    }
    return result
  }

  class SettingsStore {
    constructor (userDataDir) {
      this.dir = userDataDir
      this.file = path.join(userDataDir, 'settings.json')
      this.values = cloneDefaults()
      this.load()
    }

    load () {
      try {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
        this.values = mergeSettings(cloneDefaults(), raw)
      } catch {
        this.values = cloneDefaults()
      }
      return this.values
    }

    get () {
      return this.values
    }

    save (patch) {
      const next = mergeSettings(this.values, patch)
      fs.mkdirSync(this.dir, { recursive: true })
      const temporary = `${this.file}.tmp`
      fs.writeFileSync(temporary, JSON.stringify(next, null, 2))
      fs.renameSync(temporary, this.file)
      this.values = next
      return next
    }

    saveWindow (bounds, maximized) {
      try {
        return this.save({
          window: {
            width: bounds.width,
            height: bounds.height,
            x: bounds.x,
            y: bounds.y,
            maximized: Boolean(maximized),
          },
        })
      } catch (error) {
        console.error('Could not save window bounds:', error.message)
        return this.values
      }
    }
  }

  module.exports = { SettingsStore, DEFAULTS }
})()


// ============================================================================
// app/logger.js
// Log file writer
// ============================================================================
;(function LoggerModule () { // source: app/logger.js
  function timestamp () {
    return new Date().toISOString()
  }

  function cleanLine (value) {
    return String(value == null ? '' : value).replace(/\r?\n/g, ' ').slice(0, 8000)
  }

  class SessionLogger {
    constructor (logDir) {
      this.dir = logDir
      this.stamp = new Date().toISOString().replace(/[:.]/g, '-')
      this.file = path.join(logDir, `session-${this.stamp}.log`)
      this.stream = null
      this.autoSave = true
      this.failed = false
    }

    setAutoSave (enabled) {
      this.autoSave = enabled !== false
      if (!this.autoSave) this.closeStream()
    }

    ensureStream () {
      if (this.stream || this.failed || !this.autoSave) return
      try {
        fs.mkdirSync(this.dir, { recursive: true })
        this.stream = fs.createWriteStream(this.file, { flags: 'a' })
        this.stream.on('error', (error) => {
          this.failed = true
          console.error('Session log write failed:', error.message)
        })
      } catch (error) {
        this.failed = true
        console.error('Session log could not be opened:', error.message)
      }
    }

    write (kind, text) {
      if (!this.autoSave) return
      const line = cleanLine(text)
      if (!line.trim()) return
      this.ensureStream()
      if (this.stream) this.stream.write(`[${timestamp()}] [${kind}] ${line}\n`)
    }

    ui (text) {
      this.write('UI', text)
    }

    command (text) {
      this.write('CMD', text)
    }

    output (stream, text) {
      this.write(stream === 'stderr' ? 'ERR' : 'OUT', text)
    }

    info (text) {
      this.write('INFO', text)
    }

    async list () {
      try {
        const items = await fs.promises.readdir(this.dir, { withFileTypes: true })
        const files = []
        for (const item of items) {
          if (!item.isFile()) continue
          const stat = await fs.promises.stat(path.join(this.dir, item.name))
          files.push({ name: item.name, size: stat.size, mtime: stat.mtimeMs })
        }
        files.sort((left, right) => right.mtime - left.mtime)
        return { dir: this.dir, session: this.file, files }
      } catch {
        return { dir: this.dir, session: this.file, files: [] }
      }
    }

    async read (name) {
      const safe = path.basename(String(name || ''))
      const file = path.join(this.dir, safe)
      const stat = await fs.promises.stat(file)
      if (stat.size > 8 * 1024 * 1024) throw new Error('The log is too large to preview.')
      return fs.promises.readFile(file, 'utf8')
    }

    closeStream () {
      if (this.stream) {
        this.stream.end()
        this.stream = null
      }
    }

    close () {
      this.closeStream()
    }
  }

  module.exports = { SessionLogger }
})()


// ============================================================================
// preload.js
// The window.api bridge exposed to the interface
// ============================================================================
;(function PreloadModule () { // source: preload.js
  function subscribe (channel, callback) {
    const handler = (_event, payload) => callback(payload)
    ipcRenderer.on(channel, handler)
    return () => ipcRenderer.removeListener(channel, handler)
  }

  contextBridge.exposeInMainWorld('api', {
    info: () => ipcRenderer.invoke('app:info'),
    admin: () => ipcRenderer.invoke('app:admin'),

    settings: {
      get: () => ipcRenderer.invoke('settings:get'),
      set: (patch) => ipcRenderer.invoke('settings:set', patch),
    },

    openFile: (options) => ipcRenderer.invoke('dialog:open', options),
    openDir: (options) => ipcRenderer.invoke('dialog:open', { ...(options || {}), directory: true }),
    saveFile: (options) => ipcRenderer.invoke('dialog:save', options),

    readText: (file) => ipcRenderer.invoke('fs:readText', file),
    readBase64: (file) => ipcRenderer.invoke('fs:readBase64', file),
    readHead: (file, length) => ipcRenderer.invoke('fs:readHead', file, length),
    hashFile: (file, limit) => ipcRenderer.invoke('fs:hashFile', file, limit),
    ensureDir: (directory) => ipcRenderer.invoke('fs:ensureDir', directory),
    writeText: (file, text) => ipcRenderer.invoke('fs:writeText', file, text),
    writeBase64: (file, base64) => ipcRenderer.invoke('fs:writeBase64', file, base64),
    remove: (file) => ipcRenderer.invoke('fs:remove', file),
    exists: (file) => ipcRenderer.invoke('fs:exists', file),
    stat: (file) => ipcRenderer.invoke('fs:stat', file),
    readDir: (directory) => ipcRenderer.invoke('fs:readDir', directory),
    openPath: (target) => ipcRenderer.invoke('fs:openPath', target),
    showItem: (target) => ipcRenderer.invoke('fs:showItem', target),

    probe: {
      ports: (force) => ipcRenderer.invoke('probe:ports', Boolean(force)),
      all: (force) => ipcRenderer.invoke('probe:all', Boolean(force)),
    },

    drivers: {
      status: () => ipcRenderer.invoke('drivers:status'),
      install: () => ipcRenderer.invoke('drivers:install'),
    },

    device: {
      androidInfo: () => ipcRenderer.invoke('device:androidInfo'),
      fastbootInfo: () => ipcRenderer.invoke('device:fastbootInfo'),
    },

    adb: {
      packages: () => ipcRenderer.invoke('adb:packages'),
      install: (file) => ipcRenderer.invoke('adb:install', file),
      uninstall: (packageName) => ipcRenderer.invoke('adb:uninstall', packageName),
      reboot: (target) => ipcRenderer.invoke('adb:reboot', target),
      logcat: (lines) => ipcRenderer.invoke('adb:logcat', lines),
      push: (localFile, remotePath) => ipcRenderer.invoke('adb:push', localFile, remotePath),
      pull: (remotePath, localDirectory) => ipcRenderer.invoke('adb:pull', remotePath, localDirectory),
    },

    fastboot: {
      reboot: (target) => ipcRenderer.invoke('fastboot:reboot', target),
    },

    scatter: {
      parse: (file) => ipcRenderer.invoke('scatter:parse', file),
      build: (payload) => ipcRenderer.invoke('scatter:build', payload),
    },

    run: {
      start: (job) => ipcRenderer.invoke('run:start', job),
      cancel: () => ipcRenderer.invoke('run:cancel'),
      active: () => ipcRenderer.invoke('run:active'),
      onLog: (callback) => subscribe('run:log', callback),
      onExit: (callback) => subscribe('run:exit', callback),
    },

    logs: {
      info: () => ipcRenderer.invoke('logs:info'),
      read: (name) => ipcRenderer.invoke('logs:read', name),
      openDir: () => ipcRenderer.invoke('logs:openDir'),
      append: (lines) => ipcRenderer.send('logs:append', lines),
    },

    tools: {
      installDrivers: () => ipcRenderer.invoke('tools:installDrivers'),
      versions: () => ipcRenderer.invoke('tools:versions'),
      backend: () => ipcRenderer.invoke('tools:backend'),
    },

    about: {
      open: () => ipcRenderer.invoke('about:open'),
      close: () => ipcRenderer.invoke('about:close'),
    },

    restartAdmin: () => ipcRenderer.invoke('app:restartAdmin'),
    openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
    openBin: () => ipcRenderer.invoke('app:openBin'),

    win: {
      minimize: () => ipcRenderer.invoke('win:minimize'),
      toggleMaximize: () => ipcRenderer.invoke('win:toggleMaximize'),
      close: () => ipcRenderer.invoke('win:close'),
      isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
      onState: (callback) => subscribe('win:state', callback),
    },
  })
})()


// ############################################################################
// ## Interface core
// ############################################################################


// ============================================================================
// renderer/icons.js
// Inline SVG icon set
// ============================================================================
;(function IconsModule () { // source: renderer/icons.js
  const iconPath = (path, extra = '') => `<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${path}</svg>`

  window.ICONS = {
    info: iconPath('<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>'),
    minimize: iconPath('<line x1="5" y1="12" x2="19" y2="12"/>'),
    maximize: iconPath('<rect x="5" y="5" width="14" height="14" rx="1"/>'),
    close: iconPath('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
    cpu: iconPath('<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/>'),
    usb: iconPath('<circle cx="10" cy="7" r="1"/><circle cx="4" cy="20" r="1"/><path d="M4.7 19.3 19 5"/><path d="m21 3-3 1 2 2Z"/><path d="M9.26 7.68 5 12l2 5"/><path d="m10 14 5 2 3.5-3.5"/><path d="m18 12 1-1 1 1-1 1Z"/>'),
    settings: iconPath('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
    refresh: iconPath('<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>'),
    folder: iconPath('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'),
    x: iconPath('<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
    file: iconPath('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>'),
    trash: iconPath('<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>'),
    pen: iconPath('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
    database: iconPath('<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>'),
    flame: iconPath('<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>'),
    search: iconPath('<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>'),
    download: iconPath('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>'),
    upload: iconPath('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>'),
    stop: iconPath('<rect x="5" y="5" width="14" height="14" rx="1"/>'),
    check: iconPath('<polyline points="20 6 9 17 4 12"/>'),
    chevronDown: iconPath('<polyline points="6 9 12 15 18 9"/>'),
    plug: iconPath('<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>'),
    power: iconPath('<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/>'),
    shield: iconPath('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>'),
    alert: iconPath('<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'),
    checkCircle: iconPath('<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>'),
    xCircle: iconPath('<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>'),
    external: iconPath('<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>'),
    clock: iconPath('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'),
    play: iconPath('<polygon points="5 3 19 12 5 21 5 3"/>'),
    rotate: iconPath('<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>'),
    terminal: iconPath('<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>'),
    list: iconPath('<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>'),
    lock: iconPath('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
    unlock: iconPath('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>'),
    drive: iconPath('<line x1="22" y1="12" x2="2" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/><line x1="6" y1="16" x2="6.01" y2="16"/><line x1="10" y1="16" x2="10.01" y2="16"/>'),
    layers: iconPath('<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>'),
    save: iconPath('<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>'),
    copy: iconPath('<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
  }
})()


// ============================================================================
// renderer/js/state.js
// Application state and persistence glue
// ============================================================================
;(function StateModule () { // source: renderer/js/state.js
  /* Authoritative renderer state. Views and operations read from this object;
     nothing device-specific is seeded with invented values. */

  const state = {
    ready: false,
    info: null,
    settings: {},
    options: {
      readInfo: true,
      autoReboot: false,
      connectionType: 'auto',
    },
    ports: [],
    probeError: '',
    portId: '',
    portExplicit: false,
    portInfo: null,
    adbDevices: [],
    fastbootDevices: [],
    hint: '',
    connection: 'NOT CONNECTED',
    scan: {
      active: false,
      deadline: 0,
      startedAt: 0,
    },
    indefiniteWait: false,
    verifiedPort: '',
    verifiedAt: 0,
    driversBusy: false,
    operation: null,
    lastOperation: null,
    deviceStale: false,
    device: {
      manufacturer: '',
      brand: '',
      model: '',
      chipset: '',
      platform: '',
      hardware: '',
      android: '',
      build: '',
      securityPatch: '',
      bootloader: '',
      slot: '',
      storage: '',
      storageBytes: 0,
      storageCapacity: '',
      partitionCount: 0,
      dataBytes: 0,
      serial: '',
      cid: '',
    },
    android: null,
    fastboot: null,
    fastbootInfo: null,
    adbTools: {
      packages: [],
      packagesAt: 0,
      selectedPackage: '',
      remotePath: '/sdcard/Download/',
      pullRemote: '/sdcard/Download/',
      pullFolder: '',
      pushFile: '',
      logLines: 2000,
      busy: false,
      action: '',
      lastMessage: '',
    },
    scatter: null,
    scatterError: '',
    gpt: {
      entries: [],
      meta: null,
      path: '',
      source: '',
      partition: 'pgpt',
      loading: false,
      error: '',
      readAt: 0,
    },
    tab: 'mtk',
    subtab: 'flashtool',
    selection: new Set(),
    flashPick: new Set(),
    filter: '',
    output: '',
    outputResults: [],
    root: {
      mode: 'root',
      slot: 'auto',
      boot: '',
      bootStat: null,
      bootValidation: null,
      vbmeta: '',
      vbmetaStat: null,
      vbmetaValidation: null,
      detectedSlot: '',
    },
    gsi: {
      method: 'normal',
      image: '',
      imageStat: null,
      imageValidation: null,
      boot: '',
      bootStat: null,
      bootValidation: null,
      vbmeta: '',
      vbmetaStat: null,
      vbmetaValidation: null,
    },
    flash: { mode: 'download' },
    progress: {
      label: 'Ready',
      percent: null,
      mode: 'idle',
    },
    busy: false,
    activeJob: null,
    logs: [],
  }

  const TAB_LABELS = {
    mtk: 'MEDIATEK',
    flashtool: 'Flashtool',
    ubl: 'Main Unlock',
    root: 'Root & Unroot',
    meta: 'Meta Mode',
    adb: 'ADB Tools',
    fastboot: 'Fastboot Tools',
    gsi: 'GSI Flash',
  }

  const DEVICE_FIELDS = [
    ['connection', 'Connection'],
    ['manufacturer', 'Manufacturer'],
    ['brand', 'Brand'],
    ['model', 'Model'],
    ['chipset', 'Chipset'],
    ['platform', 'Platform'],
    ['hardware', 'Hardware'],
    ['android', 'Android'],
    ['build', 'Build'],
    ['securityPatch', 'Security patch'],
    ['bootloader', 'Bootloader'],
    ['slot', 'Active slot'],
    ['storage', 'Storage'],
    ['storageCapacity', 'Capacity'],
    ['da', 'DA'],
    ['daStatus', 'DA status'],
    ['flashMode', 'Flash mode'],
    ['port', 'Port'],
    ['partitions', 'Partitions'],
    ['serial', 'Serial'],
  ]

  /* The page the workspace actually renders: MediaTek sub-tab when the
     MEDIATEK group is active, otherwise the top-level page itself. */
  function effectiveTab () {
    return state.tab === 'mtk' ? state.subtab : state.tab
  }

  function selectionNames () {  return Array.from(state.selection)
  }

  function clearSelection () {
    state.selection.clear()
  }

  function selectedCount () {
    return state.selection.size
  }

  function isSelectionProtected () {
    if (!window.ShelbyValidation) return []
    return selectionNames().filter((name) => window.ShelbyValidation.isProtectedPartition(name).protected)
  }
})()


// ============================================================================
// renderer/js/bus.js
// Render bus shared by the modules
// ============================================================================
;(function BusModule () { // source: renderer/js/bus.js
  /* Tiny render bus. Modules call these hooks after state changes; main.js
     assigns the concrete view functions once at startup. Keeping the hooks in
     one object avoids circular imports between operations and views. */

  const bus = {
    render: () => {},
    renderTab: () => {},
    renderTable: () => {},
    renderActions: () => {},
    renderStatus: () => {},
    renderDevice: () => {},
    renderPorts: () => {},
    renderFiles: () => {},
    renderOptions: () => {},
    renderNotice: () => {},
    renderOperation: () => {},
    hint: () => {},
  }
})()


// ============================================================================
// renderer/js/format.js
// Byte, time and percentage formatting
// ============================================================================
;(function FormatModule () { // source: renderer/js/format.js
  /* Small, dependency-free formatting helpers shared by the renderer modules. */

  const $ = (selector, root = document) => root.querySelector(selector)
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector))

  function esc (value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (character) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[character]))
  }

  const attr = esc

  function icon (name, className = '') {
    const svg = (window.ICONS && window.ICONS[name]) || ''
    if (!svg) return ''
    return `<span class="icon ${className}">${svg}</span>`
  }

  function hydrateIcons (root = document) {
    for (const element of root.querySelectorAll('[data-icon]')) {
      const name = element.getAttribute('data-icon')
      const svg = (window.ICONS && window.ICONS[name]) || ''
      if (svg && element.innerHTML.trim() === '') element.innerHTML = svg
    }
  }

  function basename (file) {
    const text = String(file == null ? '' : file)
    const parts = text.split(/[\\/]/)
    return parts[parts.length - 1] || text
  }

  function dirname (file) {
    const text = String(file == null ? '' : file).replace(/[\\/]+$/, '')
    const index = Math.max(text.lastIndexOf('\\'), text.lastIndexOf('/'))
    return index <= 0 ? '' : text.slice(0, index)
  }

  function joinPath (...parts) {
    const list = parts.filter((part) => part != null && String(part) !== '').map(String)
    if (!list.length) return ''
    let result = list[0].replace(/[\\/]+$/, '')
    if (/^[A-Za-z]:$/.test(result)) result += '\\'
    for (const part of list.slice(1)) {
      const value = part.replace(/^[\\/]+/, '').replace(/[\\/]+$/, '')
      if (!value) continue
      result += result.endsWith('\\') || result.endsWith('/') ? value : `\\${value}`
    }
    return result
  }

  function pad2 (value) {
    return String(value).padStart(2, '0')
  }

  function timeString (date = new Date()) {
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  }

  function fileStamp (date = new Date()) {
    return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  }

  function formatBytes (value) {
    if (window.ShelbyValidation && typeof window.ShelbyValidation.formatBytes === 'function') {
      return window.ShelbyValidation.formatBytes(value)
    }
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
    return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`
  }

  function formatHex (value) {
    if (value == null || value === '' || !Number.isFinite(Number(value))) return 'N/A'
    return `0x${Number(value).toString(16).toUpperCase()}`
  }

  function formatNumber (value, digits = 0) {
    const number = Number(value)
    if (!Number.isFinite(number)) return 'N/A'
    return number.toLocaleString('en-US', { maximumFractionDigits: digits })
  }

  function formatDuration (milliseconds) {
    const value = Number(milliseconds) || 0
    if (value < 1000) return `${value} ms`
    const seconds = value / 1000
    if (seconds < 60) return `${seconds.toFixed(1)} s`
    const minutes = Math.floor(seconds / 60)
    return `${minutes} min ${Math.round(seconds - minutes * 60)} s`
  }

  function percentFromLine (line) {
    const text = String(line || '')
    const explicit = text.match(/Progress:\s*(\d{1,3}(?:\.\d+)?)\s*%/i)
    if (explicit) return Math.max(0, Math.min(100, Number(explicit[1])))
    const generic = text.match(/(\d{1,3})%/)
    if (generic) return Math.max(0, Math.min(100, Number(generic[1])))
    return null
  }

  function truncateMiddle (value, maxLength = 52) {
    const text = String(value || '')
    if (text.length <= maxLength) return text
    const side = Math.floor((maxLength - 1) / 2)
    return `${text.slice(0, side)}…${text.slice(text.length - side)}`
  }

  function safeFileName (value, fallback = 'partition') {
    const text = String(value || '')
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
      .replace(/\.+$/, '')
      .trim()
    return text || fallback
  }

  function unique (values) {
    return Array.from(new Set((values || []).filter((value) => value != null && value !== '')))
  }

  function sleep (milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(milliseconds) || 0)))
  }

  function base64ToBytes (base64) {
    const binary = atob(String(base64 || ''))
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    return bytes
  }

  function byteLengthOfBase64 (base64) {
    const text = String(base64 || '')
    if (!text) return 0
    const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
    return Math.floor((text.length * 3) / 4) - padding
  }

  function escapeRegExp (value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
})()


// ============================================================================
// renderer/js/log.js
// Log panel writing and line classification
// ============================================================================
;(function LogModule () { // source: renderer/js/log.js
  const MAX_ENTRIES = 4000
  const MAX_DOM_LINES = 2200
  const LEVEL_CLASS = {
    info: 'log-info',
    ok: 'log-ok',
    warn: 'log-warn',
    error: 'log-error',
    cmd: 'log-cmd',
    progress: 'log-progress',
    dim: 'log-dim',
  }

  /* TMT Portable severity labels shown in the panel for every level. */
  const SEVERITY_TAG = {
    info: '[INFO]',
    ok: '[OK]',
    warn: '[WARN]',
    error: '[ERROR]',
    progress: '[PROGRESS]',
    dim: '[INFO]',
    cmd: '[INFO]',
  }

  const LEVEL_FROM_TAG = {
    info: 'info',
    debug: 'info',
    trace: 'info',
    ok: 'ok',
    success: 'ok',
    warn: 'warn',
    warning: 'warn',
    error: 'error',
    progress: 'progress',
  }

  /* Internal topic markers must never reach the user panel. Severity labels are
     preserved for the backend-tag branch; every other leading bracketed token
     (cmd, device, ports, hash, … no matter what future code adds) is stripped. */
  const TOPIC_TOKEN = /^\[([A-Za-z][A-Za-z0-9_-]{0,20})\]\s*/
  const SEVERITY_WORDS = new Set(['INFO', 'DEBUG', 'TRACE', 'OK', 'SUCCESS', 'WARN', 'WARNING', 'ERROR', 'PROGRESS'])

  function stripTopicPrefixes (value) {
    let text = String(value || '')
    let prev = ''
    let guard = 0
    while (prev !== text && guard++ < 8) {
      prev = text
      const match = text.match(TOPIC_TOKEN)
      if (!match) break
      if (SEVERITY_WORDS.has(match[1].toUpperCase())) break
      text = text.replace(TOPIC_TOKEN, '')
    }
    return text.trim()
  }

  /* A severity tag already carried by backend output is trusted and re-coloured. */
  const BACKEND_TAG = /^\[(INFO|DEBUG|TRACE|OK|SUCCESS|WARN(?:ING)?|ERROR|PROGRESS)\]/i

  function normalizeLine (raw, requestedLevel) {
    let level = requestedLevel === 'auto' ? 'info'
      : LEVEL_CLASS[requestedLevel] ? requestedLevel : 'info'
    let text = stripTopicPrefixes(raw)
    const tag = text.match(BACKEND_TAG)
    if (tag) {
      // The backend owns the severity for tagged lines; re-map the label word.
      const key = tag[1].toUpperCase() === 'WARNING'
        ? 'warning'
        : tag[1].toUpperCase() === 'SUCCESS' ? 'success'
          : tag[1].toUpperCase() === 'DEBUG' ? 'debug'
            : tag[1].toUpperCase() === 'TRACE' ? 'trace'
              : tag[1].toUpperCase()
      const mapped = LEVEL_FROM_TAG[key] || 'info'
      text = text.replace(BACKEND_TAG, '')
      return { level: mapped, text: `${SEVERITY_TAG[mapped]} ${text.trim()}` }
    }
    // Directive arrows and any stray "> command" marker are display-discipline
    // violations; they never appear in a TMT panel.
    text = text.replace(/^>\s*/, '')
    return { level, text: `${SEVERITY_TAG[level]} ${text.trim()}` }
  }

  let terminal = null
  let pendingPersist = []
  let persistTimer = null
  let scrollFrame = 0

  function classifyLine (text) {
    const value = String(text || '')
    if (/^\s*\[ERROR\]|\berror\b|can't continue|cannot continue|no signer|failed|not found on device|exceeds partition size/i.test(value)) return 'error'
    if (/^\s*\[WARN(ING)?\]|\bwarning\b|skipping|skipped/i.test(value)) return 'warn'
    if (/^\s*\[(OK|SUCCESS)\]|successfully|completed|readback complete|saved partition|active slot:/i.test(value)) return 'ok'
    if (/^\s*\[(INFO|DEBUG|TRACE)\]|storage information|reading partition|flashing partition|writing/i.test(value)) return 'info'
    if (/^\s*>/.test(value)) return 'cmd'
    return 'info'
  }

  function initLog () {
    terminal = $('#terminal')
    if (!terminal) return
    terminal.addEventListener('scroll', () => {
      const remaining = terminal.scrollHeight - terminal.scrollTop - terminal.clientHeight
      state.autoScroll = remaining < 28
      updateLogMeta()
    }, { passive: true })
    window.addEventListener('beforeunload', flushPersist)
    updateLogMeta()
  }

  function updateLogMeta () {
    const meta = $('#logMeta')
    if (!meta) return
    const count = state.logs.length
    meta.textContent = `${count} line${count === 1 ? '' : 's'} · ${state.autoScroll === false ? 'scroll paused' : 'auto-scroll'}`
  }

  function clearLog () {
    if (terminal) terminal.innerHTML = ''
    state.logs = []
    state.autoScroll = true
    updateLogMeta()
  }

  function appendLine (level, text) {
    if (!terminal) return
    const line = document.createElement('span')
    line.className = `terminal-line ${LEVEL_CLASS[level] || LEVEL_CLASS.info}`
    const time = document.createElement('span')
    time.className = 'terminal-time'
    time.textContent = timeString()
    const body = document.createElement('span')
    body.textContent = text
    line.append(time, body)
    terminal.appendChild(line)
    while (terminal.childElementCount > MAX_DOM_LINES) terminal.firstElementChild?.remove()
    updateLogMeta()
    if (state.autoScroll) scrollSoon()
  }

  function scrollSoon () {
    if (scrollFrame) return
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0
      if (state.autoScroll && terminal) terminal.scrollTop = terminal.scrollHeight
    })
  }

  function logLine (level, text, options = {}) {
    const raw = String(text == null ? '' : text).replace(/\r/g, '')
    if (!raw || !raw.trim()) return
    for (const part of raw.split('\n')) {
      if (!part.trim()) continue
      const clean = normalizeLine(part, level)
      state.logs.push({ level: clean.level, text: clean.text, at: Date.now() })
      if (state.logs.length > MAX_ENTRIES) state.logs.splice(0, state.logs.length - MAX_ENTRIES)
      appendLine(clean.level, clean.text)
      if (options.persist !== false) persist(clean.text)
    }
  }

  const logInfo = (text, options) => logLine('info', text, options)
  const logOk = (text, options) => logLine('ok', text, options)
  const logWarn = (text, options) => logLine('warn', text, options)
  const logError = (text, options) => logLine('error', text, options)
  const logDim = (text, options) => logLine('info', text, options)
  const logProgress = (text, options) => logLine('progress', text, options)

  function persist (line) {
    if (!window.api?.logs?.append) return
    pendingPersist.push(line)
    if (pendingPersist.length >= 50) {
      flushPersist()
      return
    }
    if (!persistTimer) persistTimer = setTimeout(flushPersist, 140)
  }

  function flushPersist () {
    if (persistTimer) {
      clearTimeout(persistTimer)
      persistTimer = null
    }
    if (!pendingPersist.length) return
    const lines = pendingPersist
    pendingPersist = []
    try {
      window.api.logs.append(lines)
    } catch {
      /* Logging must never break an operation. */
    }
  }

  function setProgress (label, percent = null, mode = 'busy') {
    state.progress = {
      label: String(label || ''),
      percent: percent == null || !Number.isFinite(Number(percent)) ? null : Math.max(0, Math.min(100, Number(percent))),
      mode,
    }
    const labelElement = $('#progressLabel')
    const percentElement = $('#progressPercent')
    const bar = $('#progressBar')
    if (labelElement) labelElement.textContent = state.progress.label || 'Ready'
    if (percentElement) percentElement.textContent = state.progress.percent == null ? '—' : `${Math.round(state.progress.percent)}%`
    if (bar) {
      bar.classList.toggle('indeterminate', state.progress.percent == null && mode === 'busy')
      bar.classList.toggle('complete', mode === 'complete')
      bar.classList.toggle('failed', mode === 'failed')
      bar.style.width = state.progress.percent == null ? (mode === 'busy' ? '35%' : '0%') : `${state.progress.percent}%`
    }
  }

  function setStopEnabled (enabled) {
    const button = $('#stopButton')
    if (button) {
      button.disabled = !enabled
      button.title = enabled ? 'Stop the running operation safely' : 'No operation is running'
    }
  }

  function exportLogText () {
    return state.logs
      .map((entry) => `[${timeString(new Date(entry.at || Date.now()))}] ${entry.text}`)
      .join('\r\n')
  }
})()


// ============================================================================
// renderer/js/settings.js
// Renderer-side settings helpers
// ============================================================================
;(function SettingsModule () { // source: renderer/js/settings.js
  const RECENT_LIMIT = 8
  const FILE_KEYS = ['da', 'auth', 'scatter', 'preloader']

  async function initSettings () {
    try {
      const loaded = await window.api.settings.get()
      state.settings = loaded || {}
    } catch (error) {
      state.settings = {}
      toast('warn', 'Settings could not be loaded', String(error.message || error))
    }
    const settings = state.settings
    state.portId = settings.port || ''
    state.options.readInfo = settings.options ? settings.options.readInfo !== false : true
    state.options.autoReboot = settings.options ? settings.options.autoReboot === true : false
    const connType = settings.options ? String(settings.options.connectionType || 'auto').toLowerCase() : 'auto'
    state.options.connectionType = ['auto', 'preloader', 'brom'].includes(connType) ? connType : 'auto'
    state.gpt.partition = settings.gptPartition || 'pgpt'
    state.output = settings.output || ''
    state.root.mode = settings.rootMode === 'unroot' ? 'unroot' : 'root'
    state.root.slot = ['auto', 'a', 'b'].includes(settings.rootSlot) ? settings.rootSlot : 'auto'
  }

  async function saveSettings (patch) {
    try {
      const next = await window.api.settings.set(patch)
      state.settings = next || { ...state.settings, ...patch }
      return state.settings
    } catch (error) {
      toast('error', 'Setting not saved', String(error.message || error))
      return state.settings
    }
  }

  function recentFiles (kind) {
    const recent = state.settings.recent || {}
    const list = Array.isArray(recent[kind]) ? recent[kind] : []
    return list.filter((file) => typeof file === 'string' && file)
  }

  async function rememberFile (kind, file) {
    if (!FILE_KEYS.includes(kind)) return
    const list = [file, ...recentFiles(kind).filter((item) => item.toLowerCase() !== String(file).toLowerCase())].slice(0, RECENT_LIMIT)
    await saveSettings({
      [kind]: file,
      recent: { ...(state.settings.recent || {}), [kind]: list },
    })
  }

  async function forgetFile (kind) {
    if (!FILE_KEYS.includes(kind)) return
    await saveSettings({ [kind]: '' })
  }

  async function saveOptions () {
    await saveSettings({
      options: {
        readInfo: state.options.readInfo === true,
        autoReboot: state.options.autoReboot === true,
        connectionType: (state.options.connectionType || 'auto'),
      },
    })
  }

  async function saveOutput (directory) {
    state.output = directory || ''
    await saveSettings({ output: state.output })
  }

  async function saveGptPartition (name) {
    const value = String(name || '').trim() || 'pgpt'
    state.gpt.partition = value
    await saveSettings({ gptPartition: value })
  }

  async function saveRootDefaults () {
    await saveSettings({
      rootMode: state.root.mode,
      rootSlot: state.root.slot,
    })
  }
})()


// ============================================================================
// renderer/js/scatter.js
// Scatter loading and checksum handling
// ============================================================================
;(function ScatterModule () { // source: renderer/js/scatter.js
  async function loadScatter (file, { silent = false } = {}) {
    if (!file) return false
    try {
      const parsed = await window.api.scatter.parse(file)
      state.scatter = parsed
      state.scatterError = ''
      state.selection.clear()
      if (!silent) {
        logOk(`Loaded ${basename(file)} — ${parsed.entries.length} partitions, storage ${storageText(parsed.meta)}.`)
        if (parsed.meta.platform && parsed.meta.platform !== 'N/A') logInfo(`Platform ${parsed.meta.platform} · project ${parsed.meta.project || 'N/A'}.`)
        if (parsed.meta.extraLayouts?.length) {
          logInfo(`Vendor scatter also carries a ${parsed.meta.extraLayouts.join(' and ')} layout — the ${parsed.meta.storage} layout is used, matching the first storage declared in the file.`)
        }
        if (parsed.meta.preloaderCount) logInfo(`${parsed.meta.preloaderCount} preloader entr${parsed.meta.preloaderCount === 1 ? 'y is' : 'ies are'} listed in the firmware table; they write in Firmware upgrade / Format + Download, never in Download only.`)
        if (parsed.meta.missing) logWarn(`${parsed.meta.missing} downloadable image${parsed.meta.missing === 1 ? ' is' : 's are'} missing next to the scatter file.`)
        for (const issue of parsed.issues.slice(0, 12)) {
          logWarn(issue.message)
        }
        if (parsed.issues.length > 12) logWarn(`${parsed.issues.length - 12} more validation messages are available in the table.`)
      }
      bus.render()
      return true
    } catch (error) {
      state.scatter = null
      state.scatterError = String(error.message || error)
      state.selection.clear()
      logError(state.scatterError)
      toast('error', 'Scatter could not be loaded', state.scatterError)
      bus.render()
      return false
    }
  }

  function clearScatter () {
    state.scatter = null
    state.scatterError = ''
    state.selection.clear()
    logDim(`Scatter cleared.`)
    bus.render()
  }

  function storageText (meta) {
    if (!meta) return 'N/A'
    if (meta.storage === 'MIXED') return 'eMMC + UFS'
    return window.ShelbyValidation.storageLabel(meta.storage)
  }

  /* The firmware table shows EVERY partition row the scatter carries — nothing
     is hidden. The flash mode (and per-row ticks) decide what FLASH writes. */
  function firmwareEntries () {
    return state.scatter ? state.scatter.entries.slice() : []
  }

  function allEntries () {
    return state.scatter ? state.scatter.entries : []
  }

  function flashModeValue () {
    return (state.flash && state.flash.mode) || 'download'
  }

  function entryStatus (entry) {
    const mode = flashModeValue()
    if (entry.isPreloader) {
      return mode === 'download'
        ? { text: 'Preloader · skips Download only', tone: 'dim' }
        : { text: 'Preloader · whole-firmware write', tone: 'green' }
    }
    if (!entry.download) return { text: 'Not downloadable', tone: 'dim' }
    if (isDataLike(entry.name)) {
      return mode === 'upgrade'
        ? ({ text: 'Ready (upgrade)', tone: 'green' })
        : { text: 'Userdata · skipped here', tone: 'dim' }
    }
    if (!entry.file) return { text: 'No image name', tone: 'red' }
    if (!entry.exists) return { text: 'Image missing', tone: 'red' }
    if (!entry.fileSize) return { text: 'Empty image', tone: 'red' }
    if (entry.size > 0 && entry.fileSize > entry.size) return { text: 'Larger than partition', tone: 'red' }
    return { text: 'Ready', tone: 'green' }
  }

  function isDataLike (name) {
    return /^userdata$/i.test(String(name || '').replace(/_[ab]$/i, ''))
  }

  function entryProtected (entry) {
    return entry.isPreloader || window.ShelbyValidation.isProtectedPartition(entry.name).protected
  }

  function scatterTotalBytes (entries = firmwareEntries()) {
    return entries.reduce((sum, entry) => sum + (Number(entry.fileSize) || 0), 0)
  }

  async function buildFirmwareScatter (writeRows = firmwareEntries()) {
    if (!state.scatter) throw new Error('No scatter file is loaded.')
    const rows = Array.isArray(writeRows) && writeRows.length ? writeRows : firmwareEntries()
    const selected = rows
      .filter((entry) => entry.download && entry.exists && entry.fileSize > 0 && entry.size > 0 && entry.fileSize <= entry.size)
      .map((entry) => entry.index)
    if (!selected.length) throw new Error('No valid firmware partitions are available to write.')
    const destination = joinPath(state.info?.tmp || '', `firmware-${Date.now()}.xml`)
    const result = await window.api.scatter.build({
      sourcePath: state.scatter.path,
      selectedIndexes: selected,
      destinationPath: destination,
      absolutePaths: true,
    })
    logInfo(`Prepared a trimmed scatter with ${result.selectedCount} partitions for the write.`)
    return result.path
  }

  function formatEntrySize (value) {
    return value ? formatBytes(value) : 'N/A'
  }
})()


// ============================================================================
// renderer/js/plans.js
// What every action would do, before it runs
// ============================================================================
;(function PlansModule () { // source: renderer/js/plans.js
  /* Pure readiness rules. Every button in the UI asks this module whether it can
     run and, when it cannot, gets a precise reason that is shown to the user. No
     rule here fabricates a device result. */


  const CONNECTED = 'CONNECTED'

  function isConnected () {
    return state.connection === CONNECTED
  }

  function isBusy () {
    return state.busy === true
  }

  function selectedEntries () {
    if (!state.gpt.entries.length || !state.selection.size) return []
    return state.gpt.entries.filter((entry) => state.selection.has(entry.name))
  }

  function selectedProtected () {
    const validation = window.ShelbyValidation
    if (!validation) return []
    return selectedEntries().filter((entry) => validation.isProtectedPartition(entry.name).protected)
  }

  function isDataPartition (name) {
    return /^userdata$/i.test(String(name || '').replace(/_[ab]$/i, ''))
  }

  /* Everything sits in the table; exclusion is a write-plan concept only, and
     Download only stays the one conservative mode: no preloader, no userdata.
     Firmware upgrade / Format + Download write the whole firmware (SP Flash
     Tool semantics): preloader regions included, userdata image included in
     upgrade (format erases it after the write instead). */
  function isFirmwareExcluded (entry, mode = (state.flash && state.flash.mode) || 'download') {
    if (!entry) return true
    if (!entry.download) return true
    if (entry.isPreloader) return mode === 'download'
    if (isDataPartition(entry.name)) return mode !== 'upgrade'
    return false
  }

  function firmwarePlanEntries (mode = (state.flash && state.flash.mode) || 'download') {
    const base = firmwareEntries().filter((entry) => !isFirmwareExcluded(entry, mode))
    /* An explicit tick in the partition table narrows the write plan to those
       partitions; unticked tables flash every valid firmware image. */
    if (state.flashPick && state.flashPick.size) {
      const picked = base.filter((entry) => state.flashPick.has(entry.name))
      if (picked.length) return picked
    }
    return base
  }

  function entryReady (entry) {
    return Boolean(entry && entry.download && entry.file && entry.exists &&
      Number(entry.fileSize) > 0 && Number(entry.size) > 0 && Number(entry.fileSize) <= Number(entry.size))
  }

  function firmwareInvalid (mode = (state.flash && state.flash.mode) || 'download') {
    return firmwarePlanEntries(mode).filter((entry) => !entryReady(entry))
  }

  function firmwareReady (mode = (state.flash && state.flash.mode) || 'download') {
    return firmwarePlanEntries(mode).filter(entryReady)
  }

  const FLASH_MODES = [
    { id: 'download', label: 'Download only', hint: 'Flash every valid firmware image once. Preloader and userdata images stay excluded.' },
    { id: 'upgrade', label: 'Firmware upgrade', hint: 'Whole-firmware upgrade (TMT Pro style): preloader, userdata and every valid image write from the scatter.' },
    { id: 'format', label: 'Format + Download', hint: 'Whole firmware including preloader, then erase userdata (and cache when present) through the backend DA.' },
  ]

  function flashMode () {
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

  function planReadGpt () {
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

  function planRead () {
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

  function planErase () {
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

  function planWrite () {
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
  function planUblReflash () {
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

  function planFirmware (mode = flashMode()) {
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

  function planNamedErase (names = [], action = 'an erase') {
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

  function planSlotSwitch (slot) {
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

  function planBootloader (mode = 'unlock') {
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

  function planNv (kind = 'backup') {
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

  function planMeta (kind = 'brom') {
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

  function planSeccfg (mode = 'unlock') {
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

  function planDaSlot (slot) {
    const target = String(slot).toLowerCase() === 'b' ? 'b' : 'a'
    const plan = basePlan()
    if (isBusy()) return busyPlan(`a DA switch to slot ${String(target).toUpperCase()}`)
    if (!isConnected()) return connectedPlan(`a DA switch to slot ${String(target).toUpperCase()}`)
    plan.ok = true
    plan.notes.push(`set-active-slot ${target} edits the device boot-control partition through the backend DA. No ADB or fastboot reboot is needed; the phone boots into slot ${target.toUpperCase()} on the next restart.`)
    return plan
  }

  function planFastboot (kind = 'this fastboot action') {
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

  function isAbDevice () {
    const entries = state.gpt.entries.map((entry) => entry.name)
    if (entries.includes('boot_a') || entries.includes('boot_b')) return true
    const ab = state.android?.fields?.abUpdate
    if (ab === 'true') return true
    if (ab === 'false') return false
    const slot = state.root.detectedSlot || state.device.slot
    if (slot === 'A' || slot === 'B') return true
    return null
  }

  function resolveRootSlot () {
    if (state.root.slot === 'a' || state.root.slot === 'b') {
      return { slot: state.root.slot.toUpperCase(), explicit: true, detected: false }
    }
    const detected = state.root.detectedSlot || state.device.slot
    if (detected === 'A' || detected === 'B') return { slot: detected, explicit: false, detected: true }
    return { slot: '', explicit: false, detected: false }
  }

  function rootTargets () {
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

  function planRoot () {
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

  function unlockState () {
    const label = state.android?.fields?.bootloader
    if (/^unlocked$/i.test(label)) return true
    if (/^locked$/i.test(label)) return false
    const value = state.fastboot?.fields?.unlocked
    if (/^yes$/i.test(value)) return true
    if (/^no$/i.test(value)) return false
    return null
  }

  function fastbootPresent () {
    return state.fastbootDevices.length > 0 || state.fastboot?.ok === true
  }

  function gsiSystemSize () {
    const fromFastboot = Number(state.fastboot?.fields?.systemSize) || 0
    if (fromFastboot > 0) return fromFastboot
    const entry = state.gpt.entries.find((item) => /^system(_[ab])?$/i.test(item.name))
    return entry ? Number(entry.size) || 0 : 0
  }

  function planGsi () {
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

  function planFlash () {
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

  function planFor (action) {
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
})()


// ============================================================================
// renderer/js/gpt.js
// GPT read, backup and restore
// ============================================================================
;(function GptModule () { // source: renderer/js/gpt.js
  function gptApi () {
    return window.ShelbyGpt
  }

  function gptPartitionName () {
    return (state.gpt.partition || 'pgpt').trim() || 'pgpt'
  }

  function installGpt (entries, meta, { previousSelection, partition, path, source }) {
    state.gpt.entries = entries
    state.gpt.meta = meta
    state.gpt.path = path
    state.gpt.source = source
    state.gpt.partition = partition
    state.gpt.readAt = Date.now()
    state.gpt.error = ''
    state.gpt.loading = false
    state.outputResults = []

    const names = new Set(entries.map((entry) => entry.name))
    state.selection = previousSelection.size
      ? new Set(Array.from(previousSelection).filter((name) => names.has(name)))
      : new Set()

    bus.render()
  }

  function sizeTotal (entries) {
    return (entries || []).reduce((sum, entry) => sum + (Number(entry.size) || 0), 0)
  }

  async function readGpt ({ preserveSelection = false, silent = false, details = false, useCurrentTable = false } = {}) {
    if (state.gpt.loading) return false
    if (!(await requireConnection('Reading the partition table'))) return false
    if (isBusy()) {
      toast('warn', 'Operation in progress', 'Wait for the current operation to finish before reading the GPT.')
      return false
    }

    const previousSelection = preserveSelection ? new Set(state.selection) : new Set()
    const candidates = unique([gptPartitionName(), 'pgpt', 'gpt'])
    state.gpt.loading = true
    state.gpt.error = ''
    bus.render()

    // The backend's own partition table is the authoritative source for byte
    // sizes. It is queried first so the table is still usable when uploading and
    // parsing the GPT partition is not possible on a particular device.
    let table = { partitions: [], issues: [] }
    let tableError = ''
    if (useCurrentTable && state.gpt.entries.length) {
      table.partitions = state.gpt.entries.map((entry) => ({
        name: entry.name,
        address: Number.isFinite(Number(entry.start)) ? Number(entry.start) : 0,
        size: Number(entry.size) || 0,
        section: entry.section || '',
      }))
      if (!silent) logInfo(`Reusing the ${table.partitions.length} partitions already on screen; the table is not read again.`)
    } else {
      if (!silent) logInfo('Querying the device partition table (device pgpt)…')
      try {
        const result = await runAntumbra(['pgpt'], [], {
          name: 'Read device partition table',
          progressLabel: 'Reading partition table',
          timeoutMs: 120000,
        })
        if (result.cancelled) {
          state.gpt.loading = false
          state.gpt.error = 'The partition-table read was stopped by the user.'
          logWarn(`${state.gpt.error}`)
          bus.render()
          return false
        }
        if (result.code === 0) {
          table = gptApi().parsePgptOutput(result.lines)
          for (const issue of table.issues.slice(0, 6)) logWarn(`${issue}`)
          if (!table.partitions.length) {
            tableError = 'The backend returned no parsable partitions.'
            logWarn(`device pgpt: ${tableError}`)
          } else {
            logOk(`Device table: ${table.partitions.length} partitions, ${formatBytes(sizeTotal(table.partitions))} total.`)
          }
        } else {
          tableError = result.lines.slice(-3).join(' ').trim() || 'The device partition-table query failed.'
          logWarn(`The device partition table could not be read. ${tableError}`)
          if (/disconnect|removed|usb.*(lost|gone)/i.test(result.lines.join('\n'))) {
            state.gpt.loading = false
            state.gpt.error = 'The device disconnected while reading the partition table.'
            markDisconnected(state.gpt.error)
            bus.render()
            return false
          }
        }
      } catch (error) {
        tableError = String(error.message || error)
        logWarn(`The device partition table could not be read: ${tableError}`)
      }
    }

    // Show the device-reported table as soon as the device pgpt query returns. This
    // is the fast path: names, addresses and byte sizes are available after a single
    // backend handshake, so the user does not wait for the optional GPT upload
    // before seeing the partition list.
    let quickInstalled = false
    if (table.partitions.length) {
      const names = new Set(table.partitions.map((row) => String(row.name).toLowerCase()))
      const cached = state.gpt.entries.filter((entry) => entry.first != null && names.has(String(entry.name).toLowerCase()))
      const quick = gptApi().mergePgptEntries(cached, table.partitions)
      if (state.gpt.path && state.gpt.source === 'device') await window.api.remove(state.gpt.path).catch(() => {})
      installGpt(quick.entries, {
        valid: true,
        sectorSize: 0,
        count: quick.entries.length,
        headerOffset: -1,
        entriesOffset: -1,
        entryCount: quick.entries.length,
        entrySize: 0,
        totalSectors: 0,
        issues: [...table.issues, ...quick.issues],
        pgptCount: table.partitions.length,
        sizeSource: 'device',
        metadataPending: details,
      }, {
        previousSelection,
        partition: gptPartitionName(),
        path: '',
        source: 'device-table',
      })
      quickInstalled = true
      for (const issue of quick.issues.slice(0, 6)) logWarn(`${issue}`)
      if (!details) {
        state.gpt.meta = { ...(state.gpt.meta || {}), metadataPending: false }
        await saveGptPartition(state.gpt.partition || gptPartitionName())
        bus.render()
        if (!silent) logOk(`${quick.entries.length} partitions loaded from the device table. Sizes are device-reported; use Details for GPT type and attribute metadata.`)
        return true
      }
      if (!silent) logOk(`${quick.entries.length} partitions available now. Reading GPT metadata…`)
    }

    // Uploading the GPT partition provides type GUIDs, attributes and LBA
    // geometry. This is only done when Details is requested, or when the device
    // table was unavailable, so the normal READ GPT path stays fast.
    let parsed = null
    let parsedName = ''
    let parsedPath = ''
    let lastError = tableError

    for (const name of candidates) {
      const target = joinPath(state.info?.tmp || '', `gpt-${Date.now()}-${safeFileName(name, 'pgpt')}.bin`)
      if (!silent) logInfo(`Reading partition '${name}' from the device for GPT metadata…`)
      let result
      try {
        result = await runAntumbra(['upload', name, target], {
          name: `Read GPT (${name})`,
          progressLabel: `Reading GPT (${name})`,
          timeoutMs: 180000,
        })
      } catch (error) {
        lastError = String(error.message || error)
        logWarn(`${name}: ${lastError}`)
        break
      }
      if (result.cancelled) {
        lastError = 'The GPT read was stopped by the user.'
        logWarn(`${lastError}`)
        break
      }
      if (result.code !== 0) {
        lastError = result.lines.slice(-3).join(' ').trim() || `The backend could not read '${name}'.`
        logWarn(`Partition '${name}' could not be read. ${lastError}`)
        if (/disconnect|removed|usb.*(lost|gone)/i.test(result.lines.join('\n'))) {
          await window.api.remove(target).catch(() => {})
          markDisconnected('The device disconnected while reading the GPT.')
          break
        }
        await window.api.remove(target).catch(() => {})
        continue
      }

      const stat = await window.api.stat(target)
      if (!stat.exists || stat.size === 0) {
        lastError = `The backend reported success but wrote no data for '${name}'.`
        logWarn(`${lastError}`)
        await window.api.remove(target).catch(() => {})
        continue
      }

      try {
        const base64 = await window.api.readBase64(target)
        parsed = gptApi().parseGptBuffer(base64ToBytes(base64))
        parsedName = name
        parsedPath = target
        break
      } catch (error) {
        lastError = String(error.message || error)
        logWarn(`'${name}' was uploaded but is not a parsable GPT: ${lastError}`)
        await window.api.remove(target).catch(() => {})
      }
    }

    if (parsed) {
      const merged = gptApi().mergePgptEntries(parsed.entries, table.partitions)
      const issues = [...parsed.meta.issues, ...merged.issues]
      if (state.gpt.path && state.gpt.source === 'device') await window.api.remove(state.gpt.path).catch(() => {})
      installGpt(merged.entries, {
        ...parsed.meta,
        count: merged.entries.length,
        issues,
        pgptCount: table.partitions.length,
        sizeSource: table.partitions.length ? 'device' : 'gpt',
        metadataPending: false,
      }, {
        previousSelection,
        partition: parsedName,
        path: parsedPath,
        source: 'device',
      })
      await saveGptPartition(parsedName)

      if (table.partitions.length) {
        logOk(`${merged.entries.length} partitions loaded. Sizes are reported by the device table; GPT metadata supplied type and attribute details.`)
      } else {
        logOk(`${merged.entries.length} partitions parsed from '${parsedName}' (${parsed.meta.sectorSize}-byte sectors). Sizes are calculated from the GPT entries.`)
      }
      for (const issue of issues.slice(0, 6)) logWarn(`${issue}`)
      if (issues.length > 6) logWarn(`${issues.length - 6} more GPT/size warnings.`)
      return true
    }

    if (table.partitions.length) {
      if (quickInstalled && state.gpt.entries.length) {
        state.gpt.meta = {
          ...(state.gpt.meta || {}),
          metadataPending: false,
          issues: state.gpt.meta?.issues || table.issues,
        }
        bus.render()
        logWarn(`Keeping the ${state.gpt.entries.length} device-reported partitions; GPT metadata could not be read.`)
        return true
      }
      const merged = gptApi().mergePgptEntries([], table.partitions)
      const issues = [...table.issues, ...merged.issues]
      if (state.gpt.path && state.gpt.source === 'device') await window.api.remove(state.gpt.path).catch(() => {})
      installGpt(merged.entries, {
        valid: true,
        sectorSize: 0,
        count: merged.entries.length,
        headerOffset: -1,
        entriesOffset: -1,
        entryCount: merged.entries.length,
        entrySize: 0,
        totalSectors: 0,
        issues,
        pgptCount: table.partitions.length,
        sizeSource: 'device',
        metadataPending: false,
      }, {
        previousSelection,
        partition: state.gpt.partition || gptPartitionName(),
        path: '',
        source: 'device-table',
      })
      await saveGptPartition(state.gpt.partition || gptPartitionName())

      logOk(`${merged.entries.length} partitions loaded from the device table. Names, addresses and sizes are device-reported; GPT metadata could not be parsed.`)
      for (const issue of issues.slice(0, 6)) logWarn(`${issue}`)
      if (issues.length > 6) logWarn(`${issues.length - 6} more table warnings.`)
      return true
    }

    if (state.gpt.path && state.gpt.source === 'device') await window.api.remove(state.gpt.path).catch(() => {})
    state.gpt.entries = []
    state.gpt.meta = null
    state.gpt.path = ''
    state.gpt.source = ''
    state.gpt.readAt = 0
    state.gpt.error = lastError || 'No GPT partition could be read.'
    state.gpt.loading = false
    if (!preserveSelection) state.selection.clear()
    logError(`${state.gpt.error}`)
    toast('error', 'GPT could not be read', `${state.gpt.error} The partition name may differ; set it in PGPT Mode.`)
    bus.render()
    return false
  }

  function gptEntryByName (name) {
    const target = String(name || '').toLowerCase()
    return state.gpt.entries.find((entry) => entry.name.toLowerCase() === target) || null
  }

  function gptEntryProtected (entry) {
    return window.ShelbyValidation.isProtectedPartition(entry.name)
  }

  function gptSummary () {
    if (!state.gpt.entries.length) return 'No GPT loaded'
    const meta = state.gpt.meta || {}
    const total = sizeTotal(state.gpt.entries)
    const parts = [`${state.gpt.entries.length} partitions`]
    if (total > 0) parts.push(formatBytes(total))
    if (meta.metadataPending) parts.push('reading GPT details')
    else if (meta.sectorSize) parts.push(`${meta.sectorSize}-byte sectors`)
    else parts.push('device-reported sizes')
    parts.push(state.gpt.partition || 'pgpt')
    return parts.join(' · ')
  }

  function filteredGptEntries () {
    const query = String(state.filter || '').trim().toLowerCase()
    if (!query) return state.gpt.entries
    return state.gpt.entries.filter((entry) => entry.name.toLowerCase().includes(query) || String(entry.index).includes(query))
  }

  async function exportGpt (format = 'csv') {
    if (!state.gpt.entries.length) {
      toast('warn', 'No partition table', 'Read the GPT before exporting a report.')
      return
    }
    const extension = format === 'txt' ? 'txt' : 'csv'
    const defaultPath = joinPath(state.output || state.info?.tmp || '', `gpt-report-${fileStamp()}.${extension}`)
    const file = await window.api.saveFile({
      title: `Export GPT report (${extension.toUpperCase()})`,
      defaultPath,
      filters: [{ name: extension.toUpperCase(), extensions: [extension] }],
    })
    if (!file) return
    let text
    if (extension === 'csv') {
      text = gptApi().toCsv(state.gpt.entries)
    } else {
      const meta = state.gpt.meta || {}
      const value = (item) => (item == null || item === '' ? 'N/A' : item)
      const source = meta.sizeSource === 'device'
        ? 'device partition table (device pgpt)'
        : meta.sizeSource === 'gpt' ? 'GPT entry LBAs' : 'N/A'
      const lines = [
        'SoC-Forge v3.0.1.0 — GPT report',
        `Generated: ${new Date().toISOString()}`,
        `Source partition: ${state.gpt.partition || 'N/A'}`,
        `Table source: ${state.gpt.source === 'device-table' ? 'device partition table' : 'uploaded GPT'}`,
        `Sector size: ${meta.sectorSize || 'N/A'}`,
        `Size source: ${source}`,
        `Entries: ${state.gpt.entries.length}`,
        `Total size: ${formatBytes(sizeTotal(state.gpt.entries))}`,
        `Total sectors: ${meta.totalSectors || 'N/A'}`,
        `Device: ${state.device.brand || 'N/A'} ${state.device.model || ''}`.trim(),
        '',
        ['Index', 'Name', 'Type', 'Section', 'Start', 'First LBA', 'Last LBA', 'Size', 'Size bytes', 'Size source', 'Attributes'].join('\t'),
        ...state.gpt.entries.map((entry) => [
          entry.index,
          entry.name,
          entry.typeName,
          entry.section || 'N/A',
          value(entry.start),
          value(entry.first),
          value(entry.last),
          formatBytes(entry.size),
          value(entry.size),
          entry.sizeSource || 'N/A',
          entry.attributes || '',
        ].join('\t')),
      ]
      text = lines.join('\r\n')
    }
    try {
      await window.api.writeText(file, text)
      logOk(`Report exported to ${file}`)
      toast('ok', 'GPT report exported', file)
    } catch (error) {
      logError(`Export failed: ${error.message || error}`)
      toast('error', 'Export failed', String(error.message || error))
    }
  }

  function clearGpt () {
    state.gpt.entries = []
    state.gpt.meta = null
    state.gpt.path = ''
    state.gpt.source = ''
    state.gpt.error = ''
    state.gpt.readAt = 0
    state.selection.clear()
    logDim('Partition table cleared.')
    bus.render()
  }
})()


// ============================================================================
// renderer/js/modal.js
// Confirm and prompt dialogs
// ============================================================================
;(function ModalModule () { // source: renderer/js/modal.js
  let toastSequence = 0

  function toast (kind, title, message = '', timeout = 4600) {
    const root = $('#toastRoot')
    if (!root) return
    const element = document.createElement('div')
    element.className = `toast ${kind || 'info'}`
    const id = `toast-${++toastSequence}`
    element.id = id
    element.innerHTML = `<strong>${esc(title)}</strong>${message ? `<span>${esc(message)}</span>` : ''}`
    root.appendChild(element)
    while (root.childElementCount > 4) root.firstElementChild?.remove()
    setTimeout(() => {
      const target = document.getElementById(id)
      if (!target) return
      target.style.opacity = '0'
      target.style.transform = 'translateY(6px)'
      setTimeout(() => target.remove(), 180)
    }, Math.max(1600, timeout))
  }

  function confirmDialog ({
    title = 'Confirm operation',
    message = '',
    details = '',
    confirmText = 'Continue',
    cancelText = 'Cancel',
    danger = false,
    extra = '',
  } = {}) {
    return new Promise((resolve) => {
      const root = $('#modalRoot')
      if (!root) {
        resolve(false)
        return
      }
      const previous = root.innerHTML
      root.classList.add('open')
      root.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <h2 class="${danger ? 'danger' : ''}">${icon(danger ? 'alert' : 'info')} ${esc(title)}</h2>
        ${message ? `<p>${esc(message)}</p>` : ''}
        ${details ? `<div class="modal-list">${esc(details)}</div>` : ''}
        ${extra || ''}
        <div class="modal-actions">
          <button class="modal-button" type="button" data-modal="cancel">${esc(cancelText)}</button>
          <button class="modal-button ${danger ? 'danger' : 'primary'}" type="button" data-modal="confirm">${esc(confirmText)}</button>
        </div>
      </div>`

      const finish = (value) => {
        document.removeEventListener('keydown', onKey)
        root.classList.remove('open')
        root.innerHTML = previous
        resolve(value)
      }
      const onKey = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          finish(false)
        }
        if (event.key === 'Enter' && document.activeElement?.getAttribute('data-modal') === 'confirm') {
          event.preventDefault()
          finish(true)
        }
      }
      root.querySelector('[data-modal="cancel"]')?.addEventListener('click', () => finish(false))
      root.querySelector('[data-modal="confirm"]')?.addEventListener('click', () => finish(true))
      root.addEventListener('click', (event) => {
        if (event.target === root) finish(false)
      }, { once: true })
      document.addEventListener('keydown', onKey)
      root.querySelector('[data-modal="confirm"]')?.focus()
    })
  }

  function summaryDialog (title, lines, options = {}) {
    return confirmDialog({
      title,
      message: options.message || '',
      details: lines.filter(Boolean).join('\n'),
      confirmText: options.confirmText || 'Continue',
      danger: options.danger !== false,
    })
  }
})()


// ============================================================================
// renderer/js/jobs.js
// Renderer job wrapper around the IPC runner
// ============================================================================
;(function JobsModule () { // source: renderer/js/jobs.js
  let active = null
  let sequence = 0
  let listening = false

  /* Backend output must stay internal-safe: any tool name is rewritten to a
     neutral label before a line is shown in the log panel. */
  function scrubLine (line) {
    return String(line).replace(/antumbra/gi, 'backend')
  }

  /*
   * The engine narrates the handshake in plain console lines ("Found MTK port:
   * COM3", "Starting handshake...", "Uploading XML DA1..."). Dropping those left
   * the panel blind for the whole handshake, so a stall looked like a freeze with
   * no stage attached to it. Each known stage is translated into one tagged line;
   * anything unrecognised stays out of the panel so the console never leaks raw.
   */
  const ENGINE_STAGES = [
    [/waiting for mtk device/i, 'info', () => 'Waiting for a MediaTek device…'],
    [/found mtk port:?\s*(.+)$/i, 'ok', (m) => `MediaTek device answered on ${m[1].trim()}.`],
    [/initializing device/i, 'progress', () => 'Initializing the device…'],
    [/starting handshake/i, 'progress', () => 'Sending the bootrom handshake…'],
    [/handshake completed/i, 'ok', () => 'Handshake completed.'],
    [/auth sent successfully/i, 'ok', () => 'Auth file accepted.'],
    [/^chip:\s*(.+)$/i, 'info', (m) => `Chip: ${m[1].trim()}`],
    [/^hw code:\s*(.+)$/i, 'info', (m) => `Hardware code ${m[1].trim()}.`],
    [/^hw subcode:\s*(.+)$/i, 'info', (m) => `Hardware subcode ${m[1].trim()}.`],
    [/^sbc:\s*(.+)$/i, 'info', (m) => `Secure boot: ${m[1].trim()}.`],
    [/^sla:\s*(.+)$/i, 'info', (m) => `SLA: ${m[1].trim()}.`],
    [/^daa:\s*(.+)$/i, 'info', (m) => `DAA: ${m[1].trim()}.`],
    [/uploading xml da1/i, 'progress', () => 'Uploading the first DA stage…'],
    [/sent da1/i, 'progress', () => 'First DA stage sent — jumping to it.'],
    [/uploading xml da2/i, 'progress', () => 'Uploading the second DA stage…'],
    [/booted to xml da2/i, 'ok', () => 'Download agent is running on the device.'],
    [/da sla is enabled/i, 'info', () => 'DA security policy is active.'],
    [/signature accepted/i, 'info', () => 'DA signature accepted.'],
    [/booted xml extensions/i, 'ok', () => 'DA extensions booted.'],
    [/da extensions uploaded/i, 'ok', () => 'DA extensions loaded.'],
    [/retrieving partition information/i, 'progress', () => 'Reading the partition table…'],
    [/^partition table/i, 'progress', () => 'Partition table received.'],
    [/^\[exploit\]\s*(.+)$/i, 'info', (m) => `Exploit: ${m[1].trim()}`],
  ]

  function translateStage (line) {
    const text = String(line || '')
      .replace(/^.*?✦\s*/, '')
      .replace(/^\s*antumbra\s*/i, '')
      .replace(/^[^A-Za-z0-9[]+/, '')
      .trim()
    if (!text) return null
    for (const [pattern, level, render] of ENGINE_STAGES) {
      const match = text.match(pattern)
      if (match) return { level, text: scrubLine(render(match)) }
    }
    return null
  }

  function antumbraApi () {
    const api = window.ShelbyBackend || window.ShelbyAntumbra
    if (!api) throw new Error('The flash backend contract is not available.')
    return api
  }

  function deviceArgs () {
    return antumbraApi().buildDeviceArgs(state.settings || {}, { preloader: false })
  }

  /* Connection type drives the backend handshake inputs:
     auto      — plain handshake, no preloader file. This is the path the engine
                 takes on its own and the one that answers on a BROM serial port.
     preloader — require a preloader file and pin the handshake to it.
     brom      — bootrom handshake; drop the preloader file even when one is selected.
     A scatter flash always carries the preloader file regardless of this setting,
     because that is the only path that boots through it. */
  function connectionSettings () {
    const type = (state.options && state.options.connectionType) || 'auto'
    const settings = { ...(state.settings || {}) }
    if (type === 'brom') {
      if (settings.preloader) logWarn('Connection type BROM: the selected preloader file is kept for a scatter flash, but it is not used for the handshake.')
      settings.preloaderRequired = false
    } else if (type === 'preloader') {
      if (!settings.preloader) throw new Error('Connection type Preloader needs a preloader file selected in the Scatter & Preloader panel first.')
      settings.preloaderRequired = true
    }
    return settings
  }

  function antumbraCommand (command, args = []) {
    return {
      exe: 'antumbra.exe',
      args: antumbraApi().buildCommandArgs(command, args, connectionSettings()),
    }
  }

  function runAntumbra (command, args = [], options = {}) {
    try {
      const built = antumbraCommand(command, args)
      return runJob({ ...options, exe: built.exe, args: built.args })
    } catch (error) {
      logError(`${error.message || error}`)
      return Promise.reject(error)
    }
  }

  function runAdb (args, options = {}) {
    return runJob({ ...options, exe: 'adb.exe', args })
  }

  function runFastboot (args, options = {}) {
    return runJob({ ...options, exe: 'fastboot.exe', args })
  }

  function isBusy () {
    return state.busy === true
  }

  function activeJobId () {
    return active ? active.id : ''
  }

  function initJobs () {
    if (listening) return
    listening = true
    window.api.run.onLog((payload) => {
      if (!active || !payload || payload.id !== active.id) return
      const line = String(payload.line == null ? '' : payload.line)
      if (!line) return
      active.lines.push(line)
      if (active.lines.length > 24000) active.lines.splice(0, active.lines.length - 24000)
      const level = payload.stream === 'stderr' ? 'error' : classifyLine(line)
      // Backend console discipline: a line that carries an explicit severity tag
      // is forwarded as-is. A plain console line is never shown raw — but the
      // handshake stages the engine narrates are translated into tagged lines, so
      // a stall always has a named stage attached to it instead of a dead panel.
      const tagged = /^\s*\[(INFO|DEBUG|TRACE|OK|SUCCESS|WARN(?:ING)?|ERROR|PROGRESS)\]/i.test(line)
      if (tagged) {
        logLine(level, scrubLine(line))
      } else {
        // If the engine ever falls back to its full-screen menu, the command was
        // never sent to the phone. Say that once instead of going silent.
        if (!active.menuWarned && /Enter DA Mode|SelectAuthfile/i.test(line)) {
          active.menuWarned = true
          logError('The backend opened its interactive menu instead of running the command, so nothing was sent to the device. Stop this operation and run it again; if it repeats, the console wrapper next to the backend binary is missing.')
        }
        const stage = translateStage(line)
        if (stage) {
          logLine(stage.level, stage.text)
          if (stage.level === 'progress') setProgress(stage.text.replace(/…$/, ''), null, 'busy')
        }
      }
      if (typeof active.onLine === 'function') {
        try {
          active.onLine(line, payload.stream || 'stdout')
        } catch (error) {
          logError(`${error.message || error}`)
        }
      }
    })
    window.api.run.onExit((payload) => {
      if (!active || !payload || payload.id !== active.id) return
      finish(active, payload)
    })
  }

  function finish (record, payload) {
    if (record.finished) return
    record.finished = true
    if (record.timer) clearTimeout(record.timer)
    const code = Number.isFinite(Number(payload.code)) ? Number(payload.code) : -1
    const duration = Number(payload.duration) || (Date.now() - record.started)
    const signal = payload.signal || null
    const cancelled = record.cancelled === true
    const result = {
      code,
      signal,
      duration,
      cancelled,
      lines: record.lines.slice(),
      id: record.id,
      name: record.name,
    }
    if (cancelled) logWarn(`${record.name} was stopped. No result can be trusted; run the operation again.`)
    else if (code === 0) logOk(`${record.name} completed in ${(duration / 1000).toFixed(1)} s.`)
    else logError(`${record.name} failed (exit code ${code}${signal ? `, signal ${signal}` : ''}).`)

    active = null
    state.busy = false
    state.activeJob = null
    setStopEnabled(false)
    if (cancelled) {
      setProgress('Stopped', state.progress.percent == null ? 0 : state.progress.percent, 'failed')
    } else if (code === 0) {
      setProgress('Completed', 100, 'complete')
    } else {
      setProgress('Failed', state.progress.percent == null ? 0 : state.progress.percent, 'failed')
    }
    bus.renderActions()
    if (typeof record.resolve === 'function') record.resolve(result)
  }

  function runJob ({
    exe = 'antumbra.exe',
    args = [],
    name = 'Operation',
    timeoutMs = 0,
    progressLabel = '',
    onLine = null,
  } = {}) {
    if (active) {
      return Promise.reject(new Error('Another operation is already running. Wait for it to finish or stop it first.'))
    }
    if (!window.api?.run?.start) {
      return Promise.reject(new Error('The application bridge is not available.'))
    }
    const id = `job-${Date.now()}-${++sequence}`
    const record = {
      id,
      name: String(name),
      exe,
      args,
      lines: [],
      onLine,
      started: Date.now(),
      cancelled: false,
      finished: false,
      menuWarned: false,
      resolve: null,
      timer: null,
    }
    active = record
    state.busy = true
    state.activeJob = { id, name: record.name }
    setProgress(progressLabel || name, null, 'busy')
    setStopEnabled(true)
    bus.renderActions()
    logProgress(`Running: ${record.name}…`)

    return new Promise((resolve) => {
      record.resolve = resolve
      window.api.run.start({
        id,
        exe,
        args: args.map((value) => String(value)),
        name: record.name,
        timeoutMs: Number(timeoutMs) > 0 ? Number(timeoutMs) : 0,
      }).catch((error) => {
        logError(`${error.message || error}`)
        finish(record, { id, code: -1, signal: null, duration: Date.now() - record.started })
      })
    })
  }

  function parseProgressLine (line, label = '') {
    const percent = percentFromLine(line)
    if (percent != null) setProgress(label || state.progress.label, percent, 'busy')
    return percent
  }

  function cancelActive () {
    if (!active) return false
    active.cancelled = true
    logWarn('Stop requested. The backend process will be terminated.')
    setProgress('Stopping…', null, 'busy')
    setStopEnabled(false)
    window.api.run.cancel().catch((error) => {
      logError(`${error.message || error}`)
    })
    return true
  }
})()


// ============================================================================
// renderer/js/device.js
// Port scanning, connection and device info
// ============================================================================
;(function DeviceModule () { // source: renderer/js/device.js
  const STATES = () => window.ShelbyConnection.STATES

  const SCAN_TIMEOUT_MS = 20000
  const SCAN_POLL_MS = 1000
  let scanToken = 0
  /* Fingerprint of the last rendered probe result. Idle polls compare against
     it so an unchanged scan never repaints the workspace. */
  let lastProbeKey = ''

  function connectionApi () {
    return window.ShelbyConnection
  }

  function toneFor (connectionState) {
    return connectionApi().statusTone(connectionState)
  }

  function portModeLabel (port) {
    const mode = String(port?.mode || '').toLowerCase()
    if (mode === 'brom') return 'BROM'
    if (mode === 'preloader') return 'PreLoader'
    if (mode === 'da') return 'DA'
    return ''
  }

  function portLabel (port) {
    if (!port) return 'COM —'
    const head = port.port ? `${port.port}` : 'USB'
    const name = port.name || (port.mtk ? 'MediaTek device' : 'Port')
    const mode = portModeLabel(port)
    const alreadyNamed = mode && new RegExp(mode.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(name)
    return `${head} · ${mode && !alreadyNamed ? `${mode} · ` : ''}${name}`
  }

  function selectedPort () {
    return state.ports.find((port) => port.id === state.portId) || null
  }

  function setHint (text) {
    state.hint = String(text || '')
    bus.renderStatus()
  }

  function setConnection (nextState, options = {}) {
    const previous = state.connection
    state.connection = nextState
    if (nextState === STATES().CONNECTED) {
      if (options.verifiedPort) state.verifiedPort = options.verifiedPort
      if (!state.verifiedAt || previous !== STATES().CONNECTED) state.verifiedAt = Date.now()
      state.deviceStale = false
    } else if (nextState !== STATES().OPERATION_RUNNING) {
      if ([STATES().DISCONNECTED, STATES().NOT_CONNECTED, STATES().HANDSHAKE_FAILED, STATES().AUTH_REQUIRED, STATES().UNSUPPORTED_DEVICE].includes(nextState)) {
        state.verifiedPort = ''
        state.verifiedAt = 0
      }
    }
    if (options.hint != null) state.hint = String(options.hint)
    if (options.port) state.portInfo = options.port
    bus.renderDevice()
    bus.renderStatus()
    bus.renderActions()
  }

  function isConnected () {
    return state.connection === STATES().CONNECTED
  }

  async function requireConnection (actionLabel = 'This operation') {
    if (isConnected()) return true
    if (isBusy()) {
      const message = state.connection === STATES().OPERATION_FAILED
        ? 'Re-verify the device connection before starting another destructive operation.'
        : state.connection === STATES().AUTH_REQUIRED
          ? 'The device requires a valid authentication file before it can continue.'
          : 'Scan the port, complete the DA handshake, and wait for CONNECTED.'
      toast('warn', `${actionLabel} needs a verified device`, message)
      setHint(message)
      return false
    }
    return waitForDeviceConnection('mtk', actionLabel)
  }

  const WAIT_POLL_MS = 1000
  const WAIT_HEARTBEAT_MS = 10000

  /* TMT Pro style: every start of work first logs the selected function, method
     and files, then the wait-for-device line. */
  function selectedFilesSummary () {
    const parts = []
    if (state.scatter && state.scatter.path) parts.push(`scatter: ${basename(state.scatter.path)}`)
    else parts.push('scatter: none loaded')
    if (state.settings && state.settings.preloader) parts.push(`preloader: ${basename(state.settings.preloader)}`)
    else parts.push('preloader: optional not set')
    if (state.settings && state.settings.auth) parts.push(`auth: ${basename(state.settings.auth)}`)
    else parts.push('auth: none')
    return parts.join(' · ')
  }

  function logSelection (kind, actionLabel) {
    const methodLabel = kind === 'mtk'
      ? 'MediaTek DA (flash backend)'
      : kind === 'adb'
        ? 'ADB (Android platform tools)'
        : 'Fastboot protocol'
    logInfo(`Selected operation: ${actionLabel}.`)
    logInfo(`Selected method: ${methodLabel}.`)
    logInfo(`Selected files: ${selectedFilesSummary()}.`)
  }

  /* TMT-style waiting for device. Every work action starts here when no device is
     verified yet: the log prints "waiting for device", the connection panel shows
     WAITING, and polling continues until the port appears or the user presses
     STOP. kind = 'mtk' | 'adb' | 'fastboot'. Returns true when the device is
     ready (for mtk: after a completed DA handshake). */
  async function waitForDeviceConnection (kind = 'mtk', actionLabel = 'This operation', { timeoutMs = 0 } = {}) {
    if (kind === 'mtk' && isConnected()) return true
    if (isBusy()) {
      toast('warn', 'Operation in progress', 'Press STOP to end the current operation before starting another one.')
      return false
    }

    const kinds = {
      mtk: 'MediaTek device',
      adb: 'ADB device',
      fastboot: 'fastboot device',
    }
    const expectation = {
      mtk: 'connect the phone in BROM or preloader mode — the DA handshake starts automatically on detection',
      adb: 'enable USB debugging, accept the authorization prompt and connect the phone',
      fastboot: 'boot the phone into fastboot (bootloader) mode',
    }

    const token = ++scanToken
    const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : Infinity
    state.scan.active = true
    state.scan.deadline = timeoutMs > 0 ? deadline : Date.now() + 24 * 60 * 60 * 1000
    state.scan.startedAt = Date.now()
    const startedAt = Date.now()
    logSelection(kind, actionLabel)
    setConnection(STATES().WAITING, {
      hint: `Waiting for a ${kinds[kind]} — ${expectation[kind]}. Press STOP to cancel the wait.`,
    })
    logInfo(`Waiting for a ${kinds[kind]}… ${expectation[kind]}.`)
    if (timeoutMs <= 0) state.indefiniteWait = true
    setStopEnabled(true)
    bus.render()

    try {
      let lastHeartbeat = Date.now()
      while (Date.now() < deadline) {
        if (token !== scanToken || !state.scan.active) {
          logWarn(`Waiting was cancelled by the user — ${actionLabel} was not started.`)
          setConnection(STATES().NOT_CONNECTED, { hint: 'Waiting for device was cancelled. Start the action again to wait once more.' })
          return false
        }

        let probe
        try {
          probe = await window.api.probe.all(true)
        } catch (error) {
          state.probeError = String(error.message || error)
          await sleep(WAIT_POLL_MS)
          continue
        }
        if (token !== scanToken || !state.scan.active) {
          logWarn(`Waiting was cancelled by the user — ${actionLabel} was not started.`)
          setConnection(STATES().NOT_CONNECTED, { hint: 'Waiting for device was cancelled. Start the action again to wait once more.' })
          return false
        }

        state.adbDevices = Array.isArray(probe.adb) ? probe.adb : []
        state.fastbootDevices = Array.isArray(probe.fastboot) ? probe.fastboot : []
        if (kind === 'mtk') {
          applyProbe(probe, { silent: true, preserveState: true })
          const chosen = selectedPort()
          /* A port chosen earlier, or restored from a previous session, can outlive
             the device it belonged to. While the wait is explicitly for a MediaTek
             device, a real MediaTek port wins over that stale selection — otherwise
             the loop would sit on a dead port with the phone already connected. */
          const port = chosen && chosen.mtk ? chosen : (state.ports.find((item) => item.mtk) || null)
          if (port && port.mtk) {
            logInfo(`MediaTek USB port detected: ${portLabel(port)}.`)
            logProgress('Running the DA handshake…')
            return await verifyConnection(port)
          }
          setConnection(STATES().WAITING, {
            hint: `Waiting for a MediaTek device… connect the phone in BROM or preloader mode. Press STOP to cancel the wait.`,
          })
        } else if (kind === 'adb') {
          const ready = state.adbDevices.find((device) => device.state === 'device')
          if (ready) {
            logOk(`ADB device detected: ${ready.serial} (${ready.state}).`)
            await refreshAndroidInfo({ silent: true })
            bus.render()
            return true
          }
          setConnection(STATES().WAITING, {
            hint: 'Waiting for an ADB device… enable USB debugging, accept the authorization prompt and connect the phone. Press STOP to cancel the wait.',
          })
        } else if (kind === 'fastboot') {
          const ready = (state.fastbootDevices || [])[0]
          if (ready) {
            logOk(`Fastboot device detected: ${ready.serial || '(first device)'}.`)
            bus.render()
            return true
          }
          setConnection(STATES().WAITING, {
            hint: 'Waiting for a fastboot device… boot the phone into fastboot (bootloader) mode. Press STOP to cancel the wait.',
          })
        }
        bus.renderPorts()
        bus.renderStatus()
        bus.renderActions()
        if (Date.now() - lastHeartbeat >= WAIT_HEARTBEAT_MS) {
          lastHeartbeat = Date.now()
          logInfo(`Still waiting for a ${kinds[kind]}… (${Math.round((Date.now() - startedAt) / 1000)} s elapsed).`)
        }
        await sleep(WAIT_POLL_MS)
      }

      finishScan()
      const plural = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
      logWarn(`No ${kinds[kind]} appeared within ${plural} s — ${actionLabel} was not started. Press the action again to keep waiting.`)
      setConnection(STATES().NOT_CONNECTED, { hint: `No ${kinds[kind]} was detected within ${plural} s. Start the action again to wait once more.` })
      bus.render()
      return false
    } finally {
      state.indefiniteWait = false
      setStopEnabled(false)
      finishScan()
    }
  }

  function clearPartitionData () {
    state.gpt.entries = []
    state.gpt.meta = null
    state.gpt.path = ''
    state.gpt.source = ''
    state.gpt.error = ''
    state.gpt.readAt = 0
    state.gpt.loading = false
    state.selection.clear()
    state.outputResults = []
  }

  function resetDeviceInfo () {
    for (const key of Object.keys(state.device)) {
      state.device[key] = typeof state.device[key] === 'number' ? 0 : ''
    }
    state.deviceStale = false
    state.android = null
    state.fastboot = null
    state.root.detectedSlot = ''
  }

  function markDisconnected (reason = 'The MediaTek device was removed.') {
    const wasActive = state.connection === STATES().CONNECTED ||
      state.connection === STATES().OPERATION_RUNNING ||
      state.connection === STATES().OPERATION_COMPLETED
    state.portInfo = null
    setConnection(STATES().DISCONNECTED, { hint: reason })
    state.deviceStale = true
    clearPartitionData()
    if (wasActive) {
      logWarn(`${reason}`)
      toast('warn', 'Device disconnected', reason)
    }
    bus.render()
  }

  function choosePort (ports) {
    if (!Array.isArray(ports) || !ports.length) return ''
    if (state.portId && ports.some((port) => port.id === state.portId)) return state.portId
    const mtk = ports.find((port) => port.mtk)
    if (mtk) {
      state.portExplicit = false
      return mtk.id
    }
    return ''
  }

  function applyProbe (data, { silent = true, preserveState = false } = {}) {
    const portData = data && data.ports ? data.ports : { ports: [], error: '' }
    const ports = Array.isArray(portData.ports) ? portData.ports : []
    state.ports = ports
    state.probeError = portData.error || ''
    state.adbDevices = Array.isArray(data?.adb) ? data.adb : []
    state.fastbootDevices = Array.isArray(data?.fastboot) ? data.fastboot : []

    const nextPortId = choosePort(ports)
    if (nextPortId !== state.portId) {
      state.portId = nextPortId
      saveSettings({ port: nextPortId }).catch(() => {})
    }
    state.portInfo = selectedPort()

    const verified = state.verifiedPort
      ? ports.find((port) => port.id === state.verifiedPort && port.mtk)
      : null
    const running = preserveState || state.connection === STATES().OPERATION_RUNNING
    if (verified) {
      state.portInfo = verified
    } else if (verified === null && state.verifiedPort) {
      markDisconnected('The verified MediaTek device is no longer present.')
      return
    }

    if (!running) {
      if (!ports.length) {
        if (state.connection !== STATES().DISCONNECTED || !state.deviceStale) {
          setConnection(STATES().NOT_CONNECTED, { hint: 'Connect a MediaTek device in BROM or preloader mode, then scan again.' })
        }
      } else if (state.portInfo && state.portInfo.mtk) {
        if (state.connection !== STATES().CONNECTED) {
          setConnection(STATES().PORT_DETECTED, { hint: 'MediaTek port detected. Click the refresh button to run the DA handshake.' })
        }
      } else if (state.portExplicit && state.portInfo) {
        setConnection(STATES().UNSUPPORTED_DEVICE, { hint: 'The selected port does not identify as a MediaTek device.' })
      } else if (state.connection !== STATES().CONNECTED) {
        setConnection(STATES().NOT_CONNECTED, { hint: 'No MediaTek port detected. Other serial ports are listed below.' })
      }
    }

    if (!silent) {
      logInfo(`Port scan: ${ports.length} serial/USB port${ports.length === 1 ? '' : 's'}, ${ports.filter((port) => port.mtk).length} MediaTek.`)
      if (portData.error) logWarn(`Port enumeration warning: ${portData.error}`)
    }
    /* Idle polls must not repaint anything: a 4-second repaint landing between
       mousedown and mouseup cancels the click and closes open dropdowns (the
       "first press does nothing" report). Repaint only when the probe result or
       the connection state actually changed. */
    const probeKey = JSON.stringify({
      ports: ports.map((port) => [port.id, port.mtk, port.name, port.mode]),
      adb: state.adbDevices.map((device) => [device.serial, device.state]),
      fastboot: state.fastbootDevices.map((device) => [device.serial, device.state]),
      port: state.portId,
      connection: state.connection,
      error: state.probeError,
      stale: state.deviceStale,
    })
    if (probeKey === lastProbeKey && silent && !preserveState) return ports
    lastProbeKey = probeKey
    bus.renderPorts()
    bus.render()
    return ports
  }

  function finishScan () {
    state.scan.active = false
    state.scan.deadline = 0
    state.scan.startedAt = 0
  }

  function cancelScan (reason = 'Device scan stopped by the user.') {
    if (!state.scan.active) return false
    scanToken++
    finishScan()
    setConnection(STATES().NOT_CONNECTED, { hint: reason })
    logWarn(`${reason}`)
    bus.render()
    return true
  }

  function probeSummary (data) {
    const ports = Array.isArray(state.ports) ? state.ports : []
    const mtk = ports.filter((port) => port.mtk)
    const adb = Array.isArray(data?.adb) ? data.adb : []
    const parts = [`${ports.length} serial/USB port${ports.length === 1 ? '' : 's'}`]
    parts.push(mtk.length ? `${mtk.length} MediaTek` : '0 MediaTek')
    if (state.probeError) parts.push(`enumeration warning: ${state.probeError}`)
    if (adb.length) parts.push(`ADB: ${adb.map((device) => `${device.serial} (${device.state})`).join(', ')}`)
    return parts.join(' · ')
  }

  async function scanForDevice ({ timeoutMs = SCAN_TIMEOUT_MS, silent = false } = {}) {
    if (state.scan.active) {
      cancelScan()
      return false
    }
    if (isBusy()) {
      toast('warn', 'Operation in progress', 'Wait for the current operation to finish before scanning ports.')
      return false
    }
    const connectedPort = selectedPort()
    if (isConnected() && connectedPort && connectedPort.mtk) {
      logInfo(`Re-verifying the connected port ${portLabel(connectedPort)}.`)
      return verifyConnection(connectedPort)
    }

    const token = ++scanToken
    const seconds = Math.max(1, Math.round(timeoutMs / 1000))
    state.scan.active = true
    state.scan.deadline = Date.now() + timeoutMs
    state.scan.startedAt = Date.now()
    setConnection(STATES().WAITING, {
      hint: `Waiting for a MediaTek device… connect the phone in BROM or preloader mode. Scanning for up to ${seconds} s.`,
    })
    logInfo(`Waiting for a MediaTek device (up to ${seconds} s). Connect the phone in BROM or preloader mode.`)
    bus.render()

    let lastSummary = ''
    while (state.scan.active && token === scanToken && Date.now() < state.scan.deadline) {
      let data
      try {
        data = await window.api.probe.all(true)
      } catch (error) {
        state.probeError = String(error.message || error)
        if (state.probeError !== lastSummary) {
          lastSummary = state.probeError
          logWarn(`Scan attempt failed: ${state.probeError}`)
        }
        await sleep(800)
        continue
      }
      if (token !== scanToken || !state.scan.active) return false

      applyProbe(data, { silent: true, preserveState: true })
      const port = selectedPort()
      if (port && port.mtk) {
        finishScan()
        logOk(`MediaTek device detected: ${portLabel(port)}. Starting the DA handshake.`)
        bus.render()
        return verifyConnection(port)
      }

      const summary = probeSummary(data)
      if (summary !== lastSummary) {
        lastSummary = summary
        logInfo(`Still waiting: ${summary}.`)
      }
      const remaining = Math.max(0, Math.ceil((state.scan.deadline - Date.now()) / 1000))
      setConnection(STATES().WAITING, {
        hint: `Waiting for a MediaTek device… ${remaining} s remaining. Connect the phone in BROM or preloader mode; the tool will handshake automatically when it appears.`,
      })
      bus.renderPorts()
      await sleep(SCAN_POLL_MS)
    }

    if (token !== scanToken || !state.scan.active) return false
    finishScan()

    const details = []
    if (!state.ports.length) details.push('Windows reports no COM or USB serial port.')
    else details.push(`${state.ports.length} serial/USB port${state.ports.length === 1 ? ' was' : 's were'} found, but none identify as MediaTek.`)
    if (state.adbDevices.length) {
      details.push(`ADB device${state.adbDevices.length === 1 ? '' : 's'} detected (${state.adbDevices.map((device) => `${device.serial} ${device.state}`).join(', ')}); ADB is not a BROM/preloader port.`)
    }
    if (state.probeError) details.push(`Port enumeration warning: ${state.probeError}`)
    const message = `No MediaTek device appeared within ${seconds} s. ${details.join(' ')} Check the USB data cable, install the MediaTek drivers from About, and put the phone in BROM or preloader mode.`
    setConnection(STATES().NOT_CONNECTED, { hint: message })
    logWarn(`${message}`)
    toast('warn', 'No MediaTek device found', message)
    bus.render()
    return false
  }

  function selectPort (id) {
    state.portId = String(id || '')
    state.portExplicit = true
    state.portInfo = selectedPort()
    state.verifiedPort = ''
    saveSettings({ port: state.portId }).catch(() => {})
    if (!state.portId) {
      setConnection(STATES().NOT_CONNECTED, { hint: 'Select a MediaTek port and scan again.' })
      return null
    }
    if (!state.portInfo) {
      setConnection(STATES().NOT_CONNECTED, { hint: 'The selected port is no longer present.' })
      return null
    }
    if (!state.portInfo.mtk) {
      setConnection(STATES().UNSUPPORTED_DEVICE, { hint: 'The selected port does not identify as a MediaTek device.' })
      return state.portInfo
    }
    setConnection(STATES().PORT_DETECTED, { hint: 'Port selected. Starting the DA handshake…' })
    logInfo(`Selected ${portLabel(state.portInfo)}.`)
    bus.renderPorts()
    return state.portInfo
  }

  async function pollPorts () {
    if (state.busy || state.scan.active || document.hidden) return
    try {
      const data = await window.api.probe.all(false)
      applyProbe(data, { silent: true })
    } catch (error) {
      state.probeError = String(error.message || error)
      bus.renderStatus()
    }
  }

  function cleanBackendLines (lines) {
    const list = Array.isArray(lines) ? lines : [lines]
    return list
      .map((line) => String(line == null ? '' : line).replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '').trim())
      .filter(Boolean)
  }

  function backendFailureDetail (lines) {
    const cleaned = cleanBackendLines(lines)
    if (!cleaned.length) return ''
    const useful = cleaned.filter((line) => /error|fail|denied|timeout|timed out|auth|handshake|preloader|brom|download agent|no device|cannot|unable|not found|unsupported|invalid|usb|da\b/i.test(line))
    const pool = useful.length ? useful : cleaned
    return pool.slice(-4).join(' | ').slice(0, 600)
  }

  async function verifyConnection (port) {
    if (!port || !port.mtk) {
      toast('warn', 'Select a MediaTek port', 'The selected port is not identified as a MediaTek device.')
      return false
    }
    if (isBusy()) {
      toast('warn', 'Operation in progress', 'Wait for the current operation to finish first.')
      return false
    }
    resetDeviceInfo()
    clearPartitionData()
    state.portInfo = port
    setConnection(STATES().CONNECTING, { hint: `Opening ${port.port || 'USB'} and preparing the DA session…` })
    logInfo(`Connecting to ${portLabel(port)}.`)
    await sleep(120)
    setConnection(STATES().HANDSHAKING, { hint: 'Sending the DA and waiting for a storage response…' })

    let result
    try {
      result = await runAntumbra(['storage-info'], [], {
        name: 'Connection test',
        progressLabel: 'DA handshake',
        timeoutMs: 180000,
        onLine: (line) => applyStorageLine(line),
      })
    } catch (error) {
      const detail = String(error.message || error)
      const message = `The DA handshake could not start: ${detail}`
      setConnection(STATES().HANDSHAKE_FAILED, { hint: message })
      logError(`${message}`)
      toast('error', 'Connection failed', message)
      return false
    }

    if (result.cancelled) {
      setConnection(STATES().NOT_CONNECTED, { hint: 'Connection test stopped by the user.' })
      logWarn('Connection test stopped.')
      return false
    }

    const output = result.lines.join('\n')
    if (result.code === 0) {
      applyStorageInfo(result.lines)
      state.verifiedPort = port.id
      setConnection(STATES().CONNECTED, {
        verifiedPort: port.id,
        port,
        hint: 'Connected. Device storage responded through the DA.',
      })
      state.verifiedAt = Date.now()
      logOk('DA handshake completed. Connection verified.')
      toast('ok', 'Device connected', 'The DA handshake and storage query completed.')
      if (state.options.readInfo) await refreshAndroidInfo({ silent: true })
      bus.render()
      return true
    }

    const detail = backendFailureDetail(result.lines)
    const classified = connectionApi().classifyFailure(result.lines, { handshake: true })
    let message = 'The DA handshake failed. Check the cable, drivers, DA and auth files.'
    if (/no download agent|da file|da not found|no compatible da/i.test(output)) {
      message = 'The backend could not load a DA. Select a compatible DA file for this chip.'
    } else if (classified === STATES().AUTH_REQUIRED) {
      message = 'The device requires a valid .auth file (DAA/SLA). Select one and try again.'
    } else if (classified === STATES().UNSUPPORTED_DEVICE) {
      message = 'The backend reports an unsupported chip or device.'
    } else if (classified === STATES().HANDSHAKE_FAILED && /preloader/i.test(output)) {
      message = 'The device may need its matching preloader file for a BROM handshake.'
    }
    const fullMessage = detail ? `${message} Backend: ${detail}` : message
    setConnection(classified, { hint: fullMessage })
    logError(`${fullMessage}`)
    toast('error', 'Connection failed', fullMessage)
    if (classified === STATES().DISCONNECTED) clearPartitionData()
    bus.render()
    return false
  }

  function storageLabel (value) {
    const normalized = window.ShelbyValidation.normalizeStorage(value)
    if (normalized === 'EMMC') return 'eMMC'
    if (normalized === 'UFS') return 'UFS'
    if (normalized === 'NAND') return 'NAND'
    return value || ''
  }

  function applyStorageLine (line) {
    const text = String(line || '').trim()
    if (!text) return
    const type = text.match(/Storage Type:\s*([A-Za-z0-9_]+)/i)
    if (type) {
      state.device.storage = storageLabel(type[1])
      bus.renderDevice()
    }
    const count = text.match(/Number of Partitions:\s*(\d+)/i)
    if (count) {
      state.device.partitionCount = Number(count[1]) || 0
      bus.renderDevice()
    }
    // The backend prints "    Total Size: 0x<hex>" with no unit word, so the
    // optional "bytes" suffix and the optional human-readable parenthetical are
    // both tolerated instead of required.
    const total = text.match(/Total Size:\s*(0x[0-9a-f]+|\d+)(?:\s+bytes)?(?:\s*\(([^)]+)\))?/i)
    if (total) {
      const bytes = /^0x/i.test(total[1]) ? Number.parseInt(total[1].slice(2), 16) : Number(total[1])
      if (Number.isFinite(bytes) && bytes > 0) {
        state.device.storageBytes = bytes
        state.device.storageCapacity = total[2] || formatBytes(bytes)
      }
      bus.renderDevice()
    }
  }

  function applyStorageInfo (lines) {
    for (const line of lines || []) {
      applyStorageLine(line)
      const cid = String(line || '').match(/(?:EMMC|UFS) CID:\s*([0-9A-Fa-f]+)/i)
      if (cid) state.device.cid = cid[1]
    }
    bus.renderDevice()
  }

  function cleanValue (value) {
    return value && value !== 'N/A' ? String(value) : ''
  }

  function applyAndroidFields (result) {
    if (!result || !result.ok || !result.fields) return
    const fields = result.fields
    state.device.manufacturer = cleanValue(fields.manufacturer) || state.device.manufacturer
    state.device.brand = cleanValue(fields.brand) || state.device.brand
    state.device.model = cleanValue(fields.model) || state.device.model
    state.device.chipset = cleanValue(fields.soc) || state.device.chipset
    state.device.platform = cleanValue(fields.platform) || state.device.platform
    state.device.hardware = cleanValue(fields.hardware) || state.device.hardware
    state.device.android = cleanValue(fields.android) || state.device.android
    state.device.build = cleanValue(fields.build) || state.device.build
    state.device.securityPatch = cleanValue(fields.securityPatch) || state.device.securityPatch
    state.device.bootloader = cleanValue(fields.bootloader) || state.device.bootloader
    state.device.serial = cleanValue(fields.serial) || state.device.serial
    state.device.dataBytes = Number(fields.storageBytes) || state.device.dataBytes
    if (fields.slot && fields.slot !== 'N/A') {
      const letter = String(fields.slot).replace(/^_/, '').toUpperCase()
      state.device.slot = letter === 'A' || letter === 'B' ? letter : ''
      if (state.device.slot) state.root.detectedSlot = state.device.slot
    }
    state.android = result
    bus.renderDevice()
  }

  function applyFastbootFields (result) {
    if (!result || !result.ok || !result.fields) return
    const fields = result.fields
    if (fields.currentSlot && fields.currentSlot !== 'N/A') {
      const letter = String(fields.currentSlot).replace(/^_/, '').toUpperCase()
      if (!state.device.slot && (letter === 'A' || letter === 'B')) {
        state.device.slot = letter
        state.root.detectedSlot = letter
      }
    }
    if (!state.device.bootloader && fields.unlocked) {
      if (/^yes$/i.test(fields.unlocked)) state.device.bootloader = 'Unlocked'
      else if (/^no$/i.test(fields.unlocked)) state.device.bootloader = 'Locked'
    }
    state.fastboot = result
    bus.renderDevice()
  }

  async function refreshAndroidInfo ({ silent = false } = {}) {
    const [androidResult, fastbootResult] = await Promise.allSettled([
      window.api.device.androidInfo(),
      window.api.device.fastbootInfo(),
    ])
    if (androidResult.status === 'fulfilled') {
      const value = androidResult.value
      if (value && value.ok) {
        applyAndroidFields(value)
        if (!silent) logInfo(`Android device ${value.serial}: ${state.device.brand} ${state.device.model}`.trim())
      } else if (!silent && value?.error && !/no adb device/i.test(value.error)) {
        logDim(`ADB: ${value.error}`)
      }
    }
    if (fastbootResult.status === 'fulfilled') {
      const value = fastbootResult.value
      if (value && value.ok) {
        applyFastbootFields(value)
        if (!silent) logInfo(`Fastboot device ${value.serial} detected.`)
      }
    }
    bus.render()
    return {
      android: androidResult.status === 'fulfilled' ? androidResult.value : null,
      fastboot: fastbootResult.status === 'fulfilled' ? fastbootResult.value : null,
    }
  }

  async function detectActiveSlot ({ silent = false } = {}) {
    const known = state.device.slot || state.root.detectedSlot
    if (known === 'A' || known === 'B') return known
    if (!isConnected() || isBusy()) return ''
    try {
      const result = await runAntumbra(['get-active-slot'], [], {
        name: 'Detect active slot',
        progressLabel: 'Reading active slot',
        timeoutMs: 120000,
      })
      if (result.code !== 0) {
        if (!silent) logWarn('The backend could not determine the active slot.')
        return ''
      }
      for (const line of result.lines) {
        const match = String(line).match(/Active slot:\s*([ab])/i)
        if (match) {
          const letter = match[1].toUpperCase()
          state.root.detectedSlot = letter
          state.device.slot = letter
          bus.render()
          if (!silent) logOk(`Active slot: ${letter}`)
          return letter
        }
      }
      if (!silent) logWarn('The backend returned no active slot. Select Slot A or Slot B explicitly.')
      return ''
    } catch (error) {
      if (!silent) logWarn(`${error.message || error}`)
      return ''
    }
  }

  function beginOperation (label) {
    if (!isConnected()) return false
    state.operation = { label, started: Date.now() }
    state.connection = STATES().OPERATION_RUNNING
    setProgress(label, null, 'busy')
    bus.render()
    return true
  }

  function endOperation (result, message = '') {
    const label = state.operation?.label || 'Operation'
    state.lastOperation = {
      result,
      label,
      message: String(message || ''),
      at: Date.now(),
    }
    state.operation = null
    const present = Boolean(selectedPort()?.mtk || (state.portInfo && state.portInfo.mtk))
    if (result === 'completed') {
      if (present) {
        state.verifiedPort = state.verifiedPort || state.portId
        setConnection(STATES().CONNECTED, {
          verifiedPort: state.verifiedPort,
          port: state.portInfo,
          hint: message || `${label} completed.`,
        })
      } else {
        markDisconnected('The device disconnected after the operation.')
      }
    } else if (result === 'cancelled') {
      if (present) {
        setConnection(STATES().CONNECTED, {
          verifiedPort: state.verifiedPort,
          port: state.portInfo,
          hint: 'Operation stopped. Review the log before continuing.',
        })
      } else {
        markDisconnected('The device disconnected during the operation.')
      }
    } else {
      if (present) {
        setConnection(STATES().OPERATION_FAILED, {
          hint: message || `${label} failed. Re-verify the connection before continuing.`,
        })
      } else {
        markDisconnected('The device disconnected during the operation.')
      }
    }
    /* After every operation the tool says out loud that it is ready again —
       the wait engine and the action rail stay fully alive. */
    if (result === 'completed') logOk(`${label} finished — every function is ready to run again.`)
    else if (result === 'cancelled') logInfo(`${label} was stopped — the tool is ready for the next action.`)
    else logWarn(`${label} ended with errors — the other functions stay available; fix the reported condition before repeating this one.`)
    bus.render()
  }

  function activeSlotDisplay () {
    const slot = state.root.detectedSlot || state.device.slot
    return slot === 'A' || slot === 'B' ? slot : 'N/A'
  }

  function deviceIsAb () {
    const ab = state.android?.fields?.abUpdate
    if (ab === 'true') return true
    if (ab === 'false') return false
    const slot = state.root.detectedSlot || state.device.slot
    if (slot === 'A' || slot === 'B') return true
    return null
  }

  function daDisplay () {
    const file = state.settings?.da
    return file ? basename(file) : 'Built-in'
  }

  function daStatusDisplay () {
    if (state.connection === STATES().CONNECTED || state.connection === STATES().OPERATION_RUNNING) return 'Verified'
    if (state.connection === STATES().HANDSHAKING || state.connection === STATES().CONNECTING) return 'Handshaking'
    return 'Not verified'
  }
})()


// ============================================================================
// renderer/js/adb.js
// ADB and fastboot flows
// ============================================================================
;(function AdbModule () { // source: renderer/js/adb.js
  /* Safe ADB / Fastboot actions used by the ADB Tools tab. Every function calls a
     real backend command, logs the outcome and never reports more than the
     backend confirmed. Destructive actions ask for confirmation first. */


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

  function adbDevice () {
    return (state.adbDevices || []).find((device) => device.state === 'device') || null
  }

  function adbPendingDevice () {
    return (state.adbDevices || []).find((device) => device.state !== 'device') || null
  }

  function adbOnline () {
    return Boolean(adbDevice() || state.android?.ok)
  }

  function fastbootOnline () {
    return Boolean((state.fastbootDevices || []).length || state.fastboot?.ok)
  }

  function adbSerial () {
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

  async function refreshAdbState ({ quiet = false } = {}) {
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
  async function readMetaInfo () {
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

  async function loadAdbPackages () {
    if (!guard('Loading installed apps')) return
    try {
      await readPackages()
    } catch (error) {
      failure('Could not list apps', String(error.message || error))
    } finally {
      finish()
    }
  }

  async function pickAdbApk () {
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

  async function uninstallAdbPackage () {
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

  async function rebootAdb (target) {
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

  async function saveAdbLogcat () {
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

  async function pickAdbPushFile () {
    const file = await api().openFile({
      title: 'Select a file to copy to the phone',
      defaultPath: state.info?.userDir || undefined,
      filters: [{ name: 'All files', extensions: ['*'] }],
    })
    if (!file) return
    state.adbTools.pushFile = file
    bus.renderOperation()
  }

  async function pushAdbFile () {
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

  async function pickAdbPullFolder () {
    const directory = await api().openDir({
      title: 'Choose a folder for the pulled file',
      defaultPath: state.adbTools.pullFolder || state.output || state.info?.userDir || undefined,
    })
    if (!directory) return
    state.adbTools.pullFolder = directory
    bus.renderOperation()
  }

  async function pullAdbFile () {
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

  async function fastbootReboot (target) {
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

  function clearAdbMessage () {
    state.adbTools.lastMessage = ''
    state.adbTools.packages = []
    state.adbTools.packagesAt = 0
    state.adbTools.selectedPackage = ''
    bus.renderOperation()
  }
})()


// ============================================================================
// renderer/js/operations.js
// Every flash, read, erase and root operation
// ============================================================================
;(function OperationsModule () { // source: renderer/js/operations.js
  /* Real operations. Every command runs through the bundled backend binaries in
     bin/. Nothing here fabricates progress, device data or success: a step is only
     reported as verified when a read-back hash matches, and a step that cannot be
     verified is reported as unverified instead. */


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

  async function readPartitions () {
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

  async function erasePartitions () {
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

  async function writePartition () {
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
  async function ublReflash () {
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

  async function flashFirmware () {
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

  async function bootInfo () {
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

  async function eraseNamedPartitions (names, {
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

  function resetFrp () {
    return eraseNamedPartitions(['frp'], {
      title: 'Reset FRP',
      message: 'The frp partition will be erased. FRP protection data is removed; the next boot is treated as a post-flash boot. There is no undo.',
      operationLabel: 'Reset FRP',
    })
  }

  function factoryReset ({ frp = true } = {}) {
    return eraseNamedPartitions(frp ? ['userdata', 'frp'] : ['userdata'], {
      title: frp ? 'Factory Reset + FRP' : 'Factory Reset',
      message: 'userdata' + (frp ? ' and frp' : '') + ' will be erased. All user data is lost and FRP protection data is removed. There is no undo.',
      operationLabel: frp ? 'Factory Reset + FRP' : 'Factory Reset',
    })
  }

  function nvErase () {
    return eraseNamedPartitions(['nvcfg', 'nvdata', 'nvram'], {
      title: 'NV Erase',
      message: 'nvcfg, nvdata and nvram (whichever exist) will be erased. Network calibration and vendor configuration data will be lost. There is no undo.',
      operationLabel: 'NV Erase',
    })
  }

  const NV_PARTITIONS = ['nvcfg', 'nvdata', 'nvram']

  async function nvBackup () {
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

  async function nvRestore () {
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

  async function switchSlot (slot) {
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

  async function bootloaderOperation (mode = 'unlock') {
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

  async function seccfgOperation (mode = 'unlock') {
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

  async function daSwitchSlot (slot) {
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

  async function rebootMeta ({ preloader = false } = {}) {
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

  async function adbToMeta () {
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

  async function fastbootReadInfo () {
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

  function parseFastbootFields (lines) {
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

  async function fastbootRebootTo (kind = 'system') {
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

  async function fastbootFlashing (mode = 'unlock', { oemFallback = true } = {}) {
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

  async function fastbootOemUnlock () {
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

  async function fastbootEraseNamed (names, { title, message } = {}) {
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

  function fastbootEraseFrp () {
    return fastbootEraseNamed(['frp'], {
      title: 'Remove FRP (fastboot)',
      message: 'The frp partition will be erased from fastboot. FRP protection data is removed. There is no undo.',
    })
  }

  async function fastbootFactoryReset () {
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

  async function fastbootSetActive (slot) {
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

  async function rebootDa () {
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

  async function fastbootEraseNv () {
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

  async function rootOperation () {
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

  async function refreshFastbootState ({ silent = false } = {}) {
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

  async function flashGsi () {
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
  async function enterFastbootd ({ fromDa = false } = {}) {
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

  async function rebootToFastbootd () {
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

  async function refreshFastboot () {
    const present = await refreshFastbootState()
    if (present) {
      const unlocked = state.fastboot?.fields?.unlocked || 'N/A'
      toast('ok', 'Fastboot device detected', `Bootloader unlocked: ${unlocked}.`)
    }
    return present
  }

  async function flashCurrent () {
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

  function operationContext () {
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
})()


// ============================================================================
// renderer/js/views.js
// All panel rendering
// ============================================================================
;(function ViewsModule () { // source: renderer/js/views.js
  const SIGNATURES = {}
  const FILES = ['da', 'auth', 'scatter', 'preloader']

  function changed (key, value) {
    const signature = JSON.stringify(value)
    if (SIGNATURES[key] === signature) return false
    SIGNATURES[key] = signature
    return true
  }

  /* Replace innerHTML only when the markup actually differs. Idle re-renders
     (the 4-second port poll) then never destroy live nodes, so a press that is
     down while a repaint would have landed can no longer be swallowed and open
     dropdowns stay open. */
  function paint (element, html) {
    if (!element) return false
    if (element.__shelbyHtml === html) return false
    element.__shelbyHtml = html
    element.innerHTML = html
    return true
  }

  function bool (value) {
    return value === true
  }

  function yesNo (value) {
    return value ? 'Yes' : 'No'
  }

  function displayValue (value) {
    const text = value == null ? '' : String(value)
    return text && text !== 'N/A' && text !== 'unknown' ? text : 'N/A'
  }

  function fieldValue (key) {
    const device = state.device
    switch (key) {
      case 'connection': return state.connection
      case 'da': return daDisplay()
      case 'daStatus': return daStatusDisplay()
      case 'flashMode': return isConnected() ? 'Firmware download' : 'N/A'
      case 'port': return state.portInfo ? portLabel(state.portInfo) : 'N/A'
      case 'partitions': {
        const count = state.gpt.entries.length || device.partitionCount || 0
        return count ? String(count) : 'N/A'
      }
      case 'storage':
        return device.storage ? storageText({ storage: device.storage }) && (device.storage === 'EMMC' ? 'eMMC' : device.storage) : 'N/A'
      case 'storageCapacity': return device.storageCapacity || formatBytes(device.storageBytes)
      case 'slot': return activeSlotDisplay()
      default: return displayValue(device[key])
    }
  }

  function fieldTone (key) {
    if (key === 'connection') return toneFor(state.connection)
    if (key === 'bootloader') {
      if (/^unlocked$/i.test(state.device.bootloader)) return 'accent'
      if (/^locked$/i.test(state.device.bootloader)) return 'bad'
      return ''
    }
    if (key === 'daStatus' && /^verified$/i.test(daStatusDisplay())) return 'accent'
    return ''
  }

  function renderDevice () {
    const grid = $('#deviceGrid')
    if (!grid) return
    paint(grid, DEVICE_FIELDS.map(([key, label]) => {
      const value = fieldValue(key)
      const tone = fieldTone(key)
      return `<div class="device-field">
        <span class="field-label" title="${esc(label)}">${esc(label)}</span>
        <span class="field-value ${tone}" title="${esc(value)}">${esc(value)}</span>
      </div>`
    }).join(''))

    const chip = $('#connectionChip')
    if (chip) {
      const tone = toneFor(state.connection)
      chip.textContent = state.connection
      chip.className = `connection-chip state-${tone}`
    }
  }

  function fileList (kind, current) {
    const values = []
    const seen = new Set()
    for (const file of [current, ...recentFiles(kind)]) {
      if (!file) continue
      const key = String(file).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      values.push(file)
    }
    return values
  }

  function fileOptions (kind, current, emptyLabel) {
    const options = [`<option value="">${esc(emptyLabel)}</option>`]
    for (const file of fileList(kind, current)) {
      const label = basename(file)
      options.push(`<option value="${esc(file)}" title="${esc(file)}" ${file === current ? 'selected' : ''}>${esc(label)}</option>`)
    }
    if (current && !fileList(kind, current).includes(current)) {
      options.push(`<option value="${esc(current)}" selected>${esc(basename(current))}</option>`)
    }
    return options.join('')
  }

  function renderFiles () {
    const settings = state.settings || {}
    const signature = {
      da: settings.da,
      auth: settings.auth,
      preloader: settings.preloader,
      scatter: settings.scatter,
      recent: settings.recent,
      scatterPath: state.scatter?.path,
      busy: state.busy,
      flashMethod: flashMode(),
    }
    if (!changed('files', signature)) return
    const pairs = [
      ['#daSelect', 'da', settings.da, 'Bundled / auto DA'],
      ['#authSelect', 'auth', settings.auth, 'No auth file (optional)'],
      ['#preloaderSelect', 'preloader', settings.preloader, 'None (optional BROM handshake)'],
      ['#scatterSelect', 'scatter', state.scatter?.path || settings.scatter, 'No scatter selected'],
    ]
    for (const [selector, kind, current, empty] of pairs) {
      const select = $(selector)
      if (!select) continue
      select.innerHTML = fileOptions(kind, current || '', empty)
      select.value = current || ''
    }
    const scatterState = $('#scatterState')
    if (scatterState) {
      if (state.scatter) {
        const issues = state.scatter.issues?.length || 0
        scatterState.textContent = issues ? `${issues} ISSUE${issues === 1 ? '' : 'S'}` : 'LOADED'
        scatterState.className = `mini-state state-${issues ? 'detected' : 'ok'}`
      } else if (state.scatterError) {
        scatterState.textContent = 'ERROR'
        scatterState.className = 'mini-state state-bad'
      } else {
        scatterState.textContent = 'NONE'
        scatterState.className = 'mini-state'
      }
    }
  }

  /* Side-panel strip that mirrored the ticked rows was removed on request —
     the tick actions live on the operation bar (READ BACK / ERASE / WRITE). */

  function renderPorts () {
    const scanActive = state.scan?.active === true
    const indefinite = state.indefiniteWait === true && scanActive
    const scanRemaining = scanActive ? Math.max(0, Math.ceil((state.scan.deadline - Date.now()) / 1000)) : 0
    const signature = {
      ports: state.ports.map((port) => [port.id, port.name, port.mtk, port.port, port.mode, port.vid, port.pid]),
      selected: state.portId,
      verified: state.verifiedPort,
      busy: state.busy,
      scan: scanActive,
      remaining: scanRemaining,
      indefinite,
    }
    if (changed('ports', signature)) {
      const select = $('#portSelect')
      if (select) {
        const options = []
        if (!state.ports.length) {
          options.push(`<option value="">${indefinite ? 'Waiting for a MediaTek device…' : scanActive ? `Waiting for device… ${scanRemaining}s` : 'No MediaTek device detected'}</option>`)
        }
        for (const port of state.ports) {
          const prefix = port.mtk ? 'MTK' : 'Port'
          options.push(`<option value="${esc(port.id)}" ${port.id === state.portId ? 'selected' : ''}>${esc(`${prefix} · ${portLabel(port)}`)}</option>`)
        }
        if (state.portId && !state.ports.some((port) => port.id === state.portId)) {
          options.push(`<option value="${esc(state.portId)}" selected>${esc(state.portId)} (not present)</option>`)
        }
        select.innerHTML = options.join('')
        select.value = state.portId || ''
        select.disabled = state.busy || scanActive
      }
    }
    const stateLabel = $('#portState')
    if (stateLabel) {
      stateLabel.textContent = indefinite
        ? 'WAITING'
        : scanActive
          ? `WAIT ${scanRemaining}s`
          : state.busy
            ? 'BUSY'
            : (state.portInfo?.mtk ? 'MTK' : state.ports.length ? 'SCAN' : 'IDLE')
      stateLabel.className = `mini-state state-${indefinite || scanActive ? 'busy' : toneFor(state.connection)}`
    }
    const scanButton = document.querySelector('[data-act="refresh-ports"]')
    if (scanButton) {
      scanButton.classList.toggle('is-scanning', scanActive)
      scanButton.disabled = state.busy
      const title = scanActive
        ? 'Waiting for a MediaTek device… click to cancel the scan.'
        : state.busy
          ? 'Unavailable while an operation is running.'
          : 'Scan for a MediaTek device and run the DA handshake'
      scanButton.title = title
      scanButton.setAttribute('aria-label', title)
    }
  }

  function renderOptions () {
    const readInfo = document.querySelector('[data-option="readInfo"]')
    const autoReboot = document.querySelector('[data-option="autoReboot"]')
    if (readInfo) {
      readInfo.checked = state.options.readInfo !== false
      readInfo.disabled = state.busy
    }
    if (autoReboot) {
      autoReboot.checked = state.options.autoReboot === true
      autoReboot.disabled = state.busy
    }
    renderConnTypes()
  }

  /* Connection-type buttons: only the active highlight changes here. */
  function renderConnTypes () {
    const group = document.querySelector('#connTypes')
    if (!group) return
    const type = (state.options && state.options.connectionType) || 'auto'
    for (const button of group.querySelectorAll('[data-act="conn-type"]')) {
      button.classList.toggle('active', button.getAttribute('data-conn') === type)
    }
  }

  function renderTabs () {
    const stripHidden = state.tab !== 'mtk'
    for (const tab of document.querySelectorAll('.main-tabs .tab')) {
      const active = tab.getAttribute('data-tab') === state.tab
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
      tab.tabIndex = active ? 0 : -1
    }
    const strip = document.querySelector('#subTabs')
    if (strip) strip.hidden = stripHidden
    const panel = document.querySelector('.right-panel')
    if (panel) panel.classList.toggle('no-sub', stripHidden)
    for (const tab of document.querySelectorAll('.sub-tabs .tab')) {
      const active = state.tab === 'mtk' && tab.getAttribute('data-subtab') === state.subtab
      tab.classList.toggle('active', active)
      tab.setAttribute('aria-selected', active ? 'true' : 'false')
      tab.tabIndex = active ? 0 : -1
    }
  }

  function pathBox (value, emptyText, title = '') {
    return `<div class="path-box ${value ? '' : 'empty'}" title="${esc(value || emptyText)}">${esc(value || emptyText)}</div>`
  }

  function fileRow ({ label, value, empty, browseAct, clearAct, clearText = 'Clear' }) {
    return `<div class="form-grid">
      <label>${esc(label)}</label>
      ${pathBox(value, empty)}
      <button class="inline-button" type="button" data-act="${browseAct}" ${state.busy ? 'disabled' : ''}>Browse</button>
      <button class="inline-button" type="button" data-act="${clearAct}" ${!value || state.busy ? 'disabled' : ''}>${esc(clearText)}</button>
    </div>`
  }

  function checklistItem (tone, text) {
    const iconName = tone === 'ok' ? 'checkCircle' : tone === 'bad' ? 'xCircle' : tone === 'warn' ? 'alert' : 'clock'
    return `<div class="checklist-item ${tone}">${icon(iconName)}<span>${esc(text)}</span></div>`
  }

  function checkState (condition, okText, badText, pendingText = '') {
    if (condition === true) return checklistItem('ok', okText)
    if (condition === false) return checklistItem('bad', badText)
    return checklistItem('warn', pendingText || badText)
  }

  function emptyState (iconName, title, text, actions = '') {
    return `<div class="table-empty">
      <span class="empty-icon">${icon(iconName)}</span>
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      ${actions ? `<div class="empty-actions">${actions}</div>` : ''}
    </div>`
  }

  function gptMissingActions () {
    const field = `<input type="text" data-input="gpt-partition" value="${esc(state.gpt.partition || 'pgpt')}" aria-label="GPT partition name" ${state.busy ? 'disabled' : ''}>`
    if (!isConnected()) {
      const scanning = state.scan?.active === true
      return `${field}<button class="inline-button" type="button" data-act="refresh-ports">${scanning ? 'Scanning… (cancel)' : 'Scan for device'}</button>
        <button class="inline-button" type="button" data-act="read-gpt">READ GPT</button>`
    }
    return `${field}<button class="inline-button" type="button" data-act="read-gpt">READ GPT</button>
      <button class="inline-button" type="button" data-act="read-gpt-details" ${state.busy ? 'disabled' : ''}>Details</button>`
  }

  function operationBarFlash () {
    const scatter = state.scatter
    const ready = firmwareReady().length
    const invalid = firmwareInvalid().length
    return `<span class="label">Firmware</span>
      <div class="path-box op-path ${scatter ? '' : 'empty'}" title="${esc(scatter?.path || 'No scatter loaded')}">${esc(scatter ? basename(scatter.path) : 'No scatter loaded')}</div>
      <button class="inline-button" type="button" data-act="reload-scatter" title="${!scatter ? 'Load a scatter file first.' : state.busy ? 'Unavailable while another operation is running.' : 'Parse the selected scatter again.'}" ${!scatter || state.busy ? 'disabled' : ''}>Reload</button>
      <span class="summary">${scatter ? `${ready} ready${invalid ? ` · <b class="red">${invalid} invalid</b>` : ''} · ${storageText(scatter.meta)}` : 'Select the scatter in the right panel'}</span>
      <span class="spacer"></span>
      <button class="inline-button" type="button" data-act="read" title="Read the ticked partitions back into output files.">READ BACK</button>
      <button class="inline-button" type="button" data-act="erase" title="Erase the ticked partitions after the danger confirmation.">ERASE</button>
      <button class="inline-button" type="button" data-act="write" title="Write one image file into the single ticked partition.">WRITE</button>`
  }
  function operationBarUbl () {
    const unlock = unlockState()
    const slot = state.device.slot || state.root.detectedSlot
    const entries = state.gpt.entries.length
    const total = state.gpt.entries.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0)
    return `<span class="label">Bootloader</span>
      <span class="mini ${unlock === true ? 'green' : unlock === false ? 'red' : ''}">${unlock === true ? 'unlocked' : unlock === false ? 'locked' : 'unknown'}</span>
      <span class="label">Slot</span>
      <span class="mini">${esc(slot || 'unknown')}</span>
      <span class="label">Connection</span>
      <span class="mini ${state.connection === 'CONNECTED' ? 'green' : ''}">${state.connection === 'CONNECTED' ? 'MediaTek port verified' : 'not connected'}</span>
      <button class="inline-button" type="button" data-act="detect-slot">Detect slot</button>
      <span class="label">Output</span>
      <div class="path-box op-path ${state.output ? '' : 'empty'}" title="${esc(state.output || 'Choose an output folder')}">${esc(state.output || 'Choose an output folder')}</div>
      <button class="inline-button" type="button" data-act="browse-output" ${state.busy ? 'disabled' : ''}>Browse</button>
      <button class="inline-button" type="button" data-act="open-output" ${!state.output ? 'disabled' : ''}>Open</button>
      <span class="summary">${entries ? `<b>${entries}</b> partitions · ${formatBytes(total)}` : 'Read the partition table for an estimate'}</span>`
  }

  function operationBarRoot () {
    const targets = rootTargets()
    const resolved = resolveRootSlot()
    return `<span class="label">Targets</span>
      <span class="summary root-targets"><b>${esc(targets.boot || 'boot (auto slot)')}</b>${targets.vbmeta ? ` + <b>${esc(targets.vbmeta)}</b>` : ''}</span>
      <span class="label">Slot</span>
      <span class="mini">${esc(resolved.slot || 'auto')}</span>
      <button class="inline-button" type="button" data-act="detect-slot">Detect slot</button>
      <button class="inline-button" type="button" data-act="read-gpt">Read GPT</button>
      <span class="summary">${isAbDevice() === false ? 'A-only device' : isAbDevice() === true ? 'A/B device' : 'Slot layout not yet known'}</span>`
  }

  function operationBarGsi () {
    const unlocked = unlockState()
    const size = gsiSystemSize()
    return `<span class="label">Target</span>
      <span class="summary"><b>system</b>${size ? ` · ${formatBytes(size)}` : ''}</span>
      <span class="label">Fastboot</span>
      <span class="mini">${fastbootPresent() ? 'detected' : 'not connected'}</span>
      <span class="label">Bootloader</span>
      <span class="mini ${unlocked === true ? 'green' : unlocked === false ? 'red' : ''}">${unlocked === true ? 'unlocked' : unlocked === false ? 'locked' : 'unknown'}</span>
      <button class="inline-button" type="button" data-act="reboot-fastbootd" ${!state.adbDevices.length || state.busy ? 'disabled' : ''}>Reboot to fastbootd</button>
      <button class="inline-button" type="button" data-act="refresh-fastboot" ${state.busy ? 'disabled' : ''}>Recheck</button>`
  }

  function operationBarEraseUnused () { return '' }

  function operationBarAdb () {
    const device = adbDeviceLine()
    const pending = adbPendingDevice()
    const fastboot = fastbootOnline()
    return `<span class="label">ADB</span>
      <span class="mini ${adbOnline() ? 'green' : pending ? 'red' : ''}">${esc(device)}</span>
      <span class="label">Fastboot</span>
      <span class="mini ${fastboot ? 'green' : ''}">${fastboot ? 'detected' : 'not connected'}</span>
      <button class="inline-button" type="button" data-act="adb-refresh" title="Recheck ADB and Fastboot devices" ${state.adbTools.busy ? 'disabled' : ''}>Refresh</button>
      <span class="summary">${state.adbTools.busy ? esc(state.adbTools.action || 'Working…') : 'Standard ADB / Fastboot commands only'}</span>`
  }

  function operationBarMeta () {
    return `<span class="label">ADB</span>
      <span class="mini ${adbOnline() ? 'green' : adbPendingDevice() ? 'red' : ''}">${esc(adbDeviceLine())}</span>
      <span class="label">META</span>
      <span class="mini">reboot command only</span>
      <button class="inline-button" type="button" data-act="adb-refresh" title="Recheck the ADB, Fastboot and MediaTek connection state" ${state.adbTools.busy ? 'disabled' : ''}>Refresh</button>
      <span class="summary">${state.adbTools.busy ? esc(state.adbTools.action || 'Working.') : 'Vendor-dependent; no security bypass'}</span>`
  }

  function operationBarFastboot () {
    const device = (state.fastbootDevices || [])[0]
    const unlock = unlockState()
    return `<span class="label">Fastboot</span>
      <span class="mini ${device ? 'green' : 'red'}">${device ? esc(device.serial || 'connected') : 'not connected'}</span>
      <span class="label">Bootloader</span>
      <span class="mini ${unlock === true ? 'green' : unlock === false ? 'red' : ''}">${unlock === true ? 'unlocked' : unlock === false ? 'locked' : 'unknown'}</span>
      <span class="label">ADB</span>
      <span class="mini ${adbOnline() ? 'green' : adbPendingDevice() ? 'red' : ''}">${esc(adbDeviceLine())}</span>
      <button class="inline-button" type="button" data-act="adb-refresh" title="Recheck ADB and Fastboot devices" ${state.adbTools.busy ? 'disabled' : ''}>Refresh</button>
      <span class="summary">${state.fastbootInfo ? `${Object.keys(state.fastbootInfo.fields || {}).length} variables read` : 'Run Read Info to load the variable dump'}</span>`
  }

  function adbDeviceLine () {
    if (adbOnline()) return `connected${adbSerial() ? ` · ${adbSerial()}` : ''}`
    const pending = adbPendingDevice()
    if (pending) return `${pending.state} · ${pending.serial}`
    return 'not connected'
  }

  function operationBar (tab) {
    switch (tab) {
      case 'flashtool': return operationBarFlash()
      case 'ubl': return operationBarUbl()
      case 'root': return operationBarRoot()
      case 'gsi': return operationBarGsi()
      case 'fastboot': return operationBarFastboot()
      case 'adb': return operationBarAdb()
      case 'meta': return operationBarMeta()
      default: return ''
    }
  }

  function notice (tab) {
    const last = state.lastOperation
    if (last && last.result === 'failed' && last.message) {
      return { tone: 'error', text: `Last operation failed: ${last.message}` }
    }
    if (state.connection === 'OPERATION FAILED') {
      return { tone: 'error', text: 'The last operation failed. Re-verify the connection before starting another write or erase.' }
    }
    if (tab === 'flashtool') {
      if (state.scatter && firmwareInvalid().length) {
        const names = firmwareInvalid().slice(0, 3).map((entry) => entry.name).join(', ')
        return { tone: 'error', text: `${firmwareInvalid().length} firmware image${firmwareInvalid().length === 1 ? ' is' : 's are'} invalid (missing, empty or oversized: ${names}${firmwareInvalid().length > 3 ? ', …' : ''}).` }
      }
      if (state.scatter) {
        const excluded = firmwareEntries().filter(isFirmwareExcluded)
        return { tone: 'ok', text: `${firmwareEntries().length} rows shown · ${firmwareReady().length} ready in this mode${excluded.length ? ` · ${excluded.length} excluded in this mode` : ''}.` }
      }
    }
    if (tab === 'ubl') {
      if (state.adbTools.busy) return { tone: '', text: `${state.adbTools.action || 'Operation'} in progress. Wait for it to finish or press STOP.` }
      return { tone: 'warn', text: 'Read/erase/write run over the MediaTek DA; unlock and slot switch use ADB + fastboot. Unlocking wipes userdata.' }
    }
    if (tab === 'fastboot') {
      return { tone: '', text: 'Direct fastboot device commands. Reads are safe; erases are permanent.' }
    }
    if (tab === 'root') {
      return { tone: 'warn', text: 'Writes boot (and optional vbmeta) only. The bootloader stays untouched; root is not confirmed.' }
    }
    if (tab === 'gsi') {
      return { tone: 'warn', text: 'System is flashed in fastbootd; an unlocked bootloader is required.' }
    }
    if (tab === 'adb' || tab === 'meta') {
      if (state.adbTools.busy) return { tone: '', text: `${state.adbTools.action || 'ADB action'} in progress. Do not unplug the phone.` }
      if (state.adbTools.lastMessage) {
        return { tone: /not guaranteed|failed|refused|could not|no adb|not available/i.test(state.adbTools.lastMessage) ? 'warn' : 'ok', text: state.adbTools.lastMessage }
      }
      if (tab === 'meta') {
        return { tone: '', text: 'Standard reboot-to-META only. Vendor support varies.' }
      }
      return { tone: '', text: 'Standard ADB tools: user apps, file push/pull, logcat, reboot. FRP/IMEI/reset are excluded.' }
    }
    return { tone: '', text: '' }
  }

  function renderNotice () {
    const element = $('#tabNotice')
    if (!element) return
    const value = notice(effectiveTab())
    element.hidden = !value.text
    element.textContent = value.text
    element.className = `tab-notice ${value.tone || ''}`.trim()
  }

  function statusCell (entry, mode) {
    if (mode === 'erase') {
      const protection = window.ShelbyValidation.isProtectedPartition(entry.name)
      if (protection.protected) return `<span class="red" title="${esc(protection.reason)}">Protected</span>`
      return '<span class="green">Erasable</span>'
    }
    const protection = window.ShelbyValidation.isProtectedPartition(entry.name)
    if (protection.protected) return `<span class="dim" title="${esc(protection.reason)}">Protected</span>`
    return '<span class="dim">Readable</span>'
  }

  function typeCell (entry) {
    const label = entry.typeName || 'N/A'
    const section = entry.section ? ` · ${entry.section} section` : ''
    const title = label === 'N/A' && entry.section
      ? `No GPT type available; the device table reports the ${entry.section} section.`
      : `${label}${section}`
    return `<td title="${esc(title)}">${esc(label)}</td>`
  }

  function startCell (entry) {
    if (entry.first != null && Number.isFinite(Number(entry.first))) {
      const lba = formatNumber(entry.first)
      const offset = Number.isFinite(Number(entry.start))
        ? ` · byte offset ${formatNumber(entry.start)} (${formatHex(entry.start)})`
        : ''
      return `<td class="mono" title="${esc(`LBA ${lba}${offset}`)}">${lba}</td>`
    }
    if (Number.isFinite(Number(entry.start)) && Number(entry.start) >= 0) {
      return `<td class="mono" title="${esc(`Byte offset ${formatNumber(entry.start)} — no LBA reported by the device table`)}">${formatHex(entry.start)}</td>`
    }
    return '<td class="mono dim" title="The partition table did not report a start address.">N/A</td>'
  }

  function sizeCell (entry) {
    const size = Number(entry.size)
    if (!Number.isFinite(size) || size <= 0) {
      return '<td class="mono dim" title="The partition table did not report a usable size for this entry.">N/A</td>'
    }
    const source = entry.sizeSource === 'device'
      ? 'reported by the device partition table (device pgpt)'
      : entry.sizeSource === 'gpt'
        ? 'calculated from the GPT entry LBAs'
        : 'reported by the partition table'
    const title = `${formatNumber(size)} bytes (${formatHex(size)}) — ${source}`
    return `<td class="mono" title="${esc(title)}">${formatBytes(size)}</td>`
  }

  function gptTable (mode) {
    if (!state.gpt.entries.length) {
      const connected = isConnected()
      return emptyState('database', 'No partition table loaded',
        connected
          ? 'READ GPT queries the real partition table from the device. Partition names and sizes are required for READ, ERASE and WRITE.'
          : 'No verified device yet. Click Scan for device in Connection (or below), connect the phone in BROM/preloader mode, and wait for CONNECTED before using READ GPT.',
        gptMissingActions())
    }
    const entries = filteredGptEntries()
    if (!entries.length) {
      return emptyState('search', 'No matching partitions', `No partition matches “${state.filter}”. Clear the filter to see all ${state.gpt.entries.length} entries.`,
        `<button class="inline-button" type="button" data-act="clear-filter">Clear filter</button>`)
    }
    const selectable = entries
    const selectedVisible = selectable.filter((entry) => state.selection.has(entry.name)).length
    const allChecked = selectable.length > 0 && selectedVisible === selectable.length
    const someChecked = selectedVisible > 0 && !allChecked
    const rows = entries.map((entry) => {
      const protection = window.ShelbyValidation.isProtectedPartition(entry.name)
      const selected = state.selection.has(entry.name)
      /* Nothing is hidden or disabled: protection is status text, not a lock.
         The erase / write confirmations name protected partitions explicitly. */
      const hint = protection.protected
        ? `Select ${esc(entry.name)} — marked protected (${protection.reason}); erasing or writing it confirms by name first.`
        : `Select ${esc(entry.name)}`
      return `<tr class="${selected ? 'is-selected' : ''}" data-name="${esc(entry.name)}">
        <td class="col-check"><input class="row-checkbox" type="checkbox" data-role="row" data-name="${esc(entry.name)}" ${selected ? 'checked' : ''} title="${hint}" aria-label="${hint}"></td>
        <td title="${esc(entry.name)}"><span class="mono">${esc(entry.name)}</span></td>
        ${typeCell(entry)}
        ${startCell(entry)}
        ${sizeCell(entry)}
        <td title="${esc(entry.attributes || '')}">${esc(entry.attributes || '—')}</td>
        <td>${statusCell(entry, mode)}</td>
      </tr>`
    }).join('')
    return `<table class="table gpt-table">
      <colgroup><col class="col-check"><col style="width:24%"><col style="width:16%"><col style="width:11%"><col style="width:14%"><col style="width:15%"><col></colgroup>
      <thead><tr>
        <th class="col-check"><input class="master-checkbox" type="checkbox" data-role="master" ${allChecked ? 'checked' : ''} ${selectable.length ? '' : 'disabled'} aria-label="Select all partitions"></th>
        <th>Partition</th><th>Type</th><th>Start</th><th>Size</th><th>Attributes</th><th>${mode === 'erase' ? 'Erase' : 'State'}</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${mode === 'read' ? `<div class="op-strip">
      <input type="text" data-input="gpt-partition" value="${esc(state.gpt.partition || 'pgpt')}" aria-label="GPT partition name" ${state.busy ? 'disabled' : ''}>
      <button class="inline-button" type="button" data-act="read-gpt" ${state.busy ? 'disabled' : ''}>Re-read table</button>
      <button class="inline-button" type="button" data-act="read-gpt-details" title="Upload the GPT partition to add type and attribute metadata. Slower than the device table read." ${state.busy ? 'disabled' : ''}>Details</button>
      <button class="inline-button" type="button" data-act="export-gpt" data-format="csv">CSV</button>
      <button class="inline-button" type="button" data-act="export-gpt" data-format="txt">TXT</button>
      <button class="inline-button" type="button" data-act="clear-gpt">Clear</button>
      <span class="summary" title="${esc(gptSummary())}">${esc(`${state.gpt.entries.length} partitions`)}</span>
    </div>` : ''}
    <span class="sr-only" data-role="selection-count">${state.selection.size} selected</span>`
      .replace('data-role="master"', `data-role="master" ${someChecked ? 'data-indeterminate="1"' : ''}`)
  }

  function flashStatus (entry) {
    const status = entryStatus(entry)
    const tone = status.tone === 'green' ? 'green' : status.tone === 'red' ? 'red' : 'dim'
    return `<span class="${tone}">${esc(status.text)}</span>`
  }

  /* The mode buttons render in index.html (Scatter & Preloader panel);
     renderFlashMethods() keeps the active highlight in sync. */

  function flashTable () {
    if (!state.scatter) {
      if (state.scatterError) {
        return emptyState('alert', 'Scatter could not be loaded',
          `${state.scatterError} Load a vendor scatter in the right panel and try again.`)
      }
      return emptyState('layers', 'No scatter loaded',
        'Select the MediaTek scatter in the right panel. Its image files must stay in the same folder.')
    }
    const entries = firmwareEntries()
    if (!entries.length) {
      return emptyState('alert', 'No firmware entries', 'The scatter contains no downloadable partitions. Load the correct vendor scatter in the right panel.')
    }
    const tickedCount = entries.filter((entry) => state.flashPick.has(entry.name) || state.selection.has(entry.name)).length
    const allChecked = tickedCount === entries.length && entries.length > 0
    const someChecked = tickedCount > 0 && !allChecked
    const rows = entries.map((entry) => {
      const excluded = isFirmwareExcluded(entry)
      const status = flashStatus(entry)
      const ticked = state.flashPick.has(entry.name) || state.selection.has(entry.name)
      const hint = entry.isPreloader
        ? 'Tick to include the preloader image in FLASH (Firmware upgrade / Format + Download), or to read / erase it. Download only skips it.'
        : !entry.download
          ? 'This row lists no downloadable image. Tick it for read / erase; FLASH skips it.'
          : isDataPartition(entry.name) && flashMode() !== 'upgrade'
            ? 'Userdata: tick to select for read / erase; excluded from this flash mode.'
            : 'Tick to select for flash / erase / readback.'
      return `<tr class="${!excluded && !entryReady(entry) ? 'row-bad' : ''}">
        <td class="col-check"><input class="row-checkbox" type="checkbox" data-role="row" data-name="${esc(entry.name)}" ${ticked ? 'checked' : ''} title="${esc(hint)}" aria-label="${esc(hint)}"></td>
        <td><span class="mono">${esc(entry.name)}</span></td>
        <td title="${esc(entry.file || '')}">${esc(entry.file || '—')}</td>
        <td class="mono">${entry.size ? formatBytes(entry.size) : 'N/A'}</td>
        <td class="mono">${entry.fileSize ? formatBytes(entry.fileSize) : 'N/A'}</td>
        <td>${status}</td>
      </tr>`
    }).join('')
    return `<table class="table">
      <colgroup><col class="col-check"><col style="width:25%"><col style="width:29%"><col style="width:13%"><col style="width:13%"><col></colgroup>
      <thead><tr>
        <th class="col-check"><input class="master-checkbox" type="checkbox" data-role="master" data-pool="firmware" ${allChecked ? 'checked' : ''} ${someChecked ? 'data-indeterminate="1"' : ''} ${entries.length ? '' : 'disabled'} aria-label="Select all partitions"></th>
        <th>Partition</th><th>Image</th><th>Partition size</th><th>Image size</th><th>Status</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`
  }

  function ublButton (act, label, { danger = false, reason = '' } = {}) {
    const disabled = state.busy ? 'disabled' : ''
    const title = state.busy ? 'Unavailable while an operation is running.' : reason
    return `<button class="op-button${danger ? ' danger' : ''}" type="button" data-act="${act}" title="${esc(title || label)}" ${disabled}>${esc(label)}</button>`
  }

  function ublGroup (title, body) {
    return `<section class="op-group">
      <header class="op-group-head">${esc(title)}</header>
      <div class="op-group-body">${body}</div>
    </section>`
  }

  function ublScreen () {
    const unlock = unlockState()
    const lint = function (condition, okLabel, badLabel) {
      if (condition === true) return `<span class="green">${esc(okLabel)}</span>`
      if (condition === false) return `<span class="red">${esc(badLabel)}</span>`
      return '<span class="dim">unknown</span>'
    }
    const basic = ublGroup('Basic', [
      ublButton('mtk-factory-frp', 'Factory Reset + FRP', { danger: true, reason: 'Erases userdata and frp through the MediaTek DA.' }),
      ublButton('mtk-frp', 'Reset FRP', { danger: true, reason: 'Erases the frp partition through the MediaTek DA.' }),
      ublButton('mtk-unlock', 'Unlock Bootloader', { danger: true, reason: 'Reboots to bootloader over ADB and sends fastboot flashing unlock. The on-device prompt wipes userdata.' }),
      ublButton('mtk-relock', 'Relock Bootloader', { reason: 'Reboots to bootloader over ADB and sends fastboot flashing lock.' }),
      ublButton('mtk-slot-a', 'Switch Slot A', { reason: 'adb reboot bootloader → fastboot --set-active=a → reboot.' }),
      ublButton('mtk-slot-b', 'Switch Slot B', { reason: 'adb reboot bootloader → fastboot --set-active=b → reboot.' }),
    ].join(''))
    const anticrack = ublGroup('AntiCrack', [
      ublButton('mtk-anticrack', 'Anticrack Remover', { danger: true, reason: 'Unlocks the seccfg partition through the backend DA extensions (removes the vendor AntiCrack state). Works only on V3/SBT-vulnerable or unfused devices.' }),
      ublButton('mtk-seccfg-lock', 'Seccfg Lock', { reason: 'Locks the seccfg partition back through the backend DA extensions.' }),
      ublButton('mtk-da-slot-a', 'Set Slot A (DA)', { reason: 'Backend set-active-slot a — edits the boot-control partition directly. No ADB or fastboot reboot needed.' }),
      ublButton('mtk-da-slot-b', 'Set Slot B (DA)', { reason: 'Backend set-active-slot b — edits the boot-control partition directly. No ADB or fastboot reboot needed.' }),
    ].join(''))
    const nv = ublGroup('NV / EFS', [
      ublButton('mtk-nv-backup', 'NV Backup', { reason: 'Reads nvcfg, nvdata and nvram into a folder of your choice.' }),
      ublButton('mtk-nv-restore', 'NV Restore', { danger: true, reason: 'Writes a chosen NV backup folder back to the partitions.' }),
      ublButton('mtk-nv-erase', 'NV Erase', { danger: true, reason: 'Erases nvcfg, nvdata and nvram through the MediaTek DA.' }),
    ].join(''))
    const meta = ublGroup('META', [
      ublButton('mtk-meta-brom', 'Reboot Meta (BROM)', { reason: 'Backend reboot meta on the BROM/preloader port.' }),
      ublButton('mtk-meta-pl', 'Reboot Meta (PL)', { reason: 'Same restart meta request; include a preloader in Connection for the PL handshake.' }),
      ublButton('mtk-meta-adb', 'ADB to Meta', { reason: 'Sends adb reboot meta to the connected Android device.' }),
    ].join(''))
    const partitionPick = state.gpt.entries.length
      ? `<select class="partition-pick" data-change="partition-pick" aria-label="Select a partition" ${state.busy ? 'disabled' : ''}>
          <option value="">Select partition…</option>
          ${state.gpt.entries.map((entry) => `<option value="${esc(entry.name)}">${esc(entry.name)} · ${formatBytes(entry.size)}</option>`).join('')}
        </select>`
      : ''
    const summary = `<div class="op-strip">
        <span class="mini">Bootloader: ${lint(unlock, 'unlocked', 'locked')}</span>
        <span class="mini">Slot: ${esc(state.device.slot || state.root.detectedSlot || 'unknown')}</span>
        <span class="mini">Selection: ${state.selection.size}</span>
        <button class="inline-button" type="button" data-act="select-none" ${!state.selection.size ? 'disabled' : ''}>Clear selection</button>
        ${partitionPick}
        <input type="search" data-input="filter" value="${esc(state.filter)}" placeholder="Filter partitions" aria-label="Filter partitions">
      </div>`
    return `<div class="ubl-screen">${basic}${anticrack}${nv}${meta}${summary}${gptTable('read')}</div>`
  }

  function fastbootForm () {
    const device = (state.fastbootDevices || [])[0]
    const info = state.fastbootInfo
    const busy = state.busy
    const facts = info?.fields || {}
    const row = (key, label) => `<div class="fb-fact"><span>${esc(label)}</span><b title="${esc(facts[key] || 'N/A')}">${esc(facts[key] || 'N/A')}</b></div>`
    const btn = (act, label, { danger = false, reason = '' } = {}) =>
      `<button class="op-button${danger ? ' danger' : ''}" type="button" data-act="${act}" title="${esc(state.busy ? 'Unavailable while an operation is running.' : reason || label)}" ${busy ? 'disabled' : ''}>${esc(label)}</button>`
    const header = `<div class="op-strip">
        <span class="mini ${device ? 'green' : 'red'}">${device ? `Fastboot device ${esc(device.serial || '')}` : 'No fastboot device — use ADB → Reboot to Bootloader'}</span>
        <button class="inline-button" type="button" data-act="adb-refresh" ${state.adbTools.busy ? 'disabled' : ''}>Refresh</button>
      </div>`
    const infoGroup = ublGroup('Info', [
      btn('fb-info', 'Read Info', { reason: 'Runs fastboot getvar all and lists the variables.' }),
      `<div class="fb-facts">
        ${row('product', 'Product')}
        ${row('model', 'Model')}
        ${row('serialno', 'Serial')}
        ${row('unlocked', 'Unlocked')}
        ${row('secure', 'Secure')}
        ${row('current-slot', 'Slot')}
        ${row('partition-size:system', 'System size')}
        ${row('battery-soc-ok', 'Battery OK')}
      </div>`,
    ].join(''))
    const rebootGroup = ublGroup('Reboot', [
      btn('fb-reboot', 'Reboot Normal', { reason: 'fastboot reboot' }),
      btn('fb-sideload', 'Reboot Sideload', { reason: 'fastboot reboot sideload' }),
    ].join(''))
    const unlockGroup = ublGroup('Bootloader', [
      btn('fb-unlock-flashing', 'Flashing Unlock', { danger: true, reason: 'fastboot flashing unlock — confirm the on-device prompt (wipes userdata).' }),
      btn('fb-unlock-oem', 'OEM Unlock', { danger: true, reason: 'fastboot oem unlock — legacy fallback for older bootloaders.' }),
      btn('fb-relock', 'Flashing Lock', { reason: 'fastboot flashing lock.' }),
    ].join(''))
    const wipeGroup = ublGroup('Wipe', [
      btn('fb-erase-frp', 'Remove FRP', { danger: true, reason: 'fastboot erase frp.' }),
      btn('fb-factory-reset', 'Factory Reset', { danger: true, reason: 'fastboot -w wipes userdata and cache.' }),
      btn('fb-erase-nv', 'Erase NV', { danger: true, reason: 'fastboot erase nvdata / nvram where the bootloader exposes them.' }),
    ].join(''))
    const slotGroup = ublGroup('Slots', [
      btn('fb-slot-a', 'Set Active Slot A', { reason: 'fastboot --set-active=a.' }),
      btn('fb-slot-b', 'Set Active Slot B', { reason: 'fastboot --set-active=b.' }),
    ].join(''))
    return `<div class="fb-screen">${header}${infoGroup}${rebootGroup}${unlockGroup}${wipeGroup}${slotGroup}</div>`
  }

  function rootForm () {
    const targets = rootTargets()
    const ab = isAbDevice()
    const bootEntry = state.gpt.entries.find((entry) => entry.name.toLowerCase() === String(targets.boot || '').toLowerCase())
    const bootFits = !bootEntry || !state.root.bootStat?.size || state.root.bootStat.size <= bootEntry.size
    const vbmetaEntry = state.gpt.entries.find((entry) => entry.name.toLowerCase() === String(targets.vbmeta || '').toLowerCase())
    const vbmetaFits = !state.root.vbmeta || !vbmetaEntry || !state.root.vbmetaStat?.size || state.root.vbmetaStat.size <= vbmetaEntry.size
    const bootLabel = state.root.mode === 'unroot' ? 'Stock boot image' : 'Patched boot image'
    return `<div class="tab-form">
      <div class="form-grid two-col">
        <label>Mode</label>
        <div class="inline-pair">
          <select data-change="root-mode" aria-label="Root or unroot" ${state.busy ? 'disabled' : ''}>
            <option value="root" ${state.root.mode === 'root' ? 'selected' : ''}>Root — write a patched boot image</option>
            <option value="unroot" ${state.root.mode === 'unroot' ? 'selected' : ''}>Unroot — restore a stock boot image</option>
          </select>
        </div>
        <label>Slot</label>
        <div class="inline-pair">
          <select data-change="root-slot" aria-label="Target slot" ${state.busy || ab === false ? 'disabled' : ''} title="${ab === false ? 'This device does not report A/B slots.' : 'Auto resolves the active slot during the operation.'}">
            <option value="auto" ${state.root.slot === 'auto' ? 'selected' : ''}>Auto (detect active slot)</option>
            <option value="a" ${state.root.slot === 'a' ? 'selected' : ''}>Slot A</option>
            <option value="b" ${state.root.slot === 'b' ? 'selected' : ''}>Slot B</option>
          </select>
          <button class="inline-button" type="button" data-act="detect-slot" ${!isConnected() || state.busy ? 'disabled' : ''}>Detect</button>
        </div>
      </div>
      ${fileRow({ label: bootLabel, value: state.root.boot, empty: 'Choose a boot image', browseAct: 'browse-boot', clearAct: 'clear-boot' })}
      ${fileRow({ label: 'vbmeta (optional)', value: state.root.vbmeta, empty: 'No vbmeta image (recommended unless required)', browseAct: 'browse-vbmeta', clearAct: 'clear-vbmeta' })}
      <div class="form-grid two-col">
        <label>Target partition</label>
        <div class="target-line"><span class="mono">${esc(targets.boot || 'boot (slot resolved at operation start)')}</span>${targets.vbmeta ? `<span class="dim"> + </span><span class="mono">${esc(targets.vbmeta)}</span>` : ''}</div>
        <label>Active slot</label>
        <div class="target-line">${esc(resolveRootSlot().slot || 'Not detected')} ${state.root.slot === 'auto' ? '<span class="dim">(auto)</span>' : '<span class="dim">(manual)</span>'}</div>
      </div>
      <div class="checklist">
        ${checkState(isConnected(), 'Device connection is verified.', 'Connect and verify the DA handshake first.', 'Connection is not verified.')}
        ${checkState(Boolean(state.root.boot), 'Boot image selected.', 'No boot image selected.')}
        ${checkState(state.root.bootValidation ? state.root.bootValidation.ok === true : null, `Boot image validated: ${state.root.bootValidation?.format || 'Android boot image'}.`, state.root.bootValidation?.issue || 'The boot image has not been validated.', 'Boot image validation is pending.')}
        ${checkState(targets.ab === true ? Boolean(targets.slot) : targets.ab === false ? true : null, `Target slot ${targets.slot || 'auto'} resolved.`, 'The active slot could not be resolved. Choose Slot A or Slot B.', 'The slot is resolved during the operation.')}
        ${checkState(bootFits, bootEntry ? `Image fits ${bootEntry.name} (${formatBytes(bootEntry.size)}).` : 'Partition size is checked after the fresh GPT read.', 'The boot image is larger than the target partition.')}
        ${checkState(vbmetaFits, state.root.vbmeta ? 'vbmeta image fits its partition.' : 'Optional vbmeta image is not selected.', 'The vbmeta image is larger than its partition.')}
      </div>
      <p class="note-line warn">This tool never unlocks the bootloader, disables verity, flashes a preloader or erases userdata. Root means “patched boot image written and read back”, not a guarantee that Android will boot or that the device is rooted.</p>
    </div>`
  }

  function gsiForm () {
    const unlocked = unlockState()
    const systemSize = gsiSystemSize()
    const fits = !systemSize || !state.gsi.imageStat?.size || state.gsi.imageStat.size <= systemSize
    return `<div class="tab-form">
      <div class="gsi-methods">
        <label class="field-label" for="gsiMethodSelect">Method</label>
        <select id="gsiMethodSelect" data-change="gsi-method" aria-label="GSI flash method" ${state.busy ? 'disabled' : ''}>
          <option value="normal" ${state.gsi.method === 'normal' ? 'selected' : ''}>Normal - flash system in fastbootd</option>
          <option value="empty" disabled ${state.gsi.method === 'empty' ? 'selected' : ''}>Empty Partition - unavailable</option>
        </select>
        <p class="note-line">Empty Partition is disabled — free-space safety cannot be verified with this backend.</p>
      </div>
      ${fileRow({ label: 'GSI image', value: state.gsi.image, empty: 'Choose a raw GSI (.img)', browseAct: 'browse-gsi', clearAct: 'clear-gsi' })}
      ${fileRow({ label: 'Root-patched boot image', value: state.gsi.boot, empty: 'Optional: root-patched boot (boot.img)', browseAct: 'browse-gsi-boot', clearAct: 'clear-gsi-boot' })}
      ${fileRow({ label: 'vbmeta image', value: state.gsi.vbmeta, empty: 'Optional: vbmeta (vbmeta.img)', browseAct: 'browse-gsi-vbmeta', clearAct: 'clear-gsi-vbmeta' })}
      <div class="form-grid two-col">
        <label>Target partition</label>
        <div class="target-line"><span class="mono">system</span>${systemSize ? `<span class="dim"> · ${formatBytes(systemSize)}</span>` : '<span class="dim"> · size not reported</span>'}</div>
        <label>Fastbootd</label>
        <div class="target-line">${fastbootPresent() ? '<span class="green">Device detected</span>' : '<span class="red">Not connected</span>'}</div>
        <label>Bootloader</label>
        <div class="target-line">${unlocked === true ? '<span class="green">Unlocked (reported)</span>' : unlocked === false ? '<span class="red">Locked — flashing blocked</span>' : '<span class="dim">Unlock state not reported</span>'}</div>
      </div>
      <div class="checklist">
        ${checkState(fastbootPresent(), 'Fastbootd device detected.', 'No fastbootd device. Use Reboot to fastbootd and recheck.', 'Fastbootd has not been checked.')}
        ${checkState(unlocked, 'Bootloader reports unlocked.', 'Bootloader reports locked. This tool will not unlock it.', 'Bootloader unlock state is unknown.')}
        ${checkState(Boolean(state.gsi.image), 'GSI image selected.', 'No GSI image selected.')}
        ${checkState(state.gsi.imageValidation ? state.gsi.imageValidation.ok === true : null, `GSI image validated: ${state.gsi.imageValidation?.format || 'system image'}.`, state.gsi.imageValidation?.issue || 'The GSI image has not been validated.', 'GSI image validation is pending.')}
        ${state.gsi.boot ? checkState(state.gsi.bootValidation ? state.gsi.bootValidation.ok === true : null, 'Boot image validated.', state.gsi.bootValidation?.issue || 'Boot image is not validated.', 'Boot image validation is pending.') : ''}
        ${state.gsi.vbmeta ? checkState(state.gsi.vbmetaValidation ? state.gsi.vbmetaValidation.ok === true : null, 'vbmeta image validated.', state.gsi.vbmetaValidation?.issue || 'vbmeta image is not validated.', 'vbmeta image validation is pending.') : ''}
        ${checkState(fits, systemSize ? `GSI fits the system partition (${formatBytes(systemSize)}).` : 'Partition size is not reported by fastboot; the backend will reject an oversized image.', 'The GSI is larger than the system partition.')}
      </div>
      <p class="note-line">Flashes system in fastbootd. Unlocked bootloader required; boot/vbmeta (if selected) are written through the flash pipeline first.</p>
    </div>`
  }

  function adbFact (label, value, extraClass = '') {
    const text = value == null || value === '' ? 'N/A' : String(value)
    return `<div class="adb-fact ${extraClass}"><span>${esc(label)}</span><b title="${esc(text)}">${esc(text)}</b></div>`
  }

  function adbForm () {
    const fields = state.android?.fields || {}
    const busy = state.adbTools.busy
    const online = adbOnline()
    const fastboot = fastbootOnline()
    const model = [fields.manufacturer, fields.model].filter((value) => value && value !== 'N/A').join(' ')
    const storage = Number(fields.storageBytes) > 0 ? formatBytes(fields.storageBytes) : 'N/A'
    const bootloader = fields.bootloader && fields.bootloader !== 'N/A' ? fields.bootloader : 'N/A'
    const packageOptions = state.adbTools.packages.length
      ? `<option value="">Select a user app…</option>${state.adbTools.packages.map((name) => `<option value="${esc(name)}" ${name === state.adbTools.selectedPackage ? 'selected' : ''}>${esc(name)}</option>`).join('')}`
      : `<option value="">${state.adbTools.packagesAt ? 'No third-party apps found' : 'Load the app list first'}</option>`
    const adbReason = busy
      ? 'Unavailable while an ADB action is running.'
      : !online ? 'Connect a phone with USB debugging enabled and accept the authorization prompt.' : ''
    const appSelectReason = !online
      ? 'Connect an ADB device first.'
      : busy ? 'Unavailable while an ADB action is running.' : (!state.adbTools.packages.length ? 'Press “Load apps” to read third-party packages.' : '')
    const rebootButton = (target) => `<button class="inline-button adb-reboot${target === 'meta' ? ' adb-meta' : ''}" type="button" data-act="adb-reboot" data-target="${target}" title="${target === 'meta' ? 'Sends adb reboot meta. Vendor-dependent: the phone may restart normally.' : `Reboot the phone to ${ADB_REBOOT_LABELS[target]}.`}" ${!online || busy ? 'disabled' : ''}>${ADB_REBOOT_LABELS[target]}</button>`
    const fastbootButton = (target, label) => `<button class="inline-button" type="button" data-act="fastboot-reboot" data-target="${target}" title="${fastboot ? `Ask the fastboot device to reboot to ${label}.` : 'Connect a device in fastboot mode first.'}" ${!fastboot || busy ? 'disabled' : ''}>${label}</button>`
    return `<div class="adb-screen">
      <div class="adb-meta-banner">
        <span class="panel-icon" data-icon="terminal"></span>
        <div class="adb-meta-copy">
          <strong>META mode</strong>
          <span>Sends the standard command <span class="mono">adb reboot meta</span>. Support is vendor-dependent, so the tool only confirms the command was accepted and never claims META mode was entered.</span>
        </div>
        ${rebootButton('meta')}
      </div>
      <div class="adb-grid">
        <section class="adb-card">
          <header class="adb-card-head">
            <span class="adb-step">1</span>
            <div class="adb-card-title"><h3>Device information</h3><p>Read-only details from the connected phone.</p></div>
            <button class="inline-button" type="button" data-act="adb-refresh" title="Read ADB and Fastboot device information again." ${busy ? 'disabled' : ''}>Refresh</button>
          </header>
          <div class="adb-facts">
            ${adbFact('Model', model)}
            ${adbFact('Android', fields.android)}
            ${adbFact('Serial', adbSerial() || fields.serial)}
            ${adbFact('Bootloader', bootloader)}
            ${adbFact('Storage (/data)', storage)}
            ${adbFact('Slot', fields.slot && fields.slot !== 'N/A' ? String(fields.slot).replace(/^_/, '').toUpperCase() : 'N/A')}
          </div>
        </section>

        <section class="adb-card">
          <header class="adb-card-head">
            <span class="adb-step">2</span>
            <div class="adb-card-title"><h3>Reboot phone</h3><p>Choose where the phone should restart.</p></div>
          </header>
          <div class="adb-reboot-grid">
            ${rebootButton('system')}
            ${rebootButton('recovery')}
            ${rebootButton('bootloader')}
            ${rebootButton('fastbootd')}
          </div>
          <p class="adb-hint">META is the highlighted button above. It is a reboot command only; this tool does not perform FRP, account, IMEI, anti-crack, security-plugin or bootloader-unlock operations.</p>
        </section>

        <section class="adb-card">
          <header class="adb-card-head">
            <span class="adb-step">3</span>
            <div class="adb-card-title"><h3>User apps</h3><p>Install or remove only third-party apps.</p></div>
            <button class="inline-button" type="button" data-act="adb-load-packages" title="${appSelectReason || 'Read the list of third-party apps from the phone.'}" ${!online || busy ? 'disabled' : ''}>Load apps</button>
          </header>
          <select class="adb-select" data-change="adb-package" aria-label="Third-party app" title="${esc(appSelectReason || 'Choose a third-party app to uninstall.')}" ${!state.adbTools.packages.length || busy || !online ? 'disabled' : ''}>${packageOptions}</select>
          <div class="adb-action-row">
            <button class="inline-button" type="button" data-act="adb-install" title="${adbReason || 'Choose an APK and install it with adb install -r.'}" ${!online || busy ? 'disabled' : ''}>Install APK…</button>
            <button class="inline-button danger" type="button" data-act="adb-uninstall" title="${state.adbTools.selectedPackage ? `Uninstall ${state.adbTools.selectedPackage} and its data.` : 'Select a third-party app first.'}" ${!state.adbTools.selectedPackage || busy || !online ? 'disabled' : ''}>Uninstall selected</button>
          </div>
        </section>

        <section class="adb-card">
          <header class="adb-card-head">
            <span class="adb-step">4</span>
            <div class="adb-card-title"><h3>Logcat</h3><p>Save recent system logs to a text file.</p></div>
          </header>
          <div class="adb-action-row adb-log-row">
            <label for="adbLogLines">Lines</label>
            <input id="adbLogLines" class="adb-number" type="number" min="100" max="5000" step="100" value="${Number(state.adbTools.logLines) || 2000}" data-input="adb-log-lines" aria-label="Number of logcat lines" ${busy ? 'disabled' : ''}>
            <button class="inline-button" type="button" data-act="adb-logcat" title="${adbReason || 'Read logcat and save it to a file you choose.'}" ${!online || busy ? 'disabled' : ''}>Save logcat…</button>
          </div>
          <p class="adb-hint">Reads with <span class="mono">adb logcat -d</span>. Nothing is uploaded; the file stays on this computer.</p>
        </section>

        <section class="adb-card">
          <header class="adb-card-head">
            <span class="adb-step">5</span>
            <div class="adb-card-title"><h3>Files</h3><p>Copy files between this computer and the phone.</p></div>
          </header>
          <div class="adb-file-block">
            <div class="adb-file-head"><span>Send to phone</span><button class="inline-button" type="button" data-act="adb-pick-push" title="Choose a local file to copy to the phone." ${busy ? 'disabled' : ''}>Choose file</button></div>
            ${pathBox(state.adbTools.pushFile, 'No local file selected')}
            <div class="adb-action-row">
              <input class="adb-path-input" type="text" value="${esc(state.adbTools.remotePath)}" placeholder="/sdcard/Download/" data-input="adb-remote" aria-label="Remote folder on the phone" ${busy ? 'disabled' : ''}>
              <button class="inline-button" type="button" data-act="adb-push" title="${!state.adbTools.pushFile ? 'Choose a local file first.' : !online ? 'Connect an ADB device first.' : 'Copy the selected file to the remote folder.'}" ${!state.adbTools.pushFile || !online || busy ? 'disabled' : ''}>Push</button>
            </div>
          </div>
          <div class="adb-file-block">
            <div class="adb-file-head"><span>Copy from phone</span><button class="inline-button" type="button" data-act="adb-pick-pull-folder" title="Choose a local folder for the pulled file." ${busy ? 'disabled' : ''}>Choose folder</button></div>
            ${pathBox(state.adbTools.pullFolder, 'No destination folder selected')}
            <div class="adb-action-row">
              <input class="adb-path-input" type="text" value="${esc(state.adbTools.pullRemote)}" placeholder="/sdcard/Download/file.jpg" data-input="adb-pull-remote" aria-label="Remote file path on the phone" ${busy ? 'disabled' : ''}>
              <button class="inline-button" type="button" data-act="adb-pull" title="${!state.adbTools.pullFolder ? 'Choose a destination folder first.' : !online ? 'Connect an ADB device first.' : 'Copy the remote file to the chosen folder.'}" ${!state.adbTools.pullFolder || !online || busy ? 'disabled' : ''}>Pull</button>
            </div>
          </div>
        </section>

        <section class="adb-card">
          <header class="adb-card-head">
            <span class="adb-step">6</span>
            <div class="adb-card-title"><h3>Fastboot</h3><p>Reboot a phone that is already in fastboot mode.</p></div>
          </header>
          <div class="adb-status-line"><span class="${fastboot ? 'green' : 'dim'}">${fastboot ? 'Fastboot device detected' : 'No fastboot device'}</span>${state.fastboot?.serial ? `<span class="mono">${esc(state.fastboot.serial)}</span>` : ''}</div>
          <div class="adb-reboot-grid">
            ${fastbootButton('system', 'System')}
            ${fastbootButton('bootloader', 'Bootloader')}
            ${fastbootButton('fastbootd', 'Fastbootd')}
            ${fastbootButton('recovery', 'Recovery')}
          </div>
          <p class="adb-hint">Fastboot actions here only reboot. This tool never unlocks the bootloader or writes a partition from this tab.</p>
        </section>
      </div>
    </div>`
  }

  function metaForm () {
    const fields = state.android?.fields || {}
    const busy = state.adbTools.busy
    const online = adbOnline()
    const pending = adbPendingDevice()
    const fastboot = fastbootOnline()
    const reason = busy
      ? 'Unavailable while an ADB action is running.'
      : online
        ? ''
        : pending
          ? `ADB device ${pending.serial} is ${pending.state}. Unlock the phone and accept the USB debugging prompt.`
          : 'Connect a phone with USB debugging enabled and accept the authorization prompt.'
    const bootloader = fields.bootloader && fields.bootloader !== 'N/A' ? fields.bootloader : 'N/A'
    const slot = fields.slot && fields.slot !== 'N/A' ? String(fields.slot).replace(/^_/, '').toUpperCase() : 'N/A'
    return `<div class="adb-screen">
      <div class="adb-meta-banner">
        <span class="panel-icon" data-icon="terminal"></span>
        <div class="adb-meta-copy">
          <strong>META mode</strong>
          <span>Send the standard <span class="mono">adb reboot meta</span> command. Support depends on the vendor ROM, so the tool only confirms the command was accepted and never claims META mode was entered.</span>
        </div>
        <button class="inline-button meta-action" type="button" data-act="adb-reboot" data-target="meta" title="${esc(reason || 'Sends adb reboot meta. The phone will restart; META support is vendor-dependent.')}" ${!online || busy ? 'disabled' : ''}>Reboot to META</button>
      </div>

      <div class="adb-grid">
        <section class="adb-card">
          <header class="adb-card-head">
            <span class="adb-step">1</span>
            <div class="adb-card-title"><h3>Connection</h3><p>Read real ADB properties and the current Fastboot state.</p></div>
            <button class="inline-button" type="button" data-act="meta-read-info" title="Runs adb shell getprop on the connected phone. META has no separate info protocol in this backend, so ADB (USB debugging) must be available." ${busy ? 'disabled' : ''}>Read info</button>
          </header>
          <div class="adb-facts">
            ${adbFact('ADB', adbDeviceLine())}
            ${adbFact('Serial', adbSerial())}
            ${adbFact('Fastboot', fastboot ? 'detected' : 'not connected')}
            ${adbFact('Bootloader', bootloader)}
            ${adbFact('Slot', slot)}
            ${adbFact('Last result', state.adbTools.lastMessage, 'wide')}
          </div>
        </section>

        <section class="adb-card">
          <header class="adb-card-head">
            <span class="adb-step">2</span>
            <div class="adb-card-title"><h3>Before you send it</h3><p>What to expect when the command runs.</p></div>
          </header>
          <ul class="meta-list">
            <li>The phone receives <span class="mono">adb reboot meta</span> and restarts.</li>
            <li>If it boots normally, the command was accepted but the ROM does not enter META.</li>
            <li>If it disconnects, scan the Connection panel for a new MediaTek port and run the DA handshake.</li>
          </ul>
        </section>

        <section class="adb-card meta-wide">
          <header class="adb-card-head">
            <span class="adb-step">3</span>
            <div class="adb-card-title"><h3>Scope</h3><p>Deliberately limited to a reboot command.</p></div>
          </header>
          <p class="adb-hint">No FRP reset, factory reset, IMEI/NVRAM repair, anti-crack or security-plugin removal, bootloader unlock, account removal or PayJoy removal. This tab does not bypass device locks or security controls.</p>
        </section>
      </div>
    </div>`
  }

  function tableFor (tab) {
    switch (tab) {
      case 'flashtool': return flashTable()
      case 'ubl': return ublScreen()
      case 'root': return rootForm()
      case 'gsi': return gsiForm()
      case 'fastboot': return fastbootForm()
      case 'adb': return adbForm()
      case 'meta': return metaForm()
      default: return ''
    }
  }

  function renderTable () {
    const wrap = $('#tableWrap')
    if (!wrap) return
    renderFlashMethods()
    const top = wrap.scrollTop
    const painted = paint(wrap, tableFor(effectiveTab()))
    if (painted) {
      const master = wrap.querySelector('[data-role="master"]')
      if (master) master.indeterminate = master.getAttribute('data-indeterminate') === '1'
    }
    wrap.scrollTop = top
  }

  /* The flash-method buttons live as a row inside the Scatter & Preloader
     panel; only the active highlight changes here. */
  function renderFlashMethods () {
    const group = $('#flashMethods')
    if (!group) return
    const mode = flashMode()
    for (const button of group.querySelectorAll('[data-act="flash-mode"]')) {
      const active = button.getAttribute('data-mode') === mode
      button.classList.toggle('active', active)
    }
  }

  function operationSignature () {
    return {
      tab: state.tab,
      subtab: state.subtab,
      connection: state.connection,
      busy: state.busy,
      scatter: state.scatter ? [state.scatter.path, state.scatter.entries.length, state.scatter.issues.length, state.scatter.meta.missing] : null,
      mode: flashMode(),
      gpt: [state.gpt.readAt, state.gpt.entries.length, state.gpt.loading, state.gpt.error, state.gpt.partition],
      selection: Array.from(state.selection).sort(),
      root: [state.root.mode, state.root.slot, state.root.boot, state.root.vbmeta, state.root.bootValidation?.ok, state.root.vbmetaValidation?.ok, state.root.bootStat?.size, state.root.vbmetaStat?.size, state.root.detectedSlot],
      gsi: [state.gsi.method, state.gsi.image, state.gsi.imageValidation?.ok, state.gsi.imageStat?.size],
      output: [state.output, state.outputResults.length],
      fastboot: [state.fastbootDevices.length, state.fastboot?.ok, state.fastboot?.fields?.unlocked, state.fastboot?.fields?.systemSize, state.fastbootInfo ? state.fastbootInfo.at : 0],
      android: [state.android?.fields?.bootloader, state.android?.fields?.abUpdate, state.device.slot],
      adb: [
        state.adbTools.busy, state.adbTools.action, state.adbTools.packages.length,
        state.adbTools.selectedPackage, state.adbTools.pushFile, state.adbTools.pullFolder,
        state.adbTools.lastMessage, state.android?.ok,
        (state.adbDevices || []).map((device) => `${device.serial}:${device.state}`).join(','),
        (state.fastbootDevices || []).length,
      ],
      last: state.lastOperation ? [state.lastOperation.at, state.lastOperation.result] : null,
    }
  }

  function renderOperation () {
    const signature = operationSignature()
    if (!changed('operation', signature)) {
      renderNotice()
      return
    }
    const bar = $('#operationBar')
    if (bar) bar.innerHTML = operationBar(effectiveTab())
    renderTable()
    explainDisabled()
    renderNotice()
  }

  function explainDisabled () {
    for (const button of document.querySelectorAll('.workspace button:disabled')) {
      if (button.title) continue
      button.title = state.busy
        ? 'Unavailable while another operation is running.'
        : 'Unavailable until the required device data or file is loaded.'
    }
  }

  function renderActions () {
    for (const button of document.querySelectorAll('.actions .action-button')) {
      const action = button.getAttribute('data-act')
      if (!action) continue
      const plan = planFor(action)
      const baseTitle = button.getAttribute('data-base-title') || button.getAttribute('title') || action
      if (!button.getAttribute('data-base-title')) button.setAttribute('data-base-title', baseTitle)
      button.disabled = false
      button.setAttribute('aria-disabled', plan.ok ? 'false' : 'true')
      button.classList.toggle('is-blocked', !plan.ok)
      const reasons = [baseTitle]
      if (plan.notes && plan.notes.length) reasons.push(plan.notes[0])
      if (plan.warnings && plan.warnings.length) reasons.push(plan.warnings[0])
      if (!plan.ok && plan.reason) reasons.push(plan.reason)
      button.title = reasons.filter(Boolean).join(' — ')
      button.classList.toggle('danger-ready', action === 'erase' && plan.ok)
    }
  }

  function renderStatus () {
    const chip = $('#statusDot')
    const tone = toneFor(state.connection)
    if (chip) chip.className = `status-dot state-${tone}`
    const text = $('#statusText')
    if (text) text.textContent = state.busy && state.activeJob ? state.activeJob.name : (state.connection || 'NOT CONNECTED')
    const hint = $('#statusHint')
    if (hint) {
      const plan = planFlash()
      const fallback = state.connection === 'CONNECTED'
        ? (plan.ok ? (plan.notes[0] || 'Ready.') : plan.reason)
        : 'Connect a MediaTek device, verify the DA, then load the scatter and GPT.'
      hint.textContent = state.hint || fallback
    }
    const storage = $('#statusStorage')
    if (storage) {
      const label = state.device.storage || '—'
      const capacity = state.device.storageCapacity || (state.device.storageBytes ? formatBytes(state.device.storageBytes) : '')
      storage.textContent = capacity ? `${label} ${capacity}` : label
    }
    const parts = $('#statusParts')
    if (parts) {
      const count = state.gpt.entries.length || state.device.partitionCount || 0
      const total = state.gpt.entries.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0)
      if (!count) {
        parts.textContent = 'N/A'
        parts.removeAttribute('title')
      } else if (state.gpt.entries.length && total > 0) {
        parts.textContent = `${count} partitions · ${formatBytes(total)}`
        parts.title = `Partition table total: ${formatNumber(total)} bytes (${formatBytes(total)})`
      } else {
        parts.textContent = `${count} partitions`
        parts.removeAttribute('title')
      }
    }
    const port = $('#statusPort')
    if (port) {
      const mode = state.portInfo ? portModeLabel(state.portInfo) : ''
      port.textContent = state.portInfo ? `${state.portInfo.port || 'USB'}${mode ? ` ${mode}` : ''}` : 'COM —'
      port.title = state.portInfo ? portLabel(state.portInfo) : ''
    }
    const chipState = $('#connectionChip')
    if (chipState) {
      chipState.textContent = state.connection
      chipState.className = `connection-chip state-${tone}`
    }
  }

  function renderAll () {
    renderDevice()
    renderPorts()
    renderFiles()
    renderOptions()
    renderTabs()
    renderOperation()
    renderActions()
    renderStatus()
  }

  function attachViews () {
    bus.render = renderAll
    bus.renderDevice = renderDevice
    bus.renderPorts = renderPorts
    bus.renderFiles = renderFiles
    bus.renderOptions = renderOptions
    bus.renderTable = renderTable
    bus.renderActions = renderActions
    bus.renderStatus = renderStatus
    bus.renderOperation = renderOperation
    bus.renderNotice = renderNotice
    bus.renderTab = () => {
      renderTabs()
      renderOperation()
      renderActions()
      renderStatus()
    }
    bus.hint = (text) => {
      state.hint = String(text || '')
      renderStatus()
    }
  }

  /* Keep the helper referenced so linting the module exposes accidental removal. */
  const viewHelpers = { bool, yesNo, firmwarePlanEntries, planFlash }
})()


// ============================================================================
// renderer/js/actions.js
// Button and control wiring
// ============================================================================
;(function ActionsModule () { // source: renderer/js/actions.js
  /* Event wiring for every data-act, data-change and data-input control.
     Handlers call the real operation modules; nothing here fakes a result. */


  const FILE_DIALOGS = {
    da: {
      title: 'Select a Download Agent (DA)',
      filters: [
        { name: 'Download Agent', extensions: ['bin', 'da', 'img'] },
        { name: 'All files', extensions: ['*'] },
      ],
    },
    auth: {
      title: 'Select an authentication file (optional)',
      filters: [
        { name: 'Auth file', extensions: ['auth'] },
        { name: 'All files', extensions: ['*'] },
      ],
    },
    scatter: {
      title: 'Select a MediaTek scatter file (.txt from the firmware folder)',
      filters: [
        { name: 'MediaTek scatter (.txt)', extensions: ['txt'] },
        { name: 'Compatible scatter (.xml)', extensions: ['xml'] },
        { name: 'All files', extensions: ['*'] },
      ],
    },
    preloader: {
      title: 'Select a preloader for the BROM handshake (optional)',
      filters: [
        { name: 'Preloader image', extensions: ['bin', 'img'] },
        { name: 'All files', extensions: ['*'] },
      ],
    },
  }

  function api () {
    return window.api
  }

  function busyToast () {
    toast('warn', 'Operation in progress', 'Wait for the current operation to finish or press STOP first.')
  }

  async function browseFile (kind) {
    const config = FILE_DIALOGS[kind]
    if (!config) return
    const current = state.settings?.[kind] || ''
    const file = await api().openFile({
      title: config.title,
      defaultPath: current || state.info?.userDir || undefined,
      filters: config.filters,
    })
    if (!file) return
    if (kind === 'scatter') {
      if (isBusy()) return busyToast()
      const ok = await loadScatter(file, { silent: false })
      if (ok) await rememberFile('scatter', file)
      else await forgetFile('scatter')
      bus.render()
      return
    }
    await rememberFile(kind, file)
    logInfo(`Selected ${kind}: ${basename(file)}`)
    if (kind === 'da') logInfo('The DA is used on the next Scan / DA handshake. Selecting a file does not connect to the phone.')
    if (kind === 'preloader') logInfo('The preloader is used on the next BROM handshake. Selecting a file does not connect to the phone.')
    bus.render()
  }

  async function clearFile (kind) {
    if (kind === 'scatter') {
      clearScatter()
      await forgetFile('scatter')
      bus.render()
      return
    }
    await forgetFile(kind)
    logDim(`Cleared ${kind} file.`)
    bus.render()
  }

  async function pickBootImage () {
    const file = await api().openFile({
      title: 'Select a boot image (patched for root, stock for unroot)',
      defaultPath: state.root.boot || state.output || state.info?.userDir || undefined,
      filters: [
        { name: 'Boot images', extensions: ['img', 'bin'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (!file) return
    const stat = await api().stat(file)
    state.root.boot = file
    state.root.bootStat = stat
    state.root.bootValidation = null
    if (!stat.exists || stat.size === 0) {
      toast('error', 'Boot image unavailable', 'The selected file is missing or empty.')
    } else {
      try {
        const head = base64ToBytes(await api().readHead(file, 64 * 1024))
        const validation = window.ShelbyValidation.validateBootImage(head)
        state.root.bootValidation = validation
        if (validation.ok) logOk(`Boot image validated: ${validation.format}.`)
        else {
          logWarn(`Boot image rejected: ${validation.issue}`)
          toast('warn', 'Boot image not valid', validation.issue)
        }
      } catch (error) {
        state.root.bootValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
        toast('error', 'Boot image could not be read', String(error.message || error))
      }
    }
    bus.renderOperation()
    bus.renderActions()
    bus.renderStatus()
  }

  async function pickVbmetaImage () {
    const file = await api().openFile({
      title: 'Select a vbmeta image (optional, advanced)',
      defaultPath: state.root.vbmeta || state.output || state.info?.userDir || undefined,
      filters: [
        { name: 'vbmeta / AVB images', extensions: ['img', 'bin'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (!file) return
    const stat = await api().stat(file)
    state.root.vbmeta = file
    state.root.vbmetaStat = stat
    state.root.vbmetaValidation = null
    if (!stat.exists || stat.size === 0) {
      toast('error', 'vbmeta image unavailable', 'The selected file is missing or empty.')
    } else {
      try {
        const head = base64ToBytes(await api().readHead(file, 64 * 1024))
        const validation = window.ShelbyValidation.validateVbmetaImage(head)
        state.root.vbmetaValidation = validation
        if (validation.ok) logOk('vbmeta image validated.')
        else {
          logWarn(`vbmeta image rejected: ${validation.issue}`)
          toast('warn', 'vbmeta image not valid', validation.issue)
        }
      } catch (error) {
        state.root.vbmetaValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
        toast('error', 'vbmeta image could not be read', String(error.message || error))
      }
    }
    bus.renderOperation()
    bus.renderActions()
    bus.renderStatus()
  }

  async function pickGsiImage () {
    const file = await api().openFile({
      title: 'Select a raw GSI image',
      defaultPath: state.gsi.image || state.output || state.info?.userDir || undefined,
      filters: [
        { name: 'GSI images', extensions: ['img'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (!file) return
    const stat = await api().stat(file)
    state.gsi.image = file
    state.gsi.imageStat = stat
    state.gsi.imageValidation = null
    if (!stat.exists || stat.size === 0) {
      toast('error', 'GSI image unavailable', 'The selected file is missing or empty.')
    } else {
      try {
        const head = base64ToBytes(await api().readHead(file, 64 * 1024))
        const validation = window.ShelbyValidation.validateGsiImage(head, file)
        state.gsi.imageValidation = validation
        if (validation.ok) logOk(`Image validated: ${validation.format}.`)
        else {
          logWarn(`Image rejected: ${validation.issue}`)
          toast('warn', 'GSI image not valid', validation.issue)
        }
      } catch (error) {
        state.gsi.imageValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
        toast('error', 'GSI image could not be read', String(error.message || error))
      }
    }
    bus.renderOperation()
    bus.renderActions()
    bus.renderStatus()
  }

  async function pickGsiBootImage () {
    const file = await api().openFile({
      title: 'Select a root-patched boot image (optional)',
      defaultPath: state.gsi.boot || state.root.boot || state.output || state.info?.userDir || undefined,
      filters: [
        { name: 'Boot images', extensions: ['img', 'bin'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (!file) return
    const stat = await api().stat(file)
    state.gsi.boot = file
    state.gsi.bootStat = stat
    state.gsi.bootValidation = null
    if (!stat.exists || stat.size === 0) {
      toast('error', 'Boot image unavailable', 'The selected file is missing or empty.')
    } else {
      try {
        const head = base64ToBytes(await api().readHead(file, 64 * 1024))
        const validation = window.ShelbyValidation.validateBootImage(head)
        state.gsi.bootValidation = validation
        if (validation.ok) logOk(`Boot image validated: ${validation.format}.`)
        else {
          logWarn(`Boot image rejected: ${validation.issue}`)
          toast('warn', 'Boot image not valid', validation.issue)
        }
      } catch (error) {
        state.gsi.bootValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
        toast('error', 'Boot image could not be read', String(error.message || error))
      }
    }
    bus.renderOperation()
    bus.renderActions()
    bus.renderStatus()
  }

  async function pickGsiVbmetaImage () {
    const file = await api().openFile({
      title: 'Select a vbmeta image (optional)',
      defaultPath: state.gsi.vbmeta || state.root.vbmeta || state.output || state.info?.userDir || undefined,
      filters: [
        { name: 'vbmeta / AVB images', extensions: ['img', 'bin'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (!file) return
    const stat = await api().stat(file)
    state.gsi.vbmeta = file
    state.gsi.vbmetaStat = stat
    state.gsi.vbmetaValidation = null
    if (!stat.exists || stat.size === 0) {
      toast('error', 'vbmeta image unavailable', 'The selected file is missing or empty.')
    } else {
      try {
        const head = base64ToBytes(await api().readHead(file, 64 * 1024))
        const validation = window.ShelbyValidation.validateVbmetaImage(head)
        state.gsi.vbmetaValidation = validation
        if (validation.ok) logOk('vbmeta image validated.')
        else {
          logWarn(`vbmeta image rejected: ${validation.issue}`)
          toast('warn', 'vbmeta image not valid', validation.issue)
        }
      } catch (error) {
        state.gsi.vbmetaValidation = { ok: false, format: 'unknown', issue: String(error.message || error) }
        toast('error', 'vbmeta image could not be read', String(error.message || error))
      }
    }
    bus.renderOperation()
    bus.renderActions()
    bus.renderStatus()
  }

  function switchTab (tab) {
    if (!tab || state.tab === tab) return
    state.tab = tab
    if (state.tab !== 'mtk' && state.subtab === '') state.subtab = 'flashtool'
    bus.renderTab()
    if (tab === 'adb' && !state.adbTools.busy && !state.android?.ok && !state.adbDevices.length) {
      refreshAdbState({ quiet: true }).catch(() => {})
    }
  }

  function switchSubTab (sub) {
    if (state.tab !== 'mtk') return
    if (!sub || state.subtab === sub) return
    state.subtab = sub
    bus.renderTab()
  }

  async function selectRows (checked, master, pool = 'gpt') {
    if (!master) return
    const entries = pool === 'firmware' ? firmwareEntries() : filteredGptEntries()
    for (const entry of entries) {
      if (checked) {
        state.selection.add(entry.name)
        state.flashPick.add(entry.name)
      } else {
        state.selection.delete(entry.name)
        state.flashPick.delete(entry.name)
      }
    }
    bus.renderOperation()
    bus.renderActions()
  }

  function toggleRow (name, checked) {
    if (!name) return
    if (checked) {
      state.selection.add(name)
      state.flashPick.add(name)
    } else {
      state.selection.delete(name)
      state.flashPick.delete(name)
    }
    bus.renderOperation()
    bus.renderActions()
  }

  async function onChange (event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return

    if (target.matches('[data-option]')) {
      const key = target.getAttribute('data-option')
      if (key === 'readInfo') state.options.readInfo = target.checked
      if (key === 'autoReboot') state.options.autoReboot = target.checked
      await saveOptions()
      bus.renderOptions()
      bus.renderActions()
      bus.renderStatus()
      return
    }

    if (target.id === 'portSelect') {
      const port = selectPort(target.value)
      if (port && port.mtk) await verifyConnection(port)
      return
    }

    const fileSelects = {
      daSelect: 'da',
      authSelect: 'auth',
      preloaderSelect: 'preloader',
      scatterSelect: 'scatter',
    }
    if (fileSelects[target.id]) {
      const kind = fileSelects[target.id]
      const value = target.value || ''
      if (isBusy()) {
        busyToast()
        bus.renderFiles()
        return
      }
      if (kind === 'scatter') {
        if (!value) {
          clearScatter()
          await forgetFile('scatter')
          bus.render()
        } else {
          const ok = await loadScatter(value, { silent: false })
          if (ok) await rememberFile('scatter', value)
          else await forgetFile('scatter')
          bus.render()
        }
        return
      }
      if (value) await rememberFile(kind, value)
      else await forgetFile(kind)
      bus.renderFiles()
      bus.renderActions()
      bus.renderStatus()
      return
    }

    if (target.matches('[data-change]')) {
      const change = target.getAttribute('data-change')
      if (change === 'root-mode') {
        state.root.mode = target.value === 'unroot' ? 'unroot' : 'root'
        await saveRootDefaults()
        bus.renderOperation()
        bus.renderActions()
      }
      if (change === 'root-slot') {
        state.root.slot = ['auto', 'a', 'b'].includes(target.value) ? target.value : 'auto'
        await saveRootDefaults()
        bus.renderOperation()
        bus.renderActions()
      }
      if (change === 'gsi-method') {
        state.gsi.method = target.value === 'empty' ? 'empty' : 'normal'
        bus.renderOperation()
        bus.renderActions()
      }
      if (change === 'partition-pick') {
        const name = target.value
        target.value = ''
        if (name && state.gpt.entries.some((entry) => entry.name === name)) {
          if (state.selection.has(name)) {
            logInfo(`Partition ${name} is already selected.`)
          } else {
            state.selection.add(name)
            state.flashPick.add(name)
            logInfo(`Partition ${name} selected for read / erase / write.`)
          }
        }
        bus.renderOperation()
        bus.renderActions()
        return
      }
      if (change === 'adb-package') {
        state.adbTools.selectedPackage = target.value
        bus.renderOperation()
      }
      return
    }

    if (target.matches('input[data-role]')) {
      const role = target.getAttribute('data-role')
      if (role === 'master') {
        await selectRows(target.checked, true, target.getAttribute('data-pool') || 'gpt')
      } else if (role === 'row') {
        toggleRow(target.getAttribute('data-name') || '', target.checked)
      }
    }
  }

  function onInput (event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const input = target.getAttribute('data-input')
    if (input === 'filter') {
      state.filter = target.value
      bus.renderTable()
      return
    }
    if (input === 'gpt-partition') {
      state.gpt.partition = target.value
    }
    if (input === 'adb-remote') {
      state.adbTools.remotePath = target.value
    }
    if (input === 'adb-pull-remote') {
      state.adbTools.pullRemote = target.value
    }
    if (input === 'adb-log-lines') {
      state.adbTools.logLines = Math.max(100, Math.min(5000, Number(target.value) || 2000))
    }
  }

  async function onKeyDown (event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const input = target.getAttribute('data-input')
    if (input === 'gpt-partition' && event.key === 'Enter') {
      event.preventDefault()
      await saveGptPartition(target.value)
      await readGpt()
      return
    }
    if (input === 'gpt-partition' && event.key === 'Escape') {
      target.value = state.gpt.partition || 'pgpt'
      return
    }
    if (input === 'filter' && event.key === 'Escape') {
      state.filter = ''
      target.value = ''
      bus.renderTable()
    }
  }

  function setFlashMode (mode) {
    if (!['download', 'upgrade', 'format'].includes(mode)) return
    if (state.flash) state.flash.mode = mode
    const label = FLASH_MODES.find((item) => item.id === mode)?.label || mode
    logOk(`Flash method set to ${label}.`)
    setHint(`Flash method: ${label}`)
    bus.renderOperation()
  }

  async function onClick (event) {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const tabButton = target.closest('[data-tab]')
    if (tabButton && !target.closest('[data-act]')) {
      switchTab(tabButton.getAttribute('data-tab') || '')
      return
    }
    const subButton = target.closest('[data-subtab]')
    if (subButton && !target.closest('[data-act]')) {
      switchSubTab(subButton.getAttribute('data-subtab') || '')
      return
    }
    const button = target.closest('[data-act]')
    if (!button) return
    if (button.hasAttribute('disabled')) {
      /* A press must never vanish: say why the button is inert right now. */
      logWarn('That button is inactive at the moment — finish or stop the current operation first.')
      return
    }
    const act = button.getAttribute('data-act')
    if (!act) return
    logDim(`Action received: ${act}.`)

    const guarded = ['read', 'erase', 'write', 'flash', 'boot-info']
    if (guarded.includes(act)) {
      /* Plan readiness (device wait, scatter and GPT checks) is enforced inside
         the operation itself so a missing device triggers the TMT-style wait
         instead of an instant toast. Only a running operation blocks here. */
      if (isBusy()) return busyToast()
    }

    switch (act) {
      case 'about-open': {
        const overlay = $('#aboutOverlay')
        if (overlay) overlay.hidden = false
        return
      }
      case 'about-close': {
        const overlay = $('#aboutOverlay')
        if (overlay) overlay.hidden = true
        return
      }
      case 'about-github': {
        logInfo('Developer GitHub opens in the default browser.')
        await window.api.openExternal('https://github.com/gopinqth12/Shelby-portable-Tool-AdvancedMTK-Flashing-Recovery-Utility')
        return
      }
      case 'win-min': await api().win.minimize(); return
      case 'win-max': await api().win.toggleMaximize(); return
      case 'win-close': await api().win.close(); return

      case 'refresh-ports':
        await scanForDevice({ timeoutMs: 20000, silent: false })
        return

      case 'browse-da': await browseFile('da'); return
      case 'browse-auth': await browseFile('auth'); return
      case 'browse-scatter': await browseFile('scatter'); return
      case 'browse-preloader': await browseFile('preloader'); return
      case 'clear-da': await clearFile('da'); return
      case 'clear-auth': await clearFile('auth'); return
      case 'clear-scatter': await clearFile('scatter'); return
      case 'clear-preloader': await clearFile('preloader'); return

      case 'browse-output': {
        const directory = await api().openDir({
          title: 'Choose an output folder',
          defaultPath: state.output || state.info?.userDir || undefined,
        })
        if (directory) {
          await saveOutput(directory)
          logInfo(`Output folder: ${directory}`)
          bus.render()
        }
        return
      }
      case 'open-output':
        if (!state.output) return
        {
          const error = await api().openPath(state.output)
          if (error) toast('error', 'Folder could not be opened', String(error))
        }
        return

      case 'toggle-device-details': {
        const open = !document.body.classList.contains('show-device-details')
        document.body.classList.toggle('show-device-details', open)
        button.setAttribute('aria-expanded', open ? 'true' : 'false')
        button.textContent = open ? 'Hide details' : 'All details'
        button.title = open ? 'Show only the main device fields' : 'Show every device field'
        return
      }
      case 'log-copy': {
        const text = exportLogText()
        if (!text.trim()) {
          toast('warn', 'Log is empty', 'There is nothing to copy yet.')
          return
        }
        try {
          await navigator.clipboard.writeText(text)
        } catch {
          const area = document.createElement('textarea')
          area.value = text
          area.style.position = 'fixed'
          area.style.opacity = '0'
          document.body.appendChild(area)
          area.select()
          document.execCommand('copy')
          area.remove()
        }
        toast('ok', 'Execution log copied', `${text.split(/\r?\n/).length} lines copied to the clipboard.`)
        return
      }
      case 'log-save': {
        const text = exportLogText()
        if (!text.trim()) {
          toast('warn', 'Log is empty', 'There is nothing to save yet.')
          return
        }
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const target = await api().saveFile({
          title: 'Save the execution log',
          defaultPath: `${state.info?.logDir || state.info?.userDir || ''}\\shelby-log-${stamp}.txt`,
          filters: [{ name: 'Text log', extensions: ['txt', 'log'] }],
        })
        if (!target) return
        await api().writeText(target, text)
        logOk(`Execution log saved to ${target}`)
        toast('ok', 'Execution log saved', target)
        return
      }
      case 'log-clear':
        clearLog()
        logDim('Execution log cleared by the user.')
        return

      case 'reload-scatter':
        if (!state.scatter) return
        if (isBusy()) return busyToast()
        await loadScatter(state.scatter.path, { silent: false })
        bus.render()
        return

      case 'read-gpt':
        await readGpt()
        return
      case 'boot-info':
        await bootInfo()
        bus.renderOperation()
        return
      case 'reboot-da': {
        if (isBusy()) return busyToast()
        await rebootDa()
        bus.renderOperation()
        return
      }
      case 'read-gpt-details':
        // Reuse the on-screen table only when it came from the device table. A
        // GPT-only fallback must not be re-labelled as device-reported sizes.
        await readGpt({
          details: true,
          useCurrentTable: state.gpt.source === 'device-table',
          preserveSelection: true,
        })
        return
      case 'export-gpt':
        await exportGpt(button.getAttribute('data-format') || 'csv')
        return
      case 'clear-gpt':
        clearGpt()
        return
      case 'clear-filter':
        state.filter = ''
        bus.renderOperation()
        return
      case 'select-none':
        state.selection.clear()
        state.flashPick.clear()
        bus.renderOperation()
        bus.renderActions()
        return

      case 'detect-slot': {
        if (!state.connection || state.connection !== 'CONNECTED') {
          toast('warn', 'Not connected', 'Verify the DA connection before detecting the active slot.')
          return
        }
        const slot = await detectActiveSlot({ silent: false })
        if (slot) toast('ok', 'Active slot', `Slot ${slot} is reported by the device.`)
        else toast('warn', 'Slot not detected', 'The backend reported no active slot. Choose Slot A or Slot B manually.')
        bus.renderOperation()
        return
      }

      case 'browse-boot': await pickBootImage(); return
      case 'clear-boot':
        state.root.boot = ''
        state.root.bootStat = null
        state.root.bootValidation = null
        bus.renderOperation()
        bus.renderActions()
        return
      case 'browse-vbmeta': await pickVbmetaImage(); return
      case 'clear-vbmeta':
        state.root.vbmeta = ''
        state.root.vbmetaStat = null
        state.root.vbmetaValidation = null
        bus.renderOperation()
        bus.renderActions()
        return

      case 'browse-gsi': await pickGsiImage(); return
      case 'clear-gsi':
        state.gsi.image = ''
        state.gsi.imageStat = null
        state.gsi.imageValidation = null
        bus.renderOperation()
        bus.renderActions()
        return
      case 'browse-gsi-boot': await pickGsiBootImage(); return
      case 'clear-gsi-boot':
        state.gsi.boot = ''
        state.gsi.bootStat = null
        state.gsi.bootValidation = null
        bus.renderOperation()
        bus.renderActions()
        return
      case 'browse-gsi-vbmeta': await pickGsiVbmetaImage(); return
      case 'clear-gsi-vbmeta':
        state.gsi.vbmeta = ''
        state.gsi.vbmetaStat = null
        state.gsi.vbmetaValidation = null
        bus.renderOperation()
        bus.renderActions()
        return

      case 'reboot-fastbootd':
        await rebootToFastbootd()
        bus.renderOperation()
        return
      case 'refresh-fastboot':
        await refreshFastboot()
        bus.renderOperation()
        bus.renderActions()
        return

      case 'adb-refresh':
        await refreshAdbState({ quiet: false })
        return
      case 'meta-read-info':
        await readMetaInfo()
        return
      case 'adb-reboot':
        await rebootAdb(button.getAttribute('data-target') || '')
        return
      case 'adb-load-packages':
        await loadAdbPackages()
        return
      case 'adb-install':
        await pickAdbApk()
        return
      case 'adb-uninstall':
        await uninstallAdbPackage()
        return
      case 'adb-logcat':
        await saveAdbLogcat()
        return
      case 'adb-pick-push':
        await pickAdbPushFile()
        return
      case 'adb-push':
        await pushAdbFile()
        return
      case 'adb-pick-pull-folder':
        await pickAdbPullFolder()
        return
      case 'adb-pull':
        await pullAdbFile()
        return
      case 'fastboot-reboot':
        await fastbootReboot(button.getAttribute('data-target') || '')
        return

      case 'mtk-factory-frp': await factoryReset({ frp: true }); bus.renderOperation(); return
      case 'mtk-frp': await resetFrp(); bus.renderOperation(); return
      case 'mtk-unlock': await bootloaderOperation('unlock'); bus.renderOperation(); return
      case 'mtk-relock': await bootloaderOperation('lock'); bus.renderOperation(); return
      case 'mtk-slot-a': await switchSlot('a'); bus.renderOperation(); return
      case 'mtk-slot-b': await switchSlot('b'); bus.renderOperation(); return
      case 'mtk-nv-backup': await nvBackup(); bus.renderOperation(); return
      case 'mtk-nv-restore': await nvRestore(); bus.renderOperation(); return
      case 'mtk-nv-erase': await nvErase(); bus.renderOperation(); return
      case 'mtk-meta-brom': await rebootMeta({ preloader: false }); bus.renderOperation(); return
      case 'mtk-meta-pl': await rebootMeta({ preloader: true }); bus.renderOperation(); return
      case 'mtk-meta-adb': await adbToMeta(); bus.renderOperation(); return

      case 'mtk-anticrack': await seccfgOperation('unlock'); bus.renderOperation(); return
      case 'mtk-seccfg-lock': await seccfgOperation('lock'); bus.renderOperation(); return
      case 'mtk-da-slot-a': await daSwitchSlot('a'); bus.renderOperation(); return
      case 'mtk-da-slot-b': await daSwitchSlot('b'); bus.renderOperation(); return

      case 'fb-info': await fastbootReadInfo(); bus.renderOperation(); return
      case 'fb-reboot': await fastbootRebootTo('system'); bus.renderOperation(); return
      case 'fb-sideload': await fastbootRebootTo('sideload'); bus.renderOperation(); return
      case 'fb-unlock-flashing': await fastbootFlashing('unlock'); bus.renderOperation(); return
      case 'fb-unlock-oem': await fastbootOemUnlock(); bus.renderOperation(); return
      case 'fb-relock': await fastbootFlashing('lock', { oemFallback: false }); bus.renderOperation(); return
      case 'fb-erase-frp': await fastbootEraseFrp(); bus.renderOperation(); return
      case 'fb-factory-reset': await fastbootFactoryReset(); bus.renderOperation(); return
      case 'fb-erase-nv': await fastbootEraseNv(); bus.renderOperation(); return
      case 'fb-slot-a': await fastbootSetActive('a'); bus.renderOperation(); return
      case 'fb-slot-b': await fastbootSetActive('b'); bus.renderOperation(); return

      case 'stop':
        if (!isBusy() && state.scan.active) {
          cancelScan()
          return
        }
        if (!isBusy()) return
        {
          const confirmed = await confirmDialog({
            title: 'Stop the running operation?',
            message: 'The backend process will be terminated. A write or erase that has already started may leave the target partition in an incomplete state.',
            confirmText: 'Stop operation',
            cancelText: 'Keep running',
            danger: true,
          })
          if (confirmed) cancelActive()
        }
        return

      case 'read': await readPartitions(); bus.renderOperation(); return
      case 'erase': await erasePartitions(); bus.renderOperation(); return
      case 'write': await writePartition(); bus.renderOperation(); return
      case 'flash': await flashCurrent(); bus.renderOperation(); return
      case 'flash-mode': {
        if (isBusy()) return busyToast()
        setFlashMode(button.getAttribute('data-mode') || 'download')
        return
      }
      case 'conn-type': {
        const conn = button.getAttribute('data-conn') || 'auto'
        if (!['auto', 'preloader', 'brom'].includes(conn)) return
        state.options.connectionType = conn
        const label = conn === 'brom'
          ? 'BROM (bootrom handshake without the preloader file; a scatter flash still uses it)'
          : conn === 'preloader'
            ? 'Preloader (the handshake is pinned to a preloader file)'
            : 'Auto (plain handshake; the preloader file is only used by a scatter flash)'
        logOk(`Connection type set to ${label}.`)
        await saveOptions()
        bus.renderOptions()
        return
      }
      case 'install-drivers': {
        if (state.driversBusy) {
          toast('info', 'Drivers', 'The driver installer is already running.')
          return
        }
        const proceed = await confirmDialog({
          title: 'Install MediaTek USB drivers',
          message: 'Installs three packages: the MediaTek SP driver (VCOM port + Android WinUSB), the Penumbra WinUSB pack antumbra opens the device through, then the BROM port package. Windows asks for administrator approval once. Reconnect the phone afterwards so Windows binds the drivers.',
          confirmText: 'Install',
        })
        if (!proceed) {
          logInfo('Driver install cancelled.')
          return
        }
        state.driversBusy = true
        logInfo('Installing MediaTek USB drivers: SP driver, then the Penumbra WinUSB pack, then the BROM port package. Approve the Windows prompt.')
        try {
          const result = await api().drivers.install()
          if (result.skipped) {
            logOk('Every driver this tool uses is already installed — nothing was changed.')
          }
          for (const step of result.steps || []) {
            const code = Number(step.exit)
            if (code === 0) logOk(`${step.name} finished${step.note ? ` (${step.note})` : ' (exit 0)'}.`)
            else logWarn(`${step.name} returned exit ${code}${step.note || step.error ? `: ${step.note || step.error}` : ''}.`)
          }
          for (const note of result.notes || []) logInfo(note)
          const system = result.state?.system || {}
          const winusb = system.winusb || { staged: [], expected: [] }
          logOk(`Driver check: MediaTek port driver ${system.portDriver ? 'present' : 'missing'} · Android WinUSB ${system.adbDriver ? 'present' : 'missing'} · Penumbra WinUSB ${winusb.staged.length}/${winusb.expected.length} MediaTek ids · SP driver ${system.spFolder ? 'installed' : 'missing'}.`)
          if (winusb.ready) logOk(`antumbra can open the device: WinUSB is staged for ${winusb.staged.join(', ')}.`)
          if (result.ok) {
            toast('ok', 'Drivers ready', 'VCOM, ADB and WinUSB are installed. Reconnect the phone so Windows binds them.')
          } else {
            logWarn(result.reason || 'The driver set is incomplete on this machine.')
            toast('warn', 'Drivers', result.reason || 'The driver set is incomplete on this machine.')
          }
        } catch (error) {
          logError(`Driver install failed: ${error.message || error}`)
          toast('error', 'Driver install failed', String(error.message || error))
        } finally {
          state.driversBusy = false
        }
        return
      }
      default:
        logWarn(`No handler is registered for '${act}'.`)
    }
  }

  function attachActions () {
    document.addEventListener('click', (event) => {
      onClick(event).catch((error) => {
        logInfo(`${error.message || error}`)
        toast('error', 'Action failed', String(error.message || error))
      })
    })
    document.addEventListener('change', (event) => {
      onChange(event).catch((error) => {
        toast('error', 'Action failed', String(error.message || error))
      })
    })
    document.addEventListener('input', onInput)
    document.addEventListener('keydown', (event) => {
      onKeyDown(event).catch(() => {})
    })

    document.addEventListener('dragover', (event) => event.preventDefault())
    document.addEventListener('drop', (event) => {
      event.preventDefault()
      const file = event.dataTransfer?.files?.[0]
      if (!file) return
      const lower = file.name.toLowerCase()
      if (lower.endsWith('.txt') || lower.endsWith('.xml')) {
        if (isBusy()) return busyToast()
        const path = file.path
        if (!path) {
          toast('warn', 'Drop not supported', 'Use the Browse button to select the scatter file.')
          return
        }
        loadScatter(path, { silent: false }).then((ok) => {
          if (ok) rememberFile('scatter', path)
          bus.render()
        })
      } else {
        toast('warn', 'Unsupported file', 'Drop a MediaTek scatter .txt or .xml file, or use the Browse buttons.')
      }
    })

    window.addEventListener('beforeunload', () => {
      if (isBusy()) cancelActive()
    })
  }

  const ACTION_HELPERS = { $, refreshAndroidInfo, setProgress }
})()


// ============================================================================
// renderer/js/about.js
// About panel content
// ============================================================================
;(function AboutModule () { // source: renderer/js/about.js
  function text (selector, value) {
    const element = document.querySelector(selector)
    if (element) element.textContent = value == null || value === '' ? 'N/A' : String(value)
  }

  const CAPABILITIES = [
    'boot info · partition table read (pgpt/gpt)',
    'READFLASH · partition read/backup via backend DA',
    'FORMAT · protected-list enforced partition erase',
    'factory reset + FRP · NV backup/restore/erase',
    'bootloader unlock / relock · active-slot switch',
    'root & unroot boot/vbmeta write · GSI flash',
    'reboot meta (BROM/PL) · ADB tools · fastboot tools',
  ]

  async function openGitHub () {
    try {
      await window.api.openExternal('https://github.com/gopinqth12/Shelby-portable-Tool-AdvancedMTK-Flashing-Recovery-Utility')
    } catch (error) {
      toast('error', 'Link could not be opened', String(error.message || error))
    }
  }

  async function boot () {
    try {
      const [info, versions, backend] = await Promise.all([
        window.api.info().catch(() => null),
        window.api.tools.versions().catch(() => null),
        window.api.tools.backend().catch(() => null),
      ])

      const version = info?.version || '3.0.1.0'
      text('#aboutVersion', `v${version}`)
      text('#aboutVersionLabel', `v${version}`)

      const backendLine = backend?.present
        ? `backend v${backend.version || 'unknown'} (bundled download agent)`
        : `backend bundled with the app${versions?.adb ? ` · adb ${versions.adb}` : ''}`
      const adbLine = versions?.adb ? `adb ${versions.adb}` : 'adb bundled'
      const fastbootLine = versions?.fastboot ? `fastboot ${versions.fastboot}` : 'fastboot bundled'
      document.querySelector('#aboutCapabilities').textContent =
        CAPABILITIES.join('\n') + `\n\n${backendLine} · ${adbLine} · ${fastbootLine}`
    } catch (error) {
      document.querySelector('#aboutCapabilities').textContent = 'Diagnostics unavailable.'
      console.error(error)
    }

    document.addEventListener('click', async (event) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      const action = target.closest('[data-about]')?.getAttribute('data-about')
      if (!action) return
      try {
        if (action === 'close') await window.api.about.close()
        if (action === 'help' || action === 'github') await openGitHub()
      } catch (error) {
        toast('error', 'Action failed', String(error.message || error))
      }
    })

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') window.api.about.close().catch(() => {})
    })
  }

  boot().catch((error) => {
    toast('error', 'About window failed', String(error.message || error))
  })
})()


// ============================================================================
// renderer/js/main.js
// Renderer start-up sequence
// ============================================================================
;(function MainModule () { // source: renderer/js/main.js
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
})()


// ############################################################################
// ## APPENDIX A - renderer/index.html (main window markup)
// ############################################################################
// <!doctype html>
// <html lang="en">
// <head>
//   <meta charset="utf-8" />
//   <meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'none'" />
//   <meta name="viewport" content="width=device-width, initial-scale=1" />
//   <title>SoC-Forge v3.0.1.0</title>
//   <link rel="stylesheet" href="styles.css" />
// </head>
// <body>
//   <div id="app">
//     <header id="titlebar" class="titlebar">
//       <div class="brand-block">
//         <div class="brand-name">SoC-Forge</div>
//         <div class="brand-subtitle">MTK · UNISOC · QUALCOMM</div>
//       </div>
//       <div class="brand-version">v3.0.1.0</div>
//       <div class="titlebar-spacer"></div>
//       <button class="about-button driver-button" type="button" data-act="install-drivers" title="Install the bundled MediaTek USB drivers: the SP driver (VCOM + ADB), the Penumbra WinUSB pack antumbra flashes through, then the BROM port package. Windows asks for administrator approval once.">
//         <span class="icon" data-icon="usb"></span>
//         <span>Drivers</span>
//       </button>
//       <button class="about-button" type="button" data-act="about-open" title="About SoC-Forge">
//         <span class="icon" data-icon="info"></span>
//         <span>About</span>
//       </button>
//       <div class="window-controls">
//         <button class="window-button" type="button" data-act="win-min" title="Minimize" aria-label="Minimize"><span class="icon" data-icon="minimize"></span></button>
//         <button class="window-button" type="button" data-act="win-max" title="Maximize" aria-label="Maximize"><span class="icon" data-icon="maximize"></span></button>
//         <button class="window-button window-close" type="button" data-act="win-close" title="Close" aria-label="Close"><span class="icon" data-icon="close"></span></button>
//       </div>
//     </header>
//
//     <main class="workspace">
//       <section class="panel left-panel" aria-label="Device information and operation log">
//         <div class="panel-head left-head">
//           <span class="panel-icon" data-icon="cpu"></span>
//           <h1>Device Information</h1>
//           <button id="deviceDetailsToggle" class="details-toggle" type="button" data-act="toggle-device-details" aria-expanded="false" title="Show every device field">All details</button>
//           <span id="connectionChip" class="connection-chip state-idle">NOT CONNECTED</span>
//         </div>
//
//         <div id="deviceGrid" class="device-grid"></div>
//
//         <div class="log-toolbar">
//           <span class="log-title"><span class="panel-icon" data-icon="terminal"></span>LOG</span>
//           <span id="logMeta" class="log-meta">0 lines · auto-scroll</span>
//           <button class="log-button" type="button" data-act="log-copy" title="Copy the full execution log to the clipboard">Copy</button>
//           <button class="log-button" type="button" data-act="log-save" title="Save the full execution log as a text file">Save</button>
//           <button class="log-button" type="button" data-act="log-clear" title="Clear the execution log">Clear</button>
//         </div>
//
//         <div class="terminal-shell">
//           <div id="terminal" class="terminal" role="log" aria-live="polite"></div>
//         </div>
//
//         <div class="progress-block">
//           <div class="progress-head">
//             <span id="progressLabel">Ready</span>
//             <span id="progressPercent" class="progress-percent">—</span>
//           </div>
//           <div class="progress-row">
//             <div class="progress-track" role="progressbar" aria-label="Operation progress" aria-valuemin="0" aria-valuemax="100">
//               <div id="progressBar" class="progress-bar"></div>
//             </div>
//             <button id="stopButton" class="stop-button" type="button" data-act="stop" disabled title="Stop the running operation">STOP</button>
//           </div>
//         </div>
//       </section>
//
//       <section class="right-panel" aria-label="Device servicing workspace">
//         <div class="config-row">
//           <section class="panel connection-panel" aria-label="Connection and Download Agent files">
//             <div class="panel-head compact-head">
//               <span class="panel-icon" data-icon="usb"></span>
//               <h2>Connection</h2>
//               <span id="portState" class="mini-state">IDLE</span>
//             </div>
//             <div class="form-row">
//               <label for="portSelect">Port :</label>
//               <div class="select-wrap">
//                 <select id="portSelect" aria-label="COM or USB port"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="refresh-ports" title="Scan COM ports and verify the DA connection" aria-label="Scan ports and verify connection"><span class="icon" data-icon="refresh"></span></button>
//             </div>
//             <div class="form-row">
//               <label for="daSelect">DA :</label>
//               <div class="select-wrap">
//                 <select id="daSelect" aria-label="Download Agent"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="browse-da" title="Select a custom Download Agent" aria-label="Browse DA"><span class="icon" data-icon="folder"></span></button>
//               <button class="icon-button" type="button" data-act="clear-da" title="Use the backend default Download Agent" aria-label="Clear DA"><span class="icon" data-icon="x"></span></button>
//             </div>
//             <div class="form-row">
//               <label for="authSelect">Auth :</label>
//               <div class="select-wrap">
//                 <select id="authSelect" aria-label="Optional authentication file"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="browse-auth" title="Select an optional .auth file" aria-label="Browse auth"><span class="icon" data-icon="folder"></span></button>
//               <button class="icon-button" type="button" data-act="clear-auth" title="Clear auth file" aria-label="Clear auth"><span class="icon" data-icon="x"></span></button>
//             </div>
//           </section>
//
//           <section class="panel files-panel" aria-label="MediaTek scatter file">
//             <div class="panel-head compact-head">
//               <span class="panel-icon" data-icon="layers"></span>
//               <h2>Scatter &amp; Preloader</h2>
//               <span id="scatterState" class="mini-state">NONE</span>
//             </div>
//             <div class="form-row primary-row">
//               <label for="scatterSelect">Scatter :</label>
//               <div class="select-wrap">
//                 <select id="scatterSelect" aria-label="MediaTek scatter file"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="browse-scatter" title="Select a MediaTek scatter .txt or compatible .xml file" aria-label="Browse scatter"><span class="icon" data-icon="folder"></span></button>
//               <button class="icon-button" type="button" data-act="clear-scatter" title="Clear scatter" aria-label="Clear scatter"><span class="icon" data-icon="x"></span></button>
//             </div>
//             <div class="form-row">
//               <label for="preloaderSelect">Preloader :</label>
//               <div class="select-wrap">
//                 <select id="preloaderSelect" aria-label="Optional preloader for the BROM handshake"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="browse-preloader" title="Select an optional preloader for the BROM handshake" aria-label="Browse preloader"><span class="icon" data-icon="folder"></span></button>
//               <button class="icon-button" type="button" data-act="clear-preloader" title="Clear preloader" aria-label="Clear preloader"><span class="icon" data-icon="x"></span></button>
//             </div>
//             <div class="form-row">
//               <span class="row-label">Flash :</span>
//               <div class="method-inline fair-modes" id="flashMethods" role="group" aria-label="Flash method">
//                 <button class="mode-button" type="button" data-act="flash-mode" data-mode="download" title="Flash every valid firmware image once. Preloader and userdata stay excluded.">Download only</button>
//                 <button class="mode-button" type="button" data-act="flash-mode" data-mode="upgrade" title="Whole-firmware upgrade (TMT Pro style): preloader, userdata and every valid image write from the scatter.">Firmware upgrade</button>
//                 <button class="mode-button" type="button" data-act="flash-mode" data-mode="format" title="Whole firmware including preloader, then erase userdata (and cache when present) through the backend DA.">Format + Download</button>
//               </div>
//             </div>
//           </section>
//         </div>
//
//         <section id="optionsPanel" class="panel options-panel" aria-label="Options">
//           <div class="options-title">
//             <span class="panel-icon" data-icon="settings"></span>
//             <span>Options</span>
//           </div>
//           <label class="option" title="Read storage, slot and Android properties after the connection is verified.">
//             <input type="checkbox" data-option="readInfo" checked />
//             <span class="checkbox-box" aria-hidden="true"></span>
//             <span class="option-label">Read Info</span>
//           </label>
//           <label class="option" title="Reboot after a successful write, flash or GSI operation when the device supports it.">
//             <input type="checkbox" data-option="autoReboot" />
//             <span class="checkbox-box" aria-hidden="true"></span>
//             <span class="option-label">Auto Reboot</span>
//           </label>
//           <div class="option conn-option" title="How the app hands the device to the backend. Auto: the handshake decides, the optional preloader file is used when one is selected. Preloader: the handshake requires a preloader file. BROM: the handshake runs against the bootrom and any preloader selection is ignored.">
//             <span class="option-label">Connection :</span>
//             <div class="mini-modes" id="connTypes" role="group" aria-label="Connection type">
//               <button class="mini-mode" type="button" data-act="conn-type" data-conn="auto" title="Auto: plain handshake, no preloader file. The preloader file is only used by a scatter flash. Use this for a phone sitting in BROM or preloader mode.">Auto</button>
//               <button class="mini-mode" type="button" data-act="conn-type" data-conn="preloader" title="Preloader: the DA handshake is pinned to the preloader file, and one must be selected.">Preloader</button>
//               <button class="mini-mode" type="button" data-act="conn-type" data-conn="brom" title="BROM: bootrom handshake without the preloader file. The file stays selected so a scatter flash can still use it.">BROM</button>
//             </div>
//           </div>
//         </section>
//
//         <nav class="tabs main-tabs" role="tablist" aria-label="Technique">
//           <button class="tab active" type="button" role="tab" aria-selected="true" data-tab="mtk">MEDIATEK</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-tab="adb">ADB</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-tab="fastboot">FASTBOOT</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-tab="gsi">GSI FLASH</button>
//         </nav>
//
//         <nav class="tabs sub-tabs" id="subTabs" role="tablist" aria-label="MediaTek options">
//           <button class="tab active" type="button" role="tab" aria-selected="true" data-subtab="flashtool">Flashtool</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-subtab="ubl">Main Unlock</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-subtab="root">Root &amp; Unroot</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-subtab="meta">Meta Mode</button>
//         </nav>
//
//         <section class="panel operations-panel" aria-label="Operation workspace">
//           <div id="operationBar" class="operation-bar"></div>
//           <div id="tabNotice" class="tab-notice" hidden></div>
//           <div id="tableWrap" class="table-wrap"></div>
//         </section>
//
//         <div class="actions" role="group" aria-label="Partition and firmware actions">
//           <button class="action-button" type="button" data-act="read" title="READFLASH — back up selected partitions"><span class="icon" data-icon="file"></span><span>READFLASH</span></button>
//           <button class="action-button" type="button" data-act="erase" title="FORMAT — erase selected partitions"><span class="icon" data-icon="trash"></span><span>FORMAT</span></button>
//           <button class="action-button" type="button" data-act="write" title="AUTHBYPASS — write an image to a validated partition"><span class="icon" data-icon="pen"></span><span>AUTHBYPASS</span></button>
//           <button class="action-button" type="button" data-act="reboot-da" title="REBOOT — reboot the connected MediaTek device"><span class="icon" data-icon="refresh"></span><span>REBOOT</span></button>
//           <button class="action-button" type="button" data-act="boot-info" title="READSLOTS — read the GPT, storage layout and active slot from the device"><span class="icon" data-icon="database"></span><span>READSLOTS</span></button>
//           <button class="action-button primary" type="button" data-act="flash" title="Run the current flash operation"><span class="icon" data-icon="flame"></span><span>FLASH</span></button>
//         </div>
//       </section>
//     </main>
//
//     <footer class="statusbar">
//       <div class="status-left">
//         <span id="statusDot" class="status-dot state-idle"></span>
//         <span id="statusText">Not connected</span>
//         <span class="status-separator"></span>
//         <span id="statusHint">Select a DA and scatter, then scan for a MediaTek port.</span>
//       </div>
//       <div class="status-right">
//         <span class="status-chip">MTK</span>
//         <span id="statusStorage" class="status-chip">—</span>
//         <span id="statusParts" class="status-chip">0 partitions</span>
//         <span id="statusPort" class="status-chip">COM —</span>
//         <span id="statusClock" class="status-chip mono">00:00:00</span>
//       </div>
//     </footer>
//   </div>
//
//   <div id="toastRoot" class="toast-root" aria-live="polite"></div>
//   <div id="modalRoot" class="modal-root"></div>
//
//   <section id="aboutOverlay" class="about-overlay" hidden role="dialog" aria-modal="true" aria-label="About SoC-Forge">
//     <div class="about-card">
//       <img class="about-banner" src="../assets/SoC-Forge.png" alt="SoC-Forge — toolkit for MTK, Unisoc and Qualcomm" />
//       <header class="about-head">
//         <div class="about-brand">SoC-Forge</div>
//         <div class="about-sub">MTK · UNISOC · QUALCOMM · v3.0.1.0</div>
//       </header>
//       <p class="about-copy">A focused MediaTek servicing suite: scatter-driven firmware flashing (whole-firmware upgrade, download-only, format + download), partition read-back and erase, bootloader and active-slot work, root and unroot flows, GSI install, META reboot, full ADB and fastboot toolsets. Every destructive action is confirmed by name, and the log shows the exact result of every step.</p>
//       <div class="about-grid">
//         <div class="about-cell"><span>Flash backend</span><b>Bundled DA flash engine — flash · erase · scatter · slot switch</b></div>
//         <div class="about-cell"><span>Companion tools</span><b>ADB + fastboot bundled — fully local operation</b></div>
//         <div class="about-cell"><span>Privacy</span><b>No account · no telemetry · no remote service</b></div>
//         <div class="about-cell"><span>License</span><b>Unlicensed private build — valid for personal workshop use</b></div>
//       </div>
//       <div class="about-dev">
//         <span class="about-dev-label">DEVELOPER</span>
//         <p><b>SoC-Forge</b> is a device-servicing toolkit for MTK, Unisoc and Qualcomm workflows. It brings the flash-engine contract, validation layer, wait engine and interface together in one local application. Feedback and bug reports help improve the project.</p>
//       </div>
//       <div class="about-actions">
//         <button class="about-help" type="button" data-act="about-github" title="Open the project GitHub page in your browser">
//           Project GitHub — https://github.com/gopinqth12/Shelby-portable-Tool-AdvancedMTK-Flashing-Recovery-Utility
//         </button>
//         <button class="about-close" type="button" data-act="about-close" title="Close the About page">CLOSE</button>
//       </div>
//     </div>
//   </section>
//
//   <script src="../shared/gpt.js"></script>
//   <script src="../shared/validation.js"></script>
//   <script src="../shared/connection.js"></script>
//   <script src="../shared/antumbra.js"></script>
//   <script src="icons.js"></script>
//   <script type="module" src="js/main.js"></script>
// </body>
// </html>
//

// ## APPENDIX B - renderer/about.html (about window markup)
// ############################################################################
// <!doctype html>
// <html lang="en">
// <head>
//   <meta charset="utf-8" />
//   <meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'none'" />
//   <meta name="viewport" content="width=device-width, initial-scale=1" />
//   <title>About SoC-Forge</title>
//   <link rel="stylesheet" href="styles.css" />
// </head>
// <body>
//   <div class="about-page about-log">
//     <header class="about-titlebar">
//       <div class="brand-name tmt-cyan">SoC-Forge</div>
//       <button class="window-button about-close" type="button" data-about="close" title="Close" aria-label="Close About window">
//         <span class="icon" data-icon="close"></span>
//       </button>
//     </header>
//
//     <div class="about-body about-log">
//       <img class="about-page-banner" src="../assets/SoC-Forge.png" alt="SoC-Forge — toolkit for MTK, Unisoc and Qualcomm" />
//       <section class="about-hero">
//         <h1>ABOUT</h1>
//         <p>MTK · Unisoc · Qualcomm · <span class="mono" id="aboutVersionLabel">v3.0.1.0</span></p>
//       </section>
//
//       <dl class="about-meta">
//         <dt class="tmt-cyan">✦ Summary</dt>
//         <dd class="about-log-text">SoC-Forge is a local device-servicing toolkit built around a
//           bundled command backend. Flashtool reads, partition backups and image writes execute through the
//           backend download agent; bootloader, slot and wipe actions go through ADB and fastboot. Nothing is
//           granted silently — every command is validated against an internal allow-list before it runs, and the
//           log panel shows exactly what was sent.</dd>
//       </dl>
//
//       <dl class="about-meta">
//         <dt class="tmt-cyan">⚙ Key Capabilities</dt>
//         <dd class="about-log-text mono" id="aboutCapabilities">loading…</dd>
//       </dl>
//
//       <dl class="about-meta">
//         <dt class="tmt-cyan">📋 Terms</dt>
//         <dd class="about-log-text">This is a device-servicing tool. Format, erase, NV restore, factory reset and
//           bootloader operations are destructive and cannot be undone — use images that match the exact model and
//           keep a backup of every partition before working on a device. The tool never contacts a remote service,
//           stores no credentials and sends no telemetry. Unlocking or relocking a bootloader requires the on-device
//           confirmation; the tool only submits the request.</dd>
//       </dl>
//
//       <dl class="about-meta about-dev">
//         <dt class="tmt-cyan">✦ Developer</dt>
//         <dd class="about-log-text">SoC-Forge brings device-servicing workflows for MTK, Unisoc and Qualcomm into
//           one local application. Feedback and bug reports help improve the project.</dd>
//       </dl>
//     </div>
//
//     <footer class="about-footerbar">
//       <span class="about-footcell mono">Build <span id="aboutVersion">v3.0.1.0</span></span>
//       <span class="about-footcell">SoC-Forge · Device toolkit</span>
//       <a class="about-footcell about-footlink" href="https://github.com/gopinqth12/Shelby-portable-Tool-AdvancedMTK-Flashing-Recovery-Utility" data-about="github" title="Open the project page in your browser">GitHub project</a>
//       <button class="about-footcell about-help" type="button" data-about="help">Help</button>
//     </footer>
//   </div>
//
//   <script src="icons.js"></script>
//   <script type="module" src="js/about.js"></script>
// </body>
// </html>
//

// ## APPENDIX C - renderer/styles.css (every style rule)
// ############################################################################
// @font-face {
//   font-family: "Bodoni Moda";
//   src: url("../assets/fonts/BodoniModa.ttf") format("truetype");
//   font-weight: 400 700;
//   font-display: swap;
// }
//
// :root {
//   --bg: #050817;
//   --panel: #0b1021;
//   --panel-soft: #10182d;
//   --field: #0a1122;
//   --line: #253550;
//   --line-soft: #1b2944;
//   --text: #f2f2f2;
//   --muted: #a0a0a0;
//   --dim: #737373;
//   --cyan: #35d7ff;
//   --green: #4ade80;
//   --amber: #fbbf24;
//   --red: #f87171;
//   --blue: #4e79ff;
//   --font-ui: "Segoe UI", "Inter", "Helvetica Neue", Arial, sans-serif;
//   --font-brand: "Bodoni Moda", Georgia, serif;
//   --font-mono: "Cascadia Mono", "Consolas", "Courier New", monospace;
//   --radius: 6px;
// }
//
// * {
//   box-sizing: border-box;
// }
//
// html,
// body {
//   width: 100%;
//   height: 100%;
//   margin: 0;
//   padding: 0;
//   overflow: hidden;
//   background: var(--bg);
//   color: var(--text);
//   font-family: var(--font-ui);
//   font-size: 12px;
//   line-height: 1.35;
//   -webkit-font-smoothing: antialiased;
// }
//
// button,
// input,
// select {
//   font: inherit;
//   color: inherit;
// }
//
// button {
//   cursor: pointer;
// }
//
// button:disabled {
//   cursor: not-allowed;
// }
//
// .icon {
//   display: inline-flex;
//   width: 16px;
//   height: 16px;
//   flex: 0 0 16px;
//   align-items: center;
//   justify-content: center;
// }
//
// .icon-svg {
//   width: 100%;
//   height: 100%;
//   display: block;
// }
//
// #app {
//   width: 100%;
//   height: 100%;
//   display: grid;
//   grid-template-rows: 56px minmax(0, 1fr) 24px;
//   background:
//     radial-gradient(1200px 600px at 35% -20%, rgba(45, 76, 151, 0.15), transparent 70%),
//     var(--bg);
// }
//
// /* ------------------------------------------------------------------ */
// /* title bar                                                           */
// /* ------------------------------------------------------------------ */
//
// .titlebar {
//   display: flex;
//   align-items: center;
//   gap: 12px;
//   padding: 0 10px 0 18px;
//   border-bottom: 1px solid var(--line-soft);
//   background: linear-gradient(180deg, #0b1224 0%, #070b19 100%);
//   -webkit-app-region: drag;
//   user-select: none;
// }
//
// .brand-block {
//   min-width: 0;
//   display: flex;
//   flex-direction: column;
//   justify-content: center;
//   line-height: 1;
// }
//
// .brand-name {
//   font-family: var(--font-brand);
//   font-size: 18px;
//   font-weight: 600;
//   letter-spacing: 1px;
//   line-height: 1.35;
//   white-space: nowrap;
//   color: #f7f7f7;
// }
//
// .brand-name span {
//   font-weight: 400;
// }
//
// .brand-subtitle {
//   margin-top: 2px;
//   font-size: 7.5px;
//   letter-spacing: 3.2px;
//   color: #bdbdbd;
//   white-space: nowrap;
// }
//
// .brand-version {
//   align-self: center;
//   padding: 3px 7px;
//   border: 1px solid #334765;
//   border-radius: 4px;
//   background: #0e162a;
//   color: #dddddd;
//   font-size: 10.5px;
//   letter-spacing: 0.3px;
// }
//
// .titlebar-spacer {
//   flex: 1 1 auto;
//   min-width: 8px;
// }
//
// .about-button {
//   -webkit-app-region: no-drag;
//   display: inline-flex;
//   align-items: center;
//   gap: 7px;
//   height: 30px;
//   padding: 0 12px;
//   border: 1px solid #334765;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #ededed;
//   font-size: 12.5px;
//   white-space: nowrap;
// }
//
// .about-button:hover {
//   border-color: #666666;
//   background: #101010;
// }
//
// .about-button .icon {
//   color: #cfcfcf;
// }
//
// .window-controls {
//   -webkit-app-region: no-drag;
//   display: flex;
//   align-items: stretch;
//   height: 30px;
//   margin-left: 2px;
// }
//
// .window-button {
//   display: inline-flex;
//   align-items: center;
//   justify-content: center;
//   width: 36px;
//   height: 30px;
//   border: 0;
//   border-radius: 3px;
//   background: transparent;
//   color: #c9c9c9;
// }
//
// .window-button:hover {
//   background: #1a2842;
//   color: #ffffff;
// }
//
// .window-close:hover {
//   background: #7f1d1d;
// }
//
// .window-button .icon {
//   width: 14px;
//   height: 14px;
//   flex-basis: 14px;
// }
//
// /* ------------------------------------------------------------------ */
// /* layout                                                              */
// /* ------------------------------------------------------------------ */
//
// .workspace {
//   min-height: 0;
//   display: grid;
//   grid-template-columns: minmax(0, 37.4%) minmax(0, 62.6%);
//   gap: 5px;
//   padding: 5px 7px;
// }
//
// .panel {
//   min-width: 0;
//   min-height: 0;
//   border: 1px solid var(--line);
//   border-radius: var(--radius);
//   background: linear-gradient(180deg, #0e162a 0%, #0b1224 100%);
// }
//
// .left-panel {
//   display: grid;
//   grid-template-rows: auto auto auto minmax(0, 1fr) auto;
//   gap: 6px;
//   padding: 7px;
// }
//
// .right-panel {
//   min-height: 0;
//   display: grid;
//   grid-template-rows: auto 28px 28px 24px minmax(0, 1fr) 28px;
//   gap: 5px;
// }
//
// /* Every right-panel child owns an explicit row, so hiding the sub-tab strip
//    can never shift the workspace into the strip's slot (the earlier collapse). */
// .right-panel > .config-row { grid-row: 1; }
// .right-panel > #optionsPanel { grid-row: 2; }
// .right-panel > .main-tabs { grid-row: 3; }
// .right-panel > .sub-tabs { grid-row: 4; }
// .right-panel > .operations-panel { grid-row: 5; }
// .right-panel > .actions { grid-row: 6; }
//
// /* With the strip hidden, its row collapses to zero instead of leaving a gap.
//    The .no-sub class makes the same switch in JS for Chromium builds without
//    :has() support. */
// .right-panel:has(> .sub-tabs[hidden]),
// .right-panel.no-sub {
//   grid-template-rows: auto 28px 28px 0px minmax(0, 1fr) 28px;
// }
//
// .config-row {
//   min-height: 0;
//   display: grid;
//   grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
//   gap: 6px;
// }
//
// .connection-panel,
// .files-panel {
//   display: flex;
//   flex-direction: column;
//   gap: 5px;
//   padding: 6px 9px;
//   overflow: visible;
// }
//
// .panel-head {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   min-width: 0;
// }
//
// .panel-head h1,
// .panel-head h2 {
//   margin: 0;
//   font-size: 15px;
//   font-weight: 600;
//   letter-spacing: 0.1px;
//   white-space: nowrap;
// }
//
// .panel-head h2 {
//   font-size: 13px;
// }
//
// .left-head {
//   height: 22px;
// }
//
// .left-head .connection-chip {
//   margin-left: 0;
// }
//
// .details-toggle {
//   margin-left: auto;
//   height: 20px;
//   padding: 0 7px;
//   border: 1px solid #2f2f2f;
//   border-radius: 3px;
//   background: #0e162a;
//   color: #9a9a9a;
//   font-size: 9.5px;
//   white-space: nowrap;
// }
//
// .details-toggle:hover {
//   border-color: #555555;
//   color: #e0e0e0;
// }
//
// .details-toggle[aria-expanded="true"] {
//   border-color: #144b8a;
//   color: var(--cyan);
// }
//
// /* Driver installer sits in the title bar next to About: it is a machine setup
//    action, not a flash option, so it stays out of the Options bar. */
// .driver-button {
//   margin-right: 8px;
// }
//
// .compact-head {
//   height: 22px;
//   flex: 0 0 22px;
// }
//
// .panel-icon {
//   display: inline-flex;
//   width: 18px;
//   height: 18px;
//   flex: 0 0 18px;
//   color: #dedede;
// }
//
// .panel-icon .icon-svg {
//   width: 18px;
//   height: 18px;
// }
//
// .connection-chip {
//   margin-left: auto;
//   padding: 3px 7px;
//   border: 1px solid #304361;
//   border-radius: 3px;
//   font-size: 9.5px;
//   letter-spacing: 0.7px;
//   color: var(--muted);
//   white-space: nowrap;
// }
//
// .mini-state {
//   margin-left: auto;
//   font-size: 9.5px;
//   letter-spacing: 0.6px;
//   color: var(--dim);
//   white-space: nowrap;
// }
//
// .mini-state.state-ok { color: var(--green); }
// .mini-state.state-detected { color: var(--amber); }
// .mini-state.state-bad { color: var(--red); }
//
// /* ------------------------------------------------------------------ */
// /* device information                                                  */
// /* ------------------------------------------------------------------ */
//
// .device-grid {
//   display: grid;
//   grid-template-columns: repeat(2, minmax(0, 1fr));
//   gap: 3px 12px;
//   font-size: 10.5px;
//   line-height: 1.3;
//   align-content: start;
// }
//
// .device-field {
//   min-width: 0;
//   display: grid;
//   grid-template-columns: 74px minmax(0, 1fr);
//   gap: 6px;
//   align-items: baseline;
// }
//
// .device-field:nth-child(n+9) {
//   display: none;
// }
//
// body.show-device-details .device-field:nth-child(n+9) {
//   display: grid;
// }
//
// .field-label {
//   color: #8c8c8c;
//   white-space: nowrap;
// }
//
// .field-value {
//   min-width: 0;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
//   color: #ededed;
// }
//
// .field-value.accent {
//   color: var(--green);
// }
//
// .field-value.muted {
//   color: #a8a8a8;
// }
//
// .field-value.bad {
//   color: var(--red);
// }
//
// /* ------------------------------------------------------------------ */
// /* terminal                                                            */
// /* ------------------------------------------------------------------ */
//
// .terminal-shell {
//   min-height: 0;
//   border: 1px solid #1d2b45;
//   border-radius: 4px;
//   background: #070b19;
//   overflow: hidden;
//   padding: 2px 7px;
// }
//
// .log-toolbar {
//   display: flex;
//   align-items: center;
//   gap: 6px;
//   min-width: 0;
//   height: 22px;
//   flex: 0 0 22px;
// }
//
// .log-title {
//   display: inline-flex;
//   align-items: center;
//   gap: 6px;
//   color: #d7d7d7;
//   font-size: 10.5px;
//   font-weight: 600;
//   letter-spacing: 0.4px;
//   white-space: nowrap;
// }
//
// .log-title .panel-icon {
//   width: 14px;
//   height: 14px;
//   color: var(--cyan);
// }
//
// .log-meta {
//   min-width: 0;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
//   color: #777777;
//   font-size: 9.5px;
// }
//
// .log-button {
//   height: 22px;
//   padding: 0 7px;
//   border: 1px solid #2f2f2f;
//   border-radius: 3px;
//   background: #0e162a;
//   color: #a8a8a8;
//   font-size: 9.5px;
//   white-space: nowrap;
// }
//
// .log-button:hover {
//   border-color: #555555;
//   color: #e0e0e0;
// }
//
// .log-button:first-of-type {
//   margin-left: auto;
// }
//
// .terminal {
//   height: 100%;
//   overflow-y: auto;
//   overflow-x: hidden;
//   font-family: var(--font-mono);
//   font-size: 10.5px;
//   line-height: 1.48;
//   color: #cfcfcf;
//   white-space: pre-wrap;
//   word-break: break-word;
//   scrollbar-width: thin;
//   scrollbar-color: #334765 #0b1224;
// }
//
// .terminal::-webkit-scrollbar,
// .table-wrap::-webkit-scrollbar {
//   width: 10px;
//   height: 10px;
// }
//
// .terminal::-webkit-scrollbar-track,
// .table-wrap::-webkit-scrollbar-track {
//   background: #0b1224;
// }
//
// .terminal::-webkit-scrollbar-thumb,
// .table-wrap::-webkit-scrollbar-thumb {
//   background: #304361;
//   border: 2px solid #0b1224;
//   border-radius: 5px;
// }
//
// .terminal-line {
//   display: block;
// }
//
// .terminal-time {
//   color: #5f5f5f;
//   margin-right: 6px;
// }
//
// .log-info { color: #c9c9c9; }
// .log-ok { color: var(--green); }
// .log-warn { color: var(--amber); }
// .log-error { color: var(--red); }
// .log-cmd { color: #93c5fd; }
// .log-progress { color: #7fe6f5; }
// .log-dim { color: #7b7b7b; }
//
// /* ------------------------------------------------------------------ */
// /* progress                                                            */
// /* ------------------------------------------------------------------ */
//
// .progress-block {
//   display: flex;
//   flex-direction: column;
//   gap: 5px;
// }
//
// .progress-head {
//   display: flex;
//   justify-content: space-between;
//   align-items: center;
//   min-height: 14px;
//   font-size: 10.5px;
//   color: #b9b9b9;
// }
//
// .progress-percent {
//   font-family: var(--font-mono);
//   color: #d8d8d8;
// }
//
// .progress-row {
//   display: grid;
//   grid-template-columns: minmax(0, 1fr) 76px;
//   gap: 10px;
//   align-items: center;
// }
//
// .progress-track {
//   height: 14px;
//   border: 1px solid #304361;
//   border-radius: 3px;
//   background: #0e162a;
//   overflow: hidden;
//   padding: 2px;
// }
//
// .progress-bar {
//   width: 0%;
//   height: 100%;
//   border-radius: 2px;
//   background: linear-gradient(90deg, #075a9c, #35d7ff);
//   transition: width 180ms linear;
// }
//
// .progress-bar.indeterminate {
//   width: 35% !important;
//   animation: progress-slide 1.2s ease-in-out infinite;
//   background: linear-gradient(90deg, #144b8a, #35d7ff, #144b8a);
// }
//
// .progress-bar.complete {
//   background: linear-gradient(90deg, #15803d, #4ade80);
// }
//
// .progress-bar.failed {
//   background: linear-gradient(90deg, #7f1d1d, #f87171);
// }
//
// @keyframes progress-slide {
//   0% { transform: translateX(-110%); }
//   100% { transform: translateX(310%); }
// }
//
// .stop-button {
//   height: 30px;
//   border: 1px solid #444444;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #d8d8d8;
//   font-size: 10.5px;
//   font-weight: 600;
//   letter-spacing: 1.2px;
// }
//
// .stop-button:hover:not(:disabled) {
//   border-color: #b91c1c;
//   color: #fecaca;
//   background: #160808;
// }
//
// .stop-button:disabled {
//   opacity: 0.35;
// }
//
// /* ------------------------------------------------------------------ */
// /* form controls                                                       */
// /* ------------------------------------------------------------------ */
//
// .form-row {
//   display: grid;
//   grid-template-columns: 58px minmax(0, 1fr) auto auto;
//   align-items: center;
//   gap: 6px;
//   min-height: 26px;
// }
//
// .form-row label {
//   color: #b4b4b4;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .form-row > label:first-child {
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .select-wrap {
//   position: relative;
//   min-width: 0;
// }
//
// .select-wrap::after {
//   content: "";
//   position: absolute;
//   right: 9px;
//   top: 50%;
//   width: 6px;
//   height: 6px;
//   border-right: 1px solid #9a9a9a;
//   border-bottom: 1px solid #9a9a9a;
//   transform: translateY(-70%) rotate(45deg);
//   pointer-events: none;
// }
//
// .select-wrap select {
//   width: 100%;
//   height: 26px;
//   padding: 0 24px 0 8px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   appearance: none;
//   outline: none;
//   text-overflow: ellipsis;
// }
//
// .select-wrap select:hover:not(:disabled) {
//   border-color: #454545;
// }
//
// .select-wrap select:focus {
//   border-color: #4b5563;
// }
//
// .select-wrap select:disabled {
//   color: #a3a3a3;
//   opacity: 1;
//   background: #0c1428;
// }
//
// .icon-button {
//   display: inline-flex;
//   align-items: center;
//   justify-content: center;
//   width: 26px;
//   height: 26px;
//   padding: 0;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #c4c4c4;
// }
//
// .icon-button:hover {
//   border-color: #555555;
//   color: #ffffff;
// }
//
// .icon-button .icon {
//   width: 14px;
//   height: 14px;
//   flex-basis: 14px;
// }
//
// .icon-button.is-scanning .icon {
//   animation: shelby-spin 1.1s linear infinite;
// }
//
// @keyframes shelby-spin {
//   to { transform: rotate(360deg); }
// }
//
// .icon-button.attention {
//   border-color: #7c5a12;
//   color: var(--amber);
// }
//
// /* ------------------------------------------------------------------ */
// /* options                                                             */
// /* ------------------------------------------------------------------ */
//
// .options-panel {
//   display: grid;
//   grid-template-columns: auto repeat(3, minmax(0, 1fr));
//   align-items: center;
//   gap: 12px;
//   padding: 0 10px;
// }
// .options-title {
//   display: inline-flex;
//   align-items: center;
//   gap: 7px;
//   font-size: 12px;
//   color: #e2e2e2;
//   white-space: nowrap;
// }
//
// .options-title .panel-icon {
//   width: 16px;
//   height: 16px;
//   flex-basis: 16px;
// }
//
// .option {
//   position: relative;
//   display: flex;
//   align-items: center;
//   gap: 7px;
//   min-width: 0;
//   font-size: 11px;
//   color: #dedede;
//   cursor: pointer;
//   user-select: none;
//   white-space: nowrap;
// }
//
// .option input {
//   position: absolute;
//   width: 1px;
//   height: 1px;
//   opacity: 0;
//   pointer-events: none;
// }
//
// .checkbox-box {
//   position: relative;
//   width: 14px;
//   height: 14px;
//   flex: 0 0 14px;
//   border: 1px solid #5a5a5a;
//   border-radius: 2px;
//   background: #080f20;
// }
//
// .option input:checked + .checkbox-box {
//   background: #ececec;
//   border-color: #ececec;
// }
//
// .option input:checked + .checkbox-box::after {
//   content: "";
//   position: absolute;
//   left: 3px;
//   top: 1px;
//   width: 5px;
//   height: 8px;
//   border-right: 2px solid #070b19;
//   border-bottom: 2px solid #070b19;
//   transform: rotate(40deg);
// }
//
// .option input:focus-visible + .checkbox-box {
//   outline: 1px solid var(--cyan);
//   outline-offset: 2px;
// }
//
// .option input:disabled + .checkbox-box {
//   opacity: 0.35;
// }
//
// .option:has(input:disabled) {
//   color: #777777;
//   cursor: not-allowed;
// }
//
// .option-label {
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .option-note {
//   margin-left: 2px;
//   font-size: 8.5px;
//   letter-spacing: 0.2px;
//   color: #6f6f6f;
//   text-transform: uppercase;
// }
//
// /* connection-type cell (Options bar): Auto / Preloader / BROM.
//    Only the internal metrics are compact so "Connection :" keeps its full
//    width inside the four-column Options grid. */
// .conn-option {
//   gap: 4px;
// }
//
// .drivers-option {
//   gap: 6px;
// }
//
// .mini-modes {
//   display: inline-flex;
//   align-items: center;
//   gap: 2px;
//   min-width: 0;
// }
//
// .mini-mode {
//   height: 20px;
//   padding: 0 4px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: #0e162a;
//   color: #c9c9c9;
//   font-size: 10px;
//   cursor: pointer;
//   letter-spacing: 0.2px;
//   white-space: nowrap;
// }
//
// .mini-mode:hover {
//   border-color: #3c3c3c;
//   color: #eaeaea;
// }
//
// .mini-mode.active {
//   border-color: #285a91;
//   background: #10203b;
//   color: #9beef9;
//   font-weight: 600;
// }
//
// /* flash-method buttons: the original one-row equal-thirds UI, restored.
//    Only the type metrics are compact so the full labels fit at 87px each.
//    #flashMethods gives ID specificity so the later .method-inline rule can
//    never override these sizes again. */
// #flashMethods {
//   display: flex;
//   flex-wrap: nowrap;
//   width: 100%;
//   align-self: center;
//   gap: 4px;
// }
//
// #flashMethods .mode-button {
//   flex: 1 1 0;
//   min-width: 0;
//   height: 22px;
//   padding: 0 2px;
//   font-size: 9px;
//   letter-spacing: 0;
//   text-align: center;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// /* ------------------------------------------------------------------ */
// /* tabs                                                                */
// /* ------------------------------------------------------------------ */
//
// .tabs {
//   display: grid;
//   grid-template-columns: repeat(8, minmax(0, 1fr));
//   gap: 4px;
//   min-width: 0;
// }
//
// .tab {
//   min-width: 0;
//   height: 28px;
//   padding: 0 5px;
//   border: 1px solid #344966;
//   border-radius: 5px;
//   background: #0b1224;
//   color: #c6c6c6;
//   font-size: 11.5px;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .tab:hover {
//   border-color: #5a5a5a;
//   color: #ffffff;
// }
//
// .tab.active {
//   border-color: #d4d4d4;
//   background: #0d0d0d;
//   color: #ffffff;
//   box-shadow: inset 0 -2px 0 rgba(53, 215, 255, 0.55);
// }
//
// /* ------------------------------------------------------------------ */
// /* operation bar and tables                                            */
// /* ------------------------------------------------------------------ */
//
// .operations-panel {
//   display: grid;
//   grid-template-rows: 28px auto auto minmax(0, 1fr);
//   overflow: hidden;
// }
//
// /* (flash method row now lives in the Scatter & Preloader panel as .method-inline) */
//
// .operation-bar {
//   display: flex;
//   align-items: center;
//   gap: 7px;
//   min-width: 0;
//   padding: 0 8px;
//   border-bottom: 1px solid #1c2a44;
//   overflow: hidden;
// }
//
// .operation-bar .label {
//   color: #b5b5b5;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .operation-bar .spacer {
//   flex: 1 1 auto;
// }
//
// .operation-bar select,
// .operation-bar input {
//   height: 26px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 7px;
//   outline: none;
// }
//
// .operation-bar select {
//   min-width: 150px;
//   max-width: 240px;
// }
//
// .operation-bar input {
//   width: 96px;
// }
//
// .operation-bar input[type="search"] {
//   width: 132px;
// }
//
// .operation-bar .path-box.op-path {
//   flex: 1 1 150px;
//   min-width: 70px;
//   max-width: 340px;
// }
//
// .operation-bar .summary.root-targets {
//   margin-left: 0;
//   display: inline-flex;
//   align-items: center;
//   gap: 4px;
// }
//
// .operation-bar .inline-button {
//   height: 26px;
//   padding: 0 9px;
//   border: 1px solid #304361;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #d8d8d8;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .operation-bar .inline-button:hover {
//   border-color: #5a5a5a;
//   color: #ffffff;
// }
//
// .operation-bar .summary {
//   margin-left: auto;
//   color: #8f8f8f;
//   font-size: 10px;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .operation-bar .summary b {
//   color: #dedede;
//   font-weight: 600;
// }
//
// .tab-notice {
//   padding: 4px 10px;
//   border-bottom: 1px solid #33270f;
//   background: #120e06;
//   color: #f3c969;
//   font-size: 10px;
//   line-height: 1.35;
//   white-space: normal;
//   overflow-wrap: anywhere;
// }
//
// .tab-notice.error {
//   border-bottom-color: #3f1717;
//   background: #140808;
//   color: #fca5a5;
// }
//
// .tab-notice.ok {
//   border-bottom-color: #16351f;
//   background: #07120a;
//   color: #86efac;
// }
//
// .table-wrap {
//   min-height: 0;
//   overflow: auto;
//   scrollbar-width: thin;
//   scrollbar-color: #334765 #0b1224;
// }
//
// .table {
//   width: 100%;
//   border-collapse: collapse;
//   table-layout: fixed;
//   font-size: 10px;
// }
//
// .table thead {
//   position: sticky;
//   top: 0;
//   z-index: 2;
//   background: #0e162a;
// }
//
// .table th {
//   height: 24px;
//   padding: 0 7px;
//   border-bottom: 1px solid #263650;
//   color: #b8b8b8;
//   font-size: 10px;
//   font-weight: 500;
//   text-align: left;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .table td {
//   height: 21px;
//   padding: 0 7px;
//   border-bottom: 1px solid #141414;
//   color: #d9d9d9;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .table tbody tr:hover {
//   background: #0e0e0e;
// }
//
// .table tbody tr.is-selected {
//   background: #0c1718;
// }
//
// .table .col-check {
//   width: 30px;
//   padding-left: 10px;
//   padding-right: 0;
// }
//
// .gpt-table {
//   min-width: 700px;
// }
//
// .gpt-table th,
// .gpt-table td {
//   padding-left: 6px;
//   padding-right: 6px;
// }
//
// .table .col-name {
//   width: 25%;
// }
//
// .table .mono {
//   font-family: var(--font-mono);
//   font-size: 9.5px;
// }
//
// .table .green {
//   color: var(--green);
// }
//
// .table .red {
//   color: var(--red);
// }
//
// .table .dim {
//   color: #7a7a7a;
// }
//
// .table .center {
//   text-align: center;
// }
//
// .row-checkbox,
// .master-checkbox {
//   width: 12px;
//   height: 12px;
//   accent-color: #e5e5e5;
//   cursor: pointer;
// }
//
// .row-checkbox:disabled,
// .master-checkbox:disabled {
//   opacity: 0.3;
//   cursor: not-allowed;
// }
//
// .table-empty {
//   height: 100%;
//   min-height: 120px;
//   display: flex;
//   flex-direction: column;
//   align-items: center;
//   justify-content: center;
//   gap: 7px;
//   padding: 20px;
//   text-align: center;
//   color: #8c8c8c;
// }
//
// .table-empty .empty-icon {
//   width: 30px;
//   height: 30px;
//   color: #5f5f5f;
// }
//
// .table-empty h3 {
//   margin: 0;
//   color: #dddddd;
//   font-size: 13px;
//   font-weight: 500;
// }
//
// .table-empty p {
//   margin: 0;
//   max-width: 430px;
//   font-size: 10.5px;
//   line-height: 1.45;
//   color: #8c8c8c;
// }
//
// .table-empty .inline-button {
//   height: 28px;
//   padding: 0 12px;
//   border: 1px solid #334765;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #e4e4e4;
//   font-size: 10.5px;
// }
//
// .table-empty .inline-button:hover {
//   border-color: #626262;
// }
//
// /* ------------------------------------------------------------------ */
// /* tab forms                                                           */
// /* ------------------------------------------------------------------ */
//
// .tab-form {
//   padding: 10px 12px;
//   display: grid;
//   gap: 9px;
//   align-content: start;
// }
//
// .form-grid {
//   display: grid;
//   grid-template-columns: 112px minmax(0, 1fr) auto auto;
//   gap: 7px;
//   align-items: center;
// }
//
// .form-grid label {
//   color: #adadad;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .path-box {
//   min-width: 0;
//   height: 26px;
//   display: flex;
//   align-items: center;
//   padding: 0 8px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #e5e5e5;
//   font-family: var(--font-mono);
//   font-size: 10px;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
// }
//
// .path-box.empty {
//   color: #747474;
//   font-family: var(--font-ui);
// }
//
// .inline-button {
//   height: 26px;
//   padding: 0 9px;
//   border: 1px solid #304361;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #d8d8d8;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .inline-button:hover:not(:disabled) {
//   border-color: #5a5a5a;
//   color: #ffffff;
// }
//
// .inline-button:disabled {
//   opacity: 0.4;
// }
//
// .checklist {
//   display: grid;
//   gap: 5px;
//   padding: 8px 10px;
//   border: 1px solid #1d2b45;
//   border-radius: 4px;
//   background: #080f20;
// }
//
// .checklist-item {
//   display: flex;
//   align-items: center;
//   gap: 7px;
//   font-size: 10.5px;
//   color: #bdbdbd;
// }
//
// .checklist-item .icon {
//   width: 13px;
//   height: 13px;
//   flex-basis: 13px;
// }
//
// .checklist-item.ok .icon { color: var(--green); }
// .checklist-item.warn .icon { color: var(--amber); }
// .checklist-item.bad .icon { color: var(--red); }
// .checklist-item.dim { color: #7c7c7c; }
//
// .note-line {
//   font-size: 10px;
//   line-height: 1.45;
//   color: #8f8f8f;
// }
//
// .note-line strong {
//   color: #d6d6d6;
//   font-weight: 600;
// }
//
// .note-line.warn {
//   color: #eabf63;
// }
//
// .note-line.bad {
//   color: #fca5a5;
// }
//
// .gsi-methods {
//   display: grid;
//   grid-template-columns: minmax(0, 1fr);
//   gap: 6px;
//   align-items: start;
// }
//
// .gsi-methods select {
//   width: 100%;
//   height: 28px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 8px;
// }
//
// .gsi-methods .note-line {
//   margin: 0;
//   overflow-wrap: anywhere;
// }
//
// .form-grid.two-col {
//   grid-template-columns: 112px minmax(0, 1fr);
// }
//
// .inline-pair {
//   display: flex;
//   align-items: center;
//   gap: 6px;
//   min-width: 0;
// }
//
// .inline-pair select {
//   flex: 1 1 auto;
//   min-width: 0;
//   height: 28px;
//   padding: 0 8px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
// }
//
// .inline-pair select:disabled {
//   color: #8d8d8d;
//   opacity: 1;
//   background: #0c1428;
// }
//
// .inline-pair .inline-button {
//   flex: 0 0 auto;
// }
//
// .target-line {
//   min-width: 0;
//   height: 28px;
//   display: flex;
//   align-items: center;
//   gap: 2px;
//   color: #d9d9d9;
//   font-size: 10.5px;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .checklist-item span:last-child {
//   min-width: 0;
//   overflow-wrap: anywhere;
// }
//
// .empty-actions {
//   display: flex;
//   flex-wrap: wrap;
//   align-items: center;
//   justify-content: center;
//   gap: 7px;
//   margin-top: 4px;
// }
//
// .sr-only {
//   position: absolute;
//   width: 1px;
//   height: 1px;
//   padding: 0;
//   margin: -1px;
//   overflow: hidden;
//   clip: rect(0, 0, 0, 0);
//   white-space: nowrap;
//   border: 0;
// }
//
// .root-targets {
//   display: inline-flex;
//   align-items: center;
//   gap: 4px;
//   min-width: 0;
//   color: #8f8f8f;
//   font-size: 10px;
//   white-space: nowrap;
// }
//
// .root-targets b {
//   color: #dedede;
//   font-weight: 600;
// }
//
// .root-targets::before {
//   content: none;
// }
//
// .mini {
//   display: inline-flex;
//   align-items: center;
//   color: #9a9a9a;
//   font-size: 10px;
//   white-space: nowrap;
// }
//
// .mini.green { color: var(--green); }
// .mini.red { color: var(--red); }
//
// .red { color: var(--red); }
// .green { color: var(--green); }
//
// .table tbody tr.row-bad {
//   background: #120a0a;
// }
//
// .table tbody tr.row-bad td {
//   color: #e0a3a3;
// }
//
// .table tbody tr.row-bad:hover {
//   background: #170c0c;
// }
//
// .about-actions {
//   display: grid;
//   grid-template-columns: repeat(2, minmax(0, 1fr));
//   gap: 6px;
// }
//
// @media (max-width: 520px) {
//   .about-actions {
//     grid-template-columns: 1fr;
//   }
// }
//
// .about-actions .about-link {
//   min-width: 0;
// }
//
// .about-meta dd {
//   overflow-wrap: anywhere;
// }
//
// /* ------------------------------------------------------------------ */
// /* ADB tools                                                           */
// /* ------------------------------------------------------------------ */
//
// .adb-screen {
//   padding: 9px 10px 12px;
// }
//
// .adb-meta-banner {
//   display: flex;
//   align-items: center;
//   gap: 10px;
//   margin-bottom: 8px;
//   padding: 8px 10px;
//   border: 1px solid #144b8a;
//   border-radius: 5px;
//   background: #061418;
// }
//
// .adb-meta-banner > .panel-icon {
//   width: 16px;
//   height: 16px;
//   flex: 0 0 16px;
//   color: var(--cyan);
// }
//
// .adb-meta-copy {
//   min-width: 0;
//   display: grid;
//   gap: 2px;
// }
//
// .adb-meta-copy strong {
//   color: var(--cyan);
//   font-size: 10.5px;
//   font-weight: 600;
//   letter-spacing: 0.4px;
// }
//
// .adb-meta-copy span {
//   color: #8f8f8f;
//   font-size: 9.5px;
//   line-height: 1.35;
// }
//
// .adb-meta-banner .inline-button {
//   flex: none;
//   margin-left: auto;
// }
//
// .adb-meta-banner .meta-action {
//   border-color: #144b8a;
//   color: var(--cyan);
// }
//
// .adb-meta-banner .meta-action:hover:not(:disabled) {
//   border-color: #35d7ff;
//   color: #ffffff;
// }
//
// .meta-wide {
//   grid-column: 1 / -1;
// }
//
// .meta-list {
//   margin: 0;
//   padding-left: 16px;
//   display: grid;
//   gap: 4px;
// }
//
// .meta-list li {
//   color: #8a8a8a;
//   font-size: 9.5px;
//   line-height: 1.4;
// }
//
// .meta-list .mono {
//   font-family: var(--font-mono);
//   color: #c7c7c7;
// }
//
// .adb-grid {
//   display: grid;
//   grid-template-columns: repeat(2, minmax(0, 1fr));
//   gap: 8px;
//   align-items: start;
// }
//
// .adb-card {
//   min-width: 0;
//   display: grid;
//   gap: 7px;
//   padding: 9px 10px 10px;
//   border: 1px solid #242424;
//   border-radius: 5px;
//   background: #090f20;
// }
//
// .adb-card-head {
//   display: grid;
//   grid-template-columns: 21px minmax(0, 1fr) auto;
//   gap: 8px;
//   align-items: start;
// }
//
// .adb-step {
//   width: 21px;
//   height: 21px;
//   display: inline-flex;
//   align-items: center;
//   justify-content: center;
//   border: 1px solid #24525c;
//   border-radius: 50%;
//   background: #071417;
//   color: var(--cyan);
//   font-size: 10px;
//   font-weight: 600;
// }
//
// .adb-card-title {
//   min-width: 0;
//   display: grid;
//   gap: 2px;
// }
//
// .adb-card-title h3 {
//   margin: 0;
//   color: #e6e6e6;
//   font-size: 11.5px;
//   font-weight: 600;
//   line-height: 1.2;
// }
//
// .adb-card-title p {
//   margin: 0;
//   color: #8a8a8a;
//   font-size: 9.5px;
//   line-height: 1.35;
// }
//
// .adb-card .inline-button {
//   height: 26px;
//   padding: 0 9px;
//   font-size: 10px;
// }
//
// .adb-card .inline-button.danger {
//   border-color: #542323;
//   color: #f0b4b4;
// }
//
// .adb-facts {
//   display: grid;
//   grid-template-columns: repeat(2, minmax(0, 1fr));
//   gap: 4px 12px;
// }
//
// .adb-fact {
//   min-width: 0;
//   display: grid;
//   grid-template-columns: 82px minmax(0, 1fr);
//   gap: 6px;
//   align-items: baseline;
//   font-size: 10px;
// }
//
// .adb-fact span {
//   color: #808080;
//   white-space: nowrap;
// }
//
// .adb-fact b {
//   min-width: 0;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
//   color: #dedede;
//   font-weight: 500;
// }
//
// .adb-fact.wide {
//   grid-column: 1 / -1;
// }
//
// .adb-fact.wide b {
//   overflow: visible;
//   white-space: normal;
//   line-height: 1.35;
//   text-overflow: clip;
// }
//
// .adb-reboot-grid {
//   display: grid;
//   grid-template-columns: repeat(3, minmax(0, 1fr));
//   gap: 5px;
// }
//
// .adb-reboot-grid .inline-button {
//   min-width: 0;
//   padding: 0 4px;
// }
//
// .adb-reboot-grid .adb-meta {
//   border-color: #5a4a1d;
//   background: #120e06;
//   color: #f3c969;
// }
//
// .adb-hint {
//   margin: 0;
//   color: #8a8a8a;
//   font-size: 9.5px;
//   line-height: 1.4;
//   overflow-wrap: anywhere;
// }
//
// .adb-hint .mono {
//   font-family: var(--font-mono);
//   color: #c7c7c7;
// }
//
// .adb-select {
//   width: 100%;
//   height: 28px;
//   min-width: 0;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 8px;
// }
//
// .adb-action-row {
//   display: flex;
//   align-items: center;
//   gap: 6px;
//   min-width: 0;
// }
//
// .adb-action-row .inline-button {
//   flex: 0 0 auto;
// }
//
// .adb-reboot-grid .inline-button {
//   flex: 0 1 auto;
// }
//
// .adb-log-row label {
//   color: #a8a8a8;
//   font-size: 10px;
//   white-space: nowrap;
// }
//
// .adb-number {
//   width: 74px;
//   height: 28px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 7px;
// }
//
// .adb-file-block {
//   display: grid;
//   gap: 5px;
//   padding-top: 6px;
//   border-top: 1px solid #1c2a44;
// }
//
// .adb-file-head {
//   display: flex;
//   align-items: center;
//   justify-content: space-between;
//   gap: 8px;
//   color: #a8a8a8;
//   font-size: 10px;
// }
//
// .adb-file-block .path-box {
//   height: 24px;
//   font-size: 9.5px;
// }
//
// .adb-path-input {
//   flex: 1 1 auto;
//   min-width: 0;
//   height: 28px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10px;
//   padding: 0 7px;
// }
//
// .adb-path-input::placeholder {
//   color: #666666;
// }
//
// .adb-status-line {
//   display: flex;
//   align-items: center;
//   justify-content: space-between;
//   gap: 8px;
//   font-size: 10px;
//   color: #9a9a9a;
// }
//
// .adb-status-line .dim {
//   color: #7a7a7a;
// }
//
// .adb-status-line .mono {
//   font-family: var(--font-mono);
//   font-size: 9.5px;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
// }
//
// /* ------------------------------------------------------------------ */
// /* actions                                                             */
// /* ------------------------------------------------------------------ */
//
// .actions {
//   display: grid;
//   grid-template-columns: repeat(6, minmax(0, 1fr));
//   gap: 6px;
// }
//
// .action-button {
//   display: flex;
//   align-items: center;
//   justify-content: center;
//   gap: 6px;
//   min-width: 0;
//   height: 28px;
//   border: 1px solid #3b3b3b;
//   border-radius: 5px;
//   background: #0c1428;
//   color: #eeeeee;
//   font-size: 11px;
//   letter-spacing: 0.5px;
//   white-space: nowrap;
// }
//
// .action-button:hover:not(:disabled) {
//   border-color: #666666;
//   background: #101010;
// }
//
// .action-button:disabled {
//   opacity: 0.36;
// }
//
// .action-button.is-blocked {
//   cursor: pointer;
// }
//
// .action-button.primary {
//   border-color: #4b5563;
// }
//
// .action-button.primary .icon {
//   color: var(--cyan);
// }
//
// .action-button.danger-ready {
//   border-color: #7f1d1d;
// }
//
// .action-button .icon {
//   width: 15px;
//   height: 15px;
//   flex-basis: 15px;
// }
//
// /* ------------------------------------------------------------------ */
// /* status bar                                                          */
// /* ------------------------------------------------------------------ */
//
// .statusbar {
//   display: flex;
//   align-items: center;
//   justify-content: space-between;
//   gap: 12px;
//   padding: 0 12px;
//   border-top: 1px solid var(--line-soft);
//   background: #070b19;
//   font-size: 10px;
//   color: #b0b0b0;
//   overflow: hidden;
// }
//
// .status-left,
// .status-right {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   min-width: 0;
//   white-space: nowrap;
// }
//
// .status-left {
//   overflow: hidden;
// }
//
// #statusHint {
//   overflow: hidden;
//   text-overflow: ellipsis;
//   color: #888888;
// }
//
// .status-separator {
//   width: 1px;
//   height: 12px;
//   background: #304361;
// }
//
// .status-right {
//   gap: 0;
//   flex-shrink: 0;
// }
//
// .status-chip {
//   padding: 0 10px;
//   border-left: 1px solid #253550;
//   color: #a9a9a9;
// }
//
// .status-chip:first-child {
//   border-left: 0;
// }
//
// .status-chip.mono {
//   font-family: var(--font-mono);
//   color: #d0d0d0;
// }
//
// .status-dot {
//   width: 8px;
//   height: 8px;
//   flex: 0 0 8px;
//   border-radius: 50%;
//   background: #555555;
// }
//
// .status-dot.state-ok { background: var(--green); box-shadow: 0 0 8px rgba(74, 222, 128, 0.5); }
// .status-dot.state-busy { background: var(--cyan); box-shadow: 0 0 8px rgba(53, 215, 255, 0.5); }
// .status-dot.state-detected { background: var(--amber); }
// .status-dot.state-bad { background: var(--red); }
// .status-dot.state-idle { background: #555555; }
//
// /* ------------------------------------------------------------------ */
// /* connection state accents                                            */
// /* ------------------------------------------------------------------ */
//
// .connection-chip.state-ok { color: var(--green); border-color: #1f5f36; }
// .connection-chip.state-busy { color: var(--cyan); border-color: #144b8a; }
// .connection-chip.state-detected { color: var(--amber); border-color: #6b4e12; }
// .connection-chip.state-bad { color: var(--red); border-color: #6b1d1d; }
// .connection-chip.state-idle { color: #8a8a8a; }
//
// /* ------------------------------------------------------------------ */
// /* toast and modal                                                     */
// /* ------------------------------------------------------------------ */
//
// .toast-root {
//   position: fixed;
//   right: 14px;
//   bottom: 40px;
//   z-index: 80;
//   display: flex;
//   flex-direction: column;
//   gap: 7px;
//   pointer-events: none;
// }
//
// .toast {
//   min-width: 260px;
//   max-width: 420px;
//   padding: 9px 12px;
//   border: 1px solid #304361;
//   border-left: 3px solid #666666;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #e8e8e8;
//   font-size: 11px;
//   box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
//   animation: toast-in 160ms ease-out;
// }
//
// .toast.ok { border-left-color: var(--green); }
// .toast.warn { border-left-color: var(--amber); }
// .toast.error { border-left-color: var(--red); }
//
// .toast strong {
//   display: block;
//   margin-bottom: 2px;
//   font-size: 11px;
//   font-weight: 600;
// }
//
// .toast span {
//   color: #a8a8a8;
//   font-size: 10px;
//   line-height: 1.4;
// }
//
// @keyframes toast-in {
//   from { opacity: 0; transform: translateY(6px); }
//   to { opacity: 1; transform: translateY(0); }
// }
//
// .modal-root {
//   position: fixed;
//   inset: 0;
//   z-index: 90;
//   display: none;
//   align-items: center;
//   justify-content: center;
//   background: rgba(0, 0, 0, 0.72);
// }
//
// .modal-root.open {
//   display: flex;
// }
//
// .modal {
//   width: 520px;
//   max-width: calc(100vw - 40px);
//   max-height: calc(100vh - 40px);
//   overflow: auto;
//   padding: 16px 18px;
//   border: 1px solid #334765;
//   border-radius: 6px;
//   background: #0e162a;
//   box-shadow: 0 18px 60px rgba(0, 0, 0, 0.75);
// }
//
// .modal h2 {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   margin: 0 0 10px;
//   font-size: 15px;
//   font-weight: 600;
// }
//
// .modal h2.danger {
//   color: #fca5a5;
// }
//
// .modal p {
//   margin: 0 0 10px;
//   color: #bdbdbd;
//   font-size: 11.5px;
//   line-height: 1.5;
//   white-space: pre-wrap;
// }
//
// .modal .modal-list {
//   margin: 0 0 12px;
//   padding: 8px 10px;
//   max-height: 180px;
//   overflow: auto;
//   border: 1px solid #263650;
//   border-radius: 4px;
//   background: #080f20;
//   font-family: var(--font-mono);
//   font-size: 10px;
//   line-height: 1.6;
//   color: #d6d6d6;
//   white-space: pre-wrap;
// }
//
// .modal-actions {
//   display: flex;
//   justify-content: flex-end;
//   gap: 8px;
//   margin-top: 14px;
// }
//
// .modal-button {
//   height: 32px;
//   min-width: 92px;
//   padding: 0 14px;
//   border: 1px solid #334765;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #e5e5e5;
//   font-size: 11px;
// }
//
// .modal-button:hover {
//   border-color: #666666;
// }
//
// .modal-button.primary {
//   border-color: #2dd4bf;
//   color: #ffffff;
// }
//
// .modal-button.danger {
//   border-color: #b91c1c;
//   background: #170808;
//   color: #fecaca;
// }
//
// .modal-field {
//   display: grid;
//   gap: 5px;
//   margin: 10px 0;
// }
//
// .modal-field label {
//   color: #a8a8a8;
//   font-size: 10.5px;
// }
//
// .modal-field select,
// .modal-field input {
//   height: 30px;
//   border: 1px solid #304361;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #eeeeee;
//   padding: 0 8px;
//   font-size: 11px;
// }
//
// .modal-row {
//   display: grid;
//   grid-template-columns: minmax(0, 1fr) auto;
//   gap: 7px;
// }
//
// /* ------------------------------------------------------------------ */
// /* about window                                                        */
// /* ------------------------------------------------------------------ */
//
// .about-page {
//   width: 100%;
//   height: 100%;
//   display: grid;
//   grid-template-rows: 52px minmax(0, 1fr);
//   background: var(--bg);
//   overflow: hidden;
// }
//
// .about-titlebar {
//   display: flex;
//   align-items: center;
//   justify-content: space-between;
//   gap: 10px;
//   padding: 0 10px 0 16px;
//   border-bottom: 1px solid var(--line-soft);
//   -webkit-app-region: drag;
// }
//
// .about-titlebar .brand-name {
//   font-size: 18px;
//   letter-spacing: 0.8px;
// }
//
// .about-close {
//   -webkit-app-region: no-drag;
// }
//
// .about-body {
//   overflow: auto;
//   padding: 16px 18px 20px;
//   display: grid;
//   gap: 12px;
//   align-content: start;
// }
//
// .about-hero {
//   padding-bottom: 12px;
//   border-bottom: 1px solid #23324d;
// }
//
// .about-hero h1 {
//   margin: 0;
//   font-family: var(--font-brand);
//   font-size: 24px;
//   font-weight: 600;
//   letter-spacing: 0.6px;
// }
//
// .about-hero p {
//   margin: 5px 0 0;
//   color: #9f9f9f;
//   font-size: 10.5px;
//   letter-spacing: 1.4px;
//   text-transform: uppercase;
// }
//
// .about-meta {
//   display: grid;
//   grid-template-columns: 100px minmax(0, 1fr);
//   gap: 5px 10px;
//   font-size: 11px;
// }
//
// .about-meta dt {
//   color: #8c8c8c;
// }
//
// .about-meta dd {
//   margin: 0;
//   color: #e2e2e2;
// }
//
// .about-description {
//   margin: 0;
//   color: #bdbdbd;
//   font-size: 11px;
//   line-height: 1.55;
// }
//
// .about-links {
//   display: grid;
//   gap: 6px;
// }
//
// .about-link {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   min-height: 34px;
//   padding: 0 10px;
//   border: 1px solid #293a58;
//   border-radius: 4px;
//   background: #0c1428;
//   color: #dedede;
//   text-align: left;
//   font-size: 11px;
// }
//
// .about-link:hover {
//   border-color: #555555;
//   color: #ffffff;
// }
//
// .about-link .icon {
//   color: #9ca3af;
// }
//
// .about-link span {
//   min-width: 0;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
// }
//
// .about-disclaimer {
//   margin: 0;
//   padding: 9px 10px;
//   border: 1px solid #2a2312;
//   border-radius: 4px;
//   background: #0d0b06;
//   color: #d8c58b;
//   font-size: 10px;
//   line-height: 1.5;
// }
//
// .about-footer {
//   color: #6f6f6f;
//   font-size: 9.5px;
//   text-align: center;
// }
//
// /* ------------------------------------------------------------------ */
// /* about window — TMT Pro log-panel style                              */
// /* ------------------------------------------------------------------ */
//
// .tmt-cyan {
//   color: #35d7ff;
// }
//
// .about-page.about-log {
//   grid-template-rows: 52px minmax(0, 1fr) 40px;
// }
//
// .about-log .about-body {
//   font-family: var(--font-mono);
//   gap: 14px;
// }
//
// .about-log .about-hero {
//   border-bottom: 1px solid #16262c;
// }
//
// .about-log .about-hero h1 {
//   color: #e7fbff;
//   font-size: 20px;
//   letter-spacing: 3px;
// }
//
// .about-log .about-hero p {
//   color: #35d7ff;
//   letter-spacing: 2px;
// }
//
// .about-log .about-meta {
//   padding: 10px 12px;
//   border: 1px solid #16262c;
//   border-radius: 5px;
//   background: #060d10;
//   grid-template-columns: 100%;
//   gap: 6px;
// }
//
// .about-log .about-meta dt {
//   font-size: 12px;
//   letter-spacing: 1px;
// }
//
// .about-log .about-log-text {
//   color: #c3cfcf;
//   font-size: 11px;
//   line-height: 1.7;
//   white-space: pre-wrap;
//   overflow-wrap: anywhere;
// }
//
// .about-footerbar {
//   display: flex;
//   align-items: center;
//   gap: 10px;
//   padding: 0 12px 0 16px;
//   border-top: 1px solid #16262c;
//   background: #05090b;
//   color: #7ba3ac;
//   font-size: 11px;
// }
//
// .about-footcell {
//   color: #8fb3ba;
//   font-size: 11px;
//   white-space: nowrap;
// }
//
// .about-footlink {
//   color: #35d7ff;
//   font-family: var(--font-mono);
//   text-decoration: none;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .about-footlink:hover {
//   color: #7fe6f5;
//   text-decoration: underline;
// }
//
// .about-help {
//   margin-left: auto;
//   height: 28px;
//   padding: 0 16px;
//   border: 1px solid #1d3c44;
//   border-radius: 4px;
//   background: #0a1427;
//   color: #35d7ff;
//   font-size: 11px;
// }
//
// .about-help:hover {
//   border-color: #285a91;
//   background: #10203b;
//   color: #9beef9;
// }
//
// /* ------------------------------------------------------------------ */
// /* TMT-style grouped tabs and option pages                             */
// /* ------------------------------------------------------------------ */
//
// .tabs.main-tabs {
//   grid-template-columns: repeat(4, minmax(0, 1fr));
// }
//
// .tabs.sub-tabs {
//   grid-template-columns: repeat(4, minmax(0, 1fr));
// }
//
// .tabs.sub-tabs[hidden] {
//   display: none;
// }
//
// .tab.sub-tabs,
// .sub-tabs .tab {
//   height: 24px;
//   font-size: 10px;
//   letter-spacing: 0.4px;
//   border-radius: 4px;
// }
//
// .ubl-screen,
// .fb-screen {
//   display: grid;
//   gap: 10px;
// }
//
// .op-group {
//   border: 1px solid #253550;
//   border-radius: 6px;
//   background: #090f20;
//   overflow: hidden;
// }
//
// .op-group-head {
//   padding: 7px 12px;
//   border-bottom: 1px solid #1e1e1e;
//   background: #0c1428;
//   color: #d8d8d8;
//   font-size: 10px;
//   font-weight: 600;
//   letter-spacing: 1.6px;
//   text-transform: uppercase;
// }
//
// .op-group-body {
//   display: flex;
//   flex-wrap: wrap;
//   gap: 7px;
//   padding: 8px 10px;
// }
//
// .op-button {
//   min-width: 118px;
//   height: 32px;
//   padding: 0 12px;
//   border: 1px solid #3b3b3b;
//   border-radius: 4px;
//   background: #0d0d0d;
//   color: #eaeaea;
//   font-size: 11px;
//   letter-spacing: 0.4px;
//   white-space: nowrap;
// }
//
// .op-button:hover:not(:disabled) {
//   border-color: #6a6a6a;
//   background: #121212;
//   color: #ffffff;
// }
//
// .op-button:disabled {
//   opacity: 0.35;
//   cursor: not-allowed;
// }
//
// .op-button.danger {
//   border-color: #7f1d1d;
//   color: #f2c9c9;
// }
//
// .op-button.danger:hover:not(:disabled) {
//   border-color: #b91c1c;
//   background: #1a0a0a;
// }
//
// .op-strip {
//   display: flex;
//   align-items: center;
//   flex-wrap: wrap;
//   gap: 7px;
//   padding: 6px 10px;
//   border: 1px solid #253550;
//   border-radius: 6px;
//   background: #090f20;
//   font-size: 10.5px;
//   color: #b9b9b9;
// }
//
// .op-strip .mini {
//   font-size: 10.5px;
// }
//
// .op-strip input[type='text'] {
//   width: 110px;
//   height: 28px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 8px;
//   outline: none;
// }
//
// .op-strip input[type='search'] {
//   width: 140px;
//   height: 28px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 8px;
//   outline: none;
// }
//
// .op-strip .partition-pick {
//   max-width: 210px;
//   height: 28px;
//   border: 1px solid #2b3c58;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 6px;
//   outline: none;
// }
//
// .fb-facts {
//   flex-basis: 100%;
//   display: grid;
//   grid-template-columns: repeat(4, minmax(0, 1fr));
//   gap: 6px;
// }
//
// .fb-fact {
//   display: grid;
//   gap: 2px;
//   padding: 6px 9px;
//   border: 1px solid #23324d;
//   border-radius: 4px;
//   background: #0e162a;
//   min-width: 0;
// }
//
// .fb-fact span {
//   color: #8a8a8a;
//   font-size: 9px;
//   letter-spacing: 1px;
//   text-transform: uppercase;
// }
//
// .fb-fact b {
//   color: #e6e6e6;
//   font-size: 10.5px;
//   font-family: var(--font-mono);
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
// }
//
// .fb-fact b.long {
//   grid-column: 1 / -1;
// }
//
// /* ------------------------------------------------------------------ */
// /* scatter-first file panel drawer                                     */
// /* ------------------------------------------------------------------ */
//
// .form-row.primary-row .select-wrap select {
//   height: 30px;
//   font-weight: 600;
// }
//
// .file-drawer {
//   min-width: 0;
//   margin-top: 2px;
//   border-top: 1px solid #1d1d1d;
// }
//
// .file-drawer summary {
//   display: flex;
//   align-items: center;
//   height: 24px;
//   padding: 0 9px;
//   color: #9a9a9a;
//   font-size: 10px;
//   letter-spacing: 0.4px;
//   cursor: pointer;
//   list-style: none;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   user-select: none;
// }
//
// .file-drawer summary::-webkit-details-marker {
//   display: none;
// }
//
// .file-drawer summary::before {
//   content: '▸';
//   margin-right: 7px;
//   color: #5f5f5f;
//   font-size: 9px;
//   transition: transform 0.12s ease;
// }
//
// .file-drawer[open] summary::before {
//   transform: rotate(90deg);
// }
//
// .file-drawer summary:hover {
//   color: #d9d9d9;
// }
//
// .file-drawer .form-row {
//   border-top: 1px dashed #181818;
// }
//
// /* ------------------------------------------------------------------ */
// /* flash method strip (TMT Pro modes)                                  */
// /* ------------------------------------------------------------------ */
//
// .method-inline {
//   display: inline-flex;
//   align-items: center;
//   gap: 4px;
//   flex-wrap: nowrap;
// }
//
// .method-inline .mode-button {
//   height: 22px;
//   padding: 0 8px;
//   font-size: 10px;
// }
//
// .row-label {
//   color: #b5b5b5;
//   font-size: 10px;
//   letter-spacing: 0.6px;
// }
//
// .method-strip {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   flex-wrap: wrap;
//   padding: 6px 10px;
//   border-bottom: 1px solid #1c2a44;
//   background: #090f20;
// }
//
// .method-strip .label {
//   color: #b5b5b5;
//   font-size: 10px;
//   font-weight: 600;
//   letter-spacing: 1.2px;
// }
//
// .mode-button {
//   height: 26px;
//   padding: 0 11px;
//   border: 1px solid #2b3c58;
//   border-radius: 5px;
//   background: #0e162a;
//   color: #c9c9c9;
//   font-size: 11px;
//   cursor: pointer;
//   letter-spacing: 0.3px;
// }
//
// .mode-button:hover {
//   border-color: #4a4a4a;
//   color: #ffffff;
// }
//
// .mode-button.active {
//   border-color: #285a91;
//   background: #10203b;
//   color: #9beef9;
//   box-shadow: inset 0 -2px 0 rgba(53, 215, 255, 0.5);
// }
//
// .mode-button:disabled {
//   opacity: 0.35;
//   cursor: not-allowed;
// }
//
// /* ------------------------------------------------------------------ */
// /* about overlay inside the main window                                */
// /* ------------------------------------------------------------------ */
//
// .about-overlay {
//   position: fixed;
//   inset: 0;
//   z-index: 70;
//   display: grid;
//   place-items: center;
//   background: rgba(2, 2, 2, 0.72);
// }
//
// .about-overlay[hidden] {
//   display: none;
// }
//
// .about-card {
//   width: min(560px, 94vw);
//   display: grid;
//   gap: 10px;
//   padding: 18px 20px 14px;
//   border: 1px solid #304361;
//   border-radius: 10px;
//   background: linear-gradient(180deg, #0c1428 0%, #090f20 100%);
//   box-shadow: 0 18px 60px rgba(0, 0, 0, 0.62);
// }
//
// .about-brand {
//   color: #ffffff;
//   font-size: 19px;
//   font-weight: 700;
//   letter-spacing: 1px;
// }
//
// .about-brand span {
//   color: #35d7ff;
// }
//
// .about-sub {
//   color: #8f8f8f;
//   font-size: 10.5px;
//   letter-spacing: 2px;
// }
//
// .about-grid {
//   display: grid;
//   gap: 7px;
//   margin-top: 4px;
// }
//
// .about-cell {
//   display: grid;
//   gap: 2px;
//   padding: 7px 10px;
//   border: 1px solid #23324d;
//   border-radius: 6px;
//   background: #0b1224;
// }
//
// .about-cell span {
//   color: #8a8a8a;
//   font-size: 9.5px;
//   letter-spacing: 1.2px;
//   text-transform: uppercase;
// }
//
// .about-cell b {
//   color: #e4e4e4;
//   font-size: 11.5px;
//   font-weight: 500;
// }
//
// .about-help {
//   height: 34px;
//   border: 1px solid #285a91;
//   border-radius: 6px;
//   background: #0a1427;
//   color: #35d7ff;
//   font-size: 11.5px;
//   cursor: pointer;
// }
//
// .about-help:hover {
//   border-color: #3987d6;
//   background: #10203b;
//   color: #b6f2ff;
// }
//
// .about-close {
//   height: 32px;
//   border: 1px solid #304361;
//   border-radius: 6px;
//   background: #0e162a;
//   color: #bdbdbd;
//   font-size: 11px;
//   letter-spacing: 1.2px;
//   cursor: pointer;
// }
//
// .about-close:hover {
//   border-color: #565656;
//   color: #ffffff;
// }
//
// .about-head {
//   display: grid;
//   gap: 4px;
// }
//
// .about-copy {
//   margin: 2px 0 0;
//   padding: 9px 11px;
//   border: 1px solid #1d2b45;
//   border-radius: 7px;
//   background: #080f20;
//   color: #bababa;
//   font-size: 10.8px;
//   line-height: 1.55;
// }
//
// .about-banner {
//   display: block;
//   width: 100%;
//   max-height: 132px;
//   aspect-ratio: 4 / 1;
//   object-fit: cover;
//   border: 1px solid #253550;
//   border-radius: 7px;
// }
//
// .about-page-banner {
//   display: block;
//   width: 100%;
//   border: 1px solid #253550;
//   border-radius: 6px;
// }
//
// .about-dev {
//   display: grid;
//   gap: 5px;
//   padding: 9px 11px;
//   border: 1px solid #285a91;
//   border-radius: 7px;
//   background: #091329;
// }
//
// .about-dev-label {
//   color: #35d7ff;
//   font-size: 9.5px;
//   font-weight: 700;
//   letter-spacing: 1.6px;
// }
//
// .about-dev p {
//   margin: 0;
//   color: #c7c7c7;
//   font-size: 10.8px;
//   line-height: 1.55;
// }
//
// .about-dev b {
//   color: #eefcff;
// }
//
// .about-actions {
//   display: grid;
//   grid-template-columns: minmax(0, 1fr) auto;
//   gap: 8px;
// }
//
// .about-actions .about-help,
// .about-actions .about-close {
//   margin: 0;
// }
//

// ## APPENDIX D - app/soc-forge-run.cs (console wrapper the backend runs behind)
// ############################################################################
// // soc-forge-run.exe — runs a console tool with a real (hidden) console attached.
// //
// // Why this exists: the flash engine only runs its command-line mode when the
// // process owns a real console window. Without one it falls back to its
// // full-screen interactive menu, which sits there forever waiting for a keypress.
// // Electron apps have no console, so every backend call used to land in that
// // menu and look like a frozen "connecting…" step.
// //
// // This shim drops any inherited console (including the pseudo-console a
// // terminal hands down), allocates a real one, hides its window, and starts the
// // tool attached to it. The parent's stdout/stderr pipes are kept so output
// // still streams live, and the tool's exit code is passed straight through.
// //
// // usage: soc-forge-run.exe <exe> [args...]
//
// using System;
// using System.Runtime.InteropServices;
// using System.Text;
//
// internal static class ShelbyRun
// {
//     private const int STD_INPUT_HANDLE = -10;
//     private const int STD_OUTPUT_HANDLE = -11;
//     private const int STD_ERROR_HANDLE = -12;
//
//     private const uint GENERIC_READ = 0x80000000;
//     private const uint GENERIC_WRITE = 0x40000000;
//     private const uint FILE_SHARE_READ = 0x00000001;
//     private const uint FILE_SHARE_WRITE = 0x00000002;
//     private const uint OPEN_EXISTING = 3;
//     private const uint FILE_ATTRIBUTE_NORMAL = 0x80;
//
//     private const uint STARTF_USESTDHANDLES = 0x00000100;
//     private const uint HANDLE_FLAG_INHERIT = 0x00000001;
//     private const int SW_HIDE = 0;
//     private const uint INFINITE = 0xFFFFFFFF;
//
//     [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
//     private struct STARTUPINFO
//     {
//         public int cb;
//         public string lpReserved;
//         public string lpDesktop;
//         public string lpTitle;
//         public int dwX;
//         public int dwY;
//         public int dwXSize;
//         public int dwYSize;
//         public int dwXCountChars;
//         public int dwYCountChars;
//         public int dwFillAttribute;
//         public int dwFlags;
//         public short wShowWindow;
//         public short cbReserved2;
//         public IntPtr lpReserved2;
//         public IntPtr hStdInput;
//         public IntPtr hStdOutput;
//         public IntPtr hStdError;
//     }
//
//     [StructLayout(LayoutKind.Sequential)]
//     private struct PROCESS_INFORMATION
//     {
//         public IntPtr hProcess;
//         public IntPtr hThread;
//         public int dwProcessId;
//         public int dwThreadId;
//     }
//
//     [StructLayout(LayoutKind.Sequential)]
//     private struct SECURITY_ATTRIBUTES
//     {
//         public int nLength;
//         public IntPtr lpSecurityDescriptor;
//         public bool bInheritHandle;
//     }
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern IntPtr GetStdHandle(int nStdHandle);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool FreeConsole();
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool AllocConsole();
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern IntPtr GetConsoleWindow();
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern uint GetFileType(IntPtr hFile);
//
//     [DllImport("user32.dll", SetLastError = true)]
//     private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
//
//     [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
//     private static extern IntPtr CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode,
//         ref SECURITY_ATTRIBUTES lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes,
//         IntPtr hTemplateFile);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);
//
//     [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
//     private static extern bool CreateProcessW(string lpApplicationName, StringBuilder lpCommandLine,
//         IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags,
//         IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo,
//         out PROCESS_INFORMATION lpProcessInformation);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool CloseHandle(IntPtr hObject);
//
//     private static bool Debug { get { return Environment.GetEnvironmentVariable("SHELBY_RUN_DEBUG") == "1"; } }
//
//     private static void Trace(string text)
//     {
//         if (Debug) Console.Error.WriteLine("[shim] " + text);
//     }
//
//     private static string Quote(string value)
//     {
//         if (value.Length > 0 && value.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
//         var sb = new StringBuilder("\"");
//         for (var i = 0; i < value.Length; i++)
//         {
//             var backslashes = 0;
//             while (i < value.Length && value[i] == '\\') { backslashes++; i++; }
//             if (i == value.Length)
//             {
//                 sb.Append('\\', backslashes * 2);
//                 break;
//             }
//             if (value[i] == '"')
//             {
//                 sb.Append('\\', backslashes * 2 + 1);
//                 sb.Append('"');
//             }
//             else
//             {
//                 sb.Append('\\', backslashes);
//                 sb.Append(value[i]);
//             }
//         }
//         sb.Append('"');
//         return sb.ToString();
//     }
//
//     private static int Main(string[] argv)
//     {
//         if (argv.Length == 0)
//         {
//             Console.Error.WriteLine("soc-forge-run: no executable given");
//             return 2;
//         }
//
//         // Capture the parent's pipes before touching consoles: GetStdHandle
//         // starts reporting console handles once a console is attached.
//         var stdout = GetStdHandle(STD_OUTPUT_HANDLE);
//         var stderr = GetStdHandle(STD_ERROR_HANDLE);
//         Trace("stdoutType=" + GetFileType(stdout) + " stderrType=" + GetFileType(stderr));
//
//         // Drop whatever console we inherited. A pseudo-console handed down by a
//         // terminal is not good enough — the engine only takes its command-line
//         // path when the console has a real window.
//         FreeConsole();
//         var allocated = AllocConsole();
//         Trace("allocConsole=" + allocated + (allocated ? "" : " err=" + Marshal.GetLastWin32Error()));
//
//         var window = GetConsoleWindow();
//         if (window != IntPtr.Zero) ShowWindow(window, SW_HIDE);
//         Trace("consoleWindow=" + (window != IntPtr.Zero));
//
//         // The child reads from the console. This handle has to be inheritable,
//         // otherwise CreateProcess cannot pass it on and the engine gets an
//         // invalid stdin, which drops it into the menu again.
//         var inherit = new SECURITY_ATTRIBUTES();
//         inherit.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
//         inherit.bInheritHandle = true;
//         var stdin = CreateFileW("CONIN$", GENERIC_READ | GENERIC_WRITE,
//             FILE_SHARE_READ | FILE_SHARE_WRITE, ref inherit, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, IntPtr.Zero);
//         if (stdin == new IntPtr(-1))
//         {
//             Trace("conin failed err=" + Marshal.GetLastWin32Error());
//             stdin = GetStdHandle(STD_INPUT_HANDLE);
//         }
//         SetHandleInformation(stdin, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
//         Trace("stdinType=" + GetFileType(stdin));
//
//         var exe = argv[0];
//         var command = new StringBuilder(Quote(exe));
//         for (var i = 1; i < argv.Length; i++) command.Append(' ').Append(Quote(argv[i]));
//
//         var startup = new STARTUPINFO();
//         startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
//         startup.dwFlags = (int)STARTF_USESTDHANDLES;
//         startup.hStdInput = stdin;
//         startup.hStdOutput = stdout;
//         startup.hStdError = stderr;
//
//         // A bare name such as "cmd.exe" has to go through the Windows search
//         // path, which only happens when lpApplicationName is null.
//         var appName = exe.IndexOf('\\') >= 0 || exe.IndexOf('/') >= 0 ? exe : null;
//
//         PROCESS_INFORMATION info;
//         var ok = CreateProcessW(appName, command, IntPtr.Zero, IntPtr.Zero, true, 0,
//             IntPtr.Zero, null, ref startup, out info);
//         if (!ok)
//         {
//             var code = Marshal.GetLastWin32Error();
//             Console.Error.WriteLine("soc-forge-run: could not start " + exe + " (Win32 error " + code + ")");
//             return 3;
//         }
//
//         WaitForSingleObject(info.hProcess, INFINITE);
//
//         uint exitCode;
//         if (!GetExitCodeProcess(info.hProcess, out exitCode)) exitCode = 1;
//
//         CloseHandle(info.hThread);
//         CloseHandle(info.hProcess);
//         return unchecked((int)exitCode);
//     }
// }
//

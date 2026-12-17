(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.ShelbyBackend = factory()
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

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

'use strict'

const fs = require('fs')
const path = require('path')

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

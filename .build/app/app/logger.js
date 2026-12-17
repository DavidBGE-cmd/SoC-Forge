'use strict'

const fs = require('fs')
const path = require('path')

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

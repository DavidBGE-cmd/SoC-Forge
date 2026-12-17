'use strict'

const fs = require('fs')
const path = require('path')
const { spawn, execFile } = require('child_process')
const { validateAntumbraArgs } = require('../shared/antumbra')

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

#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TOOL = path.join(ROOT, 'Tool')
const RESOURCES = path.join(TOOL, 'resources')
const ELECTRON = path.join(ROOT, 'node_modules', 'electron', 'dist')
const OUTPUT_DIR = path.join(ROOT, 'dist')
const OUTPUT = path.join(OUTPUT_DIR, 'SoC-Forge')

if (process.platform !== 'win32') {
  throw new Error('The portable build target is Windows; run this build on Windows.')
}

const requiredInputs = [
  path.join(RESOURCES, 'app.asar'),
  path.join(RESOURCES, 'bin', 'antumbra.exe'),
  path.join(RESOURCES, 'bin', 'adb.exe'),
  path.join(RESOURCES, 'bin', 'fastboot.exe'),
  path.join(RESOURCES, 'bin', 'soc-forge-run.exe'),
  path.join(RESOURCES, 'drivers', 'Transsion_MTK_Driver_Setup.exe'),
  path.join(RESOURCES, 'drivers', 'PenumbraDrivers.exe'),
  path.join(RESOURCES, 'drivers', 'Transsion_BROM_Drivers.exe'),
]

for (const file of requiredInputs) {
  if (!fs.existsSync(file)) throw new Error(`Required portable app file is missing: ${file}`)
}

if (!fs.existsSync(path.join(ELECTRON, 'electron.exe'))) {
  throw new Error('Electron is not installed. Run npm install before building the portable app.')
}
if (fs.existsSync(OUTPUT)) {
  throw new Error(`Output already exists; it was left untouched: ${OUTPUT}`)
}

fs.mkdirSync(OUTPUT_DIR, { recursive: true })
const stage = fs.mkdtempSync(path.join(OUTPUT_DIR, '.shelby-stage-'))

try {
  fs.cpSync(ELECTRON, stage, { recursive: true })

  const resources = path.join(stage, 'resources')
  fs.mkdirSync(resources, { recursive: true })
  fs.copyFileSync(path.join(RESOURCES, 'app.asar'), path.join(resources, 'app.asar'))
  fs.cpSync(path.join(RESOURCES, 'bin'), path.join(resources, 'bin'), { recursive: true })
  fs.cpSync(path.join(RESOURCES, 'drivers'), path.join(resources, 'drivers'), { recursive: true })

  fs.renameSync(path.join(stage, 'electron.exe'), path.join(stage, 'SoC-Forge.exe'))
  fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(stage, 'README.md'))
  fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(stage, 'LICENSE-SoC-Forge.txt'))
  fs.copyFileSync(path.join(ROOT, 'SoC-Forge.png'), path.join(stage, 'SoC-Forge.png'))
  fs.cpSync(path.join(ROOT, 'Source'), path.join(stage, 'Source'), { recursive: true })

  if (!fs.existsSync(path.join(stage, 'resources', 'app.asar'))) {
    throw new Error('The packaged application archive was not copied.')
  }
  fs.renameSync(stage, OUTPUT)
  console.log(`Portable app created: ${path.join(OUTPUT, 'SoC-Forge.exe')}`)
} catch (error) {
  if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true })
  throw error
}

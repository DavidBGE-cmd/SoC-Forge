#!/usr/bin/env node
/*
 * Minimal asar extractor. The packaged app.asar is the tool's real module tree
 * with every import intact, so this is the authoritative source to work from.
 *
 *   node tools/extract-asar.mjs <app.asar> <outDir>
 */

import fs from 'node:fs'
import path from 'node:path'

const [, , input, outDir] = process.argv
if (!input || !outDir) {
  console.error('usage: node tools/extract-asar.mjs <app.asar> <outDir>')
  process.exit(1)
}

const fd = fs.openSync(input, 'r')
const sizeBuf = Buffer.alloc(8)
fs.readSync(fd, sizeBuf, 0, 8, null)
const headerSize = sizeBuf.readUInt32LE(4)
const headerBuf = Buffer.alloc(headerSize)
fs.readSync(fd, headerBuf, 0, headerSize, 8)
const jsonLength = headerBuf.readUInt32LE(4)
const header = JSON.parse(headerBuf.subarray(8, 8 + jsonLength).toString('utf8'))
const dataStart = 8 + headerSize

let count = 0
let bytes = 0

function walk (node, rel) {
  for (const [name, entry] of Object.entries(node.files || {})) {
    const target = path.join(outDir, rel, name)
    if (entry.files) {
      fs.mkdirSync(target, { recursive: true })
      walk(entry, path.join(rel, name))
      continue
    }
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const size = Number(entry.size || 0)
    const offset = dataStart + Number(entry.offset || 0)
    const buffer = Buffer.alloc(size)
    if (size) fs.readSync(fd, buffer, 0, size, offset)
    fs.writeFileSync(target, buffer)
    count++
    bytes += size
  }
}

fs.rmSync(outDir, { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })
walk(header, '')
fs.closeSync(fd)

console.log(`Extracted ${count} files (${(bytes / 1024 / 1024).toFixed(1)} MB) to ${outDir}`)

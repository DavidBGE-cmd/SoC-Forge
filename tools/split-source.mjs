#!/usr/bin/env node
/*
 * Splits Source/SoC-Forge-Source.js back into its 38 sections and writes each
 * one to .build/split/<original path>, unwrapped from the listing's IIFE shell.
 *
 * The listing itself is never modified. Run: node tools/split-source.mjs
 */

import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = path.join(ROOT, 'Source', 'SoC-Forge-Source.js')
const OUT = path.join(ROOT, '.build', 'split')

const raw = fs.readFileSync(SRC, 'utf8')
const lines = raw.split(/\r?\n/)

const rule = /^\/\/ (={10,}|#{10,})$/
const headerPath = /^\/\/ (\S+\.(?:js|html|css|cs))$/
const appendix = /^\/\/ ## APPENDIX [A-Z] - (\S+)/

/** Locate every section header: a rule, a path line, a description line, a rule. */
const starts = []
for (let i = 0; i < lines.length - 3; i++) {
  if (!rule.test(lines[i])) continue
  const m = headerPath.exec(lines[i + 1]) || appendix.exec(lines[i + 1])
  if (!m) continue
  // appendices are a three-line block (rule / header / rule); modules add a description line
  const bodyAt = rule.test(lines[i + 2]) ? i + 3 : (rule.test(lines[i + 3]) ? i + 4 : -1)
  if (bodyAt === -1) continue
  starts.push({ index: i, bodyAt, file: m[1], desc: lines[i + 2] })
}

if (!starts.length) {
  console.error('No sections found - listing layout changed.')
  process.exit(1)
}

const sections = starts.map((start, i) => {
  const end = i + 1 < starts.length ? starts[i + 1].index : lines.length
  let body = lines.slice(start.index + 4, end)

  // trailing blank lines belong to the next section's spacing
  while (body.length && body[body.length - 1].trim() === '') body.pop()
  while (body.length && body[0].trim() === '') body.shift()

  const first = body.findIndex((l) => l.trim() !== '')
  const isWrapper = first !== -1 && /^;\(function \w+ \(\) \{ \/\/ source: /.test(body[first])
  const isAppendix = /^\s*\/\/ (?:<!doctype|<html|@font-face|using System|\/\* Core)/i.test(body[0] || '')
    || /^\/\/ /.test(body[0] || '') && /\.(html|css|cs)$/.test(start.file)

  let code
  if (isWrapper) {
    const trimmed = body.slice()
    while (trimmed.length && trimmed[trimmed.length - 1].trim() === '') trimmed.pop()
    if (trimmed[trimmed.length - 1].trim() !== '})()') {
      console.warn(`  ! ${start.file}: wrapper does not close with })() - keeping tail`)
    } else {
      trimmed.pop()
    }
    code = trimmed.slice(first + 1).map(stripIndent).join('\n')
  } else if (isAppendix) {
    code = body.map((l) => l.replace(/^\/\/ ?/, '')).join('\n')
  } else {
    code = body.join('\n')
  }

  return { file: start.file, desc: start.desc.replace(/^\S+\s+/, ''), wrapper: isWrapper, code }
})

/** Removes the two-space wrapper indent, leaving real nesting intact. */
function stripIndent (line) {
  return line.replace(/^ {2}/, '')
}

fs.rmSync(OUT, { recursive: true, force: true })
for (const s of sections) {
  const target = path.join(OUT, s.file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, s.code.endsWith('\n') ? s.code : s.code + '\n')
}

fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(
  sections.map((s) => ({ file: s.file, desc: s.desc, lines: s.code.split('\n').length, wrapper: s.wrapper })),
  null,
  2
))

console.log(`Split ${sections.length} sections from ${path.relative(ROOT, SRC)}`)
for (const s of sections) console.log(`  ${String(s.code.split('\n').length).padStart(5)}  ${s.file}`)

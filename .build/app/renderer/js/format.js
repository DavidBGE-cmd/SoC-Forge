'use strict'

/* Small, dependency-free formatting helpers shared by the renderer modules. */

export const $ = (selector, root = document) => root.querySelector(selector)
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector))

export function esc (value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]))
}

export const attr = esc

export function icon (name, className = '') {
  const svg = (window.ICONS && window.ICONS[name]) || ''
  if (!svg) return ''
  return `<span class="icon ${className}">${svg}</span>`
}

export function hydrateIcons (root = document) {
  for (const element of root.querySelectorAll('[data-icon]')) {
    const name = element.getAttribute('data-icon')
    const svg = (window.ICONS && window.ICONS[name]) || ''
    if (svg && element.innerHTML.trim() === '') element.innerHTML = svg
  }
}

export function basename (file) {
  const text = String(file == null ? '' : file)
  const parts = text.split(/[\\/]/)
  return parts[parts.length - 1] || text
}

export function dirname (file) {
  const text = String(file == null ? '' : file).replace(/[\\/]+$/, '')
  const index = Math.max(text.lastIndexOf('\\'), text.lastIndexOf('/'))
  return index <= 0 ? '' : text.slice(0, index)
}

export function joinPath (...parts) {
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

export function pad2 (value) {
  return String(value).padStart(2, '0')
}

export function timeString (date = new Date()) {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

export function fileStamp (date = new Date()) {
  return `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
}

export function formatBytes (value) {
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

export function formatHex (value) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return 'N/A'
  return `0x${Number(value).toString(16).toUpperCase()}`
}

export function formatNumber (value, digits = 0) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 'N/A'
  return number.toLocaleString('en-US', { maximumFractionDigits: digits })
}

export function formatDuration (milliseconds) {
  const value = Number(milliseconds) || 0
  if (value < 1000) return `${value} ms`
  const seconds = value / 1000
  if (seconds < 60) return `${seconds.toFixed(1)} s`
  const minutes = Math.floor(seconds / 60)
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`
}

export function percentFromLine (line) {
  const text = String(line || '')
  const explicit = text.match(/Progress:\s*(\d{1,3}(?:\.\d+)?)\s*%/i)
  if (explicit) return Math.max(0, Math.min(100, Number(explicit[1])))
  const generic = text.match(/(\d{1,3})%/)
  if (generic) return Math.max(0, Math.min(100, Number(generic[1])))
  return null
}

export function truncateMiddle (value, maxLength = 52) {
  const text = String(value || '')
  if (text.length <= maxLength) return text
  const side = Math.floor((maxLength - 1) / 2)
  return `${text.slice(0, side)}…${text.slice(text.length - side)}`
}

export function safeFileName (value, fallback = 'partition') {
  const text = String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
    .replace(/\.+$/, '')
    .trim()
  return text || fallback
}

export function unique (values) {
  return Array.from(new Set((values || []).filter((value) => value != null && value !== '')))
}

export function sleep (milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(milliseconds) || 0)))
}

export function base64ToBytes (base64) {
  const binary = atob(String(base64 || ''))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

export function byteLengthOfBase64 (base64) {
  const text = String(base64 || '')
  if (!text) return 0
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0
  return Math.floor((text.length * 3) / 4) - padding
}

export function escapeRegExp (value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

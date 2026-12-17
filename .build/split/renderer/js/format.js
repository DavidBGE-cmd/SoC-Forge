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

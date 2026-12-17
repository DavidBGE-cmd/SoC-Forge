'use strict'

import { $, esc, icon } from './format.js'

let toastSequence = 0

export function toast (kind, title, message = '', timeout = 4600) {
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

export function confirmDialog ({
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

export function summaryDialog (title, lines, options = {}) {
  return confirmDialog({
    title,
    message: options.message || '',
    details: lines.filter(Boolean).join('\n'),
    confirmText: options.confirmText || 'Continue',
    danger: options.danger !== false,
  })
}

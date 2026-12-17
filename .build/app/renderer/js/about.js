'use strict'

import { toast } from './modal.js'

function text (selector, value) {
  const element = document.querySelector(selector)
  if (element) element.textContent = value == null || value === '' ? 'N/A' : String(value)
}

const CAPABILITIES = [
  'boot info · partition table read (pgpt/gpt)',
  'READFLASH · partition read/backup via backend DA',
  'FORMAT · protected-list enforced partition erase',
  'factory reset + FRP · NV backup/restore/erase',
  'bootloader unlock / relock · active-slot switch',
  'root & unroot boot/vbmeta write · GSI flash',
  'reboot meta (BROM/PL) · ADB tools · fastboot tools',
]

async function openGitHub () {
  try {
    await window.api.openExternal('https://github.com/gopinqth12/Shelby-portable-Tool-AdvancedMTK-Flashing-Recovery-Utility')
  } catch (error) {
    toast('error', 'Link could not be opened', String(error.message || error))
  }
}

async function boot () {
  try {
    const [info, versions, backend] = await Promise.all([
      window.api.info().catch(() => null),
      window.api.tools.versions().catch(() => null),
      window.api.tools.backend().catch(() => null),
    ])

    const version = info?.version || '3.0.1.0'
    text('#aboutVersion', `v${version}`)
    text('#aboutVersionLabel', `v${version}`)

    const backendLine = backend?.present
      ? `backend v${backend.version || 'unknown'} (bundled download agent)`
      : `backend bundled with the app${versions?.adb ? ` · adb ${versions.adb}` : ''}`
    const adbLine = versions?.adb ? `adb ${versions.adb}` : 'adb bundled'
    const fastbootLine = versions?.fastboot ? `fastboot ${versions.fastboot}` : 'fastboot bundled'
    document.querySelector('#aboutCapabilities').textContent =
      CAPABILITIES.join('\n') + `\n\n${backendLine} · ${adbLine} · ${fastbootLine}`
  } catch (error) {
    document.querySelector('#aboutCapabilities').textContent = 'Diagnostics unavailable.'
    console.error(error)
  }

  document.addEventListener('click', async (event) => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    const action = target.closest('[data-about]')?.getAttribute('data-about')
    if (!action) return
    try {
      if (action === 'close') await window.api.about.close()
      if (action === 'help' || action === 'github') await openGitHub()
    } catch (error) {
      toast('error', 'Action failed', String(error.message || error))
    }
  })

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') window.api.about.close().catch(() => {})
  })
}

boot().catch((error) => {
  toast('error', 'About window failed', String(error.message || error))
})

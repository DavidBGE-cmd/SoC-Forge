'use strict'

import { state } from './state.js'
import { toast } from './modal.js'

const RECENT_LIMIT = 8
const FILE_KEYS = ['da', 'auth', 'scatter', 'preloader']

export async function initSettings () {
  try {
    const loaded = await window.api.settings.get()
    state.settings = loaded || {}
  } catch (error) {
    state.settings = {}
    toast('warn', 'Settings could not be loaded', String(error.message || error))
  }
  const settings = state.settings
  state.portId = settings.port || ''
  state.options.readInfo = settings.options ? settings.options.readInfo !== false : true
  state.options.autoReboot = settings.options ? settings.options.autoReboot === true : false
  const connType = settings.options ? String(settings.options.connectionType || 'auto').toLowerCase() : 'auto'
  state.options.connectionType = ['auto', 'preloader', 'brom'].includes(connType) ? connType : 'auto'
  state.gpt.partition = settings.gptPartition || 'pgpt'
  state.output = settings.output || ''
  state.root.mode = settings.rootMode === 'unroot' ? 'unroot' : 'root'
  state.root.slot = ['auto', 'a', 'b'].includes(settings.rootSlot) ? settings.rootSlot : 'auto'
}

export async function saveSettings (patch) {
  try {
    const next = await window.api.settings.set(patch)
    state.settings = next || { ...state.settings, ...patch }
    return state.settings
  } catch (error) {
    toast('error', 'Setting not saved', String(error.message || error))
    return state.settings
  }
}

export function recentFiles (kind) {
  const recent = state.settings.recent || {}
  const list = Array.isArray(recent[kind]) ? recent[kind] : []
  return list.filter((file) => typeof file === 'string' && file)
}

export async function rememberFile (kind, file) {
  if (!FILE_KEYS.includes(kind)) return
  const list = [file, ...recentFiles(kind).filter((item) => item.toLowerCase() !== String(file).toLowerCase())].slice(0, RECENT_LIMIT)
  await saveSettings({
    [kind]: file,
    recent: { ...(state.settings.recent || {}), [kind]: list },
  })
}

export async function forgetFile (kind) {
  if (!FILE_KEYS.includes(kind)) return
  await saveSettings({ [kind]: '' })
}

export async function saveOptions () {
  await saveSettings({
    options: {
      readInfo: state.options.readInfo === true,
      autoReboot: state.options.autoReboot === true,
      connectionType: (state.options.connectionType || 'auto'),
    },
  })
}

export async function saveOutput (directory) {
  state.output = directory || ''
  await saveSettings({ output: state.output })
}

export async function saveGptPartition (name) {
  const value = String(name || '').trim() || 'pgpt'
  state.gpt.partition = value
  await saveSettings({ gptPartition: value })
}

export async function saveRootDefaults () {
  await saveSettings({
    rootMode: state.root.mode,
    rootSlot: state.root.slot,
  })
}

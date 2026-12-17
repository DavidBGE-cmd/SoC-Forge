'use strict'

/* Authoritative renderer state. Views and operations read from this object;
   nothing device-specific is seeded with invented values. */

export const state = {
  ready: false,
  info: null,
  settings: {},
  options: {
    readInfo: true,
    autoReboot: false,
    connectionType: 'auto',
  },
  ports: [],
  probeError: '',
  portId: '',
  portExplicit: false,
  portInfo: null,
  adbDevices: [],
  fastbootDevices: [],
  hint: '',
  connection: 'NOT CONNECTED',
  scan: {
    active: false,
    deadline: 0,
    startedAt: 0,
  },
  indefiniteWait: false,
  verifiedPort: '',
  verifiedAt: 0,
  driversBusy: false,
  operation: null,
  lastOperation: null,
  deviceStale: false,
  device: {
    manufacturer: '',
    brand: '',
    model: '',
    chipset: '',
    platform: '',
    hardware: '',
    android: '',
    build: '',
    securityPatch: '',
    bootloader: '',
    slot: '',
    storage: '',
    storageBytes: 0,
    storageCapacity: '',
    partitionCount: 0,
    dataBytes: 0,
    serial: '',
    cid: '',
  },
  android: null,
  fastboot: null,
  fastbootInfo: null,
  adbTools: {
    packages: [],
    packagesAt: 0,
    selectedPackage: '',
    remotePath: '/sdcard/Download/',
    pullRemote: '/sdcard/Download/',
    pullFolder: '',
    pushFile: '',
    logLines: 2000,
    busy: false,
    action: '',
    lastMessage: '',
  },
  scatter: null,
  scatterError: '',
  gpt: {
    entries: [],
    meta: null,
    path: '',
    source: '',
    partition: 'pgpt',
    loading: false,
    error: '',
    readAt: 0,
  },
  tab: 'mtk',
  subtab: 'flashtool',
  selection: new Set(),
  flashPick: new Set(),
  filter: '',
  output: '',
  outputResults: [],
  root: {
    mode: 'root',
    slot: 'auto',
    boot: '',
    bootStat: null,
    bootValidation: null,
    vbmeta: '',
    vbmetaStat: null,
    vbmetaValidation: null,
    detectedSlot: '',
  },
  gsi: {
    method: 'normal',
    image: '',
    imageStat: null,
    imageValidation: null,
    boot: '',
    bootStat: null,
    bootValidation: null,
    vbmeta: '',
    vbmetaStat: null,
    vbmetaValidation: null,
  },
  flash: { mode: 'download' },
  progress: {
    label: 'Ready',
    percent: null,
    mode: 'idle',
  },
  busy: false,
  activeJob: null,
  logs: [],
}

export const TAB_LABELS = {
  mtk: 'MEDIATEK',
  flashtool: 'Flashtool',
  ubl: 'Main Unlock',
  root: 'Root & Unroot',
  meta: 'Meta Mode',
  adb: 'ADB Tools',
  fastboot: 'Fastboot Tools',
  gsi: 'GSI Flash',
}

export const DEVICE_FIELDS = [
  ['connection', 'Connection'],
  ['manufacturer', 'Manufacturer'],
  ['brand', 'Brand'],
  ['model', 'Model'],
  ['chipset', 'Chipset'],
  ['platform', 'Platform'],
  ['hardware', 'Hardware'],
  ['android', 'Android'],
  ['build', 'Build'],
  ['securityPatch', 'Security patch'],
  ['bootloader', 'Bootloader'],
  ['slot', 'Active slot'],
  ['storage', 'Storage'],
  ['storageCapacity', 'Capacity'],
  ['da', 'DA'],
  ['daStatus', 'DA status'],
  ['flashMode', 'Flash mode'],
  ['port', 'Port'],
  ['partitions', 'Partitions'],
  ['serial', 'Serial'],
]

/* The page the workspace actually renders: MediaTek sub-tab when the
   MEDIATEK group is active, otherwise the top-level page itself. */
export function effectiveTab () {
  return state.tab === 'mtk' ? state.subtab : state.tab
}

export function selectionNames () {  return Array.from(state.selection)
}

export function clearSelection () {
  state.selection.clear()
}

export function selectedCount () {
  return state.selection.size
}

export function isSelectionProtected () {
  if (!window.ShelbyValidation) return []
  return selectionNames().filter((name) => window.ShelbyValidation.isProtectedPartition(name).protected)
}

function subscribe (channel, callback) {
  const handler = (_event, payload) => callback(payload)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app:info'),
  admin: () => ipcRenderer.invoke('app:admin'),

  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (patch) => ipcRenderer.invoke('settings:set', patch),
  },

  openFile: (options) => ipcRenderer.invoke('dialog:open', options),
  openDir: (options) => ipcRenderer.invoke('dialog:open', { ...(options || {}), directory: true }),
  saveFile: (options) => ipcRenderer.invoke('dialog:save', options),

  readText: (file) => ipcRenderer.invoke('fs:readText', file),
  readBase64: (file) => ipcRenderer.invoke('fs:readBase64', file),
  readHead: (file, length) => ipcRenderer.invoke('fs:readHead', file, length),
  hashFile: (file, limit) => ipcRenderer.invoke('fs:hashFile', file, limit),
  ensureDir: (directory) => ipcRenderer.invoke('fs:ensureDir', directory),
  writeText: (file, text) => ipcRenderer.invoke('fs:writeText', file, text),
  writeBase64: (file, base64) => ipcRenderer.invoke('fs:writeBase64', file, base64),
  remove: (file) => ipcRenderer.invoke('fs:remove', file),
  exists: (file) => ipcRenderer.invoke('fs:exists', file),
  stat: (file) => ipcRenderer.invoke('fs:stat', file),
  readDir: (directory) => ipcRenderer.invoke('fs:readDir', directory),
  openPath: (target) => ipcRenderer.invoke('fs:openPath', target),
  showItem: (target) => ipcRenderer.invoke('fs:showItem', target),

  probe: {
    ports: (force) => ipcRenderer.invoke('probe:ports', Boolean(force)),
    all: (force) => ipcRenderer.invoke('probe:all', Boolean(force)),
  },

  drivers: {
    status: () => ipcRenderer.invoke('drivers:status'),
    install: () => ipcRenderer.invoke('drivers:install'),
  },

  device: {
    androidInfo: () => ipcRenderer.invoke('device:androidInfo'),
    fastbootInfo: () => ipcRenderer.invoke('device:fastbootInfo'),
  },

  adb: {
    packages: () => ipcRenderer.invoke('adb:packages'),
    install: (file) => ipcRenderer.invoke('adb:install', file),
    uninstall: (packageName) => ipcRenderer.invoke('adb:uninstall', packageName),
    reboot: (target) => ipcRenderer.invoke('adb:reboot', target),
    logcat: (lines) => ipcRenderer.invoke('adb:logcat', lines),
    push: (localFile, remotePath) => ipcRenderer.invoke('adb:push', localFile, remotePath),
    pull: (remotePath, localDirectory) => ipcRenderer.invoke('adb:pull', remotePath, localDirectory),
  },

  fastboot: {
    reboot: (target) => ipcRenderer.invoke('fastboot:reboot', target),
  },

  scatter: {
    parse: (file) => ipcRenderer.invoke('scatter:parse', file),
    build: (payload) => ipcRenderer.invoke('scatter:build', payload),
  },

  run: {
    start: (job) => ipcRenderer.invoke('run:start', job),
    cancel: () => ipcRenderer.invoke('run:cancel'),
    active: () => ipcRenderer.invoke('run:active'),
    onLog: (callback) => subscribe('run:log', callback),
    onExit: (callback) => subscribe('run:exit', callback),
  },

  logs: {
    info: () => ipcRenderer.invoke('logs:info'),
    read: (name) => ipcRenderer.invoke('logs:read', name),
    openDir: () => ipcRenderer.invoke('logs:openDir'),
    append: (lines) => ipcRenderer.send('logs:append', lines),
  },

  tools: {
    installDrivers: () => ipcRenderer.invoke('tools:installDrivers'),
    versions: () => ipcRenderer.invoke('tools:versions'),
    backend: () => ipcRenderer.invoke('tools:backend'),
  },

  about: {
    open: () => ipcRenderer.invoke('about:open'),
    close: () => ipcRenderer.invoke('about:close'),
  },

  restartAdmin: () => ipcRenderer.invoke('app:restartAdmin'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  openBin: () => ipcRenderer.invoke('app:openBin'),

  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('win:toggleMaximize'),
    close: () => ipcRenderer.invoke('win:close'),
    isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
    onState: (callback) => subscribe('win:state', callback),
  },
})
})()


// ############################################################################
// ## Interface core
// ############################################################################

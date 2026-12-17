let clockTimer = null
let pollTimer = null

function updateClock () {
  const clock = $('#statusClock')
  if (clock) clock.textContent = timeString()
}

function startClock () {
  updateClock()
  if (clockTimer) clearInterval(clockTimer)
  clockTimer = setInterval(updateClock, 1000)
}

function startPolling () {
  if (pollTimer) clearInterval(pollTimer)
  if (state.settings.pollPorts === false) return
  pollTimer = setInterval(() => {
    pollPorts().catch((error) => logWarn(`${error.message || error}`))
  }, 4000)
}

/* The scatter is the firmware table, so it must be loaded before the first
   press instead of being picked by hand every session. The persisted path is
   tried first, then the recent list — clearing the field only clears it for the
   current session, and the last firmware comes back on the next start as long
   as the file is still on disk. */
async function restoreScatter () {
  const candidates = []
  const push = (file) => {
    if (typeof file !== 'string' || !file) return
    if (candidates.some((item) => item.toLowerCase() === file.toLowerCase())) return
    candidates.push(file)
  }
  push(state.settings?.scatter)
  const recent = Array.isArray(state.settings?.recent?.scatter) ? state.settings.recent.scatter : []
  for (const file of recent) push(file)
  if (!candidates.length) return

  let missing = ''
  for (const file of candidates) {
    let exists = false
    try {
      exists = await window.api.exists(file)
    } catch {
      exists = false
    }
    if (!exists) {
      if (!missing) missing = file
      continue
    }
    const ok = await loadScatter(file, { silent: true })
    if (!ok) {
      logWarn(`The last scatter could not be parsed and was not restored: ${file}`)
      return
    }
    await rememberFile('scatter', file)
    logInfo(`Restored the last scatter: ${file}`)
    return
  }
  if (missing) logWarn(`The last scatter is no longer present: ${missing}`)
}

async function initialScan () {
  try {
    const data = await window.api.probe.all(true)
    applyProbe(data, { silent: false })
    if (!data.adb?.length && !data.fastboot?.length) {
      logInfo('No ADB or fastboot device detected. Connect a MediaTek device in BROM or preloader mode.')
    }
  } catch (error) {
    logWarn(`Initial scan failed: ${error.message || error}`)
    state.probeError = String(error.message || error)
    bus.renderStatus()
  }
}

function attachWindowState () {
  if (!window.api?.win?.onState) return
  window.api.win.onState((payload) => {
    const maxButton = document.querySelector('[data-act="win-max"]')
    if (!maxButton) return
    const maximized = payload && payload.maximized === true
    maxButton.title = maximized ? 'Restore' : 'Maximize'
    maxButton.setAttribute('aria-label', maximized ? 'Restore' : 'Maximize')
  })
  window.api.win.isMaximized().then((maximized) => {
    const maxButton = document.querySelector('[data-act="win-max"]')
    if (!maxButton) return
    maxButton.title = maximized ? 'Restore' : 'Maximize'
    maxButton.setAttribute('aria-label', maximized ? 'Restore' : 'Maximize')
  }).catch(() => {})
}

function attachGlobalErrors () {
  window.addEventListener('error', (event) => {
    if (event && event.message) logError(`${event.message}`)
  })
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event?.reason
    logError(`${reason && reason.message ? reason.message : String(reason || 'Unhandled promise rejection')}`)
  })
}

async function boot () {
  state.autoScroll = true
  state.ready = false

  hydrateIcons()
  initLog()
  initJobs()
  attachViews()
  attachActions()
  attachGlobalErrors()

  setStopEnabled(false)
  setProgress('Ready', null, 'idle')

  try {
    await initSettings()
  } catch (error) {
    logError(`Settings could not be loaded: ${error.message || error}`)
  }

  try {
    state.info = await window.api.info()
    if (state.info?.version) {
      state.version = state.info.version
      document.title = `Shelby Recovery Tool v${state.info.version}`
    }
  } catch (error) {
    logError(`Application information is unavailable: ${error.message || error}`)
    state.info = { tmp: '', userDir: '', version: '' }
  }

  window.__shelby = { state, render: () => bus.render(), version: state.info?.version || '' }
  bus.render()

  try {
    await restoreScatter()
  } catch (error) {
    logWarn(`${error.message || error}`)
  }

  bus.render()
  startClock()
  attachWindowState()

  const scan = initialScan()
  await Promise.race([scan, sleep(6000)])

  startPolling()
  window.__shelbyReady = true
  state.ready = true
  logInfo('Interface ready. Device data is only shown after a real backend query.')

  refreshAndroidInfo({ silent: true })
    .then(() => bus.render())
    .catch((error) => logWarn(`${error.message || error}`))
}

boot().catch((error) => {
  setProgress('Startup failed', null, 'failed')
  logError(`Startup failed: ${error.message || error}`)
  state.ready = false
  window.__shelbyReady = true
  window.__shelby = { state, error: String(error.message || error) }
})
})()


// ############################################################################
// ## APPENDIX A - renderer/index.html (main window markup)
// ############################################################################
// <!doctype html>
// <html lang="en">
// <head>
//   <meta charset="utf-8" />
//   <meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'none'" />
//   <meta name="viewport" content="width=device-width, initial-scale=1" />
//   <title>Shelby Recovery Tool v3.0.1.0</title>
//   <link rel="stylesheet" href="styles.css" />
// </head>
// <body>
//   <div id="app">
//     <header id="titlebar" class="titlebar">
//       <div class="brand-block">
//         <div class="brand-name">SHELBY <span>RECOVERY TOOL</span></div>
//         <div class="brand-subtitle">MEDIATEK SERVICE TOOL</div>
//       </div>
//       <div class="brand-version">v3.0.1.0</div>
//       <div class="titlebar-spacer"></div>
//       <button class="about-button driver-button" type="button" data-act="install-drivers" title="Install the bundled MediaTek USB drivers: the SP driver (VCOM + ADB), the Penumbra WinUSB pack antumbra flashes through, then the BROM port package. Windows asks for administrator approval once.">
//         <span class="icon" data-icon="usb"></span>
//         <span>Drivers</span>
//       </button>
//       <button class="about-button" type="button" data-act="about-open" title="About Shelby Recovery Tool">
//         <span class="icon" data-icon="info"></span>
//         <span>About</span>
//       </button>
//       <div class="window-controls">
//         <button class="window-button" type="button" data-act="win-min" title="Minimize" aria-label="Minimize"><span class="icon" data-icon="minimize"></span></button>
//         <button class="window-button" type="button" data-act="win-max" title="Maximize" aria-label="Maximize"><span class="icon" data-icon="maximize"></span></button>
//         <button class="window-button window-close" type="button" data-act="win-close" title="Close" aria-label="Close"><span class="icon" data-icon="close"></span></button>
//       </div>
//     </header>
//
//     <main class="workspace">
//       <section class="panel left-panel" aria-label="Device information and operation log">
//         <div class="panel-head left-head">
//           <span class="panel-icon" data-icon="cpu"></span>
//           <h1>Device Information</h1>
//           <button id="deviceDetailsToggle" class="details-toggle" type="button" data-act="toggle-device-details" aria-expanded="false" title="Show every device field">All details</button>
//           <span id="connectionChip" class="connection-chip state-idle">NOT CONNECTED</span>
//         </div>
//
//         <div id="deviceGrid" class="device-grid"></div>
//
//         <div class="log-toolbar">
//           <span class="log-title"><span class="panel-icon" data-icon="terminal"></span>LOG</span>
//           <span id="logMeta" class="log-meta">0 lines · auto-scroll</span>
//           <button class="log-button" type="button" data-act="log-copy" title="Copy the full execution log to the clipboard">Copy</button>
//           <button class="log-button" type="button" data-act="log-save" title="Save the full execution log as a text file">Save</button>
//           <button class="log-button" type="button" data-act="log-clear" title="Clear the execution log">Clear</button>
//         </div>
//
//         <div class="terminal-shell">
//           <div id="terminal" class="terminal" role="log" aria-live="polite"></div>
//         </div>
//
//         <div class="progress-block">
//           <div class="progress-head">
//             <span id="progressLabel">Ready</span>
//             <span id="progressPercent" class="progress-percent">—</span>
//           </div>
//           <div class="progress-row">
//             <div class="progress-track" role="progressbar" aria-label="Operation progress" aria-valuemin="0" aria-valuemax="100">
//               <div id="progressBar" class="progress-bar"></div>
//             </div>
//             <button id="stopButton" class="stop-button" type="button" data-act="stop" disabled title="Stop the running operation">STOP</button>
//           </div>
//         </div>
//       </section>
//
//       <section class="right-panel" aria-label="Device servicing workspace">
//         <div class="config-row">
//           <section class="panel connection-panel" aria-label="Connection and Download Agent files">
//             <div class="panel-head compact-head">
//               <span class="panel-icon" data-icon="usb"></span>
//               <h2>Connection</h2>
//               <span id="portState" class="mini-state">IDLE</span>
//             </div>
//             <div class="form-row">
//               <label for="portSelect">Port :</label>
//               <div class="select-wrap">
//                 <select id="portSelect" aria-label="COM or USB port"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="refresh-ports" title="Scan COM ports and verify the DA connection" aria-label="Scan ports and verify connection"><span class="icon" data-icon="refresh"></span></button>
//             </div>
//             <div class="form-row">
//               <label for="daSelect">DA :</label>
//               <div class="select-wrap">
//                 <select id="daSelect" aria-label="Download Agent"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="browse-da" title="Select a custom Download Agent" aria-label="Browse DA"><span class="icon" data-icon="folder"></span></button>
//               <button class="icon-button" type="button" data-act="clear-da" title="Use the backend default Download Agent" aria-label="Clear DA"><span class="icon" data-icon="x"></span></button>
//             </div>
//             <div class="form-row">
//               <label for="authSelect">Auth :</label>
//               <div class="select-wrap">
//                 <select id="authSelect" aria-label="Optional authentication file"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="browse-auth" title="Select an optional .auth file" aria-label="Browse auth"><span class="icon" data-icon="folder"></span></button>
//               <button class="icon-button" type="button" data-act="clear-auth" title="Clear auth file" aria-label="Clear auth"><span class="icon" data-icon="x"></span></button>
//             </div>
//           </section>
//
//           <section class="panel files-panel" aria-label="MediaTek scatter file">
//             <div class="panel-head compact-head">
//               <span class="panel-icon" data-icon="layers"></span>
//               <h2>Scatter &amp; Preloader</h2>
//               <span id="scatterState" class="mini-state">NONE</span>
//             </div>
//             <div class="form-row primary-row">
//               <label for="scatterSelect">Scatter :</label>
//               <div class="select-wrap">
//                 <select id="scatterSelect" aria-label="MediaTek scatter file"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="browse-scatter" title="Select a MediaTek scatter .txt or compatible .xml file" aria-label="Browse scatter"><span class="icon" data-icon="folder"></span></button>
//               <button class="icon-button" type="button" data-act="clear-scatter" title="Clear scatter" aria-label="Clear scatter"><span class="icon" data-icon="x"></span></button>
//             </div>
//             <div class="form-row">
//               <label for="preloaderSelect">Preloader :</label>
//               <div class="select-wrap">
//                 <select id="preloaderSelect" aria-label="Optional preloader for the BROM handshake"></select>
//               </div>
//               <button class="icon-button" type="button" data-act="browse-preloader" title="Select an optional preloader for the BROM handshake" aria-label="Browse preloader"><span class="icon" data-icon="folder"></span></button>
//               <button class="icon-button" type="button" data-act="clear-preloader" title="Clear preloader" aria-label="Clear preloader"><span class="icon" data-icon="x"></span></button>
//             </div>
//             <div class="form-row">
//               <span class="row-label">Flash :</span>
//               <div class="method-inline fair-modes" id="flashMethods" role="group" aria-label="Flash method">
//                 <button class="mode-button" type="button" data-act="flash-mode" data-mode="download" title="Flash every valid firmware image once. Preloader and userdata stay excluded.">Download only</button>
//                 <button class="mode-button" type="button" data-act="flash-mode" data-mode="upgrade" title="Whole-firmware upgrade (TMT Pro style): preloader, userdata and every valid image write from the scatter.">Firmware upgrade</button>
//                 <button class="mode-button" type="button" data-act="flash-mode" data-mode="format" title="Whole firmware including preloader, then erase userdata (and cache when present) through the backend DA.">Format + Download</button>
//               </div>
//             </div>
//           </section>
//         </div>
//
//         <section id="optionsPanel" class="panel options-panel" aria-label="Options">
//           <div class="options-title">
//             <span class="panel-icon" data-icon="settings"></span>
//             <span>Options</span>
//           </div>
//           <label class="option" title="Read storage, slot and Android properties after the connection is verified.">
//             <input type="checkbox" data-option="readInfo" checked />
//             <span class="checkbox-box" aria-hidden="true"></span>
//             <span class="option-label">Read Info</span>
//           </label>
//           <label class="option" title="Reboot after a successful write, flash or GSI operation when the device supports it.">
//             <input type="checkbox" data-option="autoReboot" />
//             <span class="checkbox-box" aria-hidden="true"></span>
//             <span class="option-label">Auto Reboot</span>
//           </label>
//           <div class="option conn-option" title="How the app hands the device to the backend. Auto: the handshake decides, the optional preloader file is used when one is selected. Preloader: the handshake requires a preloader file. BROM: the handshake runs against the bootrom and any preloader selection is ignored.">
//             <span class="option-label">Connection :</span>
//             <div class="mini-modes" id="connTypes" role="group" aria-label="Connection type">
//               <button class="mini-mode" type="button" data-act="conn-type" data-conn="auto" title="Auto: plain handshake, no preloader file. The preloader file is only used by a scatter flash. Use this for a phone sitting in BROM or preloader mode.">Auto</button>
//               <button class="mini-mode" type="button" data-act="conn-type" data-conn="preloader" title="Preloader: the DA handshake is pinned to the preloader file, and one must be selected.">Preloader</button>
//               <button class="mini-mode" type="button" data-act="conn-type" data-conn="brom" title="BROM: bootrom handshake without the preloader file. The file stays selected so a scatter flash can still use it.">BROM</button>
//             </div>
//           </div>
//         </section>
//
//         <nav class="tabs main-tabs" role="tablist" aria-label="Technique">
//           <button class="tab active" type="button" role="tab" aria-selected="true" data-tab="mtk">MEDIATEK</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-tab="adb">ADB</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-tab="fastboot">FASTBOOT</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-tab="gsi">GSI FLASH</button>
//         </nav>
//
//         <nav class="tabs sub-tabs" id="subTabs" role="tablist" aria-label="MediaTek options">
//           <button class="tab active" type="button" role="tab" aria-selected="true" data-subtab="flashtool">Flashtool</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-subtab="ubl">Main Unlock</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-subtab="root">Root &amp; Unroot</button>
//           <button class="tab" type="button" role="tab" aria-selected="false" data-subtab="meta">Meta Mode</button>
//         </nav>
//
//         <section class="panel operations-panel" aria-label="Operation workspace">
//           <div id="operationBar" class="operation-bar"></div>
//           <div id="tabNotice" class="tab-notice" hidden></div>
//           <div id="tableWrap" class="table-wrap"></div>
//         </section>
//
//         <div class="actions" role="group" aria-label="Partition and firmware actions">
//           <button class="action-button" type="button" data-act="read" title="READFLASH — back up selected partitions"><span class="icon" data-icon="file"></span><span>READFLASH</span></button>
//           <button class="action-button" type="button" data-act="erase" title="FORMAT — erase selected partitions"><span class="icon" data-icon="trash"></span><span>FORMAT</span></button>
//           <button class="action-button" type="button" data-act="write" title="AUTHBYPASS — write an image to a validated partition"><span class="icon" data-icon="pen"></span><span>AUTHBYPASS</span></button>
//           <button class="action-button" type="button" data-act="reboot-da" title="REBOOT — reboot the connected MediaTek device"><span class="icon" data-icon="refresh"></span><span>REBOOT</span></button>
//           <button class="action-button" type="button" data-act="boot-info" title="READSLOTS — read the GPT, storage layout and active slot from the device"><span class="icon" data-icon="database"></span><span>READSLOTS</span></button>
//           <button class="action-button primary" type="button" data-act="flash" title="Run the current flash operation"><span class="icon" data-icon="flame"></span><span>FLASH</span></button>
//         </div>
//       </section>
//     </main>
//
//     <footer class="statusbar">
//       <div class="status-left">
//         <span id="statusDot" class="status-dot state-idle"></span>
//         <span id="statusText">Not connected</span>
//         <span class="status-separator"></span>
//         <span id="statusHint">Select a DA and scatter, then scan for a MediaTek port.</span>
//       </div>
//       <div class="status-right">
//         <span class="status-chip">MTK</span>
//         <span id="statusStorage" class="status-chip">—</span>
//         <span id="statusParts" class="status-chip">0 partitions</span>
//         <span id="statusPort" class="status-chip">COM —</span>
//         <span id="statusClock" class="status-chip mono">00:00:00</span>
//       </div>
//     </footer>
//   </div>
//
//   <div id="toastRoot" class="toast-root" aria-live="polite"></div>
//   <div id="modalRoot" class="modal-root"></div>
//
//   <section id="aboutOverlay" class="about-overlay" hidden role="dialog" aria-modal="true" aria-label="About Shelby Recovery Tool">
//     <div class="about-card">
//       <header class="about-head">
//         <div class="about-brand">SHELBY <span>RECOVERY TOOL</span></div>
//         <div class="about-sub">MEDIATEK SERVICE TOOL · v3.0.1.0 MEDIATEK EDITION</div>
//       </header>
//       <p class="about-copy">A focused MediaTek servicing suite: scatter-driven firmware flashing (whole-firmware upgrade, download-only, format + download), partition read-back and erase, bootloader and active-slot work, root and unroot flows, GSI install, META reboot, full ADB and fastboot toolsets. Every destructive action is confirmed by name, and the log shows the exact result of every step.</p>
//       <div class="about-grid">
//         <div class="about-cell"><span>Flash backend</span><b>Bundled DA flash engine — flash · erase · scatter · slot switch</b></div>
//         <div class="about-cell"><span>Companion tools</span><b>ADB + fastboot bundled — fully local operation</b></div>
//         <div class="about-cell"><span>Privacy</span><b>No account · no telemetry · no remote service</b></div>
//         <div class="about-cell"><span>License</span><b>Unlicensed private build — valid for personal workshop use</b></div>
//       </div>
//       <div class="about-dev">
//         <span class="about-dev-label">DEVELOPER</span>
//         <p><b>SHELBY</b> is designed and developed by <b>gopinqth12</b> — one builder, one workshop, one pair of hands across the whole stack: the flash-engine contract, the validation layer, the wait engine and this interface are all kept consistent by the same author. Built for tinkerers who take devices apart for the joy of putting them right again. Feedback and bug reports keep it alive — the GitHub page below is the developer's direct line.</p>
//       </div>
//       <div class="about-actions">
//         <button class="about-help" type="button" data-act="about-github" title="Open the developer GitHub page in your browser">
//           Developer GitHub — https://github.com/gopinqth12
//         </button>
//         <button class="about-close" type="button" data-act="about-close" title="Close the About page">CLOSE</button>
//       </div>
//     </div>
//   </section>
//
//   <script src="../shared/gpt.js"></script>
//   <script src="../shared/validation.js"></script>
//   <script src="../shared/connection.js"></script>
//   <script src="../shared/antumbra.js"></script>
//   <script src="icons.js"></script>
//   <script type="module" src="js/main.js"></script>
// </body>
// </html>
//


// ############################################################################
// ## APPENDIX B - renderer/about.html (about window markup)
// ############################################################################
// <!doctype html>
// <html lang="en">
// <head>
//   <meta charset="utf-8" />
//   <meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'none'" />
//   <meta name="viewport" content="width=device-width, initial-scale=1" />
//   <title>About Shelby Recovery Tool</title>
//   <link rel="stylesheet" href="styles.css" />
// </head>
// <body>
//   <div class="about-page about-log">
//     <header class="about-titlebar">
//       <div class="brand-name tmt-cyan">SHELBY <span>RECOVERY TOOL</span></div>
//       <button class="window-button about-close" type="button" data-about="close" title="Close" aria-label="Close About window">
//         <span class="icon" data-icon="close"></span>
//       </button>
//     </header>
//
//     <div class="about-body about-log">
//       <section class="about-hero">
//         <h1>ABOUT</h1>
//         <p>MediaTek Service Tool · <span class="mono" id="aboutVersionLabel">v3.0.1.0</span></p>
//       </section>
//
//       <dl class="about-meta">
//         <dt class="tmt-cyan">✦ Summary</dt>
//         <dd class="about-log-text">Shelby Recovery Tool is a local MediaTek servicing utility built around a
//           bundled command backend. Flashtool reads, partition backups and image writes execute through the
//           backend download agent; bootloader, slot and wipe actions go through ADB and fastboot. Nothing is
//           granted silently — every command is validated against an internal allow-list before it runs, and the
//           log panel shows exactly what was sent.</dd>
//       </dl>
//
//       <dl class="about-meta">
//         <dt class="tmt-cyan">⚙ Key Capabilities</dt>
//         <dd class="about-log-text mono" id="aboutCapabilities">loading…</dd>
//       </dl>
//
//       <dl class="about-meta">
//         <dt class="tmt-cyan">📋 Terms</dt>
//         <dd class="about-log-text">This is a device-servicing tool. Format, erase, NV restore, factory reset and
//           bootloader operations are destructive and cannot be undone — use images that match the exact model and
//           keep a backup of every partition before working on a device. The tool never contacts a remote service,
//           stores no credentials and sends no telemetry. Unlocking or relocking a bootloader requires the on-device
//           confirmation; the tool only submits the request.</dd>
//       </dl>
//
//       <dl class="about-meta about-dev">
//         <dt class="tmt-cyan">✦ Developer</dt>
//         <dd class="about-log-text">SHELBY is designed and developed by <b class="tmt-cyan">gopinqth12</b> — one
//           builder, one workshop, one pair of hands across the whole stack. The flash-engine contract, the
//           validation layer, the wait engine and this interface are all kept consistent by the same author, for
//           tinkerers who take devices apart for the joy of putting them right again. Feedback and bug reports
//           keep it alive: the GitHub page in the footer is the developer's direct line.</dd>
//       </dl>
//     </div>
//
//     <footer class="about-footerbar">
//       <span class="about-footcell mono">Build <span id="aboutVersion">v3.0.1.0</span></span>
//       <span class="about-footcell">Developed by gopinqth12 · Shelby Recovery Tools</span>
//       <a class="about-footcell about-footlink" href="https://github.com/gopinqth12" data-about="github" title="Open the project page in your browser">https://github.com/gopinqth12</a>
//       <button class="about-footcell about-help" type="button" data-about="help">Help</button>
//     </footer>
//   </div>
//
//   <script src="icons.js"></script>
//   <script type="module" src="js/about.js"></script>
// </body>
// </html>
//


// ############################################################################
// ## APPENDIX C - renderer/styles.css (every style rule)
// ############################################################################
// @font-face {
//   font-family: "Bodoni Moda";
//   src: url("../assets/fonts/BodoniModa.ttf") format("truetype");
//   font-weight: 400 700;
//   font-display: swap;
// }
//
// :root {
//   --bg: #040404;
//   --panel: #090909;
//   --panel-soft: #0c0c0c;
//   --field: #0b0b0b;
//   --line: #262626;
//   --line-soft: #1b1b1b;
//   --text: #f2f2f2;
//   --muted: #a0a0a0;
//   --dim: #737373;
//   --cyan: #22d3ee;
//   --green: #4ade80;
//   --amber: #fbbf24;
//   --red: #f87171;
//   --blue: #60a5fa;
//   --font-ui: "Segoe UI", "Inter", "Helvetica Neue", Arial, sans-serif;
//   --font-brand: "Bodoni Moda", Georgia, serif;
//   --font-mono: "Cascadia Mono", "Consolas", "Courier New", monospace;
//   --radius: 6px;
// }
//
// * {
//   box-sizing: border-box;
// }
//
// html,
// body {
//   width: 100%;
//   height: 100%;
//   margin: 0;
//   padding: 0;
//   overflow: hidden;
//   background: var(--bg);
//   color: var(--text);
//   font-family: var(--font-ui);
//   font-size: 12px;
//   line-height: 1.35;
//   -webkit-font-smoothing: antialiased;
// }
//
// button,
// input,
// select {
//   font: inherit;
//   color: inherit;
// }
//
// button {
//   cursor: pointer;
// }
//
// button:disabled {
//   cursor: not-allowed;
// }
//
// .icon {
//   display: inline-flex;
//   width: 16px;
//   height: 16px;
//   flex: 0 0 16px;
//   align-items: center;
//   justify-content: center;
// }
//
// .icon-svg {
//   width: 100%;
//   height: 100%;
//   display: block;
// }
//
// #app {
//   width: 100%;
//   height: 100%;
//   display: grid;
//   grid-template-rows: 56px minmax(0, 1fr) 24px;
//   background:
//     radial-gradient(1200px 600px at 35% -20%, rgba(30, 41, 59, 0.12), transparent 70%),
//     var(--bg);
// }
//
// /* ------------------------------------------------------------------ */
// /* title bar                                                           */
// /* ------------------------------------------------------------------ */
//
// .titlebar {
//   display: flex;
//   align-items: center;
//   gap: 12px;
//   padding: 0 10px 0 18px;
//   border-bottom: 1px solid var(--line-soft);
//   background: linear-gradient(180deg, #080808 0%, #050505 100%);
//   -webkit-app-region: drag;
//   user-select: none;
// }
//
// .brand-block {
//   min-width: 0;
//   display: flex;
//   flex-direction: column;
//   justify-content: center;
//   line-height: 1;
// }
//
// .brand-name {
//   font-family: var(--font-brand);
//   font-size: 18px;
//   font-weight: 600;
//   letter-spacing: 1px;
//   line-height: 1.35;
//   white-space: nowrap;
//   color: #f7f7f7;
// }
//
// .brand-name span {
//   font-weight: 400;
// }
//
// .brand-subtitle {
//   margin-top: 2px;
//   font-size: 7.5px;
//   letter-spacing: 3.2px;
//   color: #bdbdbd;
//   white-space: nowrap;
// }
//
// .brand-version {
//   align-self: center;
//   padding: 3px 7px;
//   border: 1px solid #3a3a3a;
//   border-radius: 4px;
//   background: #0a0a0a;
//   color: #dddddd;
//   font-size: 10.5px;
//   letter-spacing: 0.3px;
// }
//
// .titlebar-spacer {
//   flex: 1 1 auto;
//   min-width: 8px;
// }
//
// .about-button {
//   -webkit-app-region: no-drag;
//   display: inline-flex;
//   align-items: center;
//   gap: 7px;
//   height: 30px;
//   padding: 0 12px;
//   border: 1px solid #3a3a3a;
//   border-radius: 4px;
//   background: #090909;
//   color: #ededed;
//   font-size: 12.5px;
//   white-space: nowrap;
// }
//
// .about-button:hover {
//   border-color: #666666;
//   background: #101010;
// }
//
// .about-button .icon {
//   color: #cfcfcf;
// }
//
// .window-controls {
//   -webkit-app-region: no-drag;
//   display: flex;
//   align-items: stretch;
//   height: 30px;
//   margin-left: 2px;
// }
//
// .window-button {
//   display: inline-flex;
//   align-items: center;
//   justify-content: center;
//   width: 36px;
//   height: 30px;
//   border: 0;
//   border-radius: 3px;
//   background: transparent;
//   color: #c9c9c9;
// }
//
// .window-button:hover {
//   background: #1b1b1b;
//   color: #ffffff;
// }
//
// .window-close:hover {
//   background: #7f1d1d;
// }
//
// .window-button .icon {
//   width: 14px;
//   height: 14px;
//   flex-basis: 14px;
// }
//
// /* ------------------------------------------------------------------ */
// /* layout                                                              */
// /* ------------------------------------------------------------------ */
//
// .workspace {
//   min-height: 0;
//   display: grid;
//   grid-template-columns: minmax(0, 37.4%) minmax(0, 62.6%);
//   gap: 5px;
//   padding: 5px 7px;
// }
//
// .panel {
//   min-width: 0;
//   min-height: 0;
//   border: 1px solid var(--line);
//   border-radius: var(--radius);
//   background: linear-gradient(180deg, #0a0a0a 0%, #080808 100%);
// }
//
// .left-panel {
//   display: grid;
//   grid-template-rows: auto auto auto minmax(0, 1fr) auto;
//   gap: 6px;
//   padding: 7px;
// }
//
// .right-panel {
//   min-height: 0;
//   display: grid;
//   grid-template-rows: auto 28px 28px 24px minmax(0, 1fr) 28px;
//   gap: 5px;
// }
//
// /* Every right-panel child owns an explicit row, so hiding the sub-tab strip
//    can never shift the workspace into the strip's slot (the earlier collapse). */
// .right-panel > .config-row { grid-row: 1; }
// .right-panel > #optionsPanel { grid-row: 2; }
// .right-panel > .main-tabs { grid-row: 3; }
// .right-panel > .sub-tabs { grid-row: 4; }
// .right-panel > .operations-panel { grid-row: 5; }
// .right-panel > .actions { grid-row: 6; }
//
// /* With the strip hidden, its row collapses to zero instead of leaving a gap.
//    The .no-sub class makes the same switch in JS for Chromium builds without
//    :has() support. */
// .right-panel:has(> .sub-tabs[hidden]),
// .right-panel.no-sub {
//   grid-template-rows: auto 28px 28px 0px minmax(0, 1fr) 28px;
// }
//
// .config-row {
//   min-height: 0;
//   display: grid;
//   grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
//   gap: 6px;
// }
//
// .connection-panel,
// .files-panel {
//   display: flex;
//   flex-direction: column;
//   gap: 5px;
//   padding: 6px 9px;
//   overflow: visible;
// }
//
// .panel-head {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   min-width: 0;
// }
//
// .panel-head h1,
// .panel-head h2 {
//   margin: 0;
//   font-size: 15px;
//   font-weight: 600;
//   letter-spacing: 0.1px;
//   white-space: nowrap;
// }
//
// .panel-head h2 {
//   font-size: 13px;
// }
//
// .left-head {
//   height: 22px;
// }
//
// .left-head .connection-chip {
//   margin-left: 0;
// }
//
// .details-toggle {
//   margin-left: auto;
//   height: 20px;
//   padding: 0 7px;
//   border: 1px solid #2f2f2f;
//   border-radius: 3px;
//   background: #0a0a0a;
//   color: #9a9a9a;
//   font-size: 9.5px;
//   white-space: nowrap;
// }
//
// .details-toggle:hover {
//   border-color: #555555;
//   color: #e0e0e0;
// }
//
// .details-toggle[aria-expanded="true"] {
//   border-color: #155e75;
//   color: var(--cyan);
// }
//
// /* Driver installer sits in the title bar next to About: it is a machine setup
//    action, not a flash option, so it stays out of the Options bar. */
// .driver-button {
//   margin-right: 8px;
// }
//
// .compact-head {
//   height: 22px;
//   flex: 0 0 22px;
// }
//
// .panel-icon {
//   display: inline-flex;
//   width: 18px;
//   height: 18px;
//   flex: 0 0 18px;
//   color: #dedede;
// }
//
// .panel-icon .icon-svg {
//   width: 18px;
//   height: 18px;
// }
//
// .connection-chip {
//   margin-left: auto;
//   padding: 3px 7px;
//   border: 1px solid #333333;
//   border-radius: 3px;
//   font-size: 9.5px;
//   letter-spacing: 0.7px;
//   color: var(--muted);
//   white-space: nowrap;
// }
//
// .mini-state {
//   margin-left: auto;
//   font-size: 9.5px;
//   letter-spacing: 0.6px;
//   color: var(--dim);
//   white-space: nowrap;
// }
//
// .mini-state.state-ok { color: var(--green); }
// .mini-state.state-detected { color: var(--amber); }
// .mini-state.state-bad { color: var(--red); }
//
// /* ------------------------------------------------------------------ */
// /* device information                                                  */
// /* ------------------------------------------------------------------ */
//
// .device-grid {
//   display: grid;
//   grid-template-columns: repeat(2, minmax(0, 1fr));
//   gap: 3px 12px;
//   font-size: 10.5px;
//   line-height: 1.3;
//   align-content: start;
// }
//
// .device-field {
//   min-width: 0;
//   display: grid;
//   grid-template-columns: 74px minmax(0, 1fr);
//   gap: 6px;
//   align-items: baseline;
// }
//
// .device-field:nth-child(n+9) {
//   display: none;
// }
//
// body.show-device-details .device-field:nth-child(n+9) {
//   display: grid;
// }
//
// .field-label {
//   color: #8c8c8c;
//   white-space: nowrap;
// }
//
// .field-value {
//   min-width: 0;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
//   color: #ededed;
// }
//
// .field-value.accent {
//   color: var(--green);
// }
//
// .field-value.muted {
//   color: #a8a8a8;
// }
//
// .field-value.bad {
//   color: var(--red);
// }
//
// /* ------------------------------------------------------------------ */
// /* terminal                                                            */
// /* ------------------------------------------------------------------ */
//
// .terminal-shell {
//   min-height: 0;
//   border: 1px solid #1f1f1f;
//   border-radius: 4px;
//   background: #050505;
//   overflow: hidden;
//   padding: 2px 7px;
// }
//
// .log-toolbar {
//   display: flex;
//   align-items: center;
//   gap: 6px;
//   min-width: 0;
//   height: 22px;
//   flex: 0 0 22px;
// }
//
// .log-title {
//   display: inline-flex;
//   align-items: center;
//   gap: 6px;
//   color: #d7d7d7;
//   font-size: 10.5px;
//   font-weight: 600;
//   letter-spacing: 0.4px;
//   white-space: nowrap;
// }
//
// .log-title .panel-icon {
//   width: 14px;
//   height: 14px;
//   color: var(--cyan);
// }
//
// .log-meta {
//   min-width: 0;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
//   color: #777777;
//   font-size: 9.5px;
// }
//
// .log-button {
//   height: 22px;
//   padding: 0 7px;
//   border: 1px solid #2f2f2f;
//   border-radius: 3px;
//   background: #0a0a0a;
//   color: #a8a8a8;
//   font-size: 9.5px;
//   white-space: nowrap;
// }
//
// .log-button:hover {
//   border-color: #555555;
//   color: #e0e0e0;
// }
//
// .log-button:first-of-type {
//   margin-left: auto;
// }
//
// .terminal {
//   height: 100%;
//   overflow-y: auto;
//   overflow-x: hidden;
//   font-family: var(--font-mono);
//   font-size: 10.5px;
//   line-height: 1.48;
//   color: #cfcfcf;
//   white-space: pre-wrap;
//   word-break: break-word;
//   scrollbar-width: thin;
//   scrollbar-color: #3a3a3a #080808;
// }
//
// .terminal::-webkit-scrollbar,
// .table-wrap::-webkit-scrollbar {
//   width: 10px;
//   height: 10px;
// }
//
// .terminal::-webkit-scrollbar-track,
// .table-wrap::-webkit-scrollbar-track {
//   background: #080808;
// }
//
// .terminal::-webkit-scrollbar-thumb,
// .table-wrap::-webkit-scrollbar-thumb {
//   background: #333333;
//   border: 2px solid #080808;
//   border-radius: 5px;
// }
//
// .terminal-line {
//   display: block;
// }
//
// .terminal-time {
//   color: #5f5f5f;
//   margin-right: 6px;
// }
//
// .log-info { color: #c9c9c9; }
// .log-ok { color: var(--green); }
// .log-warn { color: var(--amber); }
// .log-error { color: var(--red); }
// .log-cmd { color: #93c5fd; }
// .log-progress { color: #7fe6f5; }
// .log-dim { color: #7b7b7b; }
//
// /* ------------------------------------------------------------------ */
// /* progress                                                            */
// /* ------------------------------------------------------------------ */
//
// .progress-block {
//   display: flex;
//   flex-direction: column;
//   gap: 5px;
// }
//
// .progress-head {
//   display: flex;
//   justify-content: space-between;
//   align-items: center;
//   min-height: 14px;
//   font-size: 10.5px;
//   color: #b9b9b9;
// }
//
// .progress-percent {
//   font-family: var(--font-mono);
//   color: #d8d8d8;
// }
//
// .progress-row {
//   display: grid;
//   grid-template-columns: minmax(0, 1fr) 76px;
//   gap: 10px;
//   align-items: center;
// }
//
// .progress-track {
//   height: 14px;
//   border: 1px solid #333333;
//   border-radius: 3px;
//   background: #0a0a0a;
//   overflow: hidden;
//   padding: 2px;
// }
//
// .progress-bar {
//   width: 0%;
//   height: 100%;
//   border-radius: 2px;
//   background: linear-gradient(90deg, #0e7490, #22d3ee);
//   transition: width 180ms linear;
// }
//
// .progress-bar.indeterminate {
//   width: 35% !important;
//   animation: progress-slide 1.2s ease-in-out infinite;
//   background: linear-gradient(90deg, #155e75, #22d3ee, #155e75);
// }
//
// .progress-bar.complete {
//   background: linear-gradient(90deg, #15803d, #4ade80);
// }
//
// .progress-bar.failed {
//   background: linear-gradient(90deg, #7f1d1d, #f87171);
// }
//
// @keyframes progress-slide {
//   0% { transform: translateX(-110%); }
//   100% { transform: translateX(310%); }
// }
//
// .stop-button {
//   height: 30px;
//   border: 1px solid #444444;
//   border-radius: 4px;
//   background: #0b0b0b;
//   color: #d8d8d8;
//   font-size: 10.5px;
//   font-weight: 600;
//   letter-spacing: 1.2px;
// }
//
// .stop-button:hover:not(:disabled) {
//   border-color: #b91c1c;
//   color: #fecaca;
//   background: #160808;
// }
//
// .stop-button:disabled {
//   opacity: 0.35;
// }
//
// /* ------------------------------------------------------------------ */
// /* form controls                                                       */
// /* ------------------------------------------------------------------ */
//
// .form-row {
//   display: grid;
//   grid-template-columns: 58px minmax(0, 1fr) auto auto;
//   align-items: center;
//   gap: 6px;
//   min-height: 26px;
// }
//
// .form-row label {
//   color: #b4b4b4;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .form-row > label:first-child {
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .select-wrap {
//   position: relative;
//   min-width: 0;
// }
//
// .select-wrap::after {
//   content: "";
//   position: absolute;
//   right: 9px;
//   top: 50%;
//   width: 6px;
//   height: 6px;
//   border-right: 1px solid #9a9a9a;
//   border-bottom: 1px solid #9a9a9a;
//   transform: translateY(-70%) rotate(45deg);
//   pointer-events: none;
// }
//
// .select-wrap select {
//   width: 100%;
//   height: 26px;
//   padding: 0 24px 0 8px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   appearance: none;
//   outline: none;
//   text-overflow: ellipsis;
// }
//
// .select-wrap select:hover:not(:disabled) {
//   border-color: #454545;
// }
//
// .select-wrap select:focus {
//   border-color: #4b5563;
// }
//
// .select-wrap select:disabled {
//   color: #a3a3a3;
//   opacity: 1;
//   background: #090909;
// }
//
// .icon-button {
//   display: inline-flex;
//   align-items: center;
//   justify-content: center;
//   width: 26px;
//   height: 26px;
//   padding: 0;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #c4c4c4;
// }
//
// .icon-button:hover {
//   border-color: #555555;
//   color: #ffffff;
// }
//
// .icon-button .icon {
//   width: 14px;
//   height: 14px;
//   flex-basis: 14px;
// }
//
// .icon-button.is-scanning .icon {
//   animation: shelby-spin 1.1s linear infinite;
// }
//
// @keyframes shelby-spin {
//   to { transform: rotate(360deg); }
// }
//
// .icon-button.attention {
//   border-color: #7c5a12;
//   color: var(--amber);
// }
//
// /* ------------------------------------------------------------------ */
// /* options                                                             */
// /* ------------------------------------------------------------------ */
//
// .options-panel {
//   display: grid;
//   grid-template-columns: auto repeat(3, minmax(0, 1fr));
//   align-items: center;
//   gap: 12px;
//   padding: 0 10px;
// }
// .options-title {
//   display: inline-flex;
//   align-items: center;
//   gap: 7px;
//   font-size: 12px;
//   color: #e2e2e2;
//   white-space: nowrap;
// }
//
// .options-title .panel-icon {
//   width: 16px;
//   height: 16px;
//   flex-basis: 16px;
// }
//
// .option {
//   position: relative;
//   display: flex;
//   align-items: center;
//   gap: 7px;
//   min-width: 0;
//   font-size: 11px;
//   color: #dedede;
//   cursor: pointer;
//   user-select: none;
//   white-space: nowrap;
// }
//
// .option input {
//   position: absolute;
//   width: 1px;
//   height: 1px;
//   opacity: 0;
//   pointer-events: none;
// }
//
// .checkbox-box {
//   position: relative;
//   width: 14px;
//   height: 14px;
//   flex: 0 0 14px;
//   border: 1px solid #5a5a5a;
//   border-radius: 2px;
//   background: #060606;
// }
//
// .option input:checked + .checkbox-box {
//   background: #ececec;
//   border-color: #ececec;
// }
//
// .option input:checked + .checkbox-box::after {
//   content: "";
//   position: absolute;
//   left: 3px;
//   top: 1px;
//   width: 5px;
//   height: 8px;
//   border-right: 2px solid #050505;
//   border-bottom: 2px solid #050505;
//   transform: rotate(40deg);
// }
//
// .option input:focus-visible + .checkbox-box {
//   outline: 1px solid var(--cyan);
//   outline-offset: 2px;
// }
//
// .option input:disabled + .checkbox-box {
//   opacity: 0.35;
// }
//
// .option:has(input:disabled) {
//   color: #777777;
//   cursor: not-allowed;
// }
//
// .option-label {
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .option-note {
//   margin-left: 2px;
//   font-size: 8.5px;
//   letter-spacing: 0.2px;
//   color: #6f6f6f;
//   text-transform: uppercase;
// }
//
// /* connection-type cell (Options bar): Auto / Preloader / BROM.
//    Only the internal metrics are compact so "Connection :" keeps its full
//    width inside the four-column Options grid. */
// .conn-option {
//   gap: 4px;
// }
//
// .drivers-option {
//   gap: 6px;
// }
//
// .mini-modes {
//   display: inline-flex;
//   align-items: center;
//   gap: 2px;
//   min-width: 0;
// }
//
// .mini-mode {
//   height: 20px;
//   padding: 0 4px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: #0a0a0a;
//   color: #c9c9c9;
//   font-size: 10px;
//   cursor: pointer;
//   letter-spacing: 0.2px;
//   white-space: nowrap;
// }
//
// .mini-mode:hover {
//   border-color: #3c3c3c;
//   color: #eaeaea;
// }
//
// .mini-mode.active {
//   border-color: #2c6a77;
//   background: #0d1c20;
//   color: #9beef9;
//   font-weight: 600;
// }
//
// /* flash-method buttons: the original one-row equal-thirds UI, restored.
//    Only the type metrics are compact so the full labels fit at 87px each.
//    #flashMethods gives ID specificity so the later .method-inline rule can
//    never override these sizes again. */
// #flashMethods {
//   display: flex;
//   flex-wrap: nowrap;
//   width: 100%;
//   align-self: center;
//   gap: 4px;
// }
//
// #flashMethods .mode-button {
//   flex: 1 1 0;
//   min-width: 0;
//   height: 22px;
//   padding: 0 2px;
//   font-size: 9px;
//   letter-spacing: 0;
//   text-align: center;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// /* ------------------------------------------------------------------ */
// /* tabs                                                                */
// /* ------------------------------------------------------------------ */
//
// .tabs {
//   display: grid;
//   grid-template-columns: repeat(8, minmax(0, 1fr));
//   gap: 4px;
//   min-width: 0;
// }
//
// .tab {
//   min-width: 0;
//   height: 28px;
//   padding: 0 5px;
//   border: 1px solid #383838;
//   border-radius: 5px;
//   background: #080808;
//   color: #c6c6c6;
//   font-size: 11.5px;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .tab:hover {
//   border-color: #5a5a5a;
//   color: #ffffff;
// }
//
// .tab.active {
//   border-color: #d4d4d4;
//   background: #0d0d0d;
//   color: #ffffff;
//   box-shadow: inset 0 -2px 0 rgba(34, 211, 238, 0.55);
// }
//
// /* ------------------------------------------------------------------ */
// /* operation bar and tables                                            */
// /* ------------------------------------------------------------------ */
//
// .operations-panel {
//   display: grid;
//   grid-template-rows: 28px auto auto minmax(0, 1fr);
//   overflow: hidden;
// }
//
// /* (flash method row now lives in the Scatter & Preloader panel as .method-inline) */
//
// .operation-bar {
//   display: flex;
//   align-items: center;
//   gap: 7px;
//   min-width: 0;
//   padding: 0 8px;
//   border-bottom: 1px solid #1c1c1c;
//   overflow: hidden;
// }
//
// .operation-bar .label {
//   color: #b5b5b5;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .operation-bar .spacer {
//   flex: 1 1 auto;
// }
//
// .operation-bar select,
// .operation-bar input {
//   height: 26px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 7px;
//   outline: none;
// }
//
// .operation-bar select {
//   min-width: 150px;
//   max-width: 240px;
// }
//
// .operation-bar input {
//   width: 96px;
// }
//
// .operation-bar input[type="search"] {
//   width: 132px;
// }
//
// .operation-bar .path-box.op-path {
//   flex: 1 1 150px;
//   min-width: 70px;
//   max-width: 340px;
// }
//
// .operation-bar .summary.root-targets {
//   margin-left: 0;
//   display: inline-flex;
//   align-items: center;
//   gap: 4px;
// }
//
// .operation-bar .inline-button {
//   height: 26px;
//   padding: 0 9px;
//   border: 1px solid #333333;
//   border-radius: 4px;
//   background: #0b0b0b;
//   color: #d8d8d8;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .operation-bar .inline-button:hover {
//   border-color: #5a5a5a;
//   color: #ffffff;
// }
//
// .operation-bar .summary {
//   margin-left: auto;
//   color: #8f8f8f;
//   font-size: 10px;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .operation-bar .summary b {
//   color: #dedede;
//   font-weight: 600;
// }
//
// .tab-notice {
//   padding: 4px 10px;
//   border-bottom: 1px solid #33270f;
//   background: #120e06;
//   color: #f3c969;
//   font-size: 10px;
//   line-height: 1.35;
//   white-space: normal;
//   overflow-wrap: anywhere;
// }
//
// .tab-notice.error {
//   border-bottom-color: #3f1717;
//   background: #140808;
//   color: #fca5a5;
// }
//
// .tab-notice.ok {
//   border-bottom-color: #16351f;
//   background: #07120a;
//   color: #86efac;
// }
//
// .table-wrap {
//   min-height: 0;
//   overflow: auto;
//   scrollbar-width: thin;
//   scrollbar-color: #3a3a3a #080808;
// }
//
// .table {
//   width: 100%;
//   border-collapse: collapse;
//   table-layout: fixed;
//   font-size: 10px;
// }
//
// .table thead {
//   position: sticky;
//   top: 0;
//   z-index: 2;
//   background: #0a0a0a;
// }
//
// .table th {
//   height: 24px;
//   padding: 0 7px;
//   border-bottom: 1px solid #2a2a2a;
//   color: #b8b8b8;
//   font-size: 10px;
//   font-weight: 500;
//   text-align: left;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .table td {
//   height: 21px;
//   padding: 0 7px;
//   border-bottom: 1px solid #141414;
//   color: #d9d9d9;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .table tbody tr:hover {
//   background: #0e0e0e;
// }
//
// .table tbody tr.is-selected {
//   background: #0c1718;
// }
//
// .table .col-check {
//   width: 30px;
//   padding-left: 10px;
//   padding-right: 0;
// }
//
// .gpt-table {
//   min-width: 700px;
// }
//
// .gpt-table th,
// .gpt-table td {
//   padding-left: 6px;
//   padding-right: 6px;
// }
//
// .table .col-name {
//   width: 25%;
// }
//
// .table .mono {
//   font-family: var(--font-mono);
//   font-size: 9.5px;
// }
//
// .table .green {
//   color: var(--green);
// }
//
// .table .red {
//   color: var(--red);
// }
//
// .table .dim {
//   color: #7a7a7a;
// }
//
// .table .center {
//   text-align: center;
// }
//
// .row-checkbox,
// .master-checkbox {
//   width: 12px;
//   height: 12px;
//   accent-color: #e5e5e5;
//   cursor: pointer;
// }
//
// .row-checkbox:disabled,
// .master-checkbox:disabled {
//   opacity: 0.3;
//   cursor: not-allowed;
// }
//
// .table-empty {
//   height: 100%;
//   min-height: 120px;
//   display: flex;
//   flex-direction: column;
//   align-items: center;
//   justify-content: center;
//   gap: 7px;
//   padding: 20px;
//   text-align: center;
//   color: #8c8c8c;
// }
//
// .table-empty .empty-icon {
//   width: 30px;
//   height: 30px;
//   color: #5f5f5f;
// }
//
// .table-empty h3 {
//   margin: 0;
//   color: #dddddd;
//   font-size: 13px;
//   font-weight: 500;
// }
//
// .table-empty p {
//   margin: 0;
//   max-width: 430px;
//   font-size: 10.5px;
//   line-height: 1.45;
//   color: #8c8c8c;
// }
//
// .table-empty .inline-button {
//   height: 28px;
//   padding: 0 12px;
//   border: 1px solid #3a3a3a;
//   border-radius: 4px;
//   background: #0b0b0b;
//   color: #e4e4e4;
//   font-size: 10.5px;
// }
//
// .table-empty .inline-button:hover {
//   border-color: #626262;
// }
//
// /* ------------------------------------------------------------------ */
// /* tab forms                                                           */
// /* ------------------------------------------------------------------ */
//
// .tab-form {
//   padding: 10px 12px;
//   display: grid;
//   gap: 9px;
//   align-content: start;
// }
//
// .form-grid {
//   display: grid;
//   grid-template-columns: 112px minmax(0, 1fr) auto auto;
//   gap: 7px;
//   align-items: center;
// }
//
// .form-grid label {
//   color: #adadad;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .path-box {
//   min-width: 0;
//   height: 26px;
//   display: flex;
//   align-items: center;
//   padding: 0 8px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: #0b0b0b;
//   color: #e5e5e5;
//   font-family: var(--font-mono);
//   font-size: 10px;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
// }
//
// .path-box.empty {
//   color: #747474;
//   font-family: var(--font-ui);
// }
//
// .inline-button {
//   height: 26px;
//   padding: 0 9px;
//   border: 1px solid #333333;
//   border-radius: 4px;
//   background: #0b0b0b;
//   color: #d8d8d8;
//   font-size: 10.5px;
//   white-space: nowrap;
// }
//
// .inline-button:hover:not(:disabled) {
//   border-color: #5a5a5a;
//   color: #ffffff;
// }
//
// .inline-button:disabled {
//   opacity: 0.4;
// }
//
// .checklist {
//   display: grid;
//   gap: 5px;
//   padding: 8px 10px;
//   border: 1px solid #1f1f1f;
//   border-radius: 4px;
//   background: #060606;
// }
//
// .checklist-item {
//   display: flex;
//   align-items: center;
//   gap: 7px;
//   font-size: 10.5px;
//   color: #bdbdbd;
// }
//
// .checklist-item .icon {
//   width: 13px;
//   height: 13px;
//   flex-basis: 13px;
// }
//
// .checklist-item.ok .icon { color: var(--green); }
// .checklist-item.warn .icon { color: var(--amber); }
// .checklist-item.bad .icon { color: var(--red); }
// .checklist-item.dim { color: #7c7c7c; }
//
// .note-line {
//   font-size: 10px;
//   line-height: 1.45;
//   color: #8f8f8f;
// }
//
// .note-line strong {
//   color: #d6d6d6;
//   font-weight: 600;
// }
//
// .note-line.warn {
//   color: #eabf63;
// }
//
// .note-line.bad {
//   color: #fca5a5;
// }
//
// .gsi-methods {
//   display: grid;
//   grid-template-columns: minmax(0, 1fr);
//   gap: 6px;
//   align-items: start;
// }
//
// .gsi-methods select {
//   width: 100%;
//   height: 28px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 8px;
// }
//
// .gsi-methods .note-line {
//   margin: 0;
//   overflow-wrap: anywhere;
// }
//
// .form-grid.two-col {
//   grid-template-columns: 112px minmax(0, 1fr);
// }
//
// .inline-pair {
//   display: flex;
//   align-items: center;
//   gap: 6px;
//   min-width: 0;
// }
//
// .inline-pair select {
//   flex: 1 1 auto;
//   min-width: 0;
//   height: 28px;
//   padding: 0 8px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
// }
//
// .inline-pair select:disabled {
//   color: #8d8d8d;
//   opacity: 1;
//   background: #090909;
// }
//
// .inline-pair .inline-button {
//   flex: 0 0 auto;
// }
//
// .target-line {
//   min-width: 0;
//   height: 28px;
//   display: flex;
//   align-items: center;
//   gap: 2px;
//   color: #d9d9d9;
//   font-size: 10.5px;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .checklist-item span:last-child {
//   min-width: 0;
//   overflow-wrap: anywhere;
// }
//
// .empty-actions {
//   display: flex;
//   flex-wrap: wrap;
//   align-items: center;
//   justify-content: center;
//   gap: 7px;
//   margin-top: 4px;
// }
//
// .sr-only {
//   position: absolute;
//   width: 1px;
//   height: 1px;
//   padding: 0;
//   margin: -1px;
//   overflow: hidden;
//   clip: rect(0, 0, 0, 0);
//   white-space: nowrap;
//   border: 0;
// }
//
// .root-targets {
//   display: inline-flex;
//   align-items: center;
//   gap: 4px;
//   min-width: 0;
//   color: #8f8f8f;
//   font-size: 10px;
//   white-space: nowrap;
// }
//
// .root-targets b {
//   color: #dedede;
//   font-weight: 600;
// }
//
// .root-targets::before {
//   content: none;
// }
//
// .mini {
//   display: inline-flex;
//   align-items: center;
//   color: #9a9a9a;
//   font-size: 10px;
//   white-space: nowrap;
// }
//
// .mini.green { color: var(--green); }
// .mini.red { color: var(--red); }
//
// .red { color: var(--red); }
// .green { color: var(--green); }
//
// .table tbody tr.row-bad {
//   background: #120a0a;
// }
//
// .table tbody tr.row-bad td {
//   color: #e0a3a3;
// }
//
// .table tbody tr.row-bad:hover {
//   background: #170c0c;
// }
//
// .about-actions {
//   display: grid;
//   grid-template-columns: repeat(2, minmax(0, 1fr));
//   gap: 6px;
// }
//
// @media (max-width: 520px) {
//   .about-actions {
//     grid-template-columns: 1fr;
//   }
// }
//
// .about-actions .about-link {
//   min-width: 0;
// }
//
// .about-meta dd {
//   overflow-wrap: anywhere;
// }
//
// /* ------------------------------------------------------------------ */
// /* ADB tools                                                           */
// /* ------------------------------------------------------------------ */
//
// .adb-screen {
//   padding: 9px 10px 12px;
// }
//
// .adb-meta-banner {
//   display: flex;
//   align-items: center;
//   gap: 10px;
//   margin-bottom: 8px;
//   padding: 8px 10px;
//   border: 1px solid #155e75;
//   border-radius: 5px;
//   background: #061418;
// }
//
// .adb-meta-banner > .panel-icon {
//   width: 16px;
//   height: 16px;
//   flex: 0 0 16px;
//   color: var(--cyan);
// }
//
// .adb-meta-copy {
//   min-width: 0;
//   display: grid;
//   gap: 2px;
// }
//
// .adb-meta-copy strong {
//   color: var(--cyan);
//   font-size: 10.5px;
//   font-weight: 600;
//   letter-spacing: 0.4px;
// }
//
// .adb-meta-copy span {
//   color: #8f8f8f;
//   font-size: 9.5px;
//   line-height: 1.35;
// }
//
// .adb-meta-banner .inline-button {
//   flex: none;
//   margin-left: auto;
// }
//
// .adb-meta-banner .meta-action {
//   border-color: #155e75;
//   color: var(--cyan);
// }
//
// .adb-meta-banner .meta-action:hover:not(:disabled) {
//   border-color: #22d3ee;
//   color: #ffffff;
// }
//
// .meta-wide {
//   grid-column: 1 / -1;
// }
//
// .meta-list {
//   margin: 0;
//   padding-left: 16px;
//   display: grid;
//   gap: 4px;
// }
//
// .meta-list li {
//   color: #8a8a8a;
//   font-size: 9.5px;
//   line-height: 1.4;
// }
//
// .meta-list .mono {
//   font-family: var(--font-mono);
//   color: #c7c7c7;
// }
//
// .adb-grid {
//   display: grid;
//   grid-template-columns: repeat(2, minmax(0, 1fr));
//   gap: 8px;
//   align-items: start;
// }
//
// .adb-card {
//   min-width: 0;
//   display: grid;
//   gap: 7px;
//   padding: 9px 10px 10px;
//   border: 1px solid #242424;
//   border-radius: 5px;
//   background: #070707;
// }
//
// .adb-card-head {
//   display: grid;
//   grid-template-columns: 21px minmax(0, 1fr) auto;
//   gap: 8px;
//   align-items: start;
// }
//
// .adb-step {
//   width: 21px;
//   height: 21px;
//   display: inline-flex;
//   align-items: center;
//   justify-content: center;
//   border: 1px solid #24525c;
//   border-radius: 50%;
//   background: #071417;
//   color: var(--cyan);
//   font-size: 10px;
//   font-weight: 600;
// }
//
// .adb-card-title {
//   min-width: 0;
//   display: grid;
//   gap: 2px;
// }
//
// .adb-card-title h3 {
//   margin: 0;
//   color: #e6e6e6;
//   font-size: 11.5px;
//   font-weight: 600;
//   line-height: 1.2;
// }
//
// .adb-card-title p {
//   margin: 0;
//   color: #8a8a8a;
//   font-size: 9.5px;
//   line-height: 1.35;
// }
//
// .adb-card .inline-button {
//   height: 26px;
//   padding: 0 9px;
//   font-size: 10px;
// }
//
// .adb-card .inline-button.danger {
//   border-color: #542323;
//   color: #f0b4b4;
// }
//
// .adb-facts {
//   display: grid;
//   grid-template-columns: repeat(2, minmax(0, 1fr));
//   gap: 4px 12px;
// }
//
// .adb-fact {
//   min-width: 0;
//   display: grid;
//   grid-template-columns: 82px minmax(0, 1fr);
//   gap: 6px;
//   align-items: baseline;
//   font-size: 10px;
// }
//
// .adb-fact span {
//   color: #808080;
//   white-space: nowrap;
// }
//
// .adb-fact b {
//   min-width: 0;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
//   color: #dedede;
//   font-weight: 500;
// }
//
// .adb-fact.wide {
//   grid-column: 1 / -1;
// }
//
// .adb-fact.wide b {
//   overflow: visible;
//   white-space: normal;
//   line-height: 1.35;
//   text-overflow: clip;
// }
//
// .adb-reboot-grid {
//   display: grid;
//   grid-template-columns: repeat(3, minmax(0, 1fr));
//   gap: 5px;
// }
//
// .adb-reboot-grid .inline-button {
//   min-width: 0;
//   padding: 0 4px;
// }
//
// .adb-reboot-grid .adb-meta {
//   border-color: #5a4a1d;
//   background: #120e06;
//   color: #f3c969;
// }
//
// .adb-hint {
//   margin: 0;
//   color: #8a8a8a;
//   font-size: 9.5px;
//   line-height: 1.4;
//   overflow-wrap: anywhere;
// }
//
// .adb-hint .mono {
//   font-family: var(--font-mono);
//   color: #c7c7c7;
// }
//
// .adb-select {
//   width: 100%;
//   height: 28px;
//   min-width: 0;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 8px;
// }
//
// .adb-action-row {
//   display: flex;
//   align-items: center;
//   gap: 6px;
//   min-width: 0;
// }
//
// .adb-action-row .inline-button {
//   flex: 0 0 auto;
// }
//
// .adb-reboot-grid .inline-button {
//   flex: 0 1 auto;
// }
//
// .adb-log-row label {
//   color: #a8a8a8;
//   font-size: 10px;
//   white-space: nowrap;
// }
//
// .adb-number {
//   width: 74px;
//   height: 28px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 7px;
// }
//
// .adb-file-block {
//   display: grid;
//   gap: 5px;
//   padding-top: 6px;
//   border-top: 1px solid #1c1c1c;
// }
//
// .adb-file-head {
//   display: flex;
//   align-items: center;
//   justify-content: space-between;
//   gap: 8px;
//   color: #a8a8a8;
//   font-size: 10px;
// }
//
// .adb-file-block .path-box {
//   height: 24px;
//   font-size: 9.5px;
// }
//
// .adb-path-input {
//   flex: 1 1 auto;
//   min-width: 0;
//   height: 28px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10px;
//   padding: 0 7px;
// }
//
// .adb-path-input::placeholder {
//   color: #666666;
// }
//
// .adb-status-line {
//   display: flex;
//   align-items: center;
//   justify-content: space-between;
//   gap: 8px;
//   font-size: 10px;
//   color: #9a9a9a;
// }
//
// .adb-status-line .dim {
//   color: #7a7a7a;
// }
//
// .adb-status-line .mono {
//   font-family: var(--font-mono);
//   font-size: 9.5px;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
// }
//
// /* ------------------------------------------------------------------ */
// /* actions                                                             */
// /* ------------------------------------------------------------------ */
//
// .actions {
//   display: grid;
//   grid-template-columns: repeat(6, minmax(0, 1fr));
//   gap: 6px;
// }
//
// .action-button {
//   display: flex;
//   align-items: center;
//   justify-content: center;
//   gap: 6px;
//   min-width: 0;
//   height: 28px;
//   border: 1px solid #3b3b3b;
//   border-radius: 5px;
//   background: #090909;
//   color: #eeeeee;
//   font-size: 11px;
//   letter-spacing: 0.5px;
//   white-space: nowrap;
// }
//
// .action-button:hover:not(:disabled) {
//   border-color: #666666;
//   background: #101010;
// }
//
// .action-button:disabled {
//   opacity: 0.36;
// }
//
// .action-button.is-blocked {
//   cursor: pointer;
// }
//
// .action-button.primary {
//   border-color: #4b5563;
// }
//
// .action-button.primary .icon {
//   color: var(--cyan);
// }
//
// .action-button.danger-ready {
//   border-color: #7f1d1d;
// }
//
// .action-button .icon {
//   width: 15px;
//   height: 15px;
//   flex-basis: 15px;
// }
//
// /* ------------------------------------------------------------------ */
// /* status bar                                                          */
// /* ------------------------------------------------------------------ */
//
// .statusbar {
//   display: flex;
//   align-items: center;
//   justify-content: space-between;
//   gap: 12px;
//   padding: 0 12px;
//   border-top: 1px solid var(--line-soft);
//   background: #050505;
//   font-size: 10px;
//   color: #b0b0b0;
//   overflow: hidden;
// }
//
// .status-left,
// .status-right {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   min-width: 0;
//   white-space: nowrap;
// }
//
// .status-left {
//   overflow: hidden;
// }
//
// #statusHint {
//   overflow: hidden;
//   text-overflow: ellipsis;
//   color: #888888;
// }
//
// .status-separator {
//   width: 1px;
//   height: 12px;
//   background: #333333;
// }
//
// .status-right {
//   gap: 0;
//   flex-shrink: 0;
// }
//
// .status-chip {
//   padding: 0 10px;
//   border-left: 1px solid #262626;
//   color: #a9a9a9;
// }
//
// .status-chip:first-child {
//   border-left: 0;
// }
//
// .status-chip.mono {
//   font-family: var(--font-mono);
//   color: #d0d0d0;
// }
//
// .status-dot {
//   width: 8px;
//   height: 8px;
//   flex: 0 0 8px;
//   border-radius: 50%;
//   background: #555555;
// }
//
// .status-dot.state-ok { background: var(--green); box-shadow: 0 0 8px rgba(74, 222, 128, 0.5); }
// .status-dot.state-busy { background: var(--cyan); box-shadow: 0 0 8px rgba(34, 211, 238, 0.5); }
// .status-dot.state-detected { background: var(--amber); }
// .status-dot.state-bad { background: var(--red); }
// .status-dot.state-idle { background: #555555; }
//
// /* ------------------------------------------------------------------ */
// /* connection state accents                                            */
// /* ------------------------------------------------------------------ */
//
// .connection-chip.state-ok { color: var(--green); border-color: #1f5f36; }
// .connection-chip.state-busy { color: var(--cyan); border-color: #155e75; }
// .connection-chip.state-detected { color: var(--amber); border-color: #6b4e12; }
// .connection-chip.state-bad { color: var(--red); border-color: #6b1d1d; }
// .connection-chip.state-idle { color: #8a8a8a; }
//
// /* ------------------------------------------------------------------ */
// /* toast and modal                                                     */
// /* ------------------------------------------------------------------ */
//
// .toast-root {
//   position: fixed;
//   right: 14px;
//   bottom: 40px;
//   z-index: 80;
//   display: flex;
//   flex-direction: column;
//   gap: 7px;
//   pointer-events: none;
// }
//
// .toast {
//   min-width: 260px;
//   max-width: 420px;
//   padding: 9px 12px;
//   border: 1px solid #333333;
//   border-left: 3px solid #666666;
//   border-radius: 4px;
//   background: #0b0b0b;
//   color: #e8e8e8;
//   font-size: 11px;
//   box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
//   animation: toast-in 160ms ease-out;
// }
//
// .toast.ok { border-left-color: var(--green); }
// .toast.warn { border-left-color: var(--amber); }
// .toast.error { border-left-color: var(--red); }
//
// .toast strong {
//   display: block;
//   margin-bottom: 2px;
//   font-size: 11px;
//   font-weight: 600;
// }
//
// .toast span {
//   color: #a8a8a8;
//   font-size: 10px;
//   line-height: 1.4;
// }
//
// @keyframes toast-in {
//   from { opacity: 0; transform: translateY(6px); }
//   to { opacity: 1; transform: translateY(0); }
// }
//
// .modal-root {
//   position: fixed;
//   inset: 0;
//   z-index: 90;
//   display: none;
//   align-items: center;
//   justify-content: center;
//   background: rgba(0, 0, 0, 0.72);
// }
//
// .modal-root.open {
//   display: flex;
// }
//
// .modal {
//   width: 520px;
//   max-width: calc(100vw - 40px);
//   max-height: calc(100vh - 40px);
//   overflow: auto;
//   padding: 16px 18px;
//   border: 1px solid #3a3a3a;
//   border-radius: 6px;
//   background: #0a0a0a;
//   box-shadow: 0 18px 60px rgba(0, 0, 0, 0.75);
// }
//
// .modal h2 {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   margin: 0 0 10px;
//   font-size: 15px;
//   font-weight: 600;
// }
//
// .modal h2.danger {
//   color: #fca5a5;
// }
//
// .modal p {
//   margin: 0 0 10px;
//   color: #bdbdbd;
//   font-size: 11.5px;
//   line-height: 1.5;
//   white-space: pre-wrap;
// }
//
// .modal .modal-list {
//   margin: 0 0 12px;
//   padding: 8px 10px;
//   max-height: 180px;
//   overflow: auto;
//   border: 1px solid #2a2a2a;
//   border-radius: 4px;
//   background: #060606;
//   font-family: var(--font-mono);
//   font-size: 10px;
//   line-height: 1.6;
//   color: #d6d6d6;
//   white-space: pre-wrap;
// }
//
// .modal-actions {
//   display: flex;
//   justify-content: flex-end;
//   gap: 8px;
//   margin-top: 14px;
// }
//
// .modal-button {
//   height: 32px;
//   min-width: 92px;
//   padding: 0 14px;
//   border: 1px solid #3a3a3a;
//   border-radius: 4px;
//   background: #0b0b0b;
//   color: #e5e5e5;
//   font-size: 11px;
// }
//
// .modal-button:hover {
//   border-color: #666666;
// }
//
// .modal-button.primary {
//   border-color: #2dd4bf;
//   color: #ffffff;
// }
//
// .modal-button.danger {
//   border-color: #b91c1c;
//   background: #170808;
//   color: #fecaca;
// }
//
// .modal-field {
//   display: grid;
//   gap: 5px;
//   margin: 10px 0;
// }
//
// .modal-field label {
//   color: #a8a8a8;
//   font-size: 10.5px;
// }
//
// .modal-field select,
// .modal-field input {
//   height: 30px;
//   border: 1px solid #333333;
//   border-radius: 4px;
//   background: #0b0b0b;
//   color: #eeeeee;
//   padding: 0 8px;
//   font-size: 11px;
// }
//
// .modal-row {
//   display: grid;
//   grid-template-columns: minmax(0, 1fr) auto;
//   gap: 7px;
// }
//
// /* ------------------------------------------------------------------ */
// /* about window                                                        */
// /* ------------------------------------------------------------------ */
//
// .about-page {
//   width: 100%;
//   height: 100%;
//   display: grid;
//   grid-template-rows: 52px minmax(0, 1fr);
//   background: var(--bg);
//   overflow: hidden;
// }
//
// .about-titlebar {
//   display: flex;
//   align-items: center;
//   justify-content: space-between;
//   gap: 10px;
//   padding: 0 10px 0 16px;
//   border-bottom: 1px solid var(--line-soft);
//   -webkit-app-region: drag;
// }
//
// .about-titlebar .brand-name {
//   font-size: 18px;
//   letter-spacing: 0.8px;
// }
//
// .about-close {
//   -webkit-app-region: no-drag;
// }
//
// .about-body {
//   overflow: auto;
//   padding: 16px 18px 20px;
//   display: grid;
//   gap: 12px;
//   align-content: start;
// }
//
// .about-hero {
//   padding-bottom: 12px;
//   border-bottom: 1px solid #222222;
// }
//
// .about-hero h1 {
//   margin: 0;
//   font-family: var(--font-brand);
//   font-size: 24px;
//   font-weight: 600;
//   letter-spacing: 0.6px;
// }
//
// .about-hero p {
//   margin: 5px 0 0;
//   color: #9f9f9f;
//   font-size: 10.5px;
//   letter-spacing: 1.4px;
//   text-transform: uppercase;
// }
//
// .about-meta {
//   display: grid;
//   grid-template-columns: 100px minmax(0, 1fr);
//   gap: 5px 10px;
//   font-size: 11px;
// }
//
// .about-meta dt {
//   color: #8c8c8c;
// }
//
// .about-meta dd {
//   margin: 0;
//   color: #e2e2e2;
// }
//
// .about-description {
//   margin: 0;
//   color: #bdbdbd;
//   font-size: 11px;
//   line-height: 1.55;
// }
//
// .about-links {
//   display: grid;
//   gap: 6px;
// }
//
// .about-link {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   min-height: 34px;
//   padding: 0 10px;
//   border: 1px solid #2b2b2b;
//   border-radius: 4px;
//   background: #090909;
//   color: #dedede;
//   text-align: left;
//   font-size: 11px;
// }
//
// .about-link:hover {
//   border-color: #555555;
//   color: #ffffff;
// }
//
// .about-link .icon {
//   color: #9ca3af;
// }
//
// .about-link span {
//   min-width: 0;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
// }
//
// .about-disclaimer {
//   margin: 0;
//   padding: 9px 10px;
//   border: 1px solid #2a2312;
//   border-radius: 4px;
//   background: #0d0b06;
//   color: #d8c58b;
//   font-size: 10px;
//   line-height: 1.5;
// }
//
// .about-footer {
//   color: #6f6f6f;
//   font-size: 9.5px;
//   text-align: center;
// }
//
// /* ------------------------------------------------------------------ */
// /* about window — TMT Pro log-panel style                              */
// /* ------------------------------------------------------------------ */
//
// .tmt-cyan {
//   color: #22d3ee;
// }
//
// .about-page.about-log {
//   grid-template-rows: 52px minmax(0, 1fr) 40px;
// }
//
// .about-log .about-body {
//   font-family: var(--font-mono);
//   gap: 14px;
// }
//
// .about-log .about-hero {
//   border-bottom: 1px solid #16262c;
// }
//
// .about-log .about-hero h1 {
//   color: #e7fbff;
//   font-size: 20px;
//   letter-spacing: 3px;
// }
//
// .about-log .about-hero p {
//   color: #22d3ee;
//   letter-spacing: 2px;
// }
//
// .about-log .about-meta {
//   padding: 10px 12px;
//   border: 1px solid #16262c;
//   border-radius: 5px;
//   background: #060d10;
//   grid-template-columns: 100%;
//   gap: 6px;
// }
//
// .about-log .about-meta dt {
//   font-size: 12px;
//   letter-spacing: 1px;
// }
//
// .about-log .about-log-text {
//   color: #c3cfcf;
//   font-size: 11px;
//   line-height: 1.7;
//   white-space: pre-wrap;
//   overflow-wrap: anywhere;
// }
//
// .about-footerbar {
//   display: flex;
//   align-items: center;
//   gap: 10px;
//   padding: 0 12px 0 16px;
//   border-top: 1px solid #16262c;
//   background: #05090b;
//   color: #7ba3ac;
//   font-size: 11px;
// }
//
// .about-footcell {
//   color: #8fb3ba;
//   font-size: 11px;
//   white-space: nowrap;
// }
//
// .about-footlink {
//   color: #22d3ee;
//   font-family: var(--font-mono);
//   text-decoration: none;
//   overflow: hidden;
//   text-overflow: ellipsis;
// }
//
// .about-footlink:hover {
//   color: #7fe6f5;
//   text-decoration: underline;
// }
//
// .about-help {
//   margin-left: auto;
//   height: 28px;
//   padding: 0 16px;
//   border: 1px solid #1d3c44;
//   border-radius: 4px;
//   background: #0a1417;
//   color: #22d3ee;
//   font-size: 11px;
// }
//
// .about-help:hover {
//   border-color: #2c6a77;
//   background: #0d1c20;
//   color: #9beef9;
// }
//
// /* ------------------------------------------------------------------ */
// /* TMT-style grouped tabs and option pages                             */
// /* ------------------------------------------------------------------ */
//
// .tabs.main-tabs {
//   grid-template-columns: repeat(4, minmax(0, 1fr));
// }
//
// .tabs.sub-tabs {
//   grid-template-columns: repeat(4, minmax(0, 1fr));
// }
//
// .tabs.sub-tabs[hidden] {
//   display: none;
// }
//
// .tab.sub-tabs,
// .sub-tabs .tab {
//   height: 24px;
//   font-size: 10px;
//   letter-spacing: 0.4px;
//   border-radius: 4px;
// }
//
// .ubl-screen,
// .fb-screen {
//   display: grid;
//   gap: 10px;
// }
//
// .op-group {
//   border: 1px solid #262626;
//   border-radius: 6px;
//   background: #070707;
//   overflow: hidden;
// }
//
// .op-group-head {
//   padding: 7px 12px;
//   border-bottom: 1px solid #1e1e1e;
//   background: #0b0b0b;
//   color: #d8d8d8;
//   font-size: 10px;
//   font-weight: 600;
//   letter-spacing: 1.6px;
//   text-transform: uppercase;
// }
//
// .op-group-body {
//   display: flex;
//   flex-wrap: wrap;
//   gap: 7px;
//   padding: 8px 10px;
// }
//
// .op-button {
//   min-width: 118px;
//   height: 32px;
//   padding: 0 12px;
//   border: 1px solid #3b3b3b;
//   border-radius: 4px;
//   background: #0d0d0d;
//   color: #eaeaea;
//   font-size: 11px;
//   letter-spacing: 0.4px;
//   white-space: nowrap;
// }
//
// .op-button:hover:not(:disabled) {
//   border-color: #6a6a6a;
//   background: #121212;
//   color: #ffffff;
// }
//
// .op-button:disabled {
//   opacity: 0.35;
//   cursor: not-allowed;
// }
//
// .op-button.danger {
//   border-color: #7f1d1d;
//   color: #f2c9c9;
// }
//
// .op-button.danger:hover:not(:disabled) {
//   border-color: #b91c1c;
//   background: #1a0a0a;
// }
//
// .op-strip {
//   display: flex;
//   align-items: center;
//   flex-wrap: wrap;
//   gap: 7px;
//   padding: 6px 10px;
//   border: 1px solid #262626;
//   border-radius: 6px;
//   background: #070707;
//   font-size: 10.5px;
//   color: #b9b9b9;
// }
//
// .op-strip .mini {
//   font-size: 10.5px;
// }
//
// .op-strip input[type='text'] {
//   width: 110px;
//   height: 28px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 8px;
//   outline: none;
// }
//
// .op-strip input[type='search'] {
//   width: 140px;
//   height: 28px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 8px;
//   outline: none;
// }
//
// .op-strip .partition-pick {
//   max-width: 210px;
//   height: 28px;
//   border: 1px solid #2d2d2d;
//   border-radius: 4px;
//   background: var(--field);
//   color: #e8e8e8;
//   font-size: 10.5px;
//   padding: 0 6px;
//   outline: none;
// }
//
// .fb-facts {
//   flex-basis: 100%;
//   display: grid;
//   grid-template-columns: repeat(4, minmax(0, 1fr));
//   gap: 6px;
// }
//
// .fb-fact {
//   display: grid;
//   gap: 2px;
//   padding: 6px 9px;
//   border: 1px solid #232323;
//   border-radius: 4px;
//   background: #0a0a0a;
//   min-width: 0;
// }
//
// .fb-fact span {
//   color: #8a8a8a;
//   font-size: 9px;
//   letter-spacing: 1px;
//   text-transform: uppercase;
// }
//
// .fb-fact b {
//   color: #e6e6e6;
//   font-size: 10.5px;
//   font-family: var(--font-mono);
//   overflow: hidden;
//   text-overflow: ellipsis;
//   white-space: nowrap;
// }
//
// .fb-fact b.long {
//   grid-column: 1 / -1;
// }
//
// /* ------------------------------------------------------------------ */
// /* scatter-first file panel drawer                                     */
// /* ------------------------------------------------------------------ */
//
// .form-row.primary-row .select-wrap select {
//   height: 30px;
//   font-weight: 600;
// }
//
// .file-drawer {
//   min-width: 0;
//   margin-top: 2px;
//   border-top: 1px solid #1d1d1d;
// }
//
// .file-drawer summary {
//   display: flex;
//   align-items: center;
//   height: 24px;
//   padding: 0 9px;
//   color: #9a9a9a;
//   font-size: 10px;
//   letter-spacing: 0.4px;
//   cursor: pointer;
//   list-style: none;
//   white-space: nowrap;
//   overflow: hidden;
//   text-overflow: ellipsis;
//   user-select: none;
// }
//
// .file-drawer summary::-webkit-details-marker {
//   display: none;
// }
//
// .file-drawer summary::before {
//   content: '▸';
//   margin-right: 7px;
//   color: #5f5f5f;
//   font-size: 9px;
//   transition: transform 0.12s ease;
// }
//
// .file-drawer[open] summary::before {
//   transform: rotate(90deg);
// }
//
// .file-drawer summary:hover {
//   color: #d9d9d9;
// }
//
// .file-drawer .form-row {
//   border-top: 1px dashed #181818;
// }
//
// /* ------------------------------------------------------------------ */
// /* flash method strip (TMT Pro modes)                                  */
// /* ------------------------------------------------------------------ */
//
// .method-inline {
//   display: inline-flex;
//   align-items: center;
//   gap: 4px;
//   flex-wrap: nowrap;
// }
//
// .method-inline .mode-button {
//   height: 22px;
//   padding: 0 8px;
//   font-size: 10px;
// }
//
// .row-label {
//   color: #b5b5b5;
//   font-size: 10px;
//   letter-spacing: 0.6px;
// }
//
// .method-strip {
//   display: flex;
//   align-items: center;
//   gap: 8px;
//   flex-wrap: wrap;
//   padding: 6px 10px;
//   border-bottom: 1px solid #1c1c1c;
//   background: #070707;
// }
//
// .method-strip .label {
//   color: #b5b5b5;
//   font-size: 10px;
//   font-weight: 600;
//   letter-spacing: 1.2px;
// }
//
// .mode-button {
//   height: 26px;
//   padding: 0 11px;
//   border: 1px solid #2d2d2d;
//   border-radius: 5px;
//   background: #0a0a0a;
//   color: #c9c9c9;
//   font-size: 11px;
//   cursor: pointer;
//   letter-spacing: 0.3px;
// }
//
// .mode-button:hover {
//   border-color: #4a4a4a;
//   color: #ffffff;
// }
//
// .mode-button.active {
//   border-color: #2c6a77;
//   background: #0d1c20;
//   color: #9beef9;
//   box-shadow: inset 0 -2px 0 rgba(34, 211, 238, 0.5);
// }
//
// .mode-button:disabled {
//   opacity: 0.35;
//   cursor: not-allowed;
// }
//
// /* ------------------------------------------------------------------ */
// /* about overlay inside the main window                                */
// /* ------------------------------------------------------------------ */
//
// .about-overlay {
//   position: fixed;
//   inset: 0;
//   z-index: 70;
//   display: grid;
//   place-items: center;
//   background: rgba(2, 2, 2, 0.72);
// }
//
// .about-overlay[hidden] {
//   display: none;
// }
//
// .about-card {
//   width: min(560px, 94vw);
//   display: grid;
//   gap: 10px;
//   padding: 18px 20px 14px;
//   border: 1px solid #343434;
//   border-radius: 10px;
//   background: linear-gradient(180deg, #0b0b0b 0%, #070707 100%);
//   box-shadow: 0 18px 60px rgba(0, 0, 0, 0.62);
// }
//
// .about-brand {
//   color: #ffffff;
//   font-size: 19px;
//   font-weight: 700;
//   letter-spacing: 1px;
// }
//
// .about-brand span {
//   color: #22d3ee;
// }
//
// .about-sub {
//   color: #8f8f8f;
//   font-size: 10.5px;
//   letter-spacing: 2px;
// }
//
// .about-grid {
//   display: grid;
//   gap: 7px;
//   margin-top: 4px;
// }
//
// .about-cell {
//   display: grid;
//   gap: 2px;
//   padding: 7px 10px;
//   border: 1px solid #232323;
//   border-radius: 6px;
//   background: #080808;
// }
//
// .about-cell span {
//   color: #8a8a8a;
//   font-size: 9.5px;
//   letter-spacing: 1.2px;
//   text-transform: uppercase;
// }
//
// .about-cell b {
//   color: #e4e4e4;
//   font-size: 11.5px;
//   font-weight: 500;
// }
//
// .about-help {
//   height: 34px;
//   border: 1px solid #2c6a77;
//   border-radius: 6px;
//   background: #0a1417;
//   color: #22d3ee;
//   font-size: 11.5px;
//   cursor: pointer;
// }
//
// .about-help:hover {
//   border-color: #3f97a8;
//   background: #0d1c20;
//   color: #9beef9;
// }
//
// .about-close {
//   height: 32px;
//   border: 1px solid #333333;
//   border-radius: 6px;
//   background: #0a0a0a;
//   color: #bdbdbd;
//   font-size: 11px;
//   letter-spacing: 1.2px;
//   cursor: pointer;
// }
//
// .about-close:hover {
//   border-color: #565656;
//   color: #ffffff;
// }
//
// .about-head {
//   display: grid;
//   gap: 4px;
// }
//
// .about-copy {
//   margin: 2px 0 0;
//   padding: 9px 11px;
//   border: 1px solid #1f1f1f;
//   border-radius: 7px;
//   background: #060606;
//   color: #bababa;
//   font-size: 10.8px;
//   line-height: 1.55;
// }
//
// .about-dev {
//   display: grid;
//   gap: 5px;
//   padding: 9px 11px;
//   border: 1px solid #2c6a77;
//   border-radius: 7px;
//   background: #081317;
// }
//
// .about-dev-label {
//   color: #22d3ee;
//   font-size: 9.5px;
//   font-weight: 700;
//   letter-spacing: 1.6px;
// }
//
// .about-dev p {
//   margin: 0;
//   color: #c7c7c7;
//   font-size: 10.8px;
//   line-height: 1.55;
// }
//
// .about-dev b {
//   color: #eefcff;
// }
//
// .about-actions {
//   display: grid;
//   grid-template-columns: minmax(0, 1fr) auto;
//   gap: 8px;
// }
//
// .about-actions .about-help,
// .about-actions .about-close {
//   margin: 0;
// }
//


// ############################################################################
// ## APPENDIX D - app/soc-forge-run.cs (console wrapper the backend runs behind)
// ############################################################################
// // soc-forge-run.exe — runs a console tool with a real (hidden) console attached.
// //
// // Why this exists: the flash engine only runs its command-line mode when the
// // process owns a real console window. Without one it falls back to its
// // full-screen interactive menu, which sits there forever waiting for a keypress.
// // Electron apps have no console, so every backend call used to land in that
// // menu and look like a frozen "connecting…" step.
// //
// // This shim drops any inherited console (including the pseudo-console a
// // terminal hands down), allocates a real one, hides its window, and starts the
// // tool attached to it. The parent's stdout/stderr pipes are kept so output
// // still streams live, and the tool's exit code is passed straight through.
// //
// // usage: soc-forge-run.exe <exe> [args...]
//
// using System;
// using System.Runtime.InteropServices;
// using System.Text;
//
// internal static class ShelbyRun
// {
//     private const int STD_INPUT_HANDLE = -10;
//     private const int STD_OUTPUT_HANDLE = -11;
//     private const int STD_ERROR_HANDLE = -12;
//
//     private const uint GENERIC_READ = 0x80000000;
//     private const uint GENERIC_WRITE = 0x40000000;
//     private const uint FILE_SHARE_READ = 0x00000001;
//     private const uint FILE_SHARE_WRITE = 0x00000002;
//     private const uint OPEN_EXISTING = 3;
//     private const uint FILE_ATTRIBUTE_NORMAL = 0x80;
//
//     private const uint STARTF_USESTDHANDLES = 0x00000100;
//     private const uint HANDLE_FLAG_INHERIT = 0x00000001;
//     private const int SW_HIDE = 0;
//     private const uint INFINITE = 0xFFFFFFFF;
//
//     [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
//     private struct STARTUPINFO
//     {
//         public int cb;
//         public string lpReserved;
//         public string lpDesktop;
//         public string lpTitle;
//         public int dwX;
//         public int dwY;
//         public int dwXSize;
//         public int dwYSize;
//         public int dwXCountChars;
//         public int dwYCountChars;
//         public int dwFillAttribute;
//         public int dwFlags;
//         public short wShowWindow;
//         public short cbReserved2;
//         public IntPtr lpReserved2;
//         public IntPtr hStdInput;
//         public IntPtr hStdOutput;
//         public IntPtr hStdError;
//     }
//
//     [StructLayout(LayoutKind.Sequential)]
//     private struct PROCESS_INFORMATION
//     {
//         public IntPtr hProcess;
//         public IntPtr hThread;
//         public int dwProcessId;
//         public int dwThreadId;
//     }
//
//     [StructLayout(LayoutKind.Sequential)]
//     private struct SECURITY_ATTRIBUTES
//     {
//         public int nLength;
//         public IntPtr lpSecurityDescriptor;
//         public bool bInheritHandle;
//     }
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern IntPtr GetStdHandle(int nStdHandle);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool FreeConsole();
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool AllocConsole();
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern IntPtr GetConsoleWindow();
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern uint GetFileType(IntPtr hFile);
//
//     [DllImport("user32.dll", SetLastError = true)]
//     private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
//
//     [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
//     private static extern IntPtr CreateFileW(string lpFileName, uint dwDesiredAccess, uint dwShareMode,
//         ref SECURITY_ATTRIBUTES lpSecurityAttributes, uint dwCreationDisposition, uint dwFlagsAndAttributes,
//         IntPtr hTemplateFile);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);
//
//     [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
//     private static extern bool CreateProcessW(string lpApplicationName, StringBuilder lpCommandLine,
//         IntPtr lpProcessAttributes, IntPtr lpThreadAttributes, bool bInheritHandles, uint dwCreationFlags,
//         IntPtr lpEnvironment, string lpCurrentDirectory, ref STARTUPINFO lpStartupInfo,
//         out PROCESS_INFORMATION lpProcessInformation);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);
//
//     [DllImport("kernel32.dll", SetLastError = true)]
//     private static extern bool CloseHandle(IntPtr hObject);
//
//     private static bool Debug { get { return Environment.GetEnvironmentVariable("SHELBY_RUN_DEBUG") == "1"; } }
//
//     private static void Trace(string text)
//     {
//         if (Debug) Console.Error.WriteLine("[shim] " + text);
//     }
//
//     private static string Quote(string value)
//     {
//         if (value.Length > 0 && value.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
//         var sb = new StringBuilder("\"");
//         for (var i = 0; i < value.Length; i++)
//         {
//             var backslashes = 0;
//             while (i < value.Length && value[i] == '\\') { backslashes++; i++; }
//             if (i == value.Length)
//             {
//                 sb.Append('\\', backslashes * 2);
//                 break;
//             }
//             if (value[i] == '"')
//             {
//                 sb.Append('\\', backslashes * 2 + 1);
//                 sb.Append('"');
//             }
//             else
//             {
//                 sb.Append('\\', backslashes);
//                 sb.Append(value[i]);
//             }
//         }
//         sb.Append('"');
//         return sb.ToString();
//     }
//
//     private static int Main(string[] argv)
//     {
//         if (argv.Length == 0)
//         {
//             Console.Error.WriteLine("soc-forge-run: no executable given");
//             return 2;
//         }
//
//         // Capture the parent's pipes before touching consoles: GetStdHandle
//         // starts reporting console handles once a console is attached.
//         var stdout = GetStdHandle(STD_OUTPUT_HANDLE);
//         var stderr = GetStdHandle(STD_ERROR_HANDLE);
//         Trace("stdoutType=" + GetFileType(stdout) + " stderrType=" + GetFileType(stderr));
//
//         // Drop whatever console we inherited. A pseudo-console handed down by a
//         // terminal is not good enough — the engine only takes its command-line
//         // path when the console has a real window.
//         FreeConsole();
//         var allocated = AllocConsole();
//         Trace("allocConsole=" + allocated + (allocated ? "" : " err=" + Marshal.GetLastWin32Error()));
//
//         var window = GetConsoleWindow();
//         if (window != IntPtr.Zero) ShowWindow(window, SW_HIDE);
//         Trace("consoleWindow=" + (window != IntPtr.Zero));
//
//         // The child reads from the console. This handle has to be inheritable,
//         // otherwise CreateProcess cannot pass it on and the engine gets an
//         // invalid stdin, which drops it into the menu again.
//         var inherit = new SECURITY_ATTRIBUTES();
//         inherit.nLength = Marshal.SizeOf(typeof(SECURITY_ATTRIBUTES));
//         inherit.bInheritHandle = true;
//         var stdin = CreateFileW("CONIN$", GENERIC_READ | GENERIC_WRITE,
//             FILE_SHARE_READ | FILE_SHARE_WRITE, ref inherit, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, IntPtr.Zero);
//         if (stdin == new IntPtr(-1))
//         {
//             Trace("conin failed err=" + Marshal.GetLastWin32Error());
//             stdin = GetStdHandle(STD_INPUT_HANDLE);
//         }
//         SetHandleInformation(stdin, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
//         Trace("stdinType=" + GetFileType(stdin));
//
//         var exe = argv[0];
//         var command = new StringBuilder(Quote(exe));
//         for (var i = 1; i < argv.Length; i++) command.Append(' ').Append(Quote(argv[i]));
//
//         var startup = new STARTUPINFO();
//         startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
//         startup.dwFlags = (int)STARTF_USESTDHANDLES;
//         startup.hStdInput = stdin;
//         startup.hStdOutput = stdout;
//         startup.hStdError = stderr;
//
//         // A bare name such as "cmd.exe" has to go through the Windows search
//         // path, which only happens when lpApplicationName is null.
//         var appName = exe.IndexOf('\\') >= 0 || exe.IndexOf('/') >= 0 ? exe : null;
//
//         PROCESS_INFORMATION info;
//         var ok = CreateProcessW(appName, command, IntPtr.Zero, IntPtr.Zero, true, 0,
//             IntPtr.Zero, null, ref startup, out info);
//         if (!ok)
//         {
//             var code = Marshal.GetLastWin32Error();
//             Console.Error.WriteLine("soc-forge-run: could not start " + exe + " (Win32 error " + code + ")");
//             return 3;
//         }
//
//         WaitForSingleObject(info.hProcess, INFINITE);
//
//         uint exitCode;
//         if (!GetExitCodeProcess(info.hProcess, out exitCode)) exitCode = 1;
//
//         CloseHandle(info.hThread);
//         CloseHandle(info.hProcess);
//         return unchecked((int)exitCode);
//     }
// }
//

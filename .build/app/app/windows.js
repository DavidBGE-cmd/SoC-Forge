'use strict'

const fs = require('fs')
const path = require('path')
const { app, BrowserWindow, screen, shell } = require('electron')

const DESIGN = { width: 1220, height: 652 }
const MIN_DESIGN = { width: 1024, height: 580 }
const MAX_SCALE = 1.35

function fitToDisplay () {
  const area = screen.getPrimaryDisplay().workArea
  const margin = area.width < 1500 || area.height < 900 ? 6 : 16
  const availableWidth = Math.max(800, area.width - margin * 2)
  const availableHeight = Math.max(560, area.height - margin * 2)
  const scale = Math.min(MAX_SCALE, availableWidth / DESIGN.width, availableHeight / DESIGN.height)
  const width = Math.round(DESIGN.width * scale)
  const height = Math.round(DESIGN.height * scale)
  return {
    scale,
    width,
    height,
    minWidth: Math.max(640, Math.round(MIN_DESIGN.width * scale)),
    minHeight: Math.max(480, Math.round(MIN_DESIGN.height * scale)),
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
  }
}

class WindowManager {
  constructor ({ root, preload, settings, logger, isPackaged }) {
    this.root = root
    this.preload = preload
    this.settings = settings
    this.logger = logger
    this.isPackaged = isPackaged
    this.main = null
    this.about = null
  }

  send (channel, payload) {
    if (this.main && !this.main.isDestroyed()) this.main.webContents.send(channel, payload)
  }

  createMain (argv) {
    const shotArg = argv.find((value) => value.startsWith('--screenshot='))
    const audit = argv.some((value) => value === '--ui-audit' || value.startsWith('--ui-audit='))
    const fit = fitToDisplay()
    const bounds = shotArg || audit
      ? { width: DESIGN.width, height: DESIGN.height, x: 0, y: 0, scale: 1 }
      : fit

    this.main = new BrowserWindow({
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      useContentSize: true,
      minWidth: bounds.minWidth || MIN_DESIGN.width,
      minHeight: bounds.minHeight || MIN_DESIGN.height,
      frame: false,
      show: false,
      backgroundColor: '#050817',
      title: `SoC-Forge v${app.getVersion()}`,
      webPreferences: {
        preload: this.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        zoomFactor: bounds.scale,
      },
    })

    const windowState = this.settings.get().window
    if (!shotArg && !audit && windowState && windowState.maximized) this.main.maximize()

    this.main.loadFile(path.join(this.root, 'renderer', 'index.html'), {
      query: {
        audit: audit ? '1' : '0',
        demo: '0',
      },
    })

    this.main.once('ready-to-show', () => {
      if (shotArg || audit) return
      this.main.webContents.setZoomFactor(bounds.scale)
      this.main.show()
    })

    this.main.on('maximize', () => this.send('win:state', { maximized: true }))
    this.main.on('unmaximize', () => this.send('win:state', { maximized: false }))
    this.main.on('close', () => {
      if (shotArg || audit) return
      try {
        const current = this.main.getNormalBounds()
        this.settings.saveWindow(current, this.main.isMaximized())
      } catch (error) {
        this.logger.write('ERROR', `Could not save window bounds: ${error.message}`)
      }
    })
    this.main.on('closed', () => {
      this.main = null
      if (this.about && !this.about.isDestroyed()) this.about.close()
    })

    this.main.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) shell.openExternal(url)
      return { action: 'deny' }
    })
    this.main.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('file:')) {
        event.preventDefault()
        if (/^https?:/i.test(url)) shell.openExternal(url)
      }
    })

    if (shotArg) this.captureScreenshot(shotArg, argv)
    if (audit) this.runUiAudit(argv)
    return this.main
  }

  async waitForReady (webContents, timeoutMs = 15000) {
    const started = Date.now()
    while (Date.now() - started < timeoutMs) {
      try {
        const ready = await webContents.executeJavaScript('window.__shelbyReady === true')
        if (ready) {
          await webContents.executeJavaScript('document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true')
          return true
        }
      } catch {
        /* The page may still be loading. */
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return false
  }

  async captureScreenshot (shotArg, argv) {
    this.main.webContents.once('did-finish-load', async () => {
      await this.waitForReady(this.main.webContents)
      try {
        const raw = shotArg.split('=').slice(1).join('=')
        const out = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw)
        fs.mkdirSync(path.dirname(out), { recursive: true })
        const viewportArg = argv.find((value) => value.startsWith('--viewport='))
        const viewport = (viewportArg ? viewportArg.split('=')[1] : '1354x708').split('x').map(Number)
        const width = viewport[0] || 1354
        const height = viewport[1] || 708
        try {
          this.main.webContents.debugger.attach('1.3')
          await this.main.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
            width,
            height,
            deviceScaleFactor: 1,
            mobile: false,
          })
          await new Promise((resolve) => setTimeout(resolve, 900))
          const capture = async (file) => {
            const image = await this.main.webContents.debugger.sendCommand('Page.captureScreenshot', {
              format: 'png',
              fromSurface: true,
            })
            fs.writeFileSync(file, Buffer.from(image.data, 'base64'))
            console.log('screenshot:', file, `${width}x${height}`)
          }
          if (argv.includes('--screenshot-tabs')) {
            const tabs = await this.main.webContents.executeJavaScript(
              "Array.from(document.querySelectorAll('.tabs .tab')).map((button) => button.innerText.trim())"
            )
            const directory = path.dirname(out)
            const extension = path.extname(out) || '.png'
            const stem = path.basename(out, extension)
            for (const tab of tabs) {
              await this.main.webContents.executeJavaScript(
                "(() => { const label = " + JSON.stringify(tab) + "; const button = Array.from(document.querySelectorAll('.tabs .tab')).find((item) => item.innerText.trim() === label); if (button) button.click(); return Boolean(button); })()"
              )
              await new Promise((resolve) => setTimeout(resolve, 2500))
              const slug = tab.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
              await capture(path.join(directory, `${stem}-${slug}${extension}`))
            }
            await this.main.webContents.executeJavaScript(
              "(() => { const button = document.querySelector('.tabs .tab'); if (button) button.click(); return true; })()"
            )
            await new Promise((resolve) => setTimeout(resolve, 700))
            await capture(out)
          } else {
            await capture(out)
          }
        } catch (error) {
          const image = await this.main.webContents.capturePage()
          fs.writeFileSync(out, image.toPNG())
          console.log('screenshot (window):', out, image.getSize(), String(error.message || error))
        }
      } catch (error) {
        console.error('screenshot failed:', error)
      }
      BrowserWindow.getAllWindows().forEach((window) => window.destroy())
      require('electron').app.quit()
    })
  }

  async runUiAudit (argv = []) {
    const consoleErrors = []
    this.main.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      if (Number(level) >= 2) {
        consoleErrors.push({
          level: Number(level),
          message: String(message || '').slice(0, 600),
          line,
          source: String(sourceId || '').slice(0, 240),
        })
      }
    })

    const equalsArg = argv.find((value) => value.startsWith('--ui-audit='))
    const index = argv.indexOf('--ui-audit')
    const next = index >= 0 ? argv[index + 1] : ''
    const raw = equalsArg
      ? equalsArg.split('=').slice(1).join('=')
      : (next && !next.startsWith('--') ? next : path.join(process.cwd(), 'ui-audit.json'))
    const output = path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw)

    this.main.webContents.once('did-finish-load', async () => {
      await this.waitForReady(this.main.webContents)
      await new Promise((resolve) => setTimeout(resolve, 400))
      let audit
      try {
        audit = await this.main.webContents.executeJavaScript(`(async () => {
          const visible = (element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          };
          const clean = (element) => (element.innerText || element.textContent || '').replace(/\\s+/g, ' ').trim();
          const box = (element) => {
            const rect = element.getBoundingClientRect();
            return { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) };
          };
          const tabs = Array.from(document.querySelectorAll('.tabs .tab')).map(clean);
          const actions = Array.from(document.querySelectorAll('.actions .action-button')).map(clean);
          const optionInputs = Array.from(document.querySelectorAll('#optionsPanel input[type="checkbox"]'));
          const options = optionInputs.map((input) => {
            const label = input.closest('label');
            const labelText = label ? label.querySelector('.option-label') : null;
            const note = label ? label.querySelector('.option-note') : null;
            return {
              label: labelText ? clean(labelText) : '',
              note: note ? clean(note) : '',
              disabled: input.disabled,
              checked: input.checked,
              title: label ? String(label.getAttribute('title') || '') : '',
            };
          });
          const aboutVisible = Array.from(document.querySelectorAll('[data-act="about-open"]')).filter(visible);
          const aboutInTabs = document.querySelectorAll('.tabs [data-act="about-open"], .operations-panel [data-act="about-open"], .statusbar [data-act="about-open"]').length;
          const workspace = document.querySelector('.workspace');
          const workspaceBox = workspace ? box(workspace) : null;
          const inScroller = (element) => {
            let node = element.parentElement;
            while (node && node !== document.body) {
              const style = getComputedStyle(node);
              if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
                const outer = node.getBoundingClientRect();
                const inner = element.getBoundingClientRect();
                if (inner.left >= outer.left - 1 && inner.right <= outer.right + 1) return true;
              }
              node = node.parentElement;
            }
            return false;
          };
          const measure = () => {
            const controls = Array.from(document.querySelectorAll('.workspace button, .workspace select, .workspace input')).filter(visible);
            const outside = workspaceBox ? controls.filter((element) => {
              const current = box(element);
              const beyond = current.x < workspaceBox.x - 1 || current.y < workspaceBox.y - 1 ||
                current.x + current.w > workspaceBox.x + workspaceBox.w + 1 ||
                current.y + current.h > workspaceBox.y + workspaceBox.h + 1;
              return beyond && !inScroller(element);
            }).map((element) => ({ tag: element.tagName, cls: String(element.className), text: clean(element).slice(0, 60), box: box(element) })).slice(0, 20) : [];
            const clipped = Array.from(document.querySelectorAll('button, .tab, .option-label, .field-label, .brand-name, .brand-subtitle, .actions .action-button'))
              .filter(visible)
              .filter((element) => !element.closest('.terminal') && !element.closest('.table-wrap'))
              .filter((element) => element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1)
              .map((element) => ({ tag: element.tagName, cls: String(element.className), text: clean(element).slice(0, 80), sw: element.scrollWidth, cw: element.clientWidth, sh: element.scrollHeight, ch: element.clientHeight }))
              .slice(0, 20);
            const groups = [
              Array.from(document.querySelectorAll('.actions .action-button')).filter(visible),
              Array.from(document.querySelectorAll('.tabs .tab')).filter(visible),
              Array.from(document.querySelectorAll('#optionsPanel .option')).filter(visible),
              Array.from(document.querySelectorAll('.config-row > .panel')).filter(visible),
            ];
            const overlaps = [];
            for (const group of groups) {
              for (let first = 0; first < group.length; first++) {
                for (let second = first + 1; second < group.length; second++) {
                  const a = group[first].getBoundingClientRect();
                  const b = group[second].getBoundingClientRect();
                  if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) {
                    overlaps.push({ first: clean(group[first]).slice(0, 40), second: clean(group[second]).slice(0, 40) });
                  }
                }
              }
            }
            const disabledWithoutReason = Array.from(document.querySelectorAll('.workspace button')).filter(visible)
              .filter((element) => element.disabled && !String(element.getAttribute('title') || '').trim() && !String(element.getAttribute('aria-label') || '').trim())
              .map((element) => ({ text: clean(element).slice(0, 60), cls: String(element.className) })).slice(0, 20);
            return {
              clipped,
              overlaps: overlaps.slice(0, 20),
              outside,
              disabledWithoutReason,
              overflow: {
                scrollWidth: document.documentElement.scrollWidth,
                clientWidth: document.documentElement.clientWidth,
                scrollHeight: document.documentElement.scrollHeight,
                clientHeight: document.documentElement.clientHeight,
              },
            };
          };
          const initial = measure();
          const perTab = [];
          const tabButtons = Array.from(document.querySelectorAll('.tabs .tab'));
          for (const tabButton of tabButtons) {
            tabButton.click();
            await new Promise((resolve) => setTimeout(resolve, 180));
            perTab.push({ tab: clean(tabButton), ...measure() });
          }
          if (tabButtons[0]) tabButtons[0].click();
          await new Promise((resolve) => setTimeout(resolve, 180));
          const images = Array.from(document.querySelectorAll('img')).map((element) => element.getAttribute('src'));
          const sidebar = document.querySelectorAll('#sidebar, .sidebar, #nav').length;
          const version = clean(document.querySelector('.brand-version') || document.createElement('span'));
          const debug = window.__shelby || null;
          return {
            ready: window.__shelbyReady === true,
            tabs,
            actions,
            options,
            optionsCheckboxes: optionInputs.length,
            connectionLabels: Array.from(document.querySelectorAll('#connTypes .mini-mode')).map(clean),
            connectionActive: document.querySelectorAll('#connTypes .mini-mode.active').length,
            flashLabels: Array.from(document.querySelectorAll('#flashMethods .mode-button')).map(clean),
            flashActive: document.querySelectorAll('#flashMethods .mode-button.active').length,
            allCheckboxes: document.querySelectorAll('input[type="checkbox"]').length,
            aboutButtons: aboutVisible.map(clean),
            aboutInTabs,
            images,
            sidebar,
            version,
            overflow: initial.overflow,
            clipped: initial.clipped,
            overlaps: initial.overlaps,
            outside: initial.outside,
            disabledWithoutReason: initial.disabledWithoutReason,
            perTab,
            fontFamily: getComputedStyle(document.body).fontFamily,
            fontSize: getComputedStyle(document.body).fontSize,
            viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
            state: debug ? {
              connection: debug.state ? debug.state.connection : null,
              ports: debug.state && debug.state.ports ? debug.state.ports.length : null,
              gptEntries: debug.state && debug.state.gpt ? debug.state.gpt.entries.length : null,
              tab: debug.state ? debug.state.tab : null,
              busy: debug.state ? debug.state.busy : null,
            } : null,
          };
        })()`)
      } catch (error) {
        audit = { error: String(error.message || error) }
      }

      const expectedTabs = ['MEDIATEK', 'ADB', 'FASTBOOT', 'GSI FLASH', 'Flashtool', 'Main Unlock', 'Root & Unroot', 'Meta Mode']
      const expectedActions = ['READFLASH', 'FORMAT', 'AUTHBYPASS', 'REBOOT', 'READSLOTS', 'FLASH']
      const expectedOptions = ['Read Info', 'Auto Reboot']
      const expectedConn = ['Auto', 'Preloader', 'BROM']
      const expectedFlash = ['Download only', 'Firmware upgrade', 'Format + Download']
      const optionLabels = Array.isArray(audit.options) ? audit.options.map((option) => option.label) : []
      const perTab = Array.isArray(audit.perTab) ? audit.perTab : []
      const tabProblems = perTab.map((entry) => {
        const overflow = entry.overflow || {}
        return {
          tab: entry.tab,
          clipped: entry.clipped || [],
          overlaps: entry.overlaps || [],
          outside: entry.outside || [],
          disabledWithoutReason: entry.disabledWithoutReason || [],
          overflow,
          overflowBad: !overflow.clientWidth || overflow.scrollWidth > overflow.clientWidth + 1 || overflow.scrollHeight > overflow.clientHeight + 1,
        }
      }).filter((entry) => entry.clipped.length || entry.overlaps.length || entry.outside.length || entry.disabledWithoutReason.length || entry.overflowBad)
      const checks = {
        ready: audit.ready === true && !audit.error,
        tabs: JSON.stringify(audit.tabs) === JSON.stringify(expectedTabs),
        actions: JSON.stringify(audit.actions) === JSON.stringify(expectedActions),
        options: JSON.stringify(optionLabels) === JSON.stringify(expectedOptions),
        optionsCheckboxes: audit.optionsCheckboxes === 2,
        connectionTypes: JSON.stringify(audit.connectionLabels) === JSON.stringify(expectedConn) && audit.connectionActive === 1,
        flashMethods: JSON.stringify(audit.flashLabels) === JSON.stringify(expectedFlash) && audit.flashActive === 1,
        aboutOnce: Array.isArray(audit.aboutButtons) && audit.aboutButtons.length === 1 && audit.aboutInTabs === 0,
        noImages: Array.isArray(audit.images) && audit.images.length === 0,
        noSidebar: audit.sidebar === 0,
        version: String(audit.version || '') === `v${app.getVersion()}`,
        noHorizontalOverflow: Boolean(audit.overflow) && audit.overflow.scrollWidth <= audit.overflow.clientWidth + 1,
        noVerticalOverflow: Boolean(audit.overflow) && audit.overflow.scrollHeight <= audit.overflow.clientHeight + 1,
        noClipping: Array.isArray(audit.clipped) && audit.clipped.length === 0,
        noOverlap: Array.isArray(audit.overlaps) && audit.overlaps.length === 0,
        noControlsOutside: Array.isArray(audit.outside) && audit.outside.length === 0,
        disabledReasons: Array.isArray(audit.disabledWithoutReason) && audit.disabledWithoutReason.length === 0,
        consoleClean: consoleErrors.length === 0,
        allTabsVisited: perTab.length === 8,
        allTabsClean: perTab.length === 8 && tabProblems.length === 0,
      }
      const record = {
        app: 'SoC-Forge',
        version: app.getVersion(),
        auditAt: new Date().toISOString(),
        electron: process.versions.electron,
        output,
        checks,
        pass: Object.values(checks).every(Boolean),
        consoleErrors,
        tabProblems,
        ...audit,
      }
      try {
        fs.mkdirSync(path.dirname(output), { recursive: true })
        fs.writeFileSync(output, JSON.stringify(record, null, 2), 'utf8')
        console.log('UI_AUDIT_FILE:' + output)
      } catch (error) {
        console.error('UI audit could not be written:', error.message)
      }
      console.log('UI_AUDIT:' + JSON.stringify(record))
      BrowserWindow.getAllWindows().forEach((window) => window.destroy())
      require('electron').app.quit()
    })
  }

  openAbout () {
    if (this.about && !this.about.isDestroyed()) {
      this.about.focus()
      return this.about
    }
    if (!this.main) return null
    const parentBounds = this.main.getBounds()
    const area = screen.getDisplayMatching(parentBounds).workArea
    const width = Math.min(560, Math.max(360, area.width - 32))
    const height = Math.min(640, Math.max(360, area.height - 32))
    this.about = new BrowserWindow({
      width,
      height,
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      parent: this.main,
      modal: true,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      show: false,
      backgroundColor: '#050817',
      title: 'About SoC-Forge',
      webPreferences: {
        preload: this.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    })
    this.about.loadFile(path.join(this.root, 'renderer', 'about.html'))
    this.about.once('ready-to-show', () => this.about.show())
    this.about.on('closed', () => { this.about = null })
    this.about.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) shell.openExternal(url)
      return { action: 'deny' }
    })
    this.about.webContents.on('will-navigate', (event, url) => {
      if (!url.startsWith('file:')) {
        event.preventDefault()
        if (/^https?:/i.test(url)) shell.openExternal(url)
      }
    })
    return this.about
  }

  closeAbout () {
    if (this.about && !this.about.isDestroyed()) this.about.close()
  }
}

module.exports = { WindowManager, fitToDisplay, DESIGN, MIN_DESIGN, MAX_SCALE }

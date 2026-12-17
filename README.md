# SoC-Forge — Portable

Device-servicing toolkit for MTK, Unisoc and Qualcomm. Build the portable folder once, then copy it anywhere and run the exe.
<div align="center">
  <img src="SoC-Forge.png" width="100%" alt="SoC-Forge — toolkit for MTK, Unisoc and Qualcomm">
</div>

MTK · Unisoc · Qualcomm Device Toolkit

Version 3.0.1.0

---

## Build and run

The checked-in `Tool` directory contains the app archive and device tools, but
not the Electron launcher. With Node.js 22.12+ and npm installed, run these
commands from the project root to build the portable app:

```powershell
npm install
npm run build:portable
```

`npm install` downloads the pinned Electron runtime; the build then creates
`dist\SoC-Forge\SoC-Forge.exe`. Copy the entire
`dist\SoC-Forge` folder to the target PC; do not copy the executable
by itself. The build does not install drivers or connect to a phone.

The build will not overwrite an existing output folder. Remove that generated
folder before rebuilding.

## Tool Interface & Features

The `Tool\resources` directory contains `app.asar`, the MediaTek backend, ADB,
fastboot and the driver installers. The build adds the Electron runtime around
those files.

## Running it

Double-click `dist\SoC-Forge\SoC-Forge.exe`.

Windows may ask for administrator rights — the flash engine needs raw USB access to
the phone. Approve it.

**First time on a machine: press `Drivers`** in the title bar, next to About.
One administrator prompt installs three packages, in order:

1. **MediaTek SP driver** — the VCOM port driver (`usb2ser` / `cdc-acm`) behind the
   preloader and DA handshakes, plus Android WinUSB for ADB.
2. **Penumbra WinUSB pack** — `antumbra.exe` talks to the phone through WinUSB
   directly, so the device node has to be bound to it. This stages those bindings
   for the six MediaTek ids `0E8D:0003 / 2000 / 2001 / 20FF / 3000 / 6000`.
3. **BROM port package** — the Transsion preloader/BROM driver.

The log then states plainly what is installed: port driver, ADB, and how many of the
six MediaTek WinUSB ids are staged. If everything is already there, the button
returns in under a second without touching anything.

Plug the phone in **after** the drivers are in, so Windows binds them on the first
handshake.

## Using it

1. **Scatter & Preloader** — pick the MediaTek scatter file from the firmware folder.
   The table fills with every partition in that scatter.
2. Set **DA** (download agent) and **Auth** if your firmware folder has them.
3. **Connection** — leave on Auto. Preloader forces a preloader handshake, BROM talks
   to the bootrom directly.
4. Turn the phone off, hold the volume keys and plug USB in — the tool waits for the
   device on its own.
5. Press **READ INFO** first. Nothing is written until you press a write action.

Flash buttons:

| button | what it writes |
|---|---|
| Download only | ticked partitions only — preloader and userdata stay untouched |
| Firmware upgrade | whole firmware including preloader and the scatter's userdata image when present; may overwrite user data |
| Format + Download | whole firmware, then wipes userdata and cache |

## Source

`Source\SoC-Forge-Source.js` is the complete source in one file: shared rules,
main process, then the interface, then the markup and stylesheets as appendices.
Each section is labelled with the file it comes from and keeps its own scope, so
the file passes `node --check` and reads like a normal module tree.

The portable build copies `Tool\resources\app.asar` unchanged; the renderer and
application sources in `.build\app` must be included in that archive before a
new portable build. `Source\SoC-Forge-Source.js` is the complete reading copy.

## Notes

- Settings, recent files and logs remain in `%APPDATA%\Shelby Recovery Tool` to
  preserve existing user data after the rebrand.
- The log panel can save to a file at any time.
- STOP cancels the running job immediately.
# SoC-Forge
# SoC-Forge
# SoC-Forge

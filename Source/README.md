# Source

One file: `SoC-Forge-Source.js`

Contents, in load order:

| section | files |
|---|---|
| Shared rules | antumbra command whitelist, connection states, GPT helpers, validation |
| Main process | entry point, windows, IPC handlers, job runner, backend inspection, port probe, ADB/fastboot, scatter parser, settings, logger, preload bridge |
| Interface | state, render bus, formatting, log panel, settings, scatter loading, action plans, GPT, dialogs, jobs, device, ADB, operations, views, actions, about, start-up |
| Appendices | `index.html`, `about.html`, `styles.css` verbatim |

Every module keeps its own scope inside a named wrapper and is labelled with the
file it came from, so the listing reads like the real tree. Imports and requires
are left out — this file has no module system.

`node --check SoC-Forge-Source.js` passes.

The same code, unmerged, lives in the working project folder the tool was built
from. This file is the reading copy.

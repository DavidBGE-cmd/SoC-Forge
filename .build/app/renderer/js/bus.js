'use strict'

/* Tiny render bus. Modules call these hooks after state changes; main.js
   assigns the concrete view functions once at startup. Keeping the hooks in
   one object avoids circular imports between operations and views. */

export const bus = {
  render: () => {},
  renderTab: () => {},
  renderTable: () => {},
  renderActions: () => {},
  renderStatus: () => {},
  renderDevice: () => {},
  renderPorts: () => {},
  renderFiles: () => {},
  renderOptions: () => {},
  renderNotice: () => {},
  renderOperation: () => {},
  hint: () => {},
}

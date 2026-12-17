(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.ShelbyConnection = factory()
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict'

  const STATES = {
    NOT_CONNECTED: 'NOT CONNECTED',
    WAITING: 'WAITING FOR DEVICE',
    PORT_DETECTED: 'PORT DETECTED',
    CONNECTING: 'CONNECTING',
    HANDSHAKING: 'HANDSHAKING',
    CONNECTED: 'CONNECTED',
    DISCONNECTED: 'DISCONNECTED',
    HANDSHAKE_FAILED: 'HANDSHAKE FAILED',
    AUTH_REQUIRED: 'AUTH REQUIRED',
    UNSUPPORTED_DEVICE: 'UNSUPPORTED DEVICE',
    OPERATION_RUNNING: 'OPERATION RUNNING',
    OPERATION_FAILED: 'OPERATION FAILED',
    OPERATION_COMPLETED: 'OPERATION COMPLETED',
  }

  const VERIFIED_STATES = new Set([STATES.CONNECTED, STATES.OPERATION_RUNNING, STATES.OPERATION_COMPLETED])
  const ATTENTION_STATES = new Set([
    STATES.NOT_CONNECTED,
    STATES.DISCONNECTED,
    STATES.HANDSHAKE_FAILED,
    STATES.AUTH_REQUIRED,
    STATES.UNSUPPORTED_DEVICE,
    STATES.OPERATION_FAILED,
  ])

  function isBusy (state) {
    return state === STATES.WAITING || state === STATES.CONNECTING || state === STATES.HANDSHAKING || state === STATES.OPERATION_RUNNING
  }

  function isVerified (state) {
    return VERIFIED_STATES.has(state)
  }

  function findPort (ports, id) {
    if (!Array.isArray(ports) || !id) return null
    return ports.find((port) => port.id === id) || null
  }

  function chooseDefaultPort (ports) {
    if (!Array.isArray(ports) || !ports.length) return ''
    const mtk = ports.find((port) => port.mtk)
    return (mtk || ports[0]).id
  }

  function deriveProbeState ({ ports, selectedPort, current, verifiedPort }) {
    const list = Array.isArray(ports) ? ports : []
    if (!list.length) return { state: STATES.NOT_CONNECTED, port: null }
    const selected = findPort(list, selectedPort) || findPort(list, chooseDefaultPort(list))
    if (!selected) return { state: STATES.NOT_CONNECTED, port: null }
    if (!selected.mtk) return { state: STATES.UNSUPPORTED_DEVICE, port: selected }
    if (current === STATES.CONNECTED && verifiedPort && selected.id === verifiedPort) {
      return { state: STATES.CONNECTED, port: selected }
    }
    return { state: STATES.PORT_DETECTED, port: selected }
  }

  function classifyFailure (lines, options = {}) {
    const text = (Array.isArray(lines) ? lines : [lines]).join('\n').toLowerCase()
    if (/auth|authentication|sla|daa|signer|signature/.test(text)) return STATES.AUTH_REQUIRED
    if (options.handshake && /handshake|timeout|timed out|no device|not found|brom|preloader/.test(text)) {
      return STATES.HANDSHAKE_FAILED
    }
    if (/unsupported|unknown chip|not supported/.test(text)) return STATES.UNSUPPORTED_DEVICE
    if (options.handshake) return STATES.HANDSHAKE_FAILED
    if (/disconnect|device removed|usb.*(lost|gone)|pipe/.test(text)) return STATES.DISCONNECTED
    return STATES.OPERATION_FAILED
  }

  function statusTone (state) {
    if (state === STATES.CONNECTED) return 'ok'
    if (state === STATES.OPERATION_COMPLETED) return 'ok'
    if (state === STATES.WAITING || state === STATES.OPERATION_RUNNING || state === STATES.CONNECTING || state === STATES.HANDSHAKING) return 'busy'
    if (state === STATES.PORT_DETECTED) return 'detected'
    if (ATTENTION_STATES.has(state)) return 'bad'
    return 'idle'
  }

  function canStartDestructive (state) {
    return state === STATES.CONNECTED
  }

  return {
    STATES,
    isBusy,
    isVerified,
    findPort,
    chooseDefaultPort,
    deriveProbeState,
    classifyFailure,
    statusTone,
    canStartDestructive,
  }
})

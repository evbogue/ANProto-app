import assert from 'node:assert/strict'
import { chromium as playwright } from '../../shared/node_modules/playwright/index.mjs'

// The app also dials public relays over WebSocket and WebRTC, which request
// routing does not cover. Test posts must never leave this machine, so browser
// tests take `chromium` from here instead of from Playwright.
const isolation = ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp']
const relays = ['wss://pub.wiredove.net/', 'wss://apds.anproto.com/', 'wss://apds.wiredove.net/']

export const chromium = {
  async launch(options = {}) {
    const browser = await playwright.launch({ ...options, args: [...(options.args || []), ...isolation] })
    try {
      const probe = await browser.newPage()
      const reached = await probe.evaluate(urls => Promise.all(urls.map(url => new Promise(done => {
        const socket = new WebSocket(url)
        socket.onopen = () => { socket.close(); done(url) }
        socket.onerror = () => done(null)
      }))), relays)
      assert.deepEqual(reached.filter(Boolean), [], 'public relays must be unreachable')
      await probe.close()
      return browser
    } catch (error) { await browser.close(); throw error }
  },
}

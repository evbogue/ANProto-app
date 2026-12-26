// Run against a throwaway standalone ANProto App with SITE_FEED_AUTHOR and a
// disposable local APDS store (see docs/RUNTIME_OPERATIONS.md). The browser
// cannot send requests to public relays and all signing keys are disposable.
const assert = require('node:assert/strict')
const path = require('node:path')
const root = path.resolve(__dirname, '../..')
const { seedBrowserIdentity } = require('./fixtures/browser-identity.cjs')
const { chromium } = require('playwright')
const origin = new URL(process.env.WIREDOVE_TEST_APP_ORIGIN || 'http://127.0.0.1:8796')
assert.equal(origin.protocol, 'http:')
assert.equal(origin.hostname, '127.0.0.1', 'Use a disposable loopback app and APDS instance only')
const url = origin.origin
;(async () => {
  const { an } = await import(path.join(root, 'shared/vendor/anproto/an.js'))
  const { default: nacl } = await import(path.join(root, 'shared/vendor/anproto/lib/nacl-fast-es.js'))
  const { yaml } = await import(path.join(root, 'shared/vendor/apds/yaml.js'))
  const { createProtocol } = await import(path.join(root, 'shared/client/protocol.js'))
  nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
  const protocol = createProtocol({ an, yaml })
  const ownKey = await an.gen()
  const stranger = await protocol.compose(await an.gen(), 'Stranger not followed', {name:'Stranger'})
  const seeded = await fetch(url+'/api/application', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(stranger) })
  assert.equal(seeded.ok,true,await seeded.text())
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WIREDOVE_TEST_CHROMIUM })
  try {
    const context = await browser.newContext({ viewport: { width: 1030, height: 850 } })
    let hold, fail
    const receipts = []
    const errors = []
    await context.routeWebSocket(/.*/, ws => ws.close())
    await context.route('**/*', async route => {
      const request = route.request(), address = request.url()
      if (address.startsWith(url+'/')) {
        if (new URL(address).pathname === '/api/application' && request.method() === 'POST') {
          const signed = request.postDataJSON()
          receipts.push(signed)
          if (hold) {
            await hold
            if (fail) return route.fulfill({json:{saved:true,id:signed.id,relayed:false,relayError:'Simulated relay delay'}})
          }
        }
        return route.continue()
      }
      return route.abort()
    })
    const page = await context.newPage()
    page.on('pageerror', e => { errors.push(e.message); console.error(e) })
    await seedBrowserIdentity(context, url, ownKey)
    await context.addCookies([{name:'anproto-app',value:'1',url}])
    await page.goto(url)
    await page.getByText('Stranger not followed',{exact:true}).waitFor()
    await page.getByRole('button',{name:'Following',exact:true}).click()
    const strangerCard = page.getByText('Stranger not followed',{exact:true})
    await strangerCard.waitFor({state:'hidden'})
    let release
    const topReady = page.waitForRequest(request => new URL(request.url()).pathname === '/api/application' && request.method() === 'POST')
    hold = new Promise(resolve => { release = resolve })
    await page.getByPlaceholder('Write a post…').fill('Own local parent')
    await page.getByRole('button',{name:'Preview',exact:true}).click()
    await page.getByRole('button',{name:'Skip',exact:true}).click()
    await page.getByRole('button',{name:'Publish',exact:true}).click()
    const topId = (await topReady).postDataJSON().id
    const top = page.locator('[data-post-id]').filter({hasText:'Own local parent'})
    await top.getByText('Sending…',{exact:true}).waitFor({timeout:5000})
    assert.equal(await top.count(),1)
    release(); hold = undefined
    await top.getByText('Sending…',{exact:true}).waitFor({state:'hidden'})
    await top.getByRole('button',{name:'Reply',exact:true}).click()
    await page.getByPlaceholder(/^Reply to /).fill('Own local reply')
    await top.getByRole('button',{name:'Preview',exact:true}).click()
    const replyReady = page.waitForRequest(request => new URL(request.url()).pathname === '/api/application' && request.method() === 'POST')
    hold = new Promise(resolve => { release = resolve })
    fail = true
    await top.getByRole('button',{name:'Publish',exact:true}).click()
    const replyRecord = (await replyReady).postDataJSON()
    const verified = await protocol.verify(replyRecord.signature,replyRecord.content)
    assert.equal(verified.parsed.reply,topId)
    await top.getByText('Own local reply',{exact:true}).waitFor({timeout:5000})
    await top.getByText('Sending…',{exact:true}).waitFor({timeout:5000})
    release()
    await top.getByRole('button',{name:'Retry delivery',exact:true}).waitFor()
    hold = undefined
    fail = false
    await page.reload()
    await top.getByText('Own local reply',{exact:true}).waitFor({timeout:5000})
    await top.getByRole('button',{name:'Retry delivery',exact:true}).click()
    await top.getByRole('button',{name:'Retry delivery',exact:true}).waitFor({state:'hidden'})
    assert.deepEqual(receipts.at(-1),replyRecord)
    assert.equal(await page.getByText('Own local reply',{exact:true}).count(),1)
    assert.equal(errors.length,0)
    console.log('Pass: Following without follows, optimistic top-level and inline reply, failure + reload + exact retry without duplicates.')
  } finally { await browser.close() }
})().catch(error => { console.error(error); process.exitCode=1 })

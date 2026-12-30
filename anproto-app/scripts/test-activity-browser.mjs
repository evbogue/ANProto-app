// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-activity-browser.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { seedBrowserIdentity } from '../../shared/tests/fixtures/browser-identity.cjs'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { createProtocol } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'
nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'activity-'))
let relay, app, browser
try {
  relay = await launchAPDS(join(dir, 'apds'))
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  const origin = 'http://127.0.0.1:' + port
  const protocol = createProtocol({ an, yaml })
  const author = await an.gen()
  const replier = await an.gen()
  // Forbid outbound HTTP from the test server; signed fixture posts may only
  // be delivered to the disposable loopback relay.
  const localOnly = `const original = globalThis.fetch;
    globalThis.fetch = (input, options) => {
      if (new URL(input instanceof Request ? input.url : input).hostname !== '127.0.0.1') {
        throw Error('Non-local network access in activity fixture');
      }
      return original(input, { ...options, redirect: 'error' });
    };`
  app = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(localOnly), 'serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app'),
    // Use verified HTTP records; the preview test does not exercise WebSocket sync.
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
    SITE_FEED_AUTHOR: author.slice(0, 44), PUBLIC_SHARE_ORIGIN: origin,
    APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'), APDS_ALTERNATE_RELAY_URL: '',
  } })
  await new Promise((ready, fail) => {
    let logs = ''
    const timeout = setTimeout(() => fail(Error('App startup timed out: ' + logs)), 10000)
    app.stderr.on('data', chunk => { logs += chunk })
    app.stdout.on('data', chunk => {
      logs += chunk
      if (logs.includes('ANProto App listening on 127.0.0.1:' + port)) { clearTimeout(timeout); ready() }
    })
    app.once('error', error => { clearTimeout(timeout); fail(error) })
    app.once('exit', code => { clearTimeout(timeout); fail(Error('App exited: ' + code + '\n' + logs)) })
  })
  async function deliver({ id, signature, content }) {
    const r = await fetch(origin + '/api/application', { method: 'POST', body: JSON.stringify({ id, signature, content }) })
    assert.ok(r.ok, await r.text())
    return id
  }
  async function publish(key, body, meta) {
    return deliver(await protocol.compose(key, body, meta))
  }
  const root = await publish(author, 'My **original** post', {name:'Writer'})
  const reply = await publish(replier, 'Can I try this on my **phone**?', {name:'Reader', reply:root,replyto:author.slice(0,44)})
  await publish(replier, 'A useful discussion', {name:'Reader',type:'quote',target:root})
  await publish(replier, '', {name:'Reader',type:'repost',target:root,active:true})
  await publish(replier, '', {name:'Reader',type:'reaction',target:root,emoji:'👍',active:true})
  await publish(replier, '', {name:'Reader',type:'reaction',target:root,emoji:'❤️',active:true})
  browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined})
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'dark',serviceWorkers:'block'})
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  await context.routeWebSocket('**/*',r=>r.close())
  await seedBrowserIdentity(context,origin,author)
  const page = await context.newPage()
  const inbox = page.getByRole('list',{name:'Post activity'})
  const replyRow = inbox.locator('[data-activity-kind=reply]')
  const reaction = inbox.locator('[data-activity-kind=reaction]').filter({hasText:'❤️'})
  await page.goto(origin+'/app#activity')
  await replyRow.locator('.preview-post-body strong').getByText('phone',{exact:true}).waitFor({timeout:15000})
  await replyRow.getByText('My original post',{exact:true}).waitFor()
  await inbox.getByText('A useful discussion',{exact:true}).waitFor()
  await reaction.waitFor()
  const dates = await inbox.locator('li time').evaluateAll(times => times.map(time => time.dateTime))
  assert.equal(dates.length,5)
  assert.deepEqual(dates,[...dates].sort().reverse())
  assert.equal(await inbox.locator('[data-unread=true]').count(),5)
  const tabs = page.getByRole('tablist',{name:'Social feed'})
  const followingTab = tabs.getByRole('tab',{name:'Following'})
  const activityTab = tabs.getByRole('tab',{name:/Activity/})
  await tabs.getByRole('tab',{name:'Everyone'}).press('ArrowRight')
  await page.waitForFunction(() => document.activeElement?.textContent.trim() === 'Following')
  await followingTab.press('Enter')
  await page.getByRole('tabpanel',{name:'Following'}).waitFor()
  await followingTab.press('ArrowRight')
  await page.waitForFunction(() => document.activeElement?.textContent.trim().startsWith('Activity'))
  await activityTab.press('Enter')
  await page.getByRole('tabpanel',{name:/Activity/}).waitFor()
  const actions = page.getByRole('group',{name:'Activity actions'})
  const archive = actions.getByRole('button',{name:'Archived',exact:true})
  await archive.hover()
  await page.getByRole('tooltip').filter({hasText:'View archived activity'}).waitFor()
  await page.mouse.move(0,0)
  for (const width of [320,390,1100]) {
    await page.setViewportSize({width,height:844})
    const widths = await tabs.getByRole('tab').evaluateAll(elements => elements.map(tab => tab.getBoundingClientRect().width))
    assert.equal(widths.length,3)
    assert.ok(Math.max(...widths)-Math.min(...widths)<1)
    await page.waitForFunction(()=> {
      const list=document.querySelector('[aria-label="Post activity"]')
      return list && [...list.querySelectorAll('li')].every(card=>card.getBoundingClientRect().left>=-1&&card.getBoundingClientRect().right<=innerWidth+1)
    })
    if(process.env.PREVIEW && width!==320) await page.screenshot({path:join(process.env.PREVIEW,width===390?'activity-mobile.png':'activity-desktop.png')})
  }
  await page.setViewportSize({width:390,height:844})
  assert.equal(await page.getByRole('heading',{name:'Activity',exact:true}).evaluate(heading => heading.offsetHeight), 1)
  await replyRow.locator('.preview-post-body strong').getByText('phone',{exact:true}).click()
  assert.equal(new URL(page.url()).hash,'#activity')
  await replyRow.and(inbox.locator('[data-unread=false]')).waitFor()
  await replyRow.getByRole('button',{name:'Mark as unread',exact:true}).click()
  await replyRow.and(inbox.locator('[data-unread=true]')).waitFor()
  const touch = await context.newCDPSession(page)
  async function swipeReply(distance, cancel = false) {
    await replyRow.scrollIntoViewIfNeeded()
    await replyRow.evaluate(row => Promise.allSettled(row.getAnimations({subtree:true}).map(animation => animation.finished)))
    const bounds = await replyRow.boundingBox()
    const x = Math.round(bounds.x + bounds.width * 0.6)
    const y = Math.round(bounds.y + 28)
    await touch.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[{x,y}]})
    for (const step of [0.25,0.5,0.75,1]) {
      await touch.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[{x:x-distance*step,y}]})
    }
    await touch.send('Input.dispatchTouchEvent', {type:cancel?'touchCancel':'touchEnd',touchPoints:[]})
  }
  await swipeReply(36)
  assert.equal(await replyRow.getAttribute('data-unread'),'true')
  await swipeReply(100,true)
  assert.equal(await replyRow.getAttribute('data-unread'),'true')
  await replyRow.evaluate(row => {
    row.addEventListener('pointerup', () => {
      requestAnimationFrame(() => {
        window.activityAnimatedExit = row.getAnimations().length > 0
      })
    }, { once: true })
  })
  await swipeReply(140)
  await page.waitForFunction(() => window.activityAnimatedExit === true)
  await replyRow.waitFor({state:'detached'})
  await page.getByRole('button',{name:'Undo',exact:true}).click()
  await replyRow.waitFor()
  assert.equal(await replyRow.getAttribute('data-unread'),'true')
  await touch.detach()
  await replyRow.getByRole('button',{name:'Archive activity',exact:true}).click()
  await replyRow.waitFor({state:'detached'})
  await page.getByRole('button',{name:'Archived',exact:true}).click()
  await replyRow.waitFor()
  assert.equal(await replyRow.getAttribute('data-unread'),'true')
  await replyRow.getByRole('button',{name:'Restore activity',exact:true}).click()
  await replyRow.waitFor({state:'detached'})
  await page.getByRole('button',{name:'Back to activity',exact:true}).click()
  await replyRow.waitFor()
  await reaction.getByText(/reacted to your post/).click()
  await reaction.and(inbox.locator('[data-unread=false]')).waitFor()
  assert.equal(new URL(page.url()).hash,'#activity')
  await reaction.getByRole('link',{name:'Open post'}).click()
  await page.getByRole('list',{name:'Thread'}).waitFor()
  assert.equal(new URL(page.url()).hash,'#'+root)
  await page.goBack()
  await reaction.waitFor()
  assert.equal(await reaction.getAttribute('data-unread'),'false')
  await page.getByRole('button',{name:'Archive read',exact:true}).click()
  await reaction.waitFor({state:'detached'})
  assert.equal(await inbox.locator('[data-unread=true]').count(),4)
  await page.getByRole('button',{name:'Archived',exact:true}).click()
  await reaction.waitFor()
  assert.equal(await replyRow.count(),0)
  await page.getByRole('button',{name:'Back to activity',exact:true}).click()
  await replyRow.getByRole('link',{name:'Open reply'}).click()
  await page.getByRole('list',{name:'Thread'}).locator('[data-slot=card-content] strong').filter({hasText:'phone'}).waitFor()
  assert.equal(new URL(page.url()).hash,'#'+reply)
  await page.goBack()
  await replyRow.waitFor()
  assert.equal(await replyRow.getAttribute('data-unread'),'false')
  await page.getByRole('button',{name:'Mark all as read',exact:true}).click()
  await page.getByRole('button',{name:'Archive read',exact:true}).click()
  await page.getByText('You’re all caught up.',{exact:true}).waitFor()
  assert.equal(await inbox.locator('li').count(),0)
  await page.reload()
  await page.getByText('You’re all caught up.',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Archived',exact:true}).click()
  await reaction.waitFor()
  await replyRow.waitFor()
  assert.equal(await inbox.locator('[data-unread=true]').count(),0)
  await page.getByRole('button',{name:'Back to activity',exact:true}).click()
  await publish(replier,'',{name:'Reader',type:'reaction',target:root,emoji:'🎉',active:true})
  await page.reload()
  const newReaction = inbox.locator('[data-activity-kind=reaction]').filter({hasText:'🎉'})
  await newReaction.waitFor({timeout:15000})
  assert.equal(await newReaction.getAttribute('data-unread'),'true')
  assert.equal(await reaction.count(),0)
  assert.equal(await replyRow.count(),0)
  await page.getByRole('button',{name:'Archived',exact:true}).click()
  await page.getByRole('button',{name:'Restore all',exact:true}).click()
  await page.getByText('No archived activity here.',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Back to activity',exact:true}).click()
  await replyRow.waitFor()
  await reaction.waitFor()
  assert.equal(await reaction.getAttribute('data-unread'),'false')
  assert.equal(await newReaction.getAttribute('data-unread'),'true')
  assert.equal(await replyRow.getAttribute('data-unread'),'false')
  const companion = await browser.newContext({viewport:{width:1000,height:844},serviceWorkers:'block'})
  await companion.route('**/*',route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await companion.routeWebSocket('**/*',route => route.close())
  await seedBrowserIdentity(companion,origin,author)
  const laptop = await companion.newPage()
  await laptop.goto(origin+'/app#activity')
  const laptopActivity = laptop.getByRole('list',{name:'Post activity'})
  const laptopReaction = laptopActivity.locator('[data-activity-kind=reaction]').filter({hasText:'🎉'})
  await laptopActivity.locator('[data-activity-kind=reply][data-unread=false]').waitFor({timeout:25000})
  await laptopReaction.waitFor()
  await companion.setOffline(true)
  await laptopReaction.getByRole('button',{name:'Archive activity',exact:true}).click()
  await laptopReaction.waitFor({state:'detached'})
  await newReaction.getByRole('button',{name:'Mark as read',exact:true}).click()
  await newReaction.and(inbox.locator('[data-unread=false]')).waitFor()
  await companion.setOffline(false)
  await newReaction.waitFor({state:'detached',timeout:15000})
  for (const device of [page,laptop]) {
    await device.getByRole('button',{name:'Archived',exact:true}).click()
    await device.locator('[data-activity-kind=reaction][data-unread=false]').filter({hasText:'🎉'}).waitFor()
  }
  await laptopReaction.getByRole('button',{name:'Restore activity',exact:true}).click()
  await newReaction.waitFor({state:'detached',timeout:15000})
  await page.getByRole('button',{name:'Back to activity',exact:true}).click()
  await newReaction.waitFor()
  await companion.close()
  await context.close()
  console.log('Flat activity rows, responsive layouts, thread links, archiving, reload persistence, new activity, restore and automatic two-device DMLS sync passed.')
} finally {
  await browser?.close()
  if (app && app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit')
    app.kill('SIGTERM')
    await exited
  }
  await relay?.stop()
  await rm(dir, { recursive: true, force: true })
}

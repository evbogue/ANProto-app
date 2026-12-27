// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-activity-browser.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'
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
  const group = inbox.locator('[data-activity-group='+JSON.stringify(root)+']')
  const original = group.locator('[data-activity-post] [data-slot=card]')
  const replyRow = group.locator('[data-activity-kind=reply]')
  const reaction = group.locator('[data-activity-kind=reactions]')
  const quote = group.locator('[data-activity-kind=quote]')
  const repost = group.locator('[data-activity-kind=reposts]')
  const panel = page.getByRole('dialog',{name:'Post activity'})
  await page.goto(origin+'/app#activity')
  await replyRow.locator('[data-slot=card-content] strong').filter({hasText:'phone'}).waitFor({timeout:15000})
  await original.locator('[data-slot=card-content] strong').filter({hasText:'original'}).waitFor()
  await quote.locator('[data-slot=card-content]').getByText('A useful discussion',{exact:true}).waitFor()
  await reaction.getByText('❤️ 1',{exact:true}).waitFor()
  await repost.waitFor()
  assert.equal(await group.locator('[data-slot=card-footer]').count(),3)
  assert.equal(await replyRow.locator('.reply-context-header').count(),1)
  assert.equal(await group.locator('[data-unread=true]').count(),4)
  const filters = page.getByRole('navigation',{name:'Filter activity'})
  for (const label of ['Quotes','Reposts','Reactions','Replies']) {
    await filters.getByText(label,{exact:true}).click()
    await filters.locator('[aria-current=page]').filter({hasText:label}).waitFor()
    assert.equal(await group.locator('[data-unread=true]').count(),1)
  }
  await filters.getByText('All',{exact:true}).click()
  await replyRow.waitFor()
  for (const width of [320,390,1100]) {
    await page.setViewportSize({width,height:844})
    await page.waitForFunction(()=> {
      const list=document.querySelector('[aria-label="Post activity"]')
      return list && [...list.querySelectorAll('[data-slot="card"]')].every(card=>card.getBoundingClientRect().left>=-1&&card.getBoundingClientRect().right<=innerWidth+1)
    })
    if(process.env.PREVIEW && width!==320) await page.screenshot({path:join(process.env.PREVIEW,width===390?'activity-mobile.png':'activity-desktop.png')})
  }
  await page.setViewportSize({width:390,height:844})
  await reaction.click()
  await panel.getByRole('button',{name:'Reactions 2',pressed:true}).waitFor()
  await page.keyboard.press('Escape')
  await panel.waitFor({state:'detached'})
  await page.waitForFunction(()=>document.activeElement?.getAttribute('data-activity-kind')==='reactions')
  assert.equal(await reaction.getAttribute('data-unread'),'false')
  await page.getByRole('button',{name:'Archive read',exact:true}).click()
  await reaction.waitFor({state:'detached'})
  assert.equal(await group.locator('[data-unread=true]').count(),3)
  await page.getByRole('button',{name:'Archived',exact:true}).click()
  await reaction.waitFor()
  assert.equal(await replyRow.count(),0)
  await page.getByRole('button',{name:'Back to activity',exact:true}).click()
  await replyRow.getByRole('link',{name:'Reply to your post',exact:true}).click()
  await page.getByRole('list',{name:'Thread'}).locator('[data-slot=card-content] strong').filter({hasText:'phone'}).waitFor()
  assert.equal(new URL(page.url()).hash,'#'+reply)
  await page.goBack()
  await replyRow.waitFor()
  assert.equal(await replyRow.getAttribute('data-unread'),'false')
  await page.getByRole('button',{name:'Mark all as read',exact:true}).click()
  await page.getByRole('button',{name:'Archive read',exact:true}).click()
  await page.getByText('You’re all caught up.',{exact:true}).waitFor()
  assert.equal(await inbox.locator('[data-activity-group]').count(),0)
  await page.reload()
  await page.getByText('You’re all caught up.',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Archived',exact:true}).click()
  await reaction.waitFor()
  await replyRow.waitFor()
  assert.equal(await group.locator('[data-unread=true]').count(),0)
  await page.getByRole('button',{name:'Back to activity',exact:true}).click()
  await publish(replier,'',{name:'Reader',type:'reaction',target:root,emoji:'🎉',active:true})
  await page.reload()
  await reaction.getByText('🎉 1',{exact:true}).waitFor({timeout:15000})
  assert.equal(await reaction.getAttribute('data-unread'),'true')
  assert.equal(await reaction.getByText('❤️ 1',{exact:true}).count(),0)
  assert.equal(await replyRow.count(),0)
  await page.getByRole('button',{name:'Archived',exact:true}).click()
  await page.getByRole('button',{name:'Restore all',exact:true}).click()
  await page.getByText('No archived activity here.',{exact:true}).waitFor()
  await page.getByRole('button',{name:'Back to activity',exact:true}).click()
  await replyRow.waitFor()
  await reaction.getByText('❤️ 1',{exact:true}).waitFor()
  assert.equal(await reaction.getAttribute('data-unread'),'true')
  assert.equal(await replyRow.getAttribute('data-unread'),'false')
  await context.close()
  console.log('Activity shares the post renderer; responsive layouts, filtering, dialog focus, read-only archiving, reload persistence, new activity and restore passed.')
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

// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-composer-mentions-browser.mjs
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
import { createAndFSMediaClient } from '../../shared/client/andfs.js'
import { createAndFS } from '../../shared/vendor/andfs/andfs.js'
import { memoryStore } from '../../shared/vendor/andfs/stores.js'
import { createProtocol } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'
nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'mentions-'))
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
  const pixels=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Z1sAAAAASUVORK5CYII=', 'base64')
  const media = createAndFSMediaClient({ files:createAndFS({store:memoryStore()}), endpoint:origin+'/api/media',
    signPayload:value=>protocol.signPayload(value,author) })
  const photo = await media.upload(new File([pixels],'avatar.png',{type:'image/png'}))
  const avatarRef='/#'+photo.andfs
  const writer = await publish(author, 'Original from Ev', {name:'Ev Bogue',bio:'Minimal and signed',image:avatarRef})
  await publish(replier, 'Hello from the reader', {name:'Reader'})
  const third = await an.gen()
  await publish(third, 'Hello from another Ev', {name:'Ev Other',image:avatarRef,bio:'Another verified profile'})
  browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined})
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'dark',serviceWorkers:'block'})
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  await context.routeWebSocket('**/*',r=>r.close())
  await seedBrowserIdentity(context,origin,replier)
  const page = await context.newPage()
  await page.goto(origin+'/app')
  // Wait for verified profile discovery rather than testing a bare component.
  await page.getByText('Original from Ev',{exact:true}).first().waitFor({timeout:20000})
  await page.getByRole('button',{name:'New post',exact:true}).click()
  const modal = page.locator('[data-composer-dialog]')
  const editor = modal.getByRole('textbox',{name:'Message'})
  await editor.fill('Hi @Ev')
  const picker = modal.getByRole('listbox',{name:'Mention a person'})
  const ev = picker.getByRole('option',{name:/Ev Bogue/})
  await ev.waitFor()
  await picker.getByRole('option',{name:/Ev Other/}).waitFor()
  if (process.env.PREVIEW) {
    await page.screenshot({path:join(process.env.PREVIEW,'mention-picker-mobile.png')})
    await page.setViewportSize({width:1100,height:810})
    await page.screenshot({path:join(process.env.PREVIEW,'mention-picker-desktop.png')})
    await page.setViewportSize({width:390,height:844})
  }
  await ev.tap()
  const link = '[@Ev Bogue](#author/' + encodeURIComponent(author.slice(0,44)) + ')'
  assert.equal(await editor.inputValue(), 'Hi '+link+' ')
  assert.equal(await picker.count(),0)
  await editor.press('End')
  await editor.pressSequentially('and @Ev')
  await picker.getByRole('option',{name:/Ev Other/}).tap()
  const other = '[@Ev Other](#author/' + encodeURIComponent(third.slice(0,44)) + ')'
  assert.equal(await editor.inputValue(), 'Hi '+link+' and '+other+' ')
  await modal.getByRole('button',{name:'Open distraction-free writing'}).click()
  const focused = page.getByRole('dialog',{name:'Distraction-free writing'})
  const focusedEditor = focused.getByRole('textbox',{name:'Message'})
  await focusedEditor.press('End')
  await focusedEditor.pressSequentially('again @Ev B')
  const focusPicker = focused.getByRole('listbox',{name:'Mention a person'})
  await focusPicker.getByRole('option',{name:/Ev Bogue/}).waitFor()
  await focusedEditor.press('Enter')
  assert.ok((await focusedEditor.inputValue()).endsWith('again '+link+' '))
  await focused.getByRole('button',{name:'Return to composer'}).click()
  await editor.press('End')
  await editor.pressSequentially('looking forward to this')
  await modal.getByRole('button',{name:'Preview',exact:true}).click()
  const preview=modal.getByRole('region',{name:'Preview · Message'})
  assert.equal(await preview.getByRole('link',{name:'@Ev Bogue',exact:true}).count(),2)
  assert.equal(await preview.getByRole('link',{name:'@Ev Other',exact:true}).count(),1)
  if (process.env.PREVIEW) await page.screenshot({path:join(process.env.PREVIEW,'mention-preview-mobile.png')})
  await preview.getByRole('button',{name:'Publish',exact:true}).click()
  await modal.waitFor({state:'hidden',timeout:20000})
  // Actual touch interaction in a signed-in feed. No navigation on first tap.
  const mobileMention=page.getByRole('link',{name:'@Ev Bogue',exact:true}).first()
  await mobileMention.tap()
  const mobileCard=page.getByRole('dialog',{name:'Profile preview'})
  await mobileCard.getByText('Minimal and signed',{exact:true}).waitFor()
  await mobileCard.locator('img[data-slot=avatar-image]:not(.invisible)').waitFor({timeout:15000})
  await mobileCard.getByRole('button',{name:'Follow Ev Bogue'}).tap()
  await mobileCard.getByRole('button',{name:'Follow Ev Bogue',pressed:true}).waitFor()
  if (process.env.PREVIEW) await page.screenshot({path:join(process.env.PREVIEW,'mention-profile-app-mobile.png')})
  await page.setViewportSize({width:320,height:640})
  await page.waitForFunction(() => {
    const r=document.querySelector('.mention-profile-popover')?.getBoundingClientRect()
    return r?.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
  })
  await page.setViewportSize({width:390,height:844})
  await page.keyboard.press('Escape')
  await mobileCard.waitFor({state:'hidden'})
  // A separate signed-in identity sees the mention without having to author
  // or follow the original conversation.
  const receiver = await browser.newContext({viewport:{width:1100,height:810},colorScheme:'dark',serviceWorkers:'block'})
  await receiver.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  await receiver.routeWebSocket('**/*',r=>r.close())
  await seedBrowserIdentity(receiver,origin,author)
  const recipient = await receiver.newPage()
  await recipient.goto(origin+'/app#activity')
  const row=recipient.locator('[data-activity-kind=mention]')
  await row.getByText('Reader mentioned you',{exact:false}).waitFor({timeout:20000})
  const mentionAnchor=row.getByRole('link',{name:'@Ev Bogue',exact:true}).first()
  assert.equal(await mentionAnchor.getAttribute('href'), '#author/'+encodeURIComponent(author.slice(0,44)))
  const href=await row.getByRole('link',{name:'Open mention'}).getAttribute('href')
  const short=href.slice(1).replace(/\+/g,'-').replace(/\//g,'_').replace(/=$/,'')
  const staticPage=await fetch(origin+'/'+short)
  assert.equal(staticPage.status,200)
  const html=await staticPage.text()
  const profile=author.slice(0,44).replace(/\+/g,'-').replace(/\//g,'_').replace(/=$/,'')
  assert.ok(html.includes('href="/'+profile+'" rel="noreferrer" aria-haspopup="dialog"'))
  // Hover and click a mention from the feed, then follow the verified name.
  await mentionAnchor.hover()
  const card=recipient.getByRole('dialog',{name:'Profile preview'})
  await card.waitFor({state:'visible'})
  await card.getByText('Minimal and signed',{exact:true}).waitFor()
  await recipient.keyboard.press('Escape')
  await card.waitFor({state:'hidden'})
  await mentionAnchor.focus()
  await mentionAnchor.press('Enter')
  await card.waitFor({state:'visible'})
  await card.getByRole('link',{name:'Ev Bogue',exact:true}).click()
  await recipient.getByRole('heading',{name:'Ev Bogue',exact:true}).waitFor({timeout:10000})
  const guestContext=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'dark',serviceWorkers:'block'})
  await guestContext.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  const guest = await guestContext.newPage()
  await guest.goto(origin+'/'+short)
  const guestMention=guest.getByRole('link',{name:'@Ev Other',exact:true}).first()
  await guestMention.tap()
  const guestCard=guest.getByRole('dialog',{name:'Profile preview'})
  await guestCard.getByRole('link',{name:'Ev Other',exact:true}).waitFor()
  await guestCard.getByRole('link',{name:'Follow Ev Other'}).waitFor()
  await guestCard.getByText('Another verified profile',{exact:true}).waitFor()
  await guestCard.locator('img').waitFor({state:'visible'})
  await guestCard.locator('img').evaluate(img=>img.decode())
  assert.equal(await guestCard.locator('img').getAttribute('src'),'/media/'+photo.andfs)
  if (process.env.PREVIEW) await guest.screenshot({path:join(process.env.PREVIEW,'mention-profile-mobile.png')})
  await guestCard.getByRole('link',{name:'Ev Other',exact:true}).tap()
  await guest.getByRole('heading',{name:'Ev Other',exact:true}).waitFor()
  await guestContext.close()
  await receiver.close()
  await context.close()
  console.log('PASS: mention picker, signed publication, recipient Activity, desktop hover/keyboard, mobile profile preview and follow, signed-out avatar and navigation.')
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

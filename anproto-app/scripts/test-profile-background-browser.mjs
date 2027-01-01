// Build the app first. From repo root:
// APDS_TEST_CHECKOUT=/path/to/apds node anproto-app/scripts/test-profile-background-browser.mjs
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
const dir = await mkdtemp(join(tmpdir(), 'profile-background-'))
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

  const key = author.slice(0,44)
  const profileURL = origin+'/app#author/'+encodeURIComponent(key)
  const publicURL = origin+'/'+key.replace(/\+/g,'-').replace(/\//g,'_').slice(0,-1)
  await publish(author,'An ordinary post',{name:'Test Person',bio:'Before editing'})
  browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined})
  const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'dark',serviceWorkers:'block'})
  await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  await context.routeWebSocket('**/*',r=>r.close())
  await seedBrowserIdentity(context,origin,author)
  const page = await context.newPage()
  await page.goto(profileURL)
  await page.getByRole('heading',{name:'Test Person',exact:true}).waitFor({timeout:20000})
  assert.equal(await page.locator('.profile-cover-frame').count(),0)
  const image = await page.evaluate(() => {
    const canvas=document.createElement('canvas');canvas.width=1200;canvas.height=600
    const ctx=canvas.getContext('2d');ctx.fillStyle='#264660';ctx.fillRect(0,0,1200,600)
    ctx.fillStyle='#b1b7ca';ctx.fillRect(0,0,1200,100)
    ctx.fillStyle='#132942';for(let x=0;x<1200;x+=80)ctx.fillRect(x,x%200+150,55,450)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  const avatarImage = await page.evaluate(() => {
    const canvas=document.createElement('canvas');canvas.width=canvas.height=512
    const ctx=canvas.getContext('2d');ctx.fillStyle='#bb7b53';ctx.fillRect(0,0,512,512)
    ctx.fillStyle='#f0ceb5';ctx.beginPath();ctx.arc(256,192,91,0,Math.PI*2);ctx.fill()
    ctx.fillStyle='#34465d';ctx.beginPath();ctx.ellipse(256,467,165,150,0,0,Math.PI*2);ctx.fill()
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.getByRole('button',{name:'Edit profile'}).click()
  const editor=page.locator('.profile-inline-editor')
  await editor.waitFor()
  assert.equal(await page.getByRole('dialog').count(),0)
  await editor.getByRole('textbox',{name:'Display name'}).fill('Test Person Updated')
  await editor.getByRole('textbox',{name:'Bio (optional)'}).fill('A live editable bio.')
  await editor.locator('.profile-photo-editor:not(.profile-cover-editor) input[type=file]').setInputFiles({name:'avatar.png',mimeType:'image/png',buffer:Buffer.from(avatarImage,'base64')})
  await page.getByRole('dialog',{name:'Position your photo'}).waitFor()
  await page.getByRole('button',{name:'Done',exact:true}).waitFor({timeout:15000})
  const avatarCrop=page.getByRole('dialog',{name:'Position your photo'})
  await avatarCrop.getByRole('slider',{name:'Zoom'}).fill('1.6')
  assert.equal(await avatarCrop.getByRole('slider',{name:'Zoom'}).getAttribute('aria-valuetext'),'160 percent')
  if(process.env.PREVIEW) await page.screenshot({path:join(process.env.PREVIEW,'profile-avatar-crop-mobile.png')})
  await avatarCrop.getByRole('button',{name:'Done',exact:true}).click()
  await avatarCrop.waitFor({state:'hidden'})
  const avatarDimensions=await editor.locator('.profile-avatar').evaluate(async img=>{await img.decode();return [img.naturalWidth,img.naturalHeight]})
  assert.deepEqual(avatarDimensions,[256,256])
  assert.equal(await editor.getByRole('slider',{name:'Cover zoom'}).isVisible(),false)
  await editor.locator('.profile-cover-editor input[type=file]').setInputFiles({name:'cover.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')})
  const stage=editor.locator('.profile-cover-position-stage')
  await stage.waitFor()
  const coverSlider=editor.getByRole('slider',{name:'Cover zoom'})
  await coverSlider.waitFor()
  assert.equal(await page.getByRole('dialog').count(),0,'cover positioner must not open a modal')
  assert.equal(await editor.getByRole('textbox',{name:'Display name'}).isVisible(),true)
  await coverSlider.fill('1.5')
  assert.equal(await coverSlider.getAttribute('aria-valuetext'),'150 percent')
  const snapshot=()=>stage.locator('canvas').evaluate(el=>el.toDataURL())
  const beforePan=await snapshot()
  await stage.press('ArrowRight')
  assert.notEqual(await snapshot(),beforePan,'keyboard pan must move the actual image')
  const bounds=await stage.boundingBox()
  const beforeDrag=await snapshot()
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2)
  await page.mouse.down()
  await page.mouse.move(bounds.x+bounds.width/2+20,bounds.y+bounds.height/2+10,{steps:6})
  await page.mouse.up()
  assert.notEqual(await snapshot(),beforeDrag,'mouse drag must move the actual image')
  // Use actual browser touch input to test pinch as well as the touch drag.
  const cdp=await context.newCDPSession(page)
  const cx=bounds.x+bounds.width/2, cy=bounds.y+bounds.height/2
  const touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points})
  await touch('touchStart',[{x:cx-30,y:cy,id:1},{x:cx+30,y:cy,id:2}])
  await touch('touchMove',[{x:cx-40,y:cy,id:1},{x:cx+40,y:cy,id:2}])
  await touch('touchEnd',[])
  await page.waitForFunction(()=>Number(document.querySelector('.profile-cover-position-controls input[type=range]')?.value)>1.8)
  await coverSlider.fill('1.5')
  const beforeTouch=await snapshot()
  await touch('touchStart',[{x:cx,y:cy,id:1}])
  await touch('touchMove',[{x:cx-15,y:cy-15,id:1}])
  await touch('touchEnd',[])
  assert.notEqual(await snapshot(),beforeTouch,'touch drag must move the actual image')
  await cdp.detach()
  const finalFraming=await snapshot()
  if(process.env.PREVIEW) await page.screenshot({path:join(process.env.PREVIEW,'profile-cover-crop-mobile.png')})
  assert.equal(await page.getByRole('button',{name:'Use cover'}).count(),0)
  if(process.env.PREVIEW) await page.screenshot({path:join(process.env.PREVIEW,'profile-editor-mobile.png')})
  if(process.env.PREVIEW) {
    await page.setViewportSize({width:1100,height:810})
    await page.waitForFunction(()=>document.querySelector('.profile-cover-position-stage canvas')?.clientWidth>390)
    await page.screenshot({path:join(process.env.PREVIEW,'profile-editor-desktop.png')})
    await page.setViewportSize({width:390,height:844})
    await page.waitForFunction(()=>document.querySelector('.profile-cover-position-stage canvas')?.clientWidth<390)
  }
  await page.setViewportSize({width:320,height:700})
  await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth)
  assert.equal(await coverSlider.isVisible(),true)
  assert.equal(await page.getByRole('button',{name:'Save profile'}).isVisible(),true)
  await page.setViewportSize({width:390,height:844})
  // Navigating away must preserve the pending framing without publishing it.
  await page.evaluate(()=>{location.hash=''})
  await editor.waitFor({state:'hidden'})
  await page.evaluate(key=>{location.hash='author/'+encodeURIComponent(key)},key)
  await page.getByRole('button',{name:'Edit profile'}).click()
  await coverSlider.waitFor()
  assert.equal(await coverSlider.getAttribute('aria-valuetext'),'150 percent')
  assert.equal(await snapshot(),finalFraming,'pending inline framing survives navigation')
  assert.equal(await editor.getByRole('textbox',{name:'Display name'}).inputValue(),'Test Person Updated')
  const guest=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'dark',serviceWorkers:'block'})
  await guest.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
  const staticPage=await guest.newPage()
  await staticPage.goto(publicURL)
  await staticPage.getByRole('heading',{name:'Test Person',exact:true}).waitFor({timeout:20000})
  assert.equal(await staticPage.locator('.profile-cover-frame').count(),0,'draft must not be published before Save profile')
  await page.getByRole('button',{name:'Save profile'}).click()
  await page.getByRole('heading',{name:'Test Person Updated',exact:true}).waitFor({timeout:25000})
  const photo=page.locator('.profile-cover-frame img')
  await photo.waitFor({timeout:20000})
  const previewDimensions=await photo.evaluate(async img=>{await img.decode();return [img.naturalWidth,img.naturalHeight]})
  assert.ok(Math.abs(previewDimensions[0]/previewDimensions[1]-3)<.02, String(previewDimensions))
  assert.ok(Math.abs(previewDimensions[0]-800)<=6,'zoom should change the cropped pixels: '+previewDimensions)
  const coverBounds=await page.locator('.profile-cover-frame').boundingBox()
  assert.ok(Math.abs(coverBounds.width/coverBounds.height-3)<.05)
  assert.equal(await page.getByText('A live editable bio.',{exact:true}).count(),1)
  await page.locator('.profile-layout img[data-slot=avatar-image]:not(.invisible)').waitFor({timeout:15000})
  for (const width of [320,390,430]) {
    await page.setViewportSize({width,height:844})
    await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth)
    const header=await page.locator('.profile-layout').boundingBox()
    assert.ok(header.x>=0&&header.x+header.width<=width)
  }
  await page.setViewportSize({width:390,height:844})
  if(process.env.PREVIEW) await page.screenshot({path:join(process.env.PREVIEW,'profile-mobile.png')})
  await staticPage.reload()
  await staticPage.getByRole('heading',{name:'Test Person Updated'}).waitFor({timeout:20000})
  await staticPage.locator('.profile-cover-image').evaluate(img=>img.decode())
  await staticPage.locator('.profile-avatar img').evaluate(img=>img.decode())
  const staticBounds=await staticPage.locator('.profile-cover-frame').boundingBox()
  assert.ok(Math.abs(staticBounds.width/staticBounds.height-3)<.05)
  if(process.env.PREVIEW) await staticPage.screenshot({path:join(process.env.PREVIEW,'profile-static-mobile.png')})
  // A fresh signed-in view retains the cover, and cancellation doesn't publish.
  await page.reload()
  await page.locator('.profile-cover-frame img').waitFor({timeout:20000})
  await page.getByRole('button',{name:'Edit profile'}).click()
  await editor.getByRole('button',{name:'Reposition cover'}).click()
  await coverSlider.waitFor()
  assert.equal(await coverSlider.getAttribute('aria-valuetext'),'150 percent')
  assert.equal(await snapshot(),finalFraming,'reopen should restore image position and zoom')
  assert.equal(await page.getByRole('dialog').count(),0)
  await stage.press('ArrowLeft')
  await editor.getByRole('button',{name:'Remove cover'}).click()
  await page.getByRole('button',{name:'Cancel',exact:true}).click()
  await page.locator('.profile-cover-frame img').waitFor()
  await page.getByRole('button',{name:'Edit profile'}).click()
  await editor.getByRole('button',{name:'Remove cover'}).click()
  await page.getByRole('button',{name:'Save profile'}).click()
  await page.getByRole('heading',{name:'Test Person Updated',exact:true}).waitFor({timeout:25000})
  assert.equal(await page.locator('.profile-cover-frame').count(),0)
  await staticPage.reload()
  await staticPage.getByRole('heading',{name:'Test Person Updated'}).waitFor()
  assert.equal(await staticPage.locator('.profile-cover-frame').count(),0)
  await staticPage.locator('.profile-avatar img').evaluate(img=>img.decode())
  console.log('Profile cover: edit in place, crop, signed publish, static parity, reload, cancel and clear passed.')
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

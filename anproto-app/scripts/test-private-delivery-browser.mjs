// Build first, then run from the repository root. APDS_TEST_CHECKOUT defaults to ../apds.
// Two people on two sites (separate servers and storage) sharing one disposable relay.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { createProtocol } from '../../shared/client/protocol.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const dir = await mkdtemp(join(tmpdir(), 'anproto-private-delivery-'))
const apps = []
let relay, browser
const limit = setTimeout(() => {
  console.error('Private delivery test exceeded 60 seconds.')
  for (const app of apps) app.kill('SIGKILL')
  Promise.allSettled([browser?.close(), relay?.stop()]).finally(() => process.exit(1))
}, 60000)
async function launchApp() {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = socket.address().port
  await new Promise(done => socket.close(done))
  const origin = 'http://localhost:' + port // Inbox advertisements allow plain HTTP only here.
  const app = spawn(process.execPath, ['serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: join(dir, 'app-' + port),
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0',
    APDS_RELAY_URL: relay.origin.replace('http:', 'ws:'), NOTIFICATIONS_RELAY_URL: '',
    PUBLIC_SHARE_ORIGIN: origin, PUBLIC_SHARE_APP_ORIGIN: '', SITE_FEED_AUTHOR: '',
  } })
  apps.push(app)
  await new Promise((ready, fail) => {
    let logs = ''
    const timeout = setTimeout(() => fail(Error('App startup timed out: ' + logs)), 10000)
    app.stderr.on('data', chunk => { logs += chunk })
    app.stdout.on('data', chunk => {
      logs += chunk
      if (logs.includes('ANProto App listening on 127.0.0.1:' + port)) { clearTimeout(timeout); ready() }
    })
    app.once('exit', code => { clearTimeout(timeout); fail(Error('App exited: ' + code + '\n' + logs)) })
  })
  return origin
}
try {
  relay = await launchAPDS(join(dir, 'apds'))
  const here = await launchApp(), there = await launchApp()
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined })
  const shot = async (page, name) => process.env.SCREENSHOT_DIR &&
    page.screenshot({ path: join(process.env.SCREENSHOT_DIR, 'private-' + name + '.png') })
  async function open(origin, keypair, width = 1200) {
    const context = await browser.newContext({ viewport: { width, height: 880 }, serviceWorkers: 'block' })
    await context.route('**/*', route =>
      [here, there].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort())
    await context.routeWebSocket('**/*', route => route.close())
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => console.error(error.message))
    await page.goto(origin)
    await page.evaluate(key => new Promise((done, fail) => {
      const open = indexedDB.open('wiredove-shadcn-preview-archive-private-v1', 1)
      open.onupgradeneeded = () => open.result.createObjectStore('kv')
      open.onerror = () => fail(open.error)
      open.onsuccess = () => {
        const tx = open.result.transaction('kv', 'readwrite')
        tx.objectStore('kv').put(key, 'keypair')
        tx.oncomplete = () => { open.result.close(); done() }
      }
    }), keypair)
    await page.reload()
    return page
  }
  // The compose box holds the same text until it is sent, so look for the message itself.
  const sent = (page, text) => page.getByRole('article').filter({ has: page.locator('.preview-post-body').filter({ hasText: text }) })
  const showWorkspaces = async page => {
    const toggle = page.getByRole('button', { name: 'Workspaces', exact: true })
    await toggle.waitFor()
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  }
  const enable = async (page, expected = 1) => {
    // On by default, so wait for the keys this device uploads by itself.
    const author = await page.evaluate(() => new Promise((done, fail) => {
      const open = indexedDB.open('wiredove-shadcn-preview-archive-private-v1', 1)
      open.onerror = () => fail(open.error)
      open.onsuccess = () => {
        const get = open.result.transaction('kv').objectStore('kv').get('keypair')
        get.onsuccess = () => { open.result.close(); done(get.result.slice(0, 44)) }
      }
    }))
    for (let i = 0; i < 100; i++) {
      const { packages } = await (await fetch(new URL('/api/private-inbox/' + encodeURIComponent(author) + '/status', page.url()))).json()
      if (packages >= expected) return
      await page.waitForTimeout(100)
    }
    throw Error('The app never became reachable')
  }
  const letPeopleMessage = async (page, on) => {
    const button = page.getByRole('button', { name: 'Settings', exact: true })
    if (page.viewportSize().width >= 640) await button.click()
    else {
      await page.getByRole('button', { name: /menu/i }).first().click()
      await page.getByText('Settings', { exact: true }).click()
    }
    const control = page.getByRole('switch', { name: 'Let people message you' })
    await page.locator('#private-messages:not([disabled])').waitFor()
    assert.equal(await control.isChecked(), !on)
    await control.click()
    await page.locator(`#private-messages[data-state=${on ? 'checked' : 'unchecked'}]:not([disabled])`).waitFor()
    assert.equal(await page.getByText('Could not change this', { exact: false }).count(), 0)
    await shot(page, 'setting-' + (on ? 'on' : 'off') + '-' + page.viewportSize().width)
    await page.keyboard.press('Escape')
    await control.waitFor({ state: 'detached' })
  }
  const bobKey = await an.gen(), aliceKey = await an.gen()
  const started = Date.now()
  const mark = label => console.log(((Date.now() - started) / 1000).toFixed(1) + 's ' + label)

  async function deliverAndArchive() {
    const laptop = await open(there, bobKey)
    await enable(laptop)
    // An invitation goes to the device that checked in last. Keep the laptop's
    // inbox out of reach until Alice has invited, so that is always the phone.
    let laptopOffline = true
    await laptop.route('**/api/private-inbox/**', route => laptopOffline ? route.abort() : route.fallback())
    const phone = await open(there, bobKey)
    await enable(phone, 21)
    // Local copies never advertise by themselves. Choosing it does, which the other site needs.
    await letPeopleMessage(phone, false)
    await letPeopleMessage(phone, true)

    // Alice uses the other site and has never enabled messages herself. Her first
    // delivery attempt fails.
    const alice = await open(here, aliceKey)
    let blockDeposit = true
    const deposit = Promise.withResolvers()
    await alice.route('**/api/private-inbox/*/deposit', async route => {
      await deposit.promise
      return blockDeposit ? route.abort() : route.fallback()
    })
    await alice.goto(here + '/#' + bobKey.slice(0, 44))
    await alice.getByRole('button', { name: 'Message', exact: true }).click()
    // The first click must expose a usable composer even with delivery stalled.
    await alice.locator('textarea[aria-label="Message"]:enabled:focus').waitFor()
    await alice.keyboard.type('hello across sites')
    deposit.resolve()
    await alice.getByText("hasn't been delivered yet", { exact: false }).waitFor()
    assert.equal(await alice.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), 'hello across sites')
    await alice.getByRole('button', { name: 'Send message' }).click()
    await sent(alice, 'hello across sites').waitFor()
    blockDeposit = false
    await alice.getByRole('button', { name: 'Retry now' }).click()
    await alice.getByText("hasn't been delivered yet", { exact: false }).waitFor({ state: 'detached' })

    // The laptop checks first and must leave the phone's invitation alone.
    laptopOffline = false
    const checked = laptop.waitForResponse(response => response.url().endsWith('/poll') && response.ok())
    await laptop.goto(there + '/#private/requests')
    await checked
    await laptop.getByText('No requests.').waitFor()
    await laptop.reload()
    await laptop.getByText('No requests.').waitFor()
    await laptop.waitForTimeout(1500)
    assert.equal(await laptop.getByRole('button', { name: 'Accept' }).count(), 0)

    await phone.goto(there + '/#private/requests')
    await phone.getByRole('button', { name: 'Accept' }).click()
    await sent(phone, 'hello across sites').waitFor()
    await phone.getByRole('textbox', { name: 'Message', exact: true }).fill('hello back')
    await phone.getByRole('button', { name: 'Send message' }).click()
    await sent(alice, 'hello back').waitFor()

    // The phone replies and reacts to Alice's message. She sees both, then the reaction going away.
    const hello = sent(phone, 'hello across sites')
    await hello.getByRole('button', { name: 'React', exact: true }).click()
    await phone.getByRole('searchbox', { name: 'Search emoji' }).fill('rocket')
    await phone.getByRole('group', { name: 'Emoji results' }).getByRole('button').first().click()
    await hello.getByRole('button', { name: 'Remove 🚀 reaction' }).waitFor()
    const received = sent(alice, 'hello across sites')
    await received.getByRole('button', { name: 'Add 🚀 reaction' }).click()
    await received.getByRole('button', { name: /View who reacted with 🚀, 2/ }).click()
    await alice.getByRole('dialog', { name: 'Private reactions' }).waitFor()
    await alice.keyboard.press('Escape')
    await alice.getByText('Private', { exact: true }).waitFor()
    assert.ok(await received.locator('time').first().getAttribute('datetime'))
    await hello.getByRole('button', { name: 'Reply' }).click()
    await phone.getByRole('textbox', { name: 'Message', exact: true }).fill('a **quoted** reply https://youtu.be/dQw4w9WgXcQ')
    await phone.keyboard.press('Enter')
    const quoted = sent(alice, 'quoted reply')
    await quoted.getByRole('button', { name: /Replying to/ }).filter({ visible: true }).waitFor()
    assert.equal(await quoted.locator('strong').innerText(), 'quoted')
    assert.equal(await quoted.locator('.preview-post-body img, .preview-post-body iframe').count(), 0) // Reading contacts nobody.
    await shot(alice, 'messages')
    await hello.getByRole('button', { name: 'Remove 🚀 reaction' }).click()
    await received.getByRole('button', { name: /View who reacted with 🚀, 1/ }).waitFor()

    // The composer stays docked while messages scroll behind it, and never hides the last one.
    for (let i = 1; i <= 6; i++) {
      await phone.getByRole('textbox', { name: 'Message', exact: true }).fill('filler ' + i)
      await phone.keyboard.press('Enter')
      await sent(phone, 'filler ' + i).waitFor()
    }
    await sent(alice, 'filler 6').waitFor()
    for (const [page, width, height] of [[phone, 390, 700], [phone, 1200, 880]]) {
      await page.setViewportSize({ width, height })
      const box = page.getByRole('textbox', { name: 'Message', exact: true })
      const gap = () => page.evaluate(() => innerHeight - document.querySelector('.sticky.mt-auto').getBoundingClientRect().bottom)
      for (const top of [0, 1e6]) {
        await page.evaluate(y => scrollTo(0, y), top)
        await page.waitForTimeout(100)
        assert.ok(Math.abs(await gap()) <= 1, 'docked at ' + width + ', scrolled to ' + top)
      }
      const last = await sent(page, 'filler 6').boundingBox(), field = await box.boundingBox()
      assert.ok(last.y + last.height <= field.y, 'the composer must not cover the last message')
      if (width === 390) {
        await shot(page, 'docked')
        // An on-screen keyboard covers the bottom of the page without resizing it.
        await page.evaluate(() => document.documentElement.style.setProperty('--preview-keyboard-inset', '300px'))
        assert.ok(Math.abs(await gap() - 300) <= 1, 'the composer sits above the keyboard')
        await page.evaluate(() => document.documentElement.style.setProperty('--preview-keyboard-inset', '0px'))
      }
    }

    // Message on Bob's profile returns to this conversation.
    const conversation = new URL(alice.url()).hash
    await alice.goto(here + '/#' + bobKey.slice(0, 44))
    await alice.getByRole('button', { name: 'Message', exact: true }).click()
    await received.waitFor()
    assert.equal(new URL(alice.url()).hash, conversation)

    // Alice archives the thread. Bob writing again brings it back, marked unread.
    await alice.goto(here + '/#')
    await showWorkspaces(alice)
    const archive = alice.getByRole('button', { name: /^Archive / })
    await archive.click()
    await archive.waitFor({ state: 'detached' })
    await shot(alice, 'archived')
    await alice.getByRole('button', { name: /^Archived \([1-9]\d*\)$/ }).click()
    await alice.getByRole('button', { name: /^Restore / }).waitFor()
    await alice.getByRole('button', { name: 'Back to recent' }).click()
    await phone.getByRole('textbox', { name: 'Message', exact: true }).fill('one more thing')
    await phone.getByRole('button', { name: 'Send message' }).click()
    await sent(phone, 'one more thing').waitFor()
    await alice.evaluate(() => window.dispatchEvent(new Event('online')))
    await archive.waitFor()
    await alice.getByRole('link', { name: /1 new$/ }).waitFor()
    mark('delivery and archiving')
  }

  async function writeBeforeEnabled() {
    // Carol has not turned on messages. Dave writes from her profile on a phone-sized
    // screen anyway, and it arrives once she does.
    const carolKey = await an.gen()
    const hello = await createProtocol({ an, yaml }).compose(carolKey, 'Hello from Carol', { name: 'Carol' })
    const saved = await fetch(here + '/api/application', { method: 'POST', body: JSON.stringify(hello) })
    assert.ok(saved.ok, await saved.text())
    const dave = await open(here, await an.gen(), 390)
    await dave.goto(here + '/#' + carolKey.slice(0, 44))
    await dave.getByRole('button', { name: 'Message', exact: true }).click()
    await dave.getByText("can't be reached yet", { exact: false }).waitFor()
    await dave.getByRole('textbox', { name: 'Message', exact: true }).fill('for when you are around')
    await dave.getByRole('button', { name: 'Send message' }).click()
    await dave.getByText('Waiting for Carol', { exact: true }).waitFor()
    await shot(dave, 'waiting')
    const carol = await open(here, carolKey)
    await enable(carol)
    await dave.getByRole('button', { name: 'Retry now' }).click()
    await dave.getByText('Waiting for Carol', { exact: true }).waitFor({ state: 'detached' })
    await carol.goto(here + '/#private/requests')
    await carol.getByRole('button', { name: 'Accept' }).click()
    await sent(carol, 'for when you are around').waitFor()
    await showWorkspaces(carol)
    await carol.getByRole('button', { name: 'New message' }).click()
    await carol.getByRole('textbox', { name: 'Search people' }).fill((await an.gen()).slice(0, 44)) // Nobody else in this test
    await carol.waitForTimeout(400)
    await shot(carol, 'picker')
    await carol.getByRole('list', { name: 'People' }).getByRole('button').click()
    await carol.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
    await carol.setViewportSize({ width: 390, height: 880 })
    await letPeopleMessage(carol, false)
    await dave.goto(here + '/#')
    await dave.goto(here + '/#' + carolKey.slice(0, 44))
    await dave.reload()
    await dave.getByText('not accepting private messages', { exact: false }).waitFor()
    assert.equal(await dave.getByRole('button', { name: 'Message', exact: true }).count(), 0)
    await shot(dave, 'off-profile')
    mark('waiting messages, people picker and the off switch')
  }
  async function groups() {
    const protocol = createProtocol({ an, yaml })
    const join = async (name, width) => {
      const key = await an.gen()
      const saved = await fetch(here + '/api/application', { method: 'POST', body: JSON.stringify(await protocol.compose(key, 'I am ' + name, { name })) })
      assert.ok(saved.ok, await saved.text())
      const page = await open(here, key, width)
      await enable(page)
      return { page, key: key.slice(0, 44) }
    }
    const [erin, frank, grace] = await Promise.all([join('Erin'), join('Frank', 390), join('Grace')])
    const say = async ({ page }, text) => {
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
      await page.getByRole('button', { name: 'Send message' }).click()
      await sent(page, text).waitFor()
    }
    const accept = async ({ page }) => {
      await page.goto(here + '/#private/requests')
      await page.reload()
      await page.getByRole('button', { name: 'Accept' }).click()
      await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
    }
    const pick = async (page, key) => {
      await page.getByRole('textbox', { name: 'Search people' }).fill(key)
      await page.getByRole('list', { name: 'People' }).getByRole('button').click()
    }
    await erin.page.goto(here + '/#' + frank.key)
    await erin.page.getByRole('button', { name: 'Message', exact: true }).click()
    await say(erin, 'only for Frank')
    await accept(frank)
    await sent(frank.page, 'only for Frank').waitFor()
    const chat = new URL(erin.page.url()).hash

    // Adding Grace to the private chat opens a different, empty thread.
    await erin.page.getByRole('button', { name: /^Members, 2/ }).click()
    await erin.page.getByRole('button', { name: 'Add people' }).click()
    await erin.page.getByRole('dialog', { name: 'New group' }).getByText('Starts a new group with', { exact: false }).waitFor()
    await pick(erin.page, grace.key)
    await shot(erin.page, 'group-start')
    await erin.page.getByRole('button', { name: 'Start group' }).click()
    await erin.page.getByRole('heading', { name: 'Frank and Grace' }).waitFor()
    assert.notEqual(new URL(erin.page.url()).hash, chat)
    assert.equal(await sent(erin.page, 'only for Frank').count(), 0)
    await accept(grace)
    assert.equal(await sent(grace.page, 'only for Frank').count(), 0)
    await say(erin, 'hello group')
    await sent(grace.page, 'hello group').waitFor()

    // The owner names the group and removes someone. Members see both.
    await erin.page.getByRole('button', { name: /^Members, 3/ }).click()
    await erin.page.getByRole('textbox', { name: 'Group name' }).fill('Garden club')
    await erin.page.getByRole('button', { name: 'Save', exact: true }).click()
    await erin.page.locator('h1', { hasText: 'Garden club' }).waitFor()
    await erin.page.waitForTimeout(400)
    await shot(erin.page, 'members-owner')
    await accept(frank)
    await frank.page.getByRole('heading', { name: 'Garden club' }).waitFor()
    assert.equal(await sent(frank.page, 'hello group').count(), 1)
    await frank.page.getByRole('button', { name: /^Members, 3/ }).click()
    await frank.page.getByRole('button', { name: 'About conversation members' }).click()
    await frank.page.getByText('Only Erin can add or remove people.', { exact: false }).waitFor()
    await frank.page.keyboard.press('Escape')
    assert.equal(await frank.page.getByRole('button', { name: /^Manage / }).count(), 0)
    await frank.page.waitForTimeout(400)
    await shot(frank.page, 'members-phone')
    const wide = await frank.page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    assert.ok(wide <= 0, 'the members panel must fit a phone')
    await frank.page.keyboard.press('Escape')
    await erin.page.getByRole('button', { name: 'Manage Grace' }).click()
    await erin.page.getByRole('menuitem', { name: 'Remove', exact: true }).click()
    await shot(erin.page, 'remove')
    await erin.page.getByRole('button', { name: 'Remove', exact: true }).click()
    await erin.page.getByRole('heading', { name: 'Remove Grace?' }).waitFor({ state: 'detached' })
    assert.equal(await erin.page.getByRole('button', { name: 'Manage Grace' }).count(), 0)
    await erin.page.keyboard.press('Escape')
    await erin.page.getByRole('heading', { name: 'Members', exact: true }).waitFor({ state: 'detached' })
    await erin.page.getByText('You removed Grace').waitFor()
    await grace.page.getByRole('status').filter({ hasText: 'This device no longer has access to new messages.' }).waitFor()
    await say(erin, 'after Grace')
    await sent(frank.page, 'after Grace').waitFor()
    assert.equal(await sent(grace.page, 'after Grace').count(), 0)
    await shot(frank.page, 'timeline-phone')
    await shot(erin.page, 'timeline')

    // Frank leaves on a phone. Erin's open app removes the keys by itself.
    await frank.page.getByRole('button', { name: /^Members, 2/ }).click()
    await frank.page.getByRole('button', { name: 'Leave group' }).click()
    await frank.page.waitForTimeout(300)
    await shot(frank.page, 'leave-phone')
    await frank.page.getByRole('button', { name: 'Leave', exact: true }).click()
    await frank.page.getByRole('heading', { name: 'Leave this group?' }).waitFor({ state: 'detached' })
    await frank.page.keyboard.press('Escape')
    await frank.page.getByRole('status').filter({ hasText: 'You left this conversation.' }).waitFor()
    assert.ok(await frank.page.getByRole('textbox', { name: 'Message', exact: true }).isDisabled())
    await shot(frank.page, 'left-phone')
    await erin.page.getByText('Frank left').waitFor()
    await erin.page.getByRole('button', { name: /^Members, 1/ }).waitFor()
    mark('groups and membership')
  }
  async function ownDevices() {
    // One identity on a laptop and a phone. Neither copies a code or accepts anything.
    const mine = await an.gen(), theirs = await an.gen()
    for (const [key, name] of [[mine, 'Heidi'], [theirs, 'Ivan']]) {
      const saved = await fetch(here + '/api/application', { method: 'POST',
        body: JSON.stringify(await createProtocol({ an, yaml }).compose(key, 'I am ' + name, { name })) })
      assert.ok(saved.ok, await saved.text())
    }
    const check = page => page.evaluate(() => window.dispatchEvent(new Event('online')))
    const say = async (page, text) => {
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
      await page.getByRole('button', { name: 'Send message' }).click()
      await sent(page, text).waitFor()
    }
    const thread = async (page, hash) => {
      for (let i = 0; i < 40; i++) {
        await check(page)
        await page.waitForTimeout(250)
        if (!(await page.locator(`a[href$="${hash}"]`).count())) continue
        await page.goto(here + '/' + hash)
        return page.reload() // Closes the phone's Workspaces drawer, and shows the keys were stored.
      }
      throw Error('The conversation never reached this device')
    }
    const friendPhone = await open(here, theirs, 390)
    await enable(friendPhone)
    const friend = await open(here, theirs)
    await enable(friend, 40)
    const laptop = await open(here, mine)
    await enable(laptop)
    await laptop.goto(here + '/#' + theirs.slice(0, 44))
    await laptop.getByRole('button', { name: 'Message', exact: true }).click()
    await say(laptop, 'from the laptop')
    const { hash } = new URL(laptop.url())
    await friend.goto(here + '/#private/requests')
    await friend.reload()
    await friend.getByRole('button', { name: 'Accept' }).click()
    await sent(friend, 'from the laptop').waitFor()
    const earlier = 'History from before the phone signed in'
    await say(laptop, earlier)
    await sent(friend, earlier).waitFor()
    const phone = await open(here, mine, 390)
    await enable(phone, 21)
    await check(laptop)
    for (const page of [phone, friendPhone]) {
      await showWorkspaces(page)
      await check(friend)
      await laptop.waitForTimeout(500)
      await check(laptop)
      await thread(page, hash)
      await page.getByText('This device was added.', { exact: false }).waitFor()
    }
    await say(phone, 'from the phone')
    await say(friendPhone, 'from their phone')
    await say(laptop, 'laptop again')
    for (const page of [laptop, phone, friend, friendPhone])
      for (const text of ['from the phone', 'from their phone', 'laptop again']) await sent(page, text).waitFor()
    await shot(phone, 'own-device-phone')
    await laptop.getByRole('button', { name: /^Members, 2/ }).click()
    const devices = laptop.getByRole('list', { name: 'Your devices', exact: true })
    await devices.getByText('(this device)', { exact: false }).waitFor()
    assert.equal(await devices.getByRole('listitem').count(), 2)
    await shot(laptop, 'own-device-laptop')
    await laptop.keyboard.press('Escape')

    // Earlier messages appear on the phone only after it receives its own history.
    assert.equal(await sent(phone, earlier).count(), 0)
    await laptop.goto(here + '/#private/devices')
    await laptop.getByRole('button', { name: 'That’s my device' }).click()
    await laptop.getByText('Waiting for this device to confirm receipt.', { exact: false }).waitFor()
    for (let attempt = 0; attempt < 20 && !(await sent(phone, earlier).count()); attempt++) {
      await check(phone)
      await phone.waitForTimeout(500)
    }
    await sent(phone, earlier).waitFor({ timeout: 15000 })
    await laptop.getByText('This device confirmed receipt for 1 conversation', { exact: false }).waitFor({ timeout: 25000 })
    const times = laptop.locator('time[datetime][title]')
    assert.ok(await times.count() >= 3)
    for (const value of await times.allTextContents()) assert.match(value, /^(now|[0-9]+(s|m|h|d|w|mo|y))$/)
    await phone.goto(here + '/#private/devices')
    await phone.getByText('History received on this device for 1 conversation', { exact: false }).waitFor()

    // Judy has not opened the app. What waits for her is on both devices, and the
    // phone delivers it with the laptop closed.
    const judy = await an.gen()
    const saved = await fetch(here + '/api/application', { method: 'POST',
      body: JSON.stringify(await createProtocol({ an, yaml }).compose(judy, 'I am Judy', { name: 'Judy' })) })
    assert.ok(saved.ok)
    await laptop.goto(here + '/#' + judy.slice(0, 44))
    await laptop.reload()
    await laptop.getByRole('button', { name: 'Message', exact: true }).click()
    await laptop.getByText("can't be reached yet", { exact: false }).waitFor()
    await say(laptop, 'waiting for Judy')
    const waiting = new URL(laptop.url()).hash
    await check(laptop)
    await showWorkspaces(phone)
    await laptop.waitForTimeout(500)
    await thread(phone, waiting)
    await phone.getByText("can't be reached yet", { exact: false }).waitFor()
    await phone.getByText('Waiting for Judy', { exact: true }).waitFor()
    await say(phone, 'also from the phone')
    await shot(phone, 'waiting-shared')
    await laptop.close()
    const judyPage = await open(here, judy)
    await enable(judyPage)
    await phone.getByRole('button', { name: 'Retry now' }).click()
    await phone.getByText("can't be reached yet", { exact: false }).waitFor({ state: 'detached' })
    await judyPage.goto(here + '/#private/requests')
    await judyPage.getByRole('button', { name: 'Accept' }).click()
    for (const text of ['waiting for Judy', 'also from the phone']) await sent(judyPage, text).waitFor()
    mark('two devices each, exchanging keys and waiting messages by themselves')
  }
  async function deviceControls() {
    const identity = await an.gen()
    const laptop = await open(here, identity)
    await enable(laptop)
    const phone = await open(here, identity, 390)
    await enable(phone, 21)
    const button = (page, name) => page.getByRole('button', { name, exact: true })
    const devices = async page => {
      await page.goto(here + '/#private/devices')
      await page.reload()
      await page.getByText('· This device', { exact: false }).waitFor()
    }
    await devices(laptop)
    await button(laptop, 'Not mine').click()
    await button(laptop, 'Remove').click()
    await button(laptop, 'Remove').waitFor({ state: 'detached' })
    await devices(phone)
    await button(phone, 'Request review').click()
    await phone.getByText(/Review requested/).waitFor()
    await devices(laptop)
    await button(laptop, 'Approve again').click()
    await button(laptop, 'Suspend').click()
    await button(laptop, 'Resume').waitFor()
    await devices(phone)
    await phone.getByText('· Suspended', { exact: false }).waitFor()
    await button(laptop, 'Resume').click()
    await button(laptop, 'Suspend').waitFor()
    mark('device removal, review, suspension and resume')
  }
  const outcomes = await Promise.allSettled([deviceControls(), deliverAndArchive(), writeBeforeEnabled(), groups(), ownDevices()])
  const errors = outcomes.filter(outcome => outcome.status === 'rejected').map(outcome => outcome.reason)
  if (errors.length) throw new AggregateError(errors, 'Private delivery browser scenarios failed')
  console.log('Cross-site invitation, delivery retry and two-device routing, key exchange between own devices, archiving, waiting messages and groups passed.')
} finally {
  await browser?.close()
  for (const app of apps) if (app.exitCode === null && app.signalCode === null) {
    const exited = once(app, 'exit')
    app.kill('SIGKILL') // Disposable. A graceful stop can take most of a minute.
    await exited
  }
  await relay?.stop()
  clearTimeout(limit)
  await rm(dir, { recursive: true, force: true })
}

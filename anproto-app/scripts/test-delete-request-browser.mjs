// Build the app first, then run this with a sibling APDS checkout:
// node anproto-app/scripts/test-delete-request-browser.mjs ../apds
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from './isolated-browser.mjs'
import { waitInPage } from './wait-in-page.mjs'

const apds = resolve(process.argv[2] ?? '../apds')
const app = fileURLToPath(new URL('../../', import.meta.url))
const temp = await mkdtemp(join(tmpdir(), 'anproto-delete-request-'))
const children = []
let browser

async function launch(cwd, entry, env) {
  const child = spawn(process.execPath, [entry], { cwd, env: { ...process.env, ...env } })
  children.push(child)
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk })
  for (let attempt = 0; attempt < 200 && child.exitCode === null; attempt++) {
    const port = output.match(/listening on 127\.0\.0\.1:(\d+)/i)?.[1]
    if (port) return { child, port, origin: 'http://127.0.0.1:' + port }
    await delay(50)
  }
  throw Error(output)
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const exited = once(child, 'exit')
  child.kill('SIGKILL')
  await exited
}
const relay = (name, port = '0', requests = '') => launch(apds, 'serve-node.mjs', {
  APDS_HOST: '127.0.0.1', APDS_PORT: port, APDS_PEER: '', APDS_GIT_REPOS: '', APDS_SERVE_GIT_CLONES: '',
  APDS_DATA_DIR: join(temp, name), APDS_DELETE_REQUESTS: requests,
})

try {
  const { an } = await import(pathToFileURL(join(apds, 'lib/an.js')))
  const { yaml } = await import(pathToFileURL(join(apds, 'lib/yaml.js')))
  const own = await an.gen()
  async function signed(body, keypair, name) {
    const content = await yaml.create({ name }, body)
    const signature = await an.sign(await an.hash(content), keypair)
    return { id: await an.hash(signature), signature, content }
  }
  const spam = await signed('Accidental fixture one', await an.gen(), 'Throwaway')
  const second = await signed('Accidental fixture two', await an.gen(), 'Throwaway')
  const mine = await signed('My own fixture', own, 'Reader')
  const real = await signed('A fixture to keep', await an.gen(), 'Friend')
  const records = [spam, second, mine, real]
  const reason = 'Accidental fixtures. Please delete them.'
  const file = join(temp, 'requests.json')
  await writeFile(file, JSON.stringify({ requests: [{ reason, ids: [spam.id, second.id, mine.id] }] }))

  let main = await relay('main')
  // This relay never agrees to delete and keeps offering every record.
  const other = await relay('other')
  for (const { origin } of [main, other]) for (const record of records) {
    assert.equal((await fetch(origin + '/records', { method: 'POST', body: JSON.stringify(record) })).status, 201)
  }
  const site = await launch(app, 'serve-app-node.js', {
    HOST: '127.0.0.1', PORT: '0', DATA_DIR: join(temp, 'app'), APDS_ORIGIN: other.origin,
    APDS_RELAY_URL: main.origin.replace('http', 'ws') + '/', NOTIFICATIONS_RELAY_POLL_MS: '0',
  })

  browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  })
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 800 } })
  const page = await context.newPage()
  page.setDefaultTimeout(20000)
  await page.goto(site.origin + '/manifest.webmanifest')
  await page.evaluate(async ({ keypair, peer }) => {
    localStorage.setItem('wiredove-shadcn:peer-relays', JSON.stringify([peer]))
    localStorage.setItem('wiredove-shadcn:default-relay-enabled:' + peer, 'true')
    await new Promise((done, fail) => {
      const request = indexedDB.open('wiredove-shadcn-preview-archive-private-v1', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('kv').put(keypair, 'keypair')
      request.onsuccess = () => { request.result.close(); done() }
      request.onerror = () => fail(request.error)
    })
  }, { keypair: own, peer: other.origin.replace('http', 'ws') + '/' })

  const prompt = page.getByRole('region', { name: 'Delete request' })
  const post = record => page.locator('article, [data-slot=card]').getByText(record.content.split('\n').at(-1), { exact: true }).first()
  const checked = () => page.waitForResponse(main.origin + '/delete-requests')
  // Search every database for a record, wherever it is stored.
  const stored = id => page.evaluate(async ({ id, signature }) => {
    const found = []
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((done, fail) => {
        const request = indexedDB.open(name)
        request.onsuccess = () => done(request.result)
        request.onerror = () => fail(request.error)
      })
      for (const table of db.objectStoreNames) {
        const store = db.transaction(table).objectStore(table)
        const [keys, values] = await Promise.all([store.getAllKeys(), store.getAll()].map(request =>
          new Promise(done => { request.onsuccess = () => done(request.result) })))
        keys.forEach((key, index) => {
          const text = JSON.stringify([key, values[index]]) ?? ''
          if (text.includes(id) || text.includes(signature)) found.push(name + ' ' + JSON.stringify(key))
        })
      }
      db.close()
    }
    return found
  }, { id, signature: records.find(record => record.id === id).signature })

  await Promise.all([checked(), page.goto(site.origin + '/')])
  for (const record of records) await post(record).waitFor()
  await waitInPage(page, async () => (await indexedDB.databases()).some(db => db.name.endsWith(':verified-site-records-v1')))
  await delay(1500)
  assert.ok((await stored(spam.id)).length > 1, 'the post should be stored before deletion')
  assert.equal(await prompt.count(), 0, 'no relay has asked yet')

  await stop(main.child)
  main = await relay('main', main.port, file)
  await page.reload()
  await prompt.waitFor()
  assert.match(await prompt.innerText(), new RegExp('127\\.0\\.0\\.1:' + main.port + ' asks you to delete 2 posts'))
  assert.ok((await prompt.innerText()).includes(reason))
  await prompt.getByText('Review 2 posts').click()
  assert.equal(await prompt.getByRole('listitem').count(), 2, 'the reader’s own post is never listed')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  if (process.env.SCREENSHOT) await page.screenshot({ path: process.env.SCREENSHOT })

  // Keep is remembered and removes nothing.
  await prompt.getByRole('button', { name: 'Keep' }).click()
  await prompt.waitFor({ state: 'detached' })
  await Promise.all([checked(), page.reload()])
  await post(spam).waitFor()
  await delay(1000)
  assert.equal(await prompt.count(), 0)

  await page.evaluate(() => localStorage.removeItem('wiredove-shadcn:kept-posts'))
  await page.goto(site.origin + '/#' + spam.id)
  await page.reload()
  await prompt.getByRole('button', { name: 'Delete from this browser' }).click()
  await page.waitForEvent('load')
  await post(real).waitFor()
  await post(mine).waitFor()

  // Both the site and the other relay still offer the posts. Reload and
  // resend them directly; no store may accept them again.
  await Promise.all([checked(), page.reload()])
  await post(real).waitFor()
  for (const record of [spam, second]) for (const body of [record.content, record.signature]) {
    await fetch(other.origin + '/gossip', { method: 'POST', body })
  }
  await delay(6000)
  for (const record of [spam, second]) {
    assert.deepEqual(await stored(record.id), [])
    assert.equal(await post(record).count(), 0)
  }
  assert.equal(await prompt.count(), 0)
  assert.ok((await stored(real.id)).length && (await stored(mine.id)).length)
  await page.goto(site.origin + '/#' + spam.id)
  await page.getByText('You deleted this post').waitFor()
  console.log('Verified keep, delete, and refusal of redelivered posts.')
} finally {
  await browser?.close()
  await Promise.all(children.map(stop))
  await rm(temp, { recursive: true, force: true })
}

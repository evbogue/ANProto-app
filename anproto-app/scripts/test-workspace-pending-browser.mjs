// Build the App first. Run from repository root:
// node anproto-app/scripts/test-workspace-pending-browser.mjs
// Uses a disposable HTTP Git gateway with controlled availability and real App UI.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'

const repo = 'a'.repeat(43), old = 'b'.repeat(40), rev = 'c'.repeat(40)
const readme = '# Delayed bundle smoke test\n\n- [ ] Reader serves old tip until verification.\n'
let state = 'pending'
const requests = []
const repository = { id: repo, name: 'Disposable role-swap fixture', ref: 'refs/heads/main', writers: [] }
const upstream = createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost')
  const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (u.pathname === '/api/git/' + repo + '/refs') {
    const commit = state === 'ready' ? rev : old
    return reply(200, { branch: commit, revision: { commit }, branches: [{ ref: 'refs/heads/main', commit }], tags: [] })
  }
  if (!u.pathname.startsWith('/api/git/' + repo + '/')) return reply(404, { error: 'missing' })
  requests.push(u.searchParams.get('rev'))
  if (state === 'pending') return reply(409, { error: 'pending', message: 'Waiting for Git bundle verification' })
  if (state === 'conflict') return reply(409, { error: 'conflict', tips: [old, rev] })
  if (state === 'missing') return reply(404, { error: 'missing' })
  if (u.searchParams.get('rev') !== rev) return reply(400, { error: 'invalid' })
  const base = { repository, revision: { ref: null, commit: rev } }
  if (u.pathname.endsWith('/commit')) return reply(200, { ...base, path: '', details: { hash: rev, author: 'Fixture', date: '2026-01-01', parents: [old], message: 'Recover delayed bundle' }, files: [] })
  if (u.pathname.endsWith('/blob')) return reply(200, { ...base, path: 'README.md', file: { state: 'text', text: readme } })
  return reply(404, { error: 'missing' })
})
const dir = await mkdtemp(join(tmpdir(), 'workspace-pending-'))
let app, browser
try {
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const gateway = 'http://127.0.0.1:' + upstream.address().port
  const localOnly = `const original = globalThis.fetch; globalThis.fetch = (input, options) => {
    if (new URL(input instanceof Request ? input.url : input).hostname !== '127.0.0.1') throw Error('Non-local fixture request');
    return original(input, { ...options, redirect: 'error' });
  }`
  app = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(localOnly), 'serve-app-node.js'], { env: {
    ...process.env, HOST: '127.0.0.1', PORT: '0', DATA_DIR: dir, APDS_ORIGIN: gateway,
    APDS_RELAY_URL: gateway.replace('http:', 'ws:'), APDS_ALTERNATE_RELAY_URL: '',
    WORKSPACE_GIT_UPSTREAM: gateway, ANPROTO_RECORD_SYNC: '0', SITE_FEED_AUTHOR: '',
    ANPROTO_GIT_UPSTREAM: '', ANPROTO_GIT_REPO: '', ANPROTO_GIT_REPOSITORIES: '',
  } })
  const origin = await new Promise((ready, reject) => {
    let logs = ''
    const timer = setTimeout(() => reject(Error('App startup timed out: ' + logs)), 10000)
    for (const output of [app.stdout, app.stderr]) output.on('data', chunk => {
      logs += chunk
      const match = /ANProto App listening on (127\.0\.0\.1:\d+)/.exec(logs)
      if (match) { clearTimeout(timer); ready('http://' + match[1]) }
    })
    app.once('error', error => { clearTimeout(timer); reject(error) })
    app.once('exit', code => { clearTimeout(timer); reject(Error('App exited: ' + code + '\n' + logs)) })
  })
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark', serviceWorkers: 'block' })
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.routeWebSocket('**/*', route => route.close())
  await context.route('https://esm.sh/gh/evbogue/apds@4934fac/apds.js', route => route.fulfill({
    contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' },
    body: `export const apds = { start: async () => {}, pubkey: async () => '', keypair: async () => '', getOpenedLog: async () => [],
      getHashLog: async () => [], getLatest: async () => null, query: async () => [], get: async () => null, put: async () => {} }`
  }))
  const page = await context.newPage()
  const root = origin + '/#workspace/git/' + repo
  const pending = page.getByRole('status').filter({ hasText: 'Waiting for Git bundle verification' })
  const waitPending = async () => {
    await pending.waitFor()
    assert.ok((await pending.innerText()).includes(rev))
    assert.equal(await page.getByText('Repository, revision, or path not found.').count(), 0)
  }
  await page.goto(root + '/commit?rev=' + rev)
  await waitPending()
  const refs = await (await fetch(origin + '/api/git/' + repo + '/refs')).json()
  assert.equal(refs.revision.commit, old)
  assert.equal(await page.getByText('Recover delayed bundle', { exact: true }).count(), 0)
  if (process.env.PENDING_SCREENSHOT) await page.screenshot({ path: process.env.PENDING_SCREENSHOT })
  state = 'ready'
  // No click: the same pinned revision retries and recovers automatically.
  await page.getByText('Recover delayed bundle', { exact: true }).waitFor({ timeout: 12000 })
  await pending.waitFor({ state: 'hidden' })
  assert.equal(await page.getByRole('link', { name: 'Permalink at commit ' + rev }).getAttribute('title'), rev)
  assert.equal(new URL(page.url()).search, '')
  assert.ok(page.url().endsWith('/commit?rev=' + rev))
  state = 'pending'
  await page.goto(root + '/blob/README.md?rev=' + rev)
  await waitPending()
  state = 'ready'
  await page.locator('pre[aria-label="README.md"]').waitFor({ timeout: 12000 })
  assert.equal((await page.locator('pre[aria-label="README.md"]').innerText()).trim(), readme.trim())
  await pending.waitFor({ state: 'hidden' })
  assert.equal(await page.getByRole('link', { name: 'Permalink at commit ' + rev }).getAttribute('title'), rev)
  state = 'conflict'
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await page.getByText('Conflicting signed branch updates:', { exact: false }).waitFor()
  assert.equal(await pending.count(), 0)
  state = 'missing'
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await page.getByText('Repository, revision, or path not found.').waitFor()
  assert.equal(await pending.count(), 0)
  assert.ok(requests.length >= 6)
  assert.ok(requests.every(value => value === rev), 'all Git reads must retain the exact pinned revision')
  console.log('Workspace pending commit/README recovery, conflict and missing states passed')
} finally {
  await browser?.close()
  if (app && app.exitCode === null && app.signalCode === null) { const exited = once(app, 'exit'); app.kill(); await exited }
  await new Promise(done => upstream.close(done))
  await rm(dir, { recursive: true, force: true })
}

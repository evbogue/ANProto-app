// Build the application, then run this from the repository root.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { performance } from 'node:perf_hooks'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { chromium } from './isolated-browser.mjs'
import { waitForOfflineShell } from './wait-in-page.mjs'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import { createProtocol } from '../../shared/client/protocol.js'
import { hash, manifestBytes, SIZE } from '../../shared/vendor/andfs/core.js'

const dir = await mkdtemp(join(tmpdir(), 'anproto-browser-git-'))
const blocks = new Map()
const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim()
const protocol = createProtocol({ an, yaml })
const key = await an.gen()
const sign = fields => protocol.compose(key, '', { anbot: 1, ...fields })
const seed = await sign({ type: 'git-repo', name: 'Browser Git fixture', defaultRef: 'refs/heads/main' })
const repo = seed.id.replaceAll('+', '-').replaceAll('/', '_').slice(0, -1)
const records = [seed]
let blocked
let jsonRequests = 0
let blockRequests = 0
let inventoryGate
let feedPages = 0
let inlinePages = 0
let browser
let server

async function storeBlock(bytes) {
  const id = await hash(bytes)
  blocks.set(id, bytes)
  return id
}

async function update(previous, baseCommit) {
  const file = join(dir, 'test.bundle')
  git('bundle', 'create', file, 'HEAD', 'refs/heads/main', ...(baseCommit ? ['^' + baseCommit] : []))
  const bytes = await readFile(file)
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += SIZE) {
    chunks.push(await storeBlock(bytes.subarray(offset, offset + SIZE)))
  }
  const id = await storeBlock(manifestBytes({ size: bytes.length, chunks }))
  return sign({
    type: 'git-update', repo: { format: 'anproto', id: seed.id }, ref: 'refs/heads/main',
    commit: git('rev-parse', 'HEAD'), objectFormat: 'sha1',
    ...(previous && { previous: previous.id }),
    bundle: baseCommit ? { id, format: 'andfs-git-increment-v1', baseCommit } : { id, format: 'andfs-v1' },
  })
}

try {
  git('init', '-b', 'main')
  git('config', 'user.email', 'fixture@example.test')
  git('config', 'user.name', 'Git fixture')
  await mkdir(join(dir, 'docs'))
  await writeFile(join(dir, 'docs', 'example.txt'), 'First version\n')
  await mkdir(join(dir, 'untouched'))
  await writeFile(join(dir, 'untouched', 'large.bin'), Buffer.alloc(200000))
  await writeFile(join(dir, 'z.txt'), 'Old extra file\n')
  git('add', 'docs', 'untouched', 'z.txt')
  git('commit', '-m', 'Initial fixture')
  const first = await update()
  records.push(first)
  await writeFile(join(dir, 'docs', 'example.txt'), 'Second version\n')
  await writeFile(join(dir, 'z.txt'), 'Changed extra file\n')
  git('commit', '-am', 'Incremental fixture')
  const second = await update(first, first.parsed.commit)
  records.push(second)
  blocked = second.parsed.bundle.id
  const requested = new Set()
  let objectMode = 'available'
  server = createServer(async (req, res) => {
    const { pathname, searchParams } = new URL(req.url, 'http://localhost')
    if (pathname === '/api/git/' + repo + '/objects') {
      if (objectMode === 'unsupported') return res.writeHead(404).end()
      const ids = searchParams.has('history')
        ? git('rev-list', '--max-count=64', searchParams.get('oid')).split('\n')
        : searchParams.getAll('oid')
      const objects = ids.map(oid => {
        requested.add(oid)
        const type = git('cat-file', '-t', oid)
        const content = objectMode === 'bad' ? 'YmFk' : execFileSync('git', ['cat-file', type, oid], { cwd: dir }).toString('base64')
        return { oid, type, content }
      })
      return res.end(JSON.stringify({ objects }))
    }
    if (pathname.startsWith('/api/git/')) jsonRequests++
    if (pathname === '/records/sync') {
      if (inventoryGate) await inventoryGate
      res.writeHead(200, { 'Content-Type': 'application/json' })
      const ids = searchParams.getAll('id')
      if (ids.length) return res.end(JSON.stringify({ records: records.filter(record => ids.includes(record.id)) }))
      if (!searchParams.has('repo')) feedPages++
      const generation = '00000000-0000-4000-8000-000000000001'
      const offset = Number(searchParams.get('cursor')?.split(':')[1] || 0)
      if (searchParams.get('view') === 'git-browser') {
        inlinePages++
        return res.end(JSON.stringify({ records: records.slice(offset), more: false, reset: false, cursor: generation + ':' + records.length }))
      }
      return res.end(JSON.stringify({ ids: records.slice(offset).map(record => record.id), more: false, reset: false, cursor: generation + ':' + records.length }))
    }
    if (pathname.startsWith('/andfs/blocks/')) {
      blockRequests++
      const id = pathname.split('/').at(-1)
      if (id !== blocked && blocks.has(id)) return res.end(blocks.get(id))
    }
    if (pathname === '/' || pathname === '/post-notifications.js' || pathname.startsWith('/assets/')) {
      const file = pathname === '/' ? '/index.html' : pathname
      const bytes = await readFile('anproto-app/dist' + file).catch(() => null)
      if (bytes) {
        const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[extname(file)]
        res.writeHead(200, { 'Content-Type': type || 'application/octet-stream' })
        return res.end(bytes)
      }
    }
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined, args: ['--no-sandbox'] })
  const context = await browser.newContext()
  const page = await context.newPage()
  const url = 'http://127.0.0.1:' + server.address().port + '/#workspace/git/' + repo
  const pinned = second.parsed.commit
  const sparse = await browser.newPage()
  sparse.setDefaultTimeout(8000)
  await sparse.goto(url + '/tree/docs?rev=' + pinned)
  await sparse.getByRole('link', { name: 'example.txt' }).waitFor()
  assert.deepEqual(requested, new Set([pinned, git('rev-parse', 'HEAD^{tree}'), git('rev-parse', 'HEAD:docs')]))
  await sparse.goto(url + '/commit?rev=' + pinned)
  await sparse.getByText('+Second version', { exact: false }).waitFor()
  const deferred = git('rev-parse', 'HEAD:z.txt')
  assert.ok(!requested.has(deferred))
  assert.ok(!requested.has(git('rev-parse', 'HEAD:untouched')))
  await sparse.locator('summary').filter({ hasText: 'z.txt' }).click()
  await sparse.getByText('+Changed extra file', { exact: false }).waitFor()
  assert.ok(requested.has(deferred))
  await sparse.goto(url + '/commits?rev=' + pinned)
  await sparse.getByText('Initial fixture', { exact: true }).first().waitFor()
  await sparse.goto(url)
  await sparse.getByRole('link', { name: 'docs' }).waitFor()
  await sparse.goto(url + '/blob/docs/example.txt?rev=' + pinned)
  await sparse.getByText('Second version', { exact: true }).waitFor()
  await waitForOfflineShell(sparse)
  await sparse.context().setOffline(true)
  await sparse.reload()
  await sparse.getByText('Second version', { exact: true }).waitFor()
  await sparse.close()
  assert.equal(blockRequests, 0)
  assert.ok(!requested.has(git('rev-parse', 'HEAD:untouched/large.bin')))
  console.log('Verified selective tree, lazy patches, history, overview and offline file without bundles.')
  objectMode = 'bad'
  const pending = page.getByText("We couldn’t find the Git data for this revision.")
  await page.goto(url + '/commit?rev=' + pinned)
  await pending.waitFor()
  assert.equal(await page.getByText('Initial fixture', { exact: true }).filter({ visible: true }).count(), 0)
  objectMode = 'unsupported'
  blocked = null
  await page.getByText('Incremental fixture', { exact: true }).waitFor()
  await page.getByText('+Second version', { exact: false }).waitFor()
  assert.ok(inlinePages > 0)
  assert.equal(feedPages, 0, 'signed-out repository routes should not download the hidden feed')
  assert.ok(page.workers().some(worker => worker.url().includes('git-pack-worker')))
  await page.getByText('Repository actions', { exact: true }).click()
  await page.getByRole('button', { name: 'Copy clone URL' }).waitFor()
  assert.equal(await page.getByRole('button', { name: /New repository|Add writer|Revoke|Fork|Propose merge|Accept merge/ }).count(), 0)
  await page.goto(url + '/tree/docs?rev=' + pinned)
  await page.getByRole('link', { name: 'example.txt' }).click()
  await page.getByText('Second version', { exact: true }).waitFor()
  await waitForOfflineShell(page)
  await context.setOffline(true)
  await page.reload()
  await page.getByText('Second version', { exact: true }).waitFor()
  assert.ok(page.url().endsWith('?rev=' + pinned))
  await page.goto(url + '/blob/docs/example.txt?rev=' + 'f'.repeat(40))
  await pending.waitFor()
  assert.equal(await page.getByText('Second version', { exact: true }).filter({ visible: true }).count(), 0)
  await context.setOffline(false)

  // Simulate a slow inventory response while the existing revision is already verified.
  // Workspace must show the cached branch, then switch to the newly signed revision.
  await writeFile(join(dir, 'docs', 'example.txt'), 'Third version\n')
  git('commit', '-am', 'Third fixture')
  const third = await update(second, second.parsed.commit)
  records.push(third)
  let refresh
  inventoryGate = new Promise(resolve => { refresh = resolve })
  const requestsBefore = blockRequests
  const start = performance.now()
  try {
    await page.goto(url)
    await page.getByRole('link', { name: 'Permalink at commit ' + pinned }).waitFor({ timeout: 2500 })
    await page.getByText('Checking for newer commits…').waitFor()
    assert.equal(blockRequests, requestsBefore, 'opening the cached revision must not request any blocks')
    console.log('Cached Git tree appeared in ' + Math.round(performance.now() - start) + ' ms while inventory was held.')
  } finally {
    inventoryGate = null
    refresh()
  }
  await page.getByRole('link', { name: 'Permalink at commit ' + third.parsed.commit }).waitFor()
  await page.getByRole('link', { name: 'docs' }).click()
  await page.getByRole('link', { name: 'example.txt' }).click()
  await page.getByText('Third version', { exact: true }).waitFor()
  git('reset', '--hard', first.parsed.commit)
  await writeFile(join(dir, 'docs', 'example.txt'), 'Conflicting version\n')
  git('commit', '-am', 'Conflicting fixture')
  records.push(await update(first))
  await page.goto(url)
  await page.getByText(/signed Git history has conflicting updates/).waitFor()
  assert.equal(await page.getByRole('link', { name: 'docs' }).count(), 0, 'conflicts remove the cached tree')
  assert.equal(jsonRequests, 0)
  const initialFeedPages = feedPages
  await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname === '/records/sync' && !url.searchParams.has('repo') && !url.searchParams.has('id')
    }, { timeout: 5000 }),
    page.getByRole('link', { name: 'Feed', exact: true }).first().click(),
  ])
  assert.ok(feedPages > initialFeedPages, 'opening the feed resumes sync')
  console.log('Verified pinned pending recovery, incremental bundle, diff, tree, offline file, cached-first refresh and signed conflict.')
} finally {
  await browser?.close()
  server?.close()
  await rm(dir, { recursive: true, force: true })
}

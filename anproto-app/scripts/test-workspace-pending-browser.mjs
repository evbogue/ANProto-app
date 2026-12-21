// Build the application, then run this from the repository root.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { chromium } from '../../shared/node_modules/playwright/index.mjs'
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
  git('add', 'docs')
  git('commit', '-m', 'Initial fixture')
  const first = await update()
  records.push(first)
  await writeFile(join(dir, 'docs', 'example.txt'), 'Second version\n')
  git('commit', '-am', 'Incremental fixture')
  const second = await update(first, first.parsed.commit)
  records.push(second)
  blocked = second.parsed.bundle.id
  server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost')
    if (pathname.startsWith('/api/git/')) jsonRequests++
    if (pathname === '/api/git-records') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ records, repo, more: false, cursor: 'fixture:end' }))
    }
    if (pathname.startsWith('/api/git-blocks/')) {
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
  const pending = page.getByText("We couldn’t find the Git data for this revision.")
  await page.goto(url + '/commit?rev=' + pinned)
  await pending.waitFor()
  assert.equal(await page.getByText('Initial fixture', { exact: true }).count(), 0)
  blocked = null
  await page.getByText('Incremental fixture', { exact: true }).waitFor()
  await page.getByText('+Second version', { exact: false }).waitFor()
  await page.goto(url + '/tree/docs?rev=' + pinned)
  await page.getByRole('link', { name: 'example.txt' }).click()
  await page.getByText('Second version', { exact: true }).waitFor()
  await page.waitForFunction(async () => Boolean(await (await caches.open('wiredove-shadcn-offline-shell-v1')).match('/')))
  await context.setOffline(true)
  await page.reload()
  await page.getByText('Second version', { exact: true }).waitFor()
  assert.ok(page.url().endsWith('?rev=' + pinned))
  await page.goto(url + '/blob/docs/example.txt?rev=' + 'f'.repeat(40))
  await pending.waitFor()
  assert.equal(await page.getByText('Second version', { exact: true }).count(), 0)
  await context.setOffline(false)
  git('reset', '--hard', first.parsed.commit)
  await writeFile(join(dir, 'docs', 'example.txt'), 'Conflicting version\n')
  git('commit', '-am', 'Conflicting fixture')
  records.push(await update(first))
  await page.goto(url)
  await page.getByText(/signed Git history has conflicting updates/).waitFor()
  assert.equal(jsonRequests, 0)
  console.log('Verified pinned pending recovery, incremental bundle, diff, tree, offline file and signed conflict.')
} finally {
  await browser?.close()
  server?.close()
  await rm(dir, { recursive: true, force: true })
}

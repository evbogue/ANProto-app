import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { an } from '../vendor/anproto/an.js'
import { yaml } from '../vendor/apds/yaml.js'
import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
import { createProtocol } from '../client/protocol.js'
import { gitCardLinks, gitFeedRows } from '../client/git-feed.js'
import { createGitSubjects, missingGitSubject, withGitSubject } from '../client/git-subjects.js'
import { createPublicShare } from '../server/public-share.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
const protocol = createProtocol({ an, yaml })
const newer = 'a1'.repeat(20), older = 'b2'.repeat(20), unknown = 'c3'.repeat(20)
const log = [{ hash: newer, subject: 'Read <titles> from Git' }, { hash: older, subject: 'Earlier push' }]
const web = id => id.replaceAll('+', '-').replaceAll('/', '_').slice(0, -1)

test('cards of one repository share one log read', async () => {
  let reads = 0
  const subjectOf = createGitSubjects(async () => { reads++; return log })
  assert.deepEqual(await Promise.all([subjectOf('r', newer), subjectOf('r', older), subjectOf('r', newer)]),
    [log[0].subject, log[1].subject, log[0].subject])
  assert.equal(reads, 1)
})

test('failed reads settle to null and are retried only after a pause', async () => {
  let reads = 0, time = 0, online = false
  const subjectOf = createGitSubjects(async () => {
    reads++
    if (!online) throw Error('offline')
    return log
  }, () => time)
  assert.equal(await subjectOf('r', newer), null)
  online = true
  assert.equal(await subjectOf('r', newer), null)
  assert.equal(reads, 1)
  time = 20000
  assert.equal(await subjectOf('r', newer), log[0].subject)
  assert.equal(await subjectOf('r', unknown), null)
})

async function directPush() {
  const owner = await an.gen()
  const sign = parsed => protocol.compose(owner, '', { anbot: 1, ...parsed })
  const repo = await sign({ type: 'git-repo', name: 'Human Repo' })
  const update = await sign({ type: 'git-update', repo: { format: 'anproto', id: repo.id },
    ref: 'refs/heads/master', objectFormat: 'sha1', commit: newer })
  return { repo, update }
}

test('a direct push takes its title from the repository', async () => {
  const { repo, update } = await directPush()
  const missing = missingGitSubject(update)
  assert.deepEqual(missing, { repo: web(repo.id), commit: newer })
  const titled = withGitSubject(update, newer, log[0].subject)
  assert.deepEqual(gitFeedRows(titled, gitCardLinks(titled)), { count: 1, commits: [log[0]] })
  assert.equal(missingGitSubject(titled), null)
})

test('public pages show the title, or render without it when Git is unavailable', async t => {
  const { repo, update } = await directPush()
  const origin = 'https://example.test'
  const page = async readGitLog => {
    const dataDir = await mkdtemp(join(tmpdir(), 'git-subjects-'))
    t.after(() => rm(dataDir, { recursive: true, force: true }))
    const share = await createPublicShare({ origin, dataDir, readGitLog, readRecords: async () => ({
      records: [repo, update].map(({ id, signature, content }) => ({ id, signature, content })), cursor: 'done', more: false }) })
    const response = await share(new Request(origin + '/' + web(update.id)))
    assert.equal(response.status, 200)
    return response.text()
  }
  assert.match(await page(async () => log), /Read &lt;titles&gt; from Git/)
  assert.match(await page(async () => { throw Error('offline') }), /View commit/)
  assert.match(await page(() => new Promise(() => {})), /View commit/)
})

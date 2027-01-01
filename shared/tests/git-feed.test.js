import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { an } from '../vendor/anproto/an.js'
import { yaml } from '../vendor/apds/yaml.js'
import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
import { createProtocol } from '../client/protocol.js'
import { acceptGitFeedRecord, withGitActivity, gitFeedRows, gitCardLinks, gitPushGroups } from '../client/git-feed.js'
import { createPublicShare } from '../server/public-share.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
const protocol = createProtocol({ an, yaml })
const sign = (key, parsed) => protocol.compose(key, '', { anbot: 1, ...parsed })
const envelope = ({ id, signature, content }) => ({ id, signature, content })
const web = id => id.replaceAll('+', '-').replaceAll('/', '_').slice(0,-1)
async function fixtures() {
  const owner = await an.gen(), writer = await an.gen(), stranger = await an.gen()
  const repo = await sign(owner, { type:'git-repo', name:'Human Repo' })
  const commit = 'a1'.repeat(20), ref = 'refs/heads/master'
  const push = await sign(writer, { type:'git-push', repoId:repo.id, ref, commit, name:'Writer' })
  const older = 'b2'.repeat(20)
  const commits = [{hash:commit,subject:'Make the feed readable <safe>'},{hash:older,subject:'Fix the sidebar'},{hash:'d4'.repeat(20),subject:'Third commit'},{hash:'e5'.repeat(20),subject:'Fourth commit'},{hash:'f6'.repeat(20),subject:'Fifth commit with a long subject that must wrap inside the card'}]
  const receipt = await sign(owner, { type:'git-push-receipt', repo:{format:'anproto',id:repo.id}, announcement:envelope(push), count:5, commits })
  const update = await sign(owner, { type:'git-update', repo:{format:'anproto',id:repo.id}, ref, commit, pushId:receipt.id })
  const forged = await sign(stranger, { ...receipt.parsed, commits:[{hash:commit,subject:'Forged title'},{hash:older,subject:'Bad'}] })
  const mismatched = await sign(owner, { ...update.parsed, pushId:forged.id })
  const maliciousUpdate = await sign(stranger, { ...update.parsed, pushId:forged.id })
  const missing = await sign(writer, { type:'git-push', repoId:repo.id, ref, commit:'c3'.repeat(20), name:'Writer' })
  return {repo,push,receipt,update,forged,mismatched,maliciousUpdate,missing,commit,older}
}

test('verified receipts join across reverse order without reconstructing Git', async () => {
  const f = await fixtures()
  const records = new Map()
  for (const row of [f.push,f.forged,f.mismatched,f.update,f.receipt,f.repo,f.missing,f.maliciousUpdate])
    await acceptGitFeedRecord(records,row,protocol.verify)
  const posts = withGitActivity(records)
  const result = posts.find(p=>p.id===f.push.id)
  assert.equal(posts.filter(p=>p.id===f.push.id).length,1)
  assert.equal(posts.some(p=>p.id===f.receipt.id),false)
  assert.deepEqual(gitFeedRows(result,gitCardLinks(result)), {count:5,commits:[
    {hash:f.commit,subject:'Make the feed readable <safe>'},{hash:f.older,subject:'Fix the sidebar'},
    {hash:'d4'.repeat(20),subject:'Third commit'},{hash:'e5'.repeat(20),subject:'Fourth commit'},
    {hash:'f6'.repeat(20),subject:'Fifth commit with a long subject that must wrap inside the card'}]})
  assert.equal(result.gitEvidence.length,3)
  const missing = posts.find(p=>p.id===f.missing.id)
  assert.equal(gitFeedRows(missing,gitCardLinks(missing)).commits[0].subject,'')
})

test('static shows the same signed compact cards, pinned links and neutral fallback', async t => {
  const f = await fixtures()
  const dir = await mkdtemp(join(tmpdir(),'git-feed-share-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const origin='https://example.test'
  const share = await createPublicShare({origin,dataDir:dir,
    readRecords:async()=>({records:[f.update,f.receipt,f.push,f.repo,f.missing].map(envelope),cursor:'done',more:false})})
  const profile = await share(new Request(origin+'/'+web(f.push.author)))
  assert.equal(profile.status,200)
  const html = await profile.text()
  assert.match(html,/Make the feed readable &lt;safe&gt;/)
  assert.match(html,/Fix the sidebar/)
  assert.match(html,/View commit/)
  assert.doesNotMatch(html,/Pushed a1a1a1a to master/)
  // Profile lists use two-line grouped rows; the full card waits behind
  // the expander (and on the permalink, checked below).
  assert.match(html,/class="card git-compact-row git-group-first"/)
  assert.match(html,/class="card git-compact-row git-group-last"/)
  assert.match(html,/git-compact-line2">\s*<span class="git-commit-icon"><svg/)
  assert.match(html,/git-compact-subject[^>]*>Make the feed readable &lt;safe&gt;<\/a>/)
  assert.match(html,/<span class="git-compact-more">\+4 commits<\/span>/)
  assert.match(html,/<summary class="git-compact-expand" aria-label="Expand push details">/)
  assert.ok(html.indexOf('git-compact-details') < html.indexOf('card-actions'),
    'social footer stays inside the collapsed expander')
  assert.match(html, new RegExp('#git/'+web(f.repo.id)+'/commit\\?rev='+f.commit))
  const params = new URLSearchParams([['compact','1'],['id',web(f.push.id)],['id',web(f.missing.id)]])
  const batch = await share(new Request(origin+'/api/public-record?'+params))
  assert.equal(batch.status,200)
  const records = (await batch.json()).records
  assert.deepEqual(new Set(records.map(record=>record.id)),new Set([f.push.id,f.receipt.id,f.update.id,f.repo.id,f.missing.id]))
  for (const record of records) assert.equal((await protocol.verify(record.signature,record.content)).id,record.id)
  const invalid = await share(new Request(origin+'/api/public-record?compact=1&id=bogus'))
  assert.equal(invalid.status,400)
  const post = await share(new Request(origin+'/'+web(f.push.id)))
  assert.equal(post.status,200)
  const body=await post.text()
  assert.match(body,/Make the feed readable &lt;safe&gt;/)
  assert.match(body,/<strong>5 commits<\/strong>/)
  assert.match(body,/<details class="git-more"><summary><span class="git-more-label">Show 2 more<\/span><span class="git-fewer-label">Show fewer commits<\/span><\/summary>/)
  assert.match(body,/Fifth commit with a long subject/)
  assert.equal((body.match(/class="git-branch"/g)||[]).length,1)
  assert.doesNotMatch(body,/git-compact-row/)
  assert.match(body,/data-copy="a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"/)
  assert.match(body,/title="View commit diff"/)
})

test('adjacent same-author same-repo pushes group; others break the run', async () => {
  const f = await fixtures()
  const other = { ...f.missing, id: 'x'.repeat(44), author: f.repo.author }
  const groups = gitPushGroups([f.push, f.missing, other, f.repo, f.push])
  assert.deepEqual(groups.get(f.push.id), { first: true, last: false })
  assert.deepEqual(groups.get(f.missing.id), { first: false, last: true })
  assert.equal(groups.has(other.id), false)
  assert.equal(groups.has(f.repo.id), false)
})

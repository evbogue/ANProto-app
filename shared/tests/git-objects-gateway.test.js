import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { createWorkspaceGitGateway } from '../server/handler.js'
import { gitObjectsQuery } from '../server/git-read.js'

const repo = 'a'.repeat(43)
const oid = 'b'.repeat(40)
const path = '/api/git/' + repo + '/objects'
const query = n => Array.from({ length: n }, () => 'oid=' + oid).join('&')

test('Git object queries accept bounded OIDs and a single optional history', () => {
  const valid = search => gitObjectsQuery(new URL('http://localhost' + path + '?' + search))
  assert.equal(valid(query(1)), true)
  assert.equal(valid(query(32)), true)
  assert.equal(valid(query(1) + '&history=64'), true)
  for (const search of ['', query(33), 'oid=' + oid.toUpperCase(), 'oid=short',
    query(2) + '&history=64', query(1) + '&history=63', query(1) + '&history=64&history=64',
    query(1) + '&other=1']) assert.equal(valid(search), false, search)
  assert.equal(gitObjectsQuery(new URL('http://localhost/api/git/short/objects?' + query(1))), false)
  assert.equal(gitObjectsQuery(new URL('http://localhost/api/git/' + repo + '/commit')), null)
})

test('objects are forwarded read-only to the configured Git origin', async () => {
  const calls = []
  const upstream = createServer((req, res) => {
    calls.push([req.method, req.url])
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ objects: [] }))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  try {
    const gateway = createWorkspaceGitGateway('http://127.0.0.1:' + upstream.address().port)
    const request = (search, method = 'GET') => gateway(new Request('http://app.example' + path + '?' + search, { method }))
    const search = query(1) + '&history=64'
    const response = await request(search)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { objects: [] })
    assert.deepEqual(calls, [['GET', path + '?' + search]])
    for (const method of ['POST', 'PUT', 'HEAD', 'DELETE']) {
      const rejected = await request(query(1), method)
      assert.equal(rejected.status, 405)
      assert.equal(rejected.headers.get('allow'), 'GET')
    }
    assert.equal((await request(query(33))).status, 400)
    assert.equal(calls.length, 1)
  } finally {
    await new Promise(resolve => upstream.close(resolve))
  }
})

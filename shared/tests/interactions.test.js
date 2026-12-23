import assert from 'node:assert/strict'
import { test } from 'node:test'
import { indexInteraction, summarize, validInteraction } from '../client/interactions.js'

const target = 'A'.repeat(43) + '='
const base = { type:'reaction', target, emoji:'👩🏽‍💻', active:true, body:'' }
test('strict metadata and one complete emoji', () => {
  assert(validInteraction(base))
  for (const change of [{ emoji:'hi' },{ emoji:'❤️🔥' },{ target:'bad' },{ active:'true' },{ edit:target },{ body:'hi' }]) {
    assert(!validInteraction({ ...base, ...change }))
  }
})
test('ties, replay, undo, independent reactions and moderation', () => {
  const events = new Map()
  const add = (id, timestamp, author, changes) => indexInteraction(events,{ id,timestamp,author,parsed:{...base,...changes} })
  add('b',2,'ev',{ active:false })
  add('a',2,'ev',{})
  add('a',2,'ev',{})
  add('c',1,'ev',{})
  add('d',3,'ev',{ emoji:'👍' })
  add('e',4,'dot',{})
  assert.equal(summarize(events.get(target)).reactions.length,2)
  assert.deepEqual(summarize(events.get(target), row => row.author === 'dot').reactions.map(([emoji]) => emoji),['👍'])
})

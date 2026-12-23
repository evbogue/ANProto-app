import assert from 'node:assert/strict'
import { test } from 'node:test'
import { indexMessages } from '../src/messages.js'
import { postActivity } from '../src/post-activity.js'

const id = 'A'.repeat(43) + '='
const other = 'B'.repeat(42) + 'A='
const post = { id, author: 'me', parsed: { body: 'My post' } }
const reaction = (timestamp, author, emoji, active = true, target = id) => ({
  id: String(timestamp), timestamp, author, parsed: { type: 'reaction', target, active, emoji, body: '' },
})

test('group active emoji by target and count unique actors after moderation', () => {
  const records = [
    post, { ...post, id: other, author: 'elsewhere' },
    reaction(1, 'Sam', '❤️'), reaction(2, 'Sam', '👍'), reaction(3, 'Jo', '👍'),
    reaction(4, 'me', '❤️'), reaction(5, 'Muted', '🔥'), reaction(6, 'Jo', '👍', true, other),
  ]
  const snapshot = () => indexMessages(records, row => row.author === 'Muted')
  const activity = () => postActivity(snapshot(), 'me')
  assert.equal(snapshot().posts.length, 2)
  assert.deepEqual(postActivity(snapshot(), 'me', { hidden: [id] }), [])
  assert.deepEqual(postActivity(snapshot(), null), [])
  assert.equal(activity().length, 1)
  assert.equal(activity()[0].latest.author, 'Jo')
  assert.equal(activity()[0].others, 1)
  assert.deepEqual(activity()[0].counts, [['👍', 2], ['❤️', 1]])
  records.unshift(reaction(7, 'Jo', '👍', false))
  assert.equal(activity()[0].latest.author, 'Sam')
  assert.equal(activity()[0].others, 0)
  records.push(reaction(8, 'Sam', '👍', false), reaction(9, 'Sam', '❤️', false))
  assert.deepEqual(activity(), [])
})

test('direct replies use verified parents, retain distinct links and respect moderation', () => {
  const reply = (id, author, timestamp, parent) => ({
    id, author, timestamp, parsed: { body: 'Reply', reply: parent, replyto: 'me' },
  })
  const messages = indexMessages([
    post, reply(other, 'me', 1, id), reply('a', 'Jo', 2, id),
    reaction(3, 'Jo', '❤️'), reply('b', 'Jo', 4, other),
    reply('c', 'blocked', 5, id), reply('d', 'muted', 6, id),
    reply('e', 'Jo', 7, id), reply('f', 'Jo', 8, 'Z'.repeat(43) + '='),
    { id: 'edit', timestamp: 9, author: 'Jo', parsed: { edit: 'a', body: 'Updated' } },
  ])
  const policy = { hidden: ['e'], blocked: ['blocked'], muted: ['muted'] }
  const items = postActivity(messages, 'me', policy)
  assert.deepEqual(items.map(item => item.id), ['b', id, 'a'])
  assert.deepEqual(items.map(item => item.kind), ['reply', 'reactions', 'reply'])
  assert.deepEqual(postActivity(messages, 'me', {...policy, hidden:[id]}).map(item => item.id), ['b'])
})

test('group by original, ignore repost removals and recognize unread late arrivals', async () => {
  const {groupActivity} = await import('../src/post-activity.js')
  const repost = (timestamp,active) => ({...reaction(timestamp,'Pat',''),parsed:{type:'repost',target:id,active,body:''}})
  const records = [post, repost(1,true), reaction(4,'Jo','❤️'), reaction(3,'Pat','👍'),
    {id:'quote', timestamp:5, author:'Sam', parsed:{type:'quote', target:id, body:'My thoughts'}}]
  const items = postActivity(indexMessages(records),'me')
  const read = new Set(['4','quote','1'])
  const all = groupActivity(items,'All',read)
  assert.equal(all.length,1)
  assert.equal(all[0].unread,true)
  assert.equal(all[0].rows.length,3)
  assert.equal(groupActivity(items,'Quotes',read)[0].unread,false)
  assert.equal(groupActivity(items,'Reactions',read)[0].unread,true)
  records.unshift(repost(6,false),reaction(7,'Pat','👍',false))
  const remaining = postActivity(indexMessages(records),'me')
  assert.equal(groupActivity(remaining,'All',read)[0].unread,false)
  assert.equal(groupActivity(remaining,'Reposts',read).length,0)
})

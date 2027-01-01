import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mentionQuery, insertMention } from './composer-mentions.js'
import { mentionKeys, mentionKey } from '../../shared/client/mentions.js'
import { postActivity } from './post-activity.js'
import { indexMessages } from './messages.js'

const key = 'A'.repeat(43) + '='
const other = 'B'.repeat(42) + 'A='
test('picks the active @ query and preserves text around the caret', () => {
  const body = 'hey @Ev, thoughts?'
  const range = mentionQuery(body, 7)
  assert.deepEqual(range, {start: 4, end: 7, query: 'Ev'})
  const result = insertMention(body, range, {name:'Ev Bogue', key})
  assert.equal(result.body, 'hey [@Ev Bogue](#author/' + encodeURIComponent(key) + '), thoughts?')
  assert.equal(result.body[result.caret], ',')
  assert.deepEqual(mentionKeys(result.body), [key])
  assert.equal(mentionQuery('test@example.com', 16), null)
  assert.equal(mentionQuery('[@Ev](#author/abc)', 4), null)
  assert.equal(mentionQuery('`@Ev', 4), null)
  assert.equal(mentionQuery('Hey @Ev', 5, 7), null)
})
test('signed Markdown links resolve exact keys, not display names or lines of code', () => {
  const first = insertMention('@Ev', mentionQuery('@Ev', 3), {name:'Ev [Bogue]*',key}).body
  const second = insertMention('@Ev', mentionQuery('@Ev', 3), {name:'Ev [Bogue]*',key:other}).body
  assert.deepEqual(mentionKeys(first + first + second), [key, other])
  assert.deepEqual(mentionKeys('`' + first.trim() + '`'), [])
  assert.deepEqual(mentionKeys('[@Ev](https://evil.test/#author/' + encodeURIComponent(key) + ')'), [])
  assert.equal(mentionKey('#author/%'), null)
})
test('public mentions appear once in Activity, respond to edits and respect moderation', () => {
  const link = '[@Ev](#author/' + encodeURIComponent(key) + ')'
  const own = {id:'own', author:key, timestamp:0, parsed:{body:'original'}}
  const post = {id:'mention',author:other,timestamp:1,parsed:{body:link+' '+link}}
  const messages = indexMessages([own,post])
  assert.deepEqual(postActivity(messages,key).map(x=>[x.id,x.kind]),[['mention','mention']])
  assert.deepEqual(postActivity(messages,key,{muted:[other]}),[])
  assert.deepEqual(postActivity(messages,key,{hidden:['mention']}),[])
  const reply = {...post,id:'reply',parsed:{body:link,reply:own.id}}
  // A real reply uses a valid hash; test same-event deduplication with that path.
  const parent = {...own,id:'C'.repeat(42)+'A='}
  reply.parsed.reply = parent.id
  assert.deepEqual(postActivity(indexMessages([parent,reply]),key).map(x=>x.kind),['reply'])
  messages.edits.set(post.id,[{...post,parsed:{body:'No mention'}}])
  assert.deepEqual(postActivity(messages,key),[])
})

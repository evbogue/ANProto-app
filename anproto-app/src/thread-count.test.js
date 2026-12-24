import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countThreadReplies, threadPostLabel } from '../../shared/client/thread-count.js'
import { collectThread, indexMessages } from './messages.js'

test('thread total includes replies in collapsed branches', () => {
  const post = (key, parent) => ({
    id: key.repeat(43) + '=',
    parsed: parent ? { replyHash: parent.id } : {},
  })
  const root = post('A')
  const reply = post('B', root)
  const nested = post('C', reply)
  const { byId, replies } = indexMessages([root, reply, nested])
  const repliesFor = item => replies.get(item.id) || []
  const concealed = () => false

  const collapsed = collectThread(root, byId, new Set(), repliesFor, concealed)
  assert.deepEqual(collapsed.rows.map(row => row.post), [root, reply])
  assert.equal(countThreadReplies(root, repliesFor, concealed), 2)
  assert.equal(threadPostLabel(countThreadReplies(root, repliesFor, concealed) + 1), '3 posts in thread')

  const openedFromReply = collectThread(nested, byId, new Set(), repliesFor, concealed)
  assert.equal(openedFromReply.rows[0].post, root)
})

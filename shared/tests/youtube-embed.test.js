import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseMessageBody } from '../client/ui/body.js'
import { parseYouTubeURL } from '../client/ui/youtube.js'

const id = 'dQw4w9WgXcQ'

test('parses watch, short, shorts, live, and embed URLs with start times', () => {
  assert.equal(parseYouTubeURL(`https://www.youtube.com/watch?v=${id}`).id, id)
  assert.equal(parseYouTubeURL(`https://youtu.be/${id}?t=1m30s`).start, 90)
  assert.equal(parseYouTubeURL(`https://youtu.be/${id}?t=2m`).start, 120)
  assert.equal(parseYouTubeURL(`https://youtu.be/${id}#t=1h2m`).start, 3720)
  assert.equal(parseYouTubeURL(`https://youtu.be/${id}?t=9999999999999999999999999`).start, 0)
  assert.equal(parseYouTubeURL(`https://youtu.be/${id}?t=-3`).start, 0)
  assert.equal(parseYouTubeURL(`https://www.youtube.com/shorts/${id}`).shorts, true)
  assert.equal(parseYouTubeURL(`https://m.youtube.com/live/${id}`).id, id)
  assert.equal(parseYouTubeURL(`https://www.youtube-nocookie.com/embed/${id}?start=45`).start, 45)
  assert.match(parseYouTubeURL(`https://youtu.be/${id}`).embed,
    /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?autoplay=1&rel=0&playsinline=1$/)
})

test('rejects lookalike hosts and unsafe URLs', () => {
  for (const value of [
    `https://youtube.com.evil.example/watch?v=${id}`,
    `https://evil-youtube.com/watch?v=${id}`,
    `http://www.youtube.com/watch?v=${id}`,
    `javascript:alert(1)`,
    `https://www.youtube.com/watch?v=short`,
    `https://www.youtube.com/watch?v=${id}extra`,
    `https://user@www.youtube.com/watch?v=${id}`,
  ]) assert.equal(parseYouTubeURL(value), null, value)
})

test('only a standalone URL becomes a player block', () => {
  const standalone = parseMessageBody(`Watch this\n\nhttps://www.youtube.com/watch?v=${id}&t=90`)
  assert.equal(standalone.at(-1).youtube.id, id)
  assert.equal(standalone.at(-1).youtube.start, 90)
  const inline = parseMessageBody(`inline https://youtu.be/${id} here`)
  assert.ok(!inline.some(block => block.youtube))
  const labelled = parseMessageBody(`[Lex Fridman](https://www.youtube.com/watch?v=${id})`)
  assert.ok(!labelled.some(block => block.youtube))
  const code = parseMessageBody('`https://youtu.be/' + id + '`')
  assert.ok(!code.some(block => block.youtube))
})

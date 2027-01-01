import assert from 'node:assert/strict'
import { test } from 'node:test'
import { downloadComplete, percentDone, pushState, summarize, timeLeft, trackBundles } from './git-download-progress.js'

const piece = (saved, bytes = 1000) => ({ saved, bytes })
const base = { id: 'base', commit: 'a', full: true, size: 3000, pieces: [piece(true), piece(false), piece(false)] }
const push = { id: 'push', commit: 'b', full: false, size: 1000, pieces: [piece(false)] }

test('counts saved pieces first and estimates from the measured speed', () => {
  let time = 0, state
  const progress = trackBundles([base, push], next => { state = next }, () => time)
  assert.deepEqual([state.saved, state.pieces, state.size, state.bytesLeft, state.secondsLeft], [1, 4, 4000, 3000, null])
  assert.equal(summarize(state), '1 of 4 pieces saved · waiting for 3 · <0.1 of <0.1 MB')
  assert.equal(percentDone(state), 25)
  time = 500
  progress.received('base', 1)
  assert.equal(state.secondsLeft, null)
  time = 6000
  progress.received('base', 2)
  // 2000 bytes in six seconds leaves three seconds for the last 1000.
  assert.deepEqual([state.saved, state.bytesLeft, state.secondsLeft], [3, 1000, 3])
  progress.received('base', 0)
  progress.received('base', 2)
  assert.equal(state.saved, 3, 'stored or repeated pieces do not count as downloads')
  progress.verified('base', 'First')
  assert.deepEqual(state.pushes.map(pushState), ['Verified', 'Waiting, 1 piece'])
  progress.received('push', 0)
  assert.equal(state.secondsLeft, null)
  assert.equal(pushState(state.pushes[1]), 'Saved, checking')
  assert.equal(summarize(state), 'All 4 pieces saved · <0.1 MB · checking')
  progress.verified('push', 'Second')
  assert.equal(summarize(state), 'All 4 pieces saved · <0.1 MB')
})

test('two full rounds of pieces are enough to judge the speed', () => {
  let time = 0, state
  const pieces = Array.from({ length: 24 }, () => piece(false))
  const progress = trackBundles([{ ...base, size: 24000, pieces }], next => { state = next }, () => time)
  time = 1500
  for (let i = 0; i < 11; i++) progress.received('base', i)
  assert.equal(state.secondsLeft, null)
  progress.received('base', 11)
  assert.equal(state.secondsLeft, 2)
})

test('a push without its manifest is listed without an estimate', () => {
  let time = 0, state
  const progress = trackBundles([base, { ...push, size: null, pieces: [] }], next => { state = next }, () => time)
  time = 6000
  progress.received('base', 1)
  assert.deepEqual([state.sized, state.secondsLeft], [false, null])
  assert.equal(summarize(state), '2 pieces saved · waiting for 2 pushes')
  assert.equal(pushState(state.pushes[1]), 'Waiting')
  assert.deepEqual([timeLeft(null), timeLeft(9), timeLeft(61)], ['', 'about 9s left', 'about 2 min left'])
})

test('hide completed downloads only after every push is verified', () => {
  let state
  const progress = trackBundles([base, push], next => { state = next })
  progress.verified('base', 'First')
  progress.received('push', 0)
  assert.equal(downloadComplete(state), false)
  progress.verified('push', 'Second')
  assert.equal(downloadComplete(state), true)
  assert.equal(downloadComplete({ pushes: [] }), false)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { peopleByActivity, recentlyActive } from './people-ranking.js'

test('people active within 30 days rank by day, then follows, then recency', () => {
  const now = Date.UTC(2026, 11, 28, 18)
  const hour = 60 * 60 * 1000
  const activity = new Map([
    ['newest', now - hour],
    ['followedToday', now - 3 * hour],
    ['olderToday', now - 2 * hour],
    ['followedYesterday', now - 24 * hour],
    ['atCutoff', now - 30 * 24 * hour],
    ['stale', now - 30 * 24 * hour - 1],
  ])
  const follows = new Set(['followedToday', 'followedYesterday', 'stale', 'unknown'])
  const active = recentlyActive(activity, now)
  const people = [...activity.keys(), 'unknown']
    .filter(active)
    .map(key => ({ key, name: key }))
    .sort(peopleByActivity(activity, follows))
  assert.deepEqual(people.map(({ key }) => key), [
    'followedToday', 'newest', 'olderToday', 'followedYesterday', 'atCutoff',
  ])
})

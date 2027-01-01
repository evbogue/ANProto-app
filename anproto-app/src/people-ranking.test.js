import assert from 'node:assert/strict'
import test from 'node:test'
import { peopleByActivity, recentlyActive, searchPeople } from './people-ranking.js'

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

test('search matches names and keys in input order and skips ineligible keys', () => {
  const names = new Map([['key-a', 'Alice'], ['key-b', null], ['key-c', 'Calico']])
  const search = query => searchPeople(names.keys(), query, key => names.get(key)).map(row => row.key)
  assert.deepEqual(search(' ALI '), ['key-a', 'key-c'])
  assert.deepEqual(search('KEY-C'), ['key-c'])
  assert.deepEqual(search('key-b'), [])
  assert.deepEqual(search(''), ['key-a', 'key-c'])
})

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { an } from '../vendor/anproto/an.js'
import { inboxPayload } from '../client/private-inbox.js'

// MLS delivery service: KeyPackage pool + Welcome deposit inbox, per author.
// The relay sees deposits, timing and sizes. It never sees message content:
// tickets are signed invitations whose payload is an MLS Welcome, and the
// sender identity is signed inside the ticket, so deposits are unauthenticated.
const authorId = /^[A-Za-z0-9+/]{43}=$/
const digest = (value) => createHash('sha256').update(value).digest('hex')
const headers = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
}
const reply = (data, status = 200) => Response.json(data, { status, headers })

async function authorized(action, author, body, proof, timestamp) {
  if (typeof proof !== 'string' || proof.slice(0, 44) !== author) return false
  if (!Number.isSafeInteger(timestamp) || Math.abs(Date.now() - timestamp) > 300000) return false
  try {
    const opened = await an.open(proof)
    return /^\d{13}/.test(opened) && opened.slice(13) === (await an.hash(inboxPayload(action, author, timestamp, digest(body))))
  } catch {
    return false
  }
}

export function privateInbox(directory) {
  let db
  function database() {
    if (db) return db
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    db = new DatabaseSync(join(directory, 'private-inbox.sqlite'))
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS inboxes(author TEXT PRIMARY KEY, created INTEGER);
      CREATE TABLE IF NOT EXISTS packages(author TEXT, offer TEXT, created INTEGER, PRIMARY KEY(author,offer));
      CREATE TABLE IF NOT EXISTS deposits(id TEXT PRIMARY KEY, author TEXT, ticket TEXT, created INTEGER);
      CREATE TABLE IF NOT EXISTS claims(author TEXT, hour INTEGER, count INTEGER, PRIMARY KEY(author,hour));`)
    return db
  }
  return async (request) => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    const url = new URL(request.url)
    const parts = url.pathname.split('/').filter(Boolean)
    const author = decodeURIComponent(parts.at(-2) || '')
    const action = parts.at(-1)
    if (!authorId.test(author)) return reply({}, 400)
    const sql = database()
    if (request.method === 'GET' && action === 'status') {
      const known = sql.prepare('SELECT author FROM inboxes WHERE author=?').get(author)
      const { n } = sql.prepare('SELECT COUNT(*) n FROM packages WHERE author=?').get(author)
      return reply({ enabled: Boolean(known), packages: n })
    }
    if (request.method !== 'POST') return reply({}, 405)
    const body = await request.text()
    if (body.length > 262144) return reply({}, 413)
    let data
    try {
      data = JSON.parse(body)
    } catch {
      return reply({}, 400)
    }
    if (action === 'claim') {
      // Claiming burns a one-time package, so bound how fast a pool drains.
      const hour = Math.floor(Date.now() / 3600000)
      sql.exec('BEGIN IMMEDIATE')
      try {
        const row = sql
          .prepare('INSERT INTO claims VALUES(?,?,1) ON CONFLICT(author,hour) DO UPDATE SET count=count+1 RETURNING count')
          .get(author, hour)
        if (row.count > 60) {
          sql.exec('ROLLBACK')
          return reply({ error: 'rate-limited' }, 429)
        }
        const pkg = sql.prepare('SELECT offer FROM packages WHERE author=? ORDER BY created LIMIT 1').get(author)
        if (!pkg) {
          sql.exec('COMMIT')
          return reply({ error: 'not-enabled' }, 404)
        }
        sql.prepare('DELETE FROM packages WHERE author=? AND offer=?').run(author, pkg.offer)
        sql.exec('COMMIT')
        return reply({ offer: pkg.offer })
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    }
    if (action === 'deposit') {
      if (typeof data.ticket !== 'string' || data.ticket.length > 65536) return reply({}, 400)
      const { n } = sql.prepare('SELECT COUNT(*) n FROM deposits WHERE author=?').get(author)
      if (n >= 100) return reply({ error: 'inbox-full' }, 429)
      const id = randomUUID()
      sql.prepare('INSERT INTO deposits VALUES(?,?,?,?)').run(id, author, data.ticket, Date.now())
      return reply({ id })
    }
    if (!['packages', 'poll', 'ack'].includes(action)) return reply({}, 404)
    // The proof signs the body without the proof itself.
    const { proof, timestamp, ...unsigned } = data
    if (!(await authorized(action, author, JSON.stringify(unsigned), proof, timestamp))) return reply({}, 403)
    if (action === 'packages') {
      const offers = Array.isArray(data.packages) ? data.packages : []
      if (!offers.length || offers.length > 40) return reply({}, 400)
      if (offers.some((offer) => typeof offer !== 'string' || offer.length > 8192 || !/^[A-Za-z0-9+/]+=*$/.test(offer)))
        return reply({}, 400)
      sql.prepare('INSERT OR IGNORE INTO inboxes VALUES(?,?)').run(author, Date.now())
      const insert = sql.prepare('INSERT OR IGNORE INTO packages VALUES(?,?,?)')
      for (const offer of offers) insert.run(author, offer, Date.now())
      const { n } = sql.prepare('SELECT COUNT(*) n FROM packages WHERE author=?').get(author)
      return reply({ packages: n })
    }
    if (action === 'poll') {
      return reply({
        deposits: sql
          .prepare('SELECT id,ticket,created FROM deposits WHERE author=? ORDER BY created LIMIT 32')
          .all(author),
      })
    }
    const ids = Array.isArray(data.ids) ? data.ids.filter((id) => typeof id === 'string').slice(0, 64) : []
    const remove = sql.prepare('DELETE FROM deposits WHERE author=? AND id=?')
    for (const id of ids) remove.run(author, id)
    return reply({})
  }
}

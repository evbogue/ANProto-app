import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { an } from '../vendor/anproto/an.js'
import nacl from '../vendor/anproto/lib/nacl-fast-es.js'
import { inboxPayload, deviceAccessPayload } from '../client/private-inbox.js'

// MLS delivery service: KeyPackage pool + Welcome deposit inbox, per author.
// The relay sees deposits, timing and sizes. It never sees message content:
// tickets are signed invitations whose payload is an MLS Welcome, and the
// sender identity is signed inside the ticket, which this relay can read.
// Group join links carry an opaque token. Pending requests contain identity and
// device information but do not give the requester conversation keys.
//
// Packages belong to one device. A claim remembers which device's package was
// handed out, so the matching deposit is shown only to the device that can open
// it, a claimed package can never return to the pool, and a deposit without a
// claim is refused.
const day = 86400000
const poolSize = 100
const claimMargin = 2 * day // Leave a sender time to finish an interrupted start.
const legacyLifetime = 14 * day // Uploads without an expiry, from older clients.
const maxLifetime = 100 * day
const depositLifetime = 30 * day
const groupLinkLifetime = 7 * day
const deviceActive = 30 * day // Devices away longer are not offered to the others.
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
    db = new DatabaseSync(join(directory, 'private-inbox-v2.sqlite'))
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS inboxes(author TEXT PRIMARY KEY, created INTEGER);
      CREATE TABLE IF NOT EXISTS packages(author TEXT, offer TEXT, created INTEGER, PRIMARY KEY(author,offer));
      CREATE TABLE IF NOT EXISTS deposits(id TEXT PRIMARY KEY, author TEXT, ticket TEXT, created INTEGER);
      CREATE TABLE IF NOT EXISTS claims(author TEXT, hour INTEGER, count INTEGER, PRIMARY KEY(author,hour));
      CREATE TABLE IF NOT EXISTS offers(author TEXT, hash TEXT, offer TEXT, device TEXT, expires INTEGER, claimed INTEGER, ticket TEXT, deposit TEXT, PRIMARY KEY(author,hash));
      CREATE INDEX IF NOT EXISTS offer_text ON offers(author,offer);
      CREATE INDEX IF NOT EXISTS offer_deposit ON offers(deposit);
      CREATE TABLE IF NOT EXISTS devices(author TEXT, device TEXT, seen INTEGER, PRIMARY KEY(author,device));
      CREATE TABLE IF NOT EXISTS closed(author TEXT PRIMARY KEY, since INTEGER);
      CREATE TABLE IF NOT EXISTS activity_rooms(author TEXT PRIMARY KEY, room TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS device_access(author TEXT, device TEXT, state TEXT, at INTEGER, requested INTEGER, PRIMARY KEY(author,device));
      CREATE TABLE IF NOT EXISTS activity_devices(author TEXT, device TEXT, seen INTEGER, PRIMARY KEY(author,device));
      CREATE TABLE IF NOT EXISTS group_links(token TEXT PRIMARY KEY, owner TEXT, expires INTEGER);
      CREATE TABLE IF NOT EXISTS group_requests(token TEXT, author TEXT, offer TEXT, ticket TEXT, state TEXT, created INTEGER, PRIMARY KEY(token,author));`)
    return db
  }
  const isClosed = (sql, author) => Boolean(sql.prepare('SELECT 1 FROM closed WHERE author=?').get(author))
  const expiry = `COALESCE(o.expires, p.created+${legacyLifetime})`
  const pool = 'FROM packages p LEFT JOIN offers o ON o.author=p.author AND o.offer=p.offer'
  const allowed = "NOT EXISTS (SELECT 1 FROM device_access a WHERE a.author=p.author AND a.device=o.device AND a.state!='authorized')"
  const claimable = (sql, author, device) => {
    const where = `${pool} WHERE p.author=? AND ${expiry}>?`
    const args = [author, Date.now() + claimMargin]
    return (device
      ? sql.prepare(`SELECT COUNT(*) n ${where} AND o.device=?`).get(...args, device)
      : sql.prepare(`SELECT COUNT(*) n ${where} AND ${allowed}`).get(...args)).n
  }
  function prune(sql, author) {
    const now = Date.now()
    sql.prepare('DELETE FROM deposits WHERE author=? AND created<?').run(author, now - depositLifetime)
    sql.prepare(`DELETE FROM packages WHERE author=? AND offer IN (SELECT p.offer ${pool} WHERE p.author=? AND ${expiry}<?)`)
      .run(author, author, now)
    // Outlive the package itself, so a late upload cannot revive a claimed one.
    sql.prepare('DELETE FROM offers WHERE author=? AND expires<?').run(author, now - maxLifetime)
  }
  function groupJoin(sql, author, { token, owner, verb, offer, requester, ticket }) {
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || typeof owner !== 'string' || !authorId.test(owner)) return reply({}, 400)
    const link = digest(token)
    const now = Date.now()
    if (verb === 'create') {
      if (author !== owner) return reply({}, 403)
      sql.prepare('DELETE FROM group_requests WHERE token IN (SELECT token FROM group_links WHERE expires<=?)').run(now)
      sql.prepare('DELETE FROM group_links WHERE expires<=?').run(now)
      const count = sql.prepare('SELECT COUNT(*) n FROM group_links WHERE owner=?').get(owner).n
      const previous = sql.prepare('SELECT * FROM group_links WHERE token=? AND owner=?').get(link, owner)
      if (previous) return reply({ expires: previous.expires })
      if (count >= 25) return reply({ error: 'Too many active join links' }, 429)
      const expires = now + groupLinkLifetime
      const created = sql.prepare('INSERT OR IGNORE INTO group_links VALUES(?,?,?)').run(link, owner, expires)
      return created.changes ? reply({ expires }) : reply({}, 409)
    }
    if (verb === 'revoke') {
      if (author !== owner) return reply({}, 403)
      sql.exec('BEGIN IMMEDIATE')
      try {
        if (sql.prepare('DELETE FROM group_links WHERE token=? AND owner=?').run(link, owner).changes) {
          sql.prepare('DELETE FROM group_requests WHERE token=?').run(link)
        }
        sql.exec('COMMIT')
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
      return reply({})
    }
    if (!sql.prepare('SELECT 1 FROM group_links WHERE token=? AND owner=? AND expires>?').get(link, owner, now)) {
      return reply({ error: 'This join link has expired or been revoked.' }, 404)
    }
    if (verb === 'request' || verb === 'status') {
      if (author === owner) return reply({ error: 'Open this conversation as its owner instead.' }, 400)
      const existing = sql.prepare('SELECT state, ticket, offer FROM group_requests WHERE token=? AND author=?').get(link, author)
      if (verb === 'status') {
        if (!existing || existing.offer !== offer) return reply({ state: 'new' })
        return reply({ state: existing.state, ticket: existing.ticket })
      }
      if (typeof offer !== 'string' || offer.length < 100 || offer.length > 16384) return reply({}, 400)
      if (existing) return existing.offer === offer ? reply({ state: existing.state }) : reply({ error: 'Use the device that started this request.' }, 409)
      if (sql.prepare('SELECT COUNT(*) n FROM group_requests WHERE token=?').get(link).n >= 50) return reply({ error: 'This join link has reached its request limit.' }, 429)
      sql.prepare("INSERT INTO group_requests VALUES(?,?,?,NULL,'pending',?)").run(link, author, offer, now)
      return reply({ state: 'pending' })
    }
    if (author !== owner) return reply({}, 403)
    if (verb === 'review') {
      return reply({ requests: sql.prepare("SELECT author, offer FROM group_requests WHERE token=? AND state='pending' ORDER BY created").all(link) })
    }
    if (!['approve', 'decline'].includes(verb) || typeof requester !== 'string' || !authorId.test(requester)) return reply({}, 400)
    const existing = sql.prepare('SELECT state, ticket, offer FROM group_requests WHERE token=? AND author=?').get(link, requester)
    if (!existing || existing.offer !== offer) return reply({}, 404)
    const state = verb === 'approve' ? 'approved' : 'declined'
    if (existing.state !== 'pending') return existing.state === state && existing.ticket === (ticket ?? null) ? reply({ state }) : reply({}, 409)
    if (state === 'approved') {
      if (typeof ticket !== 'string' || ticket.length > 65536) return reply({}, 400)
      try {
        const { data } = JSON.parse(ticket)
        if (data.owner !== owner || data.recipient !== requester || data.offerHash !== digest(offer)) return reply({}, 400)
      } catch { return reply({}, 400) }
    } else ticket = null
    sql.prepare('UPDATE group_requests SET state=?, ticket=? WHERE token=? AND author=?').run(state, ticket, link, requester)
    return reply({ state })
  }
  return async (request) => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    const url = new URL(request.url)
    const parts = url.pathname.split('/').filter(Boolean)
    let author
    try {
      author = decodeURIComponent(parts.at(-2) || '')
    } catch {
      return reply({}, 400)
    }
    const action = parts.at(-1)
    if (!authorId.test(author)) return reply({}, 400)
    const sql = database()
    if (request.method === 'GET' && action === 'status') {
      const known = sql.prepare('SELECT author FROM inboxes WHERE author=?').get(author)
      return reply({ enabled: Boolean(known), packages: isClosed(sql, author) ? 0 : claimable(sql, author) })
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
    if (!data || typeof data !== 'object') return reply({}, 400)
    if (action === 'claim') {
      if (isClosed(sql, author)) return reply({ error: 'closed' }, 403)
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
        // Prefer the device that checked in last, so an abandoned one cannot absorb invitations.
        const now = Date.now()
        const pkg = sql
          .prepare(
            `SELECT p.offer, ${expiry} expires ${pool} LEFT JOIN devices d ON d.author=p.author AND d.device=o.device
            WHERE p.author=? AND ${allowed} AND ${expiry}>? ORDER BY COALESCE(d.seen,0) DESC, p.created LIMIT 1`,
          )
          .get(author, now + claimMargin)
        if (!pkg) {
          const known = sql.prepare('SELECT author FROM inboxes WHERE author=?').get(author)
          sql.exec('ROLLBACK') // Nothing was handed out, so a waiting sender costs nothing.
          return reply({ error: known ? 'exhausted' : 'not-enabled' }, 404)
        }
        sql.prepare('DELETE FROM packages WHERE author=? AND offer=?').run(author, pkg.offer)
        sql
          .prepare('INSERT INTO offers(author,hash,offer,expires,claimed) VALUES(?,?,?,?,?) ON CONFLICT(author,hash) DO UPDATE SET claimed=excluded.claimed')
          .run(author, digest(pkg.offer), pkg.offer, pkg.expires, now)
        sql.exec('COMMIT')
        return reply({ offer: pkg.offer })
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    }
    if (action === 'deposit') {
      if (typeof data.ticket !== 'string' || data.ticket.length > 65536) return reply({}, 400)
      let hash
      try {
        hash = JSON.parse(data.ticket).data.offerHash
      } catch {}
      if (typeof hash !== 'string') return reply({}, 400)
      prune(sql, author)
      const offer = sql.prepare('SELECT * FROM offers WHERE author=? AND hash=? AND claimed IS NOT NULL').get(author, hash)
      if (!offer) return reply({ error: 'unclaimed' }, 403)
      // A retry after a lost response is the same delivery, even once acknowledged.
      if (offer.ticket)
        return offer.ticket === digest(data.ticket) ? reply({ id: offer.deposit }) : reply({ error: 'already-used' }, 409)
      if (offer.expires < Date.now()) return reply({ error: 'expired' }, 410)
      const { n } = sql.prepare('SELECT COUNT(*) n FROM deposits WHERE author=?').get(author)
      if (n >= 100) return reply({ error: 'inbox-full' }, 429)
      const id = randomUUID()
      sql.exec('BEGIN IMMEDIATE')
      try {
        sql.prepare('INSERT INTO deposits VALUES(?,?,?,?)').run(id, author, data.ticket, Date.now())
        sql.prepare('UPDATE offers SET ticket=?, deposit=? WHERE author=? AND hash=?').run(digest(data.ticket), id, author, hash)
        sql.exec('COMMIT')
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
      return reply({ id })
    }
    if (!['packages', 'poll', 'ack', 'accepting', 'claim-own', 'group-join', 'activity-room', 'device-access'].includes(action)) return reply({}, 404)
    // The proof signs the body without the proof itself.
    const { proof, timestamp, ...unsigned } = data
    if (!(await authorized(action, author, JSON.stringify(unsigned), proof, timestamp))) return reply({}, 403)
    if (action === 'group-join') return groupJoin(sql, author, unsigned)
    const device = data.device ?? null
    if (device !== null && !/^[a-f0-9]{64}$/.test(device)) return reply({}, 400)
    if (action === 'device-access') {
      // The inbox proof authenticates the identity. Bind the action to a
      // specific MLS device too, including requests from a removed device.
      const { key, signature, target, state, at } = unsigned
      if (typeof key !== 'string' || !authorId.test(key) || typeof signature !== 'string' ||
          typeof target !== 'string' || !/^[a-f0-9]{64}$/.test(target) ||
          !['request', 'authorized', 'declined', 'suspended', 'removed'].includes(state) ||
          !Number.isSafeInteger(at) || Math.abs(at - Date.now()) > 300000) return reply({}, 400)
      const actor = digest(key), sig = Buffer.from(signature, 'base64')
      if (Buffer.from(key, 'base64').toString('base64') !== key || sig.length !== 64 ||
          !nacl.sign.detached.verify(deviceAccessPayload(author, target, state, at), sig, Buffer.from(key, 'base64')))
        return reply({}, 403)
      const access = id => sql.prepare('SELECT * FROM device_access WHERE author=? AND device=?').get(author, id)
      const current = access(target)
      if (state === 'request') {
        if (actor !== target || current?.state === 'authorized') return reply({}, 403)
        if (at <= Math.max(current?.at || 0, current?.requested || 0)) return reply({}, 409)
        sql.prepare("INSERT INTO device_access VALUES(?,?,'declined',0,?) ON CONFLICT(author,device) DO UPDATE SET requested=excluded.requested")
          .run(author, target, at)
      } else {
        const own = access(actor)
        if (actor === target || (own && own.state !== 'authorized')) return reply({}, 403)
        if (current && at <= current.at) return reply({ error: 'Refresh devices before trying again.' }, 409)
        sql.prepare('INSERT INTO device_access VALUES(?,?,?,?,0) ON CONFLICT(author,device) DO UPDATE SET state=excluded.state,at=excluded.at,requested=0')
          .run(author, target, state, at)
      }
      return reply({ state: access(target).state })
    }
    if (action === 'activity-room') {
      const { room } = unsigned
      if (!device || (room !== undefined && (typeof room !== 'string' || !/^[a-f0-9]{64}$/.test(room)))) return reply({}, 400)
      const now = Date.now()
      sql.prepare('INSERT INTO activity_devices VALUES(?,?,?) ON CONFLICT(author,device) DO UPDATE SET seen=excluded.seen')
        .run(author, device, now)
      if (room) sql.prepare('INSERT OR IGNORE INTO activity_rooms VALUES(?,?)').run(author, room)
      return reply({
        room: sql.prepare('SELECT room FROM activity_rooms WHERE author=?').get(author)?.room ?? null,
        devices: sql.prepare('SELECT device FROM activity_devices WHERE author=? AND device<>? AND seen>?')
          .all(author, device, now - deviceActive).map(row => row.device),
      })
    }
    if (action !== 'ack') {
      prune(sql, author)
      if (device)
        sql.prepare('INSERT INTO devices VALUES(?,?,?) ON CONFLICT(author,device) DO UPDATE SET seen=excluded.seen').run(author, device, Date.now())
    }
    if (action === 'accepting') {
      // One choice for the whole identity, so another device cannot reopen it by topping up.
      if (typeof data.accepting !== 'boolean') return reply({}, 400)
      if (data.accepting) sql.prepare('DELETE FROM closed WHERE author=?').run(author)
      else {
        sql.prepare('INSERT OR IGNORE INTO closed VALUES(?,?)').run(author, Date.now())
        sql.prepare('DELETE FROM packages WHERE author=?').run(author)
      }
      return reply({ closed: !data.accepting })
    }
    if (action === 'packages') {
      // Kept while closed too: claims are refused, but the person's own devices still need them.
      const now = Date.now()
      const offers = (Array.isArray(data.packages) ? data.packages : []).map((item) =>
        typeof item === 'string' ? { offer: item, expires: now + legacyLifetime } : item)
      if (!offers.length || offers.length > 40) return reply({}, 400)
      if (offers.some((item) => typeof item?.offer !== 'string' || item.offer.length > 8192 ||
          !/^[A-Za-z0-9+/]+=*$/.test(item.offer) || !Number.isSafeInteger(item.expires)))
        return reply({}, 400)
      sql.exec('BEGIN IMMEDIATE')
      try {
        sql.prepare('INSERT OR IGNORE INTO inboxes VALUES(?,?)').run(author, now)
        const known = sql.prepare('SELECT hash FROM offers WHERE author=? AND hash=?')
        const insert = sql.prepare('INSERT OR IGNORE INTO packages VALUES(?,?,?)')
        const describe = sql.prepare('INSERT INTO offers(author,hash,offer,device,expires) VALUES(?,?,?,?,?)')
        let room = poolSize - claimable(sql, author, device)
        for (const { offer, expires } of offers) {
          const hash = digest(offer)
          if (room <= 0 || known.get(author, hash)) continue
          insert.run(author, offer, now)
          describe.run(author, hash, offer, device, Math.min(expires, now + maxLifetime))
          room--
        }
        sql.exec('COMMIT')
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
      return reply({ packages: claimable(sql, author), available: claimable(sql, author, device) })
    }
    if (action === 'claim-own') {
      // Works while the inbox is closed to others: no new person is involved.
      if (!device || !/^[a-f0-9]{64}$/.test(data.target)) return reply({}, 400)
      if (sql.prepare("SELECT 1 FROM device_access WHERE author=? AND device=? AND state!='authorized'").get(author, device))
        return reply({ error: 'device-paused' }, 403)
      const now = Date.now()
      sql.exec('BEGIN IMMEDIATE')
      try {
        const pkg = sql
          .prepare(`SELECT p.offer ${pool} WHERE p.author=? AND o.device=? AND ${allowed} AND ${expiry}>? ORDER BY p.created LIMIT 1`)
          .get(author, data.target, now + claimMargin)
        if (pkg) {
          sql.prepare('DELETE FROM packages WHERE author=? AND offer=?').run(author, pkg.offer)
          sql.prepare('UPDATE offers SET claimed=? WHERE author=? AND hash=?').run(now, author, digest(pkg.offer))
        }
        sql.exec('COMMIT')
        return pkg ? reply({ offer: pkg.offer }) : reply({ error: 'exhausted' }, 404)
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    }
    if (action === 'poll') {
      const now = Date.now()
      return reply({
        access: sql.prepare('SELECT device,state,at,requested FROM device_access WHERE author=?').all(author),
        // Other devices of this identity that can be given keys. Only the identity itself may ask.
        devices: device
          ? sql
            .prepare(
              `SELECT DISTINCT d.device ${pool} JOIN devices d ON d.author=p.author AND d.device=o.device
              WHERE p.author=? AND ${allowed} AND d.device<>? AND d.seen>? AND ${expiry}>?`,
            )
            .all(author, device, now - deviceActive, now + claimMargin).map((row) => row.device)
          : [],
        available: device ? claimable(sql, author, device) : 0,
        closed: isClosed(sql, author),
        deposits: sql
          .prepare(
            `SELECT d.id, d.ticket, d.created FROM deposits d LEFT JOIN offers o ON o.author=d.author AND o.deposit=d.id
            WHERE d.author=? AND (o.device IS NULL OR o.device=?) ORDER BY d.created LIMIT 100`,
          )
          .all(author, device),
      })
    }
    const ids = Array.isArray(data.ids) ? data.ids.filter((id) => typeof id === 'string').slice(0, 64) : []
    const remove = sql.prepare('DELETE FROM deposits WHERE author=? AND id=?')
    for (const id of ids) remove.run(author, id)
    return reply({})
  }
}

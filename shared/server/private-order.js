import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const roomId = /^[a-f0-9]{64}$/
const digest = (value) => createHash('sha256').update(value).digest('hex')
// Members may use the app from another site than the thread's owner. Access rests
// on the capability headers alone (no cookies), so any origin may ask.
const headers = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers':
    'Authorization, Content-Type, If-Match, X-Thread-Writer, X-Thread-Manager, X-Next-Writer-Hash',
  'Access-Control-Max-Age': '7200',
}
const reply = (data, status = 200) => Response.json(data, { status, headers })

// This service knows routing IDs, envelope sizes, epochs, positions and timing.
// One SQLite writer assigns the order. Only clients hold MLS credentials.
export function privateOrder(directory) {
  let db
  function database() {
    if (db) return db
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    db = new DatabaseSync(join(directory, 'private-order.sqlite'))
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, manager TEXT, writer TEXT, epoch INTEGER DEFAULT 0, head INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS events(room TEXT, pos INTEGER, id TEXT, envelope TEXT, transition INTEGER, PRIMARY KEY(room,pos), UNIQUE(room,id));`)
    return db
  }
  return async (request) => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    const url = new URL(request.url)
    const id = url.pathname.split('/').pop()
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '') || ''
    if (!roomId.test(id) || !roomId.test(token) || digest(token) !== id) return reply({}, 403)
    const sql = database()
    const manager = request.headers.get('x-thread-manager') || ''
    const writer = request.headers.get('x-thread-writer') || ''
    if (request.method === 'PUT' && roomId.test(manager) && /^[A-Za-z0-9+/]{43}=$/.test(writer)) {
      sql
        .prepare('INSERT OR IGNORE INTO rooms(id,manager,writer) VALUES(?,?,?)')
        .run(id, digest(manager), digest(writer))
      return reply(
        {},
        sql.prepare('SELECT manager FROM rooms WHERE id=?').get(id).manager === digest(manager) ? 200 : 409,
      )
    }
    const room = sql.prepare('SELECT * FROM rooms WHERE id=?').get(id)
    if (!room) return reply({}, 404)
    if (request.method === 'GET') {
      const after = Number(url.searchParams.get('after'))
      if (!Number.isSafeInteger(after) || after < 0) return reply({}, 400)
      return reply(
        sql
          .prepare(
            'SELECT pos,id,envelope,transition AS [commit] FROM events WHERE room=? AND pos>? ORDER BY pos LIMIT 16',
          )
          .all(id, after),
      )
    }
    if (request.method !== 'POST') return reply({}, 405)
    let length = 0
    const parts = []
    for await (const chunk of request.body || []) {
      length += chunk.length
      if (length > 512000) return reply({}, 413)
      parts.push(chunk)
    }
    const envelope = Buffer.concat(parts).toString()
    if (!/^[A-Za-z0-9+/]+=*$/.test(envelope)) return reply({}, 400)
    const wire = Buffer.from(envelope, 'base64')
    // MLSMessage header and PrivateMessage group_id, epoch and content_type.
    if (
      wire.length < 79 ||
      wire.readUInt32BE() !== 0x00010002 ||
      wire.readUInt16BE(4) !== 0x4040 ||
      wire.toString('ascii', 6, 70) !== id
    )
      return reply({}, 400)
    const epoch = Number(wire.readBigUInt64BE(70)),
      kind = wire[78]
    if (kind !== 1 && kind !== 3) return reply({}, 400)
    if (kind === 3 && digest(manager) !== room.manager) return reply({}, 403)
    const eventId = digest(envelope)
    const existing = sql.prepare('SELECT pos FROM events WHERE room=? AND id=?').get(id, eventId)
    if (existing) return reply({ ...existing, id: eventId })
    const nextWriter = kind === 3 ? request.headers.get('x-next-writer-hash') : room.writer
    if (room.epoch !== epoch) return reply({}, 409)
    if (digest(writer) !== room.writer || !roomId.test(nextWriter)) return reply({}, 403)
    sql.exec('BEGIN IMMEDIATE')
    try {
      const next = sql
        .prepare(
          'UPDATE rooms SET head=head+1, epoch=epoch+?, writer=? WHERE id=? AND epoch=? AND head=? RETURNING head',
        )
        .get(Number(kind === 3), nextWriter, id, epoch, Number(request.headers.get('if-match')))
      if (!next) {
        sql.exec('ROLLBACK')
        return reply({}, 409)
      }
      sql
        .prepare('INSERT INTO events VALUES(?,?,?,?,?)')
        .run(id, next.head, eventId, envelope, Number(kind === 3))
      sql.exec('COMMIT')
      return reply({ pos: next.head, id: eventId })
    } catch (error) {
      sql.exec('ROLLBACK')
      throw error
    }
  }
}

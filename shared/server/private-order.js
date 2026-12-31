import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const roomId = /^[a-f0-9]{64}$/
const digest = (value) => createHash('sha256').update(value).digest('hex')
const maxLogs = 2048
// Members may use the app from another site than the one that holds the
// conversation. Access rests on the capability headers alone (no cookies).
const headers = {
  'Cache-Control': 'no-store',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match, X-Log-Writer',
  'Access-Control-Max-Age': '7200',
}
const reply = (data, status = 200) => Response.json(data, { status, headers })

// Storage for Distributed MLS. A conversation (room) holds one append-only log
// per Send Group. A log's name is the hash of a secret only its owner has, so
// nobody else can write to it and no order between logs has to be agreed.
// `seq` is only a cursor for fetching. Clients never rely on it for meaning.
export function privateOrder(directory, onMessage) {
  let db
  function database() {
    if (db) return db
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    db = new DatabaseSync(join(directory, 'private-logs.sqlite'))
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY, created INTEGER);
      CREATE TABLE IF NOT EXISTS rows(seq INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT, log TEXT, pos INTEGER, id TEXT, envelope TEXT, welcome TEXT, UNIQUE(room,log,pos));
      CREATE INDEX IF NOT EXISTS room_rows ON rows(room,seq);`)
    return db
  }
  return async (request) => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    const url = new URL(request.url)
    const [id, log] = url.pathname.split('/').filter(Boolean).slice(2)
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '') || ''
    if (!roomId.test(id) || !roomId.test(token) || digest(token) !== id) return reply({}, 403)
    const sql = database()
    if (request.method === 'PUT' && !log) {
      sql.prepare('INSERT OR IGNORE INTO rooms VALUES(?,?)').run(id, Date.now())
      return reply({})
    }
    if (!sql.prepare('SELECT 1 FROM rooms WHERE id=?').get(id)) return reply({}, 404)
    if (request.method === 'GET' && !log) {
      const after = Number(url.searchParams.get('after'))
      if (!Number.isSafeInteger(after) || after < 0) return reply({}, 400)
      return reply(sql.prepare('SELECT seq,log,pos,id,envelope,welcome FROM rows WHERE room=? AND seq>? ORDER BY seq LIMIT 16').all(id, after))
    }
    if (request.method !== 'POST' || !log) return reply({}, 405)
    const writer = request.headers.get('x-log-writer') || ''
    if (!roomId.test(log) || !roomId.test(writer) || digest(writer) !== log) return reply({}, 403)
    let length = 0
    const parts = []
    for await (const chunk of request.body || []) {
      length += chunk.length
      if (length > 1048576) return reply({}, 413)
      parts.push(chunk)
    }
    let envelope, welcome, notify
    try {
      ({ envelope, welcome = null, notify } = JSON.parse(Buffer.concat(parts).toString()))
    } catch {
      return reply({}, 400)
    }
    const encoded = (value) => typeof value === 'string' && /^[A-Za-z0-9+/]+=*$/.test(value)
    if (!encoded(envelope) || (welcome !== null && !encoded(welcome))) return reply({}, 400)
    const wire = Buffer.from(envelope, 'base64')
    // MLSMessage header and PrivateMessage group_id, epoch and content_type.
    if (
      wire.length < 79 ||
      wire.readUInt32BE() !== 0x00010002 ||
      wire.readUInt16BE(4) !== 0x4040 ||
      wire.toString('ascii', 6, 70) !== log ||
      ![1, 3].includes(wire[78]) ||
      (welcome && wire[78] !== 3)
    )
      return reply({}, 400)
    const pos = Number(request.headers.get('if-match')) + 1
    const rowId = digest(envelope + '\n' + (welcome || ''))
    sql.exec('BEGIN IMMEDIATE')
    try {
      const { head } = sql.prepare('SELECT COALESCE(MAX(pos),0) head FROM rows WHERE room=? AND log=?').get(id, log)
      // A retry after a lost response is the same write.
      const existing = sql.prepare('SELECT pos,id FROM rows WHERE room=? AND log=? AND pos=?').get(id, log, pos)
      let status = 200
      if (existing) status = existing.id === rowId ? 200 : 409
      else if (pos !== head + 1) status = 409
      else if (!head && sql.prepare('SELECT COUNT(DISTINCT log) n FROM rows WHERE room=?').get(id).n >= maxLogs) status = 429
      else sql.prepare('INSERT INTO rows(room,log,pos,id,envelope,welcome) VALUES(?,?,?,?,?,?)').run(id, log, pos, rowId, envelope, welcome)
      sql.exec('COMMIT')
      if (status === 200 && !existing && wire[78] === 1 && typeof notify === 'string' && roomId.test(notify) && onMessage) {
        void Promise.resolve().then(() => onMessage(id, notify)).catch(() => {
          console.warn('Private message push failed')
        })
      }
      return status === 200 ? reply({ pos, id: rowId }) : reply({}, status)
    } catch (error) {
      sql.exec('ROLLBACK')
      throw error
    }
  }
}

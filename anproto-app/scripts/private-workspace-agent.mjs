// Read one JSON command from stdin. See docs/PRIVATE_WORKSPACES.md.
import { DatabaseSync } from 'node:sqlite'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { deserialize, serialize } from 'node:v8'
import { threadClient } from '../src/private-thread-client.js'
import { newClient, newPackage } from '../src/private-mls.js'

async function main() {
  const [origin, directory, identityFile] = process.argv.slice(2)
  if (!origin || !directory || !identityFile)
    throw Error('Expected relay origin, private state directory, and identity JSON path')
  const url = new URL(origin)
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw Error('Use HTTPS or a loopback relay')
  process.umask(0o077)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  for (const path of [directory, identityFile]) {
    const info = await stat(path)
    if (info.uid !== process.getuid() || info.mode & 0o077)
      throw Error('Agent identity and state require owner-only storage')
  }
  const backup = JSON.parse(await readFile(identityFile, 'utf8'))
  const keypair = backup.keypair
  if (typeof keypair !== 'string' || keypair.slice(0, 44) !== backup.publicKey)
    throw Error('Invalid identity backup')
  const author = backup.publicKey
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  const command = JSON.parse(input)
  const lock = new DatabaseSync(join(directory, 'agent-lock.sqlite'))
  const db = new DatabaseSync(join(directory, 'workspace.sqlite'))
  try {
    lock.exec('BEGIN IMMEDIATE')
    db.exec('CREATE TABLE IF NOT EXISTS state(author TEXT, key TEXT, value BLOB, PRIMARY KEY(author,key))')
    const get = (key) => {
      const row = db.prepare('SELECT value FROM state WHERE author=? AND key=?').get(author, key)
      return row ? deserialize(row.value) : undefined
    }
    const put = (key, value) =>
      db.prepare('INSERT OR REPLACE INTO state VALUES(?,?,?)').run(author, key, serialize(value))
    let client = get('client')
    if (!client) {
      client = await newClient(keypair)
      put('client', client)
    }
    const api = threadClient({
      origin: url.origin,
      author,
      keypair,
      client,
      load: (id) => get('thread:' + id),
      save: (id, t) => put('thread:' + id, t),
    })
    const id = command.thread
    let result
    switch (command.action) {
      case 'request': {
        let keys = get('joining')
        if (!keys) {
          keys = await newPackage(client)
          put('joining', keys)
        }
        return { author, offer: keys.offer }
      }
      case 'join':
        result = await api.join(command.ticket, get('joining'), command.owner)
        put('joining', null)
        result = await api.send(result.id, { type: 'joined' })
        break
      case 'create':
        result = await api.create(command.kind === 'draft' ? 'draft' : 'conversation')
        break
      case 'read':
        result = await api.sync(id)
        break
      case 'send':
        result = await api.send(id, command.event)
        break
      case 'invite':
        return {
          ticket: await api.invite(
            id,
            command.offer,
            command.recipient,
            command.role,
            command.snapshot,
            command.approveReplacement,
          ),
        }
      case 'remove':
        result = await api.remove(id, command.recipient, command.clientKey)
        break
      default:
        throw Error('Unknown private workspace command')
    }
    return { thread: result.id, position: result.pos, model: result.model }
  } finally {
    db.close()
    lock.close()
  }
}

try {
  console.log(JSON.stringify(await main()))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}

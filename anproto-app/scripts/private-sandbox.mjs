// Try private messages by hand without touching public relays. Build first, then:
//   node anproto-app/scripts/private-sandbox.mjs
// Everything is disposable: identities, posts and messages vanish when it stops.
// Casey and Jordan accept invitations and answer. Robin has never opened the app.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, request as forward } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { launchAPDS } from '../../shared/tests/fixtures/apds.mjs'
import { createProtocol } from '../../shared/client/protocol.js'
import { claimPackage, depositTicket, privateInboxClient } from '../../shared/client/private-inbox.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { yaml } from '../../shared/vendor/apds/yaml.js'
import nacl from '../../shared/vendor/anproto/lib/nacl-fast-es.js'
import { newClient, newPackage, packageExpires } from '../src/private-mls.js'
import { threadClient, verifyTicket } from '../src/private-thread-client.js'

nacl.setPRNG(bytes => crypto.getRandomValues(bytes))
process.chdir(resolve(import.meta.dirname, '../..'))
process.env.APDS_TEST_CHECKOUT ||= resolve('../apds')
const port = Number(process.env.PORT || 8820)
const origin = 'http://localhost:' + port
const dir = await mkdtemp(join(tmpdir(), 'anproto-private-sandbox-'))
let relay, app, stopping
async function stop(code = 0) {
  if (stopping) return
  stopping = true
  app?.kill()
  await relay?.stop()
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  process.exit(code)
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop())

try {
  relay = await launchAPDS(join(dir, 'apds'))
  app = spawn(process.execPath, ['serve-app-node.js'], { stdio: ['ignore', 'pipe', 'inherit'], env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port + 1), DATA_DIR: join(dir, 'app'), SITE_TITLE: 'Private sandbox',
    APDS_ORIGIN: relay.origin, FEED_ROWS_UPSTREAM: relay.origin, ANPROTO_RECORD_SYNC: '0', APDS_RELAY_URL: '',
    NOTIFICATIONS_RELAY_URL: '', NOTIFICATIONS_PROFILE_FALLBACK_URL: '',
    PUBLIC_SHARE_ORIGIN: origin, PUBLIC_SHARE_APP_ORIGIN: '', SITE_FEED_AUTHOR: '',
  } })
  app.once('exit', code => { if (!stopping) { console.error('App exited:', code); stop(1) } })
  await new Promise(ready => app.stdout.on('data', chunk => { if (String(chunk).includes('listening')) ready() }))
  // The browser app dials public relays itself. This policy stops every
  // connection except to the sandbox, so nothing can be published from here.
  const front = createServer((incoming, outgoing) => {
    const upstream = forward({ host: '127.0.0.1', port: port + 1, method: incoming.method, path: incoming.url, headers: incoming.headers }, response => {
      outgoing.writeHead(response.statusCode, { ...response.headers, 'content-security-policy': "connect-src 'self'" })
      response.pipe(outgoing)
    })
    upstream.on('error', () => outgoing.destroy())
    incoming.pipe(upstream)
  }).listen(port, '127.0.0.1')
  await once(front, 'listening')

  const protocol = createProtocol({ an, yaml })
  const introduce = async (name, body, extra) => {
    const keypair = await an.gen()
    const response = await fetch(origin + '/api/application', {
      method: 'POST', body: JSON.stringify(await protocol.compose(keypair, body, { name, ...extra })),
    })
    if (!response.ok) throw Error('Could not add ' + name)
    return keypair
  }
  await introduce('Robin', "I'm Robin. I haven't opened the app, so a message to me waits until I do.")
  const casey = await introduce('Casey', "I'm Casey. Message me from my profile and I'll answer. Say “later” and I'll write again after 20 seconds, so you can try archiving.",
    { private: { v: 1, accepts: 'request', inbox: origin } })
  const jordan = await introduce('Jordan', "I'm Jordan. Add me and Casey to a group to try one. Say “invite me” and I'll add you to a group of mine, so you can try leaving.",
    { private: { v: 1, accepts: 'request', inbox: origin } })
  const bots = [casey, jordan].map(keypair => keypair.slice(0, 44))
  await runBot('Casey', casey, bots)
  await runBot('Jordan', jordan, bots)
  console.log('Private sandbox ready at ' + origin)
} catch (error) {
  console.error(error)
  await stop(1)
}

// Bots answer people, never each other, or a group would talk to itself forever.
async function runBot(name, keypair, bots) {
  const author = keypair.slice(0, 44), client = await newClient(keypair)
  const threads = new Map(), answered = new Map(), packages = []
  const api = threadClient({
    origin, author, keypair, client,
    load: async id => structuredClone(threads.get(id)), save: async (id, thread) => { threads.set(id, structuredClone(thread)) },
  })
  const inbox = privateInboxClient({ inbox: origin, author, keypair })
  const sha256 = async text => Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(text))).toString('hex')
  const say = (id, text, reply) => api.send(id, { type: 'message', text, reply })
  const later = []
  async function inviteTo(person) {
    try {
      const { offer } = await claimPackage(origin, person)
      const { id } = await api.create({ ownerName: name })
      await api.send(id, { type: 'title', text: name + '’s group' })
      await depositTicket(origin, person, await api.invite(id, offer, person))
      await say(id, 'Welcome to my group. Open Members to leave it.')
      return 'Done. Look under Requests in Workspaces.'
    } catch (error) {
      return error.code === 'not-enabled' ? 'Your app is still setting up private messages. Ask me again in a minute.'
        : error.code === 'closed' ? 'You turned off “Let people message you” in Settings. Turn it on, then ask me again.' : 'That did not work: ' + error.message
    }
  }
  while (packages.length < 40) packages.push(await newPackage(client))
  await inbox.uploadPackages(packages.map(keys => ({ offer: keys.offer, expires: packageExpires(keys) })))
  async function turn() {
    const { deposits } = await inbox.poll()
    for (const { id, ticket } of deposits) {
      const data = await verifyTicket(ticket, author)
      for (const keys of packages) if (await sha256(keys.offer) === data.offerHash) {
        const { id: thread } = await api.join(ticket, keys, data.owner)
        await api.send(thread, { type: 'joined' })
      }
      await inbox.ack([id])
    }
    for (const id of threads.keys()) {
      if (threads.get(id).blockedEpoch) continue // Removed from this one.
      const { model } = await api.sync(id)
      for (const message of model.messages.slice(answered.get(id) || 0)) if (!bots.includes(message.author)) {
        await api.send(id, { type: 'reaction', target: message.id, emoji: '👋', active: true })
        if (/\binvite me\b/i.test(message.text)) {
          await say(id, await inviteTo(message.author), message.id)
          continue
        }
        const wait = /\blater\b/i.test(message.text)
        await say(id, wait ? "Sure, I'll write again in 20 seconds. Archive me and watch the sidebar." : name + ' here. I got: “' + message.text.slice(0, 200) + '”', message.id)
        if (wait) later.push({ id, at: Date.now() + 20000 })
      }
      answered.set(id, threads.get(id).model.messages.length)
    }
    while (later[0]?.at < Date.now()) await say(later.shift().id, "It's later. Here I am again.")
  }
  const loop = () => turn().catch(error => console.error(name + ':', error.message)).finally(() => { if (!stopping) setTimeout(loop, 1500) })
  loop()
}

import { openDB } from 'idb'
import { an } from '../../../shared/vendor/anproto/an.js'
import { clientKey, newClient, newPackage } from '../../src/private-mls.js'
import { threadClient } from '../../src/private-thread-client.js'
import { activityRoomKind } from '../../src/activity-sync-state.js'

// Each device keeps separate credentials, encrypted outbox, and decrypted view.
// The locally generated demo identity is the only identity shared at setup.
export async function openDevices() {
  const response = await fetch('/sandbox-session')
  if (!response.ok) throw Error('The sandbox relay is unavailable.')
  const { session } = await response.json()
  const db = await openDB('anproto-activity-sync-' + session, 1, {
    upgrade: store => store.createObjectStore('sandbox'),
  })
  const get = key => db.get('sandbox', key)
  const put = (key, value) => db.put('sandbox', value, key)
  const lock = (name, run) => navigator.locks.request('activity-demo:' + session + ':' + name, run)
  return lock('setup', async () => {
    let keypair = await get('demo-identity')
    if (!keypair) {
      keypair = await an.gen()
      await put('demo-identity', keypair)
    }
    const author = keypair.slice(0, 44)

    async function makeDevice(name) {
      let client = await get(name + ':credential')
      if (!client) {
        client = await newClient(keypair)
        await put(name + ':credential', client)
      }
      const device = { name, client, online: true }
      const load = id => get(name + ':thread:' + id)
      const api = threadClient({
        origin: location.origin, author, keypair, client, load,
        save: (id, value) => put(name + ':thread:' + id, value),
        request: (...args) => {
          if (!device.online) throw new TypeError('Device is offline')
          return fetch(...args)
        },
      })
      return Object.assign(device, { api, load, run: action => lock(name, action) })
    }

    const laptop = await makeDevice('Laptop')
    const phone = await makeDevice('Phone')
    await laptop.run(() => phone.run(async () => {
      let room = await get('room')
      if (!room) {
        room = (await laptop.api.create({ kind: activityRoomKind })).id
        await put('room', room)
      }
      if (!(await phone.load(room))?.ready) {
        let keys = await get('phone:joining-package')
        if (!keys) {
          keys = await newPackage(phone.client)
          await put('phone:joining-package', keys)
        }
        const ownerThread = await laptop.load(room)
        const ticket = ownerThread.invites[clientKey(phone.client)]
          ? await laptop.api.invitation(ownerThread, clientKey(phone.client))
          : await laptop.api.invite(room, keys.offer, author, true)
        await phone.api.join(ticket, keys, author)
        await db.delete('sandbox', 'phone:joining-package')
      }
      for (const device of [laptop, phone]) device.room = room
    }))
    return { author, devices: [phone, laptop] }
  })
}

export function activityState(thread, known) {
  const read = new Set(), archived = new Set()
  for (const { id, field, value } of Object.values(thread.model.activity)) {
    if (known.has(id) && value) (field === 'read' ? read : archived).add(id)
  }
  return { read, archived }
}

export async function updateActivity(device, field, value, ids) {
  const thread = await device.load(device.room)
  const at = Math.max(Date.now(), (thread.clock || 0) + 1)
  const stamp = crypto.randomUUID()
  return device.api.send(device.room, {
    type: 'activity',
    entries: ids.map(id => ({ id, field, at, stamp, value })),
  })
}

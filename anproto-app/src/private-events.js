import { validEmoji } from '../../shared/client/interactions.js'

// What a conversation means, once its Send Groups are decrypted. Send Groups have
// no order between them, so everything here must come out the same whichever order
// events arrive in: messages sort by time, and membership is a set of registers
// where the latest write wins.
//
// `at` is a hybrid clock: the sender's wall clock, pushed past anything they had
// already seen. An event therefore always sorts after what it responds to.
const day = 86400000
export const publicKey = /^[A-Za-z0-9+/]{43}=$/
const validTime = (at) => Number.isSafeInteger(at) && at > 0 && at < Date.now() + day

export function newThread(owner) {
  return {
    owner, people: { [owner]: { on: true, at: 0, off: 0 } }, devices: {}, roles: {},
    messages: [], reactions: [], unreacted: {}, notices: [], joined: {}, count: 0,
  }
}
export function notice(thread, entry) {
  thread.notices.push(entry)
  thread.notices.sort((a, b) => a.at - b.at)
}

// The DGroup: every device that should be in every Send Group. A device counts only
// if it was added after its person was last removed.
export function enrolled(thread, key) {
  const device = thread.devices[key], person = thread.people[device?.author]
  return Boolean(device?.on && person?.on && device.at > person.off)
}
export const devicesOf = (thread) =>
  Object.keys(thread.devices).filter((key) => enrolled(thread, key)).map((key) => ({ key, author: thread.devices[key].author }))
// Someone chose to remove this device. It is not added back without asking.
export function refused(thread, key) {
  const device = thread.devices[key]
  return Boolean(device && !device.on && !device.void && device.at > (thread.people[device.author]?.off || 0))
}

// Only the owner's identity admits and removes people. Everyone adds and removes
// their own devices, and can take themselves out. `trusted` is one of my own devices.
function mergePeople(thread, sender, people, trusted, id) {
  for (const [author, next] of Object.entries(people)) {
    if (!publicKey.test(author) || author === thread.owner || !next || !validTime(next.at)) continue
    if (!trusted && sender !== thread.owner && !(sender === author && next.on === false && next.left)) continue
    const off = Math.max(thread.people[author]?.off || 0, validTime(next.off) ? next.off : 0, next.on ? 0 : next.at)
    const before = thread.people[author]
    // At the same instant, removal wins.
    if (before && (next.at < before.at || (next.at === before.at && (next.on || !before.on)))) {
      before.off = off
      continue
    }
    thread.people[author] = { on: next.on === true, at: next.at, off, ...(next.left && !next.on ? { left: true } : {}) }
    if (Boolean(before?.on) === (next.on === true)) continue
    if (!next.on) delete thread.joined[author]
    if (id) notice(thread, { id, type: next.on ? 'added' : next.left ? 'left' : 'removed', author, at: next.at })
  }
  thread.roles = Object.fromEntries(Object.keys(thread.people)
    .filter((author) => author !== thread.owner && thread.people[author].on).map((author) => [author, 'member']))
}
function mergeDevices(thread, sender, devices, trusted) {
  for (const [key, next] of Object.entries(devices)) {
    if (!publicKey.test(key) || !next || !publicKey.test(next.author) || !validTime(next.at)) continue
    const authority = trusted || sender === thread.owner
    if (!authority && next.author !== sender) continue
    const before = thread.devices[key]
    // The caller checked that an offer proves whose key this is. Without one, only
    // an authority may introduce a key.
    if (before ? before.author !== next.author : !next.offer && (next.on || !authority)) continue
    const device = before || { author: next.author, on: false, at: 0, fresh: 0 }
    if (next.at > device.at || (next.at === device.at && !next.on)) {
      device.on = next.on === true
      device.at = next.at
      if (next.void && !next.on) device.void = true
      else delete device.void
    }
    if (next.offer && validTime(next.fresh) && next.fresh > device.fresh) {
      device.offer = next.offer
      device.fresh = next.fresh
    }
    thread.devices[key] = device
  }
}

// `from` is { author, key, trusted, first }. The sender is whoever owns the Send Group.
export function applyEvent(thread, from, event, id) {
  const { author } = from
  if (!event || typeof event !== 'object' || !validTime(event.at)) return false
  if (!thread.people[author]?.on && !from.first) return false
  const { at } = event
  if (event.type === 'state') {
    if (event.people && typeof event.people === 'object') mergePeople(thread, author, event.people, from.trusted, from.first ? null : id)
    if (event.devices && typeof event.devices === 'object') mergeDevices(thread, author, event.devices, from.trusted)
    const { title } = event
    if (title && (author === thread.owner || from.trusted) && typeof title.text === 'string' && title.text.length <= 80 && validTime(title.at)) {
      // Also marks the thread as a group, whose membership can grow in place.
      const text = title.text.trim()
      if (title.at > (thread.titled || 0)) {
        if (!from.first && text && text !== thread.title) notice(thread, { id, type: 'title', text, at: title.at })
        thread.title = text
        thread.titled = title.at
      }
      thread.isGroup = true
    }
    return true
  }
  if (event.type === 'update') {
    mergeDevices(thread, author, { [from.key]: { ...thread.devices[from.key], offer: event.offer, fresh: at } }, false)
    return true
  }
  if (event.type === 'message') {
    if (typeof event.text !== 'string' || event.text.length > 16000 || !event.text.trim()) return false
    if (thread.messages.some((message) => message.id === id)) return false
    thread.messages.push({ id, author, text: event.text, reply: typeof event.reply === 'string' ? event.reply : null, at, n: ++thread.count })
    thread.messages.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  } else if (event.type === 'reaction') {
    // Its message may still be on the way from another Send Group.
    const { target, emoji, active } = event
    if (!validEmoji(emoji) || typeof active !== 'boolean' || typeof target !== 'string' || target.length !== 64) return false
    const same = (item) => item.target === target && item.author === author && item.emoji === emoji
    const slot = JSON.stringify([target, author, emoji])
    const before = Math.max(thread.reactions.find(same)?.at || 0, thread.unreacted[slot] || 0)
    if (at > before) {
      thread.reactions = thread.reactions.filter((item) => !same(item))
      delete thread.unreacted[slot]
      if (active) thread.reactions.push({ id, target, author, emoji, at })
      else thread.unreacted[slot] = at
      thread.reactions.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
    }
  } else if (event.type !== 'joined') return false
  // Anything a member says proves they joined.
  if (author !== thread.owner && !thread.joined[author]) {
    thread.joined[author] = at
    if (event.type === 'joined') notice(thread, { id, type: 'joined', author, at })
  }
  return true
}

// Everything a newly added device needs to know, and nothing said before it came.
export function snapshot(thread) {
  return {
    type: 'state', people: thread.people,
    devices: Object.fromEntries(Object.entries(thread.devices).map(([key, { offer, ...device }]) =>
      [key, enrolled(thread, key) ? { ...device, offer } : device])),
    ...(thread.isGroup ? { title: { text: thread.title || '', at: thread.titled } } : {}),
  }
}

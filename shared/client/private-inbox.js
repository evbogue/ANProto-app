import { an } from '../vendor/anproto/an.js'

// Client for the MLS delivery service (shared/server/private-inbox.js).
// Owner actions are authorized by a signed, timestamped statement over the
// exact request body; claiming a KeyPackage and depositing a Welcome ticket
// need no account. A deposit must match a claimed package. The ticket is signed by
// its sender and readable by the relay, so the relay can learn who invited whom.
export const inboxPayload = (action, author, timestamp, bodyDigest) =>
  `ANProto private inbox v1\n${action}\n${author}\n${timestamp}\n${bodyDigest}`

export const deviceAccessPayload = (author, target, state, at) =>
  new TextEncoder().encode('ANProto device access v1\n' + JSON.stringify([author, target, state, at]))

const digest = async (value) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')

export function privateInboxClient({ inbox, author, keypair, request = fetch }) {
  async function call(action, data, signed = false) {
    let body = data
    if (signed) {
      const timestamp = Date.now()
      const proof = await an.sign(
        await an.hash(inboxPayload(action, author, timestamp, await digest(JSON.stringify(data)))),
        keypair,
      )
      body = { ...data, timestamp, proof }
    }
    const response = await request(new URL(`/api/private-inbox/${encodeURIComponent(author)}/${action}`, inbox), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok)
      throw Object.assign(Error(result.error || 'Private inbox returned ' + response.status), {
        status: response.status,
        code: result.error,
      })
    return result
  }
  return {
    uploadPackages: (packages, device) => call('packages', { packages, device }, true),
    deviceAccess: data => call('device-access', data, true),
    poll: (device) => call('poll', { device }, true),
    setAccepting: (accepting) => call('accepting', { accepting }, true),
    ack: (ids) => call('ack', { ids }, true),
    claim: () => call('claim', {}),
    // A package of one other device of this same identity, to share a conversation with it.
    claimOwn: (device, target) => call('claim-own', { device, target }, true),
    deposit: (ticket) => call('deposit', { ticket }),
    groupJoin: (data) => call('group-join', data, true),
    activityRoom: (device, room) => call('activity-room', { device, room }, true),
  }
}

// Claim/deposit target the recipient's advertised inbox, not our own.
export const claimPackage = (inbox, author, request) =>
  privateInboxClient({ inbox, author, request }).claim()
export const depositTicket = (inbox, author, ticket, request) =>
  privateInboxClient({ inbox, author, request }).deposit(ticket)

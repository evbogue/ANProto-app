import { an as legacy } from './lib/record.js'
import { decode, encode } from './lib/base64.js'

const seedPrefix = Uint8Array.of(48, 46, 2, 1, 0, 48, 5, 6, 3, 43, 101, 112, 4, 34, 4, 32)
const publicKeys = new Map()
const publicKeyLimit = 256
const encoder = new TextEncoder()
const decoder = new TextDecoder()

async function importKey(format, bytes, usage) {
  if (!globalThis.crypto?.subtle) return null
  try {
    return await crypto.subtle.importKey(format, bytes, 'Ed25519', false, [usage])
  } catch (error) {
    if (error.name === 'NotSupportedError') return null
    throw error
  }
}

function verifier(author, bytes) {
  if (publicKeys.has(author)) return publicKeys.get(author)
  if (publicKeys.size >= publicKeyLimit) publicKeys.delete(publicKeys.keys().next().value)
  const pending = importKey('raw', bytes, 'verify').catch(error => {
    if (publicKeys.get(author) === pending) publicKeys.delete(author)
    throw error
  })
  publicKeys.set(author, pending)
  return pending
}

export const an = {
  ...legacy,

  async sign(hash, keypair) {
    const timestamp = Date.now()
    const secret = decode(keypair.slice(44))
    if (secret.length !== 64) throw new Error('Invalid ANProto secret key')
    const der = new Uint8Array(seedPrefix.length + 32)
    der.set(seedPrefix)
    der.set(secret.subarray(0, 32), seedPrefix.length)
    let key
    try {
      key = await importKey('pkcs8', der, 'sign')
    } finally {
      der.fill(0)
      secret.fill(0)
    }
    if (!key) return legacy.sign(hash, keypair)

    const payload = encoder.encode(timestamp + hash)
    const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', key, payload))
    const signed = new Uint8Array(signature.length + payload.length)
    signed.set(signature)
    signed.set(payload, signature.length)
    return keypair.slice(0, 44) + encode(signed)
  },

  async open(record) {
    const author = record.slice(0, 44)
    const publicKey = decode(author)
    const signed = decode(record.slice(44))
    if (publicKey.length !== 32 || signed.length < 64) throw new Error('Invalid signed message')
    const key = await verifier(author, publicKey)
    if (!key) return legacy.open(record)

    const payload = signed.subarray(64)
    if (!await crypto.subtle.verify('Ed25519', key, signed.subarray(0, 64), payload)) {
      throw new Error('Invalid signature')
    }
    return decoder.decode(payload)
  },
}

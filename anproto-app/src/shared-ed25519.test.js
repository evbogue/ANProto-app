import assert from 'node:assert/strict'
import { test } from 'node:test'
import { an } from '../../shared/vendor/anproto/an.js'
import { an as legacy } from '../../shared/vendor/anproto/lib/record.js'
import { decode, encode } from '../../shared/vendor/anproto/lib/base64.js'

test('WebCrypto and historical NaCl signatures have identical wire format', async () => {
  const key = await legacy.gen()
  const hash = await legacy.hash('ANProto signing regression 🕊️')
  const originalNow = Date.now
  Date.now = () => 1798387200000
  try {
    const historical = await legacy.sign(hash, key)
    const native = await an.sign(hash, key)
    assert.equal(native, historical)
    assert.equal(native.length, 208)
    assert.equal(await an.open(historical), String(Date.now()) + hash)
    assert.equal(await legacy.open(native), String(Date.now()) + hash)
    assert.deepEqual(await Promise.all(Array.from({ length: 8 }, () => an.open(native))), Array(8).fill(String(Date.now()) + hash))
    const signed = decode(native.slice(44))
    signed[0] ^= 1
    await assert.rejects(an.open(native.slice(0, 44) + encode(signed)))
    const wrong = await legacy.gen()
    await assert.rejects(an.open(wrong.slice(0, 44) + native.slice(44)))
  } finally {
    Date.now = originalNow
  }
})

test('unsupported native Ed25519 falls back to the original signer and verifier', async () => {
  const key = await legacy.gen()
  const hash = await legacy.hash('fallback')
  const originalImport = crypto.subtle.importKey
  crypto.subtle.importKey = async (...args) => {
    if (args[2] === 'Ed25519') throw new DOMException('Unsupported', 'NotSupportedError')
    return originalImport.apply(crypto.subtle, args)
  }
  try {
    const signature = await an.sign(hash, key)
    assert.equal((await legacy.open(signature)).slice(13), hash)
    assert.equal(await an.open(signature), await legacy.open(signature))
    const signed = decode(signature.slice(44))
    signed[0] ^= 1
    await assert.rejects(an.open(signature.slice(0, 44) + encode(signed)))
  } finally {
    crypto.subtle.importKey = originalImport
  }
})

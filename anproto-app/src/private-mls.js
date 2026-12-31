import {
  createApplicationMessage,
  createCommit,
  createGroup,
  defaultKeyPackageEqualityConfig,
  defaultKeyRetentionConfig,
  defaultLifetimeConfig,
  defaultPaddingConfig,
  decode,
  defaultCredentialTypes,
  defaultProposalTypes,
  encode,
  generateKeyPackageWithKey,
  getCiphersuiteImpl,
  getLeafNodeAt,
  joinGroup,
  makeKeyPackageRef,
  mlsExporter,
  mlsMessageDecoder,
  mlsMessageEncoder,
  processMessage,
  protocolVersions,
  pskTypes,
  wireformats,
} from 'ts-mls'
import { deviceAccessPayload } from '../../shared/client/private-inbox.js'
import { an } from '../../shared/vendor/anproto/an.js'
import { encode as base64, decode as bytes } from '../../shared/vendor/anproto/lib/base64.js'

const utf8 = new TextEncoder()
const text = new TextDecoder('utf-8', { fatal: true })
const suite = getCiphersuiteImpl('MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519')
const binding = (key) => 'ANProto MLS client binding v1\n' + base64(key)
export const pack = (message) => base64(encode(mlsMessageEncoder, message))
function unpack(value, format) {
  const msg = decode(mlsMessageDecoder, bytes(value))
  if (msg?.wireformat !== format || msg.version !== protocolVersions.mls10)
    throw Error('Unexpected MLS envelope')
  return msg
}

async function credentialAuthor({ credential, signaturePublicKey }) {
  if (credential.credentialType !== defaultCredentialTypes.basic) throw Error('Expected ANProto credential')
  const proof = text.decode(credential.identity)
  const payload = await an.open(proof)
  if (!/^\d{13}/.test(payload) || payload.slice(13) !== (await an.hash(binding(signaturePublicKey))))
    throw Error('Invalid client binding')
  return proof.slice(0, 44)
}
// A Send Group has one writer and is read in order, so old epoch keys are never needed.
const clientConfig = {
  keyRetentionConfig: { ...defaultKeyRetentionConfig, retainKeysForEpochs: 0 },
  lifetimeConfig: defaultLifetimeConfig,
  keyPackageEqualityConfig: defaultKeyPackageEqualityConfig,
  paddingConfig: defaultPaddingConfig,
}
async function context(externalPsks = {}) {
  return {
    cipherSuite: await suite,
    clientConfig,
    externalPsks,
    authService: {
      batchSize: 32,
      async validateCredentialBatch(batches) {
        try {
          for (const item of batches.flat()) {
            const author = await credentialAuthor(item)
            if (item.oldCredential && author !== (await credentialAuthor(item.oldCredential)))
              throw Error('Identity changed')
          }
          return { kind: 'ok' }
        } catch {
          return { kind: 'error', error: 'Invalid ANProto client credential' }
        }
      },
    },
  }
}
export async function newClient(keypair) {
  const cipherSuite = await suite
  const signatureKeyPair = await cipherSuite.signature.keygen()
  const proof = await an.sign(await an.hash(binding(signatureKeyPair.publicKey)), keypair)
  return {
    signatureKeyPair,
    credential: { credentialType: defaultCredentialTypes.basic, identity: utf8.encode(proof) },
  }
}
// The library default is about two weeks, which made anyone who took a break
// unreachable. ts-mls accepts at most 120 days in total.
const packageDays = 90
export async function newPackage(client) {
  const now = Math.floor(Date.now() / 1000)
  const lifetime = { notBefore: BigInt(now - 86400), notAfter: BigInt(now + packageDays * 86400) }
  const keys = await generateKeyPackageWithKey({ ...client, lifetime, cipherSuite: await suite })
  return {
    ...keys,
    offer: pack({
      version: protocolVersions.mls10,
      wireformat: wireformats.mls_key_package,
      keyPackage: keys.publicPackage,
    }),
  }
}
export const packageExpires = (keys) => Number(keys.publicPackage.leafNode.lifetime.notAfter) * 1000
// Whose device a package belongs to, proven by its credential.
export async function readOffer(offer) {
  const { leafNode } = unpack(offer, wireformats.mls_key_package).keyPackage
  return {
    author: await credentialAuthor(leafNode),
    key: base64(leafNode.signaturePublicKey),
    usable: Number(leafNode.lifetime.notAfter) * 1000 > Date.now(),
  }
}
// Check a claimed package before building a thread around it.
export async function checkOffer(offer, expectedAuthor) {
  const { author, usable } = await readOffer(offer)
  if (author !== expectedAuthor) throw Error('Key package belongs to a different identity')
  return usable
}

// Distributed MLS (draft-xue-distributed-mls-02). Every device owns one Send
// Group, sits at its leaf 0, and is the only one to write or commit there.
export async function startGroup(client, id) {
  const keys = await newPackage(client)
  return createGroup({
    context: await context(),
    groupId: utf8.encode(id),
    keyPackage: keys.publicPackage,
    privateKeyPackage: keys.privatePackage,
  })
}
export const clientKey = (client) => base64(client.signatureKeyPair.publicKey)
export async function deviceAccess(client, author, target, state) {
  const at = Date.now()
  const signature = await (await suite).signature.sign(client.signatureKeyPair.signKey, deviceAccessPayload(author, target, state, at))
  return { key: clientKey(client), target, state, at, signature: base64(signature) }
}
export const deviceKeys = (state) =>
  state.ratchetTree.filter((node) => node?.leaf).map((node) => base64(node.leaf.signaturePublicKey))

// The secret other Send Groups import from this epoch (§4.1.1.2). Its ID names
// the epoch and the group it came from.
export async function exportPsk(state) {
  const { epoch, groupId } = state.groupContext
  const id = new Uint8Array(8 + groupId.length)
  new DataView(id.buffer).setBigUint64(0, epoch)
  id.set(groupId, 8)
  const psk = await mlsExporter(state.keySchedule.exporterSecret, 'exporter-psk', utf8.encode('psk_id'), 32, await suite)
  return { id: base64(id), psk: base64(psk) }
}
const pskTable = (psks) => Object.fromEntries(psks.map(({ id, psk }) => [id, bytes(psk)]))
// One commit by the owner of a Send Group. With no arguments it renews the
// owner's own keys. A device in both `remove` and `offers` gets a new leaf: MLS
// signs an updated leaf for one group only, so the draft's copied leaf would not
// verify here. A fresh KeyPackage does the same job and does verify.
export async function commit(state, { remove = [], offers = [], psks = [] } = {}) {
  const ctx = await context(pskTable(psks))
  const { rng } = await suite
  const extraProposals = []
  for (const [index, node] of state.ratchetTree.entries())
    if (node?.leaf && index && remove.includes(base64(node.leaf.signaturePublicKey)))
      extraProposals.push({ proposalType: defaultProposalTypes.remove, remove: { removed: index / 2 } })
  for (const offer of offers)
    extraProposals.push({ proposalType: defaultProposalTypes.add, add: { keyPackage: unpack(offer, wireformats.mls_key_package).keyPackage } })
  for (const { id } of psks)
    extraProposals.push({
      proposalType: defaultProposalTypes.psk,
      psk: { preSharedKeyId: { psktype: pskTypes.external, pskId: bytes(id), pskNonce: rng.randomBytes(32) } },
    })
  const result = await createCommit({ context: ctx, state, extraProposals, ratchetTreeExtension: true })
  return { state: result.newState, envelope: pack(result.commit), welcome: result.welcome ? pack(result.welcome) : null }
}
// Reported apart from other failures: the epoch it needs may not have arrived yet.
const waitForPsk = (error) => {
  throw /Could not find pskId/.test(error.message) ? Object.assign(Error('Waiting for another Send Group'), { code: 'psk' }) : error
}
// The one of `packages` a Welcome is addressed to.
export async function addressee(welcome, packages) {
  const { secrets } = unpack(welcome, wireformats.mls_welcome).welcome
  const refs = new Set(secrets.map((secret) => base64(secret.newMember)))
  const { hash } = await suite
  for (const keys of packages) if (refs.has(base64(await makeKeyPackageRef(keys.publicPackage, hash)))) return keys
  return null
}
export async function enterGroup(keys, welcome, id, psks = []) {
  const state = await joinGroup({
    context: await context(pskTable(psks)),
    keyPackage: keys.publicPackage,
    privateKeys: keys.privatePackage,
    welcome: unpack(welcome, wireformats.mls_welcome).welcome,
  }).catch(waitForPsk)
  if (text.decode(state.groupContext.groupId) !== id) throw Error('Unexpected group')
  const owner = getLeafNodeAt(state, 0)
  return { state, author: await credentialAuthor(owner), key: base64(owner.signaturePublicKey) }
}
export async function seal(state, event) {
  const result = await createApplicationMessage({
    context: await context(),
    state,
    message: utf8.encode(JSON.stringify(event)),
  })
  return { state: result.newState, envelope: pack(result.message) }
}
export async function receive(state, envelope, psks = []) {
  const result = await processMessage({
    context: await context(pskTable(psks)),
    state,
    message: unpack(envelope, wireformats.mls_private_message),
  }).catch(waitForPsk)
  if (result.senderLeafIndex !== 0) throw Error('Only its owner writes in a Send Group')
  return {
    state: result.newState,
    removed: result.newState.groupActiveState.kind === 'removedFromGroup',
    event: result.kind === 'applicationMessage' ? JSON.parse(text.decode(result.message)) : null,
  }
}
// Byte 78 of the envelope: 1 is a message, 3 a commit.
export const isCommit = (envelope) => bytes(envelope)[78] === 3

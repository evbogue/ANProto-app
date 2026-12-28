import {
  createApplicationMessage,
  createCommit,
  createGroup,
  decode,
  defaultCredentialTypes,
  defaultProposalTypes,
  encode,
  generateKeyPackageWithKey,
  getCiphersuiteImpl,
  getLeafNodeAt,
  joinGroup,
  mlsExporter,
  mlsMessageDecoder,
  mlsMessageEncoder,
  processKeyPackage,
  processMessage,
  protocolVersions,
  wireformats,
} from 'ts-mls'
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
async function context() {
  return {
    cipherSuite: await suite,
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
// Check a claimed package before building a thread around it.
export async function checkOffer(offer, expectedAuthor) {
  const { leafNode } = unpack(offer, wireformats.mls_key_package).keyPackage
  if ((await credentialAuthor(leafNode)) !== expectedAuthor)
    throw Error('Key package belongs to a different identity')
  return Number(leafNode.lifetime.notAfter) * 1000 > Date.now()
}
// The device a package belongs to. addClient verifies the credential.
export const offerKey = (offer) =>
  base64(unpack(offer, wireformats.mls_key_package).keyPackage.leafNode.signaturePublicKey)
export async function startGroup(client, id) {
  const keys = await newPackage(client)
  return createGroup({
    context: await context(),
    groupId: utf8.encode(id),
    keyPackage: keys.publicPackage,
    privateKeyPackage: keys.privatePackage,
  })
}
export async function addClient(state, offer, expectedAuthor) {
  const keyPackage = unpack(offer, wireformats.mls_key_package).keyPackage
  if ((await credentialAuthor(keyPackage.leafNode)) !== expectedAuthor)
    throw Error('Key package belongs to a different identity')
  const ctx = await context()
  const proposal = await processKeyPackage({ context: ctx, state, keyPackage })
  return createCommit({ context: ctx, state, extraProposals: [proposal], ratchetTreeExtension: true })
}
export async function removeClients(state, indices) {
  return createCommit({
    context: await context(),
    state,
    extraProposals: indices.map((removed) => ({
      proposalType: defaultProposalTypes.remove,
      remove: { removed },
    })),
  })
}
export async function enterGroup(keys, welcome) {
  return joinGroup({
    context: await context(),
    keyPackage: keys.publicPackage,
    privateKeys: keys.privatePackage,
    welcome: unpack(welcome, wireformats.mls_welcome).welcome,
  })
}
export async function seal(state, event) {
  const result = await createApplicationMessage({
    context: await context(),
    state,
    message: utf8.encode(JSON.stringify(event)),
  })
  return { state: result.newState, envelope: pack(result.message) }
}
export async function receive(state, envelope, owner) {
  const result = await processMessage({
    context: await context(),
    state,
    message: unpack(envelope, wireformats.mls_private_message),
  })
  const author = await credentialAuthor(getLeafNodeAt(state, result.senderLeafIndex))
  if (result.kind === 'newState' && author !== owner) throw Error('Only the owner can change membership')
  return {
    state: result.newState,
    author,
    event: result.kind === 'applicationMessage' ? JSON.parse(text.decode(result.message)) : null,
  }
}
// Every enrolled device, without re-verifying credentials the group already checked.
export const deviceKeys = (state) =>
  state.ratchetTree.filter((node) => node?.leaf).map((node) => base64(node.leaf.signaturePublicKey))
export async function roster(state) {
  const members = []
  for (const [index, node] of state.ratchetTree.entries()) {
    if (node?.leaf)
      members.push({
        index: index / 2,
        author: await credentialAuthor(node.leaf),
        key: base64(node.leaf.signaturePublicKey),
      })
  }
  return members
}

export async function writerToken(state) {
  const value = await mlsExporter(
    state.keySchedule.exporterSecret,
    'ANProto workspace relay writer v1',
    state.groupContext.groupId,
    32,
    await suite,
  )
  return base64(value)
}

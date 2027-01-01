import { indexPack } from 'isomorphic-git'
import { Buffer } from 'buffer/index.js'

export async function indexIsolatedPack(pack) {
  globalThis.Buffer ??= Buffer
  const filepath = 'git/objects/pack/pack-worker.pack'
  const expected = new DataView(pack.buffer, pack.byteOffset, pack.byteLength).getUint32(8)
  const absent = async () => { throw Object.assign(Error('Git object unavailable'), { code: 'ENOENT' }) }
  let index
  const fs = { promises: {
    readFile: async path => path === '/' + filepath ? pack : absent(),
    writeFile: async (_, bytes) => { index = new Uint8Array(bytes) },
    readdir: async () => [],
    mkdir: async () => {},
    stat: absent,
    lstat: absent,
    unlink: absent,
    rmdir: absent,
    readlink: absent,
    symlink: absent,
  } }
  const { oids } = await indexPack({ fs, dir: '/', gitdir: '/git', filepath })
  // isomorphic-git can omit deltas whose bases are outside this pack.
  // Let the repository reader resolve those against its verified objects.
  return oids.length === expected ? index : null
}

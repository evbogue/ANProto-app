import { indexIsolatedPack } from './git-pack-index.js'

self.onmessage = async ({ data: pack }) => {
  try {
    const index = await indexIsolatedPack(pack)
    self.postMessage(index, index ? [index.buffer] : [])
  } catch {
    self.postMessage(null)
  }
}

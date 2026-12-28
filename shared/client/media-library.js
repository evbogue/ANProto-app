import { MAX_MANIFEST } from '../vendor/andfs/andfs.js'

// Audio and video synced to this device, kept as verified AndFS blocks. They
// live apart from the record database, which also holds the reader's identity,
// and the least recently played files make room for new ones.
export function createMediaLibrary({ name, maxBytes = 4 * 1024 ** 3, estimate = () => navigator.storage?.estimate?.() } = {}) {
  let opening
  const open = () => opening ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('blocks')
      request.result.createObjectStore('files')
    }
    request.onsuccess = () => {
      const db = request.result
      // Never hold up a reset of local data in another tab.
      db.onversionchange = () => { db.close(); opening = undefined }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  }).catch(error => { opening = undefined; throw error })

  async function run(table, mode, operation) {
    const db = await open()
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(table, mode)
      const request = operation(transaction.objectStore(table))
      transaction.oncomplete = () => resolve(request?.result)
      transaction.onabort = transaction.onerror = () => reject(transaction.error || Error('Media storage failed'))
    })
  }
  const file = id => run('files', 'readonly', store => store.get(id))
  async function files() {
    const [ids, details] = await Promise.all([
      run('files', 'readonly', store => store.getAllKeys()), run('files', 'readonly', store => store.getAll())])
    return ids.map((id, index) => ({ id, ...details[index] }))
  }
  const get = id => run('blocks', 'readonly', store => store.get(id))
  async function blocksOf(id) {
    const bytes = await get(id)
    if (!bytes || bytes.length > MAX_MANIFEST) return []
    try { return [id, ...JSON.parse(new TextDecoder().decode(bytes)).chunks] } catch { return [id] }
  }
  async function remove(id) {
    const shared = new Set()
    for (const other of await files()) if (other.id !== id) for (const block of await blocksOf(other.id)) shared.add(block)
    const blocks = (await blocksOf(id)).filter(block => !shared.has(block))
    // Forget the file first, so an interrupted removal never looks complete.
    await run('files', 'readwrite', store => store.delete(id))
    await run('blocks', 'readwrite', store => { for (const block of blocks) store.delete(block) })
  }

  return {
    get,
    put: (id, bytes) => run('blocks', 'readwrite', store => store.put(bytes, id)),
    remove,
    async has(id) { return Boolean((await file(id))?.complete) },
    // Reserve space for a file. Returns false when it cannot fit.
    async begin(id, size) {
      const known = await files()
      const held = known.reduce((sum, item) => sum + item.size, 0)
      const { quota, usage = 0 } = await estimate() || {}
      // Leave at least half of the browser's allowance to everything else.
      const limit = Math.min(maxBytes, quota ? (quota - usage + held) / 2 : maxBytes)
      if (size > limit) return false
      let total = known.reduce((sum, item) => item.id === id ? sum : sum + item.size, size)
      for (const old of known.filter(item => item.id !== id).sort((a, b) => a.used - b.used)) {
        if (total <= limit) break
        await remove(old.id)
        total -= old.size
      }
      const complete = Boolean(known.find(item => item.id === id)?.complete)
      await run('files', 'readwrite', store => store.put({ size, used: Date.now(), complete }, id))
      return true
    },
    finish: (id, size) => run('files', 'readwrite', store => store.put({ size, used: Date.now(), complete: true }, id)),
  }
}

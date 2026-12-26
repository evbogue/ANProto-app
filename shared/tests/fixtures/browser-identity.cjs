// Seed the IndexedDB layout written by APDS before private-store partitioning.
// The next app load must recover the fixture identity through its normal startup.
async function seedBrowserStore(context, origin, entries, database = 'wiredove-shadcn-preview-archive') {
  const page = await context.newPage()
  try {
    await page.route(origin + '/identity-fixture', route => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><title>Disposable identity</title>',
    }))
    await page.goto(origin + '/identity-fixture')
    await page.evaluate(({ database, entries }) => new Promise((resolve, reject) => {
      const request = indexedDB.open(database, 1)
      request.onupgradeneeded = () => request.result.createObjectStore('kv')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const transaction = db.transaction('kv', 'readwrite')
        for (const [key, value] of entries) transaction.objectStore('kv').put(value, key)
        transaction.onabort = () => { db.close(); reject(transaction.error) }
        transaction.oncomplete = () => { db.close(); resolve() }
      }
    }), { database, entries })
  } finally {
    await page.close()
  }
}
async function seedBrowserIdentity(context, origin, keypair, database) {
  await seedBrowserStore(context, origin, [['keypair', keypair]], database)
}
// Seed real, signed APDS records, not a replacement browser module.
async function seedBrowserRecords(context, origin, records, database) {
  const entries = []
  for (const record of records) {
    entries.push([record.id, record.signature], [record.contentHash, record.content])
  }
  entries.push(['hashlog', JSON.stringify(records.map(r => r.id))],
    ['openedlog', JSON.stringify(records.map(r => ({
      hash: r.id, sig: r.signature, text: r.content, author: r.author,
      opened: String(r.timestamp) + r.contentHash, ts: String(r.timestamp),
    })))])
  await seedBrowserStore(context, origin, entries, database)
}
module.exports = { seedBrowserIdentity, seedBrowserRecords }

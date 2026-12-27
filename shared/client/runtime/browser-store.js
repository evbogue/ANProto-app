// Explicit opt-in storage. Importing widgets never opens a database.
export function createBrowserStore(name = 'wiredove-embed') {
  let database;
  const open = () => database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onsuccess = () => {
      const db = request.result;
      // Allow another tab to delete this database. Keep this handle closed until
      // the tab reloads so a running sync cannot immediately recreate the store.
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => { database = null; reject(request.error); };
  });
  async function run(mode, action) {
    const db = await open();
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('state', mode);
      const request = action(transaction.objectStore('state'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = transaction.onerror = () => reject(transaction.error || request.error);
    });
  }
  async function* valuePages(size) {
    let range;
    const db = await open();
    while (true) {
      const { values, lastKey } = await new Promise((resolve, reject) => {
        const transaction = db.transaction('state', 'readonly');
        const store = transaction.objectStore('state');
        const values = store.getAll(range, size);
        const keys = store.getAllKeys(range, size);
        transaction.oncomplete = () => resolve({ values: values.result, lastKey: keys.result.at(-1) });
        transaction.onabort = transaction.onerror = () => reject(transaction.error || values.error || keys.error);
      });
      if (values.length) yield values;
      if (values.length < size) return;
      range = IDBKeyRange.lowerBound(lastKey, true);
    }
  }
  return {
    entries: async () => {
      const keys = await run('readonly', store => store.getAllKeys());
      return await Promise.all(keys.map(async key => [key, await run('readonly', store => store.get(key))]));
    },
    keys: range => run('readonly', store => store.getAllKeys(range)),
    valuePages,
    values: () => run('readonly', store => store.getAll()),
    get: key => run('readonly', store => store.get(key)),
    set: (key, value) => run('readwrite', store => store.put(value, key)),
    delete: key => run('readwrite', store => store.delete(key)),
  };
}

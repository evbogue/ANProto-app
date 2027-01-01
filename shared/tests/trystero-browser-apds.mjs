// This fixture is deliberately public-data-only. It does not access an identity,
// public relay, or the browser's real IndexedDB. The actual gossip module uses
// this in-memory APDS adapter so we can inspect received bytes.
export const apds = {
  received: [],
  pubkey: async () => 'test',
  getLatest: async () => null,
  get: async () => null,
  hash: async () => 'A'.repeat(44),
  make: async () => {},
  async add(value) { this.received.push(value) }
}

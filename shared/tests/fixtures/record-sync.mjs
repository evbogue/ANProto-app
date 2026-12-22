import { readRecordSyncPage } from '../../vendor/apds/record-sync.js'

export const generation = '00000000-0000-4000-8000-000000000001'

export function syncResponse(url, records, { token = generation, onCursor = () => {} } = {}) {
  const params = new URL(url).searchParams
  const ids = params.getAll('id')
  if (ids.length) return Response.json({ records: records.filter(record => ids.includes(record.id)) })
  const parsed = params.get('cursor')?.split(':')
  const reset = Boolean(parsed && parsed[0] !== token)
  const offset = reset ? 0 : Number(parsed?.[1] || 0)
  onCursor(offset)
  const end = Math.min(offset + 100, records.length)
  return Response.json({ ids: records.slice(offset, end).map(record => record.id), cursor: token + ':' + end, more: end < records.length, reset })
}

export async function readAllRecords(get) {
  let cursor
  const records = []
  for (;;) {
    const page = await readRecordSyncPage(async params => {
      const response = await get('/records/sync?' + params)
      if (!response.ok) throw Error('Record sync failed ' + response.status)
      return response.json()
    }, cursor)
    records.push(...page.records)
    if (!page.more) return records
    cursor = page.cursor
  }
}

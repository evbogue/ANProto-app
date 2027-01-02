// Shared by the standalone gateway and the development proxy. Git fetch
// sends a POST, so filtering by HTTP method alone would break clones.
export function gitTransportMethod(url) {
  const transport = /^\/git\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?\.git\/(.*)$/.exec(url.pathname)
  if (!transport) return null
  if (transport[1] === 'info/refs' && url.search === '?service=git-upload-pack') return 'GET'
  if (transport[1] === 'git-upload-pack' && !url.search) return 'POST'
  return false
}

// Return null for other routes and false for an invalid objects request.
export function gitObjectsQuery(url) {
  const route = /^\/api\/git\/([^/]+)\/objects$/.exec(url.pathname)
  if (!route) return null
  if (!/^[A-Za-z0-9_-]{43}$/.test(route[1])) return false
  const oids = url.searchParams.getAll('oid')
  const history = url.searchParams.getAll('history')
  if (!oids.length || oids.length > 32 || oids.some(oid => !/^[0-9a-f]{40}$/.test(oid))) return false
  if ([...url.searchParams.keys()].some(key => key !== 'oid' && key !== 'history')) return false
  return !history.length || (history.length === 1 && history[0] === '64' && oids.length === 1)
}

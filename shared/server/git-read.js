// Shared by the standalone gateway and the development proxy. Git fetch
// sends a POST, so filtering by HTTP method alone would break clones.
export function gitTransportMethod(url) {
  const transport = /^\/git\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?\.git\/(.*)$/.exec(url.pathname)
  if (!transport) return null
  if (transport[1] === 'info/refs' && url.search === '?service=git-upload-pack') return 'GET'
  if (transport[1] === 'git-upload-pack' && !url.search) return 'POST'
  return false
}

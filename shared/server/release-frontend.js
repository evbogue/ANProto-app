import { readFile, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createStaticHandler } from './static.js'

// A release is immutable. Only follow the deployment pointer when the new
// backend matches this process, including during a rolling restart or rollback.
export async function releaseFrontend(project, renderShell) {
  const original = await realpath(project)
  const current = resolve(original, '../../anproto-app-current')
  const runtime = async dir => {
    try { return (await readFile(resolve(dir, '.runtime-id'), 'utf8')).trim() }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      return ''
    }
  }
  const id = await runtime(original)
  async function load(dir) {
    const root = resolve(dir, 'anproto-app/dist')
    const shell = renderShell(await readFile(resolve(root, 'index.html'), 'utf8'))
    return { dir, shell, assets: createStaticHandler({ root }) }
  }
  const boot = await load(original)
  if (!/^[a-f0-9]{64}$/.test(id)) return async () => boot
  let active = boot
  return async () => {
    const dir = await realpath(current)
    if (dir === active.dir) return active
    if (dir === original) return (active = boot)
    if (await runtime(dir) !== id) return active
    const next = await load(dir)
    active = next
    return next
  }
}

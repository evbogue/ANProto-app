import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { copyFile, mkdtemp, mkdir, rm, symlink, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { releaseFrontend } from '../server/release-frontend.js'

test('switch shell and assets together, reject mismatched runtimes and follow rollback', async t => {
  const base = await mkdtemp(join(tmpdir(), 'anproto-releases-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const release = name => join(base, 'releases', name)
  async function point(name) {
    await symlink(release(name), join(base, 'next'))
    await rename(join(base, 'next'), join(base, 'anproto-app-current'))
  }
  for (const name of ['first', 'second', 'third', 'backend', 'local']) {
    const dist = join(release(name), 'anproto-app/dist')
    await mkdir(join(dist, 'assets'), { recursive: true })
    await writeFile(join(dist, 'index.html'), name)
    await writeFile(join(dist, 'assets/app.js'), name)
    if (name !== 'local') await writeFile(join(release(name), '.runtime-id'), (name === 'backend' ? 'b' : 'a').repeat(64))
  }
  await point('first')
  const root = fileURLToPath(new URL('../../', import.meta.url))
  await copyFile(join(root, 'serve-app-node.js'), join(release('first'), 'serve-app-node.js'))
  await symlink(join(root, 'shared'), join(release('first'), 'shared'))
  const server = spawn(process.execPath, ['serve-app-node.js'], {
    cwd: release('first'), stdio: ['ignore', 'pipe', 'inherit'],
    env: { HOST: '127.0.0.1', PORT: '0', DATA_DIR: join(base, 'data'),
      NOTIFICATIONS_RELAY_POLL_MS: '0', APDS_ORIGIN: 'http://127.0.0.1:1' },
  })
  t.after(async () => {
    if (server.exitCode === null && !server.signalCode) {
      const stopped = once(server, 'exit')
      server.kill()
      await stopped
    }
  })
  const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(8000) })
  const origin = 'http://' + line.toString().match(/127\.0\.0\.1:\d+/)[0]
  const frontend = await releaseFrontend(release('first'), html => 'site ' + html)
  const local = await releaseFrontend(release('local'), html => html)
  for (const name of ['first', 'second', 'third', 'second', 'backend', 'first']) {
    await point(name)
    const expected = name === 'backend' ? 'second' : name
    assert.equal(await (await fetch(origin)).text(), expected)
    assert.equal(await (await fetch(origin + '/assets/app.js')).text(), expected)
    const { shell, assets } = await frontend()
    assert.equal(shell, 'site ' + expected)
    assert.equal(await (await assets(new Request('https://example.org/assets/app.js'))).text(), expected)
    assert.equal((await local()).shell, 'local')
  }
})

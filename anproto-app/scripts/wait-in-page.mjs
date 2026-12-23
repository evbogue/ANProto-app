import assert from 'node:assert/strict'

// page.waitForFunction treats the promise from an async predicate as truthy.
// page.evaluate awaits it, so poll that instead.
export async function waitInPage(page, predicate, arg, message = 'Timed out waiting in page') {
  for (const end = Date.now() + 15000; !await page.evaluate(predicate, arg);) {
    assert.ok(Date.now() < end, message)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

export const waitForOfflineShell = page => waitInPage(page, async () =>
  Boolean(await (await caches.open('wiredove-shadcn-offline-shell-v1')).match('/')),
undefined, 'The offline shell was not cached')

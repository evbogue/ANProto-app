import { apdsAndFS } from './core.js'
export * from './core.js'

let defaultFS
async function fs() {
  if (!defaultFS) {
    const { apds } = await import(
      'https://esm.sh/gh/evbogue/apds@e091911502c46feaff8f18ec9865c23f42a7dc40/apds.js'
    )
    await apds.start('andfs-v1')
    defaultFS = await apdsAndFS(apds)
  }
  return defaultFS
}
/** @param {*} file @param {Function} [onProgress] */
export const add = async (file, onProgress) =>
  (await fs()).add(file, { onProgress })
/** @param {*} manifest @param {Function} [onProgress] */
export const get = async (manifest, onProgress) =>
  (await fs()).get(manifest, { onProgress })

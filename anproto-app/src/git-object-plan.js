// Tree IDs commit to every child. Compare IDs before opening a directory,
// and do not read either blob until the corresponding patch is visible.
export async function changedEntries(base, head, readTree, signal) {
  const files = []
  async function visit(prefix, oldId, newId) {
    signal?.throwIfAborted()
    if (oldId === newId) return
    const [before, after] = await Promise.all([oldId, newId].map(async id =>
      new Map(id ? (await readTree(id)).map(item => [item.path, item]) : [])))
    for (const name of [...new Set([...before.keys(), ...after.keys()])].sort()) {
      const left = before.get(name)
      const right = after.get(name)
      if (left?.oid === right?.oid && left?.mode === right?.mode) continue
      const path = prefix + name
      const oldDir = left?.type === 'tree'
      const newDir = right?.type === 'tree'
      if (oldDir || newDir) await visit(path + '/', oldDir ? left.oid : null, newDir ? right.oid : null)
      const oldFile = oldDir ? null : left
      const newFile = newDir ? null : right
      if (oldFile || newFile) files.push({
        path, newMode: newFile?.mode ?? '000000',
        status: !oldFile ? 'A' : !newFile ? 'D' : 'M',
        before: oldFile?.type === 'blob' ? oldFile.oid : null,
        after: newFile?.type === 'blob' ? newFile.oid : null,
      })
    }
  }
  await visit('', base, head)
  return files
}

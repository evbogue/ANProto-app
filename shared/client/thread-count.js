export function countThreadReplies(root, repliesFor, concealed = () => false) {
  const seen = new Set([root.id])
  const pending = concealed(root) ? [] : [...repliesFor(root)]
  let count = 0
  while (pending.length) {
    const post = pending.pop()
    if (seen.has(post.id)) continue
    seen.add(post.id)
    count += 1
    if (!concealed(post)) {
      for (const reply of repliesFor(post)) pending.push(reply)
    }
  }
  return count
}

export function threadPostLabel(count) {
  return `${count} ${count === 1 ? 'post' : 'posts'} in thread`
}

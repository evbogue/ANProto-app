// Which pieces of each signed push this browser has, and how long the rest
// should take at the speed measured so far.
// Judge the speed after one full round of parallel pieces, or a few seconds.
const settled = (pieces, elapsed) => pieces >= 6 ? elapsed >= 1000 : pieces > 0 && elapsed >= 5000

export function trackBundles(bundles, onChange, now = () => performance.now()) {
  const pushes = bundles.map(({ pieces, ...push }) => ({ ...push, verified: false, subject: '',
    pieces: pieces.length, saved: pieces.filter(piece => piece.saved).length }))
  const waiting = new Map(bundles.map(({ id, pieces }) =>
    [id, new Map(pieces.flatMap((piece, index) => piece.saved ? [] : [[index, piece.bytes]]))]))
  const bytesLeft = () => [...waiting.values()].reduce((sum, missing) =>
    [...missing.values()].reduce((total, bytes) => total + bytes, sum), 0)
  const started = now()
  let downloaded = 0
  let arrived = 0

  function change() {
    const left = bytesLeft()
    const elapsed = now() - started
    onChange({
      pushes: pushes.map(push => ({ ...push })),
      pieces: pushes.reduce((sum, push) => sum + push.pieces, 0),
      saved: pushes.reduce((sum, push) => sum + push.saved, 0),
      size: pushes.reduce((sum, push) => sum + (push.size ?? 0), 0),
      bytesLeft: left,
      sized: pushes.every(push => push.size !== null),
      secondsLeft: left && settled(arrived, elapsed) && pushes.every(push => push.size !== null)
        ? Math.ceil(left / (downloaded / elapsed) / 1000) : null,
    })
  }

  change()
  return {
    received(id, piece) {
      const bytes = waiting.get(id).get(piece)
      if (bytes === undefined) return
      waiting.get(id).delete(piece)
      downloaded += bytes
      arrived++
      pushes.find(push => push.id === id).saved++
      change()
    },
    verified(id, subject) {
      Object.assign(pushes.find(push => push.id === id), { verified: true, subject })
      change()
    },
  }
}

export function timeLeft(seconds) {
  if (seconds === null) return ''
  if (seconds < 60) return 'about ' + seconds + 's left'
  return 'about ' + Math.ceil(seconds / 60) + ' min left'
}

export function pushState({ verified, pieces, saved }) {
  if (verified) return 'Verified'
  if (!pieces) return 'Waiting'
  if (saved === pieces) return 'Saved, checking'
  return saved ? saved + ' of ' + pieces + ' pieces' : 'Waiting, ' + pieces + (pieces === 1 ? ' piece' : ' pieces')
}

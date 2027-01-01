// Which pieces of each signed push this browser has, and how long the rest
// should take at the speed measured so far.
// Judge the speed after two full rounds of parallel pieces, or a few seconds.
const settled = (pieces, elapsed) => pieces >= 12 ? elapsed >= 1000 : pieces > 0 && elapsed >= 5000

export function trackBundles(bundles, onChange, now = () => performance.now()) {
  const pushes = bundles.map(({ pieces, ...push }) => ({ verified: false, subject: '', ...push,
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

export function summarize({ pushes, pieces, saved, size, sized, bytesLeft, secondsLeft }) {
  const megabytes = bytes => !bytes ? '0' : bytes < 104858 ? '<0.1' : (bytes / 1048576).toFixed(1)
  const waiting = pushes.filter(push => !push.verified).length
  const have = megabytes(size - bytesLeft)
  // Until every push reports its size, only the pushes can be counted.
  if (!sized) return saved + ' pieces saved · waiting for ' + waiting + (waiting === 1 ? ' push' : ' pushes')
  if (saved < pieces) return [saved + ' of ' + pieces + ' pieces saved', 'waiting for ' + (pieces - saved),
    have + ' of ' + megabytes(size) + ' MB', timeLeft(secondsLeft)].filter(Boolean).join(' · ')
  return 'All ' + pieces + ' pieces saved · ' + have + ' MB' + (waiting ? ' · checking' : '')
}

export function percentDone({ pushes, pieces, saved, sized }) {
  return sized ? saved / (pieces || 1) * 100 : pushes.filter(push => push.verified).length / pushes.length * 100
}

export function downloadComplete({ pushes }) {
  return pushes.length > 0 && pushes.every(push => push.verified)
}

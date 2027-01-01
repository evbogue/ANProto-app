import { pushState, timeLeft } from './git-download-progress.js'

const megabytes = bytes => !bytes ? '0' : bytes < 104858 ? '<0.1' : (bytes / 1048576).toFixed(1)

export function RepositoryDownload({ progress }) {
  const { pushes, pieces, saved, size, sized, bytesLeft, secondsLeft } = progress
  const waiting = pushes.filter(push => !push.verified).length
  // Until every push reports its size, the total is not known.
  const counts = saved + (sized ? ' of ' + pieces : '') + ' pieces saved'
  return <div className="space-y-2 rounded-lg border p-3 text-sm">
    {waiting > 0 && sized && <div role="progressbar" aria-label="Repository download"
      aria-valuemin={0} aria-valuemax={pieces} aria-valuenow={saved} className="h-1.5 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full bg-foreground" style={{ width: saved / (pieces || 1) * 100 + '%' }} />
    </div>}
    <details>
      <summary className="cursor-pointer tabular-nums">
        {[counts, waiting && sized ? megabytes(size - bytesLeft) + ' of ' + megabytes(size) + ' MB' : megabytes(size - bytesLeft) + ' MB',
          waiting > 0 && 'waiting for ' + waiting + ' of ' + pushes.length + (pushes.length === 1 ? ' push' : ' pushes'),
          timeLeft(secondsLeft)].filter(Boolean).join(' · ')}
      </summary>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
        {pushes.toReversed().map(push => <li key={push.id} className="flex min-w-0 items-baseline gap-2">
          <code className="shrink-0 text-xs">{push.commit.slice(0, 7)}</code>
          <span className="min-w-0 flex-1 truncate">{push.subject || (push.full ? 'Full history to this commit' : 'Newer push')}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{pushState(push)}</span>
        </li>)}
      </ul>
    </details>
  </div>
}

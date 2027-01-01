import { Progress } from '@/components/ui/progress'
import { downloadComplete, percentDone, pushState, summarize } from './git-download-progress.js'

export function RepositoryDownload({ progress }) {
  if (downloadComplete(progress)) return null
  const percent = percentDone(progress)
  return <div className="space-y-2 rounded-lg border p-3 text-sm">
    <Progress aria-label="Repository download" value={percent} aria-valuenow={Math.round(percent)} />
    <details>
      <summary className="cursor-pointer tabular-nums">{summarize(progress)}</summary>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
        {progress.pushes.toReversed().map(push => <li key={push.id} className="flex min-w-0 items-baseline gap-2">
          <code className="shrink-0 text-xs">{push.commit.slice(0, 7)}</code>
          <span className="min-w-0 flex-1 truncate">{push.subject || (push.full ? 'Full history to this commit' : 'Newer push')}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{pushState(push)}</span>
        </li>)}
      </ul>
    </details>
  </div>
}

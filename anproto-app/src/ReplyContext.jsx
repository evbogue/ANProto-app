import { socialHref } from './messages'

export function ReplyContext({ context }) {
  if (!context) return null
  return (
    <a className="block min-w-0 rounded-r-md border-l-2 border-muted-foreground/40 bg-muted/50 px-2 py-1 text-xs text-muted-foreground underline-offset-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
      href={socialHref(context.id)}>
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="min-w-0 truncate font-medium">
          {context.author ? 'Replying to ' + context.author : 'Replying to a message'}
        </span>
        {context.parentEdited && <span className="shrink-0">Parent edited</span>}
        {context.parentChanged && <span>Changed since this reply</span>}
      </span>
      {context.excerpt && <span className="block truncate">{context.excerpt}</span>}
    </a>
  )
}

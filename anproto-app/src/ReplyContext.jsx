import { permalinkHref } from './messages'
import { AuthorAvatar } from './AuthorAvatar'

export function ReplyContext({ context, className }) {
  if (!context) return null
  // A private parent has no address. It is brought into view in place.
  const Target = context.onOpen ? 'button' : 'a'
  const target = context.onOpen ? { type: 'button', onClick: context.onOpen } : { href: permalinkHref(context.id) }
  return (
    <Target className={(context.onOpen ? 'cursor-pointer text-left ' : '') + (className ? 'reply-context ' + className : 'reply-context')} {...target}>
      {context.author && <AuthorAvatar name={context.author} image={context.image}
        className="reply-context-avatar" fallbackClassName="reply-context-initials" />}
      <span className="reply-context-copy">
        <span className="reply-context-head">
          <span className="reply-context-name">
            {context.author ? 'Replying to ' + context.author : 'Replying to a message'}
          </span>
          {context.parentEdited && <span>Parent edited</span>}
          {context.parentChanged && <span>Changed since this reply</span>}
        </span>
        {context.excerpt && <span className="reply-context-excerpt">{context.excerpt}</span>}
      </span>
    </Target>
  )
}

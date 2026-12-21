import { permalinkHref } from './messages'
import { AuthorAvatar } from './AuthorAvatar'

export function ReplyContext({ context, className }) {
  if (!context) return null
  return (
    <a className={className ? 'reply-context ' + className : 'reply-context'} href={permalinkHref(context.id)}>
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
    </a>
  )
}

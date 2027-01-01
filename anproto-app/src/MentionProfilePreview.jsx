import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { bindMentionPopover } from '../../shared/client/ui/mention-popover.js'
import { AuthorAvatar } from './AuthorAvatar'
import { FollowButton } from './Following'
import { authorHref, shortPublicKey } from './messages'

export function MentionProfilePreview({ profiles, identity, follows, choose, blocked }) {
  const [preview, setPreview] = useState(null)
  useEffect(() => bindMentionPopover((anchor, host) => {
    setPreview(anchor ? { key: anchor.dataset.mentionKey, host } : null)
  }), [])
  if (!preview) return null
  const key = preview.key
  const profile = profiles.get(key)
  const concealed = blocked(key)
  const name = concealed ? 'Blocked author' : profile?.name?.value || shortPublicKey(key)
  const href = authorHref(key)
  return createPortal(<>
    <div className="mention-profile-header">
      <a className="mention-profile-avatar" href={href} aria-label={'Profile for ' + name}>
        <AuthorAvatar name={name} image={concealed ? undefined : profile?.image?.value} className="size-11" />
      </a>
      <div className="mention-profile-identity"><a className="mention-profile-name" href={href}>{name}</a>
        <code className="mention-profile-key" title={key}>{shortPublicKey(key)}</code></div>
    </div>
    {!concealed && profile?.bio?.value && <p className="mention-profile-bio">{profile.bio.value.slice(0, 500)}</p>}
    {!concealed && key !== identity && profile && <div className="mention-profile-footer">
      <FollowButton name={name} selected={follows.has(key)} onClick={() => choose(key, !follows.has(key))} />
    </div>}
  </>, preview.host)
}

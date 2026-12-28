import { toast } from 'sonner'
import { ArrowUpRight, CircleCheck, Copy, Mail, MessageSquare, SquarePen } from 'lucide-react'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { AuthorAvatar } from './AuthorAvatar'
import { PostBody } from './PostBody'
import { shortPublicKey } from './messages'
import { ShareLink } from './ShareLink'

export function AuthorProfile({ id, name, profile, blocked, onUnblock, onMessage, onPrivate, followControl, profileEditControl, messageDisabled, saveStatus, headingRef }) {
  const links = profile?.links?.value || []
  async function copyKey() {
    try {
      await navigator.clipboard.writeText(id)
      toast.success('Public key copied')
    } catch {
      toast.error('Could not copy the public key')
    }
  }
  return (
    <Card>
      <CardContent className="flex flex-col gap-4">
        <div className="profile-layout">
          <AuthorAvatar name={name} image={blocked ? undefined : profile?.image?.value}
            className="size-16 sm:size-20" fallbackClassName="text-xl" />
          <div className="profile-identity space-y-1">
            <h1 ref={headingRef} tabIndex={-1} className="scroll-mt-16 break-words text-2xl font-semibold leading-tight">{name}</h1>
            <div className="profile-key-row text-xs text-muted-foreground">
              <code title={id}>{shortPublicKey(id)}</code>
              {onPrivate && <span>{profile?.private?.value ? ' · accepts private messages' : " · hasn't enabled private messages"}</span>}
              <Button variant="ghost" size="icon-xs" aria-label="Copy public key" title="Copy public key" onClick={copyKey}><Copy /></Button>
            </div>
          </div>
          {blocked
            ? <Button variant="outline" size="sm" onClick={onUnblock}>Unblock author</Button>
            : <div className="profile-controls">
                {followControl}
                {onPrivate && <>
                  <Button variant="outline" size="sm" disabled={!profile?.private?.value}
                    title={profile?.private?.value ? 'Private conversation. Their device keys are fetched automatically.' : `${name} hasn't enabled private messages yet`}
                    onClick={() => onPrivate('conversation')}><Mail /> Message</Button>
                  <Button variant="outline" size="sm" disabled={!profile?.private?.value}
                    title={profile?.private?.value ? `Shared draft with ${name}. They can edit.` : `${name} hasn't enabled private messages yet`}
                    onClick={() => onPrivate('draft')}><SquarePen /> Draft</Button>
                </>}
                {profileEditControl}
                {onMessage && <Button variant="outline" size="icon-sm" aria-label="Write public post mentioning them" title="Write public post mentioning them"
                  disabled={messageDisabled} onClick={onMessage}><MessageSquare /></Button>}
                <ShareLink key={id} id={id} kind="profile" variant="outline" />
              </div>}
        </div>
        <div role="status" aria-atomic="true" className={saveStatus ? undefined : 'sr-only'}>
          {saveStatus && <Alert role="presentation"><CircleCheck aria-hidden="true" /><AlertTitle>{saveStatus}</AlertTitle></Alert>}
        </div>
        {!blocked && profile?.bio?.value && <div className="text-sm profile-bio"><PostBody body={profile.bio.value} /></div>}
        {!blocked && links.length > 0 && (
          <ul aria-label="Profile links" className="flex flex-wrap gap-2">
            {links.map(({ label, url }, index) => (
              <li key={index} className="max-w-full">
                <Button asChild variant="outline" size="sm" className="max-w-full">
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    <span className="truncate">{label}</span><ArrowUpRight />
                  </a>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

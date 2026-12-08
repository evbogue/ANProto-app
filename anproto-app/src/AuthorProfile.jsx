import { toast } from 'sonner'
import { ArrowUpRight, CircleCheck, Copy, MessageSquare } from 'lucide-react'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { AuthorAvatar } from './AuthorAvatar'
import { PostBody } from './PostBody'
import { ShareLink } from './ShareLink'

export function AuthorProfile({ id, name, profile, blocked, onUnblock, onMessage, followControl, profileEditControl, messageDisabled, saveStatus }) {
  const links = profile?.links?.value || []
  const displayName = name && name !== id.slice(0, 12) ? name : 'Unknown author'
  async function copyProfileId() {
    try {
      await navigator.clipboard.writeText(id)
      toast.success('Profile ID copied')
    } catch {
      toast.error('Could not copy the profile ID')
    }
  }
  return (
    <Card>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-start gap-4">
          <AuthorAvatar name={displayName} image={blocked ? undefined : profile?.image?.value}
            className="size-16 sm:size-20" fallbackClassName="text-xl" />
          <div className="min-w-0 flex-[1_1_10rem] space-y-1">
            <h1 className="break-words text-2xl font-semibold leading-tight">{displayName}</h1>
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <span>Profile ID</span>
              <Button variant="ghost" size="icon-xs" aria-label="Copy profile ID" title="Copy profile ID" onClick={copyProfileId}><Copy /></Button>
            </div>
          </div>
          {blocked
            ? <Button variant="outline" size="sm" onClick={onUnblock}>Unblock author</Button>
            : <div className="flex flex-wrap gap-2">
                {followControl}
                {profileEditControl}
                {onMessage && <Button variant="outline" size="sm" className="min-h-10"
                  disabled={messageDisabled} onClick={onMessage}><MessageSquare /> Message</Button>}
                <ShareLink key={id} id={id} kind="profile" variant="outline" />
              </div>}
        </div>
        {saveStatus && <Alert role="status" aria-atomic="true">
          <CircleCheck aria-hidden="true" /><AlertTitle>{saveStatus}</AlertTitle>
        </Alert>}
        {!blocked && profile?.bio?.value && <div className="text-sm"><PostBody body={profile.bio.value} /></div>}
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

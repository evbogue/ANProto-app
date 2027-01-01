import { Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EditAuthorProfile } from './EditAuthorProfile'
import { ProfileKeys } from './ProfileKeys'

export function ProfileEditorButton({ onOpen }) {
  return <Tooltip><TooltipTrigger asChild>
    <Button variant="outline" size="icon-sm" aria-label="Edit profile" onClick={onOpen}><Pencil aria-hidden="true" /></Button>
  </TooltipTrigger><TooltipContent>Edit profile</TooltipContent></Tooltip>
}

// The editor is the profile card itself, not an extra dialog or duplicate form.
export function InlineProfileEditor({ identity, initial, onCancel, onDraft, onSave, onRestore, busy, canSave }) {
  return <EditAuthorProfile key={identity} initial={initial} disabled={busy || !canSave}
    onSave={onSave} onCancel={onCancel} onDraft={onDraft}>
    <ProfileKeys identity={identity} onRestore={onRestore} disabled={busy} />
  </EditAuthorProfile>
}

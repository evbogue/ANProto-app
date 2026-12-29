import { useState } from 'react'
import { Clock, Crown, Ellipsis, Lock, LogOut, Pencil, UserCheck, UserMinus, UserPlus, Users } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { AuthorAvatar } from './AuthorAvatar'
import { ChoosePerson } from './ChoosePerson'
import { permalinkHref, shortPublicKey } from './messages'
import { GroupJoinCode } from './PrivateJoinCode'
import { PrivateTime } from './PrivateMessage'
import { startOf } from './private-browser'
import { deviceLabel, deviceNameLimit, deviceRemovalTitle, enrolled } from './private-events'

// One line between messages for a change in who can read them.
export function PrivateNotice({ entry, nameOf, owner, isGroup }) {
  const name = entry.author && nameOf(entry.author)
  const you = name === 'You'
  if (you && entry.type === 'joined') return null // Your own line already says it.
  const [Icon, text] = {
    added: [UserPlus, `${nameOf(owner)} invited ${you ? 'you' : name}`],
    joined: [UserCheck, `${name} joined`],
    removed: [UserMinus, `${nameOf(owner)} removed ${you ? 'you' : name}`],
    left: [LogOut, `${name} left`],
    title: [Pencil, `${nameOf(owner)} named the group “${entry.text}”`],
    here: isGroup ? [Lock, 'You can’t see messages from before you were added.'] : [],
    device: [Lock, 'This device was added. Earlier messages stay on your other devices.'],
    returned: [Lock, 'You were added back. You can’t see messages sent while you were away.'],
  }[entry.type] || []
  if (!text) return null
  return <p className="flex flex-wrap items-center justify-center gap-x-1.5 px-4 text-center text-xs text-muted-foreground">
    <Icon aria-hidden="true" className="size-3.5" />{text}{!['here', 'returned', 'device'].includes(entry.type) && Number.isSafeInteger(entry.at) && <> · <PrivateTime at={entry.at} /></>}
  </p>
}

export function PrivateMembers({ thread, author, profiles, devices, nameOf, group, busy, onAdd, onStartGroup, onRemove, onRemoveDevice, onRenameDevice, onRename, onLeave, rejoin, children }) {
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState(null)
  const [name, setName] = useState(null)
  const [deviceName, setDeviceName] = useState(null)
  const [leaving, setLeaving] = useState(false)
  const { model } = thread
  const manage = Boolean(thread.manager) && !thread.blockedEpoch
  const pending = { ...thread.adding, ...(startOf(thread) && thread.peer ? { [thread.peer]: thread.start } : {}) }
  const keys = [...new Set([model.owner, ...Object.keys(model.roles), ...Object.keys(pending)])]
  const earlier = model.messages.length
  // A one-to-one conversation never grows. Adding someone starts a group instead.
  const direct = !group && keys.length === 2
  const peer = direct && keys.find((key) => key !== author)
  const canAdd = !thread.blockedEpoch && (direct || manage)

  function status(key) {
    if (key === model.owner) return null
    const slot = pending[key]
    if (slot?.failed) return 'Invitation could not be delivered'
    if (slot && !slot.ticket) return slot.code === 'closed' ? 'Not accepting new private conversations'
      : ['exhausted', 'not-enabled'].includes(slot.code) ? 'Waiting for them to open the app' : 'Inviting…'
    if (slot) return 'Invitation on its way'
    const heard = model.joined?.[key] || model.messages.some((message) => message.author === key)
    return manage && !heard ? 'Invited, not joined yet' : null
  }
  const close = () => setAdding(false)
  const actions = direct
    ? [{ label: 'Start group', run: async (people) => { if (await onStartGroup([peer], people)) close() } }]
    : [{ label: 'Add', run: async (people) => { if (await onAdd(people)) close() } }]

  return <Sheet>
    <SheetTrigger asChild>
      <Button variant="outline" size="sm" className="ml-auto" aria-label={'Members, ' + keys.length} title="Members"><Users aria-hidden="true" />{keys.length}</Button>
    </SheetTrigger>
    <SheetContent className="flex min-h-0 flex-col gap-0 overflow-y-auto">
      <SheetHeader>
        <SheetTitle>Members</SheetTitle>
        <SheetDescription>Only these people can read this conversation.</SheetDescription>
      </SheetHeader>
      {group && manage && <form className="flex items-end gap-2 px-4 pb-3" onSubmit={async (event) => {
        event.preventDefault()
        if (await onRename(name.trim())) setName(null)
      }}>
        <label className="min-w-0 flex-1 space-y-1 text-sm">
          <span>Group name</span>
          <Input maxLength={80} value={name ?? (model.title || '')} onChange={(event) => setName(event.target.value)} />
        </label>
        {name !== null && name.trim() !== (model.title || '') && <Button type="submit" disabled={busy}>Save</Button>}
      </form>}
      {canAdd && <div className="px-4 pb-2">
        <Button variant="outline" className="w-full justify-start" disabled={busy} onClick={() => setAdding(true)}><UserPlus aria-hidden="true" />Add people</Button>
        <p className="pt-2 text-xs text-muted-foreground">{direct
          ? 'Starts a new group. This conversation stays between the two of you.'
          : 'New members can read what is sent after you add them, never earlier messages.'}</p>
      </div>}
      <ul aria-label="Members" className="px-4">
        {keys.map((key) => {
          const label = profiles?.get(key)?.name?.value || (key === author ? shortPublicKey(key) : nameOf(key))
          const mine = devices.filter((device) => device.author === key)
          const own = key === author
          const state = status(key)
          const others = mine.filter((device) => device.key !== thread.clientKey)
          const labelDevice = (device) => deviceLabel(model, device.key) + (device.key === thread.clientKey ? ' (this device)' : '')
          const removable = manage && !own
          return <li key={key} className="flex items-center gap-3 border-b py-3 last:border-b-0">
            <AuthorAvatar name={label} image={profiles?.get(key)?.image?.value} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <a className="truncate font-medium hover:underline focus-visible:underline" href={permalinkHref(key)}>{label}</a>
                {own && <span className="text-xs text-muted-foreground">You</span>}
                {key === model.owner && <Badge variant="secondary"><Crown aria-hidden="true" />Owner</Badge>}
              </div>
              {state
                ? <p className="flex items-center gap-1 text-xs text-muted-foreground"><Clock aria-hidden="true" className="size-3.5 shrink-0" />{state}</p>
                : <p className="truncate text-xs text-muted-foreground">{shortPublicKey(key)}</p>}
              {own && mine.length > 0 && <ul aria-label="Your devices" className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                {mine.map((device) => <li key={device.key}>
                  {labelDevice(device)}{device.key !== thread.clientKey && model.devices[device.key]?.fresh
                    ? ` · Keys updated ${new Date(model.devices[device.key].fresh).toLocaleDateString(undefined, { dateStyle: 'medium' })}`
                    : ''}
                </li>)}
              </ul>}
              {own && enrolled(model, thread.clientKey) && !thread.blockedEpoch && <form className="mt-2 flex flex-wrap gap-2" onSubmit={async (event) => {
                event.preventDefault()
                if (await onRenameDevice(deviceName.trim())) setDeviceName(null)
              }}>
                <Input aria-label="Name this device in private conversations" placeholder="Name this device" maxLength={deviceNameLimit}
                  value={deviceName ?? (model.devices[thread.clientKey]?.name || '')} onChange={(event) => setDeviceName(event.target.value)} />
                {deviceName !== null && <Button type="submit" size="sm" disabled={busy}>Save device name</Button>}
                {deviceName !== null && <p className="w-full text-xs text-muted-foreground">Visible to members of your private conversations.</p>}
              </form>}
            </div>
            {(removable || (own && !thread.blockedEpoch && others.length > 0)) && <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" disabled={busy} aria-label={own ? 'Manage your devices' : 'Manage ' + label} title="Manage"><Ellipsis /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-52">
                {removable && pending[key]?.failed && <DropdownMenuItem onSelect={() => onAdd([{ key, name: label, inbox: pending[key].inbox }])}><UserPlus />Invite again</DropdownMenuItem>}
                {(manage || own) && others.map((device) => <DropdownMenuItem key={device.key} onSelect={() => setRemoving({ key, label, device: device.key })}>
                  <UserMinus />Remove {labelDevice(device)}
                </DropdownMenuItem>)}
                {removable && <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => setRemoving({ key, label })}><UserMinus />{state ? 'Cancel invitation' : 'Remove'}</DropdownMenuItem>
                </>}
              </DropdownMenuContent>
            </DropdownMenu>}
          </li>
        })}
      </ul>
      {!direct && !thread.blockedEpoch && (author !== model.owner
        ? <div className="px-4 pt-3"><Button variant="outline" className="w-full justify-start text-destructive" disabled={busy} onClick={() => setLeaving(true)}>
            <LogOut aria-hidden="true" />Leave group
          </Button></div>
        : group && <p className="px-4 py-2 text-xs text-muted-foreground">Owners can’t leave. Archive the group to hide it.</p>)}
      {!manage && !direct && !thread.blockedEpoch && <p className="px-4 py-2 text-xs text-muted-foreground">Only {nameOf(model.owner)} can add or remove people.</p>}
      {(manage || rejoin) && <div className="mt-auto">
        {group && manage && <GroupJoinCode author={author} id={thread.id} profiles={profiles} />}
        {manage && <details className="border-t p-4 text-sm">
          <summary className="cursor-pointer text-muted-foreground">Approve device recovery</summary>
          {children}
        </details>}
        {rejoin}
      </div>}
      {adding && <ChoosePerson title={direct ? 'New group' : 'Add people'} profiles={profiles} identity={author} exclude={keys} actions={actions} onClose={close}
        description={direct
          ? `Starts a new group with ${nameOf(peer)} and the people you choose. Nothing from this conversation is shared.`
          : earlier ? `They can read what is sent after you add them. The ${earlier === 1 ? 'earlier message stays' : earlier + ' earlier messages stay'} hidden from them.`
            : 'They can read what is sent after you add them.'} />}
      <Dialog open={leaving} onOpenChange={setLeaving}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Leave this group?</DialogTitle>
            <DialogDescription>You keep what you already received, but can’t read or send anything new on any of your devices. Everyone will see that you left. Only {nameOf(model.owner)} can add you back.</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setLeaving(false)}>Cancel</Button>
            <Button variant="destructive" disabled={busy} onClick={async () => { if (await onLeave()) setLeaving(false) }}>Leave</Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={removing !== null} onOpenChange={(open) => { if (!open) setRemoving(null) }}>
        {removing && <DialogContent>
          <DialogHeader>
            <DialogTitle>{removing.device ? deviceRemovalTitle(model, removing.device, removing.label) : `Remove ${removing.label}?`}</DialogTitle>
            <DialogDescription>{removing.device
              ? 'That device keeps saved messages. It stops receiving new messages as senders sync. Other devices stay connected.'
              : 'They keep what they already received, and cannot read anything new. Everyone here will see that you removed them.'}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setRemoving(null)}>Cancel</Button>
            <Button variant="destructive" disabled={busy} onClick={async () => {
              const done = removing.device ? await onRemoveDevice(removing.key, removing.device) : await onRemove(removing.key)
              if (done) setRemoving(null)
            }}>Remove</Button>
          </div>
        </DialogContent>}
      </Dialog>
    </SheetContent>
  </Sheet>
}

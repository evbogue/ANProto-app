import { writerLimit } from '../../shared/client/document-revisions.js'
import { gitHref } from './git-route.js'
import { AnprotoMark } from './AnprotoMark'
import { About } from './About'
import { AuthorAvatar } from './AuthorAvatar'
import { ShareQr } from './ShareQr'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Archive, ArchiveRestore, ArrowLeft, FolderGit2, Info, Lock, Mail, Menu, MessagesSquare, MonitorSmartphone, QrCode, Radio, Users, Search, Settings as SettingsIcon, SquarePen, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from '@/components/ui/sidebar'
import { useSidebar } from '@/hooks/use-sidebar'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Feed } from './Feed'
import { WorkspaceToggle } from './WorkspaceToggle'
import { ChoosePerson } from './ChoosePerson'
import { peopleNames } from './private-names'
import { authorHref, searchQuery, shortPublicKey, socialHref, socialTarget } from './messages'
import { useHash, usePreference } from './hooks/use-preview-state'
import { clearComposerDraft, composerDraftChanged, composerDraftWrite, listComposerDrafts, newComposerDraft, readComposerDraft, saveComposerDraft, syncComposerDrafts } from './composer-drafts'
import { hostedPreview, publishProfile, readPublicIdentity, remotePreviewFeed } from './social'
import { interactionIntent } from './interaction-intent'
import { adoptGuestFollows } from './hooks/use-follows'
import { Profile } from './Profile'
import { ChoosePublicKey } from './ChoosePublicKey'
import { Settings } from './Settings'
import { NotificationCenter } from './NotificationCenter'
import { DeleteRequest } from './DeleteRequest'

const sourceRepo = import.meta.env.ANPROTO_GIT_REPO
const sourceHref = sourceRepo && gitHref({ repo: sourceRepo, kind: 'tree', path: 'anproto-app' })

const Peers = lazy(() => import('./Peers'))
const Repository = lazy(() => import('./Workspace').then(module => ({ default: module.Repository })))

const PrivateWorkspace = lazy(() => import('./PrivateWorkspace'))
function WorkspaceSidebar({ profile, profiles, threads, requests, startPrivate, startDraft, showMessageQr, archiveThread, current, publicDrafts, deleteDraft, resumeDraft, viewArchivedDraft, draftRequests }) {
  const { setOpenMobile } = useSidebar()
  const closeDrawer = () => setOpenMobile(false)
  const archived = [...threads, ...publicDrafts].filter(thread => thread.archived).sort((a, b) => b.active - a.active)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const entries = [...threads.filter(thread => !thread.archived), ...publicDrafts.filter(draft => !draft.archived)]
    .sort((a, b) => b.active - a.active || (a.key || a.id).localeCompare(b.key || b.id))
  const row = thread => {
    const participants = thread.others?.length ? thread.others : thread.peer ? [thread.peer] : []
    if (thread.key) {
      return <SidebarMenuItem key={thread.key} className="flex items-center gap-1">
        <SidebarMenuButton className="h-auto min-h-9 min-w-0 flex-1" disabled={thread.status === 'publishing'} onClick={() => {
          closeDrawer()
          if (thread.archived) viewArchivedDraft(thread)
          else resumeDraft(thread)
        }}>
          <SquarePen aria-hidden="true" />
          <span className="min-w-0">
            <span className="block truncate">{thread.title}</span>
            <span className="block text-xs text-muted-foreground">{thread.archived ? { deleted: 'Deleted', published: 'Published', sent: 'Sent' }[thread.status] : thread.status === 'publishing' ? 'Waiting to publish' : 'Only you'}
              {!thread.archived && thread.destination && ' · ' + thread.destination}</span>
          </span>
        </SidebarMenuButton>
        {thread.status === 'draft' && <Button variant="ghost" size="icon-sm"
          className="shrink-0 text-muted-foreground hover:text-destructive"
          aria-label={'Delete draft: ' + thread.title} title="Delete draft"
          onClick={() => deleteDraft(thread)}><Trash2 /></Button>}
      </SidebarMenuItem>
    }
    return <SidebarMenuItem key={thread.id} className="flex items-center gap-1">
      <SidebarMenuButton asChild isActive={current === thread.id} className="h-auto min-h-9 min-w-0 flex-1">
        <a href={'#private/' + thread.id} onClick={closeDrawer}>
          {participants.length ? (
            <span aria-hidden="true" className="flex shrink-0 items-center -space-x-2">
              {participants.slice(0, 3).map(key => {
                const person = profiles?.get(key)
                return <AuthorAvatar key={key} name={person?.name?.value || shortPublicKey(key)} image={person?.image?.value}
                  className="size-6 ring-1 ring-sidebar" fallbackClassName="text-[10px]" />
              })}
            </span>
          ) : thread.draftWorkspace ? <Lock aria-hidden="true" /> : thread.others ? <Users aria-hidden="true" /> : <MessagesSquare aria-hidden="true" />}
          <span className={'min-w-0 flex-1' + (thread.unread ? ' font-semibold' : '')}>
            <span className="block truncate">{thread.title}</span>
            {(thread.draftWorkspace || thread.input) && <span className="block text-xs font-normal text-muted-foreground">
              {thread.draftWorkspace
                ? (thread.closed ? 'Closed shared draft' : `Shared draft · ${peopleNames(participants.map(key => profiles?.get(key)?.name?.value || shortPublicKey(key)))}`)
                : 'Unsent draft · Only you'}
            </span>}
          </span>
          {thread.unread > 0 && <span className="shrink-0 rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{thread.unread}<span className="sr-only"> new</span></span>}
        </a>
      </SidebarMenuButton>
      <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground"
        disabled={thread.closed} aria-label={(thread.archived ? 'Restore ' : 'Archive ') + thread.title} title={thread.archived ? 'Restore' : 'Archive'}
        onClick={() => archiveThread(thread)}>{thread.archived ? <ArchiveRestore /> : <Archive />}</Button>
    </SidebarMenuItem>
  }
  return (
    <Sidebar side="left" className="top-12 h-[calc(100svh-3rem)]">
      <SidebarHeader className="flex-row items-center justify-end md:sr-only">
        <h2 className="sr-only">Workspaces</h2>
        <span className="md:hidden"><WorkspaceToggle /></span>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem><SidebarMenuButton onClick={() => { closeDrawer(); startPrivate() }}>
              <SquarePen /> New message
            </SidebarMenuButton></SidebarMenuItem>
            {startDraft && <SidebarMenuItem><SidebarMenuButton onClick={() => { closeDrawer(); startDraft() }}>
              <SquarePen /> New draft
            </SidebarMenuButton></SidebarMenuItem>}
            {showMessageQr && <SidebarMenuItem><SidebarMenuButton onClick={() => { closeDrawer(); showMessageQr() }}>
              <QrCode aria-hidden="true" /> Message me
            </SidebarMenuButton></SidebarMenuItem>}
            {!archiveOpen && draftRequests.map(request => <SidebarMenuItem key={request.id}>
              <SidebarMenuButton asChild><a href="#private/requests" onClick={closeDrawer}>
                <SquarePen aria-hidden="true" />
                <span className="truncate">Draft invitation · {profiles?.get(request.owner)?.name?.value || shortPublicKey(request.owner)}</span>
              </a></SidebarMenuButton>
            </SidebarMenuItem>)}
            {requests > 0 && <SidebarMenuItem><SidebarMenuButton asChild><a href="#private/requests" onClick={closeDrawer}><Mail /> Requests ({requests})</a></SidebarMenuButton></SidebarMenuItem>}
            <SidebarMenuItem><SidebarMenuButton asChild isActive={current === 'devices'}><a href="#private/devices" onClick={closeDrawer}><MonitorSmartphone aria-hidden="true" /> Devices</a></SidebarMenuButton></SidebarMenuItem>
            {!archiveOpen && entries.map(row)}
            <SidebarMenuItem><SidebarMenuButton aria-expanded={archiveOpen} onClick={() => setArchiveOpen(!archiveOpen)}>
              <Archive /> {archiveOpen ? 'Back to recent' : `Archived (${archived.length})`}
            </SidebarMenuButton></SidebarMenuItem>
            {archiveOpen && archived.map(row)}
            {archiveOpen && !archived.length && <li className="px-2 py-1 text-sm text-muted-foreground">No archived workspaces</li>}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="border-t">
        <SidebarMenu>
          <SidebarMenuItem><Profile {...profile} onNavigate={closeDrawer} /></SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  )
}

export default function App() {
  const [hash, goBack] = useHash()
  const [feedView, setFeedView] = useState('Everyone')
  const searchInput = useRef(null)
  useEffect(() => {
    searchInput.current.value = searchQuery(hash) ?? ''
  }, [hash])
  const [identity, setIdentity] = useState(undefined)
  const [postDraft, setPostDraft] = useState(null)
  const [archivedDraft, setArchivedDraft] = useState(null)
  const draft = postDraft?.body || ''
  const postDraftKey = postDraft?.key
  const [resumeComposition, setResumeComposition] = useState(null)
  const [draftList, setDraftList] = useState(null)
  function setDraft(body, changes = {}) {
    const current = postDraftKey && draftList?.drafts.find(entry => entry.key === postDraftKey)
    const key = (current && current.status !== 'draft' ? null : postDraftKey) || newComposerDraft(identity, 'post')
    const revision = changes.revision || crypto.randomUUID()
    setPostDraft({ key, body, revision })
    saveComposerDraft(key, { ...changes, body, revision }).catch(() => toast.error('Could not save draft.'))
  }
  async function closePostDraft(status, link) {
    if (!postDraftKey) return
    setPostDraft(current => current?.key === postDraftKey ? null : current)
    const saved = await readComposerDraft(postDraftKey)
    if (saved?.body === draft) await clearComposerDraft(postDraftKey, saved.revision, status, link)
  }
  useEffect(() => {
    if (identity === undefined) return
    let request = 0
    let current = true
    let running = false
    let dirty = false
    let timer
    const refresh = async () => {
      const version = ++request
      const drafts = await listComposerDrafts(identity).catch(() => [])
      if (current && version === request) setDraftList({ identity, drafts })
    }
    async function sync() {
      if (!current || !identity || !navigator.onLine || document.hidden) return
      if (running) { dirty = true; return }
      running = true
      try {
        const { syncDraftRoom } = await import('./private-browser')
        await syncComposerDrafts(identity, syncDraftRoom)
      } catch {} // Saved on this device. Retry when visible or back online.
      finally {
        running = false
        if (dirty) { dirty = false; schedule() }
      }
    }
    function schedule() {
      clearTimeout(timer)
      timer = setTimeout(sync, 500)
    }
    refresh()
    void sync()
    const poll = setInterval(sync, 5000)
    window.addEventListener(composerDraftChanged, refresh)
    window.addEventListener(composerDraftWrite, schedule)
    window.addEventListener('online', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      current = false
      clearTimeout(timer)
      clearInterval(poll)
      window.removeEventListener(composerDraftChanged, refresh)
      window.removeEventListener(composerDraftWrite, schedule)
      window.removeEventListener('online', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [identity])
  useEffect(() => {
    if (!identity || !postDraftKey?.startsWith('composer-draft:anonymous:')) return
    let current = true
    const key = newComposerDraft(identity, 'post')
    void readComposerDraft(postDraftKey).then(async saved => {
      if (!current) return
      if (saved) await saveComposerDraft(key, { ...saved, revision: crypto.randomUUID() })
      if (current) setPostDraft(previous => previous?.key === postDraftKey ? { ...previous, key } : previous)
    }).catch(() => toast.error('Could not move this draft to your identity.'))
    return () => { current = false }
  }, [identity, postDraftKey])
  const composer = useRef(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const [inlineComposing, setInlineComposing] = useState(false)
  const composeTrigger = useRef(null)

  function openComposer(trigger, nextDraft = draft) {
    composeTrigger.current = trigger
    flushSync(() => {
      if (nextDraft !== draft) setDraft(nextDraft)
      else if (!postDraftKey) setPostDraft({ key: newComposerDraft(identity, 'post'), body: '' })
      setComposerOpen(true)
    })
    composer.current?.focus({ preventScroll: true })
  }

  function discussCommit(url, trigger) {
    const nextDraft = draft.trim() ? draft + '\n\n' + url : url
    if (nextDraft.length > 16000) {
      toast.error('There is no room in the draft. Use Copy commit link to save it.')
      return
    }
    openComposer(trigger, nextDraft)
  }

  const [name, setName] = usePreference('name', '')
  const [theme, setTheme] = usePreference('theme', 'system')
  const repository = hash === 'git' || hash.startsWith('git/')
  const peers = hash === 'peers'
  const about = hash === 'about'
  const privateView = hash.startsWith('private/')
  const [openingPrivate, setOpeningPrivate] = useState(null)
  useEffect(() => {
    if (openingPrivate && (identity !== openingPrivate.author || location.hash !== '#private/' + openingPrivate.thread.id))
      setOpeningPrivate(null)
  }, [hash, identity, openingPrivate])
  const [threadList, setThreadList] = useState(null)
  const [profiles, setProfiles] = useState(null)
  const [latestActivity, setLatestActivity] = useState(() => new Map())
  const latestProfiles = useRef(null)
  useEffect(() => { latestProfiles.current = profiles }, [profiles])
  const [choosingPerson, setChoosingPerson] = useState(null)
  const [messageQrOpen, setMessageQrOpen] = useState(false)
  useEffect(() => {
    let current = true
    let request = 0
    async function refresh() {
      if (!identity) return
      const version = ++request
      const browser = await import('./private-browser')
      const [threads, requests] = await Promise.all([
        browser.privateThreads(identity), browser.privateRequests(identity),
      ])
      if (current && version === request) setThreadList({ identity, threads, requests })
    }
    // Also finishes interrupted invitations, so it runs for people who only send.
    let polling = false
    async function poll() {
      if (!identity || polling || !navigator.onLine) return
      polling = true
      try {
        const browser = await import('./private-browser')
        const known = latestProfiles.current
        await browser.pollPrivateInbox(identity, id => known?.get(id)?.private?.value?.inbox,
          known ? known.get(identity)?.private || null : undefined).catch(() => {}) // Open conversations still sync.
        await browser.syncPrivateThreads(identity)
        void browser.refreshPrivatePush(identity).catch(() => {})
        if (current) await refresh()
      } catch {} // Offline or relay trouble. The next poll retries.
      finally { polling = false }
    }
    const update = () => { refresh().then(poll).catch(error => toast.error(error.message)) }
    const relist = () => { refresh().catch(() => {}) }
    const visible = () => { if (!document.hidden) poll() }
    update()
    const timer = setInterval(visible, 60000)
    window.addEventListener('private-threads-changed',update)
    window.addEventListener('private-threads-list', relist)
    const openMessages = () => { if (location.hash === '#private-messages') void poll() }
    window.addEventListener('hashchange', openMessages)
    window.addEventListener('online', poll)
    document.addEventListener('visibilitychange', visible)
    return () => {
      current = false
      clearInterval(timer)
      window.removeEventListener('private-threads-changed',update)
      window.removeEventListener('private-threads-list', relist)
      window.removeEventListener('online', poll)
      window.removeEventListener('hashchange', openMessages)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [identity])
  function choosePerson() {
    if (!identity) setChoosingKey(true)
    else setChoosingPerson('person')
  }
  function startDraft() {
    if (!identity) return setChoosingKey(true)
    location.hash = ''
    setPostDraft({ key: newComposerDraft(identity, 'post'), body: '' })
    setComposerOpen(true)
  }
  async function shareDraft(people) {
    try {
      const saved = await readComposerDraft(postDraftKey)
      if (!saved || saved.status !== 'draft') throw Error('Save the draft before sharing.')
      const { shareComposerDraft } = await import('./private-browser')
      const thread = await shareComposerDraft(identity, saved, people)
      await clearComposerDraft(saved.key, saved.revision, 'shared')
      setPostDraft(null)
      setComposerOpen(false)
      setChoosingPerson(null)
      location.hash = 'private/' + thread.id
      window.dispatchEvent(new Event('private-threads-changed'))
      return true
    } catch (error) {
      toast.error(error.message)
      return false
    }
  }
  async function archiveThread({ id, archived }) {
    try {
      const browser = await import('./private-browser')
      await browser.archiveThread(identity, id, !archived)
      window.dispatchEvent(new Event('private-threads-list'))
      toast(archived ? 'Workspace restored' : 'Workspace archived', {
        description: archived ? undefined : 'Archived on this device.',
        action: { label: 'Undo', onClick: async () => {
          try {
            await browser.archiveThread(identity, id, archived)
            window.dispatchEvent(new Event('private-threads-list'))
          } catch (error) { toast.error(error.message) }
        } },
      })
    } catch (error) { toast.error(error.message) }
  }
  // The picker stays up until the thread opens. Closing it first would leave the
  // public composer in reach of someone already typing a private message.
  async function startGroup(people) {
    try {
      const { startGroupWith } = await import('./private-browser')
      const t = await startGroupWith(identity, { people, ownerName: ownProfile?.name || name.trim() })
      window.dispatchEvent(new Event('private-threads-changed'))
      window.location.assign('#private/' + t.id)
      setChoosingPerson(null)
    } catch (error) { toast.error(error.message) }
  }
  // Groups are named here because only the app knows everyone's profile.
  const drafts = draftList?.identity === identity ? draftList?.drafts || [] : []
  const draftItems = drafts.filter(entry => entry.status !== 'shared' && (entry.body?.trim() || entry.attachments?.length))
    .map(entry => {
      const [, , kind, slot] = entry.key.split(':')
      const target = slot.split('/').slice(0, -1).join('/')
      return { ...entry, kind, target, archived: entry.status !== 'draft' && entry.status !== 'publishing',
        title: entry.body.trim().split('\n')[0] || 'Untitled draft',
        destination: { private: 'Private reply', reply: 'Public reply', quote: 'Public quote', edit: 'Public edit', message: 'Public message' }[kind] || '' }
    })
  const privateDrafts = new Map(draftItems.filter(entry => entry.kind === 'private' && !entry.archived).map(entry => [entry.target, entry]))
  const namedThreads = (threadList?.identity === identity ? threadList?.threads || [] : []).map(thread => {
    const input = privateDrafts.get(thread.id)
    const title = thread.draftWorkspace ? thread.name
      : thread.others ? thread.name || peopleNames(thread.others.map(key => profiles?.get(key)?.name?.value || shortPublicKey(key))) || 'Private group'
      : thread.unnamed && thread.peer ? profiles?.get(thread.peer)?.name?.value || shortPublicKey(thread.peer) : thread.title
    return { ...thread, title, input: Boolean(input), active: Math.max(thread.active, input?.active || 0) }
  })
  const sidebarDrafts = draftItems.filter(entry => entry.kind !== 'private' || entry.archived ||
    !namedThreads.some(thread => thread.id === entry.target && !thread.archived))
  const [deletedDraftKey, setDeletedDraftKey] = useState(null)
  async function deleteDraft(entry) {
    try {
      if (!await clearComposerDraft(entry.key, entry.revision)) {
        toast.error('This draft changed. Check the latest version before deleting it.')
        return
      }
      setDeletedDraftKey(entry.key)
      setPostDraft(current => current?.key === entry.key ? null : current)
      setResumeComposition(current => current?.key === entry.key ? null : current)
    } catch {
      toast.error('Could not delete this draft.')
    }
  }
  function resumeDraft(entry) {
    if (entry.archived || entry.status === 'publishing') return
    if (entry.kind === 'private') location.hash = 'private/' + entry.target
    else if (entry.kind === 'post') {
      location.hash = ''
      setPostDraft(entry)
      setComposerOpen(true)
    } else {
      location.hash = entry.kind === 'message' ? socialHref(entry.target) : entry.target
      setResumeComposition(entry)
    }
  }
  async function startPrivate(peer, peerName, onOpened) {
    try {
      const { startPrivateWith } = await import('./private-browser')
      const t = await startPrivateWith(identity, { peer, peerName, ownerName: ownProfile?.name || name.trim(),
        advertisement: profiles?.get(peer)?.private?.value })
      onOpened?.()
      window.dispatchEvent(new Event('private-threads-changed'))
      window.location.assign('#private/' + t.id)
      setChoosingPerson(null)
      return true
    } catch (error) { toast.error(error.message); return false }
  }
  const readOnly = remotePreviewFeed && !identity
  const [identityError, setIdentityError] = useState(false)
  const [siteApp] = useState(() => location.pathname === '/app' || document.querySelector('meta[name="author-homepage"]')?.content === '1')
  const [interaction, setInteraction] = useState(() => interactionIntent(location.search, hash))
  useEffect(() => {
    const url = new URL(location.href)
    const returnHome = siteApp && url.pathname === '/app' && (identity || url.searchParams.get('home') === '1')
    if (returnHome) {
      url.pathname = '/'
      url.searchParams.delete('home')
    }
    if (identity && interactionIntent(url.search, hash) && interaction?.action !== 'message') url.searchParams.delete('interact')
    if (url.href !== location.href) history.replaceState(history.state, '', url)
  }, [identity, siteApp, hash, interaction])
  const joining = Boolean(interaction?.id)
  const [choosingKey, setChoosingKey] = useState(Boolean(interaction))
  useEffect(() => {
    if (!identity) return
    setChoosingKey(false)
    if (interaction && interaction.action !== 'message' && (interaction.action !== 'react' || socialTarget(hash)?.id !== interaction.id)) setInteraction(null)
  }, [hash, identity, interaction])
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [messageEntryError, setMessageEntryError] = useState('')
  const messageEntryAttempt = useRef(null)
  useEffect(() => {
    let active = true
    readPublicIdentity().then(key => { if (active) setIdentity(key || null) })
      .catch(() => { if (active) setIdentityError(true) })
    return () => { active = false }
  }, [])
  useEffect(() => {
    if (!siteApp || identity === undefined) return
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = 'anproto-app=' + (identity ? '1; Max-Age=31536000' : '; Max-Age=0') + '; Path=/; SameSite=Lax' + secure
    if (!identity && location.pathname === '/') location.reload()
  }, [identity, siteApp])
  const [ownProfile, setOwnProfile] = useState(null)
  const profile = { name, identity,
    publicProfile: ownProfile?.identity === identity ? ownProfile : null }
  useEffect(() => {
    void import('./peer-connections').then(({ startDefaultPeers }) => startDefaultPeers())
      .catch(error => console.warn('Default peer connections could not be loaded', error))
  }, [])
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches) || theme === 'monokai'
      document.documentElement.classList.toggle('monokai', theme === 'monokai')
      document.documentElement.classList.toggle('dark', dark)
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  function openIdentityProfile(key) {
    setIdentity(key)
    setChoosingKey(false)
    location.hash = socialHref(key)
  }

  function finishInteractionSetup(key) {
    setIdentity(key)
    setChoosingKey(false)
    if (interaction?.action === 'message') return
    // Keep the signed target, including after restoring a backup. Remove only
    // the entry action; unrelated URL parameters still belong to the visitor.
    const url = new URL(location.href)
    url.searchParams.delete('interact')
    history.replaceState(history.state, '', url)
    if (interaction?.action !== 'react') setInteraction(null)
  }

  function clearMessageEntry() {
    const url = new URL(location.href)
    url.searchParams.delete('interact')
    history.replaceState(history.state, '', url)
    setInteraction(null)
    setMessageEntryError('')
  }

  async function openMessageEntry() {
    const peer = interaction.id
    if (peer === identity) {
      clearMessageEntry()
      toast.info('This QR code opens your own profile for other people to message you.')
      return
    }
    setMessageEntryError('')
    const opened = await startPrivate(peer, profiles?.get(peer)?.name?.value, clearMessageEntry)
    if (!opened) setMessageEntryError('Couldn’t open this conversation. Try again.')
  }

  useEffect(() => {
    if (interaction?.action !== 'message' || !identity ||
        messageEntryAttempt.current === interaction.id) return
    messageEntryAttempt.current = interaction.id
    void openMessageEntry()
  }, [interaction, identity])

  function chooseReaction(post) {
    setInteraction({ action: 'react', id: post.id })
    if (socialTarget(hash)?.id !== post.id) location.hash = socialHref(post.id)
    setChoosingKey(true)
  }

  function changeKeyDialog(open) {
    setChoosingKey(open)
    if (!open && !identity) {
      setInteraction(null)
      const url = new URL(location.href)
      url.searchParams.delete('interact')
      history.replaceState(history.state, '', url)
    }
  }

  async function finishKeySetup(key, displayName) {
    try {
      await publishProfile(hostedPreview, key, { name: displayName })
      setName(displayName)
    } catch {
      toast.error('Your account was created. Open your profile to check or retry saving your name.')
    }
    await adoptGuestFollows(key)
    finishInteractionSetup(key)
  }

  return (
    <TooltipProvider>
      <SidebarProvider defaultOpen={false} className="flex-col">
        <header className="sticky top-0 z-20 flex h-12 items-center justify-between gap-1 border-b bg-sidebar px-2 sm:gap-2 sm:px-6">
          <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
            <Button asChild variant="ghost" size="icon" className="size-8 sm:size-10">
              <a href={siteApp ? "/" : "#"} aria-label="Home" title="Home"><AnprotoMark /></a>
            </Button>
            {(socialTarget(hash) || peers || about || hash === 'activity' || hash.startsWith('activity/')) && (
              <Button variant="ghost" size="icon" className="size-8 sm:size-10" onClick={goBack} aria-label="Back" title="Back">
                <ArrowLeft aria-hidden="true" />
              </Button>
            )}
            <WorkspaceToggle threads={namedThreads} />
            <Button asChild variant={about ? "secondary" : "ghost"} size="icon" className="size-8 shrink-0 sm:size-10">
              <a href="#about" aria-label="About" title="About" aria-current={about ? 'page' : undefined}><Info aria-hidden="true" /></a>
            </Button>
          </div>
          <div className="flex min-w-0 items-center gap-1 sm:gap-2">
            <div className="hidden min-w-0 items-center gap-1 sm:flex sm:gap-2">
              <label className="relative flex min-w-8 items-center">
                <Search aria-hidden="true" className="pointer-events-none absolute left-2 size-4" />
                <Input ref={searchInput} type="search" aria-label="Search ANProto App" autoComplete="off" placeholder="Search"
                  className="w-40 pl-7"
                  onChange={event => {
                    const value = event.target.value
                    location.hash = value ? '?' + encodeURI(value) : ''
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
                  }} />
              </label>
              <Button asChild variant="ghost" size="icon" className="size-8 sm:size-10">
                <a href="#peers" aria-label="Peers" aria-current={peers ? 'page' : undefined} title="Peers"><Radio aria-hidden="true" /></a>
              </Button>
              {sourceHref && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button asChild variant="ghost" size="icon" className="size-8 shrink-0 sm:size-10">
                      <a href={sourceHref} aria-label="ANProto App source code" aria-current={hash === sourceHref.slice(1) ? 'page' : undefined}>
                        <FolderGit2 aria-hidden="true" />
                      </a>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Source code</TooltipContent>
                </Tooltip>
              )}
              <Settings theme={theme} setTheme={setTheme} identity={identity} name={ownProfile?.name || name.trim()} />
            </div>
            <NotificationCenter identity={identity} hash={hash} threads={namedThreads} />
            <div className="sm:hidden">
              <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Menu">
                    <Menu aria-hidden="true" />
                  </Button>
                </SheetTrigger>
                <SheetContent side="right" className="gap-3 p-4">
                  <SheetHeader className="p-0">
                    <SheetTitle>Menu</SheetTitle>
                  </SheetHeader>
                  <label className="relative flex items-center">
                    <Search aria-hidden="true" className="pointer-events-none absolute left-2 size-4" />
                    <Input type="search" aria-label="Search ANProto App" autoComplete="off" placeholder="Search" defaultValue={searchQuery(hash) ?? ''}
                      className="w-full pl-7"
                      onChange={event => {
                        const value = event.target.value
                        location.hash = value ? '?' + encodeURI(value) : ''
                      }}
                      onKeyDown={event => {
                        if (event.key === 'Enter' || event.key === 'Escape') { event.currentTarget.blur(); setDrawerOpen(false) }
                      }} />
                  </label>
                  <div className="flex flex-col gap-1">
                    <Button asChild variant="ghost" className="justify-start" onClick={() => setDrawerOpen(false)}>
                      <a href="#peers"><Radio aria-hidden="true" /> Peers</a>
                    </Button>
                    {sourceHref && (
                      <Button asChild variant="ghost" className="justify-start" onClick={() => setDrawerOpen(false)}>
                        <a href={sourceHref}><FolderGit2 aria-hidden="true" /> Source code</a>
                      </Button>
                    )}
                    <Button variant="ghost" className="justify-start" onClick={() => { setDrawerOpen(false); setSettingsOpen(true) }}>
                      <SettingsIcon aria-hidden="true" /> Settings
                    </Button>
                  </div>
                </SheetContent>
              </Sheet>
            </div>
            <Settings theme={theme} setTheme={setTheme} identity={identity} name={ownProfile?.name || name.trim()} open={settingsOpen} onOpenChange={setSettingsOpen} hideTrigger />
            {choosingPerson === 'share-draft'
              ? <ChoosePerson key="share-draft" title="Add writers" description="Contributors can read and edit the version you share." profiles={profiles} latestActivity={latestActivity} identity={identity}
                  selectionLimit={writerLimit} onClose={() => { setChoosingPerson(null); setComposerOpen(true) }} actions={[{ label: 'Share draft', run: shareDraft }]} />
              : choosingPerson === 'group'
              ? <ChoosePerson key="group" title="New group" description="This starts a new conversation with an empty history." profiles={profiles} latestActivity={latestActivity} identity={identity}
                  onClose={() => setChoosingPerson(null)} actions={[{ label: 'Start group', run: startGroup, allowEmpty: true }]} />
              : choosingPerson && <ChoosePerson key={choosingPerson} title="New message" description="Choose who you want to message privately."
                  profiles={profiles} latestActivity={latestActivity} identity={identity} onClose={() => setChoosingPerson(null)} onGroup={() => setChoosingPerson('group')}
                  onChoose={startPrivate} />}
            {!identity && (identity !== undefined || identityError) &&
              <ChoosePublicKey open={choosingKey} setOpen={changeKeyDialog} unavailable={identityError && identity === undefined}
                onReady={setIdentity} onChoose={finishKeySetup} onRestore={joining ? finishInteractionSetup : openIdentityProfile} />}
            <Profile {...profile} />
          </div>
        </header>
        <div className="flex min-h-[calc(100svh-3rem)] w-full">
          <Dialog open={Boolean(identity && interaction?.action === 'message' && messageEntryError)}
            onOpenChange={open => { if (!open) clearMessageEntry() }}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Open private conversation</DialogTitle>
                <DialogDescription>{messageEntryError}</DialogDescription>
              </DialogHeader>
              <Button onClick={openMessageEntry}>Try again</Button>
            </DialogContent>
          </Dialog>
          <Dialog open={Boolean(identity && messageQrOpen)} onOpenChange={setMessageQrOpen}>
            {identity && messageQrOpen && <DialogContent aria-describedby={undefined} className="share-dialog share-dialog-qr" showCloseButton={false}>
              <DialogTitle className="sr-only">Message me</DialogTitle>
              <ShareQr link={new URL((siteApp ? '/app' : '/') + '?interact=message' + authorHref(identity), location.origin).href} />
            </DialogContent>}
          </Dialog>
          <Dialog open={Boolean(archivedDraft)} onOpenChange={open => { if (!open) setArchivedDraft(null) }}>
            {archivedDraft && <DialogContent>
              <DialogHeader>
                <DialogTitle>Archived draft</DialogTitle>
                <DialogDescription>Only you can view this saved draft.</DialogDescription>
              </DialogHeader>
              <p className="max-h-[50svh] overflow-y-auto break-words whitespace-pre-wrap">{archivedDraft.body}</p>
              {archivedDraft.link && <Button asChild><a href={socialHref(archivedDraft.link)} onClick={() => setArchivedDraft(null)}>View published post</a></Button>}
            </DialogContent>}
          </Dialog>
          <WorkspaceSidebar showMessageQr={identity ? () => setMessageQrOpen(true) : undefined} profile={profile} profiles={profiles} startPrivate={choosePerson} startDraft={startDraft} archiveThread={archiveThread} current={privateView ? hash.slice(8) : ''} threads={namedThreads} publicDrafts={readOnly ? [] : sidebarDrafts} deleteDraft={deleteDraft} resumeDraft={resumeDraft} viewArchivedDraft={setArchivedDraft}
            requests={threadList?.identity === identity ? threadList?.requests?.length || 0 : 0}
            draftRequests={threadList?.identity === identity ? threadList?.requests?.filter(request => request.draft) || [] : []} />
          <SidebarInset className="min-w-0">
            {!privateView && !readOnly && <DeleteRequest />}
            <section aria-label="Social feed" hidden={repository || peers || about || privateView} className="mx-auto w-full min-w-0 max-w-2xl p-4 sm:p-6">
              <Feed onPrivateReady={(author, thread) => setOpeningPrivate({ author, thread })} key={String(readOnly)} siteApp={siteApp} readOnly={readOnly} deferFeedSync={(repository && !identity && !composerOpen) ||
                  (remotePreviewFeed && identity === undefined && !identityError)}
                view={feedView} setView={setFeedView}
                active={!repository && !peers && !about && !privateView} hash={hash} name={name} onNameChange={setName} identity={identity} onIdentityChange={setIdentity} onOwnProfileChange={setOwnProfile} onProfilesChange={setProfiles} onPeopleActivityChange={setLatestActivity}
                draft={draft} setDraft={setDraft} postDraftKey={postDraftKey} closePostDraft={closePostDraft} composer={composer}
                onShareDraft={() => { setComposerOpen(false); setChoosingPerson('share-draft') }}
                deletedDraftKey={deletedDraftKey} resumeComposition={resumeComposition} onResumeComposition={setResumeComposition}
                composerOpen={composerOpen} setComposerOpen={setComposerOpen} composeTrigger={composeTrigger}
                onInlineComposingChange={setInlineComposing}
                reactionTarget={interaction?.action === 'react' ? interaction.id : null}
                onReactionClosed={() => setInteraction(null)}
                onChooseReaction={identity === undefined && !identityError ? undefined : chooseReaction}
                onChooseKey={identity === undefined && !identityError ? undefined : () => setChoosingKey(true)} />
            </section>
            {privateView && <Suspense fallback={<p role="status">Opening private workspace…</p>}>
              <PrivateWorkspace initialThread={openingPrivate?.author === identity && openingPrivate?.thread.id === hash.slice(8) ? openingPrivate.thread : null}
                key={identity + hash} id={hash.slice(8)} author={identity} profiles={profiles} choose={() => setChoosingKey(true)} draftEntry={privateDrafts.get(hash.slice(8))} />
            </Suspense>}
            {about && (
              <section className="mx-auto w-full min-w-0 max-w-2xl p-4 sm:p-6">
                <About identity={identity} onChooseKey={identity === undefined && !identityError ? undefined : () => setChoosingKey(true)} />
              </section>
            )}
            {peers && (
              <section className="mx-auto w-full min-w-0 max-w-2xl p-4 sm:p-6">
                <Suspense fallback={<p role="status">Loading peers…</p>}><Peers /></Suspense>
              </section>
            )}
            {repository && (
              <section aria-label="Repository" className="mx-auto w-full min-w-0 max-w-7xl space-y-2 px-2 py-3 sm:space-y-3 sm:px-5 lg:px-8">
                <Button asChild variant="outline" size="sm"><a href="#"><MessagesSquare /> Feed</a></Button>
                <Suspense fallback={<p role="status">Loading repository…</p>}>
                  <Repository hash={hash} onDiscuss={readOnly ? undefined : discussCommit} />
                </Suspense>
              </section>
            )}
          </SidebarInset>
        </div>
        {!privateView && !readOnly && !about && (hash || feedView !== 'Following') && !composerOpen && !inlineComposing && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button size="icon" aria-label="New post" aria-haspopup="dialog"
                className="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 size-12 rounded-full shadow-md sm:right-6 sm:bottom-6"
                onClick={event => openComposer(event.currentTarget)}><SquarePen aria-hidden="true" /></Button>
            </TooltipTrigger>
            <TooltipContent side="left">New post</TooltipContent>
          </Tooltip>
        )}
      </SidebarProvider>
      <Toaster theme={theme === 'monokai' ? 'dark' : theme} position="bottom-center" visibleToasts={1} duration={4000} />
    </TooltipProvider>
  )
}

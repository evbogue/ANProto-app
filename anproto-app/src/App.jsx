import { gitHref } from './git-route.js'
import { AnprotoMark } from './AnprotoMark'
import { About } from './About'
import { AuthorAvatar } from './AuthorAvatar'
import { ShareQr } from './ShareQr'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Archive, ArchiveRestore, ArrowLeft, FolderGit2, Info, Mail, Menu, MessagesSquare, QrCode, Radio, Users, Search, Settings as SettingsIcon, SquarePen } from 'lucide-react'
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
import { ChoosePerson } from './ChoosePerson'
import { peopleNames } from './private-names'
import { authorHref, searchQuery, shortPublicKey, socialHref, socialTarget } from './messages'
import { useHash, usePreference } from './hooks/use-preview-state'
import { hostedPreview, publishProfile, readPublicIdentity, remotePreviewFeed } from './social'
import { interactionIntent } from './interaction-intent'
import { adoptGuestFollows } from './hooks/use-follows'
import { Profile } from './Profile'
import { ChoosePublicKey } from './ChoosePublicKey'
import { Settings } from './Settings'
import { DeleteRequest } from './DeleteRequest'

const sourceRepo = import.meta.env.ANPROTO_GIT_REPO
const sourceHref = sourceRepo && gitHref({ repo: sourceRepo, kind: 'tree', path: 'anproto-app' })

const Peers = lazy(() => import('./Peers'))
const Repository = lazy(() => import('./Workspace').then(module => ({ default: module.Repository })))

const PrivateWorkspace = lazy(() => import('./PrivateWorkspace'))
function WorkspaceSidebar({ profile, profiles, threads, requests, startPrivate, showMessageQr, archiveThread, current }) {
  const { setOpenMobile } = useSidebar()
  const closeDrawer = () => setOpenMobile(false)
  const [showArchived, setShowArchived] = useState(false)
  const archived = threads.filter(thread => thread.archived)
  const row = thread => {
    const participants = thread.others?.length ? thread.others : thread.peer ? [thread.peer] : []
    return <SidebarMenuItem key={thread.id} className="flex items-center gap-1">
      <SidebarMenuButton asChild isActive={current === thread.id} className="min-w-0 flex-1">
        <a href={'#private/' + thread.id} onClick={closeDrawer}>
          {participants.length ? (
            <span aria-hidden="true" className="flex shrink-0 items-center -space-x-2">
              {participants.slice(0, 3).map(key => {
                const person = profiles?.get(key)
                return <AuthorAvatar key={key} name={person?.name?.value || shortPublicKey(key)} image={person?.image?.value}
                  className="size-6 ring-1 ring-sidebar" fallbackClassName="text-[10px]" />
              })}
            </span>
          ) : thread.others ? <Users aria-hidden="true" /> : <MessagesSquare aria-hidden="true" />}
          <span className={'min-w-0 flex-1 truncate' + (thread.unread ? ' font-semibold' : '')}>{thread.title}</span>
          {thread.unread > 0 && <span className="shrink-0 rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{thread.unread}<span className="sr-only"> new</span></span>}
        </a>
      </SidebarMenuButton>
      <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground"
        aria-label={(thread.archived ? 'Restore ' : 'Archive ') + thread.title} title={thread.archived ? 'Restore' : 'Archive'}
        onClick={() => archiveThread(thread)}>{thread.archived ? <ArchiveRestore /> : <Archive />}</Button>
    </SidebarMenuItem>
  }
  return (
    <Sidebar side="left" className="top-12 h-[calc(100svh-3rem)]">
      <SidebarHeader className="flex-row items-center justify-end md:sr-only">
        <h2 className="sr-only">Messages</h2>
        <span className="md:hidden"><WorkspaceToggle /></span>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem><SidebarMenuButton onClick={() => { closeDrawer(); startPrivate() }}>
              <SquarePen /> New message
            </SidebarMenuButton></SidebarMenuItem>
            {showMessageQr && <SidebarMenuItem><SidebarMenuButton onClick={() => { closeDrawer(); showMessageQr() }}>
              <QrCode aria-hidden="true" /> My message QR code
            </SidebarMenuButton></SidebarMenuItem>}
            {requests > 0 && <SidebarMenuItem><SidebarMenuButton asChild><a href="#private/requests" onClick={closeDrawer}><Mail /> Requests ({requests})</a></SidebarMenuButton></SidebarMenuItem>}
            {threads.filter(thread => !thread.archived).map(row)}
            {archived.length > 0 && <SidebarMenuItem><SidebarMenuButton aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}>
              <Archive /> Archived ({archived.length})
            </SidebarMenuButton></SidebarMenuItem>}
            {showArchived && archived.map(row)}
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

function WorkspaceToggle({ waiting = 0 }) {
  const { isMobile, open, openMobile, toggleSidebar } = useSidebar()
  const expanded = isMobile ? openMobile : open
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant={expanded ? 'secondary' : 'ghost'} size="icon" className="relative size-8 shrink-0 sm:size-10"
          aria-label="Messages" aria-description={waiting ? waiting + ' new' : undefined} aria-expanded={expanded} onClick={toggleSidebar}>
          <MessagesSquare aria-hidden="true" />
          {waiting > 0 && !expanded && <span aria-hidden="true" className="absolute right-1 top-1 size-2 rounded-full bg-primary" />}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{expanded ? 'Close messages' : 'Open messages'}</TooltipContent>
    </Tooltip>
  )
}

export default function App() {
  const [hash, goBack] = useHash()
  const searchInput = useRef(null)
  useEffect(() => {
    searchInput.current.value = searchQuery(hash) ?? ''
  }, [hash])
  const [draft, setDraft] = usePreference('draft', '')
  const composer = useRef(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const [inlineComposing, setInlineComposing] = useState(false)
  const composeTrigger = useRef(null)

  function openComposer(trigger, nextDraft = draft) {
    composeTrigger.current = trigger
    flushSync(() => {
      setDraft(nextDraft)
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
  const [identity, setIdentity] = useState(undefined)
  const privateView = hash.startsWith('private/')
  const [threadList, setThreadList] = useState(null)
  const [profiles, setProfiles] = useState(null)
  const [latestActivity, setLatestActivity] = useState(() => new Map())
  const latestProfiles = useRef(null)
  useEffect(() => { latestProfiles.current = profiles }, [profiles])
  const [choosingPerson, setChoosingPerson] = useState(null)
  const [messageQrOpen, setMessageQrOpen] = useState(false)
  useEffect(() => {
    let current = true
    async function refresh() {
      if (!identity) return
      const browser = await import('./private-browser')
      const [threads, requests] = await Promise.all([
        browser.privateThreads(identity), browser.privateRequests(identity),
      ])
      if (current) setThreadList({ identity, threads, requests: requests.length })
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
    window.addEventListener('online', poll)
    document.addEventListener('visibilitychange', visible)
    return () => {
      current = false
      clearInterval(timer)
      window.removeEventListener('private-threads-changed',update)
      window.removeEventListener('private-threads-list', relist)
      window.removeEventListener('online', poll)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [identity])
  function choosePerson() {
    if (!identity) setChoosingKey(true)
    else setChoosingPerson('person')
  }
  async function archiveThread({ id, archived }) {
    try {
      const browser = await import('./private-browser')
      await browser.archiveThread(identity, id, !archived)
      window.dispatchEvent(new Event('private-threads-list'))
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
  const namedThreads = (threadList?.identity === identity ? threadList?.threads || [] : []).map(thread => thread.others
    ? { ...thread, title: thread.name || peopleNames(thread.others.map(key => profiles?.get(key)?.name?.value || shortPublicKey(key))) || 'Private group' }
    : thread.unnamed && thread.peer ? { ...thread, title: profiles?.get(thread.peer)?.name?.value || shortPublicKey(thread.peer) } : thread)
  async function startPrivate(peer, peerName, onOpened) {
    try {
      const { withThread, startPrivateWith } = await import('./private-browser')
      const t = peer
        ? await startPrivateWith(identity, { peer, peerName, ownerName: ownProfile?.name || name.trim(),
          advertisement: profiles?.get(peer)?.private?.value })
        : await withThread(identity, api => api.create({ seen: 0, active: Date.now() }))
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
  const [profileSetup, setProfileSetup] = useState(null)
  const [messageName, setMessageName] = useState(null)
  const [messageEntryError, setMessageEntryError] = useState('')
  const [savingMessageName, setSavingMessageName] = useState(false)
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
    if (interaction?.action === 'message') return
    setChoosingKey(false)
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
    setMessageName(null)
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
    if (interaction?.action !== 'message' || !identity || messageName !== null ||
        messageEntryAttempt.current === interaction.id) return
    messageEntryAttempt.current = interaction.id
    void openMessageEntry()
  }, [interaction, identity, messageName])

  async function saveMessageName(event) {
    event.preventDefault()
    const displayName = messageName.trim()
    if (!displayName || savingMessageName) return
    setSavingMessageName(true)
    setMessageEntryError('')
    try {
      await publishProfile(hostedPreview, identity, { name: displayName })
      setName(displayName)
      setMessageName(null)
    } catch (error) {
      setMessageEntryError(error.message)
    } finally {
      setSavingMessageName(false)
    }
  }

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

  async function finishKeySetup(key) {
    await adoptGuestFollows(key)
    if (joining) {
      if (interaction?.action === 'message') setMessageName('')
      finishInteractionSetup(key)
      return
    }
    setProfileSetup(key)
    openIdentityProfile(key)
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
            <WorkspaceToggle waiting={threadList && threadList.identity === identity
              ? threadList.requests + threadList.threads.reduce((sum, thread) => sum + (thread.archived ? 0 : thread.unread), 0) : 0} />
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
            {choosingPerson === 'group'
              ? <ChoosePerson key="group" title="New group" description="Everyone you choose can read what is sent after you add them." profiles={profiles} latestActivity={latestActivity} identity={identity}
                  onClose={() => setChoosingPerson(null)} actions={[{ label: 'Start group', run: startGroup }]} />
              : choosingPerson && <ChoosePerson key={choosingPerson} title="New message" description="Choose who you want to message privately."
                  profiles={profiles} latestActivity={latestActivity} identity={identity} onClose={() => setChoosingPerson(null)} onGroup={() => setChoosingPerson('group')}
                  onChoose={startPrivate} onEmpty={() => startPrivate()} />}
            {!identity && (identity !== undefined || identityError) &&
              <ChoosePublicKey open={choosingKey} setOpen={changeKeyDialog} unavailable={identityError && identity === undefined}
                onReady={setIdentity} onChoose={finishKeySetup} onRestore={joining ? finishInteractionSetup : openIdentityProfile} />}
            <Profile {...profile} />
          </div>
        </header>
        <div className="flex min-h-[calc(100svh-3rem)] w-full">
          <Dialog open={Boolean(identity && interaction?.action === 'message' && (messageName !== null || messageEntryError))}
            onOpenChange={open => { if (!open && !savingMessageName) clearMessageEntry() }}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{messageName !== null ? 'Choose your display name' : 'Open private conversation'}</DialogTitle>
                <DialogDescription>{messageName !== null ? 'This name appears on your public profile. Continue to open the private conversation.' : 'You can retry opening this conversation.'}</DialogDescription>
              </DialogHeader>
              {messageEntryError && <p role="alert">{messageEntryError}</p>}
              {messageName !== null ? <form className="space-y-3" onSubmit={saveMessageName}>
                <Input aria-label="Display name" autoComplete="nickname" maxLength={80} required
                  value={messageName} onChange={event => setMessageName(event.target.value)} />
                <Button type="submit" disabled={savingMessageName || !messageName.trim()}>Save name and continue</Button>
              </form> : <Button onClick={openMessageEntry}>Try again</Button>}
            </DialogContent>
          </Dialog>
          <Dialog open={Boolean(identity && messageQrOpen)} onOpenChange={setMessageQrOpen}>
            {identity && messageQrOpen && <DialogContent className="share-dialog share-dialog-qr">
              <DialogHeader className="pr-8">
                <DialogTitle>My message QR code</DialogTitle>
                <DialogDescription>Scan with your phone’s camera to open a private conversation with me. New users can create a key and add their name first.</DialogDescription>
              </DialogHeader>
              <ShareQr link={'https://anproto.com/?interact=message' + authorHref(identity)} />
            </DialogContent>}
          </Dialog>
          <WorkspaceSidebar showMessageQr={identity ? () => setMessageQrOpen(true) : undefined} profile={profile} profiles={profiles} startPrivate={choosePerson} archiveThread={archiveThread} current={privateView ? hash.slice(8) : ''} threads={namedThreads}
            requests={threadList?.identity === identity ? threadList?.requests || 0 : 0} />
          <SidebarInset className="min-w-0">
            {!privateView && !readOnly && <DeleteRequest />}
            <section aria-label="Social feed" hidden={repository || peers || about || privateView} className="mx-auto w-full min-w-0 max-w-2xl p-4 sm:p-6">
              <Feed key={String(readOnly)} siteApp={siteApp} readOnly={readOnly} waitingForIdentity={remotePreviewFeed && identity === undefined && !identityError}
                active={!repository && !peers && !about && !privateView} hash={hash} name={name} onNameChange={setName} identity={identity} onIdentityChange={setIdentity} onOwnProfileChange={setOwnProfile} onProfilesChange={setProfiles} onPeopleActivityChange={setLatestActivity}
                draft={draft} setDraft={setDraft} composer={composer} profileSetup={profileSetup}
                composerOpen={composerOpen} setComposerOpen={setComposerOpen} composeTrigger={composeTrigger}
                onInlineComposingChange={setInlineComposing}
                reactionTarget={interaction?.action === 'react' ? interaction.id : null}
                onReactionOpened={() => setInteraction(null)}
                onChooseReaction={identity === undefined && !identityError ? undefined : chooseReaction}
                onChooseKey={identity === undefined && !identityError ? undefined : () => setChoosingKey(true)} />
            </section>
            {privateView && <Suspense fallback={<p role="status">Opening private workspace…</p>}>
              <PrivateWorkspace key={identity + hash} id={hash.slice(8)} author={identity} profiles={profiles} choose={() => setChoosingKey(true)} />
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
                  <Repository hash={hash} onDiscuss={readOnly ? undefined : discussCommit}
                    identity={identity} readOnly={readOnly} />
                </Suspense>
              </section>
            )}
          </SidebarInset>
        </div>
        {!privateView && !readOnly && !about && !composerOpen && !inlineComposing && (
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

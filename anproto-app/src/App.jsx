import { gitHref } from './git-route.js'
import { AnprotoMark } from './AnprotoMark'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ArrowLeft, FolderGit2, Menu, MessagesSquare, Radio, Search, Settings as SettingsIcon, SquarePen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Feed } from './Feed'
import { searchQuery, socialHref, socialTarget } from './messages'
import { useHash, usePreference } from './hooks/use-preview-state'
import { readPublicIdentity, remotePreviewFeed } from './social'
import { Profile } from './Profile'
import { ChoosePublicKey } from './ChoosePublicKey'
import { Settings } from './Settings'
import { Repository } from './Workspace'

const sourceRepo = import.meta.env.ANPROTO_GIT_REPO
const sourceHref = sourceRepo && gitHref({ repo: sourceRepo, kind: 'tree', path: 'anproto-app' })

const Peers = lazy(() => import('./Peers'))

export default function App() {
  const [hash, goBack] = useHash()
  const searchInput = useRef(null)
  useEffect(() => {
    searchInput.current.value = searchQuery(hash) ?? ''
  }, [hash])
  const [draft, setDraft] = usePreference('draft', '')
  const composer = useRef(null)
  const [composerOpen, setComposerOpen] = useState(false)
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
  const [identity, setIdentity] = useState(undefined)
  const readOnly = remotePreviewFeed && !identity
  const [identityError, setIdentityError] = useState(false)
  const [siteApp] = useState(() => location.pathname === '/app' || document.querySelector('meta[name="author-homepage"]')?.content === '1')
  const interaction = siteApp && new URLSearchParams(location.search).get('interact')
  useEffect(() => {
    if (siteApp && location.pathname === '/app' && (identity || new URLSearchParams(location.search).get('home') === '1')) {
      const params = new URLSearchParams(location.search)
      params.delete('home')
      if (identity) params.delete('interact')
      const query = params.toString()
      history.replaceState(history.state, '', '/' + (query ? '?' + query : '') + location.hash)
    }
  }, [identity, siteApp])
  const joining = interaction === 'reply' || interaction === 'follow'
  const [choosingKey, setChoosingKey] = useState(joining)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [fabHidden, setFabHidden] = useState(false)
  useEffect(() => {
    let last = window.scrollY
    const onScroll = () => {
      const y = window.scrollY
      setFabHidden(y > 240 && y > last + 4)
      if (Math.abs(y - last) > 4) last = y
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [profileSetup, setProfileSetup] = useState(null)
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
      const dark = theme === 'dark' || (theme === 'system' && media.matches)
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
    history.replaceState(history.state, '', location.pathname + location.hash)
  }

  function finishKeySetup(key) {
    if (joining) {
      finishInteractionSetup(key)
      return
    }
    setProfileSetup(key)
    openIdentityProfile(key)
  }

  return (
    <TooltipProvider>
      <SidebarProvider defaultOpen={false} className="flex-col">
        <header className={"sticky top-0 z-20 flex h-12 items-center justify-between gap-1 border-b bg-sidebar px-2 sm:gap-2 " + (repository ? "sm:px-6" : "sm:px-[max(1.5rem,calc((100vw-42rem)/2+1.5rem))]")}>
          <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
            <Button asChild variant="ghost" size="icon" className="size-11">
              <a href={siteApp ? "/" : "#"} aria-label="Home" title="Home"><AnprotoMark /></a>
            </Button>
            {(socialTarget(hash) || peers) && (
              <Button variant="ghost" size="icon" className="size-11" onClick={goBack} aria-label="Back" title="Back">
                <ArrowLeft aria-hidden="true" />
              </Button>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-1 sm:gap-2">
            <div className="hidden min-w-0 items-center gap-1 sm:flex sm:gap-2">
              <label className="relative flex min-w-8 items-center">
                <Search aria-hidden="true" className="pointer-events-none absolute left-2 size-4" />
                <Input ref={searchInput} type="search" aria-label="Search Wiredove" autoComplete="off" placeholder="Search"
                  className="w-40 pl-7"
                  onChange={event => {
                    const value = event.target.value
                    location.hash = value ? '?' + encodeURI(value) : ''
                  }}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur()
                  }} />
              </label>
              <Button asChild variant="ghost" size="icon" className="size-11">
                <a href="#peers" aria-label="Peers" aria-current={peers ? 'page' : undefined} title="Peers"><Radio aria-hidden="true" /></a>
              </Button>
              {sourceHref && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button asChild variant="ghost" size="icon" className="size-11 shrink-0">
                      <a href={sourceHref} title="Source code" aria-label="Wiredove source code" aria-current={hash === sourceHref.slice(1) ? 'page' : undefined}>
                        <FolderGit2 aria-hidden="true" />
                      </a>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Source code</TooltipContent>
                </Tooltip>
              )}
              <Settings theme={theme} setTheme={setTheme} />
            </div>
            <div className="sm:hidden">
              <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
                <SheetTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-11 shrink-0" aria-label="Menu" title="Menu">
                    <Menu aria-hidden="true" />
                  </Button>
                </SheetTrigger>
                <SheetContent side="right" className="h-auto max-h-[85dvh] gap-3 overflow-y-auto rounded-bl-xl p-4">
                  <SheetHeader className="p-0">
                    <SheetTitle>Menu</SheetTitle>
                  </SheetHeader>
                  <label className="relative flex items-center">
                    <Search aria-hidden="true" className="pointer-events-none absolute left-2 size-4" />
                    <Input type="search" aria-label="Search Wiredove" autoComplete="off" placeholder="Search" defaultValue={searchQuery(hash) ?? ''}
                      className="w-full pl-7"
                      onChange={event => {
                        const value = event.target.value
                        location.hash = value ? '?' + encodeURI(value) : ''
                      }}
                      onKeyDown={event => {
                        if (event.key === 'Enter' || event.key === 'Escape') { event.currentTarget.blur(); setDrawerOpen(false) }
                      }} />
                  </label>
                  {searchQuery(hash) && <Button variant="outline" onClick={() => setDrawerOpen(false)}>
                    See results for “{searchQuery(hash)}”</Button>}
                  <div className="flex flex-col gap-1">
                    <Button asChild variant="ghost" className="justify-start" onClick={() => setDrawerOpen(false)}>
                      <a href="#"><MessagesSquare aria-hidden="true" /> Feed</a>
                    </Button>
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
                  <p className="border-t pt-3 text-sm text-muted-foreground">
                    ANProto is a decentralized social protocol. Posts are signed by their authors and checked in your browser.
                  </p>
                </SheetContent>
              </Sheet>
            </div>
            <Settings theme={theme} setTheme={setTheme} open={settingsOpen} onOpenChange={setSettingsOpen} hideTrigger />
            {identity === undefined && !identityError &&
              <span aria-hidden="true" className="h-11 w-32 shrink-0 sm:w-44" />}
            {!identity && (identity !== undefined || identityError) &&
              <ChoosePublicKey open={choosingKey} setOpen={setChoosingKey} unavailable={identityError && identity === undefined}
                onReady={setIdentity} onChoose={finishKeySetup} onRestore={joining ? finishInteractionSetup : openIdentityProfile} />}
            <Profile {...profile} />
          </div>
        </header>
        <div className="flex min-h-[calc(100svh-3rem)] w-full">
          <SidebarInset className="min-w-0">
            <section aria-label="Social feed" hidden={repository || peers} className="mx-auto w-full min-w-0 max-w-2xl p-4 pb-24 sm:p-6 sm:pb-24">
              <Feed key={String(readOnly)} siteApp={siteApp} readOnly={readOnly} waitingForIdentity={remotePreviewFeed && identity === undefined && !identityError}
                active={!repository && !peers} hash={hash} name={name} onNameChange={setName} identity={identity} onIdentityChange={setIdentity} onOwnProfileChange={setOwnProfile}
                draft={draft} setDraft={setDraft} composer={composer} profileSetup={profileSetup}
                composerOpen={composerOpen} setComposerOpen={setComposerOpen} composeTrigger={composeTrigger}
                onChooseKey={identity === undefined && !identityError ? undefined : () => setChoosingKey(true)} />
            </section>
            {peers && (
              <section className="mx-auto w-full min-w-0 max-w-2xl p-4 pb-24 sm:p-6 sm:pb-24">
                <Suspense fallback={<p role="status">Loading peers…</p>}><Peers /></Suspense>
              </section>
            )}
            {repository && (
              <section aria-label="Repository" className="mx-auto w-full min-w-0 max-w-7xl space-y-4 p-4 sm:p-6">
                <Button asChild variant="outline" size="sm"><a href="#"><MessagesSquare /> Feed</a></Button>
                <Repository hash={hash} onDiscuss={readOnly ? undefined : discussCommit} />
              </section>
            )}
          </SidebarInset>
        </div>
        {!readOnly && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button aria-label="New post" aria-haspopup="dialog"
                className={"fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 h-12 rounded-full px-4 shadow-md transition-transform sm:bottom-6 " + (fabHidden && !composerOpen ? "translate-y-24 " : "") +
                  (repository ? "sm:right-6" : "sm:right-[max(1.5rem,calc((100vw-42rem)/2+1.5rem))]")}
                onClick={event => openComposer(event.currentTarget)}><SquarePen aria-hidden="true" /> New post</Button>
            </TooltipTrigger>
            <TooltipContent side="left">New post</TooltipContent>
          </Tooltip>
        )}
      </SidebarProvider>
      <Toaster theme={theme} position="bottom-center" visibleToasts={1} duration={4000} />
    </TooltipProvider>
  )
}

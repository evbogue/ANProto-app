import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { useSidebar } from '@/hooks/use-sidebar'
import { PostNotifications } from './PostNotifications'

export function NotificationCenter({ identity, hash, threads }) {
  const [open, setOpen] = useState(false)
  const { isMobile, setOpenMobile, setOpen: setSidebarOpen } = useSidebar()
  const unread = threads.filter(thread => thread.conversation && thread.unread > 0).length

  function showMessages() {
    setOpen(false)
    if (isMobile) setOpenMobile(true)
    else setSidebarOpen(true)
  }

  useEffect(() => {
    if (hash !== 'private-messages') return
    if (isMobile) setOpenMobile(true)
    else setSidebarOpen(true)
  }, [hash, isMobile, setOpenMobile, setSidebarOpen])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon" className="relative size-8 shrink-0 sm:size-10"
          aria-label="Notifications" aria-description={unread ? `${unread} unread private conversations` : undefined}>
          <Bell aria-hidden="true" />
          {unread > 0 && <span aria-hidden="true" className="absolute top-1 right-1 size-2 rounded-full bg-primary" />}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="gap-4 p-5 sm:max-w-md">
        <DialogHeader><DialogTitle>Notifications</DialogTitle></DialogHeader>
        {unread > 0 && <Button variant="outline" onClick={showMessages}>
          {unread === 1 ? '1 unread private conversation' : `${unread} unread private conversations`}
        </Button>}
        <PostNotifications key={identity} identity={identity} />
      </DialogContent>
    </Dialog>
  )
}

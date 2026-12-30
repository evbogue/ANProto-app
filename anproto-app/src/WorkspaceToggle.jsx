import { useRef, useState } from 'react'
import { MessagesSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useSidebar } from '@/hooks/use-sidebar'

export function WorkspaceToggle({ threads = [] }) {
  const unread = threads.filter(thread => thread.conversation && !thread.archived && thread.unread > 0).length
  const unreadLabel = unread ? unread + (unread === 1 ? ' unread conversation' : ' unread conversations') : undefined
  const { isMobile, open, openMobile, toggleSidebar } = useSidebar()
  const expanded = isMobile ? openMobile : open
  // Touch taps focus the button (and opening the drawer focuses its toggle),
  // which would leave the tooltip stuck open on mobile. Keep it hover/keyboard only.
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const touch = useRef(false)
  return (
    <Tooltip open={!isMobile && tooltipOpen}
      onOpenChange={next => { if (!next || !touch.current) setTooltipOpen(next) }}>
      <TooltipTrigger asChild>
        <Button variant={expanded ? 'secondary' : 'ghost'} size={unread ? 'default' : 'icon'}
          className={unread ? 'h-8 shrink-0 gap-1 px-1.5 sm:h-10 sm:px-2' : 'size-8 shrink-0 sm:size-10'}
          aria-label="Workspaces" aria-description={unreadLabel} aria-expanded={expanded}
          onPointerDown={event => { if (event.pointerType === 'touch') { touch.current = true; setTooltipOpen(false) } }}
          onPointerLeave={() => { touch.current = false }}
          onClick={() => { setTooltipOpen(false); toggleSidebar() }}>
          <MessagesSquare aria-hidden="true" />
          {unread > 0 && <span aria-hidden="true" data-unread-conversations={unread}
            className="min-w-4 rounded-full bg-primary px-1 text-center text-xs font-semibold leading-4 text-primary-foreground tabular-nums">
            {unread > 99 ? '99+' : unread}
          </span>}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{expanded ? 'Close Workspaces' : 'Open Workspaces'}{unreadLabel && ' · ' + unreadLabel}</TooltipContent>
    </Tooltip>
  )
}

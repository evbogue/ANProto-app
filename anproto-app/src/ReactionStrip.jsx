import { useEffect, useRef, useState } from 'react'

function ReactionChip({ post, emoji, rows, active, identity, disabled, browse, onDetails, onInteract }) {
  const press = useRef(null)
  const button = useRef(null)
  const animated = useRef(null)
  function cancelHold() {
    clearTimeout(press.current?.timer)
    press.current = null
  }
  useEffect(() => cancelHold, [])
  useEffect(() => {
    const mine = rows.find(row => row.author === identity)
    if (active && mine && animated.current !== mine.id && Date.now() - mine.timestamp < 1000 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      button.current?.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.1)' }, { transform: 'scale(1)' }], 180)
    }
    animated.current = mine?.id
  }, [active, identity, rows])
  function startHold(event) {
    cancelHold()
    if (browse || event.button !== 0 || !event.isPrimary) return
    const { clientX, clientY, currentTarget } = event
    const timer = setTimeout(() => {
      if (!press.current) return
      press.current.opened = true
      onDetails(currentTarget, emoji)
    }, 480)
    press.current = { clientX, clientY, timer }
  }
  function move(event) {
    const start = press.current
    if (start && !start.opened && Math.hypot(start.clientX - event.clientX, start.clientY - event.clientY) > 10) cancelHold()
  }
  return <button ref={button} type="button" className="reaction-chip" aria-pressed={browse ? undefined : active}
    aria-label={browse ? `View who reacted with ${emoji}, ${rows.length}` : undefined}
    disabled={!browse && disabled} title={browse ? 'View reactions' : (active ? 'Remove reaction' : 'Add reaction') + ' · Hold to see who reacted'}
    onPointerDown={startHold} onPointerMove={move} onPointerCancel={cancelHold}
    onPointerLeave={() => { if (!press.current?.opened) cancelHold() }}
    onPointerUp={() => clearTimeout(press.current?.timer)}
    onContextMenu={event => {
      event.preventDefault()
      if (!press.current?.opened) onDetails(event.currentTarget, emoji)
      clearTimeout(press.current?.timer)
      press.current = { opened: true }
    }}
    onClick={event => {
      const held = press.current?.opened
      cancelHold()
      if (held && event.detail) return
      if (browse) onDetails(event.currentTarget, emoji)
      else onInteract(post, { type: 'reaction', emoji, active: !active })
    }}>
    <span>{emoji}</span>{rows.length}
  </button>
}

export function ReactionStrip({ post, activity, identity, readOnly, composeDisabled, onInteract, onDetails }) {
  const [expanded, setExpanded] = useState(false)
  const reactions = activity?.reactions || []
  if (!reactions.length) return null
  const visible = reactions.filter(([, rows], index) => index < 3 || rows.some(row => row.author === identity))
  const hidden = reactions.length - visible.length
  return <div className="reaction-strip" role="group" aria-label="Post reactions">
    {(expanded ? reactions : visible).map(([emoji, rows]) =>
      <ReactionChip key={emoji} {...{ post, emoji, rows, identity, onDetails, onInteract }}
        active={rows.some(row => row.author === identity)} disabled={composeDisabled} browse={readOnly || !identity} />)}
    {hidden > 0 && <button className="reaction-chip" type="button" aria-expanded={expanded}
      aria-label={expanded ? 'Show fewer reactions' : 'Show all reactions'}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Less' : '+' + hidden}</button>}
  </div>
}

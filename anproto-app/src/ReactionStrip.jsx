import { AuthorAvatar } from './AuthorAvatar'
import { authorName } from './messages'
import { reactionPreview } from '../../shared/client/ui/format.js'
import { useEffect, useRef, useState } from 'react'

function ReactionChip({ profiles, post, emoji, rows, active, identity, disabled, browse, onDetails, onInteract }) {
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
    if (event.button !== 0 || !event.isPrimary) return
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
  const people = rows.slice(0, 3).map(row => {
    const profile = profiles?.get(row.author)
    return { author: row.author, name: profile?.name?.value || authorName(row), image: profile?.image?.value ?? row.parsed.image }
  })
  const preview = reactionPreview(people.map(person => person.author === identity ? 'You' : person.name), rows.length)
  const count = <>
    <span className="reaction-faces" aria-hidden="true">
      {people.map(person => <AuthorAvatar key={person.author} name={person.name} image={person.image} className="reaction-face" />)}
    </span>
    {rows.length > 1 && <span className="reaction-total">{rows.length}</span>}
  </>
  const label = `View who reacted with ${emoji}, ${rows.length}. ${preview}`
  const hint = <span aria-hidden="true" className="reaction-preview">{emoji} {preview}</span>
  if (browse) return <button type="button" className="reaction-chip" aria-label={label}
    onPointerDown={startHold} onPointerMove={move} onPointerCancel={cancelHold}
    onPointerLeave={cancelHold} onPointerUp={cancelHold}
    onClick={event => onDetails(event.currentTarget, emoji)}>
    <span>{emoji}</span>{count}{hint}
  </button>
  return <div className="reaction-chip reaction-split">
    <button ref={button} type="button" className="reaction-toggle" aria-pressed={active}
      aria-label={(active ? 'Remove' : 'Add') + ' ' + emoji + ' reaction'} disabled={disabled}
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
        onInteract(post, { type: 'reaction', emoji, active: !active })
      }}>
      {emoji}
    </button>
    <button type="button" className="reaction-count" aria-label={label}
      onClick={event => onDetails(event.currentTarget, emoji)}>{count}</button>
    {hint}
  </div>
}

export function ReactionStrip({ profiles, post, activity, identity, readOnly, composeDisabled, onInteract, onDetails }) {
  const [expanded, setExpanded] = useState(false)
  const reactions = activity?.reactions || []
  if (!reactions.length) return null
  const visible = reactions.filter(([, rows], index) => index < 3 || rows.some(row => row.author === identity))
  const hidden = reactions.length - visible.length
  return <div className="reaction-strip" role="group" aria-label="Post reactions">
    {(expanded ? reactions : visible).map(([emoji, rows]) =>
      <ReactionChip key={emoji} {...{ profiles, post, emoji, rows, identity, onDetails, onInteract }}
        active={rows.some(row => row.author === identity)} disabled={composeDisabled} browse={readOnly || !identity} />)}
    {hidden > 0 && <button className="reaction-chip" type="button" aria-expanded={expanded}
      aria-label={expanded ? 'Show fewer reactions' : 'Show all reactions'}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Less' : '+' + hidden}</button>}
  </div>
}

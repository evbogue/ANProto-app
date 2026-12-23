import { useState } from 'react'

export function ReactionStrip({ post, activity, identity, readOnly, composeDisabled, onInteract }) {
  const [expanded, setExpanded] = useState(false)
  const reactions = activity?.reactions || []
  if (!reactions.length) return null
  const visible = reactions.filter(([, rows], index) => index < 3 || rows.some(row => row.author === identity))
  const hidden = reactions.length - visible.length
  return <div className="reaction-strip" role="group" aria-label="Post reactions">
    {(expanded ? reactions : visible).map(([emoji, rows]) => {
      const active = rows.some(row => row.author === identity)
      const content = <><span>{emoji}</span>{rows.length}</>
      if (readOnly || !identity) return <span key={emoji} className="reaction-chip">{content}</span>
      return <button key={emoji} type="button" className="reaction-chip" aria-pressed={active}
        disabled={composeDisabled} title={active ? 'Remove your reaction' : 'Add your reaction'}
        onClick={() => onInteract(post, { type: 'reaction', emoji, active: !active })}>{content}</button>
    })}
    {hidden > 0 && <button className="reaction-chip" type="button" aria-expanded={expanded}
      aria-label={expanded ? 'Show fewer reactions' : 'Show all reactions'}
      onClick={() => setExpanded(!expanded)}>{expanded ? 'Less' : '+' + hidden}</button>}
  </div>
}

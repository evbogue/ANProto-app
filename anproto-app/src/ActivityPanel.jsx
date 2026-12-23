import { useState } from 'react'
import { activityPanel, activityLabels } from '../../shared/client/ui/activity-panel.js'
import { human } from '../../shared/client/ui/format.js'
import { AuthorAvatar } from './AuthorAvatar'
import { authorHref, authorName, permalinkHref } from './messages'

function Filters({ label, options, selected, choose }) {
  return <div role="group" aria-label={label} className="activity-filters">
    {options.map(([key, count]) => <button type="button" key={key}
      aria-pressed={key === selected} onClick={() => choose(key)}>{key} {count}</button>)}
  </div>
}

export function ActivityPanel({ activity, replies, profiles, edits, initialEmoji, initialCategory = 'All', close }) {
  const { entries, filters, emojis } = activityPanel(activity, replies)
  const [category, setCategory] = useState(initialEmoji ? 'Reactions' : initialCategory)
  const [selected, setSelected] = useState(initialEmoji || 'All')
  const filter = filters.some(([key]) => category === key) ? category : 'All'
  const emojiFilter = emojis.some(([key]) => selected === key) ? selected : 'All'
  if (!entries.length) return <p>No activity yet.</p>
  return <div className="activity-panel">
    <Filters label="Activity type" options={filters} selected={filter}
      choose={key => { setCategory(key); setSelected('All') }} />
    {filter === 'Reactions' && <Filters label="Reaction emoji" options={emojis} selected={emojiFilter} choose={setSelected} />}
    <div className="activity-rows" key={filter + emojiFilter}>
      {entries.filter(({ kind, emoji }) => filter === 'All' || (filter === kind &&
        (filter !== 'Reactions' || emojiFilter === 'All' || emoji === emojiFilter))).map(({ kind, emoji, row }) => {
        const profile = profiles?.get(row.author)
        const name = profile?.name?.value || authorName(row)
        const message = kind === 'Replies' || kind === 'Quotes'
        return <div className="activity-row" key={kind + emoji + row.id}>
          <a href={authorHref(row.author)} onClick={close}>
            <AuthorAvatar name={name} image={profile?.image?.value ?? row.parsed.image} />
            <strong>{name}</strong>
          </a>
          <span>{emoji || activityLabels[kind]}</span>
          {row.timestamp && <time dateTime={new Date(row.timestamp).toISOString()}>{human(row.timestamp)}</time>}
          {message && <a className="activity-excerpt" href={permalinkHref(row.id)} onClick={close}>
            {(edits?.get(row.id)?.[0] || row).parsed.body || 'View message'}
          </a>}
        </div>
      })}
    </div>
  </div>
}

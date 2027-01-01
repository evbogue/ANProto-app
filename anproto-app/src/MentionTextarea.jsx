import { useId, useLayoutEffect, useMemo, useState } from 'react'
import { flushSync } from 'react-dom'
import { Textarea } from '@/components/ui/textarea'
import { AuthorAvatar } from './AuthorAvatar'
import { peopleByActivity, matchesPerson } from './people-ranking'
import { shortPublicKey } from './messages'
import { useFollows } from './hooks/use-follows'
import { insertMention, mentionQuery } from './composer-mentions'
import { isMessageHash } from '../../shared/client/protocol.js'

// Keep the existing Markdown textarea and draft persistence. Both normal and
// focused composers use the same picker; selection stores an immutable key.
export function MentionTextarea({ mentionPeople, editorRef, focused, popup, value = '', onChange, ...props }) {
  const [range, setRange] = useState(null)
  const [active, setActive] = useState(0)
  const [position, setPosition] = useState({ top: 0, maxHeight: 224 })
  const id = useId()
  const { profiles, identity, latestActivity, excluded } = mentionPeople || {}
  const { follows } = useFollows(identity)
  const people = useMemo(() => {
    if (!range || !profiles) return []
    const needle = range.query.toLowerCase()
    const rows = []
    for (const [key, profile] of profiles) {
      if (key === identity || excluded?.(key) || !isMessageHash(key)) continue
      const name = profile?.name?.value
      if (typeof name !== 'string' || !name.trim()) continue
      if (matchesPerson(needle, name, key))
        rows.push({ key, name, image: profile?.image?.value })
    }
    if (isMessageHash(range.query) && range.query !== identity && !excluded?.(range.query)
        && !rows.some(row => row.key === range.query)) rows.push({ key: range.query, name: shortPublicKey(range.query) })
    const compare = peopleByActivity(latestActivity || new Map(), follows)
    return rows.sort((a,b) => Number(b.name.toLowerCase().startsWith(needle)) - Number(a.name.toLowerCase().startsWith(needle)) || compare(a,b)).slice(0, 8)
  }, [range, profiles, identity, latestActivity, excluded, follows])
  const visible = Boolean(range && people.length && !props.hidden && !props.readOnly)
  const selected = Math.min(active, Math.max(0, people.length - 1))
  const overlay = popup || focused

  useLayoutEffect(() => {
    if (!visible || !overlay) return
    const field = editorRef.current
    if (!field) return
    const positionPicker = () => {
      // Mirror only the layout properties and text before the caret. This
      // keeps the full-size writing surface stable when results appear.
      const style = getComputedStyle(field)
      const mirror = document.createElement('div')
      Object.assign(mirror.style, {
        position: 'absolute', visibility: 'hidden', pointerEvents: 'none',
        left: '-10000px', top: '0', whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
        width: field.clientWidth + 'px', boxSizing: 'border-box',
      })
      for (const prop of ['fontFamily','fontSize','fontWeight','fontStyle','lineHeight','letterSpacing','paddingTop','paddingRight','paddingBottom','paddingLeft','textIndent','tabSize']) mirror.style[prop] = style[prop]
      mirror.textContent = field.value.slice(0, range.end)
      const marker = document.createElement('span')
      marker.textContent = '\u200b'
      mirror.append(marker)
      document.body.append(mirror)
      const caret = marker.getBoundingClientRect().bottom - mirror.getBoundingClientRect().top - field.scrollTop
      mirror.remove()
      const wrapper = field.parentElement.getBoundingClientRect()
      const rect = field.getBoundingClientRect()
      const viewportBottom = (window.visualViewport?.offsetTop || 0) + (window.visualViewport?.height || window.innerHeight)
      const bottom = Math.min(rect.bottom, viewportBottom - 12)
      const below = Math.min(Math.max(rect.top + caret + 6, rect.top + 4), bottom)
      const spaceBelow = bottom - below
      const height = Math.min(people.length * 58 + 10, 224)
      const spaceAbove = below - rect.top - 32
      const above = spaceBelow < Math.min(height, 116) && spaceAbove > spaceBelow
      const maxHeight = Math.max(48, Math.min(height, above ? spaceAbove : spaceBelow))
      setPosition({ top: (above ? below - maxHeight - 26 : below) - wrapper.top, maxHeight })
    }
    positionPicker()
    const observer = new ResizeObserver(positionPicker)
    observer.observe(field)
    field.addEventListener('scroll', positionPicker)
    window.addEventListener('resize', positionPicker)
    window.visualViewport?.addEventListener('resize', positionPicker)
    return () => {
      observer.disconnect()
      field.removeEventListener('scroll', positionPicker)
      window.removeEventListener('resize', positionPicker)
      window.visualViewport?.removeEventListener('resize', positionPicker)
    }
  }, [visible, range, people.length, editorRef, overlay])

  useLayoutEffect(() => {
    if (!visible) return
    const option = document.getElementById(id + '-' + selected)
    const list = option?.parentElement
    if (!list) return
    const row = option.getBoundingClientRect(), bounds = list.getBoundingClientRect()
    if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom
    else if (row.top < bounds.top) list.scrollTop -= bounds.top - row.top
  }, [visible, selected, id])

  function update(field) {
    if (!profiles || props.readOnly) return
    const next = mentionQuery(field.value, field.selectionStart, field.selectionEnd)
    setRange(previous => {
      if (previous?.start === next?.start && previous?.query === next?.query && previous?.end === next?.end) return previous
      return next
    })
    setActive(0)
  }

  function choose(person) {
    const field = editorRef.current
    if (!field || !range) return
    const updated = insertMention(value, range, person)
    if (updated.body.length > (props.maxLength || Infinity)) return
    flushSync(() => {
      onChange?.({ target: { value: updated.body } })
      setRange(null)
    })
    field.focus({ preventScroll: true })
    field.setSelectionRange(updated.caret, updated.caret)
  }

  return <div hidden={props.hidden} className={focused ? "relative mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col [&[hidden]]:hidden" : popup ? "relative flex min-h-0 w-full flex-1 flex-col" + (visible ? " sm:min-h-[18rem]" : "") : "relative min-h-0 w-full"}>
    <Textarea {...props} value={value} ref={editorRef} aria-autocomplete={profiles ? 'list' : undefined}
      aria-controls={visible ? id : undefined} aria-expanded={profiles ? visible : undefined}
      aria-activedescendant={visible ? id + '-' + selected : undefined}
      onChange={event => { onChange?.(event); update(event.currentTarget) }}
      onClick={event => update(event.currentTarget)}
      onBlur={() => setRange(null)}
      onKeyUp={event => { if (['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) update(event.currentTarget) }}
      onKeyDown={event => {
        if (!visible || event.nativeEvent.isComposing) return
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setRange(null) }
        else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); setActive((selected + people.length + (event.key === 'ArrowDown' ? 1 : -1)) % people.length)
        } else if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault(); choose(people[selected])
        }
      }} />
    {visible && <ul id={id} role="listbox" aria-label="Mention a person" style={overlay ? position : undefined} className={(overlay ? "absolute left-1 right-1 z-20 " : "mt-1 max-h-56 ") + "min-h-0 overflow-y-auto overscroll-contain rounded-lg border bg-popover p-1 text-popover-foreground shadow-lg"}>
      {people.map((person, index) => <li id={id + '-' + index} role="option" aria-selected={index === selected} key={person.key}
        className={'flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 text-left ' + (index === selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent')}
        onPointerDown={event => event.preventDefault()} onClick={() => choose(person)}>
        <AuthorAvatar name={person.name} image={person.image} />
        <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{person.name}</span><span className="block truncate text-xs text-muted-foreground">{shortPublicKey(person.key)}</span></span>
      </li>)}
    </ul>}
  </div>
}

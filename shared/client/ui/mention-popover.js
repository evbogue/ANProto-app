// Shared, single on-demand preview for the signed-out site and React app.
// Real links remain usable with JavaScript disabled or a modified click.
export function bindMentionPopover(render, doc = document) {
  const win = doc.defaultView
  const abort = new AbortController()
  const opts = { signal: abort.signal }
  const card = doc.createElement('div')
  card.className = 'mention-profile-popover'
  card.id = 'mention-profile-preview'
  card.setAttribute('popover', 'manual')
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', 'Profile preview')
  card.hidden = true
  let anchor, pinned = false, timer, openTimer
  const resize = new ResizeObserver(position)
  const linkAt = target => target?.closest?.('a[data-mention-key]')
  function position() {
    if (!anchor) return
    if (!anchor.isConnected) { close(); return }
    const r = anchor.getBoundingClientRect()
    const view = win.visualViewport
    const x = view?.offsetLeft || 0, y = view?.offsetTop || 0
    const width = view?.width || win.innerWidth, height = view?.height || win.innerHeight
    if (r.bottom < y || r.top > y + height) { close(); return }
    card.style.maxWidth = Math.max(0, width - 24) + 'px'
    card.style.maxHeight = Math.max(0, height - 24) + 'px'
    const w = card.offsetWidth, h = card.offsetHeight
    const top = r.bottom + h + 8 <= y + height - 12 ? r.bottom + 8 : r.top - h - 8
    card.style.left = Math.max(x + 12, Math.min(r.left, x + width - w - 12)) + 'px'
    card.style.top = Math.max(y + 12, Math.min(top, y + height - h - 12)) + 'px'
  }
  function close(restoreFocus = false) {
    clearTimeout(timer); clearTimeout(openTimer)
    if (!anchor) return
    const prior = anchor
    anchor = null; pinned = false
    prior.setAttribute('aria-expanded', 'false')
    prior.removeAttribute('aria-controls')
    resize.disconnect()
    if (typeof card.hidePopover === 'function' && card.matches(':popover-open')) card.hidePopover()
    card.hidden = true
    render(null, card)
    if (restoreFocus && prior.isConnected) prior.focus({ preventScroll: true })
  }
  function open(link, keep = false, focus = false) {
    clearTimeout(timer); clearTimeout(openTimer)
    if (!link.isConnected) return
    if (anchor !== link) {
      close()
      anchor = link
      // Keep content inside a modal's focus scope when previewing a draft.
      ;(link.closest('[role="dialog"], dialog') || doc.body).append(card)
      link.setAttribute('aria-expanded', 'true')
      link.setAttribute('aria-controls', card.id)
      card.hidden = false
      if (typeof card.showPopover === 'function') card.showPopover()
      render(link, card)
      resize.observe(card)
      resize.observe(link)
      position()
    }
    pinned ||= keep
    if (focus) {
      // React portals mount on the next render, so focus the dialog first.
      card.tabIndex = -1
      card.focus({ preventScroll: true })
    }
  }
  function scheduleClose() {
    clearTimeout(timer)
    if (!pinned) timer = setTimeout(() => {
      if (!card.contains(doc.activeElement)) close()
    }, 180)
  }
  doc.addEventListener('pointerover', event => {
    if (event.pointerType !== 'mouse') return
    if (card.contains(event.target)) { clearTimeout(timer); return }
    const link = linkAt(event.target)
    if (!link || link === linkAt(event.relatedTarget) || pinned) return
    clearTimeout(openTimer); clearTimeout(timer)
    openTimer = setTimeout(() => open(link), 220)
  }, opts)
  doc.addEventListener('pointerout', event => {
    if (event.pointerType !== 'mouse') return
    const link = linkAt(event.target)
    if (link && link !== linkAt(event.relatedTarget)) {
      clearTimeout(openTimer)
      if (link === anchor && !card.contains(event.relatedTarget)) scheduleClose()
    } else if (card.contains(event.target) && !card.contains(event.relatedTarget) && linkAt(event.relatedTarget) !== anchor) scheduleClose()
  }, opts)
  doc.addEventListener('click', event => {
    const link = linkAt(event.target)
    if (link && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault()
      if (anchor === link && pinned) close(event.detail === 0)
      else open(link, true, event.detail === 0)
    } else if (anchor && !card.contains(event.target)) close()
  }, opts)
  doc.addEventListener('pointerdown', event => {
    if (anchor && !card.contains(event.target) && !linkAt(event.target)) close()
  }, opts)
  doc.addEventListener('keydown', event => {
    if (event.key === 'Escape' && anchor) {
      event.preventDefault(); event.stopPropagation(); close(pinned)
    }
  }, { ...opts, capture: true })
  doc.addEventListener('focusout', event => {
    if (anchor && pinned && card.contains(event.target) && event.relatedTarget && !card.contains(event.relatedTarget) && event.relatedTarget !== anchor) close()
  }, opts)
  win.addEventListener('resize', position, opts)
  win.visualViewport?.addEventListener('resize', position, opts)
  win.visualViewport?.addEventListener('scroll', position, opts)
  doc.addEventListener('scroll', event => {
    if (anchor && !card.contains(event.target)) position()
  }, { ...opts, capture: true })
  win.addEventListener('hashchange', () => close(), opts)
  return () => { close(); abort.abort(); card.remove() }
}

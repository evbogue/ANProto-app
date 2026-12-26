// Progressive enhancement for static share pages: copy buttons, theme
// toggle, and search into the app. Pages stay usable without JavaScript.
function applyTheme(theme) {
  document.documentElement.classList.toggle('monokai', theme === 'monokai')
  document.documentElement.style.colorScheme = theme === 'monokai' ? 'dark' : theme
}

try {
  const theme = localStorage.getItem('wiredove-shadcn:theme')
  if (['light', 'dark', 'monokai'].includes(theme)) applyTheme(theme)
} catch { /* Keep the system preference when storage is unavailable. */ }

export function enhanceShareCopyButtons(root) {
  for (const button of root.querySelectorAll('[data-copy]')) {
    button.addEventListener('click', async () => {
      const label = button.dataset.copyLabel || 'Copy'
      const original = button.innerHTML
      try {
        await navigator.clipboard.writeText(button.dataset.copy)
        button.textContent = 'Copied'
      } catch {
        window.prompt(label, button.dataset.copy)
        return
      }
      setTimeout(() => { button.innerHTML = original }, 2000)
    })
  }
}

enhanceShareCopyButtons(document)

for (const button of document.querySelectorAll('[data-theme-toggle]')) {
  button.addEventListener('click', () => {
    const current = document.documentElement.style.colorScheme
      || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    const next = document.documentElement.classList.contains('monokai') ? 'light'
      : current === 'dark' ? 'monokai' : 'dark'
    applyTheme(next)
    try { localStorage.setItem('wiredove-shadcn:theme', next) } catch { /* Session-only theme. */ }
  })
}

for (const form of document.querySelectorAll('[data-search-form]')) {
  form.addEventListener('submit', event => {
    event.preventDefault()
    const query = new FormData(form).get('q')?.toString().trim()
    if (query) location.href = (form.dataset.appRoot || '/') + '#?' + encodeURIComponent(query)
  })
}

// Delegate so older cards appended by profile pagination work too.
document.documentElement.classList.add('activity-enabled')
function filterActivity(menu, kind, emoji = 'All') {
  const [types, reactions] = menu.querySelectorAll('.activity-filters')
  if (!types) return
  types.hidden = false
  reactions.hidden = kind !== 'Reactions'
  for (const [group, selected] of [[types, kind], [reactions, emoji]]) {
    for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset.filter === selected))
  }
  for (const row of menu.querySelectorAll('.activity-row')) {
    row.hidden = (kind !== 'All' && row.dataset.kind !== kind) || (emoji !== 'All' && row.dataset.emoji !== emoji)
  }
  menu.querySelector('.activity-rows').scrollTop = 0
}

function openActivity(trigger) {
  const menu = trigger.closest('article').querySelector('.card-menu.reactions')
  const emoji = trigger.dataset.activityEmoji
  trigger.closest('details').open = false
  filterActivity(menu, emoji ? 'Reactions' : 'All', emoji)
  menu.open = true
  menu.querySelector('strong').focus()
}

// Tap-to-play YouTube facade: nothing loads from Google until tapped.
// Delegated so cards appended by profile pagination work too.
document.addEventListener('click', event => {
  const facade = event.target.closest('[data-youtube-embed]')
  if (!facade) return
  const frame = document.createElement('iframe')
  frame.className = 'youtube-embed-frame' + (facade.classList.contains('youtube-embed-shorts') ? ' youtube-embed-shorts' : '')
  frame.src = facade.dataset.youtubeEmbed
  frame.title = 'YouTube video player'
  frame.loading = 'lazy'
  frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share'
  frame.allowFullscreen = true
  // Page sends Referrer-Policy: no-referrer (YouTube Error 153); this sends
  // only the site origin, never the post path.
  frame.referrerPolicy = 'strict-origin-when-cross-origin'
  facade.replaceWith(frame)
})

document.addEventListener('click', event => {
  for (const open of document.querySelectorAll('.card-menu.reactions[open]')) {
    if (!open.contains(event.target)) open.open = false
  }
  const trigger = event.target.closest('[data-activity-emoji], [data-open-activity]')
  if (trigger) {
    event.preventDefault()
    openActivity(trigger)
    return
  }
  const menu = event.target.closest('.card-menu.reactions')
  if (!menu) return
  const button = event.target.closest('[data-filter]')
  if (button) {
    const group = button.closest('.activity-filters')
    if (group === menu.querySelector('.activity-filters')) filterActivity(menu, button.dataset.filter)
    else filterActivity(menu, 'Reactions', button.dataset.filter)
  } else if (event.target.closest('summary')) filterActivity(menu, 'All')
})

let hold
function cancelHold() {
  clearTimeout(hold?.timer)
  hold = null
}
document.addEventListener('pointerdown', event => {
  cancelHold()
  const chip = event.target.closest('[data-activity-emoji]')
  if (!chip || event.button !== 0 || !event.isPrimary) return
  hold = { x: event.clientX, y: event.clientY, timer: setTimeout(() => {
    if (chip.isConnected) openActivity(chip)
    cancelHold()
  }, 480) }
})
document.addEventListener('pointermove', event => {
  if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 10) cancelHold()
})
for (const type of ['pointerup', 'pointercancel', 'scroll']) document.addEventListener(type, cancelHold, true)

document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  const menu = event.target.closest('.card-menu.reactions[open]')
  if (menu) {
    menu.open = false
    menu.querySelector('summary').focus()
  }
})

// Use one native modal just as the app uses one Radix dialog. Generate only
// the selected QR, in the browser, instead of rendering every feed card's QR.
const shareDialog = document.querySelector('[data-share-dialog]')
if (shareDialog) {
  const title = shareDialog.querySelector('h2')
  const fields = shareDialog.querySelector('.share-dialog-fields')
  const input = fields.querySelector('input')
  const codePanel = shareDialog.querySelector('[data-share-code]')
  const status = shareDialog.querySelector('[role=status]')
  const close = shareDialog.querySelector('.share-dialog-close')
  let opener, sequence = 0
  const setStatus = (message, visible = false) => {
    status.textContent = message
    status.classList.toggle('sr-only', !visible)
  }
  async function showQR() {
    const current = ++sequence
    fields.hidden = true
    title.textContent = opener.dataset.shareKind === 'profile' ? 'Profile QR code' : 'Post QR code'
    title.classList.add('sr-only')
    shareDialog.classList.add('share-dialog-qr')
    codePanel.hidden = false
    codePanel.replaceChildren()
    setStatus('Preparing QR code…', true)
    close.focus()
    try {
      const [{ default: qrcode }, { qrGeometry }] = await Promise.all([
        import('/vendor/qrcode-generator/qrcode.mjs'), import('./share-qr-geometry.js'),
      ])
      if (current !== sequence || !shareDialog.open) return
      const { size, path } = qrGeometry(qrcode, input.value)
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
      const shape = (tag, attributes) => {
        const node = document.createElementNS(svg.namespaceURI, tag)
        for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
        svg.append(node)
      }
      svg.setAttribute('role', 'img')
      svg.setAttribute('aria-label', 'QR code for the share link')
      svg.setAttribute('viewBox', `0 0 ${size} ${size}`)
      svg.setAttribute('shape-rendering', 'crispEdges')
      svg.classList.add('share-qr-code')
      shape('rect', { width: size, height: size, class: 'share-qr-bg' })
      shape('path', { d: path, class: 'share-qr-fg' })
      codePanel.append(svg)
      setStatus('')
    } catch {
      if (current !== sequence || !shareDialog.open) return
      setStatus('Couldn’t create a QR code. Use Share to copy the link.', true)
    }
  }
  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-share-url]')
    if (!trigger) return
    opener = trigger
    sequence++
    input.value = trigger.dataset.shareUrl
    title.textContent = trigger.dataset.shareKind === 'profile' ? 'Share profile' : 'Share message'
    title.classList.remove('sr-only')
    shareDialog.classList.remove('share-dialog-qr')
    fields.hidden = false
    codePanel.hidden = true
    codePanel.replaceChildren()
    setStatus('')
    shareDialog.showModal()
    if (trigger.hasAttribute('data-share-qr')) void showQR()
    else { input.focus(); input.select() }
  })
  input.addEventListener('focus', () => input.select())
  fields.querySelector('[data-share-copy]').addEventListener('click', async () => {
    const current = sequence
    try {
      await navigator.clipboard.writeText(input.value)
      if (current === sequence && shareDialog.open) setStatus('Link copied.', true)
    } catch {
      if (current !== sequence || !shareDialog.open) return
      input.focus(); input.select()
      setStatus('Select the link to copy it manually.', true)
    }
  })
  fields.querySelector('[data-share-show-qr]').addEventListener('click', showQR)
  close.addEventListener('click', () => shareDialog.close())
  shareDialog.addEventListener('click', event => {
    if (event.target !== shareDialog) return
    const rect = shareDialog.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) shareDialog.close()
  })
  shareDialog.addEventListener('close', () => {
    sequence++
    if (opener?.isConnected) opener.focus({ preventScroll: true })
  })
}

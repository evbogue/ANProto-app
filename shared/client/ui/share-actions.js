// Progressive enhancement for static share pages: copy buttons, theme
// toggle, and search into the app. Pages stay usable without JavaScript.
try {
  const theme = localStorage.getItem('wiredove-shadcn:theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.style.colorScheme = theme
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
    const next = current === 'dark' ? 'light' : 'dark'
    document.documentElement.style.colorScheme = next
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

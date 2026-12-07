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

export function trackVisualViewport() {
  const viewport = window.visualViewport
  if (!viewport) return

  const style = document.documentElement.style
  function update() {
    style.setProperty('--preview-viewport-top', `${viewport.offsetTop}px`)
    style.setProperty('--preview-viewport-height', `${viewport.height}px`)
    style.setProperty('--preview-viewport-center-x', `${viewport.offsetLeft + viewport.width / 2}px`)
    // Space an on-screen keyboard covers. Pinch zoom also shrinks the visible
    // area, but nothing is covering the page then.
    const covered = Math.abs(viewport.scale - 1) < 0.01 ? window.innerHeight - viewport.height - viewport.offsetTop : 0
    style.setProperty('--preview-keyboard-inset', `${Math.max(0, covered)}px`)
    style.setProperty('--preview-viewport-width', `${viewport.width}px`)
  }

  update()
  viewport.addEventListener('resize', update, { passive: true })
  viewport.addEventListener('scroll', update, { passive: true })
  // With interactive-widget=resizes-content the layout viewport also
  // resizes for the keyboard; listen there too, and refresh on focus so
  // a dialog opened into an already-open keyboard gets current values.
  window.addEventListener('resize', update, { passive: true })
  window.addEventListener('focusin', update, { passive: true })
}

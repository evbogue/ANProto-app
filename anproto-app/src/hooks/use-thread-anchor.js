import { useEffect, useRef } from 'react'

export function useThreadAnchor(selectedId) {
  const selected = useRef(null)

  useEffect(() => {
    const post = selected.current
    if (!selectedId || !post) return

    // The hash can resolve before the rest of the thread. Keep the selected
    // row under the header as earlier cards and media take up space.
    const reveal = () => post.scrollIntoView({ block: 'start', behavior: 'instant' })
    const observer = new ResizeObserver(reveal)
    // History restoration runs during hash navigation. Take over afterwards.
    const frame = requestAnimationFrame(() => {
      post.focus({ preventScroll: true })
      reveal()
      observer.observe(post.parentElement)
      observer.observe(post.parentElement.parentElement)
    })

    // Once the reader interacts, let normal scrolling take over. Don't
    // refocus or snap them back when a new post comes in.
    const stop = () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('wheel', stop, true)
      window.removeEventListener('touchmove', stop, true)
      window.removeEventListener('pointerdown', stop, true)
      window.removeEventListener('keydown', stop, true)
    }
    const passive = { passive: true, capture: true }
    window.addEventListener('wheel', stop, passive)
    window.addEventListener('touchmove', stop, passive)
    window.addEventListener('pointerdown', stop, passive)
    window.addEventListener('keydown', stop, true)
    return stop
  }, [selectedId])

  return selected
}

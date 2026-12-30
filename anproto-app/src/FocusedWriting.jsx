import { useRef, useState } from 'react'
import { Maximize2, Minimize2 } from 'lucide-react'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { ComposerAction } from './ComposerAction'

export function FocusedWriting({ field, disabled, ...textProps }) {
  const [open, setOpen] = useState(false)
  const editor = useRef(null)
  const selection = useRef(null)

  function copySelection(from, to) {
    if (from && to) to.setSelectionRange(from.selectionStart, from.selectionEnd, from.selectionDirection)
  }

  function changeOpen(nextOpen) {
    const field = editor.current
    if (!nextOpen && field) {
      selection.current = [field.selectionStart, field.selectionEnd, field.selectionDirection]
    }
    setOpen(nextOpen)
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <ComposerAction label="Open distraction-free writing" icon={Maximize2} disabled={disabled} onClick={() => setOpen(true)} />
      <DialogContent data-focused-writing showCloseButton={false} aria-describedby={undefined}
        onOpenAutoFocus={event => {
          event.preventDefault()
          editor.current?.focus({ preventScroll: true })
          copySelection(field.current, editor.current)
        }}
        onCloseAutoFocus={event => {
          event.preventDefault()
          const inline = field.current
          if (!inline?.isConnected) return
          inline.focus({ preventScroll: true })
          if (selection.current) inline.setSelectionRange(...selection.current)
        }}>
        <header className="mx-auto flex w-full max-w-3xl items-center justify-between gap-3">
          <DialogTitle>Distraction-free writing</DialogTitle>
          <DialogClose asChild>
            <ComposerAction label="Return to composer" icon={Minimize2} />
          </DialogClose>
        </header>
        <Textarea {...textProps} ref={editor}
          className="mx-auto h-full min-h-0 w-full max-w-3xl resize-none rounded-none border-0 bg-transparent px-0 py-2 text-base leading-relaxed shadow-none focus-visible:ring-0 dark:bg-transparent md:text-lg" />
      </DialogContent>
    </Dialog>
  )
}

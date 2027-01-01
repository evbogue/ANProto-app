import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { PostBody } from './PostBody'
import { Eye, Maximize2, Minimize2, Pencil } from 'lucide-react'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Textarea } from '@/components/ui/textarea'
import { MentionTextarea } from './MentionTextarea'
import { ComposerAction } from './ComposerAction'
import { MediaAttachments, MediaPicker } from './MediaAttachments'

export function FocusedWriting({ field, disabled, preview, action, committing, media, onOpenChange, onExitPreview, mentionPeople, ...textProps }) {
  const { pickerDisabled, positionAtCursor, ...attachmentProps } = media || {}
  const [open, setOpen] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const mediaInput = useRef(null)
  const editor = useRef(null)
  const selection = useRef(null)

  function copySelection(from, to) {
    if (from && to) to.setSelectionRange(from.selectionStart, from.selectionEnd, from.selectionDirection)
  }

  function changeOpen(nextOpen) {
    if (!nextOpen && committing) return
    const field = editor.current
    if (!nextOpen && field) {
      selection.current = [field.selectionStart, field.selectionEnd, field.selectionDirection]
    }
    if (!nextOpen) onExitPreview?.()
    onOpenChange?.(nextOpen)
    setOpen(nextOpen)
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <ComposerAction label="Open distraction-free writing" icon={Maximize2} disabled={disabled} onClick={() => {
        setPreviewing(false)
        changeOpen(true)
      }} />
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
        <header className="mx-auto flex w-full max-w-3xl justify-end gap-2">
          <DialogTitle className="sr-only">Distraction-free writing</DialogTitle>
          {media && <MediaPicker input={mediaInput} disabled={media.disabled || pickerDisabled} />}
          <ComposerAction label={previewing ? 'Back to editing' : 'Preview'} icon={previewing ? Pencil : Eye}
            disabled={committing} onClick={() => {
              if (previewing) {
                flushSync(() => {
                  onExitPreview?.()
                  setPreviewing(false)
                })
                editor.current?.focus({ preventScroll: true })
              } else {
                setPreviewing(true)
              }
            }} />
          {previewing && action && <ComposerAction label={action.label} icon={action.icon} variant="default"
            disabled={committing || action.disabled} onClick={async () => {
              const close = () => changeOpen(false)
              if (await action.run(close)) close()
            }} />}
          <DialogClose asChild>
            <ComposerAction label="Return to composer" icon={Minimize2} disabled={committing} />
          </DialogClose>
        </header>
        <div className="flex min-h-0 flex-col">
          {previewing && <section aria-label="Draft preview" tabIndex={0}
            className="mx-auto min-h-0 w-full max-w-3xl flex-1 space-y-3 overflow-y-auto py-2 text-base leading-relaxed md:text-lg">
            {preview || (textProps.value?.trim()
              ? <PostBody body={textProps.value.trim()} quiet />
              : <p className="text-muted-foreground">Nothing to preview yet.</p>)}
          </section>}
          {mentionPeople ? <MentionTextarea {...textProps} editorRef={editor} mentionPeople={mentionPeople} focused hidden={previewing}
            className="mx-auto min-h-0 w-full max-w-3xl flex-1 resize-none rounded-none border-0 bg-transparent px-0 py-2 text-base leading-relaxed shadow-none focus-visible:ring-0 dark:bg-transparent md:text-lg [&[hidden]]:hidden" />
            : <Textarea {...textProps} ref={editor} hidden={previewing}
            className="mx-auto min-h-0 w-full max-w-3xl flex-1 resize-none rounded-none border-0 bg-transparent px-0 py-2 text-base leading-relaxed shadow-none focus-visible:ring-0 dark:bg-transparent md:text-lg [&[hidden]]:hidden" />}
          {media && <div className="mx-auto max-h-[35%] w-full max-w-3xl shrink-0 overflow-y-auto has-[ul,p]:border-t has-[ul,p]:pt-2">
            <MediaAttachments {...attachmentProps} input={mediaInput} editor={positionAtCursor ? editor : undefined} showList={!previewing} />
          </div>}
        </div>
      </DialogContent>
    </Dialog>
  )
}

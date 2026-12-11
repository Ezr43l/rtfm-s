import { X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'

export function CredentialModal({ title, children, onClose, busy = false }: {
  title: string
  children: ReactNode
  onClose: () => void
  busy?: boolean
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const heading = useId()
  useLayoutEffect(() => {
    const element = modal.current
    element?.showModal()
    return () => { if (element?.open) element.close() }
  }, [])

  return <dialog ref={modal} className="modal credential-modal" aria-labelledby={heading} onCancel={event => {
    event.preventDefault()
    if (!busy) onClose()
  }}>
    <header className="modal-header">
      <h2 id={heading}>{title}</h2>
      <button className="icon-button" autoFocus aria-label="Cerrar" onClick={onClose} disabled={busy}><X size={19} /></button>
    </header>
    {children}
  </dialog>
}

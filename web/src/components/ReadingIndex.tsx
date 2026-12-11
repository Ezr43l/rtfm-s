import { ChevronDown, List, ListOrdered } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

const compactReader = '(max-width: 820px)'

export function ReadingIndex({ label, manual, children }: { label: string; manual?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(() => !window.matchMedia(compactReader).matches)
  useEffect(() => {
    const media = window.matchMedia(compactReader)
    const update = () => setOpen(!media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  const Icon = manual ? ListOrdered : List
  return <details className={`reading-index ${manual ? 'manual-index' : 'reader-index'}`}
    open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><Icon size={17} aria-hidden="true" />{label}<ChevronDown size={16} aria-hidden="true" /></summary>
    <nav aria-label={manual ? label : 'Secciones del documento'}>{children}</nav>
  </details>
}

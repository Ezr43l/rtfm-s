import { ArrowUpRight, Library, Pencil, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/Feedback'
import { LibraryDialog } from '../components/LibraryDialog'
import { useAuth } from '../context/AuthContext'
import { api } from '../lib/api'
import { canOperate } from '../lib/permissions'
import type { Library as LibraryType } from '../types'

export function LibrariesPage() {
  const { session } = useAuth()
  const canCreate = canOperate(session?.role)
  const [libraries, setLibraries] = useState<LibraryType[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [dialog, setDialog] = useState<LibraryType | 'create' | null>(null)
  const refresh = () => setAttempt(value => value + 1)

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    api<{ items: LibraryType[] }>('/libraries', { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setLibraries(result.items)
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message) })
    return () => controller.abort()
  }, [attempt])

  const create = canCreate && <button className="button primary" onClick={() => setDialog('create')}><Plus size={18} /> Nueva biblioteca</button>
  return <>
    <PageHeader title="Bibliotecas" actions={create} />
    {error ? <ErrorState message={error} retry={refresh} /> : !libraries ? <LoadingState /> : libraries.length ? <ul className="library-list">
      {libraries.map(library => <li key={library.id}>
        <Link className="library-list-link" to={`/libraries/${library.id}`}>
          <Library size={19} aria-hidden="true" />
          <span><strong>{library.name}</strong>{library.description && <small>{library.description}</small>}</span>
          {library.counts && <span className="library-list-counts">
            {library.counts.categories} {library.counts.categories === 1 ? 'carpeta' : 'carpetas'} · {library.counts.documents} {library.counts.documents === 1 ? 'documento' : 'documentos'}
          </span>}
          <ArrowUpRight size={17} aria-hidden="true" />
        </Link>
        {canOperate(library.effective_role) && <button className="icon-button" onClick={() => setDialog(library)}
          title="Editar biblioteca" aria-label={`Editar biblioteca ${library.name}`}><Pencil size={17} /></button>}
      </li>)}
    </ul> : <EmptyState icon={<Library size={32} />} title={canCreate ? 'Crea tu primera biblioteca' : 'No hay bibliotecas disponibles'}
      description="Organiza documentos en las carpetas y subcarpetas que necesites." />}
    {dialog && (dialog === 'create' ? canCreate : canOperate(dialog.effective_role)) && <LibraryDialog library={dialog === 'create' ? undefined : dialog}
      onClose={() => setDialog(null)} onSaved={() => { setDialog(null); refresh() }} />}
  </>
}

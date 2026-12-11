import { ArrowUpRight, BookOpen, FileText } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/Feedback'
import { useAuth } from '../context/AuthContext'
import { listManuals, manualUrl, readManualProgress } from '../lib/manuals'
import type { DocumentMeta } from '../types'

export function ManualsPage() {
  const { session } = useAuth()
  const [documents, setDocuments] = useState<DocumentMeta[]>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    listManuals(controller.signal).then(result => {
      if (!controller.signal.aborted) setDocuments(result)
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message) })
    return () => controller.abort()
  }, [attempt])

  return <>
    <PageHeader title="Manuales" description="Abre un procedimiento y sigue sus comprobaciones página a página." />
    {error ? <ErrorState message={error} retry={() => setAttempt(value => value + 1)} /> :
      !documents ? <LoadingState label="Consultando manuales…" /> :
      documents.length === 0 ? <EmptyState icon={<BookOpen size={34} />} title="Todavía no hay manuales"
        description="Desde el editor puedes activar la lectura paso a paso. Usa encabezados de nivel 2 o una lista numerada para separar los pasos."
        action={<Link className="button secondary" to="/libraries">Abrir bibliotecas</Link>} /> :
      <ul className="manual-catalog">
        {documents.map(document => {
          const progress = readManualProgress(session?.user_id, document)
          return <li key={document.id}>
            <Link className="manual-catalog-link" to={manualUrl(document.id)}><BookOpen size={19} />
              <span><strong>{document.title}</strong>{document.summary && <small>{document.summary}</small>}
                {progress && <small className="manual-catalog-progress">{progress.completed ? 'Completado en este navegador' :
                  `Página ${progress.page + 1} · ${progress.checked.length} pasos comprobados`}</small>}
              </span><ArrowUpRight size={17} />
            </Link>
            <Link className="icon-button" aria-label={`Leer documento ${document.title}`} title="Leer documento" to={`/documents/${document.id}`}><FileText size={17} /></Link>
          </li>
        })}
      </ul>}
  </>
}

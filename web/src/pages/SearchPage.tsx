import { FileSearch } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { DocumentTable } from '../components/DocumentTable'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/Feedback'
import { api } from '../lib/api'
import type { DocumentMeta } from '../types'

export function SearchPage() {
  const [params] = useSearchParams()
  const query = params.get('q') || ''
  const [documents, setDocuments] = useState<DocumentMeta[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setError('')
    if (!query) { setDocuments([]); setLoading(false); return }
    const controller = new AbortController()
    setLoading(true)
    api<{ items: DocumentMeta[] }>(`/documents?status=active&query=${encodeURIComponent(query)}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setDocuments(result.items) })
      .catch(caught => { if (!controller.signal.aborted) setError(caught.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [query, attempt])
  return <><PageHeader title="Buscar documentación" description="Localiza documentación vigente por título, resumen o etiqueta." />
    {error ? <ErrorState message={error} retry={() => setAttempt(value => value + 1)} /> : loading ? <LoadingState label="Buscando…" /> : query && documents.length ? <><p className="result-count">{documents.length} resultados para <strong>«{query}»</strong></p><DocumentTable documents={documents} /></> : <EmptyState icon={<FileSearch size={38} />} title={query ? 'No hay coincidencias' : 'Busca en toda la base documental'} description={query ? 'Prueba con un término más general o con una etiqueta.' : 'Escribe un término en el buscador superior.'} />}
  </>
}

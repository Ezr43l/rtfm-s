import { Hash, Tags } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { EmptyState, ErrorState, LoadingState, PageHeader } from '../components/Feedback'
import { api } from '../lib/api'

interface Tag { name: string; count: number }

export function TagsPage() {
  const [tags, setTags] = useState<Tag[]>()
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    api<{ items: Tag[] }>('/documents/meta/tags/all', { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setTags(result.items)
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message) })
    return () => controller.abort()
  }, [attempt])
  const visible = tags?.filter(tag => tag.name.toLocaleLowerCase('es').includes(query.trim().toLocaleLowerCase('es')))
  return <>
    <PageHeader title="Etiquetas" />
    {error ? <ErrorState message={error} retry={() => setAttempt(value => value + 1)} /> : !visible ? <LoadingState /> : tags?.length ? <>
      <label className="field tag-filter"><span>Filtrar etiquetas</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      {visible.length ? <ul className="tag-index">{visible.map(tag => <li key={tag.name}>
        <Link to={`/search?q=${encodeURIComponent(tag.name)}`}><Hash size={16} /><strong>{tag.name}</strong><small>{tag.count} {tag.count === 1 ? 'documento' : 'documentos'}</small></Link>
      </li>)}</ul> : <p className="muted" role="status">No hay etiquetas que coincidan.</p>}
    </> : <EmptyState icon={<Tags size={32} />} title="Todavía no hay etiquetas" description="Puedes añadir etiquetas al editar cualquier documento." />}
  </>
}

import { BookOpen, FileText } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FavoriteButton } from './FavoriteButton'
import { formatDate } from '../lib/api'
import { isManual } from '../lib/manuals'
import type { DocumentMeta } from '../types'

const labels = { active: 'Activo', archived: 'Archivado', deleted: 'En papelera' }

export function DocumentTable({ documents, action }: { documents: DocumentMeta[]; action?: (document: DocumentMeta) => React.ReactNode }) {
  return <ul className="document-list">{documents.map(document => {
    const Icon = isManual(document.tags) ? BookOpen : FileText
    return <li className="document-list-item" key={document.id}>
      <Link className="document-list-link" to={`/documents/${document.id}`}>
        <Icon size={18} aria-hidden="true" />
        <span><strong>{document.title}</strong>{document.summary && <small>{document.summary}</small>}</span>
      </Link>
      <time dateTime={document.updated_at}>{formatDate(document.updated_at, false)}</time>
      {document.status !== 'active' && <span className={`status-badge ${document.status}`}>{labels[document.status]}</span>}
      <div className="document-list-actions"><FavoriteButton document={document} />{action?.(document)}</div>
    </li>
  })}</ul>
}

import { Copy } from 'lucide-react'
import { Children, isValidElement, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { isMaterialPath, type documentStructure } from '../lib/documentStructure'
import { copyText } from '../lib/clipboard'
import { MermaidDiagram } from './MermaidDiagram'
import { DocumentMaterialLink } from './credentials/DocumentMaterialLink'

function MarkdownPre({ children, onExpandDiagram, copyCode, ...props }: ComponentProps<'pre'> & {
  onExpandDiagram?: (definition: string) => void; copyCode?: boolean
}) {
  const [notice, setNotice] = useState('')
  const child = Children.toArray(children)[0]
  if (isValidElement<{ className?: string; children?: ReactNode }>(child) && child.props.className?.split(' ').includes('language-mermaid')) {
    const definition = String(child.props.children || '').replace(/\n$/, '')
    return <MermaidDiagram definition={definition} title="Diagrama Mermaid"
      onExpand={onExpandDiagram ? () => onExpandDiagram(definition) : undefined} />
  }
  if (copyCode && isValidElement<{ children?: ReactNode }>(child) && typeof child.props.children === 'string') {
    const text = child.props.children
    return <div className="manual-code">
      <pre {...props}>{children}</pre>
      <button type="button" className="button secondary small" onClick={() => {
        void copyText(text).then(() => setNotice('Copiado.')).catch(() => setNotice('No se pudo copiar.'))
      }}><Copy size={15} /> Copiar</button>
      {notice && <span role="status">{notice}</span>}
    </div>
  }
  return <pre {...props}>{children}</pre>
}

type MarkdownLinkProps = ComponentProps<'a'> & { node?: unknown }

function MarkdownLink({ node: _node, href, children, ...props }: MarkdownLinkProps) {
  const external = Boolean(href && /^(https?:)?\/\//i.test(href))
  return <a href={href} {...props} {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{children}</a>
}

function MarkdownMaterialLink(props: MarkdownLinkProps) {
  const anchor = <MarkdownLink {...props} />
  return props.href && isMaterialPath(props.href)
    ? <DocumentMaterialLink key={props.href} path={props.href}>{anchor}</DocumentMaterialLink>
    : anchor
}

type ReaderStructure = Pick<ReturnType<typeof documentStructure>, 'sections' | 'titleLine'>

export function MarkdownRenderer({ content, className = 'markdown-body', interactiveMaterial = false, structure, onExpandDiagram, copyCode }: {
  content: string; className?: string; interactiveMaterial?: boolean
  structure?: ReaderStructure; onExpandDiagram?: (definition: string) => void; copyCode?: boolean
}) {
  const components = useMemo<Components>(() => {
    const headings = new Map(structure?.sections.map(section => [section.line, section.id]))
    const heading = (Heading: 'h1' | 'h2' | 'h3') => ({ node, ...props }: ComponentProps<'h2'> & { node?: { position?: { start: { line: number } } } }) => {
      const line = node?.position?.start.line ?? 0
      if (line === structure?.titleLine) return null
      const id = headings.get(line)
      return <Heading {...props} id={id} tabIndex={id ? -1 : undefined} />
    }
    return {
      pre: ({ node: _node, ...props }) => <MarkdownPre {...props} onExpandDiagram={onExpandDiagram} copyCode={copyCode} />,
      ...(structure && { h1: heading('h1'), h2: heading('h2'), h3: heading('h3') }),
      a: interactiveMaterial ? MarkdownMaterialLink : MarkdownLink,
      img: ({ alt, ...props }) => <img {...props} alt={alt || ''} loading="lazy" decoding="async" />,
    }
  }, [interactiveMaterial, onExpandDiagram, structure, copyCode])
  return <div className={className}>
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{content}</ReactMarkdown>
  </div>
}

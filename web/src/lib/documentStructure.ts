import type { RootContent } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export type MaterialReference = { path: string; label: string }
type Section = { id: string; text: string; line: number; level: number; resources: MaterialReference[] }

const parser = unified().use(remarkParse).use(remarkGfm)
const materialPath = /^\/custody\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
export const isMaterialPath = (path: string) => materialPath.test(path)

function nodeText(node: RootContent): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value
  if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? ''
  if (node.type === 'break') return ' '
  return 'children' in node ? node.children.map(nodeText).join('') : ''
}

function materialReferences(node: RootContent, definitions: Map<string, string>, resources: MaterialReference[]) {
  if (node.type === 'link' || node.type === 'linkReference') {
    const path = node.type === 'link' ? node.url : definitions.get(node.identifier)
    if (path && isMaterialPath(path) && !resources.some(item => item.path === path)) {
      resources.push({ path, label: nodeText(node).trim() || 'Credencial vinculada' })
    }
  } else if ('children' in node) {
    for (const child of node.children) materialReferences(child, definitions, resources)
  }
}

export function documentStructure(content: string, title: string) {
  const tree = parser.parse(content)
  const definitions = new Map<string, string>()
  for (const node of tree.children) {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url)
  }

  const introduction: MaterialReference[] = []
  const sections: Section[] = []
  const ids = new Set<string>()
  let titleLine: number | undefined
  let diagram: string | undefined
  let resources = introduction
  let firstHeading = true
  for (const node of tree.children) {
    if (node.type === 'code' && node.lang === 'mermaid' && node.value.trim() && diagram === undefined) {
      diagram = node.value
    }
    if (node.type === 'heading' && node.position) {
      const text = nodeText(node).trim()
      const isTitle = firstHeading && node.depth === 1 && text === title.trim()
      firstHeading = false
      if (isTitle) {
        titleLine = node.position.start.line
        continue
      }
      if (text && node.depth <= 3) {
        const base = text.toLocaleLowerCase('es').replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-') || 'seccion'
        let id = base
        for (let suffix = 1; ids.has(id); suffix++) id = `${base}-${suffix}`
        ids.add(id)
        resources = []
        sections.push({ id, text, line: node.position.start.line, level: node.depth, resources })
      }
    }
    materialReferences(node, definitions, resources)
  }
  return { sections, introduction, titleLine, diagram }
}

export function manualStructure(content: string, title: string) {
  const tree = parser.parse(content)
  const headings = tree.children.flatMap(node => {
    if (node.type !== 'heading' || node.depth !== 2 || !node.position) return []
    const text = nodeText(node).trim()
    const { start, end } = node.position
    if (!text || start.offset === undefined || end.offset === undefined) return []
    return [{ title: text, start: start.offset, end: end.offset }]
  })
  const definitions = tree.children.flatMap(node => {
    if ((node.type !== 'definition' && node.type !== 'footnoteDefinition') || !node.position) return []
    const { start, end } = node.position
    if (start.offset === undefined || end.offset === undefined) return []
    return [{ start: start.offset, body: content.slice(start.offset, end.offset) }]
  })
  const slice = (start: number, end: number) => [
    content.slice(start, end).trim(),
    ...definitions.filter(definition => definition.start < start || definition.start >= end).map(definition => definition.body),
  ].join('\n\n')
  const ordered = headings.length ? null : tree.children.find(node => node.type === 'list' && node.ordered && node.children.length > 1)
  const numberedSteps = ordered?.type === 'list' ? ordered.children.flatMap((item, index) => {
    const start = item.position?.start.offset
    const end = item.position?.end.offset
    if (start === undefined || end === undefined) return []
    const paragraph = item.children[0]
    const label = paragraph?.type === 'paragraph' && paragraph.children[0]?.type === 'strong'
      ? nodeText(paragraph.children[0]).trim().replace(/[.:]$/, '')
      : ''
    return [{ title: label || `Paso ${index + 1}`, body: slice(start, index === ordered.children.length - 1 ? content.length : end) }]
  }) : []
  const introEnd = headings[0]?.start ?? ordered?.position?.start.offset ?? 0
  const intro = content.slice(0, introEnd)
  const introStructure = documentStructure(intro, title)
  const visibleIntroduction = tree.children.some(node => node.position && (node.position.start.offset ?? 0) < introEnd &&
    node.position.start.line !== introStructure.titleLine && node.type !== 'definition' && node.type !== 'footnoteDefinition' && node.type !== 'html')
  return {
    introduction: visibleIntroduction ? slice(0, introEnd) : '',
    introStructure,
    steps: headings.length ? headings.map((heading, index) => ({
      title: heading.title,
      body: slice(heading.end, headings[index + 1]?.start ?? content.length),
    })) : numberedSteps,
  }
}

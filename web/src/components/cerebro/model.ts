import type { SimulationLinkDatum, SimulationNodeDatum } from 'd3-force'

export type CerebroView = 'arch' | 'const' | 'orb'

export interface CerebroData {
  libraries: { id: string; name: string; color: string | null }[]
  documents: { id: string; title: string; library_id: string | null; tags: string[]; updated_at?: string }[]
  links: { source: string; target: string }[]
  material: { id: string; name: string; scope_id: string; documents: string[] }[] | null
}

export interface CerebroLibrary { id: string; name: string; tone: Tone; count: number }

export interface CerebroNode extends SimulationNodeDatum {
  i: number
  id: string
  kind: 'doc' | 'mat'
  title: string
  lib: string
  scope?: string
  r: number
  degree: number
  orphan: boolean
  phase: number
  opacity: number
  shown: boolean
  tx?: number
  ty?: number
  angle?: number
}

export interface CerebroLink extends SimulationLinkDatum<CerebroNode> {
  source: CerebroNode
  target: CerebroNode
  kind: 'doc' | 'mat'
}

export interface CerebroModel {
  nodes: CerebroNode[]
  links: CerebroLink[]
  edges: { a: number; b: number; kind: 'doc' | 'mat' }[]
  out: Set<number>[]
  inn: Set<number>[]
  near: Set<number>[]
  material: Set<number>[]
  libraries: CerebroLibrary[]
  hubs: number[]
  byId: Map<string, number>
  stats: { documents: number; links: number; orphans: number; citing: number; libraries: number }
  hasMaterial: boolean
}

export interface CerebroFilters { libraries: Set<string>; orphans: boolean; material: boolean }

export const TONES = ['green', 'amber', 'blue', 'indigo', 'rose'] as const
export type Tone = typeof TONES[number]
export const NO_LIBRARY = '__sin-biblioteca'

export function buildModel(data: CerebroData): CerebroModel {
  const nodes: CerebroNode[] = []
  const byId = new Map<string, number>()
  const add = (id: string, kind: 'doc' | 'mat', title: string, lib: string, scope?: string) => {
    const i = nodes.length
    nodes.push({ i, id, kind, title, lib, scope, r: 4, degree: 0, orphan: false, phase: (i * 2.399963) % (Math.PI * 2), opacity: 1, shown: true })
    byId.set(`${kind}:${id}`, i)
    return i
  }
  data.documents.forEach(doc => add(doc.id, 'doc', doc.title || 'Sin título', doc.library_id || NO_LIBRARY))
  const out = nodes.map(() => new Set<number>())
  const inn = nodes.map(() => new Set<number>())
  const near = nodes.map(() => new Set<number>())
  const links: CerebroLink[] = []
  for (const link of data.links) {
    const a = byId.get(`doc:${link.source}`), b = byId.get(`doc:${link.target}`)
    if (a === undefined || b === undefined || a === b || out[a].has(b)) continue
    out[a].add(b); inn[b].add(a); near[a].add(b); near[b].add(a)
    links.push({ source: nodes[a], target: nodes[b], kind: 'doc' })
  }
  const material: Set<number>[] = nodes.map(() => new Set<number>())
  for (const entry of data.material ?? []) {
    const users = entry.documents.map(id => byId.get(`doc:${id}`)).filter((i): i is number => i !== undefined)
    if (!users.length) continue
    const m = add(entry.id, 'mat', entry.name, '', entry.scope_id)
    material[m] = new Set(users)
    out.push(new Set()); inn.push(new Set()); near.push(new Set())
    users.forEach(d => { material[d].add(m); links.push({ source: nodes[d], target: nodes[m], kind: 'mat' }) })
  }
  const pairs = new Map<string, { a: number; b: number; kind: 'doc' | 'mat' }>()
  links.forEach(({ source, target, kind }) => {
    const a = Math.min(source.i, target.i), b = Math.max(source.i, target.i)
    if (!pairs.has(`${a}-${b}`)) pairs.set(`${a}-${b}`, { a, b, kind })
  })
  nodes.forEach(node => {
    node.degree = near[node.i].size
    node.orphan = node.kind === 'doc' && node.degree === 0
    node.r = node.kind === 'mat' ? 4 : 3 + Math.sqrt(node.degree) * 1.55
  })

  const counts = new Map<string, number>()
  nodes.forEach(node => { if (node.kind === 'doc') counts.set(node.lib, (counts.get(node.lib) ?? 0) + 1) })
  const used = new Set<Tone>()
  const named = data.libraries.filter(library => counts.has(library.id))
  if (counts.has(NO_LIBRARY)) named.push({ id: NO_LIBRARY, name: 'Sin biblioteca', color: null })
  const libraries = named.map(library => {
    const wanted = TONES.find(tone => tone === library.color)
    const tone = wanted && !used.has(wanted) ? wanted : TONES.find(candidate => !used.has(candidate)) ?? TONES[used.size % TONES.length]
    used.add(tone)
    return { id: library.id, name: library.name, tone, count: counts.get(library.id) ?? 0 }
  })
  const docs = nodes.filter(node => node.kind === 'doc')
  return {
    nodes, links, edges: [...pairs.values()], out, inn, near, material, libraries, byId,
    hubs: docs.filter(node => node.degree > 0).sort((a, b) => b.degree - a.degree).map(node => node.i),
    stats: {
      documents: docs.length,
      links: links.filter(link => link.kind === 'doc').length,
      orphans: docs.filter(node => node.orphan).length,
      citing: docs.filter(node => material[node.i].size).length,
      libraries: libraries.length,
    },
    hasMaterial: data.material !== null,
  }
}

export function passesFilters(model: CerebroModel, filters: CerebroFilters, node: CerebroNode): boolean {
  if (node.kind === 'mat') return filters.material && [...model.material[node.i]].some(doc => passesFilters(model, filters, model.nodes[doc]))
  return filters.libraries.has(node.lib) && (filters.orphans || !node.orphan)
}

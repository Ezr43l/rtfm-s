import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation } from 'd3-force'
import { select, type Selection } from 'd3-selection'
import { zoom, zoomIdentity, type ZoomBehavior, type ZoomTransform } from 'd3-zoom'
import { passesFilters, type CerebroFilters, type CerebroLink, type CerebroModel, type CerebroNode, type CerebroView, type Tone } from './model'

interface Palette { text: string; muted: string; surface: string; primary: string; material: string; tones: Record<Tone, string> }
interface Callbacks { select(index: number | null): void; orbit(info: { inner: number; outer: number }): void }
interface Options { view: CerebroView; filters: CerebroFilters; motion: boolean; selected: number | null; callbacks: Callbacks }

const ORBIT_INNER = 210
const ORBIT_OUTER = 390
const ORBIT_MATERIAL = 95
const TONE_COLORS: Record<'dark' | 'light', Record<Tone, string>> = {
  dark: { green: '#2dd4bf', amber: '#f2b84b', blue: '#79aefc', indigo: '#a5b4fc', rose: '#fb8fa8' },
  light: { green: '#0d9488', amber: '#b7791f', blue: '#2b62b0', indigo: '#5b5fd6', rose: '#c2416b' },
}

function rgb(color: string): [number, number, number] | null {
  const hex = color.trim().replace('#', '')
  if (!/^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(hex)) return null
  const full = hex.length === 3 ? [...hex].map(char => char + char).join('') : hex
  return [0, 2, 4].map(start => parseInt(full.slice(start, start + 2), 16)) as [number, number, number]
}

function alpha(color: string, amount: number): string {
  const value = rgb(color)
  return value ? `rgba(${value[0]},${value[1]},${value[2]},${amount})` : color
}

function readPalette(): Palette {
  const style = getComputedStyle(document.documentElement)
  const variable = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback
  const background = rgb(variable('--bg', '#0c0d0f')) ?? [12, 13, 15]
  const dark = (background[0] * 0.299 + background[1] * 0.587 + background[2] * 0.114) / 255 < 0.5
  return {
    text: variable('--text', dark ? '#edeff2' : '#17191c'),
    muted: variable('--text-muted', dark ? '#9ba1aa' : '#5a6069'),
    surface: variable('--surface', dark ? '#141518' : '#ffffff'),
    primary: variable('--primary', dark ? '#2dd4bf' : '#0d7166'),
    material: dark ? '#ff806f' : '#d4553f',
    tones: TONE_COLORS[dark ? 'dark' : 'light'],
  }
}

export class CerebroEngine {
  private readonly ctx: CanvasRenderingContext2D
  private readonly callbacks: Callbacks
  private readonly simulation: Simulation<CerebroNode, CerebroLink>
  private readonly zoomer: ZoomBehavior<HTMLCanvasElement, unknown>
  private readonly surface: Selection<HTMLCanvasElement, unknown, null, undefined>
  private readonly reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  private readonly listeners = new AbortController()
  private readonly resizeObserver: ResizeObserver
  private readonly centres = new Map<string, { x: number; y: number; r: number }>()
  private readonly orphanSlots = new Map<number, number>()
  private readonly sx: Float32Array
  private readonly sy: Float32Array
  private readonly toneOf = new Map<string, Tone>()
  private palette = readPalette()
  private transform: ZoomTransform = zoomIdentity
  private width = 0
  private height = 0
  private ratio = 1
  private view: CerebroView
  private filters: CerebroFilters
  private motion: boolean
  private selected: number | null
  private hovered: number | null = null
  private focus: number
  private ring = 320
  private autoFit = true
  private dirty = true
  private frame = 0
  private fitTimer = 0
  private zoomFrame = 0
  private drag: { node: CerebroNode; x: number; y: number; moved: boolean } | null = null
  private suppressClick = false
  private placed: number[][] = []

  constructor(private readonly canvas: HTMLCanvasElement, private readonly model: CerebroModel, options: Options) {
    const context = canvas.getContext('2d')
    if (!context) throw new Error('El navegador no permite dibujar el Cerebro')
    this.ctx = context
    this.view = options.view
    this.filters = options.filters
    this.motion = options.motion
    this.selected = options.selected
    this.callbacks = options.callbacks
    this.focus = options.selected !== null && model.nodes[options.selected].kind === 'doc' ? options.selected : model.hubs[0] ?? 0
    this.sx = new Float32Array(model.nodes.length)
    this.sy = new Float32Array(model.nodes.length)
    model.libraries.forEach(library => this.toneOf.set(library.id, library.tone))
    this.layoutIslands()
    model.nodes.filter(node => node.orphan).sort((a, b) => a.lib.localeCompare(b.lib) || a.title.localeCompare(b.title, 'es'))
      // A gap at the top leaves room for the ring's caption.
      .forEach((node, slot, list) => this.orphanSlots.set(node.i, -Math.PI / 2 + 0.42 + slot / Math.max(1, list.length - 1) * (Math.PI * 2 - 0.84)))

    this.simulation = forceSimulation<CerebroNode, CerebroLink>(model.nodes).alphaDecay(0.028).velocityDecay(0.38).stop()
    this.simulation.on('tick', () => { this.dirty = true })
    this.simulation.on('end', () => { if (this.autoFit) this.fit(true) })
    if (this.view === 'orb') this.computeOrbit()
    this.refreshVisibility(true)
    this.applyForces()
    this.simulation.alpha(1)
    this.simulation.tick(320)
    this.simulation.alpha(0.05).restart()

    this.zoomer = zoom<HTMLCanvasElement, unknown>().scaleExtent([0.2, 6])
      .filter(event => {
        if (event.type === 'wheel') return true
        if (event.ctrlKey || event.button) return false
        const point = this.eventPoint(event)
        return !point || this.hit(point[0], point[1]) === null
      })
      .on('zoom', event => {
        this.transform = event.transform
        this.dirty = true
        if (event.sourceEvent) this.autoFit = false
      })
    this.surface = select(canvas)
    this.surface.call(this.zoomer).on('dblclick.zoom', null)
    this.bindPointer()
    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(canvas.parentElement ?? canvas)
    this.resize()
    this.frame = requestAnimationFrame(this.loop)
  }

  destroy() {
    cancelAnimationFrame(this.frame)
    cancelAnimationFrame(this.zoomFrame)
    window.clearTimeout(this.fitTimer)
    this.simulation.stop()
    this.resizeObserver.disconnect()
    this.listeners.abort()
    this.surface.on('.zoom', null)
  }

  refreshTheme() {
    this.palette = readPalette()
    this.dirty = true
  }

  setMotion(motion: boolean) {
    this.motion = motion
    this.dirty = true
  }

  setView(view: CerebroView) {
    if (view === this.view) return
    this.view = view
    this.hovered = null
    if (view === 'orb') {
      if (this.selected !== null && this.model.nodes[this.selected].kind === 'doc') this.focus = this.selected
      this.computeOrbit()
    }
    this.relayout(0.9)
  }

  setFilters(filters: CerebroFilters) {
    if (filters === this.filters) return
    this.filters = filters
    if (this.view === 'orb') this.computeOrbit()
    this.relayout(0.6)
    if (this.selected !== null && !this.model.nodes[this.selected].shown) this.choose(null)
  }

  select(index: number | null, { centre = false }: { centre?: boolean } = {}) {
    const node = index === null ? null : this.model.nodes[index]
    this.selected = index
    if (this.view === 'orb' && node?.kind === 'doc' && index !== this.focus) {
      this.focus = node.i
      this.computeOrbit()
      this.relayout(0.8)
    } else if (centre && node) {
      this.centreOn(node)
    }
    this.dirty = true
  }

  zoomBy(factor: number) {
    const k = Math.max(0.2, Math.min(6, this.transform.k * factor))
    const x = this.width / 2 - (this.width / 2 - this.transform.x) * k / this.transform.k
    const y = this.height / 2 - (this.height / 2 - this.transform.y) * k / this.transform.k
    this.autoFit = false
    this.animateTo(zoomIdentity.translate(x, y).scale(k), 260)
  }

  fit(animate: boolean) {
    const visible = this.model.nodes.filter(node => node.shown)
    if (!visible.length || !this.width) return
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
    for (const node of visible) {
      x0 = Math.min(x0, node.x ?? 0); x1 = Math.max(x1, node.x ?? 0)
      y0 = Math.min(y0, node.y ?? 0); y1 = Math.max(y1, node.y ?? 0)
    }
    if (this.view === 'orb') { x0 = y0 = -ORBIT_OUTER - 30; x1 = y1 = ORBIT_OUTER + 30 }
    if (this.view === 'arch') { x0 -= 50; x1 += 50; y0 -= 90; y1 += 40 }
    if (this.view === 'const' && this.filters.orphans && this.model.nodes.some(node => node.shown && node.orphan)) {
      y0 -= 40
    }
    const k = Math.min(this.width / (x1 - x0 + 70), this.height / (y1 - y0 + 90), 2.2)
    const target = zoomIdentity.translate(this.width / 2 - (x0 + x1) / 2 * k, this.height / 2 - (y0 + y1) / 2 * k + 10).scale(k)
    this.autoFit = true
    if (animate) this.animateTo(target, 520)
    else this.surface.call(this.zoomer.transform, target)
  }

  private choose(index: number | null) {
    this.select(index)
    this.callbacks.select(index)
  }

  private relayout(heat: number) {
    this.refreshVisibility(false)
    this.applyForces()
    this.autoFit = true
    window.clearTimeout(this.fitTimer)
    if (this.reduceMotion) {
      this.simulation.alpha(1).tick(320)
      this.simulation.alpha(0)
      this.fit(false)
    } else {
      this.simulation.alpha(heat).restart()
      if (this.view === 'orb') this.fit(true)
      else this.fitTimer = window.setTimeout(() => { if (this.autoFit) this.fit(true) }, 750)
    }
    this.dirty = true
  }

  private refreshVisibility(immediate: boolean) {
    for (const node of this.model.nodes) {
      const passes = passesFilters(this.model, this.filters, node)
      node.shown = passes && (this.view !== 'orb' || node.tx !== undefined)
      if (immediate || this.reduceMotion) node.opacity = node.shown ? 1 : 0
    }
  }

  private layoutIslands() {
    const islands = [...this.model.libraries].sort((a, b) => b.count - a.count)
      .map(library => ({ id: library.id, r: 22 * Math.sqrt(library.count) + 30 }))
    const total = islands.reduce((sum, island) => sum + island.r, 0)
    if (islands.length === 1) { this.centres.set(islands[0].id, { x: 0, y: 0, r: islands[0].r }); return }
    const radius = islands.length === 2 ? total * 0.55 : total / Math.PI * 1.25
    let start = Math.PI - islands[0].r / total * Math.PI
    islands.forEach(island => {
      const span = island.r / total * Math.PI * 2
      const middle = start + span / 2
      this.centres.set(island.id, { x: Math.cos(middle) * radius, y: Math.sin(middle) * radius * 0.82, r: island.r })
      start += span
    })
  }

  private centreOf(node: CerebroNode) {
    return this.centres.get(node.lib) ?? { x: 0, y: 0, r: 120 }
  }

  private computeOrbit() {
    const { nodes, near, material } = this.model
    const passes = (index: number) => passesFilters(this.model, this.filters, nodes[index])
    nodes.forEach(node => { node.tx = node.ty = node.angle = undefined })
    const focus = nodes[this.focus]
    focus.tx = 0; focus.ty = 0
    const inner = [...near[focus.i]].filter(passes)
      .sort((a, b) => (nodes[a].lib + nodes[a].title).localeCompare(nodes[b].lib + nodes[b].title, 'es'))
    const innerSet = new Set(inner)
    const parent = new Map<number, number>()
    inner.forEach(a => near[a].forEach(b => {
      if (b !== focus.i && !innerSet.has(b) && !parent.has(b) && passes(b)) parent.set(b, a)
    }))
    inner.forEach((index, slot) => {
      const angle = -Math.PI / 2 + slot / Math.max(1, inner.length) * Math.PI * 2
      Object.assign(nodes[index], { tx: Math.cos(angle) * ORBIT_INNER, ty: Math.sin(angle) * ORBIT_INNER, angle })
    })
    const outer = [...parent.keys()].sort((a, b) => (nodes[parent.get(a)!].angle ?? 0) - (nodes[parent.get(b)!].angle ?? 0))
    outer.forEach((index, slot) => {
      const angle = -Math.PI / 2 + (slot + 0.5) / Math.max(1, outer.length) * Math.PI * 2
      Object.assign(nodes[index], { tx: Math.cos(angle) * ORBIT_OUTER, ty: Math.sin(angle) * ORBIT_OUTER, angle })
    })
    if (this.filters.material) {
      const cited = [...material[focus.i]]
      cited.forEach((index, slot) => {
        const angle = Math.PI / 4 + slot / cited.length * Math.PI * 2
        Object.assign(nodes[index], { tx: Math.cos(angle) * ORBIT_MATERIAL, ty: Math.sin(angle) * ORBIT_MATERIAL })
      })
    }
    this.callbacks.orbit({ inner: inner.length, outer: outer.length })
  }

  private applyForces() {
    const view = this.view
    const simulation = this.simulation
    const live = (node: CerebroNode) => node.shown
    simulation
      .force('link', forceLink<CerebroNode, CerebroLink>(this.model.links)
        .distance(link => link.kind === 'mat' ? 24 : view === 'const' ? 44 : 34)
        .strength(link => view === 'orb' || !live(link.source) || !live(link.target) ? 0 : link.kind === 'mat' ? 0.25 : 0.5))
      .force('charge', forceManyBody<CerebroNode>()
        .strength(node => !live(node) || view === 'orb' ? 0 : view === 'const' ? (node.orphan ? -8 : -70) : -40).distanceMax(500))
      .force('collide', forceCollide<CerebroNode>(node => live(node) ? node.r + (view === 'orb' ? 1 : 2.5) : 0))
    if (view === 'orb') {
      simulation
        .force('x', forceX<CerebroNode>(node => node.tx ?? node.x ?? 0).strength(node => node.tx === undefined ? 0 : 0.3))
        .force('y', forceY<CerebroNode>(node => node.ty ?? node.y ?? 0).strength(node => node.ty === undefined ? 0 : 0.3))
        .force('shape', null)
    } else if (view === 'const') {
      simulation
        .force('x', forceX<CerebroNode>(0).strength(node => live(node) && !node.orphan ? (node.kind === 'mat' ? 0.03 : 0.05) : 0))
        .force('y', forceY<CerebroNode>(0).strength(node => live(node) && !node.orphan ? (node.kind === 'mat' ? 0.03 : 0.05) : 0))
        .force('shape', this.ringForce())
    } else {
      simulation
        .force('x', forceX<CerebroNode>(node => node.kind === 'mat' ? 0 : this.centreOf(node).x)
          .strength(node => !live(node) ? 0 : node.kind === 'mat' ? 0.03 : 0.16))
        .force('y', forceY<CerebroNode>(node => node.kind === 'mat' ? 0 : this.centreOf(node).y)
          .strength(node => !live(node) ? 0 : node.kind === 'mat' ? 0.03 : 0.16))
        .force('shape', this.shoreForce())
    }
  }

  /** Constelación: documents without links wait on a ring just outside the core. */
  private ringForce() {
    return (heat: number) => {
      let reach = 0
      for (const node of this.model.nodes) {
        if (node.shown && !node.orphan) reach = Math.max(reach, Math.hypot(node.x ?? 0, node.y ?? 0))
      }
      this.ring += (Math.max(160, reach + 70) - this.ring) * 0.2
      for (const node of this.model.nodes) {
        if (!node.shown || !node.orphan) continue
        const angle = this.orphanSlots.get(node.i) ?? 0
        node.vx = (node.vx ?? 0) + (Math.cos(angle) * this.ring - (node.x ?? 0)) * 0.3 * Math.max(heat, 0.08)
        node.vy = (node.vy ?? 0) + (Math.sin(angle) * this.ring - (node.y ?? 0)) * 0.3 * Math.max(heat, 0.08)
      }
    }
  }

  /** Archipiélago: documents without links rest on the shore of their own island. */
  private shoreForce() {
    return (heat: number) => {
      for (const node of this.model.nodes) {
        if (!node.shown || !node.orphan) continue
        const centre = this.centreOf(node)
        const dx = (node.x ?? 0) - centre.x, dy = (node.y ?? 0) - centre.y
        const distance = Math.hypot(dx, dy) || 1
        const push = (centre.r * 0.92 - distance) / distance * heat * 0.5
        node.vx = (node.vx ?? 0) + dx * push
        node.vy = (node.vy ?? 0) + dy * push
      }
    }
  }

  private loop = (now: number) => {
    this.frame = requestAnimationFrame(this.loop)
    for (const node of this.model.nodes) {
      const target = node.shown ? 1 : 0
      if (node.opacity !== target) {
        node.opacity = Math.abs(target - node.opacity) < 0.02 ? target : node.opacity + (target - node.opacity) * 0.14
        this.dirty = true
      }
    }
    if (this.dirty || this.floating()) {
      this.dirty = false
      this.draw(now)
    }
  }

  private floating() {
    return this.motion && !this.reduceMotion
  }

  private resize() {
    const box = (this.canvas.parentElement ?? this.canvas).getBoundingClientRect()
    if (!box.width || !box.height) return
    const first = !this.width
    this.width = box.width
    this.height = box.height
    this.ratio = Math.min(2, window.devicePixelRatio || 1)
    this.canvas.width = Math.round(this.width * this.ratio)
    this.canvas.height = Math.round(this.height * this.ratio)
    if (first || this.autoFit) this.fit(false)
    this.dirty = true
  }

  private animateTo(target: ZoomTransform, duration: number) {
    cancelAnimationFrame(this.zoomFrame)
    if (this.reduceMotion) { this.surface.call(this.zoomer.transform, target); return }
    const from = this.transform, start = performance.now()
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / duration)
      const ease = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2
      const k = from.k * (target.k / from.k) ** ease
      const keep = this.autoFit
      this.surface.call(this.zoomer.transform, zoomIdentity.translate(from.x + (target.x - from.x) * ease, from.y + (target.y - from.y) * ease).scale(k))
      this.autoFit = keep
      if (progress < 1) this.zoomFrame = requestAnimationFrame(step)
    }
    this.zoomFrame = requestAnimationFrame(step)
  }

  private centreOn(node: CerebroNode) {
    const k = Math.max(this.transform.k, 1.3)
    this.autoFit = false
    this.animateTo(zoomIdentity.translate(this.width / 2 - (node.x ?? 0) * k, this.height / 2 - (node.y ?? 0) * k).scale(k), 480)
  }

  private eventPoint(event: MouseEvent | TouchEvent): [number, number] | null {
    const source = 'touches' in event ? event.touches[0] : event
    if (!source) return null
    const box = this.canvas.getBoundingClientRect()
    return [source.clientX - box.left, source.clientY - box.top]
  }

  private scale() {
    return Math.max(0.65, Math.min(1.7, Math.sqrt(this.transform.k)))
  }

  private hit(x: number, y: number): number | null {
    let best: number | null = null, distance = Infinity
    const scale = this.scale()
    for (const node of this.model.nodes) {
      if (!node.shown || node.opacity < 0.5) continue
      const gap = Math.hypot(this.sx[node.i] - x, this.sy[node.i] - y)
      if (gap < node.r * scale + 6 && gap < distance) { best = node.i; distance = gap }
    }
    return best
  }

  private bindPointer() {
    const { signal } = this.listeners
    const canvas = this.canvas
    canvas.addEventListener('pointerdown', event => {
      if (event.button !== 0) return
      const point = this.eventPoint(event)
      const index = point ? this.hit(point[0], point[1]) : null
      if (index === null || !point) return
      const node = this.model.nodes[index]
      this.drag = { node, x: point[0], y: point[1], moved: false }
      canvas.setPointerCapture(event.pointerId)
    }, { signal })
    canvas.addEventListener('pointermove', event => {
      const point = this.eventPoint(event)
      if (!point) return
      if (this.drag) {
        const { node } = this.drag
        if (!this.drag.moved && Math.hypot(point[0] - this.drag.x, point[1] - this.drag.y) > 4) {
          this.drag.moved = true
          this.autoFit = false
          this.simulation.alphaTarget(0.25).restart()
        }
        if (this.drag.moved) {
          node.fx = (point[0] - this.transform.x) / this.transform.k
          node.fy = (point[1] - this.transform.y) / this.transform.k
          this.dirty = true
        }
        return
      }
      const index = this.hit(point[0], point[1])
      if (index !== this.hovered) {
        this.hovered = index
        canvas.style.cursor = index === null ? '' : 'pointer'
        this.dirty = true
      }
    }, { signal })
    const release = (event: PointerEvent) => {
      if (!this.drag) return
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId)
      const { node, moved } = this.drag
      node.fx = node.fy = null
      this.simulation.alphaTarget(0)
      if (moved) this.suppressClick = true
      this.drag = null
    }
    canvas.addEventListener('pointerup', release, { signal })
    canvas.addEventListener('pointercancel', release, { signal })
    canvas.addEventListener('pointerleave', () => {
      if (this.drag) return
      this.hovered = null
      canvas.style.cursor = ''
      this.dirty = true
    }, { signal })
    canvas.addEventListener('click', event => {
      if (this.suppressClick) { this.suppressClick = false; return }
      const point = this.eventPoint(event)
      const index = point ? this.hit(point[0], point[1]) : null
      if (index === null) { if (this.view !== 'orb') this.choose(null); return }
      this.choose(index)
    }, { signal })
  }

  private colour(node: CerebroNode) {
    return node.kind === 'mat' ? this.palette.material : this.palette.tones[this.toneOf.get(node.lib) ?? 'green']
  }

  private draw(now: number) {
    const { ctx, transform: t, palette, model } = this
    const { nodes } = model
    ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0)
    ctx.clearRect(0, 0, this.width, this.height)
    const float = this.floating()
    for (const node of nodes) {
      this.sx[node.i] = (node.x ?? 0) * t.k + t.x + (float ? Math.sin(now / 1700 + node.phase) * 1.8 : 0)
      this.sy[node.i] = (node.y ?? 0) * t.k + t.y + (float ? Math.cos(now / 2100 + node.phase * 1.3) * 1.8 : 0)
    }
    const scale = this.scale()
    const focus = this.hovered ?? this.selected
    const near = focus === null ? null : new Set([focus, ...model.near[focus], ...model.material[focus]])

    if (this.view === 'arch') this.drawIslands()
    if (this.view === 'const') {
      const ringed = nodes.filter(node => node.shown && node.orphan)
      const orphans = ringed.length
      if (orphans) {
        const r = ringed.reduce((sum, node) => sum + Math.hypot(node.x ?? 0, node.y ?? 0), 0) / orphans * t.k
        ctx.setLineDash([3, 6]); ctx.strokeStyle = alpha(palette.text, 0.14); ctx.lineWidth = 1
        ctx.beginPath(); ctx.arc(t.x, t.y, r, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([])
        this.label(`${orphans} ${orphans === 1 ? 'documento sin enlaces' : 'documentos sin enlaces'}`, t.x, t.y - r - 12, '500 13px', palette.muted, 'center')
      }
    }
    if (this.view === 'orb') {
      for (const radius of [ORBIT_INNER, ORBIT_OUTER]) {
        ctx.strokeStyle = alpha(palette.text, 0.09); ctx.lineWidth = 1
        ctx.beginPath(); ctx.arc(t.x, t.y, radius * t.k, 0, Math.PI * 2); ctx.stroke()
      }
    }

    for (const edge of model.edges) {
      const a = nodes[edge.a], b = nodes[edge.b]
      const fade = Math.min(a.opacity, b.opacity)
      if (fade < 0.02) continue
      const on = focus !== null && (edge.a === focus || edge.b === focus)
      const bridge = this.view === 'arch' && edge.kind === 'doc' && a.lib !== b.lib
      let stroke: string
      if (on) stroke = edge.kind === 'mat' ? alpha(palette.material, 0.8 * fade) : alpha(palette.primary, 0.82 * fade)
      else if (edge.kind === 'mat') stroke = alpha(palette.material, (near ? 0.08 : 0.2) * fade)
      else if (bridge) stroke = alpha(palette.text, (near ? 0.12 : 0.34) * fade)
      else stroke = alpha(palette.text, (near ? 0.05 : 0.13) * fade)
      ctx.strokeStyle = stroke
      ctx.lineWidth = on ? 1.6 : bridge ? 1.1 : 0.8
      ctx.beginPath(); ctx.moveTo(this.sx[edge.a], this.sy[edge.a]); ctx.lineTo(this.sx[edge.b], this.sy[edge.b]); ctx.stroke()
    }
    if (focus !== null && float) this.drawFlow(focus, now)

    const order = nodes.filter(node => node.opacity > 0.02).sort((a, b) => a.r - b.r)
    for (const node of order) {
      const x = this.sx[node.i], y = this.sy[node.i], r = node.r * scale
      ctx.globalAlpha = node.opacity * (near && !near.has(node.i) ? 0.22 : 1)
      ctx.fillStyle = this.colour(node)
      if (node.kind === 'mat') {
        ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI / 4); ctx.fillRect(-r * 0.8, -r * 0.8, r * 1.6, r * 1.6); ctx.restore()
      } else {
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill()
        if (node.orphan) { ctx.fillStyle = palette.surface; ctx.beginPath(); ctx.arc(x, y, r * 0.45, 0, Math.PI * 2); ctx.fill() }
      }
      if (node.i === this.selected || node.i === this.hovered) {
        ctx.strokeStyle = node.i === this.selected ? palette.text : alpha(palette.text, 0.5)
        ctx.lineWidth = node.i === this.selected ? 2 : 1.2
        ctx.beginPath(); ctx.arc(x, y, r + 4, 0, Math.PI * 2); ctx.stroke()
      }
    }
    ctx.globalAlpha = 1
    this.drawLabels(near, scale)
    if (this.view === 'orb' && !model.near[this.focus].size) {
      this.label('Este documento no enlaza ni está enlazado', t.x, t.y + 44, '500 13px', palette.muted, 'center')
    }
  }

  /** Small sparks travel along the links of the focused document, in the direction each link points. */
  private drawFlow(focus: number, now: number) {
    const { ctx, model, palette } = this
    const routes: [number, number, boolean][] = []
    model.out[focus].forEach(target => routes.push([focus, target, false]))
    model.inn[focus].forEach(source => routes.push([source, focus, false]))
    model.material[focus].forEach(other => routes.push(model.nodes[focus].kind === 'mat' ? [other, focus, true] : [focus, other, true]))
    routes.slice(0, 60).forEach(([from, to, material], index) => {
      const a = model.nodes[from], b = model.nodes[to]
      if (Math.min(a.opacity, b.opacity) < 0.5) return
      const progress = (now / 1500 + index * 0.37) % 1
      const x = this.sx[from] + (this.sx[to] - this.sx[from]) * progress
      const y = this.sy[from] + (this.sy[to] - this.sy[from]) * progress
      ctx.fillStyle = alpha(material ? palette.material : palette.primary, Math.sin(progress * Math.PI))
      ctx.beginPath(); ctx.arc(x, y, 2, 0, Math.PI * 2); ctx.fill()
    })
  }

  private drawIslands() {
    const { ctx, transform: t, palette } = this
    for (const library of this.model.libraries) {
      const centre = this.centres.get(library.id)
      const members = this.model.nodes.filter(node => node.kind === 'doc' && node.lib === library.id && node.opacity > 0.05)
      if (!centre || !members.length) continue
      const distances = members.map(node => Math.hypot((node.x ?? 0) - centre.x, (node.y ?? 0) - centre.y)).sort((a, b) => a - b)
      const radius = (distances[Math.floor((distances.length - 1) * 0.92)] + 40) * t.k
      const x = centre.x * t.k + t.x, y = centre.y * t.k + t.y
      const tone = palette.tones[library.tone]
      const fade = Math.max(...members.map(node => node.opacity))
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius)
      gradient.addColorStop(0, alpha(tone, 0.14 * fade)); gradient.addColorStop(0.8, alpha(tone, 0.07 * fade)); gradient.addColorStop(1, alpha(tone, 0))
      ctx.fillStyle = gradient
      ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill()
      const shown = members.filter(node => node.shown).length
      if (shown) {
        const caption = `${library.name} · ${shown}`
        ctx.font = '600 13px Geist, system-ui, sans-serif'
        const half = ctx.measureText(caption).width / 2 + 10
        this.label(caption, Math.min(Math.max(x, half), this.width - half), Math.max(26, y - radius + 6), '600 13px', tone, 'center')
      }
    }
  }

  private drawLabels(near: Set<number> | null, scale: number) {
    const { model, palette } = this
    this.placed = []
    const wanted: [number, number][] = []
    if (this.selected !== null) wanted.push([this.selected, 2])
    if (this.hovered !== null) wanted.push([this.hovered, 2])
    if (this.view === 'orb') model.near[this.focus].forEach(index => wanted.push([index, 1]))
    if (this.hovered !== null && model.near[this.hovered].size <= 14) model.near[this.hovered].forEach(index => wanted.push([index, 1]))
    model.hubs.filter(index => model.nodes[index].degree >= 14 || (this.transform.k > 1.6 && model.nodes[index].degree >= 6))
      .forEach(index => wanted.push([index, 0]))
    const done = new Set<number>()
    for (const [index, rank] of wanted) {
      const node = model.nodes[index]
      if (done.has(index) || !node.shown || node.opacity < 0.6) continue
      done.add(index)
      if (near && !near.has(index) && rank < 2) continue
      const strong = rank === 2
      const x = this.sx[index], y = this.sy[index], r = node.r * scale
      const text = node.title.length > (strong ? 60 : 32) ? `${node.title.slice(0, strong ? 59 : 31)}…` : node.title
      const weight = strong ? '600 13px' : '500 12px'
      const colour = strong ? palette.text : alpha(palette.text, 0.78)
      if (this.view === 'orb' && index !== this.focus && node.angle !== undefined) {
        const cos = Math.cos(node.angle), sin = Math.sin(node.angle)
        this.place(text, x + cos * (r + 6), y + sin * (r + 6) + 5, weight, colour, cos >= 0 ? 'left' : 'right')
      } else {
        this.place(text, x, y - r - 7, weight, colour, 'center')
      }
    }
  }

  private place(text: string, x: number, y: number, weight: string, colour: string, align: CanvasTextAlign) {
    this.ctx.font = `${weight} Geist, system-ui, sans-serif`
    const width = this.ctx.measureText(text).width
    const wanted = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x
    // Keep the whole name inside the canvas, even for bubbles near its edge.
    const left = Math.min(Math.max(wanted, 6), Math.max(6, this.width - width - 6))
    const box = [left - 3, y - 15, left + width + 3, y + 2]
    if (this.placed.some(other => !(box[2] < other[0] || box[0] > other[2] || box[3] < other[1] || box[1] > other[3]))) return
    this.placed.push(box)
    this.label(text, left, y, weight, colour, 'left')
  }

  private label(text: string, x: number, y: number, weight: string, colour: string, align: CanvasTextAlign) {
    const { ctx } = this
    ctx.font = `${weight} Geist, system-ui, sans-serif`
    ctx.textAlign = align; ctx.textBaseline = 'bottom'; ctx.lineJoin = 'round'
    ctx.lineWidth = 4; ctx.strokeStyle = this.palette.surface; ctx.strokeText(text, x, y)
    ctx.fillStyle = colour; ctx.fillText(text, x, y)
  }
}

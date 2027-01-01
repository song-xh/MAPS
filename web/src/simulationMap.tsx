import { locale, t } from './i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Focus, Layers, LocateFixed, Minus, Plus, Scan, Tags, X } from 'lucide-react'
import maplibregl from 'maplibre-gl'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { LineLayer, PathLayer, ScatterplotLayer } from '@deck.gl/layers'
import { HeatmapLayer } from '@deck.gl/aggregation-layers'
import type { Color } from '@deck.gl/core'
import type { Dict } from './api'
import { Glyph, MapSymbols, type MapView, type Marker, type MapLink, type LabelSettings, type NameAnchor } from './MapSymbols'
import { parcelFact } from './mapFacts'
import { platformColor } from './platforms'
import './simulationMap.css'

export type Entity = { kind: 'parcel' | 'courier' | 'platform' | 'station'; id: string }
type Point = [number, number]
type Segment = [number, number, number, number]
type Track = { path: Point[]; color: Color; width: number }
type Scene = {
  markers: Marker[]
  links: MapLink[]
  names: NameAnchor[]
  labels: LabelSettings
  tracks: Track[]
  highlights: Map<string, Color>
  roads: Segment[]
  heat: Point[]
  repositioning: Point[]
  synthetic: boolean
  bounds: [Point, Point]
  select: (e: Entity) => void
}
type Camera = { zoom: (step: number) => void; fit: (bounds: Scene['bounds']) => void }
const layerDefaults = {
  Roads: true,
  Stations: true,
  Couriers: true,
  Parcels: true,
  Routes: true,
  Matches: true,
  'Demand heatmap': false,
}
const defaultLabels: LabelSettings = { mode: 'auto', geography: true, entities: true, decisions: true }
const legend = [
  ['station', 'Stations', 'Station'],
  ['courier', 'Couriers', 'Courier'],
  ['parcel', 'Parcels', 'Parcel'],
] as const
const routeColor = (color: string): Color => {
  const n = Number.parseInt(color.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}
const rgb = (color: Color) => 'rgb(' + color.slice(0, 3).join(',') + ')'
const pending = ['waiting', 'cross_pool', 'public_this_step']
const pale: Color = [237, 245, 255]
const roadColor: Color = [65, 91, 115]
const guidedColor: Color = [79, 231, 252]

function extent(shared: Dict, demandOnly = false): [Point, Point] {
  let minX = 180,
    minY = 90,
    maxX = -180,
    maxY = -90
  function include([x, y]: Point) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  for (const p of Object.values<Dict>(shared.catalog)) include(p.point)
  if (!demandOnly) for (const s of shared.geography.stations) include(s.point)
  if (minX > maxX)
    for (const [x, y, u, v] of shared.geography.segments) {
      include([x, y])
      include([u, v])
    }
  return [
    [minX - 0.00012, minY - 0.00023],
    [maxX + 0.00012, maxY + 0.00023],
  ]
}

export { parcelCourier } from './mapFacts'

function buildScene(
  shared: Dict,
  frame: Dict,
  stage: number,
  selection: Entity | undefined,
  layers: typeof layerDefaults,
  labels: LabelSettings,
  platform: string,
  bounds: Scene['bounds'],
  select: Scene['select'],
): Scene {
  const { geography, catalog, meta } = shared
  const synthetic = meta.dataset === 'synthetic'
  const world = stage === 4 ? frame.after : frame.before
  const assignments = new Map<string, Dict>()
  if (stage === 4)
    for (const e of frame.events ?? []) if (e.type === 'assignment') assignments.set(e.parcel_id, e)
  const factFor = (id: string) => parcelFact(frame, stage, id, catalog[id], t, assignments.get(id))
  const current = selection?.kind === 'parcel' && catalog[selection.id] ? factFor(selection.id) : undefined
  const linked = current?.courier
  const links: MapLink[] = []
  const markers: Marker[] = [],
    tracks: Track[] = [],
    heat: Point[] = []
  const highlights = new Map<string, Color>()
  const guided = new Set<string>()
  if (stage === 4 && layers.Couriers && meta.settings?.reposition) {
    for (const e of frame.events ?? []) {
      if (e.type === 'reposition' && (!platform || e.platform_id === platform)) guided.add(e.vehicle_id)
    }
    if (guided.size) highlights.set('Repositioning', guidedColor)
  }
  const color = (id: string) => platformColor(id, meta.platforms)
  const add = (kind: Marker['kind'], id: string, point: Point, label: string, tint: string, fact = '', important = false) => {
    markers.push({
      kind,
      id,
      point,
      label,
      fact,
      important,
      primary: selection?.kind === kind && selection.id === id,
      color: tint,
      selected: (selection?.kind === kind && selection.id === id) || (kind === 'courier' && linked === id),
    })
  }
  if (layers.Stations) for (const s of geography.stations) add('station', s.id, s.point, s.id, '#a8bfd3')
  for (const [id, v] of Object.entries<Dict>(world.vehicles)) {
    if (platform && v.platform !== platform) continue
    const picked = linked === id || selection?.id === id
    if (layers.Routes && v.navigation?.length > 1) {
      if (picked) highlights.set(stage === 4 ? 'Route' : 'Opening route', pale)
      tracks.push({
        path: v.navigation,
        color: picked ? pale : routeColor(color(v.platform)),
        width: picked ? 4 : 2.5,
      })
    }
    if (layers.Couriers) {
      const capacity = v.capacity != null && v.load != null
        ? t('{{free}}/{{total}} free', { free: v.capacity - v.load, total: v.capacity })
        : ''
      const role = id === linked && current?.link
        ? t(current.link === 'Local proposal' ? 'Proposed courier' : current.link === 'Winning bid' ? 'Winning bid' : 'Assigned')
        : ''
      const label = id.replace(/-Courier0*(\d+)$/, (_, n) => ' ' + t('Courier {{n}}', { n }))
      add('courier', id, v.point, label, color(v.platform), [role, capacity].filter(Boolean).join(' · '))
    }
  }
  for (const [id, p] of Object.entries<Dict>(catalog)) {
    if (platform && p.origin !== platform) continue
    const status = world.parcels[id]?.status
    if (layers['Demand heatmap'] && status && status !== 'future') {
      const age = frame.decision_time_s - p.arrival_s
      if (!meta.settings?.variant_id || (p.parcel_type === 'pickup' && age >= 0 && age <= 600))
        heat.push(p.point)
    }
    if (!layers.Parcels || !status || status === 'future') continue
    if (!pending.includes(status) && selection?.id !== id && !(stage === 4 && frame.details[id])) continue
    const fact = factFor(id)
    add('parcel', id, p.point, p.label.replace(' · #', ' #'), color(p.origin), fact.text, fact.important)
    const vehicle = fact.courier && world.vehicles[fact.courier]
    if (layers.Matches && layers.Couriers && fact.link && vehicle && (!platform || platform === vehicle.platform)) {
      const picked = selection?.id === id || selection?.id === fact.courier
      const tint: Color = fact.link === 'Winning bid' || fact.link === 'Cross-platform match' ? [255, 175, 78] : [132, 238, 181]
      highlights.set(fact.link, tint)
      links.push({
        from: p.point, to: vehicle.point, color: rgb(tint), width: picked ? 3 : 1.5,
        dashed: stage < 4,
      })
    }
  }
  return {
    markers,
    links,
    labels,
    names: geography.map_names?.anchors ?? [],
    repositioning: markers.filter((m) => m.kind === 'courier' && guided.has(m.id)).map((m) => m.point),
    tracks,
    highlights,
    heat,
    synthetic,
    bounds,
    select,
    roads: layers.Roads ? geography.segments : [],
  }
}

function deckLayers({ roads, tracks, heat, synthetic, repositioning }: Scene) {
  return [
    new LineLayer<Segment>({
      id: 'roads',
      data: roads,
      getSourcePosition: (s) => [s[0], s[1]],
      getTargetPosition: (s) => [s[2], s[3]],
      getColor: synthetic ? [103, 140, 176] : roadColor,
      getWidth: synthetic ? 5 : 1,
    }),
    heat.length > 0 &&
      new HeatmapLayer<Point>({
        id: 'demand',
        data: heat,
        getPosition: (d) => d,
        radiusPixels: 36,
        opacity: 0.55,
      }),
    new PathLayer<Track>({
      id: 'routes',
      data: tracks,
      getPath: (d) => d.path,
      getColor: (d) => d.color,
      getWidth: (d) => d.width,
      widthUnits: 'pixels',
    }),
    repositioning.length > 0 &&
      new ScatterplotLayer<Point>({
        id: 'repositioning',
        data: repositioning,
        getPosition: (d) => d,
        radiusUnits: 'pixels',
        getRadius: 18,
        stroked: true,
        filled: false,
        getLineColor: guidedColor,
        getLineWidth: 2,
        lineWidthUnits: 'pixels',
      }),
  ]
}

type SetView = (view: MapView) => void
function MapSurface({
  scene,
  activity,
  pause,
  viewKey,
}: {
  scene: Scene
  activity: Scene['bounds']
  pause: () => void
  viewKey: string
}) {
  const host = useRef<HTMLDivElement>(null)
  const camera = useRef<Camera | null>(null)
  const overlay = useRef<MapboxOverlay | null>(null)
  const [fallback, setFallback] = useState(false)
  const [view, setView] = useState<MapView>()
  const bounds = scene.bounds
  const selected = scene.markers.filter((m) => m.selected)
  const focusLabel =
    selected.length > 1 ? t('Locate parcel and courier') : t('Locate ') + t(selected[0]?.kind)
  function focusBounds(): Scene['bounds'] {
    const [[left, bottom], [right, top]] = bounds
    const xs = selected.map((m) => m.point[0])
    const ys = selected.map((m) => m.point[1])
    const dx = (right - left) / 32,
      dy = (top - bottom) / 32
    return [
      [Math.min(...xs) - dx, Math.min(...ys) - dy],
      [Math.max(...xs) + dx, Math.max(...ys) + dy],
    ]
  }
  const [initialBounds] = useState<Scene['bounds']>(() => {
    const box = new URLSearchParams(location.hash.split('?')[1]).get('bounds')?.split(',').map(Number)
    if (box?.length === 4 && box.every(Number.isFinite)) {
      sessionStorage.removeItem(viewKey)
      return [[box[0],box[1]], [box[2],box[3]]]
    }
    return selected.length && !scene.synthetic ? focusBounds() : bounds
  })
  useEffect(() => {
    if (fallback) return
    const node = host.current!
    if (!document.createElement('canvas').getContext('webgl2')) {
      setFallback(true)
      return
    }
    const saved = JSON.parse(sessionStorage.getItem(viewKey) ?? 'null')
    const map = new maplibregl.Map({
      container: node,
      style: { version: 8, sources: {}, layers: [] },
      attributionControl: false,
      ...(saved?.center ? { center: saved.center, zoom: saved.zoom } : { bounds: initialBounds }),
      fitBoundsOptions: { padding: 55, maxZoom: 19 },
      dragRotate: false,
      pitchWithRotate: false,
      maxPitch: 0,
      renderWorldCopies: false,
    })
    const deck = new MapboxOverlay({ interleaved: false, onError: () => setFallback(true) })
    overlay.current = deck
    map.addControl(deck)
    function moved() {
      setView({
        width: node.clientWidth,
        height: node.clientHeight,
        west: map.getBounds().getWest(),
        east: map.getBounds().getEast(),
        zoom: map.getZoom(),
        project: (point) => {
          const { x, y } = map.project(point)
          return [x, y]
        },
      })
    }
    map.on('move', moved)
    map.on('resize', moved)
    const save = () => {
      sessionStorage.setItem(viewKey, JSON.stringify({ center: map.getCenter(), zoom: map.getZoom() }))
    }
    map.on('moveend', save)
    save()
    moved()
    camera.current = {
      fit: (target) => map.fitBounds(target, { padding: 55, maxZoom: 19, duration: 300 }),
      zoom: (step) => map.zoomTo(map.getZoom() + step, { duration: 180 }),
    }
    const resize = new ResizeObserver(() => map.resize())
    resize.observe(node)
    return () => {
      resize.disconnect()
      map.off('move', moved)
      map.off('resize', moved)
      overlay.current = null
      map.remove()
    }
  }, [initialBounds, fallback, viewKey])
  useEffect(() => {
    overlay.current?.setProps({ layers: deckLayers(scene) })
  }, [scene])
  return (
    <>
      {fallback ? (
        <CanvasSurface scene={scene} camera={camera} setView={setView} viewKey={viewKey} initialBounds={initialBounds} />
      ) : (
        <div ref={host} className="sim-surface" />
      )}
      {view && (
        <MapSymbols
          view={view}
          markers={scene.markers}
          labels={scene.labels}
          links={scene.links}
          names={scene.names}
          synthetic={scene.synthetic}
          select={scene.select}
          pause={pause}
        />
      )}
      <div className="sim-zoom">
        <button title={t('Zoom in')} onClick={() => camera.current?.zoom(1)}>
          <Plus />
        </button>
        <button title={t('Zoom out')} onClick={() => camera.current?.zoom(-1)}>
          <Minus />
        </button>
        <button title={t('Fit network')} onClick={() => camera.current?.fit(bounds)}>
          <Scan />
        </button>
        {!scene.synthetic && (
          <button
            title={t('Fit order locations')}
            aria-label={t('Fit order locations')}
            onClick={() => camera.current?.fit(activity)}
          >
            <Focus />
          </button>
        )}
        {selected.length > 0 && (
          <button title={focusLabel} aria-label={focusLabel} onClick={() => camera.current?.fit(focusBounds())}>
            <LocateFixed />
          </button>
        )}
      </div>
    </>
  )
}

function CanvasSurface({
  scene,
  initialBounds,
  camera,
  setView,
  viewKey,
}: {
  scene: Scene
  initialBounds: Scene['bounds']
  camera: React.RefObject<Camera | null>
  setView: SetView
  viewKey: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [view] = useState<{ lng: number; lat: number; zoom?: number }>(() => {
    const saved = JSON.parse(sessionStorage.getItem(viewKey) ?? 'null')
    return saved?.center ? { ...saved.center, zoom: saved.zoom } : { lng: 0, lat: 0 }
  })
  useEffect(() => {
    const canvas = ref.current!,
      ctx = canvas.getContext('2d')!,
      v = view
    const [[, bottom], [, top]] = scene.bounds
    const lonScale = Math.cos(((top + bottom) * Math.PI) / 360)
    const fitScale = (width: number, height: number) =>
      Math.min(Math.max(1, canvas.clientWidth - 110) / (lonScale * width), Math.max(1, canvas.clientHeight - 110) / height)
    const degrees = 512 / 360
    function fit([[x0, y0], [x1, y1]]: Scene['bounds']) {
      v.lng = (x0 + x1) / 2
      v.lat = (y0 + y1) / 2
      v.zoom = Math.min(19, Math.log2(fitScale(x1 - x0, y1 - y0) * lonScale / degrees))
      draw()
    }
    function draw() {
      if (v.zoom == null) return fit(initialBounds)
      sessionStorage.setItem(viewKey, JSON.stringify({ center: { lng: v.lng, lat: v.lat }, zoom: v.zoom }))
      const w = canvas.clientWidth,
        h = canvas.clientHeight,
        dpr = window.devicePixelRatio
      canvas.width = w * dpr
      canvas.height = h * dpr
      ctx.scale(dpr, dpr)
      const scale = degrees * 2 ** v.zoom
      const { lng, lat } = v
      const X = (a: number) => w / 2 + (a - lng) * scale
      const Y = (b: number) => h / 2 + (lat - b) * scale / lonScale
      ctx.strokeStyle = scene.synthetic ? '#678cb0' : rgb(roadColor)
      ctx.lineWidth = scene.synthetic ? 5 : 1
      ctx.beginPath()
      for (const [a, b, c, d] of scene.roads) {
        const x = X(a),
          y = Y(b),
          u = X(c),
          t = Y(d)
        if ((x < 0 && u < 0) || (x > w && u > w) || (y < 0 && t < 0) || (y > h && t > h)) continue
        ctx.moveTo(x, y)
        ctx.lineTo(u, t)
      }
      ctx.stroke()
      for (const [a, b] of scene.heat) {
        const x = X(a),
          y = Y(b),
          g = ctx.createRadialGradient(x, y, 0, x, y, 33)
        g.addColorStop(0, '#ff875b38')
        g.addColorStop(1, '#ff875b00')
        ctx.fillStyle = g
        ctx.fillRect(x - 33, y - 33, 66, 66)
      }
      for (const t of scene.tracks) {
        ctx.strokeStyle = rgb(t.color)
        ctx.lineWidth = t.width
        ctx.beginPath()
        for (const [a, b] of t.path) ctx.lineTo(X(a), Y(b))
        ctx.stroke()
      }
      ctx.strokeStyle = rgb(guidedColor)
      ctx.lineWidth = 2
      for (const [a, b] of scene.repositioning) {
        ctx.beginPath()
        ctx.arc(X(a), Y(b), 18, 0, Math.PI * 2)
        ctx.stroke()
      }
      setView({ width: w, height: h, zoom: v.zoom, west: lng - w / 2 / scale, east: lng + w / 2 / scale,
        project: ([a, b]) => [X(a), Y(b)] })
    }
    function zoom(step: number) {
      v.zoom = Math.min(22, Math.max(0, v.zoom! + step))
      draw()
    }
    camera.current = { zoom, fit }
    canvas.onpointerdown = (e) => {
      canvas.setPointerCapture(e.pointerId)
    }
    canvas.onpointermove = (e) => {
      if (canvas.hasPointerCapture(e.pointerId)) {
        const scale = degrees * 2 ** v.zoom!
        v.lng -= e.movementX / scale
        v.lat += e.movementY * lonScale / scale
        draw()
      }
    }
    canvas.onwheel = (e) => {
      e.preventDefault()
      zoom(e.deltaY > 0 ? -0.25 : 0.25)
    }
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    draw()
    return () => observer.disconnect()
  }, [scene, camera, setView, viewKey, view, initialBounds])
  return <canvas ref={ref} className="sim-surface" aria-label={t('Network map')} />
}

type MapProps = {
  viewKey: string
  shared: Dict
  frame: Dict
  stage: number
  selection?: Entity
  select: Scene['select']
  pause: () => void
}
export default function SimulationMap({ shared, frame, stage, selection, select, pause, viewKey }: MapProps) {
  const [saved] = useState(() => JSON.parse(sessionStorage.getItem(viewKey + '/layers') ?? 'null'))
  const [layers, setLayers] = useState<typeof layerDefaults>(saved?.layers ?? layerDefaults)
  const [open, setOpen] = useState<'layers' | 'labels'>()
  const [labels, setLabels] = useState<LabelSettings>(saved?.labels ?? defaultLabels)
  const [platform, setPlatform] = useState<string>(saved?.platform ?? '')
  useEffect(() => {
    sessionStorage.setItem(viewKey + '/layers', JSON.stringify({ layers, platform, labels }))
  }, [layers, platform, viewKey, labels])
  const tools = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!tools.current?.contains(event.target as Node)) setOpen(undefined)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        tools.current?.querySelector<HTMLButtonElement>('[aria-expanded=true]')?.focus()
        setOpen(undefined)
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const activity = useMemo(() => extent(shared, true), [shared])
  const bounds = useMemo(() => extent(shared), [shared])
  const language = locale()
  const scene = useMemo(
    () => buildScene(shared, frame, stage, selection, layers, labels, platform, bounds, select),
    [shared, frame, stage, selection, layers, labels, platform, bounds, select, language],
  )
  const names = shared.geography.map_names
  const selectedLayer = legend.find(([kind]) => kind === selection?.kind)?.[1]
  const hidden = selectedLayer && (!layers[selectedLayer] || (platform && !scene.markers.some((m) => m.primary)))
  return (
    <div className="sim-map">
      <MapSurface scene={scene} activity={activity} pause={pause} viewKey={viewKey} />
      <div className="sim-map-tools" ref={tools}>
        <button onClick={() => setOpen(open === 'layers' ? undefined : 'layers')} aria-expanded={open === 'layers'}>
          {open === 'layers' ? <X /> : <Layers />}
          {t('Layers')}
        </button>
        <button onClick={() => setOpen(open === 'labels' ? undefined : 'labels')} aria-expanded={open === 'labels'}>
          {open === 'labels' ? <X /> : <Tags />}
          {t('Labels')}
        </button>
        <select value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label={t('Map platform')}>
          <option value="">{t('All platforms')}</option>
          {shared.meta.platforms.map((id: string) => (
            <option key={id}>{id}</option>
          ))}
        </select>
        {hidden && (
          <button onClick={() => {
            setLayers({ ...layers, [selectedLayer]: true })
            setPlatform('')
          }}>{t('Show selection')}</button>
        )}
        {open === 'layers' && (
          <div className="sim-layer-list">
            {Object.entries(layers).map(([key, value]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={value}
                  onChange={() => setLayers({ ...layers, [key]: !value })}
                />
                {key === 'Demand heatmap' && shared.meta.settings?.variant_id
                  ? t('Pickup heatmap · 10 min')
                  : t(key)}
              </label>
            ))}
          </div>
        )}
        {open === 'labels' && (
          <div className="sim-layer-list sim-label-options">
            <select
              aria-label={t('Label density')}
              value={labels.mode}
              onChange={(e) => setLabels({ ...labels, mode: e.target.value as LabelSettings['mode'] })}
            >
              <option value="auto">{t('Automatic')}</option>
              <option value="selected">{t('Selection only')}</option>
              <option value="more">{t('Show more labels')}</option>
            </select>
            {([['geography', 'Place and road names'], ['entities', 'Entity IDs'], ['decisions', 'Stage facts']] as const).map(([key, title]) => (
              <label key={key}>
                <input type="checkbox" checked={labels[key]} disabled={key === 'geography' && !names}
                  onChange={() => setLabels({ ...labels, [key]: !labels[key] })} />
                {t(title)}
              </label>
            ))}
            <small>{names ? [names.source, names.attribution, ...names.languages.map((lang: string) => lang === 'local' ? t('Original names') : lang)].filter(Boolean).join(' · ') : t('No geographic names recorded.')}</small>
          </div>
        )}
      </div>
      {labels.geography && names?.attribution && labels.mode !== 'selected' && (
        <small className="map-credit">{names.attribution}</small>
      )}
      <div className="sim-map-key">
        {legend.map(([kind, key, label]) => (
          <button
            key={key}
            className="map-key-role"
            aria-pressed={layers[key]}
            title={(layers[key] ? t('Hide ') : t('Show ')) + t(key).toLowerCase()}
            onClick={() => setLayers({ ...layers, [key]: !layers[key] })}
          >
            <Glyph kind={kind} />
            {t(label)}
          </button>
        ))}
        {Array.from(scene.highlights, ([label, color]) => (
          <span key={label}>
            <i style={label === 'Local proposal' || label === 'Winning bid'
              ? { borderTop: '2px dashed ' + rgb(color) }
              : { background: rgb(color) }} />
            {t(label)}
            {label === 'Repositioning' && ' · ' + scene.repositioning.length}
          </span>
        ))}
        {shared.meta.platforms.map((id: string) => (
          <button
            key={id}
            title={t('Inspect ') + id}
            aria-pressed={selection?.kind === 'platform' && selection.id === id}
            onClick={() => select({ kind: 'platform', id })}
          >
            <i style={{ background: platformColor(id, shared.meta.platforms) }} />
            {id}
          </button>
        ))}
      </div>
    </div>
  )
}

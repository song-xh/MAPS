import { t } from './i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Focus, Layers, LocateFixed, Minus, Plus, Scan, X } from 'lucide-react'
import maplibregl from 'maplibre-gl'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { LineLayer, PathLayer, ScatterplotLayer } from '@deck.gl/layers'
import { HeatmapLayer } from '@deck.gl/aggregation-layers'
import type { Color } from '@deck.gl/core'
import type { Dict } from './api'
import { Glyph, MapSymbols, type MapView, type Marker } from './MapSymbols'
import { platformColor } from './platforms'
import './simulationMap.css'

export type Entity = { kind: 'parcel' | 'courier' | 'platform' | 'station'; id: string }
type Point = [number, number]
type Segment = [number, number, number, number]
type Track = { path: Point[]; color: Color; width: number }
type Scene = {
  markers: Marker[]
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

// Show separately selectable entities at the two shared synthetic road nodes.
function spread(markers: Marker[]) {
  const groups = new Map<string, Marker[]>()
  for (const m of markers) {
    if (m.kind === 'station') continue
    const key = m.point.join(',') + m.kind
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(m)
  }
  for (const group of groups.values())
    group.forEach((m, i) => {
      const ring = Math.floor(i / 14)
      const angle = (2 * Math.PI * (i % 14)) / Math.min(14, group.length - 14 * ring) - Math.PI / 2
      const radius = (m.kind === 'courier' ? 0.000105 : 0.000194) + ring * 0.000067
      m.point = [m.point[0] + radius * Math.cos(angle), m.point[1] + radius * 0.86 * Math.sin(angle)]
    })
}

export function parcelCourier(frame: Dict, stage: number, id: string): string | undefined {
  const state = (stage === 4 ? frame.after : frame.before).parcels[id]
  const detail = frame.details[id]
  if (state?.vehicle_id) return state.vehicle_id
  if (stage >= 3 && detail?.awards?.length) return frame.after.parcels[id]?.vehicle_id
  if (stage >= 2) return localCourier(detail)
}

function localCourier(detail?: Dict) {
  if (!detail?.local_matches?.length) return
  const validation = detail.evidence?.find((e: Dict) => e.kind === 'local_validation')
  if (validation?.rejected || (detail.outcome && detail.outcome !== 'local_committed')) return
  return validation?.vehicle_id ?? detail.local_matches[0].vehicle_id
}

function buildScene(
  shared: Dict,
  frame: Dict,
  stage: number,
  selection: Entity | undefined,
  layers: typeof layerDefaults,
  platform: string,
  bounds: Scene['bounds'],
  select: Scene['select'],
): Scene {
  const { geography, catalog, meta } = shared
  const synthetic = meta.dataset === 'synthetic'
  const world = stage === 4 ? frame.after : frame.before
  const linked = selection?.kind === 'parcel' ? parcelCourier(frame, stage, selection.id) : undefined
  const markers: Marker[] = [],
    tracks: Track[] = [],
    heat: Point[] = []
  const highlights = new Map<string, Color>()
  const guided = new Set<string>()
  if (stage === 4 && layers.Couriers && meta.settings?.reposition) {
    for (const e of frame.events) {
      if (e.type === 'reposition' && (!platform || e.platform_id === platform)) guided.add(e.vehicle_id)
    }
    if (guided.size) highlights.set('Repositioning', guidedColor)
  }
  const color = (id: string) => platformColor(id, meta.platforms)
  const add = (kind: Marker['kind'], id: string, point: Point, label: string, tint: string) => {
    markers.push({
      kind,
      id,
      point,
      label,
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
    if (layers.Couriers) add('courier', id, v.point, id, color(v.platform))
  }
  for (const [id, p] of Object.entries<Dict>(catalog)) {
    if (platform && p.origin !== platform) continue
    const status = world.parcels[id]?.status
    if (layers['Demand heatmap'] && status && status !== 'future') {
      const age = frame.decision_time_s - p.arrival_s
      if (!meta.settings?.variant_id || (p.parcel_type === 'pickup' && age >= 0 && age <= 600))
        heat.push(p.point)
    }
    if (layers.Parcels && (pending.includes(status) || (selection?.id === id && status !== 'future')))
      add('parcel', id, p.point, p.label, color(p.origin))
  }
  if (synthetic) spread(markers)
  // Couriers from different platforms can start at the same station.
  if (selection) markers.sort((a, b) => Number(a.selected) - Number(b.selected))
  if (layers.Matches && stage >= 2) {
    const positions = new Map(markers.map((m) => [m.id, m.point]))
    for (const [pid, d] of Object.entries<Dict>(frame.details)) {
      if (!catalog[pid] || (platform && catalog[pid].origin !== platform)) continue
      const cross = stage >= 3 && d.awards?.length
      const vid = cross ? frame.after.parcels[pid]?.vehicle_id : localCourier(d)
      if (vid && world.vehicles[vid]) {
        const picked = selection?.id === pid || selection?.id === vid
        const tint: Color = cross ? [255, 175, 78] : [132, 238, 181]
        if (picked) highlights.set(cross ? 'Cross-platform match' : 'Local match', tint)
        tracks.push({
          path: [positions.get(pid) ?? catalog[pid].point, positions.get(vid) ?? world.vehicles[vid].point],
          color: tint,
          width: picked ? 4 : 1.5,
        })
      }
    }
  }
  return {
    markers,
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
  function focusSelection() {
    const [[left, bottom], [right, top]] = bounds
    const xs = selected.map((m) => m.point[0])
    const ys = selected.map((m) => m.point[1])
    const dx = (right - left) / 16,
      dy = (top - bottom) / 16
    camera.current?.fit([
      [Math.min(...xs) - dx, Math.min(...ys) - dy],
      [Math.max(...xs) + dx, Math.max(...ys) + dy],
    ])
  }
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
      ...(saved?.center ? { center: saved.center, zoom: saved.zoom } : { bounds }),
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
        project: (point) => {
          const { x, y } = map.project(point)
          return [x, y]
        },
      })
    }
    map.on('move', moved)
    map.on('moveend', () => {
      sessionStorage.setItem(viewKey, JSON.stringify({ center: map.getCenter(), zoom: map.getZoom() }))
    })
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
      overlay.current = null
      map.remove()
    }
  }, [bounds, fallback, viewKey])
  useEffect(() => {
    overlay.current?.setProps({ layers: deckLayers(scene) })
  }, [scene])
  return (
    <>
      {fallback ? (
        <CanvasSurface scene={scene} camera={camera} setView={setView} viewKey={viewKey} />
      ) : (
        <div ref={host} className="sim-surface" />
      )}
      {view && (
        <MapSymbols
          view={view}
          markers={scene.markers}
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
          <button title={focusLabel} aria-label={focusLabel} onClick={focusSelection}>
            <LocateFixed />
          </button>
        )}
      </div>
    </>
  )
}

function CanvasSurface({
  scene,
  camera,
  setView,
  viewKey,
}: {
  scene: Scene
  camera: React.RefObject<Camera | null>
  setView: SetView
  viewKey: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [view] = useState<{ x: number; y: number; z: number }>(() => {
    const saved = JSON.parse(sessionStorage.getItem(viewKey) ?? 'null')
    return saved?.z ? saved : { x: 0, y: 0, z: 1 }
  })
  useEffect(() => {
    const canvas = ref.current!,
      ctx = canvas.getContext('2d')!,
      v = view
    const [[left, bottom], [right, top]] = scene.bounds
    const lonScale = Math.cos(((top + bottom) * Math.PI) / 360)
    const fitScale = (width: number, height: number) =>
      Math.min((canvas.clientWidth - 110) / (lonScale * width), (canvas.clientHeight - 110) / height)
    function draw() {
      sessionStorage.setItem(viewKey, JSON.stringify(v))
      const w = canvas.clientWidth,
        h = canvas.clientHeight,
        dpr = window.devicePixelRatio
      canvas.width = w * dpr
      canvas.height = h * dpr
      ctx.scale(dpr, dpr)
      const scale = v.z * fitScale(right - left, top - bottom)
      const X = (a: number) => w / 2 + v.x + (a - (left + right) / 2) * scale * lonScale
      const Y = (b: number) => h / 2 + v.y + ((top + bottom) / 2 - b) * scale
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
      setView({ width: w, height: h, project: ([a, b]) => [X(a), Y(b)] })
    }
    function zoom(step: number) {
      const z = Math.min(64, Math.max(0.35, v.z * 2 ** step))
      v.x *= z / v.z
      v.y *= z / v.z
      v.z = z
      draw()
    }
    camera.current = {
      zoom,
      fit: ([[x0, y0], [x1, y1]]) => {
        const scale = fitScale(x1 - x0, y1 - y0)
        v.z = scale / fitScale(right - left, top - bottom)
        v.x = ((left + right - x0 - x1) / 2) * scale * lonScale
        v.y = ((y0 + y1 - bottom - top) / 2) * scale
        draw()
      },
    }
    canvas.onpointerdown = (e) => {
      canvas.setPointerCapture(e.pointerId)
    }
    canvas.onpointermove = (e) => {
      if (canvas.hasPointerCapture(e.pointerId)) {
        v.x += e.movementX
        v.y += e.movementY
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
  }, [scene, camera, setView, viewKey, view])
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
  const [open, setOpen] = useState(false)
  const [platform, setPlatform] = useState<string>(saved?.platform ?? '')
  useEffect(() => {
    sessionStorage.setItem(viewKey + '/layers', JSON.stringify({ layers, platform }))
  }, [layers, platform, viewKey])
  const tools = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!tools.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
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
  const scene = useMemo(
    () => buildScene(shared, frame, stage, selection, layers, platform, bounds, select),
    [shared, frame, stage, selection, layers, platform, bounds, select],
  )
  return (
    <div className="sim-map">
      <MapSurface scene={scene} activity={activity} pause={pause} viewKey={viewKey} />
      <div className="sim-map-tools" ref={tools}>
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <X /> : <Layers />}
          {t('Layers')}
        </button>
        <select value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label={t('Map platform')}>
          <option value="">{t('All platforms')}</option>
          {shared.meta.platforms.map((id: string) => (
            <option key={id}>{id}</option>
          ))}
        </select>
        {open && (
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
      </div>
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
            <i style={{ background: rgb(color) }} />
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

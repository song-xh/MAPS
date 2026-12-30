import { useEffect, useMemo, useRef, useState } from 'react'
import { Layers, LocateFixed, Minus, Plus, Scan, X } from 'lucide-react'
import maplibregl from 'maplibre-gl'
import { MapboxOverlay } from '@deck.gl/mapbox'
import { LineLayer, PathLayer, ScatterplotLayer, TextLayer } from '@deck.gl/layers'
import { HeatmapLayer } from '@deck.gl/aggregation-layers'
import type { Color } from '@deck.gl/core'
import type { Dict } from './api'

export type Entity = { kind: 'parcel' | 'courier' | 'platform' | 'station'; id: string }
type Point = [number, number]
type Segment = [number, number, number, number]
type Marker = Entity & { point: Point; color: Color; label: string; selected: boolean }
type Track = { path: Point[]; color: Color; width: number }
type Scene = {
  markers: Marker[]
  tracks: Track[]
  highlights: Map<string, Color>
  roads: Segment[]
  heat: Point[]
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
const palette: Color[] = [
  [68, 211, 215],
  [255, 178, 83],
  [177, 146, 255],
  [250, 120, 150],
  [108, 173, 255],
  [138, 222, 133],
  [246, 219, 105],
  [247, 145, 91],
  [118, 228, 185],
  [234, 146, 231],
  [110, 196, 255],
  [220, 237, 143],
  [255, 153, 152],
  [137, 147, 251],
  [150, 227, 247],
  [253, 181, 225],
]
const rgb = (color: Color) => 'rgb(' + color.slice(0, 3).join(',') + ')'
const pending = ['waiting', 'cross_pool', 'public_this_step']
const pale: Color = [237, 245, 255]
const roadColor: Color = [66, 88, 113]

function extent(shared: Dict): [Point, Point] {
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
  for (const s of shared.geography.stations) include(s.point)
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
  if (stage >= 2) return detail?.local_matches?.[0]?.vehicle_id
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
  const color = (id: string) => palette[Math.max(0, meta.platforms.indexOf(id)) % palette.length]
  const add = (kind: Entity['kind'], id: string, point: Point, label: string, tint: Color) => {
    markers.push({
      kind,
      id,
      point,
      label,
      color: tint,
      selected: (selection?.kind === kind && selection.id === id) || (kind === 'courier' && linked === id),
    })
  }
  if (layers.Stations) for (const s of geography.stations) add('station', s.id, s.point, s.id, pale)
  for (const [id, v] of Object.entries<Dict>(world.vehicles)) {
    if (platform && v.platform !== platform) continue
    const picked = linked === id || selection?.id === id
    if (layers.Routes && v.navigation?.length > 1) {
      if (picked) highlights.set(stage === 4 ? 'Route' : 'Opening route', pale)
      tracks.push({ path: v.navigation, color: picked ? pale : color(v.platform), width: picked ? 4 : 2 })
    }
    if (layers.Couriers) add('courier', id, v.point, id, color(v.platform))
  }
  for (const [id, p] of Object.entries<Dict>(catalog)) {
    if (platform && p.origin !== platform) continue
    const status = world.parcels[id]?.status
    if (layers['Demand heatmap'] && status && status !== 'future') heat.push(p.point)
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
      const vid = cross ? frame.after.parcels[pid]?.vehicle_id : d.local_matches?.[0]?.vehicle_id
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
  return { markers, tracks, highlights, heat, synthetic, bounds, select, roads: layers.Roads ? geography.segments : [] }
}

function deckLayers({ roads, tracks, markers, heat, synthetic }: Scene) {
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
    new ScatterplotLayer<Marker>({
      id: 'focus',
      data: markers.filter((m) => m.selected),
      getPosition: (d) => d.point,
      radiusUnits: 'pixels',
      getRadius: 15,
      stroked: true,
      lineWidthUnits: 'pixels',
      getLineWidth: 2,
      getLineColor: pale,
      getFillColor: [255, 255, 255, 50],
    }),
    new ScatterplotLayer<Marker>({
      id: 'parcels',
      data: markers.filter((m) => m.kind === 'parcel'),
      getPosition: (d) => d.point,
      getFillColor: (d) => d.color,
      getLineColor: pale,
      stroked: true,
      getLineWidth: 1,
      lineWidthUnits: 'pixels',
      radiusUnits: 'pixels',
      getRadius: synthetic ? 7 : 5,
      pickable: true,
    }),
    new TextLayer<Marker>({
      id: 'facilities',
      data: markers.filter((m) => m.kind !== 'parcel'),
      getPosition: (d) => d.point,
      getText: (d) => (d.kind === 'station' ? '◆' : '■'),
      getColor: (d) => d.color,
      getSize: synthetic ? 23 : 15,
      pickable: true,
      fontFamily: 'Arial',
      characterSet: 'auto',
    }),
    synthetic &&
      new TextLayer<Marker>({
        id: 'labels',
        data: markers.filter((m) => m.kind === 'station'),
        getPosition: (d) => d.point,
        getText: (d) => d.label,
        getColor: pale,
        getSize: 13,
        getPixelOffset: [0, 20],
        characterSet: 'auto',
      }),
  ]
}

function MapSurface({ scene }: { scene: Scene }) {
  const host = useRef<HTMLDivElement>(null)
  const camera = useRef<Camera | null>(null)
  const overlay = useRef<MapboxOverlay | null>(null)
  const [fallback, setFallback] = useState(false)
  const [viewport, setViewport] = useState<maplibregl.LngLatBounds>()
  const bounds = scene.bounds
  const selected = scene.markers.filter((m) => m.selected)
  const focusLabel = selected.length > 1 ? 'Locate parcel and courier' : 'Locate ' + selected[0]?.kind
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
    const map = new maplibregl.Map({
      container: node,
      style: { version: 8, sources: {}, layers: [] },
      attributionControl: false,
      bounds,
      fitBoundsOptions: { padding: 55, maxZoom: 19 },
      dragRotate: false,
      renderWorldCopies: false,
    })
    const deck = new MapboxOverlay({ interleaved: false, onError: () => setFallback(true) })
    overlay.current = deck
    map.addControl(deck)
    function moved() {
      setViewport(map.getBounds())
    }
    map.on('moveend', moved)
    moved()
    camera.current = {
      fit: (target) => map.fitBounds(target, { padding: 55, maxZoom: 19, duration: 300 }),
      zoom: (step) => map.zoomTo(map.getZoom() + step, { duration: 180 }),
    }
    const resize = new ResizeObserver(() => map.resize())
    resize.observe(node)
    return () => {
      resize.disconnect()
      map.off('moveend', moved)
      overlay.current = null
      map.remove()
    }
  }, [bounds, fallback])
  useEffect(() => {
    overlay.current?.setProps({
      layers: deckLayers(
        viewport ? { ...scene, markers: scene.markers.filter((m) => viewport.contains(m.point)) } : scene,
      ),
      getTooltip: ({ object }) => object?.label,
      onClick: ({ object }) => {
        if (object) scene.select({ kind: object.kind, id: object.id })
      },
    })
  }, [scene, viewport])
  return (
    <>
      {fallback ? <CanvasSurface scene={scene} camera={camera} /> : <div ref={host} className="sim-surface" />}
      <div className="sim-zoom">
        <button title="Zoom in" onClick={() => camera.current?.zoom(1)}>
          <Plus />
        </button>
        <button title="Zoom out" onClick={() => camera.current?.zoom(-1)}>
          <Minus />
        </button>
        <button title="Fit network" onClick={() => camera.current?.fit(bounds)}>
          <Scan />
        </button>
        {selected.length > 0 && (
          <button title={focusLabel} aria-label={focusLabel} onClick={focusSelection}>
            <LocateFixed />
          </button>
        )}
      </div>
    </>
  )
}

function CanvasSurface({ scene, camera }: { scene: Scene; camera: React.RefObject<Camera | null> }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const view = useRef({ x: 0, y: 0, z: 1 })
  useEffect(() => {
    const canvas = ref.current!,
      ctx = canvas.getContext('2d')!,
      v = view.current
    const [[left, bottom], [right, top]] = scene.bounds
    const lonScale = Math.cos(((top + bottom) * Math.PI) / 360)
    const fitScale = (width: number, height: number) =>
      Math.min((canvas.clientWidth - 110) / (lonScale * width), (canvas.clientHeight - 110) / height)
    let hits: { x: number; y: number; m: Marker }[] = []
    function draw() {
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
      hits = []
      for (const m of scene.markers) {
        const x = X(m.point[0]),
          y = Y(m.point[1]),
          r = scene.synthetic ? 7 : 5
        if (x < -r || y < -r || x > w + r || y > h + r) continue
        hits.push({ x, y, m })
        ctx.fillStyle = rgb(m.color)
        ctx.strokeStyle = 'white'
        ctx.lineWidth = 1
        if (m.selected) {
          ctx.beginPath()
          ctx.arc(x, y, 15, 0, 2 * Math.PI)
          ctx.lineWidth = 2
          ctx.stroke()
        }
        if (m.kind === 'parcel') {
          ctx.beginPath()
          ctx.arc(x, y, r, 0, 2 * Math.PI)
          ctx.fill()
          ctx.stroke()
        } else {
          ctx.save()
          ctx.translate(x, y)
          if (m.kind === 'station') ctx.rotate(Math.PI / 4)
          ctx.fillRect(-r, -r, 2 * r, 2 * r)
          ctx.restore()
          if (m.kind === 'station' && scene.synthetic) {
            ctx.font = '13px Inter, sans-serif'
            ctx.textAlign = 'center'
            ctx.fillText(m.label, x, y + 24)
          }
        }
      }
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
    let drag = 0
    const hit = (e: MouseEvent) => {
      for (let i = hits.length - 1; i >= 0; i--) {
        const p = hits[i]
        if (Math.hypot(e.offsetX - p.x, e.offsetY - p.y) < 10) return p
      }
    }
    canvas.onpointerdown = (e) => {
      drag = 0
      canvas.setPointerCapture(e.pointerId)
    }
    canvas.onpointermove = (e) => {
      if (canvas.hasPointerCapture(e.pointerId)) {
        drag += Math.abs(e.movementX) + Math.abs(e.movementY)
        v.x += e.movementX
        v.y += e.movementY
        draw()
      } else canvas.title = hit(e)?.m.label ?? ''
    }
    canvas.onclick = (e) => {
      const p = hit(e)
      if (p && drag < 5) scene.select({ kind: p.m.kind, id: p.m.id })
    }
    canvas.onwheel = (e) => {
      e.preventDefault()
      zoom(e.deltaY > 0 ? -0.25 : 0.25)
    }
    const observer = new ResizeObserver(draw)
    observer.observe(canvas)
    draw()
    return () => observer.disconnect()
  }, [scene, camera])
  return <canvas ref={ref} className="sim-surface" aria-label="Network map" />
}

type MapProps = { shared: Dict; frame: Dict; stage: number; selection?: Entity; select: Scene['select'] }
export default function SimulationMap({ shared, frame, stage, selection, select }: MapProps) {
  const [layers, setLayers] = useState(layerDefaults)
  const [open, setOpen] = useState(false)
  const [platform, setPlatform] = useState('')
  const bounds = useMemo(() => extent(shared), [shared])
  const scene = useMemo(
    () => buildScene(shared, frame, stage, selection, layers, platform, bounds, select),
    [shared, frame, stage, selection, layers, platform, bounds, select],
  )
  return (
    <div className="sim-map">
      <MapSurface scene={scene} />
      <div className="sim-map-tools">
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <X /> : <Layers />}Layers
        </button>
        <select value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Map platform">
          <option value="">All platforms</option>
          {shared.meta.platforms.map((id: string) => (
            <option key={id}>{id}</option>
          ))}
        </select>
        {open && (
          <div className="sim-layer-list">
            {Object.entries(layers).map(([key, value]) => (
              <label key={key}>
                <input type="checkbox" checked={value} onChange={() => setLayers({ ...layers, [key]: !value })} />
                {key}
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="sim-map-key">
        <span>◆ Station</span>
        <span>■ Courier</span>
        <span>● Parcel</span>
        {Array.from(scene.highlights, ([label, color]) => (
          <span key={label}><i style={{ background: rgb(color) }} />{label}</span>
        ))}
        {shared.meta.platforms.map((id: string, i: number) => (
          <button key={id} onClick={() => select({ kind: 'platform', id })}>
            <i style={{ background: rgb(palette[i % palette.length]) }} />
            {id}
          </button>
        ))}
      </div>
    </div>
  )
}

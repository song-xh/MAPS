import { locale, t } from './i18n'
import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { Entity } from './simulationMap'

type Point = [number, number]
export type Marker = {
  kind: 'parcel' | 'courier' | 'station'
  id: string
  point: Point
  color: string
  label: string
  fact: string
  important: boolean
  primary: boolean
  selected: boolean
}
export type MapView = {
  width: number; height: number; west: number; east: number; zoom: number
  project: (point: Point) => Point
}
export type MapLink = { from: Point; to: Point; color: string; width: number; dashed: boolean }
export type NameAnchor = { point: Point; kind: 'place' | 'major' | 'road'; name?: string; en?: string; zh?: string }
export type LabelSettings = {
  mode: 'auto' | 'selected' | 'more'
  geography: boolean
  entities: boolean
  decisions: boolean
}

export function Glyph({ kind }: { kind: Marker['kind'] }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 32 32"
      strokeLinejoin="round"
      strokeLinecap="round"
      fill="currentColor"
    >
      {kind === 'courier' ? (
        <>
          <path d="M4 29v-4q0-6 8-8h8q8 2 8 8v4Z" stroke="white" strokeWidth="1.8" />
          <path d="M12 17l4 6 4-6M9 25v4m14-4v4" stroke="#fff" strokeWidth="1.8" fill="none" />
          <path d="M9.8 10q0 9 6.2 9t6.2-9Z" fill="#fff" stroke="#163153" strokeWidth="1.4" />
          <path d="M8 11Q8 3 15 3h2q6 0 7 6l3 2H8Z" stroke="white" strokeWidth="1.8" />
          <path d="M11 11h15" stroke="#163153" strokeWidth="1.5" />
        </>
      ) : kind === 'parcel' ? (
        <>
          <path d="m16 2 13 6.5v15L16 30 3 23.5v-15Z" stroke="white" strokeWidth="2" />
          <path d="M3 8.5 16 15l13-6.5L16 2Z" fill="#fff" opacity=".24" />
          <path d="M16 15v15l13-6.5v-15Z" fill="#10274a" opacity=".22" />
          <path d="M3 8.5 16 15l13-6.5M16 15v14" stroke="white" strokeWidth="1.8" fill="none" />
          <path d="m8 6 13 6.5V18l3-1.5V11L11 4.5Z" fill="#fff" />
        </>
      ) : (
        <>
          <path d="M3 12 16 4l13 8v16H3Z" fill="#1a324c" stroke="currentColor" strokeWidth="3" />
          <path d="M10 27V15h12v12m-12-6h12" fill="none" stroke="currentColor" strokeWidth="3" />
        </>
      )}
    </svg>
  )
}

type Group = { members: Marker[]; x: number; y: number; dx: number; dy: number }

// Group in screen space so zooming in separates nearby stops without changing the road coordinates.
function layout(markers: Marker[], view: MapView) {
  const groups: Group[] = []
  const dense = markers.filter((m) => m.kind !== 'station').length > 60
  for (const m of markers) {
    const [x, y] = view.project(m.point)
    if (x < 0 || x > view.width || y < 0 || y > view.height) continue
    const radius = m.kind === 'station' ? (view.zoom < 12 ? 56 : 28) : dense ? 39 : 14
    const group =
      !m.selected &&
      groups.find((g) => {
        const first = g.members[0]
        return (
          first.kind === m.kind &&
          !first.selected &&
          (dense || first.color === m.color) &&
          Math.abs(g.x - x) < radius &&
          Math.abs(g.y - y) < radius
        )
      })
    if (group) group.members.push(m)
    else groups.push({ members: [m], x, y, dx: 0, dy: 0 })
  }
  const placed: Group[] = []
  const rank = ({ members: [m] }: Group) => m.primary ? 0 : m.selected ? 1 : m.kind === 'station' ? 3 : 2
  groups.sort((a, b) => rank(a) - rank(b))
  for (const g of groups) {
    const clear = (dx: number, dy: number) =>
      placed.every((p) => {
        const spacing = g.members[0].selected || p.members[0].selected ? 47 : dense ? 38 : 31
        return Math.hypot(g.x + dx - p.x - p.dx, g.y + dy - p.y - p.dy) >= spacing
      })
    const fits = (x: number, y: number) =>
      x > 16 && y > 16 && x < view.width - 16 && y < view.height - 16 &&
      !(x < 334 && y < 64) && !(x > view.width - 68 && y < 193) && y < view.height - 65
    if (!clear(0, 0) || !fits(g.x, g.y)) {
      for (let i = 0; i < 32; i++) {
        const angle = (i * Math.PI) / 4
        const distance = i < 8 ? (dense ? 41 : 34) : 28 + 26 * Math.floor(i / 8)
        const dx = Math.round(distance * Math.cos(angle)),
          dy = Math.round(distance * Math.sin(angle))
        if (!fits(g.x + dx, g.y + dy)) continue
        if (clear(dx, dy)) {
          g.dx = dx
          g.dy = dy
          break
        }
      }
    }
    placed.push(g)
  }
  return groups
}

const roles = { courier: 'Courier', station: 'Station', parcel: 'Parcel' }

type Box = { left: number; top: number; width: number; height: number }
type Label = Box & { text: string }

function labelLayout(groups: Group[], view: MapView, settings: LabelSettings, names: NameAnchor[], preview: string) {
  const { width, height, zoom } = view
  const occupied: Box[] = [
    { left: 0, top: 0, width: 330, height: 55 },
    { left: width - 55, top: 0, width: 55, height: 188 },
    { left: 0, top: height - 62, width, height: 62 },
    ...groups.map(({ x, y, dx, dy, members }) => {
      const r = members[0].selected || members.length > 1 ? 20 : members[0].kind === 'station' ? 9 : 15
      return { left: x + dx - r, top: y + dy - r, width: r * 2, height: r * 2 }
    }),
  ]
  const clear = (a: Box) =>
    a.left >= 5 && a.top >= 5 && a.left + a.width <= width - 5 && a.top + a.height <= height - 5 &&
    occupied.every((b) => a.left + a.width + 2 <= b.left || a.left >= b.left + b.width + 2 ||
      a.top + a.height + 2 <= b.top || a.top >= b.top + b.height + 2)
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.font = '600 11px "Inter Variable", system-ui, sans-serif'
  const measure = (text: string) => Math.ceil(ctx.measureText(text).width) + 19
  const more = settings.mode === 'more'
  const limit = Math.max(3, Math.floor((width * height) / (more ? 8500 : 17500)))
  const labels = new Map<Marker, Label>()
  const streets: (Label & { kind: NameAnchor['kind'] })[] = []
  const show = (g: Group) => {
    const m = g.members[0]
    const active = m.id === preview || m.selected
    if (!active && (settings.mode === 'selected' || labels.size + streets.length >= limit)) return
    const text = g.members.length > 1 ? t('{{count}} nearby {{entities}}', {
      count: g.members.length, entities: t(roles[m.kind] + 's').toLowerCase(),
    }) : [settings.entities && m.label, settings.decisions && m.fact].filter(Boolean).join(' · ')
    if (!text || (g.members.length > 1 && m.id !== preview)) return
    const x = g.x + g.dx, y = g.y + g.dy
    const max = Math.min(width - 12, active ? 320 : 200, measure(text))
    for (const w of active ? [max, Math.min(max, 152)] : [max]) {
      const center = Math.max(6, Math.min(width - w - 6, x - w / 2))
      const positions = [[center, y - 49], [center, y + 25], [x + 25, y - 12], [x - w - 25, y - 12],
        [center + w / 4, y - 49], [center - w / 4, y - 49], [center + w / 4, y + 25], [center - w / 4, y + 25],
        [x + 8, y - 49], [x - w - 8, y + 25], [x + 8, y + 25], [x - w - 8, y - 49]]
      if (active) for (const offset of [55, 85, 115]) {
        for (const top of [y - 12, y - 42, y + 18]) positions.push([x + offset, top], [x - w - offset, top])
      }
      if (m.selected) for (const shift of [-55, 55, -80, 80])
        positions.push([center + shift, y - 77], [center + shift, y + 52])
      const box = positions.map(([left, top]) => ({ left, top, width: w, height: 23, text })).find(clear)
      if (box) {
        labels.set(m, box)
        occupied.push(box)
        return
      }
    }
    if (active) {
      const box = { left: Math.max(6, Math.min(width - max - 6, x - max / 2)),
        top: y > height / 2 ? y - 49 : y + 25, width: max, height: 23, text }
      labels.set(m, box)
      occupied.push(box)
    }
  }
  const active = (g: Group) => g.members[0].selected || g.members[0].id === preview
  groups.filter(active).forEach(show)
  if (settings.mode === 'selected') return { labels, streets }
  const priority = (g: Group) => g.members[0].kind === 'station' || (g.members[0].important && (more || zoom >= 11))
  groups.filter((g) => !active(g) && priority(g)).forEach(show)
  if (settings.geography) {
    const lang = locale() === 'zh-CN' ? 'zh' : 'en'
    const visible = new Map<string, Point[]>()
    for (const n of names) {
      if (labels.size + streets.length >= limit) break
      const [lng] = n.point
      if (lng < view.west || lng > view.east) continue
      if (!more && (n.kind === 'major' ? zoom < 11 : n.kind === 'road' && zoom < 13)) continue
      const [x, y] = view.project(n.point)
      if (y < 0 || y > height) continue
      const text = n[lang] || n.name || n.zh || n.en
      if (!text) continue
      const previous = visible.get(text) ?? []
      if (previous.some(([u, v]) => Math.hypot(u - x, v - y) < 280)) continue
      const w = measure(text)
      const box = { text, left: x - w / 2, top: y - 10, width: w, height: 20, kind: n.kind }
      if (clear(box)) {
        streets.push(box)
        occupied.push(box)
        previous.push([x, y])
        visible.set(text, previous)
      }
    }
  }
  if (more || zoom >= 13) groups.filter((g) => !active(g) && !priority(g)).forEach(show)
  return { labels, streets }
}

export function MapSymbols({
  view,
  markers,
  labels,
  links,
  names,
  synthetic,
  pause,
  select,
}: {
  view: MapView
  markers: Marker[]
  labels: LabelSettings
  links: MapLink[]
  names: NameAnchor[]
  synthetic: boolean
  pause: () => void
  select: (entity: Entity) => void
}) {
  const [expanded, setExpanded] = useState('')
  const [preview, setPreview] = useState('')
  const popup = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const groups = useMemo(() => layout(markers, view), [markers, view])
  const ordered = useMemo(() => {
    const priority = { place: 0, major: 1, road: 2 }
    return [...names].sort((a, b) => priority[a.kind] - priority[b.kind])
  }, [names])
  const layoutText = labelLayout(groups, view, labels, ordered, preview)
  const current = groups.find((g) => g.members.length > 1 && g.members[0].id === expanded)
  useEffect(() => {
    if (!current) {
      setExpanded('')
      return
    }
    const outside = (e: PointerEvent) => {
      if (!popup.current?.contains(e.target as Node)) setExpanded('')
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setExpanded('')
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [current])
  function choose({ id, kind }: Marker) {
    setExpanded('')
    pause()
    select({ id, kind })
  }
  return (
    <div className="map-symbols" role="group" aria-label={t('Visible map entities')}>
      <svg className="map-links" width={view.width} height={view.height} aria-hidden="true">
        {links.map((link, i) => {
          const [x1, y1] = view.project(link.from)
          const [x2, y2] = view.project(link.to)
          return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke={link.color}
            strokeWidth={link.width} strokeDasharray={link.dashed ? '6 4' : undefined} />
        })}
        {groups.map(({ members: [m], x, y, dx, dy }) => {
          const box = layoutText.labels.get(m)
          if (!box) return null
          const x2 = Math.max(box.left, Math.min(box.left + box.width, x + dx))
          const y2 = Math.max(box.top, Math.min(box.top + box.height, y + dy))
          return <line key={m.kind + m.id} x1={x + dx} y1={y + dy} x2={x2} y2={y2} stroke="#c8ddf4" />
        })}
      </svg>
      {layoutText.streets.map(({ text, kind, ...box }, i) => (
        <span key={i} style={box} className={'map-road-name ' + kind}>{text}</span>
      ))}
      {groups.map(({ x, y, dx, dy, members }) => {
        const first = members[0]
        const { kind, id, label, selected } = first
        const colors = [...new Set(members.map((m) => m.color))].slice(0, 4)
        const multiple = members.length > 1
        const annotation = layoutText.labels.get(first)
        const text = multiple
          ? t('{{count}} nearby {{entities}}', {
              count: members.length,
              entities: t(roles[kind] + 's').toLowerCase(),
            })
          : t(roles[kind]) + ' · ' + label
        return (
          <button
            key={kind + id}
            className={'map-symbol map-' + kind + (synthetic ? ' schematic' : '')}
            aria-label={text + (!multiple && labels.decisions && first.fact ? ' · ' + first.fact : '')}
            title={annotation?.text}
            aria-pressed={selected}
            aria-haspopup={multiple ? 'dialog' : undefined}
            aria-expanded={multiple ? current?.members[0].id === id : undefined}
            style={{ left: x + dx, top: y + dy }}
            onFocus={() => setPreview(id)}
            onBlur={() => setPreview('')}
            onPointerEnter={() => setPreview(id)}
            onPointerLeave={() => setPreview('')}
            onClick={(e) => {
              if (!multiple) return choose(first)
              pause()
              trigger.current = e.currentTarget
              setExpanded(id)
            }}
          >
            {(dx || dy) !== 0 && (
              <i
                style={{ width: Math.hypot(dx, dy), transform: 'rotate(' + Math.atan2(-dy, -dx) + 'rad)' }}
              />
            )}
            {colors.map((color, i) => (
              <span
                key={color}
                style={{ color, transform: 'translateX(' + (i - (colors.length - 1) / 2) * 6 + 'px)' }}
              >
                <Glyph kind={kind} />
              </span>
            ))}
            {multiple && <b>{members.length}</b>}
            {annotation && (
              <em style={{
                left: 'calc(50% + ' + (annotation.left - x - dx) + 'px)',
                top: 'calc(50% + ' + (annotation.top - y - dy) + 'px)',
                width: annotation.width,
                borderLeftColor: first.color,
              }}>{annotation.text}</em>
            )}
          </button>
        )
      })}
      {current && (
        <div
          className="map-cluster"
          role="dialog"
          aria-label={t('Choose a map entity')}
          ref={popup}
          style={{
            left: Math.max(
              8,
              Math.min(view.width - 222, current.x + (current.x > view.width / 2 ? -237 : 25)),
            ),
            top: Math.max(8, Math.min(view.height - 222, current.y - 30)),
          }}
        >
          <header>
            {current.members.length} {t(roles[current.members[0].kind] + 's').toLowerCase()}
            <button autoFocus aria-label={t('Close list')} onClick={() => {
              setExpanded('')
              trigger.current?.focus()
            }}>
              <X />
            </button>
          </header>
          {current.members.map((m) => (
            <button key={m.id} onClick={() => choose(m)}>
              <span style={{ color: m.color }}>
                <Glyph kind={m.kind} />
              </span>
              {m.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

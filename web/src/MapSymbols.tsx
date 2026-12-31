import { t } from './i18n'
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
  selected: boolean
}
export type MapView = { width: number; height: number; project: (point: Point) => Point }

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
    const radius = m.kind === 'station' ? 14 : dense ? 39 : 14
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
  for (const g of [...groups].reverse()) {
    if (g.members[0].kind === 'station') continue
    const clear = (dx: number, dy: number) =>
      placed.every((p) => {
        const spacing = g.members[0].selected || p.members[0].selected ? 47 : dense ? 38 : 31
        return Math.hypot(g.x + dx - p.x - p.dx, g.y + dy - p.y - p.dy) >= spacing
      })
    if (!clear(0, 0)) {
      for (let i = 0; i < 16; i++) {
        const angle = (i * Math.PI) / 4
        const distance = i < 8 ? (dense ? 41 : 34) : 54
        const dx = Math.round(distance * Math.cos(angle)),
          dy = Math.round(distance * Math.sin(angle))
        if (g.x + dx < 12 || g.x + dx > view.width - 12 || g.y + dy < 12 || g.y + dy > view.height - 12)
          continue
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

export function MapSymbols({
  view,
  markers,
  synthetic,
  pause,
  select,
}: {
  view: MapView
  markers: Marker[]
  synthetic: boolean
  pause: () => void
  select: (entity: Entity) => void
}) {
  const [expanded, setExpanded] = useState('')
  const popup = useRef<HTMLDivElement>(null)
  const groups = useMemo(() => layout(markers, view), [markers, view])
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
    select({ id, kind })
  }
  return (
    <div className="map-symbols" role="group" aria-label={t('Visible map entities')}>
      {groups.map(({ x, y, dx, dy, members }) => {
        const first = members[0]
        const { kind, id, label, selected } = first
        const colors = [...new Set(members.map((m) => m.color))].slice(0, 4)
        const multiple = members.length > 1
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
            aria-label={text}
            aria-pressed={selected}
            aria-haspopup={multiple ? 'dialog' : undefined}
            aria-expanded={multiple ? current?.members[0].id === id : undefined}
            style={{ left: x + dx, top: y + dy }}
            onClick={() => {
              if (!multiple) return choose(first)
              pause()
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
            <em
              className={(kind === 'courier' && y < view.height - 54) || y < 52 ? 'below' : 'above'}
              style={{ marginLeft: Math.max(0, 68 - x - dx) - Math.max(0, x + dx + 68 - view.width) }}
            >
              {multiple ? text : label}
            </em>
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
            <button aria-label={t('Close list')} onClick={() => setExpanded('')}>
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

import { useCallback, useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  ArrowRight,
  Building2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock3,
  Hourglass,
  Package,
  PackageCheck,
  PackageOpen,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Search,
  TrendingUp,
  UserRound,
  Warehouse,
  X,
} from 'lucide-react'
import { active, api, paymentName, type Dict, type Experiment, type Run } from './api'
import { platformColor } from './platforms'
import { Button, ErrorNotice, Loading } from './ui'
import SimulationMap, { parcelCourier, type Entity } from './simulationMap'
import './simulation.css'

const stages = ['Workload', 'Parcel', 'Local decision', 'Auction', 'Settlement']
const stageKeys = ['workload', 'parcel', 'local', 'auction', 'settlement']
const chunkSize = 10
const number = (n: number) => n?.toLocaleString('en-US', { maximumFractionDigits: 3 }) ?? '—'
const money = (n: number, precision = 2) =>
  n?.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: precision }) ?? '—'
const pad = (value: number) => String(Math.floor(value)).padStart(2, '0')
const clock = (n: number) => [pad(n / 3600), pad((n / 60) % 60), pad(n % 60)].join(':')
const words = (s?: string) => s?.replaceAll('_', ' ') ?? '—'

function useLive(run: Run, path: string) {
  const enabled = active(run)
  const [live, setLive] = useState<Run>()
  const [reconnecting, setReconnecting] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let socket: WebSocket,
      timer: number,
      stopped = false
    function connect() {
      socket = new WebSocket(
        (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + path + '/live',
      )
      socket.onmessage = (e) => {
        const state = JSON.parse(e.data)
        setReconnecting(false)
        setLive(state)
        if (!active(state)) stopped = true
      }
      socket.onclose = () => {
        if (!stopped) {
          setReconnecting(true)
          timer = window.setTimeout(connect, 1500)
        }
      }
    }
    connect()
    return () => {
      stopped = true
      clearTimeout(timer)
      socket.close()
    }
  }, [enabled, path])
  return {
    count: Math.max(live?.frames ?? 0, run.frames),
    running: enabled && (!live || active(live)),
    reconnecting: enabled && reconnecting,
  }
}

type Props = { experiment: Experiment; run: Run; onSelect: (id: string) => void }
type ProfitPoint = { batch: number; decision_time_s: number; time_s: number; profit: number }
export default function Simulation({ run }: Props) {
  const path = '/api/runs/' + run.id
  const { count, running, reconnecting } = useLive(run, path)
  const saveKey = 'replay/' + run.id
  const [saved] = useState(() => JSON.parse(sessionStorage.getItem(saveKey) ?? 'null'))
  const [follow, setFollow] = useState<boolean>(saved?.follow ?? active(run))
  const [position, setPosition] = useState<number>(saved?.position ?? 0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<number>(saved?.speed ?? 1)
  const [selection, setSelection] = useState<Entity | undefined>(saved?.selection)
  const last = Math.max(0, count * 5 - 1)
  const cursor = follow ? last : Math.min(position, last)
  const batch = 1 + Math.floor(cursor / 5),
    stage = cursor % 5
  const block = Math.floor((batch - 1) / chunkSize)
  const available = Math.min(chunkSize, count - block * chunkSize)
  const shared = useQuery({
    queryKey: ['shared', run.id],
    enabled: count > 0,
    queryFn: ({ signal }) => api<Dict>(path + '/shared', { signal }),
    staleTime: Infinity,
    structuralSharing: false,
  })
  const timeline = useQuery({
    queryKey: ['timeline', run.id, running],
    enabled: count > 0,
    queryFn: ({ signal }) => api<ProfitPoint[]>(path + '/timeline', { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: running ? 2500 : false,
    staleTime: running ? 0 : Infinity,
  })
  const frames = useQuery({
    queryKey: ['frames', run.id, block, available],
    enabled: count > 0,
    queryFn: ({ signal }) => api<Dict[]>(path + '/chunks/' + block, { signal }),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    gcTime: 0,
    structuralSharing: false,
  })
  const data = frames.data
  const frame = data?.find((f) => f.batch === batch)
  const visible = frame ?? data?.at(-1)
  const watching = follow && running
  useEffect(() => {
    if (count && (follow || position <= last || !running))
      sessionStorage.setItem(
        saveKey,
        JSON.stringify({ position: cursor, follow: watching, selection, speed }),
      )
  }, [saveKey, cursor, count, watching, selection, speed, follow, position, last, running])
  useEffect(() => {
    if (!playing || !frame) return
    if (cursor === last) {
      setPlaying(false)
      setFollow(running)
      return
    }
    const t = window.setTimeout(() => setPosition(cursor + 1), 850 / speed)
    return () => clearTimeout(t)
  }, [playing, cursor, last, running, frame, speed])
  const pause = useCallback(() => {
    setPosition(cursor)
    setFollow(false)
    setPlaying(false)
  }, [cursor])
  const select = useCallback(
    (entity: Entity) => {
      pause()
      setSelection(entity)
    },
    [pause],
  )
  function seek(index: number) {
    setPlaying(false)
    setFollow(false)
    setPosition(Math.max(0, Math.min(last, index)))
  }
  function toggle() {
    if (playing || watching) {
      pause()
      return
    }
    setFollow(false)
    setPosition(cursor === last ? 0 : cursor)
    setPlaying(true)
  }
  function jump(n: number, toStage: number) {
    seek((Math.min(count, Math.max(1, n)) - 1) * 5 + toStage)
  }
  const error = shared.error || frames.error
  if (error)
    return (
      <div className="sim-empty">
        <ErrorNotice error={error} />
        <Button
          onClick={() => {
            if (shared.error) void shared.refetch()
            if (frames.error) void frames.refetch()
          }}
        >
          Retry
        </Button>
      </div>
    )
  if (!count)
    return running ? (
      <Loading text={reconnecting ? 'Reconnecting to simulation…' : 'Waiting for the first frame…'} />
    ) : (
      <p>{run.message}</p>
    )
  if (!shared.data || !visible || !data) return <Loading text="Loading network and replay…" />
  const { meta } = shared.data
  const metrics = stage === 4 ? visible.record : visible.prior_metrics
  const waiting = stage < 4 && visible.batch === 1 ? visible.batch_parcels.length : metrics.waiting
  const currentTime = stage === 4 ? visible.time_s : visible.decision_time_s
  const step = meta.settings.step_size_s ?? visible.time_s - visible.decision_time_s
  const start = visible.decision_time_s - step * (visible.batch - 1)
  const end = start + step * count
  return (
    <div className="sim-view">
      <div className="sim-body" aria-busy={!frame}>
        <div className="sim-field">
          <div className="sim-stats">
            <div>
              <span>
                <PackageCheck />
                Assigned
              </span>
              <b>
                {number(metrics.assigned)}
                <small> / {number(metrics.total)}</small>
              </b>
            </div>
            <div>
              <span>
                <Hourglass />
                Waiting
              </span>
              <b>{number(waiting)}</b>
            </div>
            <div>
              <span>
                <PackageOpen />
                Collected
              </span>
              <b>{number(metrics.collected)}</b>
            </div>
            <div>
              <span>
                <TrendingUp />
                Profit {meta.primary_platform ? ' · ' + meta.primary_platform : ''}
              </span>
              <b>{money(metrics.profit)}</b>
            </div>
            {timeline.error && !timeline.data ? (
              <Button size="sm" variant="outline" onClick={() => void timeline.refetch()}>
                Retry profit chart
              </Button>
            ) : (
              <ProfitChart
                timeline={timeline.data ?? []}
                chunk={data}
                count={count}
                currentTime={currentTime}
                profit={metrics.profit}
                jump={jump}
              />
            )}
          </div>
          <SimulationMap
            shared={shared.data}
            frame={visible}
            stage={stage}
            selection={selection}
            select={select}
            pause={pause}
          />
          {!frame && (
            <div className="sim-busy">
              <Loading text={'Loading frame ' + batch + '…'} />
            </div>
          )}
        </div>
        <Inspector
          path={path}
          shared={shared.data}
          frame={visible}
          count={count}
          stage={stage}
          selected={selection}
          select={select}
          clear={() => setSelection(undefined)}
          jump={jump}
          running={running}
        />
      </div>
      <div className="sim-controls">
        <div className="sim-stages" role="group" aria-label="Decision stages">
          {stages.map((s, i) => (
            <button
              key={s}
              aria-label={s}
              className={i < stage ? 'sim-past' : ''}
              aria-pressed={i === stage}
              onClick={() => jump(batch, i)}
            >
              <span>{i + 1}</span>
              {s}
            </button>
          ))}
        </div>
        <Timeline start={start} step={step} count={count} cursor={cursor} seek={seek} />
        <div className="sim-transport">
          <div className="sim-steps">
            <button
              title="Reset"
              aria-label="Reset"
              onClick={() => {
                seek(0)
                setSelection(undefined)
              }}
            >
              <RotateCcw />
            </button>
            <button
              title="Previous frame"
              aria-label="Previous frame"
              disabled={batch <= 1}
              onClick={() => jump(batch - 1, stage)}
            >
              <ChevronsLeft />
            </button>
            <button
              title="Previous stage"
              aria-label="Previous stage"
              disabled={!cursor}
              onClick={() => seek(cursor - 1)}
            >
              <ChevronLeft />
            </button>
            <button
              className="sim-play"
              title={playing || watching ? 'Pause playback' : 'Play'}
              aria-label={playing || watching ? 'Pause playback' : 'Play'}
              onClick={toggle}
            >
              {playing || watching ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
            </button>
            <button
              title="Next stage"
              aria-label="Next stage"
              disabled={cursor === last}
              onClick={() => seek(cursor + 1)}
            >
              <ChevronRight />
            </button>
            <button
              title="Next frame"
              aria-label="Next frame"
              disabled={batch >= count}
              onClick={() => jump(batch + 1, stage)}
            >
              <ChevronsRight />
            </button>
            <select aria-label="Playback speed" value={speed} onChange={(e) => setSpeed(+e.target.value)}>
              {[0.25, 0.5, 1, 2, 4, 8].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
          </div>
          <div className="sim-playback">
            {reconnecting ? (
              <span role="status">Reconnecting…</span>
            ) : running ? (
              <button
                className="sim-live"
                disabled={watching}
                onClick={() => {
                  setPlaying(false)
                  setFollow(true)
                }}
              >
                <Radio />
                {watching ? 'Live' : 'Go live'}
              </button>
            ) : (
              <span className={playing ? 'sim-playing' : ''}>
                {playing ? 'Playing' : cursor === last ? 'End of replay' : 'Paused'}
              </span>
            )}
          </div>
          <div className="sim-seek">
            <label>
              Frame{' '}
              <input
                type="number"
                aria-label="Frame"
                min={1}
                max={count}
                key={batch}
                defaultValue={batch}
                onFocus={(e) => {
                  pause()
                  e.target.select()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                onBlur={(e) => {
                  const n = Math.round(+e.target.value) || batch
                  jump(n, stage)
                  e.target.value = String(Math.min(count, Math.max(1, n)))
                }}
              />
              / {count}
            </label>
            <label>
              <Clock3 />{' '}
              <input
                type="text"
                aria-label="Simulation time"
                key={currentTime}
                title="Jump to HH:MM:SS"
                defaultValue={clock(currentTime)}
                onFocus={(e) => {
                  pause()
                  e.target.select()
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
                onBlur={(e) => {
                  const [h, m, s = 0] = e.target.value.split(':').map(Number)
                  const t = h * 3600 + m * 60 + s
                  e.target.value = clock(currentTime)
                  if (Number.isFinite(t) && t !== currentTime)
                    seek(t >= end ? last : Math.floor((t - start) / step) * 5)
                }}
              />
            </label>
          </div>
        </div>
      </div>
    </div>
  )
}

type Jump = (batch: number, stage: number) => void
function Timeline({
  start,
  step,
  count,
  cursor,
  seek,
}: {
  start: number
  step: number
  count: number
  cursor: number
  seek: (index: number) => void
}) {
  const [hover, setHover] = useState<number>()
  const last = count * stages.length - 1
  const at = (position: number) => clock(start + step * Math.floor((position + 1) / stages.length))
  const describe = (position: number) =>
    'Frame ' + (1 + Math.floor(position / stages.length)) + ' · ' + stages[position % stages.length]
  return (
    <div className="sim-progress">
      <input
        aria-label="Replay timeline"
        aria-valuetext={describe(cursor) + ' · ' + at(cursor)}
        type="range"
        min={0}
        max={last}
        value={cursor}
        style={{ '--played': (cursor / last) * 100 + '%' } as React.CSSProperties}
        onChange={(e) => seek(+e.target.value)}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          const fraction = (e.clientX - box.left - 8) / (box.width - 16)
          setHover(Math.round(Math.min(1, Math.max(0, fraction)) * last))
        }}
        onPointerLeave={() => setHover(undefined)}
      />
      <div>
        <span>{at(0)}</span>
        {hover === undefined ? (
          count > 4 &&
          [1, 2, 3].map((i) => (
            <span className="sim-tick" key={i} style={{ left: i * 25 + '%' }}>
              {at(Math.round((last * i) / 4))}
            </span>
          ))
        ) : (
          <span className="sim-preview">
            {describe(hover)}
            <span> · {at(hover)}</span>
          </span>
        )}
        <span>{at(last)}</span>
      </div>
    </div>
  )
}

function ProfitChart({
  timeline,
  chunk,
  count,
  currentTime,
  profit,
  jump,
}: {
  timeline: ProfitPoint[]
  chunk: Dict[]
  count: number
  currentTime: number
  profit: number
  jump: Jump
}) {
  const [hover, setHover] = useState<ProfitPoint>()
  const points = timeline.filter((f) => f.batch <= count)
  // A live frame can arrive between timeline updates.
  for (const f of chunk) if (f.batch > (points.at(-1)?.batch ?? 0) && f.batch <= count) points.push(f.record)
  if (!points.length || points[0].batch !== 1)
    return (
      <div className="sim-chart">
        <span>Loading profit…</span>
      </div>
    )
  const start = points[0].decision_time_s,
    end = points.at(-1)!.time_s
  const values = [0, ...points.map((f) => f.profit), profit]
  const min = Math.min(...values),
    span = Math.max(...values) - min
  const x = (t: number) => 5 + (110 * (t - start)) / (end - start)
  const y = (v: number) => (span ? 32 - ((v - min) / span) * 26 : 19)
  const line = '5,' + y(0) + ' ' + points.map((f) => x(f.time_s) + ',' + y(f.profit)).join(' ')
  function nearest(e: React.MouseEvent<SVGSVGElement>) {
    const bounds = e.currentTarget.getBoundingClientRect()
    const px = ((e.clientX - bounds.left) * 120) / bounds.width
    const time = start + ((px - 5) / 110) * (end - start)
    return points.reduce((a, b) => (Math.abs(b.time_s - time) < Math.abs(a.time_s - time) ? b : a))
  }
  return (
    <div className="sim-chart">
      <span>{hover ? 'Frame ' + hover.batch + ' · ' + money(hover.profit) : 'Profit by frame'}</span>
      <svg
        viewBox="0 0 120 38"
        preserveAspectRatio="none"
        aria-label="Profit by frame"
        onMouseMove={(e) => setHover(nearest(e))}
        onMouseLeave={() => setHover(undefined)}
        onClick={(e) => jump(nearest(e).batch, 4)}
      >
        <defs>
          <linearGradient id="profit-fill" x2="0" y2="1">
            <stop stopColor="#4381ed" stopOpacity=".25" />
            <stop offset="1" stopColor="#4381ed" stopOpacity=".02" />
          </linearGradient>
        </defs>
        <polygon points={line + ' 115,38 5,38'} fill="url(#profit-fill)" />
        <polyline
          points={line}
          stroke="#6396ee"
          fill="none"
          vectorEffect="non-scaling-stroke"
          strokeWidth="1.7"
        />
        <line x1={x(currentTime)} x2={x(currentTime)} y1="0" y2="38" stroke="#225ce5" strokeDasharray="3 2" />
        <circle cx={x(currentTime)} cy={y(profit)} r="3" fill="#225ce5" />
        {hover && <circle cx={x(hover.time_s)} cy={y(hover.profit)} r="3" fill="#142337" />}
      </svg>
    </div>
  )
}

type InspectorProps = {
  path: string
  shared: Dict
  frame: Dict
  count: number
  stage: number
  selected?: Entity
  select: (e: Entity) => void
  clear: () => void
  jump: Jump
  running: boolean
}
type Row = { entity: Entity; title: string; note: string; highlight?: boolean }
const entityIcons = { parcel: Package, courier: UserRound, platform: Building2, station: Warehouse }

function EntityIcon({ entity, shared, world }: { entity: Entity; shared: Dict; world: Dict }) {
  const { kind, id } = entity
  const Icon = entityIcons[kind]
  const owner =
    kind === 'parcel' ? shared.catalog[id]?.origin : kind === 'courier' ? world.vehicles[id]?.platform : id
  const color = kind === 'station' ? '#5a718a' : platformColor(owner, shared.meta.platforms)
  return (
    <i className="sim-entity" style={{ color }} aria-hidden="true">
      <Icon />
    </i>
  )
}

function eventRows({ frame, stage, shared }: InspectorProps): Row[] {
  const rows: Row[] = []
  const parcel = (id: string, note: string, highlight = false) => {
    if (shared.catalog[id])
      rows.push({ entity: { kind: 'parcel', id }, title: shared.catalog[id].label, note, highlight })
  }
  if (stage === 0) {
    for (const id of frame.batch_parcels) parcel(id, words(frame.before.parcels[id]?.status))
  } else if (stage === 1) {
    for (const [id, action] of Object.entries<string>(frame.decisions)) parcel(id, action)
  } else {
    for (const [id, d] of Object.entries<Dict>(frame.details)) {
      if (stage === 2 && (d.local_matches || d.local_options))
        parcel(id, d.local_matches?.[0]?.vehicle_id ?? 'No local match')
      if (stage === 3 && (d.auction_attempts || d.awards || d.valid_bids))
        parcel(id, d.awards?.[0] ? 'Won by ' + d.awards[0].winner : 'Auction attempt', !!d.awards?.[0])
      if (stage === 4 && (d.origin_receipt || d.serving_receipt || d.outcome || d.local_matches || d.awards))
        parcel(
          id,
          d.origin_receipt || d.serving_receipt
            ? 'Pickup receipt'
            : words(d.outcome ?? frame.after.parcels[id]?.status),
          !!(d.origin_receipt || d.serving_receipt),
        )
    }
  }
  const listed = new Set(rows.map((r) => r.entity.id))
  for (const e of frame.events ?? []) {
    if (e.stage !== stageKeys[stage]) continue
    if (e.type === 'lifecycle' && !listed.has(e.parcel_id)) parcel(e.parcel_id, words(e.to_status))
    if (e.type === 'dynamics' && !e.parcel_id && e.vehicle_id)
      rows.push({
        entity: { kind: 'courier', id: e.vehicle_id },
        title: e.vehicle_id,
        note: words(e.event_type),
      })
  }
  if (stage >= 3) rows.sort((a, b) => Number(!!b.highlight) - Number(!!a.highlight))
  return rows
}

function Inspector(props: InspectorProps) {
  const { shared, frame, stage, selected, clear } = props
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(40)
  const world = stage === 4 ? frame.after : frame.before
  const metrics = stage === 4 ? frame.record : frame.prior_metrics
  const term = query.trim().toLowerCase()
  const rows: Row[] = []
  if (term) {
    const labelTerm = term.replace(/[ ·]/g, '')
    for (const [id, p] of Object.entries<Dict>(shared.catalog)) {
      if (id.toLowerCase().includes(term) || p.label.toLowerCase().replace(/[ ·]/g, '').includes(labelTerm))
        rows.push({ entity: { kind: 'parcel', id }, title: p.label, note: words(world.parcels[id]?.status) })
    }
    for (const id of Object.keys(world.vehicles))
      if (id.toLowerCase().includes(term))
        rows.push({ entity: { kind: 'courier', id }, title: id, note: words(world.vehicles[id].status) })
  } else if (!selected) rows.push(...eventRows(props))
  function select(e: Entity) {
    setQuery('')
    props.select(e)
  }
  const highlighted = rows.filter((row) => row.highlight).length
  const id = selected?.id ?? ''
  const courier = world.vehicles[id]
  const station = selected?.kind === 'station' && shared.geography.stations.find((s: Dict) => s.id === id)
  const platform = metrics.platform_archive?.[id]
  const previous = frame.prior_metrics.platform_archive?.[id]
  const label = selected?.kind === 'parcel' ? shared.catalog[id]?.label : id
  const profits = Object.entries<Dict>(metrics.platform_archive ?? {})
  const assigned =
    selected?.kind === 'courier'
      ? Object.entries<Dict>(world.parcels).filter(([pid]) => parcelCourier(frame, stage, pid) === id)
      : []
  return (
    <aside className="sim-inspector" aria-label="Frame inspector">
      <div className="sim-inspector-head">
        <div>
          {selected && <EntityIcon entity={selected} world={world} shared={shared} />}
          <strong>{selected ? label : 'Frame inspector'}</strong>
          {selected ? (
            <button title="Back to events" aria-label="Back to events" onClick={clear}>
              <X />
            </button>
          ) : (
            <small>
              #{frame.batch} · {stages[stage]}
            </small>
          )}
        </div>
        {!selected && (
          <label>
            <Search />
            <input
              type="search"
              value={query}
              placeholder="Find a parcel or courier"
              aria-label="Find a parcel or courier"
              onChange={(e) => {
                setLimit(40)
                setQuery(e.target.value)
              }}
            />
          </label>
        )}
      </div>
      <div className="sim-scroll" key={[id || frame.batch, stage, term].join('/')}>
        {selected?.kind === 'parcel' && shared.catalog[id] && <ParcelDetails {...props} id={id} />}
        {selected?.kind === 'courier' && courier && (
          <>
            <h4>Courier details</h4>
            <Facts
              items={{
                Platform: courier.platform,
                Status: words(courier.status),
                Load: courier.load + ' / ' + courier.capacity,
                'Next stops': courier.route.length,
                Position: courier.point.map((n: number) => n.toFixed(5)).join(', '),
              }}
            />
            {courier.route.length > 0 && (
              <details>
                <summary>Route</summary>
                <p>{courier.route.join(' → ')}</p>
              </details>
            )}
            <h4>
              Assigned parcels <span>{assigned.length}</span>
            </h4>
            {assigned.map(([pid, p]) => (
              <button className="sim-row" key={pid} onClick={() => select({ kind: 'parcel', id: pid })}>
                <EntityIcon entity={{ kind: 'parcel', id: pid }} world={world} shared={shared} />
                <b>{shared.catalog[pid]?.label}</b>
                <span className="sim-note">{p.vehicle_id ? words(p.status) : 'New match'}</span>
                <ChevronRight />
              </button>
            ))}
            {!assigned.length && <p>No parcels assigned to this courier.</p>}
          </>
        )}
        {station && (
          <>
            <h4>Station</h4>
            <Facts items={{ 'Road node': station.node, Position: station.point.join(', ') }} />
          </>
        )}
        {selected?.kind === 'platform' && (
          <>
            <h4>Platform ledger</h4>
            {platform ? (
              <Facts
                items={{
                  Profit: money(platform.profit),
                  'Change this frame': money(platform.profit - (previous?.profit ?? 0)),
                  Local: money(platform.local_profit),
                  'Cross-platform': money(platform.cross_profit),
                  Serving: money(platform.serving_profit),
                  Dropoff: money(platform.dropoff_profit),
                  Matched: platform.matched,
                  Pending: platform.pending,
                }}
              />
            ) : (
              <p>Only the target platform has a recorded ledger in this replay.</p>
            )}
          </>
        )}
        {!selected && (
          <>
            <h4>
              {term ? 'Results' : 'Events'} <span>{rows.length}</span>
              {highlighted > 0 && (
                <span className="sim-highlights">
                  {highlighted} {stage === 3 ? 'awarded' : highlighted === 1 ? 'receipt' : 'receipts'}
                </span>
              )}
            </h4>
            {rows.slice(0, limit).map((r, i) => (
              <button key={i} className="sim-row" onClick={() => select(r.entity)}>
                <EntityIcon entity={r.entity} world={world} shared={shared} />
                <b>{r.title}</b>
                <span className="sim-note" data-status={r.note}>
                  {r.note}
                </span>
                <ChevronRight />
              </button>
            ))}
            {rows.length > limit && (
              <button className="sim-more" onClick={() => setLimit(limit + 40)}>
                Show more
              </button>
            )}
            {!rows.length && (
              <p>{term ? 'No matching parcels or couriers.' : 'No recorded activity at this stage.'}</p>
            )}
          </>
        )}
      </div>
      {!selected && !term && profits.length > 0 && (
        <section className="sim-ledgers">
          <h4>Platform profit</h4>
          <div>
            {profits.map(([id, p]) => (
              <button key={id} onClick={() => select({ kind: 'platform', id })}>
                <i style={{ background: platformColor(id, shared.meta.platforms) }} />
                {id}
                <b>{money(p.profit)}</b>
                <ChevronRight />
              </button>
            ))}
          </div>
        </section>
      )}
    </aside>
  )
}

function Facts({ items }: { items: Dict }) {
  return (
    <dl className="sim-facts">
      {Object.entries(items).map(
        ([key, value]) =>
          value != null && (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{value}</dd>
            </div>
          ),
      )}
    </dl>
  )
}

function ParcelDetails({
  path,
  shared,
  frame,
  count,
  stage,
  id,
  select,
  jump,
  running,
}: InspectorProps & { id: string }) {
  const p = shared.catalog[id],
    d = frame.details[id] ?? {}
  const state = (stage === 4 ? frame.after : frame.before).parcels[id] ?? {}
  const local = stage >= 2 && d.local_matches?.[0]
  const award = stage >= 3 && d.awards?.[0]
  const receipt = stage === 4 && d.origin_receipt
  const peer = stage === 4 && d.serving_receipt
  const collected = receipt?.time_s ?? peer?.time_s
  const crossAssigned = state.status === 'cross_assigned' || (stage < 4 && award)
  const localAssigned = state.status === 'local_assigned' || (stage < 4 && local)
  const vehicle = parcelCourier(frame, stage, id)
  const step = shared.meta.settings.step_size_s ?? frame.time_s - frame.decision_time_s
  const firstBatch = Math.max(1, frame.batch + Math.ceil((p.arrival_s - frame.decision_time_s) / step))
  const firstDecision = p.parcel_type === 'pickup' && firstBatch !== frame.batch && firstBatch <= count
  const auction = stage >= 3 && (d.auction_attempts || award)
  const events = (frame.events ?? []).filter((e: Dict) => e.parcel_id === id && e.stage === stageKeys[stage])
  const [message, setMessage] = useState('')
  const [searching, setSearching] = useState(false)
  useEffect(() => {
    setMessage('')
  }, [id, frame.batch, stage])
  async function locate() {
    setSearching(true)
    setMessage('')
    try {
      const found = await api(
        path + '/receipt?' + new URLSearchParams({ parcel: id, batch: String(frame.batch) }),
      )
      if (found.batch) jump(found.batch, 4)
      else setMessage(running ? 'Collection is still pending.' : 'No collection recorded in this run.')
    } catch (e) {
      setMessage(String(e))
    } finally {
      setSearching(false)
    }
  }
  return (
    <>
      {firstDecision && !receipt && !peer && !crossAssigned && !localAssigned && (
        <div className="sim-action">
          <Button size="sm" variant="outline" onClick={() => jump(firstBatch, 1)}>
            First decision · Frame {firstBatch}
            <ArrowRight />
          </Button>
        </div>
      )}
      {p.parcel_type !== 'dropoff' && (crossAssigned || localAssigned) && !receipt && !peer && (
        <div className="sim-action">
          <Button size="sm" onClick={locate} disabled={searching}>
            {searching ? 'Locating…' : crossAssigned ? 'Jump to pickup receipt' : 'Jump to collection'}
            <ArrowRight />
          </Button>
          {message && <p role="status">{message}</p>}
        </div>
      )}
      {(receipt || peer) && (
        <div className="sim-receipt">
          <h4>Pickup receipt · Frame {frame.batch}</h4>
          <Facts
            items={{
              Collected: collected == null ? null : clock(collected),
              'Origin utility': money(receipt?.utility, 3),
              'Serving utility': money(peer?.utility, 3),
              Payment: money(receipt?.payment ?? peer?.payment, 3),
            }}
          />
          {receipt?.assignment_frame && (
            <button onClick={() => jump(receipt.assignment_frame, 4)}>
              Assignment · Frame {receipt.assignment_frame}
            </button>
          )}
        </div>
      )}
      <h4>
        {auction ? 'Auction' : local ? 'Local match' : p.parcel_type === 'dropoff' ? 'Dropoff' : 'Pickup'}
      </h4>
      {auction && !award && <p>No award in this frame.</p>}
      <Facts
        items={{
          Action: stage >= 1 ? frame.decisions[id] : null,
          Origin: p.origin,
          [award ? 'Winner' : 'Serving']: state.serving_platform || award?.winner || local?.platform || '—',
          Courier: vehicle ? (
            <button className="sim-link" onClick={() => select({ kind: 'courier', id: vehicle })}>
              {vehicle}
            </button>
          ) : (
            '—'
          ),
          Detour: local ? number(local.extra_km) + ' km' : null,
          ETA: local ? clock(local.eta_s) : null,
          'Winning bid': award ? money(award.winner_bid, 3) : null,
          Payment: award ? money(award.payment, 3) : null,
          Mechanism: auction ? paymentName(shared.meta.mechanism) : null,
        }}
      />
      {stage >= 2 && d.local_options?.length > 0 && (
        <details>
          <summary>Feasible insertions ({d.local_options.length})</summary>
          {d.local_options.map((v: Dict, i: number) => (
            <Facts key={i} items={{ [v.vehicle_id]: number(v.extra_km) + ' km' }} />
          ))}
        </details>
      )}
      {auction && (
        <>
          {(d.platform_bids ?? d.valid_bids ?? []).map((b: Dict, i: number) => (
            <Facts
              key={i}
              items={{ [b.platform + ' bid']: money(b.amount, 3) + (b.valid === false ? ' · Invalid' : '') }}
            />
          ))}
          {d.courier_bids && (
            <details>
              <summary>Courier bids ({d.courier_bids.length})</summary>
              {d.courier_bids.map((v: Dict, i: number) => (
                <Facts key={i} items={{ [v.vehicle_id]: money(v.amount, 3) }} />
              ))}
            </details>
          )}
        </>
      )}
      <h4>Parcel details</h4>
      <Facts
        items={{
          [stage === 4 ? 'Status' : 'Opening status']: words(state.status),
          Arrival: clock(p.arrival_s),
          Deadline: p.deadline_s == null ? null : clock(p.deadline_s),
          Fare: money(p.fare),
        }}
      />
      {events.length > 0 && (
        <details>
          <summary>Stage events</summary>
          {events.map((e: Dict, i: number) => (
            <Facts
              key={i}
              items={{
                [clock(e.sim_time_s)]:
                  e.type === 'lifecycle'
                    ? words(e.from_status) + ' → ' + words(e.to_status)
                    : words(e.event_type ?? e.type),
              }}
            />
          ))}
        </details>
      )}
      <details>
        <summary>Identifiers &amp; position</summary>
        <p>{id}</p>
        <p>{p.point.join(', ')}</p>
        <p>{receipt?.assignment_id || (stage === 4 && d.assignment_id)}</p>
      </details>
    </>
  )
}

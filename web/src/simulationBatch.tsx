import { locale, t } from './i18n'
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  GitFork,
  GripHorizontal,
  House,
  Map,
  Pause,
  Search,
} from 'lucide-react'
import { api, methodLabel, methodKey, paymentName, type Dict } from './api'
import { Button, ErrorNotice, Loading } from './ui'
import QueryComparison from './QueryComparison'
import { axes, dimensions, idsAt, comparisonUrl, type Dimension, type Differences } from './decisionDifferences'
import DecisionTimeline from './DecisionTimeline'
import './simulationBatch.css'

export const stages = ['Workload', 'Parcel', 'Local decision', 'Auction', 'Settlement']
export const stageKeys = ['workload', 'parcel', 'local', 'auction', 'settlement']
const pad = (value: number) => String(Math.floor(value)).padStart(2, '0')
export const clock = (n: number) => [pad(n / 3600), pad((n / 60) % 60), pad(n % 60)].join(':')
export const words = (s?: string) => s?.replaceAll('_', ' ') ?? '—'

type Attempt = { id: string; status: string; message: string; frames: number }
export type Method = Attempt & {
  future_orders?: boolean
  algorithm: string
  variant_id?: string | null
  variant_name?: string | null
  factor?: string
  after?: string | number | boolean
  mechanism: string
  group: string
  baseline: string
  history: Attempt[]
  coverage: string
  analysis_end_s: number | null
}
export type Moment = {
  differences?: Differences
  decision_time_s: number
  actions: number
  comparable: number
  divergences: string[]
  pending: number
  complete: boolean
  cells: { state: string; batch: number | null; time_s: number; profit: number; delta: number }[]
}
export type Trajectory = {
  methods: Method[]
  timeline: Moment[]
  first: { decision_time_s: number; parcel_id: string } | null
  reason: string
  provisional: boolean
  diagnostics: string[]
  stats: Dict
}
export type Cell = {
  dimensions?: Dict
  state: string
  batch: number | null
  action?: string
  in_scope?: boolean
  before?: Dict
  after?: Dict
  events: string[]
}
type ParcelRow = {
  differences?: Dimension[]
  identity_conflict?: boolean
  parcel_id: string
  parcel: Dict
  divergent: boolean
  pending: boolean
  state_diff: boolean
  cells: Cell[]
}
type Batch = { rows: ParcelRow[]; vehicle_diff: boolean | null; diagnostics: string[]; stats: Dict }

export function useFacts<T>(url: string, methods: Method[], moment?: Moment) {
  const version = methods.map((m, i) => [m.id, m.status, moment ? moment.cells[i].state : m.frames])
  return useQuery({
    queryKey: ['decision', url, version],
    enabled: !!url,
    queryFn: ({ signal }) => api<T>(url, { signal }),
    staleTime: Infinity,
    gcTime: 60000,
    refetchInterval: (q) => (q.state.error ? 3000 : false),
  })
}

export function ReadStats({ stats }: { stats: Dict }) {
  return (
    <p>
      {t(stats.source)} · {stats.blocks_read} {t('replay blocks ·')}{' '}
      {stats.bytes_read.toLocaleString(locale())} {t('B read')}
      {' · '}
      {stats.index_read_bytes.toLocaleString(locale())} {t('B of index data read ·')}{' '}
      {stats.query_ms.toFixed(1)} ms
      {stats.built_blocks > 0 && (
        <>
          {' '}
          {t('· Built')} {stats.built_blocks} {t('blocks in')} {stats.build_ms.toFixed(1)} ms
        </>
      )}
      {stats.tail_frames > 0 && (
        <>
          {' '}
          · {stats.tail_frames} {t('unsealed frames')}
        </>
      )}
    </p>
  )
}

const descriptions: Record<string, string> = {
  future: 'Not yet arrived',
  cross_pool: 'Shared-pool retry',
  public_this_step: 'In shared pool',
  waiting: 'Waiting',
  local_assigned: 'Assigned locally',
  cross_assigned: 'Assigned across platforms',
  unpublished: 'Not yet published',
  ended: 'Run ended',
  missing: 'No record',
  cancelled: 'Cancelled',
  queued: 'Queued',
  failed: 'Failed',
}
export const status = (key?: string) => t(key ? (descriptions[key] ?? words(key)) : 'No record')

export function PoolAction({ action }: { action: string }) {
  const Icon = action === 'LOCAL' ? House : action === 'RELEASE' ? ArrowUpRight : Pause
  return (
    <strong className="pool-action" data-action={action}>
      <Icon />
      {t(action)}
    </strong>
  )
}
function DimensionValue({ cell, dimension }: { cell: Cell; dimension: Dimension }) {
  const value = cell.dimensions?.[dimension]
  if (value == null) return <span className="pool-state" data-absent>{t('Not recorded')}</span>
  let display: string
  if (dimension === 'assignment') {
    display = value.map((item: Dict) => item.vehicle_id || item.serving).join(' · ') || t('Unassigned')
  } else if (dimension === 'feasibility') {
    display = [
      value.local && t('Local') + ' ' + value.local.length,
      ...((value.candidates ?? []).map((c: Dict) => c.platform + ' × ' + c.vehicle_ids.length)),
      ...((value.checks ?? []).map((c: Dict) => c.platform + (c.feasible ? ' ✓' : ' ×'))),
    ].filter(Boolean).join(' · ') || t('No candidates')
  } else if (dimension === 'bid') {
    display = value.map((b: Dict) => b.platform + ' ' + b.amount.toFixed(4)).join(' · ') || t('No valid bid')
  } else if (dimension === 'settlement') {
    const labels: Dict = { payment: 'Payment', origin: 'Origin', serving: 'Serving', travel_cost: 'Travel cost' }
    display = Object.entries<number>(value).map(([k, n]) => t(labels[k]) + ' ' + n.toFixed(4)).join(' · ')
  } else {
    display = value.map(status).join(' → ') || t('No transition')
  }
  return <span className="dimension-value" title={display}>{display}</span>
}

function Entry({ cell, stage, parcel, dimension }: { cell: Cell; stage: number; parcel: Dict; dimension: Dimension }) {
  if (cell.batch == null) return <span className="pool-state" data-absent>{status(cell.state)}</span>
  if (dimension !== 'pool' && stage >= dimensions[dimension].stage)
    return <DimensionValue cell={cell} dimension={dimension} />
  if (stage >= 2 && cell.action) return <PoolAction action={cell.action} />
  const closing = stage === 4 ? cell.after?.status : undefined
  const opening = cell.before?.status ?? cell.state
  if (stage === 4 && cell.events.some((e) => e === 'origin_receipt' || e === 'serving_receipt'))
    return (
      <span className="pool-received">
        {t('Pickup receipt ·')} {status(closing)}
      </span>
    )
  if (opening === 'future' && cell.after?.status !== 'future' && parcel?.arrival_s != null)
    return (
      <span className="pool-state">
        {t('Arrives')} {clock(parcel.arrival_s)}
        {closing && ' → ' + status(closing)}
      </span>
    )
  return (
    <span className="pool-state" data-state={opening}>
      {opening === 'waiting' && stage >= 2 ? t('No action recorded') : status(opening)}
      {closing && closing !== opening && <> → {status(closing)}</>}
    </span>
  )
}

type Navigate = (time: number, stage: number, parcel?: string) => void
type NavigationProps = {
  data: Trajectory
  moment?: Moment
  selected?: string
  go: Navigate
}
function Divergences({ data, moment, selected, go, dimension }: NavigationProps & { dimension: Dimension }) {
  const { reason, timeline } = data
  const first = timeline.find((p) => idsAt(p, dimension).length)
  const pool = dimension === 'pool'
  const [initial, setInitial] = useState(first?.decision_time_s)
  useEffect(() => {
    if (initial == null && first) setInitial(first.decision_time_s)
  }, [first, initial])
  const index = moment ? timeline.indexOf(moment) : -1
  const differences = moment ? idsAt(moment, dimension) : []
  const previous = timeline
    .slice(0, index)
    .reverse()
    .find((p) => idsAt(p, dimension).length)
  const next = timeline.slice(index + 1).find((p) => idsAt(p, dimension).length)
  function jump(target?: Moment) {
    if (target) go(target.decision_time_s, dimensions[dimension].stage, idsAt(target, dimension)[0])
  }
  if (!first)
    return (
      <span className="pool-reason" role="status">
        {t(pool ? reason || 'No pool divergence in the published frames.' : 'No differences in comparable evidence.')}
      </span>
    )
  const earlier = initial != null && first.decision_time_s < initial
  return (
    <div className="pool-jumps">
      {earlier && (
        <span role="status">
          {t('First divergence moved to')} {clock(first.decision_time_s)}
        </span>
      )}
      <Button size="sm" onClick={() => jump(first)}>
        <GitFork />
        {t(pool ? 'First pool divergence' : 'First difference')}
      </Button>
      <button
        aria-label={t(pool ? 'Previous pool divergence' : 'Previous difference')}
        title={t(pool ? 'Previous batch with a pool divergence' : 'Previous difference')}
        disabled={!previous}
        onClick={() => jump(previous)}
      >
        <ChevronLeft />
      </button>
      <button
        aria-label={t(pool ? 'Next pool divergence' : 'Next difference')}
        title={t(pool ? 'Next batch with a pool divergence' : 'Next difference')}
        disabled={!next}
        onClick={() => jump(next)}
      >
        <ChevronRight />
      </button>
      {differences.length > 1 && (
        <select
          aria-label={t(pool ? 'Pool divergence in this batch' : 'Difference in this batch')}
          value={selected && differences.includes(selected) ? selected : ''}
          onChange={(e) => go(moment!.decision_time_s, dimensions[dimension].stage, e.target.value)}
        >
          <option value="" disabled>
            {t('Pick parcel')}
          </option>
          {differences.map((id, i) => (
            <option key={id} value={id}>
              {i + 1} / {differences.length}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}

type MatrixProps = NavigationProps & {
  courier?: string
  couriers: string[]
  pair: string
  setPair: (value: string) => void
  ledgerWindow?: Dict
  url: string
  runId: string
  pause: () => void
  platforms: string[]
  catalog?: Dict
  stage: number
  onMap: (id: string) => void
  onPick: (id: string) => void
  baselines: Dict
  storageKey: string
}
export function Matrix(props: MatrixProps) {
  const { data, moment, selected, stage, runId, onMap, onPick, baselines, storageKey } = props
  const { methods, provisional } = data
  const unit = t(methods.some((m) => m.variant_id) ? 'conditions' : 'methods')
  const [saved] = useState(() => JSON.parse(sessionStorage.getItem(storageKey) ?? '{}'))
  const [dimension, setDimension] = useState<Dimension>(saved.dimension ?? 'pool')
  const [timeline, setTimeline] = useState(false)
  const { pair, setPair } = props
  const choices = methods.filter((m) => m.id)
  const compared = choices.filter((m) => !pair || pair.split(',').includes(m.id))
  const mixed = new Set(compared.map((m) => m.mechanism)).size > 1
  const permissions = new Set(compared.map((m) => m.future_orders)).size > 1
  const request = !!pair || ((!data.timeline[0]?.differences) && (timeline || dimension !== 'pool'))
  const focused = useFacts<Trajectory>(request ? comparisonUrl(props.url, '', pair) : '', methods)
  const navigation = request ? focused.data : data
  const current = navigation?.timeline.find((p) => p.decision_time_s === moment?.decision_time_s)
  const batch = useFacts<Batch>(props.url && pair ? props.url + '&pair=' + encodeURIComponent(pair) : props.url, methods, moment)
  const [height, setHeight] = useState<number | undefined>(saved.height)
  const [filter, setFilter] = useState<string>(saved.filter ?? '')
  const [scope, setScope] = useState<string>(saved.scope ?? 'all')
  const [collapsed, setCollapsed] = useState<boolean>(false)
  const table = useRef<HTMLDivElement>(null)
  const drag = useRef(0)
  const term = filter.toLowerCase().replace(/[ ·#]/g, '')
  const different = (row: ParcelRow) => dimension === 'pool' ? row.divergent : !!row.differences?.includes(dimension)
  const rows = (batch.data?.rows ?? []).filter((row) => {
    if (row.parcel_id === selected) return true
    if (scope === 'different' && !different(row)) return false
    if (scope === 'action' && !row.cells.some((c) => c.action)) return false
    if (scope === 'pending' && !row.pending) return false
    return (
      !term || (row.parcel?.label + ' ' + row.parcel_id).toLowerCase().replace(/[ ·#]/g, '').includes(term)
    )
  }).sort((a, b) => Number(different(b)) - Number(different(a)))
  useEffect(() => {
    sessionStorage.setItem(storageKey, JSON.stringify({ height, scope, filter, dimension, pair }))
  }, [storageKey, height, scope, filter, dimension, pair])
  useEffect(() => {
    const el = table.current
    if (!el) return
    const current = el.querySelector<HTMLTableRowElement>('tr[aria-selected=true]')
    if (!current) el.scrollTop = 0
    else {
      const top = current.offsetTop - el.querySelector('thead')!.offsetHeight
      if (top < el.scrollTop || current.offsetTop + current.offsetHeight > el.scrollTop + el.clientHeight)
        el.scrollTop = top
    }
  }, [selected, moment?.decision_time_s, batch.data, collapsed, dimension])
  function resize(size: number) {
    setHeight(Math.max(164, Math.min(Math.round(window.innerHeight * 0.72), size)))
  }
  function keyboard(e: React.KeyboardEvent<HTMLTableElement>) {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
    const b = (e.target as HTMLElement).closest('button')
    const cell = b?.closest('td,th') as HTMLTableCellElement | null
    if (!cell || !cell.parentElement?.closest('tbody')) return
    const row = cell.parentElement as HTMLTableRowElement
    const adjoining =
      e.key === 'ArrowUp' ? row.previousElementSibling : e.key === 'ArrowDown' ? row.nextElementSibling : row
    const column = cell.cellIndex + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0)
    e.preventDefault()
    const target = adjoining?.children[column]?.querySelector('button')
    target?.focus()
  }
  const unavailable = methods.filter((m) => ['failed', 'cancelled', 'missing'].includes(m.status))
  const complete = data.timeline.filter((point) => point.complete).length
  const warnings = [...new Set([...data.diagnostics, ...(batch.data?.diagnostics ?? [])])]
  return (
    <section className="pool-matrix" aria-label={t('Pool action matrix')}>
      <div
        className="pool-resize"
        role="separator"
        aria-label={t('Resize pool action matrix')}
        aria-orientation="horizontal"
        tabIndex={0}
        aria-valuenow={height ?? (table.current?.offsetHeight ?? 184) + 48}
        aria-valuemin={164}
        aria-valuemax={Math.round(window.innerHeight * 0.72)}
        onPointerDown={(e) => {
          drag.current = (table.current?.offsetHeight ?? 184) + 48 + e.clientY
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(drag.current - e.clientY)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            resize((table.current?.offsetHeight ?? 184) + 48 + (e.key === 'ArrowUp' ? 20 : -20))
          }
        }}
      >
        <GripHorizontal />
      </div>
      <div className="pool-toolbar">
        <button
          aria-label={collapsed ? t('Expand pool actions') : t('Collapse pool actions')}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronsUp /> : <ChevronsDown />}
        </button>
        <select className="dimension-picker" aria-label={t('Difference dimension')} value={dimension}
          onChange={(e) => {
            const key = e.target.value as Dimension
            setDimension(key)
            if (moment) props.go(moment.decision_time_s, dimensions[key].stage)
          }}>
          {axes.map((key) => <option key={key} value={key}>{dimensions[key].symbol} {t(dimensions[key].label)}</option>)}
        </select>
        <select aria-label={t('Comparison pair')} value={pair} onChange={(e) => setPair(e.target.value)}>
          <option value="">{t('All methods')}</option>
          {pair && compared.length !== 2 && <option value={pair}>{t('Pair unavailable')}</option>}
          {choices.flatMap((left, i) => choices.slice(i + 1).map((right) => (
            <option key={left.id + right.id} value={left.id + ',' + right.id}>
              {methodLabel(left)} / {methodLabel(right)}
            </option>
          )))}
        </select>
        {current && (
          <span className="pool-summary">
            <b>
              {idsAt(current, dimension).length} {t('divergent')}
            </b>
            <span> · {current.actions} {t('with actions ·')} {current.pending} {t('pending')}</span>
          </span>
        )}
        <details className="pool-coverage">
          <summary data-warn={provisional || !!unavailable.length || !!warnings.length}>
            {provisional ? t('Provisional · ') : ''}
            {moment ? moment.cells.filter((c) => c.batch != null).length + ' / ' : ''}
            {methods.length} {unit}
            {warnings.length || unavailable.length ? t(' · Check coverage') : ''}
          </summary>
          <div>
            <b>
              {t('All')} {unit} {t('published for')} {complete} / {data.timeline.length} {t('batches')}
            </b>
            <p>{t('Purple ticks mark batches with pool divergences. Amber marks incomplete coverage.')}</p>
            <p>{[mixed && t('Mixed mechanisms'), permissions && t('Mixed permissions')].filter(Boolean).join(' · ')}</p>
            {current && <p>{current.actions} {t('with actions ·')} {current.pending} {t('pending')}</p>}
            <strong>{t('Timeline query')}</strong>
            <ReadStats stats={navigation?.stats ?? data.stats} />
            {batch.data && (
              <>
                <strong>{t('Batch query')}</strong>
                <ReadStats stats={batch.data.stats} />
              </>
            )}
            {methods.map((m) => (
              <p key={methodKey(m)}>
                <strong>{methodLabel(m)}</strong> · {t(m.status)} · {m.frames} {t('frames ·')} {t(m.coverage)}{' '}
                {t('coverage ·')} {paymentName(m.mechanism)}
                {m.factor && m.factor !== 'baseline' && (
                  <span>
                    {t(words(m.factor))} → {String(m.after)}
                  </span>
                )}
                <br />
                {m.message}
                {m.history?.map((h) => (
                  <span key={h.id}>
                    {h.id.slice(0, 8)} · {t(h.status)} · {h.frames} {t('frames')}
                    {m.id === h.id ? t(' · selected') : ''}
                  </span>
                ))}
              </p>
            ))}
          </div>
        </details>
        {(mixed || permissions) && (
          <span className="comparison-context">{mixed ? t('Mixed mechanisms') : t('Mixed permissions')}</span>
        )}
        <Button size="sm" variant="outline" onClick={() => { props.pause(); setTimeline(true) }}>
          {t('Decision timeline')}
        </Button>
        {timeline && (
          <DecisionTimeline {...props} navigation={navigation} error={focused.error}
            close={() => setTimeline(false)} setDimension={setDimension} />
        )}
        <QueryComparison
          {...props}
          parcel={selected ?? navigation?.first?.parcel_id}
          clock={clock}
          status={status}
        />
        {navigation ? <Divergences
          key={pair + dimension}
          {...props}
          dimension={dimension}
          data={navigation}
          moment={current}
          go={(...args) => {
            setCollapsed(false)
            props.go(...args)
          }}
        /> : focused.error ? <ErrorNotice error={focused.error} /> : <span>{t('Reading batch…')}</span>}
      </div>
      {!collapsed && (
        <>
          {(unavailable.length > 0 || warnings.length > 0) && (
            <div className="pool-warning">
              {[...unavailable.map((m) => methodLabel(m) + ' · ' + m.message), ...warnings].join(' · ')}
            </div>
          )}
          <div className="pool-grid" ref={table} style={{ height: height ? height - 48 : undefined }}>
            <table aria-label={t('Pool decisions by parcel and method')} onKeyDown={keyboard}>
              <thead>
                <tr>
                  <th scope="col">
                    <label>
                      <Search />
                      <input
                        type="search"
                        aria-label={t('Filter batch parcels')}
                        placeholder={t('Parcel')}
                        value={filter}
                        onChange={(e) => setFilter(e.target.value)}
                      />
                    </label>
                    <select
                      aria-label={t('Batch rows')}
                      value={scope}
                      onChange={(e) => setScope(e.target.value)}
                    >
                      <option value="all">{t('All')}</option>
                      <option value="different">{t('Divergent')}</option>
                      <option value="action">{t('Actions')}</option>
                      <option value="pending">{t('Pending')}</option>
                    </select>
                  </th>
                  {methods.map((m, i) => (
                    <th scope="col" key={methodKey(m)} data-map={m.id === runId}>
                      <button
                        disabled={!m.id}
                        aria-pressed={m.id === runId}
                        aria-label={t('Map ') + methodLabel(m)}
                        onClick={() => onMap(m.id)}
                        title={m.group + ' · ' + m.message}
                      >
                        <b>{methodLabel(m)}</b>
                        {m.future_orders && <em>{t('Future orders')}</em>}
                        {m.id === runId && <Map />}
                        {!m.variant_id && (baselines?.[m.group] ?? m.baseline) === methodKey(m) && (
                          <em>{t('Base')}</em>
                        )}
                        <span>
                          {moment?.cells[i]?.batch == null
                            ? status(moment?.cells[i]?.state ?? m.status)
                            : 'B' + moment.cells[i].batch}
                          {m.status === 'running' && ' / ' + m.frames + t(' live')}
                          {m.mechanism && ' · ' + paymentName(m.mechanism)}
                        </span>
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.parcel_id}
                    aria-selected={selected === row.parcel_id}
                    data-different={different(row)}
                  >
                    <th scope="row">
                      <button title={row.parcel_id} onClick={() => onPick(row.parcel_id)}>
                        {different(row) && <span className="difference-symbol" aria-label={t(dimensions[dimension].label)}>{dimensions[dimension].symbol}</span>}
                        {row.parcel?.label ?? row.parcel_id}
                        {row.identity_conflict && <small>{t('Input mismatch')}</small>}
                        {row.state_diff && (
                          <small title={t('Different opening parcel states')}>{t('State differs')}</small>
                        )}
                      </button>
                    </th>
                    {row.cells.map((cell, i) => (
                      <td key={methodKey(methods[i])} data-compared={compared.includes(methods[i])}>
                        <button onClick={() => onPick(row.parcel_id)}>
                          <Entry cell={cell} stage={stage} parcel={row.parcel} dimension={dimension} />
                        </button>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {props.url && batch.isPending ? (
              <Loading text={t('Reading batch…')} />
            ) : batch.error ? (
              <ErrorNotice error={batch.error} />
            ) : (
              !rows.length && (
                <p className="pool-empty">
                  {!moment
                    ? t('Waiting for published frames.')
                    : batch.data?.rows.length
                      ? t('No rows match these filters.')
                      : t('No pending parcels or parcel events at this time.')}
                </p>
              )
            )}
          </div>
        </>
      )}
    </section>
  )
}

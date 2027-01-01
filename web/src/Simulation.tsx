import { locale, t } from './i18n'
import { useCallback, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowRight,
  Building2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Clock3,
  Hourglass,
  Map,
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
import { active, methodKey, methodLabel, api, paymentName, type Dict, type Experiment, type Run } from './api'
import { platformColor } from './platforms'
import { Button, ErrorNotice, Loading } from './ui'
import SimulationMap, { parcelCourier, type Entity } from './simulationMap'
import './simulation.css'

import {
  Matrix,
  clock,
  stageKeys,
  stages,
  status,
  words,
  type Moment,
  type Trajectory,
} from './simulationBatch'
import ParcelEvidence from './simulationEvidence'
import { currentWindow, openProfit, rememberWindow, stored, viewQuery } from './study'

const chunkSize = 10
const number = (n: number) => n?.toLocaleString(locale(), { maximumFractionDigits: 3 }) ?? '—'
const money = (n: number, precision = 2) =>
  n?.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: precision }) ?? '—'
type Props = { experiment: Experiment; run: Run; onSelect: (id: string) => void }
type ProfitPoint = { batch: number; decision_time_s: number; time_s: number; profit: number }
export default function Simulation({ experiment, run, onSelect }: Props) {
  const path = '/api/runs/' + run.id
  const params = viewQuery()
  const archive = experiment.preset
  const saveKey = 'replay/' + run.id
  const viewKey = 'map/' + experiment.id + '/' + run.seed
  const [saved] = useState(() => stored(saveKey))
  const [pair, setPair] = useState<string>(() => stored(viewKey + '/matrix').pair ?? '')
  const [compare, setCompare] = useState(!archive || saved.compare === true || params.has('view'))
  const [follow, setFollow] = useState<boolean>(saved.follow ?? active(run))
  const [position, setPosition] = useState<number>(saved.position ?? 0)
  const [time, setTime] = useState<number | undefined>(saved.decision_time_s)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<number>(saved.speed ?? 1)
  const [selection, setSelection] = useState<Entity | undefined>(saved.selection)
  const [ledger, setLedger] = useState(() => currentWindow(experiment.id))
  const [baselines] = useState(() => stored('profit/' + experiment.id).baselines)
  const url = path + '/trajectory'
  const publishing = experiment.runs.some((r) => r.seed === run.seed && active(r))
  const navigation = new URLSearchParams(params)
  if (!archive) navigation.set('differences', 'true')
  const query = navigation.toString()
  const trajectory = useQuery({
    queryKey: ['trajectory', url, query],
    enabled: compare,
    queryFn: ({ signal }) => api<Trajectory>(url + '?' + query, { signal }),
    refetchInterval: (q) => (publishing || q.state.data?.provisional || q.state.error ? 1300 : false),
    staleTime: archive ? Infinity : 0,
  })
  const comparison = compare ? trajectory.data : undefined
  const points = comparison?.timeline
  const mapIndex = comparison?.methods.findIndex((m) => m.id === run.id) ?? -1
  const mapMethod = comparison?.methods[mapIndex]
  const published = mapMethod?.frames ?? run.frames
  const running = mapMethod ? ['running', 'queued'].includes(mapMethod.status) : active(run)
  const aligning = compare && trajectory.isPending && !archive
  const count = points?.length ?? (aligning ? 0 : published)
  const last = Math.max(0, count * stages.length - 1)
  const liveIndex =
    points?.reduce((last, p, i) => (p.cells[mapIndex]?.batch != null ? i : last), -1) ?? published - 1
  const liveCursor = liveIndex < 0 ? 0 : (liveIndex + 1) * stages.length - 1
  const byTime = time == null ? -1 : (points?.findIndex((p) => p.decision_time_s === time) ?? -1)
  const unresolved = points && !follow && (time == null ? position > last : byTime < 0)
  const cursor = follow ? liveCursor : byTime >= 0 ? byTime * 5 + (position % 5) : Math.min(position, last)
  const batch = 1 + Math.floor(cursor / 5),
    stage = cursor % 5
  const point = unresolved ? undefined : points?.[batch - 1]
  const mapCell = point?.cells[mapIndex]
  const frameNo = !count || unresolved ? null : point ? mapCell?.batch : batch
  const block = Math.floor(((frameNo ?? 1) - 1) / chunkSize)
  const available = Math.min(chunkSize, published - block * chunkSize)
  const shared = useQuery({
    queryKey: ['shared', run.id],
    enabled: published > 0,
    queryFn: ({ signal }) => api<Dict>(path + '/shared', { signal }),
    staleTime: Infinity,
    structuralSharing: false,
  })
  const timeline = useQuery({
    queryKey: ['timeline', run.id, running],
    enabled: published > 0 && (!compare || !!trajectory.error),
    queryFn: ({ signal }) => api<ProfitPoint[]>(path + '/timeline', { signal }),
    refetchInterval: running ? 2500 : false,
    staleTime: running ? 0 : Infinity,
  })
  const frames = useQuery({
    queryKey: ['frames', run.id, block, available],
    enabled: !!frameNo && frameNo <= published && count > 0,
    queryFn: ({ signal }) => api<Dict[]>(path + '/chunks/' + block, { signal }),
    staleTime: Infinity,
    gcTime: 0,
    structuralSharing: false,
  })
  const data = frames.data
  const frame = data?.find(
    (f) => f.batch === frameNo && (!point || f.decision_time_s === point.decision_time_s),
  )
  const decisionTime = point?.decision_time_s ?? frame?.decision_time_s
  const platform =
    selection?.kind === 'platform'
      ? selection.id
      : selection?.kind === 'parcel'
        ? shared.data?.catalog[selection.id]?.origin
        : selection?.kind === 'courier'
          ? frame?.before.vehicles[selection.id]?.platform
          : undefined
  const watching = follow && running
  const reconnecting = trajectory.isPaused || trajectory.isRefetchError
  useEffect(() => {
    if (count && decisionTime != null && (!compare || comparison || trajectory.error))
      sessionStorage.setItem(
        saveKey,
        JSON.stringify({
          position: cursor,
          physical_batch: frameNo,
          platform,
          decision_time_s: decisionTime,
          follow: watching,
          selection,
          speed,
          compare,
        }),
      )
  }, [
    saveKey,
    cursor,
    frameNo,
    platform,
    decisionTime,
    count,
    watching,
    selection,
    speed,
    compare,
    comparison,
    trajectory.error,
  ])
  function move(index: number) {
    setTime(points?.[Math.floor(index / 5)]?.decision_time_s)
    setPosition(index)
  }
  useEffect(() => {
    if (!playing || (!frame && frameNo)) return
    if (cursor === last) {
      setPlaying(false)
      setFollow(running)
      return
    }
    const t = window.setTimeout(() => move(cursor + 1), 850 / speed)
    return () => clearTimeout(t)
  }, [playing, cursor, last, running, frame, frameNo, speed])
  const pause = useCallback(() => {
    setPosition(cursor)
    setTime(decisionTime)
    setFollow(false)
    setPlaying(false)
  }, [cursor, decisionTime])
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
    move(Math.max(0, Math.min(last, index)))
  }
  function toggle() {
    if (playing || watching) {
      pause()
      return
    }
    setFollow(false)
    move(cursor === last ? 0 : cursor)
    setPlaying(true)
  }
  function jump(n: number, toStage: number) {
    seek((Math.min(count, Math.max(1, n)) - 1) * 5 + toStage)
  }
  function go(at: number, toStage: number, parcel?: string) {
    const target = points?.findIndex((p) => p.decision_time_s === at) ?? -1
    if (target < 0) return
    jump(target + 1, toStage)
    if (parcel) setSelection({ kind: 'parcel', id: parcel })
  }
  function onMap(id: string) {
    if (id !== run.id) onSelect(id)
  }
  const first = points?.[0]?.decision_time_s ?? timeline.data?.[0]?.decision_time_s
  const step = shared.data?.meta?.settings?.step_size_s ?? (frame ? frame.time_s - frame.decision_time_s : 0)
  const outside = decisionTime != null &&
    (decisionTime < (ledger.start_s ?? 0) || decisionTime >= (ledger.end_s ?? Infinity))
  const returnBatch = first != null && step && outside
    ? 1 + Math.floor(((decisionTime! < (ledger.start_s ?? 0) ? ledger.start_s! : ledger.end_s! - 1) - first) / step)
    : null
  const [previousWindow, setPreviousWindow] = useState<typeof ledger>()
  function extendLedger() {
    if (decisionTime == null || !step) return
    const next = {
      ...ledger,
      start_s: ledger.start_s == null ? undefined : Math.min(ledger.start_s, decisionTime),
      end_s: ledger.end_s == null ? undefined : Math.max(ledger.end_s, frame?.time_s ?? decisionTime + step),
    }
    setPreviousWindow(ledger)
    applyWindow(next)
  }
  function applyWindow(next: typeof ledger) {
    const key = 'profit/' + experiment.id
    const state = stored(key)
    sessionStorage.setItem(key, JSON.stringify({ ...state, filters: next }))
    rememberWindow(next)
    setLedger(next)
  }
  const errors = [shared, frames].filter((q) => q.error)
  const meta = shared.data?.meta
  const metrics = stage === 4 ? frame?.record : frame?.prior_metrics
  const waiting = stage < 4 && frame?.batch === 1 ? frame.batch_parcels.length : metrics?.waiting
  const currentTime =
    stage === 4
      ? (frame?.time_s ?? point?.cells.find((c) => c.batch != null)?.time_s ?? decisionTime)
      : decisionTime
  const start = points?.[0]?.decision_time_s ?? decisionTime - step * (batch - 1)
  const end = points?.at(-1)?.cells.find((c) => c.batch != null)?.time_s ?? start + step * count
  const parcel = selection?.kind === 'parcel' ? selection.id : undefined
  if (point) params.set('decision_time_s', String(point.decision_time_s))
  const profit = points?.flatMap((p) => {
    const c = p.cells[mapIndex]
    return c?.batch != null && c.profit != null
      ? [{ batch: c.batch, decision_time_s: p.decision_time_s, time_s: c.time_s, profit: c.profit }]
      : []
  })
  return (
    <div className={'sim-view' + (comparison ? ' sim-compare' : '')}>
      {compare && trajectory.error && <ErrorNotice error={trajectory.error} />}
      {archive && compare && trajectory.isPending && <Loading text={t('Reading archived decisions…')} />}
      <div className="sim-body">
        <div className="sim-field">
          <div className="sim-method">
            <label>
              <Map />
              {t('Map method')}
              <select aria-label={t('Map method')} value={run.id} onChange={(e) => onMap(e.target.value)}>
                {(comparison?.methods ?? experiment.runs.filter((r) => r.seed === run.seed)).map((m) => (
                  <option key={m.id || methodKey(m)} value={m.id ?? ''} disabled={!m.id}>
                    {methodLabel(m)}
                    {m.status === 'succeeded' ? '' : ' · ' + t(m.status)}
                  </option>
                ))}
              </select>
            </label>
            {archive && (
              <button onClick={() => setCompare(!compare)}>
                {compare ? t('Single replay') : t('Compare archived decisions')}
              </button>
            )}
            {decisionTime != null && (
              <span>
                {t('Batch')} {batch} · {clock(decisionTime)}
                {currentTime !== decisionTime && ' → ' + clock(currentTime)}
              </span>
            )}
            {(ledger.platform || ledger.start_s != null || ledger.end_s != null) && (
              <span className={'ledger-chip' + (outside ? ' is-outside' : '')}>
                OP · {ledger.platform || t('All ledgers')}
                {first != null && <> · {clock(ledger.start_s ?? first)}–{ledger.end_s != null ? clock(ledger.end_s) : t('End')}</>}
                {outside && <> · {t('Outside window')}</>}
                {returnBatch && <button onClick={() => jump(returnBatch, 4)}>{t('Back to B{{n}}', { n: returnBatch })}</button>}
                {outside && frame && <button onClick={extendLedger}>{t('Extend window')}</button>}
                {previousWindow && <button onClick={() => {applyWindow(previousWindow);setPreviousWindow(undefined)}}>{t('Undo')}</button>}
              </span>
            )}
            {frameNo && (!archive || comparison) && (
              <button onClick={() => openProfit(run.id, frameNo, parcel)}>
                {run.settings.variant_id ? t('View ledger') : t('Explain OP gap')} <ArrowRight />
              </button>
            )}
          </div>
          {errors.length > 0 ? (
            <div className="sim-placeholder">
              <ErrorNotice error={errors[0].error} />
              <Button onClick={() => errors.forEach((q) => void q.refetch())}>{t('Retry map')}</Button>
            </div>
          ) : aligning ? (
            <Loading text={t('Aligning published frames…')} />
          ) : unresolved ? (
            <div className="sim-placeholder">
              <b>{t('The requested batch is unavailable.')}</b>
              {!!count && <Button onClick={() => seek(0)}>{t('First published batch')}</Button>}
            </div>
          ) : !frameNo || !published || !count ? (
            <div className="sim-placeholder">
              <b>
                {methodLabel(run)} · {status(mapCell?.state ?? run.status)}
              </b>
              <p>
                {!count && published
                  ? t('No replay blocks are available.')
                  : mapMethod?.message || run.message}
              </p>
            </div>
          ) : !shared.data || !frame || !data ? (
            <div className="sim-placeholder">
              {data && !frame ? (
                <p>{t('No replay frame at this decision time.')}</p>
              ) : (
                <Loading text={t('Loading network and replay…')} />
              )}
            </div>
          ) : (
            <>
              <div className="sim-stats">
                <div>
                  <span>
                    <PackageCheck />
                    {t('Assigned')}
                  </span>
                  <b>
                    {number(metrics.assigned)}
                    <small> / {number(metrics.total)}</small>
                  </b>
                </div>
                <div>
                  <span>
                    <Hourglass />
                    {t('Waiting')}
                  </span>
                  <b>{number(waiting)}</b>
                </div>
                <div>
                  <span>
                    <PackageOpen />
                    {t('Collected')}
                  </span>
                  <b>{number(metrics.collected)}</b>
                </div>
                <div>
                  <span>
                    <TrendingUp />
                    {t('Profit')} {meta.primary_platform ? ' · ' + meta.primary_platform : ''}
                  </span>
                  <b>{money(metrics.profit)}</b>
                </div>
                {timeline.error && !profit ? (
                  <Button size="sm" variant="outline" onClick={() => void timeline.refetch()}>
                    {t('Retry profit chart')}
                  </Button>
                ) : (
                  <ProfitChart
                    timeline={profit ?? timeline.data ?? []}
                    chunk={data}
                    count={published}
                    currentTime={currentTime}
                    profit={metrics.profit}
                    jump={(n, s) => {
                      const match = points?.find((p) => p.cells[mapIndex]?.batch === n)
                      if (match) go(match.decision_time_s, s)
                      else jump(n, s)
                    }}
                  />
                )}
              </div>
              <SimulationMap
                viewKey={viewKey}
                shared={shared.data}
                frame={frame}
                stage={stage}
                selection={selection}
                select={select}
                pause={pause}
              />
            </>
          )}
        </div>
        {parcel && comparison && point ? (
          <ParcelEvidence
            url={url + '/evidence?' + params + '&parcel=' + encodeURIComponent(parcel) + (pair ? '&pair=' + encodeURIComponent(pair) : '')}
            methods={comparison.methods}
            id={parcel}
            runId={run.id}
            stage={stage}
            go={go}
            clear={() => setSelection(undefined)}
            onMap={onMap}
            onCourier={(id) => select({ kind: 'courier', id })}
          />
        ) : frame && shared.data ? (
          <Inspector
            path={path}
            shared={shared.data}
            frame={frame}
            count={published}
            stage={stage}
            selected={selection}
            select={select}
            clear={() => setSelection(undefined)}
            jump={jump}
            running={running}
          />
        ) : (
          <aside className="sim-inspector sim-placeholder">
            {point && !frameNo
              ? t('Select a parcel below to inspect the available methods.')
              : t('Frame inspector')}
          </aside>
        )}
      </div>
      {comparison && (
        <Matrix
          runId={run.id}
          pause={pause}
          platforms={meta?.primary_platform ? [meta.primary_platform] : (meta?.platforms ?? [])}
          catalog={shared.data?.catalog}
          data={comparison}
          url={point ? url + '/batch?' + params : ''}
          moment={point}
          selected={parcel}
          stage={stage}
          onMap={onMap}
          onPick={(id) => select({ kind: 'parcel', id })}
          go={go}
          courier={selection?.kind === 'courier' ? selection.id : undefined}
          couriers={Object.keys(frame?.before?.vehicles ?? {})}
          pair={pair}
          setPair={setPair}
          ledgerWindow={ledger}
          baselines={baselines}
          storageKey={viewKey + '/matrix'}
        />
      )}
      {count > 0 && decisionTime != null && (
        <div className="sim-controls">
          <div className="sim-stages" role="group" aria-label={t('Decision stages')}>
            {stages.map((s, i) => (
              <button
                key={s}
                aria-label={t(s)}
                className={i < stage ? 'sim-past' : ''}
                aria-pressed={i === stage}
                onClick={() => jump(batch, i)}
              >
                <span>{i + 1}</span>
                {t(s)}
              </button>
            ))}
          </div>
          <Timeline points={points} start={start} step={step} count={count} cursor={cursor} seek={seek} />
          <div className="sim-transport">
            <div className="sim-steps">
              <button
                title={t('Reset')}
                aria-label={t('Reset')}
                onClick={() => {
                  seek(0)
                  setSelection(undefined)
                }}
              >
                <RotateCcw />
              </button>
              <button
                title={t('Previous frame')}
                aria-label={t('Previous frame')}
                disabled={batch <= 1}
                onClick={() => jump(batch - 1, stage)}
              >
                <ChevronsLeft />
              </button>
              <button
                title={t('Previous stage')}
                aria-label={t('Previous stage')}
                disabled={!cursor}
                onClick={() => seek(cursor - 1)}
              >
                <ChevronLeft />
              </button>
              <button
                className="sim-play"
                title={playing || watching ? t('Pause playback') : t('Play')}
                aria-label={playing || watching ? t('Pause playback') : t('Play')}
                onClick={toggle}
              >
                {playing || watching ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
              </button>
              <button
                title={t('Next stage')}
                aria-label={t('Next stage')}
                disabled={cursor === last}
                onClick={() => seek(cursor + 1)}
              >
                <ChevronRight />
              </button>
              <button
                title={t('Next frame')}
                aria-label={t('Next frame')}
                disabled={batch >= count}
                onClick={() => jump(batch + 1, stage)}
              >
                <ChevronsRight />
              </button>
              <select
                aria-label={t('Playback speed')}
                value={speed}
                onChange={(e) => setSpeed(+e.target.value)}
              >
                {[0.25, 0.5, 1, 2, 4, 8].map((n) => (
                  <option key={n} value={n}>
                    {n}×
                  </option>
                ))}
              </select>
            </div>
            <div className="sim-playback">
              {reconnecting ? (
                <span role="status">{t('Reconnecting…')}</span>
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
                  {watching ? t('Live') : t('Go live')}
                </button>
              ) : (
                <span className={playing ? 'sim-playing' : ''}>
                  {playing ? t('Playing') : cursor === last ? t('End of replay') : t('Paused')}
                </span>
              )}
            </div>
            <div className="sim-seek">
              <label>
                {t('Batch')}{' '}
                <input
                  type="number"
                  aria-label={t('Frame')}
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
                  aria-label={t('Simulation time')}
                  key={currentTime}
                  title={t('Jump to HH:MM:SS')}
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
                      seek(
                        t >= end
                          ? last
                          : (points?.length
                              ? points.reduce((at, p, i) => (p.decision_time_s <= t ? i : at), 0)
                              : Math.floor((t - start) / step)) * 5,
                      )
                  }}
                />
              </label>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

type Jump = (batch: number, stage: number) => void
function Timeline({
  points,
  start,
  step,
  count,
  cursor,
  seek,
}: {
  points?: Moment[]
  start: number
  step: number
  count: number
  cursor: number
  seek: (index: number) => void
}) {
  const [hover, setHover] = useState<number>()
  const last = count * stages.length - 1
  const at = (position: number) => {
    const point = points?.[Math.floor(position / stages.length)]
    if (!point) return clock(start + step * Math.floor((position + 1) / stages.length))
    const end = point.cells.find((c) => c.batch != null)?.time_s
    return clock(position % 5 === 4 && end != null ? end : point.decision_time_s)
  }
  const describe = (position: number) =>
    t('Batch ') +
    (1 + Math.floor(position / stages.length)) +
    ' · ' +
    t(stages[position % stages.length]) +
    (points?.length ? ' · ' + points[Math.floor(position / 5)].divergences.length + t(' divergent') : '')
  return (
    <div className="sim-progress">
      {points && (
        <div className="sim-marks" aria-hidden="true">
          {points.map(
            (p, i) =>
              (p.divergences.length > 0 || !p.complete) && (
                <i
                  key={i}
                  data-divergent={p.divergences.length > 0}
                  style={{ left: ((i * 5 + 2) / last) * 100 + '%', width: 100 / points.length + '%' }}
                />
              ),
          )}
        </div>
      )}
      <input
        aria-label={t('Replay timeline')}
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
        <span>{t('Loading profit…')}</span>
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
      <span>{hover ? t('Frame ') + hover.batch + ' · ' + money(hover.profit) : t('Profit by frame')}</span>
      <svg
        viewBox="0 0 120 38"
        preserveAspectRatio="none"
        aria-label={t('Profit by frame')}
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
type Row = { entity: Entity; title: string; note: string; highlight?: boolean; detail?: string }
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
  const parcel = (id: string, note: string, highlight = false, detail?: string) => {
    if (shared.catalog[id])
      rows.push({ entity: { kind: 'parcel', id }, title: shared.catalog[id].label, note, highlight, detail })
  }
  if (stage === 0) {
    for (const id of frame.batch_parcels) parcel(id, words(frame.before.parcels[id]?.status))
  } else if (stage === 1) {
    for (const id of frame.batch_parcels) parcel(id, words(shared.catalog[id]?.parcel_type))
  } else {
    if (stage === 2) {
      for (const [id, action] of Object.entries<string>(frame.decisions))
        if (!frame.details[id]?.local_matches && !frame.details[id]?.local_options) parcel(id, action)
    }
    for (const [id, d] of Object.entries<Dict>(frame.details)) {
      if (stage === 2 && (d.local_matches || d.local_options))
        parcel(id, d.local_matches?.[0]?.vehicle_id ?? 'No local match')
      if (stage === 3 && (d.auction_attempts || d.awards || d.valid_bids))
        parcel(id, d.awards?.[0] ? 'Won by ' : 'Auction attempt', !!d.awards?.[0], d.awards?.[0]?.winner)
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
    if (e.type === 'reposition')
      rows.push({
        entity: { kind: 'courier', id: e.vehicle_id },
        title: e.vehicle_id,
        note: 'Reposition → ',
        detail: e.target_region,
      })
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
  const move = stage === 4 && frame.events?.find((e: Dict) => e.type === 'reposition' && e.vehicle_id === id)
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
    <aside className="sim-inspector" aria-label={t('Frame inspector')}>
      <div className="sim-inspector-head">
        <div>
          {selected && <EntityIcon entity={selected} world={world} shared={shared} />}
          <strong>{selected ? label : t('Frame inspector')}</strong>
          {selected ? (
            <button title={t('Back to events')} aria-label={t('Back to events')} onClick={clear}>
              <X />
            </button>
          ) : (
            <small>
              #{frame.batch} · {t(stages[stage])}
            </small>
          )}
        </div>
        {!selected && (
          <label>
            <Search />
            <input
              type="search"
              value={query}
              placeholder={t('Find a parcel or courier')}
              aria-label={t('Find a parcel or courier')}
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
            <h4>{t('Courier details')}</h4>
            <Facts
              items={{
                Platform: courier.platform,
                Status: t(words(courier.status)),
                Load: courier.load + ' / ' + courier.capacity,
                'Next stops': courier.route.length,
                Position: courier.point.map((n: number) => n.toFixed(5)).join(', '),
              }}
            />
            {move && (
              <>
                <h4>{t('Idle repositioning')}</h4>
                <Facts
                  items={{
                    'Demand region': move.target_region,
                    'Target node': move.target_node,
                    'Empty travel': money(move.distance_km, 4) + ' km',
                    'Travel cost': money(move.cost_amount, 4),
                  }}
                />
                <p>{t('Movement in this batch. Travel cost is tracked separately from OP.')}</p>
              </>
            )}
            {courier.route.length > 0 && (
              <details>
                <summary>{t('Route')}</summary>
                <p>{courier.route.join(' → ')}</p>
              </details>
            )}
            <h4>
              {t('Assigned parcels')} <span>{assigned.length}</span>
            </h4>
            {assigned.map(([pid, p]) => (
              <button className="sim-row" key={pid} onClick={() => select({ kind: 'parcel', id: pid })}>
                <EntityIcon entity={{ kind: 'parcel', id: pid }} world={world} shared={shared} />
                <b>{shared.catalog[pid]?.label}</b>
                <span className="sim-note">{p.vehicle_id ? t(words(p.status)) : t('New match')}</span>
                <ChevronRight />
              </button>
            ))}
            {!assigned.length && <p>{t('No parcels assigned to this courier.')}</p>}
          </>
        )}
        {station && (
          <>
            <h4>{t('Station')}</h4>
            <Facts items={{ 'Road node': station.node, Position: station.point.join(', ') }} />
          </>
        )}
        {selected?.kind === 'platform' && (
          <>
            <h4>{t('Platform ledger')}</h4>
            {platform ? (
              <Facts
                items={{
                  Profit: money(platform.profit),
                  'Change this frame': money(platform.profit - (previous?.profit ?? 0)),
                  Local: money(platform.local_profit),
                  'Cross-platform': money(platform.cross_profit),
                  Serving: money(platform.serving_profit),
                  Dropoff: money(platform.dropoff_profit),
                  'Matched parcels': platform.matched,
                  Pending: platform.pending,
                }}
              />
            ) : (
              <p>{t('Only the target platform has a recorded ledger in this replay.')}</p>
            )}
          </>
        )}
        {!selected && (
          <>
            <h4>
              {term ? t('Results') : t('Events')} <span>{rows.length}</span>
              {highlighted > 0 && (
                <span className="sim-highlights">
                  {highlighted} {t(stage === 3 ? 'awarded' : highlighted === 1 ? 'receipt' : 'receipts')}
                </span>
              )}
            </h4>
            {rows.slice(0, limit).map((r, i) => (
              <button key={i} className="sim-row" onClick={() => select(r.entity)}>
                <EntityIcon entity={r.entity} world={world} shared={shared} />
                <b>{r.title}</b>
                <span className="sim-note" data-status={r.note}>
                  {t(r.note)}
                  {r.detail}
                </span>
                <ChevronRight />
              </button>
            ))}
            {rows.length > limit && (
              <button className="sim-more" onClick={() => setLimit(limit + 40)}>
                {t('Show more')}
              </button>
            )}
            {!rows.length && (
              <p>{term ? t('No matching parcels or couriers.') : t('No recorded activity at this stage.')}</p>
            )}
          </>
        )}
      </div>
      {!selected && !term && profits.length > 0 && (
        <section className="sim-ledgers">
          <h4>{t('Platform profit')}</h4>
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
              <dt>{t(key)}</dt>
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
  const crossAssigned = state.status === 'cross_assigned'
  const localAssigned = state.status === 'local_assigned'
  const vehicle = parcelCourier(frame, stage, id)
  const step = shared.meta.settings.step_size_s ?? frame.time_s - frame.decision_time_s
  const firstBatch = Math.max(1, frame.batch + Math.ceil((p.arrival_s - frame.decision_time_s) / step))
  const firstDecision = stage >= 2 && p.parcel_type === 'pickup' && firstBatch !== frame.batch && firstBatch <= count
  const auction = stage >= 3 && (d.auction_attempts || award)
  const events = (frame.events ?? []).filter((e: Dict) => e.parcel_id === id && (e.type === 'decision' ? stage === 2 : e.stage === stageKeys[stage]))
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
          <Button size="sm" variant="outline" onClick={() => jump(firstBatch, 2)}>
            {t('First decision · Frame')} {firstBatch}
            <ArrowRight />
          </Button>
        </div>
      )}
      {p.parcel_type !== 'dropoff' && (crossAssigned || localAssigned) && !receipt && !peer && (
        <div className="sim-action">
          <Button size="sm" onClick={locate} disabled={searching}>
            {searching
              ? t('Locating…')
              : crossAssigned
                ? t('Jump to pickup receipt')
                : t('Jump to collection')}
            <ArrowRight />
          </Button>
          {message && <p role="status">{t(message)}</p>}
        </div>
      )}
      {(receipt || peer) && (
        <div className="sim-receipt">
          <h4>
            {t('Pickup receipt · Frame')} {frame.batch}
          </h4>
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
              {t('Assignment · Frame')} {receipt.assignment_frame}
            </button>
          )}
        </div>
      )}
      <h4>
        {auction
          ? t('Auction')
          : local
            ? t('Local match')
            : p.parcel_type === 'dropoff'
              ? t('Dropoff')
              : t('Pickup')}
      </h4>
      {auction && !award && <p>{t('No award in this frame.')}</p>}
      <Facts
        items={{
          Action: stage >= 2 ? t(frame.decisions[id]) : null,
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
          <summary>
            {t('Feasible insertions (')}
            {d.local_options.length})
          </summary>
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
              items={{
                [b.platform + t(' bid')]: money(b.amount, 3) + (b.valid === false ? t(' · Invalid') : ''),
              }}
            />
          ))}
          {d.courier_bids && (
            <details>
              <summary>
                {t('Courier bids (')}
                {d.courier_bids.length})
              </summary>
              {d.courier_bids.map((v: Dict, i: number) => (
                <Facts key={i} items={{ [v.vehicle_id]: money(v.amount, 3) }} />
              ))}
            </details>
          )}
        </>
      )}
      <h4>{t('Parcel details')}</h4>
      <Facts
        items={{
          [stage === 4 ? 'Status' : 'Opening status']: t(words(state.status)),
          Arrival: clock(p.arrival_s),
          Deadline: p.deadline_s == null ? null : clock(p.deadline_s),
          Fare: money(p.fare),
        }}
      />
      {events.length > 0 && (
        <details>
          <summary>{t('Stage events')}</summary>
          {events.map((e: Dict, i: number) => (
            <Facts
              key={i}
              items={{
                [clock(e.sim_time_s)]:
                  e.type === 'lifecycle'
                    ? t(words(e.from_status)) + ' → ' + t(words(e.to_status))
                    : t(words(e.event_type ?? e.type)),
              }}
            />
          ))}
        </details>
      )}
      <details>
        <summary>{t('Identifiers & position')}</summary>
        <p>{id}</p>
        <p>{p.point.join(', ')}</p>
        <p>{receipt?.assignment_id || (stage === 4 && d.assignment_id)}</p>
      </details>
    </>
  )
}

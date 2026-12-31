import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { createColumnHelper, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import {
  ArrowRight,
  ChartNoAxesCombined,
  ChevronDown,
  ChevronRight,
  CirclePlay,
  Copy,
  Download,
  FileText,
  FileUp,
  FlaskConical,
  GitFork,
  MapPinned,
  NotebookTabs,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { api, active, post, label, methodKey, methodLabel, shortDate, modes, type Dict, type Experiment, type Run } from './api'
import { Button, Loading, Status, ErrorNotice } from './ui'
import { HistoryDialog, type Change } from './History'
import { ResearchBar } from './Research'
import { openProbe, runLink, stored, viewQuery, type ProbePosition } from './study'
import { clearDraft } from './Builder'
const Profit = lazy(() => import('./Profit'))
const Simulation = lazy(() => import('./Simulation'))
const Probe = lazy(() => import('./Probe'))
const Analysis = lazy(() => import('./Analysis'))
const Contrasts = lazy(() => import('./Contrasts'))

export function NetworkPreview({ data, dark = false }: { data: Dict; dark?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = canvas.current!
    const ctx = el.getContext('2d')!
    const points: number[][] = data.spatial_preview ?? []
    const lines: number[][] = data.segments ?? []
    const draw = () => {
      const w = el.clientWidth,
        h = el.clientHeight
      el.width = w * 2
      el.height = h * 2
      ctx.scale(2, 2)
      const xs = points.map((p) => p[0]),
        ys = points.map((p) => p[1])
      const [west, south, east, north] = data.bounds ?? [
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs),
        Math.max(...ys),
      ]
      const [cx, cy] = data.center ?? [(west + east) / 2, (south + north) / 2]
      const scale = data.center
        ? Math.max(w / 0.245, h / 0.118)
        : Math.min((w * 0.82) / Math.max(0.00001, east - west), (h * 0.78) / Math.max(0.00001, north - south))
      const x = (v: number) => (v - cx) * scale + w / 2,
        y = (v: number) => (cy - v) * scale + h / 2
      ctx.lineWidth = data.center ? 1.15 : 2
      ctx.strokeStyle = dark ? '#3d648d' : '#b2c6d9'
      ctx.beginPath()
      for (const [a, b, c, d] of lines) {
        ctx.moveTo(x(a), y(b))
        ctx.lineTo(x(c), y(d))
      }
      ctx.stroke()
      points.forEach(([a, b], i) => {
        const px = x(a),
          py = y(b)
        ctx.beginPath()
        ctx.fillStyle = dark ? (i % 3 ? '#62dde1' : '#72a2ff') : '#2062df'
        ctx.arc(px, py, points.length > 40 ? 2.2 : 4, 0, Math.PI * 2)
        ctx.fill()
        if (dark && i % 5 === 0) {
          ctx.fillStyle = 'rgba(85,223,233,.17)'
          ctx.beginPath()
          ctx.arc(px, py, 7, 0, Math.PI * 2)
          ctx.fill()
        }
      })
    }
    const observer = new ResizeObserver(draw)
    observer.observe(el)
    return () => observer.disconnect()
  }, [data, dark])
  return <canvas aria-label="Spatial preview" className="network-preview" ref={canvas} />
}

function Showcase({ presets, open, create }: { presets: Experiment[]; open: Open; create: Create }) {
  const cities = presets.filter((e) => e.id !== 'preset:latest')
  const [index, setIndex] = useState(
    Math.max(
      0,
      cities.findIndex((e) => e.id === 'preset:shanghai'),
    ),
  )
  const city = cities[index],
    key = city?.id.split(':')[1]
  const preview = useQuery({
    queryKey: ['preview', key],
    queryFn: () => api('/api/presets/' + key + '/preview'),
    enabled: !!key,
  })
  const r = city?.runs.find((r) => r.algorithm === 'rl-capa') ?? city?.runs[0]
  if (!city)
    return (
      <div className="panel starter between">
        <div>
          <h2>Try a synthetic workload</h2>
          <p>Compare parcel assignments across four platforms in one simulated minute.</p>
        </div>
        <Button onClick={() => create()}>
          <FlaskConical />
          Set up a run
        </Button>
      </div>
    )
  return (
    <section className="showcase">
      <div className="city-map">{preview.data && <NetworkPreview data={preview.data} dark />}</div>
      <div className="feature-info">
        <div className="eyebrow">
          <MapPinned size={15} />
          Precomputed replay
        </div>
        <h2>
          {city.name.split(' · ')[0]} <span>·</span> {city.name.split(' · ')[1]}
        </h2>
        <div className="fact-line">
          {r.summary?.total.toLocaleString()} target pickups <i /> {r.settings.platforms} platforms <i />{' '}
          {city.runs.length} methods
        </div>
        <Button className="white" onClick={() => open(r.id)}>
          <Play size={15} fill="currentColor" />
          Open replay
        </Button>
      </div>
      {cities.length > 1 && (
        <div className="city-tabs">
          {cities.map((c, i) => (
            <button key={c.id} aria-pressed={i === index} onClick={() => setIndex(i)}>
              {c.name.split(' · ')[0]}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
export type Open = (id: string, tab?: string) => void
export type Create = (spec?: Dict) => void

function latest(e: Experiment) {
  return e.runs.find((r) => r.status === 'running') ?? e.runs.at(-1)!
}
function overall(e: Experiment) {
  if (e.runs.some((r) => r.status === 'running')) return 'running'
  if (e.runs.some(active)) return 'queued'
  const attempts = new Map(e.runs.map((r) => [methodKey(r) + '#' + r.seed, r.status]))
  const states = new Set(attempts.values())
  return ['failed', 'cancelled'].find((s) => states.has(s)) ?? 'succeeded'
}
const col = createColumnHelper<Experiment>()
export function Experiments({
  history,
  presets,
  open,
  create,
  replayOnly,
}: {
  history: Experiment[]
  presets: Experiment[]
  open: Open
  create: Create
  replayOnly: boolean
}) {
  const [filter, setFilter] = useState(''),
    [status, setStatus] = useState('')
  const [checked, setChecked] = useState<string[]>([])
  const [expanded, setExpanded] = useState('')
  const [change, setChange] = useState<Change>()
  const file = useRef<HTMLInputElement>(null)
  const load = useMutation({
    mutationFn: async (source: File) => post<Dict>('/api/experiments/parse', JSON.parse(await source.text())),
    onSuccess: (spec) => create(spec),
  })
  const data = useMemo(
    () =>
      (replayOnly ? presets : history).filter(
        (e) =>
          (status === '' || overall(e) === status) &&
          [
            e.name,
            e.spec?.question?.text,
            e.id,
            e.spec?.scenario?.dataset,
            ...e.runs.map((r) => [label(r.algorithm), methodLabel(r), r.id, r.seed].join(' ')),
          ]
            .join(' ')
            .toLowerCase()
            .includes(filter.trim().toLowerCase()),
      ),
    [history, presets, filter, status, replayOnly],
  )
  const eligible = data.filter((e) => !e.runs.some(active))
  const selected = eligible.filter((e) => checked.includes(e.id))
  function toggle(exp: Experiment) {
    if (exp.preset) open(latest(exp).id)
    else setExpanded(exp.id === expanded ? '' : exp.id)
  }
  const cols = [
    col.accessor('name', {
      header: 'Experiment',
      cell: (x) => (
        <div className="exp-name">
          <span>
            {x.row.original.preset ? (
              <FlaskConical size={16} />
            ) : (
              <button
                type="button"
                aria-expanded={expanded === x.row.original.id}
                aria-label={'Show runs for ' + x.getValue()}
                onClick={(event) => {
                  event.stopPropagation()
                  toggle(x.row.original)
                }}
              >
                {expanded === x.row.original.id ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </button>
            )}
          </span>
          <div>
            <b title={x.getValue()}>{x.getValue()}</b>
            {x.row.original.spec?.question && (
              <small title={x.row.original.spec.question.text}>{x.row.original.spec.question.text}</small>
            )}
            <small>{x.row.original.preset ? 'Precomputed · P1' : shortDate(x.row.original.created_at)}</small>
          </div>
        </div>
      ),
    }),
    col.display({
      id: 'method',
      header: 'Methods',
      cell: ({ row }) => {
        const list = [...new Set(row.original.runs.map((r) => label(r.algorithm)))]
        if (row.original.spec?.variants?.length)
          return (
            <span>
              {list[0]}
              <small>Baseline + {row.original.spec.variants.length} changes</small>
            </span>
          )
        return (
          <span title={list.join(', ')}>
            {list.slice(0, 2).join(', ')}
            {list.length > 2 ? ' +' + (list.length - 2) : ''}
          </span>
        )
      },
    }),
    col.display({
      id: 'profile',
      header: 'Evaluation',
      cell: ({ row }) => modes[latest(row.original).settings.mode],
    }),
    col.display({ id: 'runs', header: 'Runs', cell: ({ row }) => row.original.runs.length }),
    col.display({
      id: 'status',
      header: 'Status',
      cell: ({ row }) => <Status status={overall(row.original)} />,
    }),
    col.display({
      id: 'action',
      header: '',
      cell: ({ row }) => (
        <div className="row-actions" onClick={(event) => event.stopPropagation()}>
          {row.original.runs.some((r) => r.status === 'succeeded') && (
            <Button
              size="icon"
              variant="ghost"
              title={row.original.runs.length > 1 ? 'Compare runs' : 'View analysis'}
              onClick={(e) => {
                e.stopPropagation()
                const runs = row.original.runs
                open(runs.find((r) => r.status === 'succeeded')!.id, runs.length > 1 ? 'compare' : 'analysis')
              }}
            >
              <ChartNoAxesCombined />
            </Button>
          )}
          {!row.original.preset && (
            <>
              <Button
                size="icon"
                variant="ghost"
                title="Rename experiment"
                onClick={() => setChange({ action: 'rename', experiment: row.original })}
              >
                <Pencil />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                title="Copy configuration"
                onClick={() => create(row.original.spec)}
              >
                <Copy />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="remove-history"
                title={
                  row.original.runs.some(active)
                    ? 'Cancel active runs first'
                    : 'Move experiment to recycle bin'
                }
                disabled={row.original.runs.some(active)}
                onClick={() => setChange({ action: 'trash', experiments: [row.original] })}
              >
                <Trash2 />
              </Button>
            </>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label="Open experiment"
            onClick={() => open(latest(row.original).id)}
          >
            <ChevronRight />
          </Button>
        </div>
      ),
    }),
  ]
  const table = useReactTable({ columns: cols, data, getCoreRowModel: getCoreRowModel() })
  return (
    <>
      <div className="page-head between">
        <div>
          <h1>{replayOnly ? 'Replay Library' : 'Experiments'}</h1>
          <p>
            {replayOnly
              ? 'Inspect saved city and Dash runs without starting a new simulation.'
              : 'Experiments and replays are saved in this local workspace. Expand an experiment to manage its runs.'}
          </p>
        </div>
        {!replayOnly && (
          <div className="row wrap">
            <input
              ref={file}
              hidden
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                const selected = e.target.files?.[0]
                if (selected) load.mutate(selected)
                e.target.value = ''
              }}
            />
            <Button asChild variant="outline">
              <a href="#trash">
                <Trash2 />
                Recycle bin
              </a>
            </Button>
            <Button variant="outline" onClick={() => file.current?.click()} disabled={load.isPending}>
              <FileUp />
              Import spec
            </Button>
            <Button
              onClick={() => {
                clearDraft()
                location.hash = 'new/question'
              }}
            >
              <NotebookTabs />
              Investigate a question
            </Button>
          </div>
        )}
      </div>
      <ErrorNotice error={load.error} />
      <Showcase presets={presets} open={open} create={create} />
      <section className="panel history">
        <div className="between table-head">
          <h2>
            {replayOnly ? 'Saved replays' : 'Experiment history'}{' '}
            <span className="counter">{data.length}</span>
          </h2>
          <div className="row">
            <div className="search">
              <Search size={16} />
              <input
                aria-label="Search experiments"
                placeholder="Search experiments"
                title="Search by experiment, dataset, method, seed or ID"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value)
                  setChecked([])
                }}
              />
            </div>
            {!replayOnly && (
              <select
                aria-label="Filter status"
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value)
                  setChecked([])
                }}
              >
                <option value="">All statuses</option>
                {['running', 'queued', 'succeeded', 'failed', 'cancelled'].map((v) => (
                  <option value={v} key={v}>
                    {v[0].toUpperCase() + v.slice(1)}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        {selected.length > 0 && (
          <div className="between history-selection">
            <strong>{selected.length} selected</strong>
            <div className="row">
              <Button variant="ghost" size="sm" onClick={() => setChecked([])}>
                Clear
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => setChange({ action: 'trash', experiments: selected })}
              >
                <Trash2 />
                Move to recycle bin
              </Button>
            </div>
          </div>
        )}
        <div className="scroll">
          <table className="grid-table">
            <thead>
              {table.getHeaderGroups().map((g) => (
                <tr key={g.id}>
                  {!replayOnly && (
                    <th className="select-history">
                      <input
                        type="checkbox"
                        aria-label="Select all finished experiments"
                        disabled={!eligible.length}
                        ref={(el) => {
                          if (el) el.indeterminate = selected.length > 0 && selected.length < eligible.length
                        }}
                        checked={eligible.length > 0 && selected.length === eligible.length}
                        onChange={(event) =>
                          setChecked(event.target.checked ? eligible.map((e) => e.id) : [])
                        }
                      />
                    </th>
                  )}
                  {g.headers.map((h) => (
                    <th key={h.id}>{flexRender(h.column.columnDef.header, h.getContext())}</th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => (
                <Fragment key={row.original.id}>
                  <tr
                    onClick={() => toggle(row.original)}
                    className={expanded === row.original.id ? 'history-open' : ''}
                  >
                    {!replayOnly && (
                      <td className="select-history" onClick={(event) => event.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={'Select ' + row.original.name}
                          title={row.original.runs.some(active) ? 'Cancel active runs first' : undefined}
                          checked={selected.includes(row.original)}
                          disabled={row.original.runs.some(active)}
                          onChange={(event) =>
                            setChecked(
                              event.target.checked
                                ? [...checked, row.original.id]
                                : checked.filter((id) => id !== row.original.id),
                            )
                          }
                        />
                      </td>
                    )}
                    {row.getVisibleCells().map((c) => (
                      <td key={c.id}>{flexRender(c.column.columnDef.cell, c.getContext())}</td>
                    ))}
                  </tr>
                  {expanded === row.original.id && (
                    <tr className="history-details">
                      <td colSpan={row.getVisibleCells().length + 1}>
                        {row.original.runs.some(active) && (
                          <small className="history-running">
                            Wait for active runs to finish or cancel them before removing this experiment.
                          </small>
                        )}
                        {row.original.runs.map((run) => (
                          <div className="history-run" key={run.id}>
                            <button onClick={() => open(run.id)}>
                              <b>
                                {methodLabel(run)} · Seed {run.seed}
                              </b>
                              <small title={run.id}>
                                #{run.id.slice(0, 8)} {run.repeat_of && '· Reproduction'}
                              </small>
                            </button>
                            <small>{run.created_at && shortDate(run.created_at)}</small>
                            <Status status={run.status} />
                            <div className="row-actions">
                              {run.status === 'succeeded' && (
                                <Button size="sm" variant="ghost" onClick={() => open(run.id, 'analysis')}>
                                  <ChartNoAxesCombined />
                                  Analysis
                                </Button>
                              )}
                              <Button size="sm" variant="ghost" onClick={() => open(run.id)}>
                                <CirclePlay />
                                Open
                              </Button>
                              {active(run) ? (
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  disabled={run.cancel_requested}
                                  onClick={() => setChange({ action: 'cancel', run })}
                                >
                                  <Square />
                                  {run.cancel_requested ? 'Cancelling' : 'Cancel run'}
                                </Button>
                              ) : (
                                <Button
                                  size="icon"
                                  className="remove-history"
                                  variant="ghost"
                                  title="Move run to recycle bin"
                                  onClick={() =>
                                    setChange({ action: 'remove', experiment: row.original, run })
                                  }
                                >
                                  <Trash2 />
                                </Button>
                              )}
                            </div>
                          </div>
                        ))}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        {!data.length && (
          <div className="empty">
            <NotebookTabs size={30} />
            <b>{filter || status ? 'No matching experiments' : 'No experiments yet'}</b>
            {!(filter || status) && (
              <>
                <p>Choose a dataset and a strategy to start your first run.</p>
                <Button variant="outline" onClick={() => create()}>
                  Create experiment
                  <ArrowRight />
                </Button>
              </>
            )}
          </div>
        )}
      </section>
      {change && (
        <HistoryDialog
          change={change}
          close={(saved) => {
            if (saved && change.action === 'trash') setChecked([])
            setChange(undefined)
          }}
        />
      )}
    </>
  )
}

export function RunPage({
  experiment: exp,
  view,
  run,
  tab,
  select,
  create,
}: {
  experiment: Experiment
  view?: Dict
  run: Run
  tab: string
  select: Open
  create: Create
}) {
  const [details, setDetails] = useState(false)
  const [probePosition, setProbePosition] = useState<ProbePosition>()
  const inProfit = tab === 'profit'
  const inProbe = tab === 'probe'
  const controlled = !!exp.spec?.variants?.length
  const inContrasts = controlled && (tab === 'contrasts' || tab === 'compare')
  const inAnalysis = tab === 'analysis' || (tab === 'compare' && !controlled)
  function displayRun(id: string) {
    const next = exp.runs.find((r) => r.id === id)
    if (!next || id === run.id) return
    if (next.seed !== run.seed && !inProbe) {
      select(id, tab)
      return
    }
    if (!inAnalysis && !inProfit && !inProbe && !inContrasts) {
      const current = stored('replay/' + run.id)
      if (current.position != null)
        sessionStorage.setItem('replay/' + id, JSON.stringify({ ...current, follow: false }))
    }
    const query = viewQuery()
    if (inProbe && probePosition) {
      query.set('batch', probePosition.batch)
      query.set('platform', probePosition.platform)
      if (probePosition.parcel && next.seed === run.seed) query.set('parcel', probePosition.parcel)
    }
    if (next.seed !== run.seed) query.delete('pins')
    if (!view) {
      const pins = JSON.parse(query.get('pins') || '{}')
      for (const attempt of [run, next]) {
        if (attempt.seed !== next.seed) continue
        const method = methodKey(attempt)
        const others = exp.runs.filter((r) => r.seed === attempt.seed && methodKey(r) === method)
        if (others.length > 1) pins[method] = attempt.id
      }
      if (Object.keys(pins).length) query.set('pins', JSON.stringify(pins))
    }
    location.hash = runLink(id, tab, query)
  }
  const log = useQuery({
    queryKey: ['log', run.id, run.status],
    enabled: details && !exp.preset,
    queryFn: async () => {
      const response = await fetch('/api/runs/' + run.id + '/artifacts/run.log')
      if (!response.ok) throw new Error('Run log unavailable')
      return (await response.text()).trim().split('\n').slice(-8).join('\n')
    },
    refetchInterval: active(run) ? 1500 : false,
  })
  const client = useQueryClient()
  const act = useMutation({
    mutationFn: (command: string) => post<Run>('/api/runs/' + run.id + '/' + command),
    onSuccess: async (r) => {
      await client.invalidateQueries({ queryKey: ['experiments'] })
      select(r.id, inContrasts ? 'contrasts' : 'simulation')
    },
  })
  return (
    <>
      <div className="run-head between">
        <div className="row">
          <div className="tabs">
            <button aria-pressed={!inAnalysis && !inProfit && !inProbe && !inContrasts} onClick={() => select(run.id)}>
              <CirclePlay />
              Simulation
            </button>
            <button aria-pressed={inProbe} onClick={() => !inProbe && openProbe(run, exp.id)}>
              <GitFork />
              Probe
            </button>
            {controlled && (
              <button aria-pressed={inContrasts} onClick={() => select(run.id, 'contrasts')}>
                Variants
              </button>
            )}
            <button aria-pressed={inAnalysis} onClick={() => select(run.id, 'analysis')}>
              <ChartNoAxesCombined />
              Analysis
            </button>
            <button aria-pressed={inProfit} onClick={() => select(run.id, 'profit')}>
              {controlled ? 'Ledger' : 'OP gap'}
            </button>
          </div>
          {inProbe && <small>Reference run</small>}
          <select aria-label="Displayed run" value={run.id} onChange={(e) => displayRun(e.target.value)}>
            {exp.runs.map((r, i) => (
              <option key={r.id} value={r.id}>
                {methodLabel(r)} · Seed {r.seed}
                {r.repeat_of ? ' · #' + (i + 1) : ''}
                {r.status !== 'succeeded' ? ' · ' + r.status : ''}
              </option>
            ))}
          </select>
          {exp.preset ? (
            <span className="tag">
              Precomputed · Target {run.settings.primary_platform} · Analysis through{' '}
              {run.settings.window_end}
            </span>
          ) : (
            <Status status={run.status} />
          )}
        </div>
        <div className="row">
          {!exp.preset && (
            <>
              {active(run) ? (
                <Button
                  disabled={act.isPending || run.cancel_requested}
                  variant="destructive"
                  onClick={() => act.mutate('cancel')}
                >
                  <Square />
                  {run.cancel_requested ? 'Cancelling' : 'Cancel'}
                </Button>
              ) : (
                <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate('repeat')}>
                  <RefreshCw />
                  {run.status === 'failed' ? 'Retry' : 'Reproduce'}
                </Button>
              )}
              <Button
                variant="outline"
                size="icon"
                title="Copy configuration"
                onClick={() => create(exp.spec)}
              >
                <Copy />
              </Button>
            </>
          )}
          <Button variant="outline" onClick={() => setDetails(!details)}>
            <FileText />
            Details
          </Button>
        </div>
      </div>
      <ResearchBar exp={exp} view={view} run={run} tab={tab} />
      <ErrorNotice error={act.error || run.error?.split('\n').filter(Boolean).at(-1)} />
      {details && (
        <div className="panel run-info">
          <div className="between">
            <h2>{exp.name}</h2>
            <Button variant="ghost" onClick={() => setDetails(false)}>
              <X />
            </Button>
          </div>
          <p>
            {modes[run.settings.mode]} · {run.settings.cross_mechanism} ·{' '}
            {exp.preset ? 'Legacy replay' : run.id}
          </p>
          {!exp.preset && (
            <div className="row wrap">
              {[
                'snapshot.json',
                'run.log',
                ...(run.frames ? ['metrics.csv', 'events.jsonl'] : []),
                ...(run.summary ? ['summary.json'] : []),
              ].map((n) => (
                <a className="file" href={'/api/runs/' + run.id + '/artifacts/' + n} key={n}>
                  <Download size={14} />
                  {n}
                </a>
              ))}
              <a
                className="file"
                download="experiment.json"
                href={
                  'data:application/json;charset=utf-8,' +
                  encodeURIComponent(JSON.stringify(exp.spec, null, 2))
                }
              >
                <Download size={14} />
                experiment.json
              </a>
            </div>
          )}
          <ErrorNotice error={log.error} />
          {log.data && (
            <>
              <h3>Latest log entries</h3>
              <pre>{log.data}</pre>
            </>
          )}
          <details open={!!exp.preset}>
            <summary>Effective settings</summary>
            <pre>
              {JSON.stringify(run.settings, null, 2)}
              {run.error ? '\n' + run.error : ''}
            </pre>
          </details>
        </div>
      )}
      {active(run) && (
        <div className="progress">
          <span>{run.message}</span>
          <progress max="100" value={run.progress} />
          <b>{Math.floor(run.progress)}%</b>
        </div>
      )}
      {inAnalysis && !run.summary ? (
        <div className="panel empty">Results are available after a successful run.</div>
      ) : (
        <Suspense fallback={<Loading />}>
          {inContrasts ? (
            <Contrasts key={run.id} experiment={exp} run={run} />
          ) : inProbe ? (
            <Probe key={location.hash} experiment={exp} run={run} onPosition={setProbePosition} />
          ) : inProfit ? (
            <Profit key={run.id} experiment={exp} run={run} />
          ) : inAnalysis ? (
            <Analysis
              experiment={exp}
              run={run}
              onSelect={(id) => select(id, 'analysis')}
              compare={tab === 'compare'}
              setCompare={(value) => select(run.id, value ? (controlled ? 'contrasts' : 'compare') : 'analysis')}
            />
          ) : (
            <Simulation
              key={run.id + '/' + (view?.id ?? '')}
              experiment={exp}
              run={run}
              onSelect={displayRun}
            />
          )}
        </Suspense>
      )}
    </>
  )
}

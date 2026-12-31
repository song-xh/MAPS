import { t, messageText } from './i18n'
import { LayoutGrid, List } from 'lucide-react'
import { experimentSummary } from './experimentSummary'
import './projects.css'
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
import {
  api,
  active,
  post,
  label,
  methodKey,
  methodLabel,
  shortDate,
  modes,
  type Dict,
  type Experiment,
  type Run,
} from './api'
import { Button, Loading, Status, ErrorNotice } from './ui'
import { HistoryDialog, type Change } from './History'
import { ResearchBar } from './Research'
import { openProbe, runLink, stored, viewQuery, type ProbePosition } from './study'
import { clearDraft, useAssets } from './Builder'
import { decisionLabels, familyLabel } from './capabilities'
import { MIXED, paymentName } from './api'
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
  return <canvas aria-label={t('Spatial preview')} className="network-preview" ref={canvas} />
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
          <h2>{t('Try a synthetic workload')}</h2>
          <p>{t('Compare parcel assignments across four platforms in one simulated minute.')}</p>
        </div>
        <Button onClick={() => create()}>
          <FlaskConical />
          {t('Set up a run')}{' '}
        </Button>
      </div>
    )
  return (
    <section className="showcase">
      <div className="city-map">{preview.data && <NetworkPreview data={preview.data} dark />}</div>
      <div className="feature-info">
        <div className="eyebrow">
          <MapPinned size={15} />
          {t('Precomputed replay')}{' '}
        </div>
        <h2>
          {city.name.split(' · ')[0]} <span>·</span> {city.name.split(' · ')[1]}
        </h2>
        <div className="fact-line">
          {r.summary?.total.toLocaleString()} {t('target pickups')} <i /> {r.settings.platforms}{' '}
          {t('platforms')} <i /> {city.runs.length} {t('methods')}{' '}
        </div>
        <Button className="white" onClick={() => open(r.id)}>
          <Play size={15} fill="currentColor" />
          {t('Open replay')}{' '}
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
  return experimentSummary(e).representative
}
function overall(e: Experiment) {
  return experimentSummary(e).status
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
  const [layout, setLayout] = useState(localStorage.getItem('maps.layout') ?? 'cards')
  const cards = !replayOnly && layout === 'cards'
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
            e.runs[0]?.settings.dataset_name,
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
  function showRuns(exp: Experiment) {
    const methods = [...new Set(exp.runs.map(methodKey))]
    const ordered = [...exp.runs].sort(
      (a, b) => a.seed - b.seed || methods.indexOf(methodKey(a)) - methods.indexOf(methodKey(b)),
    )
    return (
      <>
        {' '}
        {exp.runs.some(active) && (
          <small className="history-running">
            {t('Wait for active runs to finish or cancel them before removing this experiment.')}{' '}
          </small>
        )}
        {ordered.map((run) => (
          <div className="history-run" key={run.id}>
            <button onClick={() => open(run.id)}>
              <b>
                {methodLabel(run)} {t('· Seed')} {run.seed}
              </b>
              <small title={run.id}>
                #{run.id.slice(0, 8)} {run.repeat_of && t('· Reproduction')}
              </small>
            </button>
            <small>{run.created_at && shortDate(run.created_at)}</small>
            <Status status={run.status} />
            <div className="row-actions">
              {run.status === 'succeeded' && (
                <Button size="sm" variant="ghost" onClick={() => open(run.id, 'analysis')}>
                  <ChartNoAxesCombined />
                  {t('Analysis')}{' '}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => open(run.id)}>
                <CirclePlay />
                {t('Open')}{' '}
              </Button>
              {active(run) ? (
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={run.cancel_requested}
                  onClick={() => setChange({ action: 'cancel', run })}
                >
                  <Square />
                  {run.cancel_requested ? t('Cancelling') : t('Cancel run')}
                </Button>
              ) : (
                <Button
                  size="icon"
                  className="remove-history"
                  variant="ghost"
                  title={t('Move run to recycle bin')}
                  onClick={() => setChange({ action: 'remove', experiment: exp, run })}
                >
                  <Trash2 />
                </Button>
              )}
            </div>
          </div>
        ))}
      </>
    )
  }
  const cols = [
    col.accessor('name', {
      header: t('Experiment'),
      cell: (x) => (
        <div className="exp-name">
          <span>
            {x.row.original.preset ? (
              <FlaskConical size={16} />
            ) : (
              <button
                type="button"
                aria-expanded={expanded === x.row.original.id}
                aria-label={t('Show runs for ') + x.getValue()}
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
            <small>
              {x.row.original.preset ? t('Precomputed · P1') : shortDate(x.row.original.created_at)}
            </small>
          </div>
        </div>
      ),
    }),
    col.display({
      id: 'method',
      header: t('Methods'),
      cell: ({ row }) => {
        const list = [...new Set(row.original.runs.map((r) => label(r.algorithm)))]
        if (row.original.spec?.variants?.length)
          return (
            <span>
              {list[0]}
              <small>
                {t('Baseline +')} {row.original.spec.variants.length} {t('changes')}
              </small>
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
      header: t('Evaluation'),
      cell: ({ row }) => t(modes[latest(row.original).settings.mode]),
    }),
    col.display({ id: 'runs', header: t('Runs'), cell: ({ row }) => row.original.runs.length }),
    col.display({
      id: 'status',
      header: t('Status'),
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
              title={t(experimentSummary(row.original).resultAction)}
              onClick={(e) => {
                e.stopPropagation()
                const { completed, tab } = experimentSummary(row.original)
                open(completed!.id, tab)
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
                title={t('Rename experiment')}
                onClick={() => setChange({ action: 'rename', experiment: row.original })}
              >
                <Pencil />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                title={t('Copy configuration')}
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
                    ? t('Cancel active runs first')
                    : t('Move experiment to recycle bin')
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
            aria-label={t('Open experiment')}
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
          <h1>{t(replayOnly ? 'Replay Library' : 'Experiments')}</h1>
          <p>
            {replayOnly
              ? t('Inspect saved city and Dash runs without starting a new simulation.')
              : t('Run, compare and revisit your studies.')}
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
            <Button asChild variant="ghost">
              <a href="#replays">
                <CirclePlay />
                {t('Replay Library')}
              </a>
            </Button>
            <Button asChild variant="outline">
              <a href="#trash">
                <Trash2 />
                {t('Recycle bin')}{' '}
              </a>
            </Button>
            <Button variant="outline" onClick={() => file.current?.click()} disabled={load.isPending}>
              <FileUp />
              {t('Import spec')}{' '}
            </Button>
            <Button
              onClick={() => {
                clearDraft()
                location.hash = 'new/question'
              }}
            >
              <NotebookTabs />
              {t('Investigate a question')}{' '}
            </Button>
          </div>
        )}
      </div>
      <ErrorNotice error={load.error} />
      {replayOnly && <Showcase presets={presets} open={open} create={create} />}
      <section className={cards ? 'history ux-grid' : 'panel history'}>
        <div className="between table-head">
          <h2>
            {cards && (
              <input
                type="checkbox"
                aria-label={t('Select all finished experiments')}
                disabled={!eligible.length}
                checked={eligible.length > 0 && selected.length === eligible.length}
                ref={(el) => {
                  if (el) el.indeterminate = selected.length > 0 && selected.length < eligible.length
                }}
                onChange={(e) => setChecked(e.target.checked ? eligible.map((item) => item.id) : [])}
              />
            )}
            {t(replayOnly ? 'Saved replays' : 'Experiment history')}{' '}
            <span className="counter">{data.length}</span>
          </h2>
          <div className="row">
            <div className="search">
              <Search size={16} />
              <input
                aria-label={t('Search experiments')}
                placeholder={t('Search experiments')}
                title={t('Search by experiment, dataset, method, seed or ID')}
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value)
                  setChecked([])
                }}
              />
            </div>
            {!replayOnly && (
              <select
                aria-label={t('Filter status')}
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value)
                  setChecked([])
                }}
              >
                <option value="">{t('All statuses')}</option>
                {['running', 'queued', 'succeeded', 'failed', 'cancelled'].map((v) => (
                  <option value={v} key={v}>
                    {t(v[0].toUpperCase() + v.slice(1))}
                  </option>
                ))}
              </select>
            )}
            {!replayOnly && (
              <div className="tabs ux-layout">
                {['cards', 'list'].map((value) => (
                  <button
                    key={value}
                    title={t(value === 'cards' ? 'Card view' : 'Compact list')}
                    aria-pressed={layout === value}
                    onClick={() => {
                      localStorage.setItem('maps.layout', value)
                      setLayout(value)
                    }}
                  >
                    {value === 'cards' ? <LayoutGrid /> : <List />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {selected.length > 0 && (
          <div className="between history-selection">
            <strong>
              {selected.length} {t('selected')}
            </strong>
            <div className="row">
              <Button variant="ghost" size="sm" onClick={() => setChecked([])}>
                {t('Clear')}{' '}
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => setChange({ action: 'trash', experiments: selected })}
              >
                <Trash2 />
                {t('Move to recycle bin')}{' '}
              </Button>
            </div>
          </div>
        )}
        {cards ? (
          <div className="ux-experiments">
            {data.map((exp) => {
              const info = experimentSummary(exp)
              const { representative: main, conditions, seeds, done, total, repeats } = info
              const variants = !!exp.spec.variants?.length
              const methods = [...new Set(exp.runs.map((r) => label(r.algorithm)))]
              const opened = expanded === exp.id
              const canSelect = !exp.runs.some(active)
              const primary = () => open(main.id, info.primaryTab)
              return (
                <article className={'panel ux-project' + (opened ? ' opened' : '')} key={exp.id}>
                  <div className="ux-project-inner">
                    <div className="between">
                      <div className="row">
                        <input
                          type="checkbox"
                          aria-label={t('Select {{name}}', { name: exp.name })}
                          disabled={!canSelect}
                          checked={selected.includes(exp)}
                          onChange={(e) =>
                            setChecked(
                              e.target.checked ? [...checked, exp.id] : checked.filter((id) => id !== exp.id),
                            )
                          }
                        />
                        <span
                          className={
                            'ux-kind' + (variants ? ' variants' : exp.spec.question ? ' research' : '')
                          }
                        >
                          {variants ? <GitFork /> : exp.spec.question ? <NotebookTabs /> : <FlaskConical />}
                          {t(
                            variants
                              ? 'Controlled variants'
                              : exp.spec.question
                                ? 'Research question'
                                : 'Free experiment',
                          )}
                        </span>
                      </div>
                      <Status status={info.status} />
                    </div>
                    <h2>
                      <button onClick={primary} title={exp.name}>
                        {exp.name}
                      </button>
                    </h2>
                    <p title={exp.spec.question?.text}>{exp.spec.question?.text || methods.join(' · ')}</p>
                    <div className="ux-context">
                      <b title={main.settings.dataset_name}>
                        <MapPinned size={15} />
                        {main.settings.dataset_name || main.settings.dataset}
                      </b>
                      <span>
                        {main.settings.platforms} {t('platforms')} · {t(modes[main.settings.mode])}
                      </span>
                    </div>
                    <div className="between ux-progress">
                      <span>
                        {conditions} {t(variants ? 'conditions' : conditions === 1 ? 'method' : 'methods')} ×{' '}
                        {seeds} {t(seeds === 1 ? 'seed' : 'seeds')}
                      </span>
                      <b>
                        {done} / {total} {t('completed')}
                      </b>
                    </div>
                    <progress value={done} max={total} aria-label={t('Successful conditions')} />
                    <div className="between">
                      <small>{shortDate(exp.created_at)}</small>
                      {!!repeats && (
                        <small>
                          {t('Reproductions')} · {repeats}
                        </small>
                      )}
                    </div>
                    <footer>
                      <Button variant="outline" size="sm" onClick={primary}>
                        {t(info.action)}
                      </Button>
                      <Button variant="ghost" size="sm" aria-expanded={opened} onClick={() => toggle(exp)}>
                        {t('Runs')} {opened ? <ChevronDown /> : <ChevronRight />}
                      </Button>
                      <div className="row-actions">
                        <Button
                          variant="ghost"
                          size="icon"
                          title={t('Rename experiment')}
                          onClick={() => setChange({ action: 'rename', experiment: exp })}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          title={t('Copy configuration')}
                          onClick={() => create(exp.spec)}
                        >
                          <Copy />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="remove-history"
                          disabled={!canSelect}
                          title={t(canSelect ? 'Move experiment to recycle bin' : 'Cancel active runs first')}
                          onClick={() => setChange({ action: 'trash', experiments: [exp] })}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </footer>
                  </div>
                  {opened && (
                    <div className="ux-attempts">
                      {info.completed && active(main) && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => open(info.completed!.id, info.tab)}
                        >
                          {t(info.resultAction)}
                        </Button>
                      )}
                      {showRuns(exp)}
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        ) : (
          <div className="scroll">
            <table className="grid-table">
              <thead>
                {table.getHeaderGroups().map((g) => (
                  <tr key={g.id}>
                    {!replayOnly && (
                      <th className="select-history">
                        <input
                          type="checkbox"
                          aria-label={t('Select all finished experiments')}
                          disabled={!eligible.length}
                          ref={(el) => {
                            if (el)
                              el.indeterminate = selected.length > 0 && selected.length < eligible.length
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
                            title={row.original.runs.some(active) ? t('Cancel active runs first') : undefined}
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
                        <td colSpan={row.getVisibleCells().length + 1}>{showRuns(row.original)}</td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!data.length && (
          <div className="empty">
            <NotebookTabs size={30} />
            <b>{filter || status ? t('No matching experiments') : t('No experiments yet')}</b>
            {!(filter || status) && (
              <>
                <p>{t('Choose a dataset and a strategy to start your first run.')}</p>
                <Button variant="outline" onClick={() => create()}>
                  {t('Create experiment')} <ArrowRight />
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

function DecisionRoles({ run }: { run: Run }) {
  const registry = useAssets('algorithms')
  const s = run.settings
  const policies: Record<string, string> = s.mode === MIXED ? s.platform_policies : { '': run.algorithm }
  const names = [...new Set(Object.values(policies))]
  return (
    <>
      {names.map((id) => {
        const version = s.mode === MIXED ? s.policy_versions?.[id] : s.algorithm_version
        const method = registry.data?.find(
          (m) =>
            m.id === id &&
            version != null &&
            String(m.version) === String(version) &&
            (m.builtin || s.plugin_ids?.includes(m.plugin_id)),
        )
        const platforms = Object.keys(policies).filter((p) => policies[p] === id)
        return (
          <p key={id}>
            <strong>
              {platforms[0] && platforms.join(', ') + ' · '}
              {method?.name ?? id}
              {version && ' · v' + version}
            </strong>
            {method && (
              <>
                {' '}
                · {familyLabel(method)} · {decisionLabels(method, s.mode)}
              </>
            )}
          </p>
        )
      })}
      <p>
        {t('Local matcher')} · {s.local_matcher} · {paymentName(s.cross_mechanism)}
        {s.model && (
          <>
            {' '}
            · {t('Model')} · {s.model}
          </>
        )}
      </p>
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
            <button
              aria-pressed={!inAnalysis && !inProfit && !inProbe && !inContrasts}
              onClick={() => select(run.id)}
            >
              <CirclePlay />
              {t('Simulation')}{' '}
            </button>
            <button aria-pressed={inProbe} onClick={() => !inProbe && openProbe(run, exp.id)}>
              <GitFork />
              {t('Probe')}{' '}
            </button>
            {controlled && (
              <button aria-pressed={inContrasts} onClick={() => select(run.id, 'contrasts')}>
                {t('Variants')}{' '}
              </button>
            )}
            <button aria-pressed={inAnalysis} onClick={() => select(run.id, 'analysis')}>
              <ChartNoAxesCombined />
              {t('Analysis')}{' '}
            </button>
            <button aria-pressed={inProfit} onClick={() => select(run.id, 'profit')}>
              {controlled ? t('Ledger') : t('OP gap')}
            </button>
          </div>
          {inProbe && <small>{t('Reference run')}</small>}
          <select aria-label={t('Displayed run')} value={run.id} onChange={(e) => displayRun(e.target.value)}>
            {exp.runs.map((r, i) => (
              <option key={r.id} value={r.id}>
                {methodLabel(r)} {t('· Seed')} {r.seed}
                {r.repeat_of ? ' · #' + (i + 1) : ''}
                {r.status !== 'succeeded' ? ' · ' + t(r.status) : ''}
              </option>
            ))}
          </select>
          {exp.preset ? (
            <span className="tag">
              {t('Precomputed · Target')} {run.settings.primary_platform} {t('· Analysis through')}{' '}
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
                  {run.cancel_requested ? t('Cancelling') : t('Cancel')}
                </Button>
              ) : (
                <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate('repeat')}>
                  <RefreshCw />
                  {run.status === 'failed' ? t('Retry') : t('Reproduce')}
                </Button>
              )}
              <Button
                variant="outline"
                size="icon"
                title={t('Copy configuration')}
                onClick={() => create(exp.spec)}
              >
                <Copy />
              </Button>
            </>
          )}
          <Button variant="outline" onClick={() => setDetails(!details)}>
            <FileText />
            {t('Details')}{' '}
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
            {t(modes[run.settings.mode])} · {exp.preset ? t('Legacy replay') : run.id}
          </p>
          {!exp.preset && <DecisionRoles run={run} />}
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
                {t('experiment.json')}{' '}
              </a>
            </div>
          )}
          <ErrorNotice error={log.error} />
          {log.data && (
            <>
              <h3>{t('Latest log entries')}</h3>
              <pre>{log.data}</pre>
            </>
          )}
          <details open={!!exp.preset}>
            <summary>{t('Effective settings')}</summary>
            <pre>
              {JSON.stringify(run.settings, null, 2)}
              {run.error ? '\n' + run.error : ''}
            </pre>
          </details>
        </div>
      )}
      {active(run) && (
        <div className="progress">
          <span>{messageText(run.message)}</span>
          <progress max="100" value={run.progress} />
          <b>{Math.floor(run.progress)}%</b>
        </div>
      )}
      {inAnalysis && !run.summary ? (
        <div className="panel empty">{t('Results are available after a successful run.')}</div>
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
              setCompare={(value) =>
                select(run.id, value ? (controlled ? 'contrasts' : 'compare') : 'analysis')
              }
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

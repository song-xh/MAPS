import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  ArrowDown,
  ArrowUpRight,
  ChartNoAxesCombined,
  CheckCircle2,
  Clock3,
  Download,
  FileText,
  Info,
  Layers3,
  Split,
  X,
} from 'lucide-react'
import { init, use, type ECharts } from 'echarts/core'
import { BarChart, HeatmapChart, LineChart, SankeyChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { api, label, modes, type Dict, type Experiment, type Run } from './api'
import { Button, ErrorNotice, Loading } from './ui'
import './analysis.css'

use([
  BarChart,
  HeatmapChart,
  LineChart,
  SankeyChart,
  GridComponent,
  LegendComponent,
  TooltipComponent,
  VisualMapComponent,
  SVGRenderer,
])

type Props = { experiment: Experiment; run: Run; onSelect: (id: string) => void }
type Filters = { platform?: string; start_s?: string; end_s?: string; parcel_type?: string; region?: string }
const colors = ['#245fe6', '#13aa9c', '#e59839', '#886bd4', '#dd6887', '#457d98', '#83a441', '#409fda']
const names: Record<string, string> = {
  'regional-fixed': 'Regional fixed payment',
  'pool-random-fixed': 'Random pool · fixed payment',
  paper: 'Paper auction',
  dapa: 'DAPA',
  ramcom: 'RamCOM',
  'pool-random': 'Random pool · fixed payment',
  'residual-random': 'Random residual assignment',
}
const num = (v: number | null, dp = 0) =>
  v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: dp, minimumFractionDigits: dp })
const pct = (v: number) => num(v * 100, 1) + '%'
const pad = (v: number) => String(Math.floor(v)).padStart(2, '0')
const clock = (t: number) => [pad(t / 3600), pad((t / 60) % 60), pad(t % 60)].join(':')
const shortId = (id: string) => (id.startsWith('preset:') ? id.split(':')[1] + ' preset' : id.slice(0, 8))
const grid = { top: 16, bottom: 32, left: 55, right: 23 }
const valueAxis = { type: 'value', splitLine: { lineStyle: { color: '#e7ecf3', type: 'dashed' } } }
const category = (data: string[]) => ({
  type: 'category',
  data,
  axisTick: { show: false },
  axisLine: { show: false },
})
const legend = {
  left: 0,
  top: 0,
  itemWidth: 10,
  itemHeight: 10,
  icon: 'roundRect',
  textStyle: { color: '#526277', fontSize: 11 },
}
const tip = { trigger: 'axis', confine: true, valueFormatter: (value: number) => num(value, 2) }
const titleId = (s: string) => s.replaceAll(' ', '-').toLowerCase()

function saveChart(chart: ECharts, name: string, format: string) {
  const svg = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(chart.renderToSVGString())
  function download(href: string) {
    const a = document.createElement('a')
    a.href = href
    a.download = titleId(name) + '.' + format
    a.click()
  }
  if (format === 'svg') return download(svg)
  const img = new Image()
  img.onload = () => {
    const canvas = document.createElement('canvas')
    canvas.width = chart.getWidth() * 2
    canvas.height = chart.getHeight() * 2
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    download(canvas.toDataURL())
  }
  img.src = svg
}

function Chart({
  option,
  title,
  caption,
  onClick,
  height = 225,
}: {
  option: Dict
  title: string
  caption: string
  onClick?: (e: Dict) => void
  height?: number
}) {
  const root = useRef<HTMLDivElement>(null)
  const graph = useRef<ECharts | null>(null)
  useEffect(() => {
    const chart = init(root.current!, undefined, { renderer: 'svg' })
    graph.current = chart
    const resize = new ResizeObserver(() => chart.resize())
    resize.observe(root.current!)
    return () => {
      resize.disconnect()
      chart.dispose()
    }
  }, [])
  useEffect(() => {
    const chart = graph.current!
    chart.setOption(
      {
        animation: false,
        color: colors,
        textStyle: { fontFamily: 'Inter Variable, Inter, sans-serif', fontSize: 11, color: '#607086' },
        ...option,
      },
      true,
    )
    chart.off('click')
    if (onClick) chart.on('click', onClick)
  }, [option, onClick])
  return (
    <>
      <div className="an-plot" style={{ height }} role="img" aria-label={title} ref={root} />
      <div className="an-footer">
        <span>{caption}</span>
        <div>
          {['png', 'svg'].map((format) => (
            <button
              key={format}
              title={'Download ' + title + ' as ' + format.toUpperCase()}
              onClick={() => saveChart(graph.current!, title, format)}
            >
              {format.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

function Panel({
  title,
  subtitle,
  tools,
  children,
}: {
  title: string
  subtitle?: string
  tools?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="an-card">
      <div className="an-between an-heading">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {tools}
      </div>
      {children}
    </section>
  )
}

function Overview({ data, filter }: { data: Dict; filter: (value: Filters) => void }) {
  const [minute, setMinute] = useState(false)
  const { metrics: m, registry, platforms: rows, run, window: w } = data
  const source = shortId(run.id) + ' · Seed ' + run.seed
  const points = minute ? data.minutes : data.timeline
  const profit = {
    tooltip: tip,
    grid: { ...grid, left: 64, right: 30 },
    yAxis: valueAxis,
    xAxis: {
      ...category(points.map((p: Dict) => clock(p.time_s))),
      boundaryGap: minute || points.length === 1,
      axisLabel: { hideOverlap: true },
    },
    series: [
      {
        type: minute ? 'bar' : 'line',
        name: minute ? 'Minute gain' : 'Cumulative profit',
        data: points.map((p: Dict) => p.profit),
        barMaxWidth: 54,
        symbol: 'circle',
        symbolSize: points.length > 40 ? 4 : 8,
        lineStyle: { width: 2.6 },
        itemStyle: { borderRadius: [4, 4, 0, 0] },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: '#98bdff9c' },
              { offset: 1, color: '#e5efff1a' },
            ],
          },
        },
      },
    ],
  }
  function jump(e: Dict) {
    const time = Math.max(w.start_s, points[e.dataIndex].time_s)
    const index = Math.floor((time - w.first_s) / w.step_s)
    sessionStorage.setItem('replay/' + run.id, JSON.stringify({ position: 5 * index + 4, follow: false }))
    location.hash = 'runs/' + run.id + '/simulation'
  }
  const bars = {
    legend,
    grid: { ...grid, left: 37, top: 37, bottom: 23 },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: { ...valueAxis, minInterval: 1 },
    yAxis: { ...category(rows.map((r: Dict) => r.platform)), inverse: true },
    series: ['local_count', 'cross_count'].map((k, i) => ({
      type: 'bar',
      stack: 'assignments',
      name: i ? 'Cross-platform' : 'Local',
      barMaxWidth: 26,
      data: rows.map((r: Dict) => r[k]),
      itemStyle: { borderRadius: i ? [0, 3, 3, 0] : [3, 0, 0, 3] },
    })),
  }
  const tiles = [
    {
      name: 'Operating profit',
      k: 'profit',
      v: num(m.profit, 2),
      note: minute ? 'Sum of minute gains' : 'Realized ledger gains',
      Icon: ChartNoAxesCombined,
    },
    {
      name: 'Assignment rate',
      k: 'assignment_rate',
      v: pct(m.assignment_rate),
      note: num(m.assigned) + ' of ' + num(m.total) + ' pickups',
      Icon: Layers3,
    },
    {
      name: 'Cross-platform',
      k: 'cross_count',
      v: num(m.cross_count),
      note: num(m.local_count) + ' local assignments',
      Icon: Split,
    },
    {
      name: 'Batch time',
      k: 'bpt_s',
      v: num(m.bpt_s * 1000, 2),
      unit: 'ms',
      note: num(m.active_batches) + ' active frames · full profile',
      Icon: Clock3,
    },
  ]
  return (
    <>
      <div className="an-cards">
        {tiles.map(({ name, k, v, note, unit, Icon }) => (
          <div className="an-card an-tile" key={k} title={registry[k].formula}>
            <div className="an-between">
              <span>{name}</span>
              <Icon size={17} />
            </div>
            <strong>
              {v}
              <small>{unit}</small>
            </strong>
            <p>{note}</p>
          </div>
        ))}
      </div>
      <div className="an-grid">
        <Panel
          title="Operating profit"
          subtitle="Select a point to inspect settlement"
          tools={
            <div className="an-switch">
              {['Cumulative', 'Per minute'].map((title, i) => (
                <button key={title} aria-pressed={minute === !!i} onClick={() => setMinute(!!i)}>
                  {title}
                </button>
              ))}
            </div>
          }
        >
          <Chart
            option={profit}
            title="Operating profit"
            onClick={jump}
            caption={source + ' · ' + (minute ? 'Decision minute' : 'Decision time')}
          />
        </Panel>
        <Panel title="Pickup assignments" subtitle="Committed pickups by origin">
          <Chart
            option={bars}
            title="Pickup assignments"
            onClick={(e) => filter({ platform: e.name })}
            height={Math.max(225, rows.length * 21 + 62)}
            caption={source + ' · Select a bar to isolate its origin'}
          />
        </Panel>
      </div>
      <Panel title="Platform ledger" subtitle="Realized profit by component and travel costs frozen at assignment">
        <div className="an-scroll">
          <table>
            <thead>
              <tr>
                {[
                  'Platform',
                  'Assigned',
                  'AR',
                  'Local',
                  'Origin',
                  'Serving',
                  'Drop-off',
                  'Profit',
                  'Travel cost',
                  'Distance',
                ].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r: Dict) => (
                <tr key={r.platform}>
                  <td>
                    <button onClick={() => filter({ platform: r.platform })}>{r.platform}</button>
                  </td>
                  <td>
                    {num(r.assigned)} / {num(r.total)}
                  </td>
                  <td>{pct(r.assignment_rate)}</td>
                  {['local_profit', 'origin_profit', 'serving_profit', 'dropoff_profit'].map((k) => (
                    <td key={k}>{num(r[k], 2)}</td>
                  ))}
                  <td>
                    <b>{num(r.profit, 2)}</b>
                  </td>
                  <td>{num(r.cost, 2)}</td>
                  <td>{r.distance_km === null ? '—' : num(r.distance_km, 2) + ' km'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="an-facts">
          {['collected', 'unloaded', 'delivered', 'expired', 'mean_wait_s', 'distance_km'].map((k) => (
            <span key={k} title={registry[k].formula}>
              {registry[k].name}
              <b>
                {num(m[k], ['mean_wait_s', 'distance_km'].includes(k) ? 2 : 0)}
                {m[k] != null && registry[k].unit !== 'parcels' ? ' ' + registry[k].unit : ''}
              </b>
            </span>
          ))}
        </div>
      </Panel>
    </>
  )
}

function Geography({ data, filter }: { data: Dict; filter: (value: Filters) => void }) {
  const [location, setLocation] = useState('')
  const { run, parcels: p, filters: f, flow } = data
  const source = shortId(run.id) + ' · Seed ' + run.seed
  const sankey = {
    tooltip: { trigger: 'item', confine: true },
    series: [
      {
        type: 'sankey',
        left: 5,
        right: 5,
        bottom: 4,
        top: 7,
        draggable: false,
        nodeWidth: 11,
        nodeGap: 10,
        lineStyle: { color: 'gradient', opacity: 0.32, curveness: 0.52 },
        emphasis: { focus: 'adjacency' },
        levels: [
          { depth: 0, label: { position: 'right' } },
          { depth: 1, label: { position: 'left' } },
        ],
        label: { color: '#213550', fontWeight: 600 },
        data: ['origin', 'serving'].flatMap((k, i) =>
          [...new Set<string>(flow.map((r: Dict) => r[k]))].sort().map((platform) => ({
            name: (i ? 'To ' : 'From ') + platform,
            platform,
            itemStyle: { color: colors[(Number(platform.slice(1)) - 1) % colors.length] },
          })),
        ),
        links: flow.map((r: Dict) => ({
          source: 'From ' + r.origin,
          target: 'To ' + r.serving,
          value: r.count,
          platform: r.origin,
        })),
      },
    ],
  }
  const d = p.density
  const detail = (e: Dict) => {
    const [x, y, n] = e.value
    return num(n) + ' arrivals · ' + d.longitude[x].toFixed(4) + '° E, ' + d.latitude[y].toFixed(4) + '° N'
  }
  const heat = d && {
    grid: { left: 65, right: 22, bottom: 30, top: 12 },
    tooltip: { confine: true, formatter: detail },
    xAxis: { ...category(d.longitude.map((v: number) => v.toFixed(4))), axisLabel: { hideOverlap: true } },
    yAxis: { ...category(d.latitude.map((v: number) => v.toFixed(4))), axisLabel: { hideOverlap: true } },
    visualMap: {
      show: false,
      min: 0,
      max: Math.max(...d.cells.map((c: number[]) => c[2])),
      inRange: { color: ['#cceaff', '#6cbbf6', '#4479e9', '#133dba'] },
    },
    series: [
      {
        type: 'heatmap',
        data: d.cells,
        itemStyle: { borderWidth: 1, borderColor: '#fff', borderRadius: 2 },
        label: { show: d.cells.length <= 12, color: '#fff', fontSize: 10 },
      },
    ],
  }
  return (
    <div className="an-grid an-equal">
      <Panel title="Platform flows" subtitle="Origin → service platform · assigned pickups">
        {flow.length ? (
          <Chart
            title="Platform flows"
            option={sankey}
            height={Math.max(252, data.platform_ids.length * 24)}
            caption={source + ' · Select a flow to isolate its origin'}
            onClick={(e) => {
              if (data.platform_ids.includes(e.data.platform)) filter({ platform: e.data.platform })
            }}
          />
        ) : (
          <div className="an-empty">
            {run.preset ? 'This replay stores assignment totals only.' : 'No assignments in this window.'}
          </div>
        )}
      </Panel>
      <Panel title="Parcel activity" subtitle={num(p.arrivals) + ' arrivals · longitude × latitude'}>
        <div className="an-row">
          <select aria-label="Parcel region" value={f.region} onChange={(e) => filter({ region: e.target.value })}>
            <option value="">All regions</option>
            {p.regions.map((r: string) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <select
            aria-label="Parcel type"
            value={f.parcel_type}
            onChange={(e) => filter({ parcel_type: e.target.value })}
          >
            <option value="">All types</option>
            {p.types.map((t: string) => (
              <option key={t} value={t}>
                {t === 'pickup' ? 'Pickups' : 'Drop-offs'}
              </option>
            ))}
          </select>
        </div>
        {heat ? (
          <Chart
            title="Parcel arrivals"
            option={heat}
            height={185}
            onClick={(e) => setLocation(detail(e))}
            caption={source + ' · ' + (location || 'Darker cells have more arrivals')}
          />
        ) : (
          <div className="an-empty">No arrivals match these filters.</div>
        )}
        {p.activity && (
          <p className="an-activity">
            {num(p.activity.collected)} collected · {num(p.activity.unloaded)} unloaded ·{' '}
            {num(p.activity.delivered)} delivered · {num(p.activity.expired)} expired
          </p>
        )}
      </Panel>
    </div>
  )
}

const metrics: Record<string, string> = { profit: 'OP', assignment_rate: 'AR', bpt_s: 'BPT' }
const scaled = (key: string, value: number) =>
  key === 'assignment_rate' ? 100 * value : key === 'bpt_s' ? 1000 * value : value
const display = (key: string, value: number) =>
  value == null
    ? '—'
    : num(scaled(key, value), 2) + (key === 'assignment_rate' ? '%' : key === 'bpt_s' ? ' ms' : '')

function Comparison({ data, onSelect }: { data: Dict; onSelect: Props['onSelect'] }) {
  const [metric, setMetric] = useState('profit')
  return (
    <div id="an-comparison" className="an-stack">
      <div className="an-between">
        <div>
          <h2>Experiment comparison</h2>
          <p>Full analysis windows · latest successful run per method and seed · grouped by mechanism</p>
        </div>
        <div className="an-switch">
          {Object.entries(metrics).map(([key, name]) => (
            <button
              key={key}
              aria-pressed={key === metric}
              title={data.registry[key].name}
              onClick={() => setMetric(key)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {data.comparison.map((group: Dict) => {
        const { methods, seeds, mechanism } = group
        const name = names[mechanism] ?? mechanism
        const chart = {
          grid: { ...grid, left: 66, top: 38 },
          legend,
          tooltip: tip,
          yAxis: valueAxis,
          xAxis: category(seeds.map((seed: number) => 'Seed ' + seed)),
          series: methods.map((method: Dict) => ({
            type: 'line',
            name: label(method.algorithm),
            symbol: 'circle',
            symbolSize: 8,
            data: seeds.map((seed: number) => {
              const sample = method.samples.find((s: Dict) => s.seed === seed)
              return { value: scaled(metric, sample[metric]), id: sample.id }
            }),
          })),
        }
        return (
          <Panel
            key={mechanism}
            title={name}
            subtitle={modes[group.mode] + (group.owner ? ' · ' + group.owner : '')}
            tools={<b className="an-sample">n = {seeds.length}</b>}
          >
            <div className="an-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Method</th>
                    <th>Local matcher</th>
                    <th>{metrics[metric]} mean</th>
                    <th>Sample SD</th>
                    <th>95% t interval</th>
                    <th>Seed · {metrics[metric]}</th>
                  </tr>
                </thead>
                <tbody>
                  {methods.map((method: Dict) => {
                    const stats = method.statistics[metric]
                    return (
                      <tr key={method.algorithm}>
                        <td>
                          <b>{label(method.algorithm)}</b>
                          {method.future_orders && <small>Uses future orders</small>}
                        </td>
                        <td>{label(method.matcher)}</td>
                        <td>{display(metric, stats.mean)}</td>
                        <td>{display(metric, stats.sd)}</td>
                        <td>
                          {stats.n > 1
                            ? display(metric, stats.lower) + ' to ' + display(metric, stats.upper)
                            : '—'}
                        </td>
                        <td>
                          <div className="an-seeds">
                            {method.samples.map((s: Dict) => (
                              <button
                                key={s.id}
                                disabled={s.status !== 'succeeded'}
                                aria-current={s.id === data.run.id}
                                title={s.id + (seeds.includes(s.seed) ? '' : ' · Excluded from paired statistics')}
                                onClick={() => onSelect(s.id)}
                              >
                                {s.seed} · {s.status === 'succeeded' ? display(metric, s[metric]) : s.status}
                                {!seeds.includes(s.seed) ? ' *' : <ArrowUpRight size={11} />}
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {seeds.length > 1 && (
              <Chart
                title={name + ' ' + metrics[metric]}
                caption={
                  metrics[metric] +
                  ' · ' +
                  (metric === 'assignment_rate' ? '%' : metric === 'bpt_s' ? 'ms' : 'currency') +
                  ' · Select a point to open its run'
                }
                height={194}
                option={chart}
                onClick={(e) => onSelect(e.data.id)}
              />
            )}
            <p className="an-explain">
              {seeds.length ? 'Shared seeds ' + seeds.join(', ') : 'No shared successful seeds.'}
              {seeds.length < 2 ? ' · SD and 95% intervals require two or more shared seeds.' : ''}
              {methods.some((m: Dict) => m.samples.length !== seeds.length)
                ? ' · * Excluded from paired statistics.'
                : ''}
            </p>
          </Panel>
        )
      })}
    </div>
  )
}

function Definitions({ data }: { data: Dict }) {
  return (
    <details className="an-card an-def">
      <summary>
        <Info size={16} />
        Metric definitions · {data.registry.profit.version}
      </summary>
      <p>
        Frame windows include their start and exclude their end. The ledger and travel column refer to the platform
        earning or spending the amount. Assignments count parcels by origin.
      </p>
      <dl>
        {Object.entries<Dict>(data.registry).map(([id, m]) => (
          <div key={id}>
            <dt>
              {m.name} · {m.unit}
            </dt>
            <dd>{m.formula}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

export default function Analysis({ experiment, run, onSelect }: Props) {
  const [filters, setFilters] = useState<Filters>({})
  const [showExport, setExport] = useState(false)
  const path = '/api/runs/' + run.id + '/analysis'
  const params = '?' + new URLSearchParams(filters)
  const query = useQuery({
    queryKey: ['analysis', run.id, params, experiment.runs.map((r) => [r.id, r.status])],
    queryFn: () => api<Dict>(path + params),
    placeholderData: keepPreviousData,
  })
  if (query.error)
    return (
      <>
        <ErrorNotice error={query.error} />
        <Button onClick={() => setFilters({})}>Reset filters</Button>
      </>
    )
  if (!query.data) return <Loading text="Reading run metrics…" />
  const data = query.data
  const { window: w, filters: f, reconciliation: check, run: meta } = data
  const steps = Math.ceil((w.limit_s - w.first_s) / w.step_s)
  const bounds = Array.from({ length: steps }, (_, i) => w.first_s + i * w.step_s).filter(
    (v, i) => steps <= 500 || v % 60 === 0 || i === 0,
  )
  bounds.push(w.limit_s)
  const filter = (values: Filters) => setFilters((current) => ({ ...current, ...values }))
  const report = path + '.html' + params
  return (
    <div className="an-wrap an-stack" aria-busy={query.isPlaceholderData}>
      <div className="an-between">
        <div className="an-row">
          <select aria-label="Platform" value={f.platform} onChange={(e) => filter({ platform: e.target.value })}>
            <option value="">
              {data.platform_ids.length === 1 ? 'Target · ' + data.platform_ids[0] : 'All platforms'}
            </option>
            {data.platform_ids.length > 1 && data.platform_ids.map((id: string) => <option key={id}>{id}</option>)}
          </select>
          <label>
            From{' '}
            <select value={w.start_s} onChange={(e) => filter({ start_s: e.target.value })}>
              {bounds
                .filter((t) => t < w.end_s)
                .map((t) => (
                  <option value={t} key={t}>
                    {clock(t)}
                  </option>
                ))}
            </select>
          </label>
          <label>
            To{' '}
            <select value={w.end_s} onChange={(e) => filter({ end_s: e.target.value })}>
              {bounds
                .filter((t) => t > w.start_s)
                .map((t) => (
                  <option value={t} key={t}>
                    {clock(t)}
                  </option>
                ))}
            </select>
          </label>
          {Object.keys(filters).length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setFilters({})}>
              Reset
            </Button>
          )}
        </div>
        <div className="an-row">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => document.getElementById('an-comparison')?.scrollIntoView({ behavior: 'smooth' })}
          >
            <ArrowDown />
            Compare runs
          </Button>
          <div className="an-export">
            <Button
              size="sm"
              disabled={query.isPlaceholderData}
              aria-expanded={showExport}
              onClick={() => setExport(!showExport)}
            >
              <Download />
              Export
            </Button>
            {showExport && !query.isPlaceholderData && (
              <div className="an-pop">
                <div className="an-between">
                  <b>Export results</b>
                  <button title="Close exports" onClick={() => setExport(false)}>
                    <X size={15} />
                  </button>
                </div>
                <a href={report} download>
                  <FileText size={15} />
                  HTML report
                </a>
                {['csv', 'json'].map((ext) => (
                  <a key={ext} download href={path + '.' + ext + params}>
                    <Download size={15} />
                    {ext.toUpperCase()} data
                  </a>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="an-between an-meta">
        <span title={run.id}>
          {modes[meta.mode]} · {names[meta.mechanism] ?? meta.mechanism} · {shortId(run.id)} · Seed {run.seed}
        </span>
        {check.status === 'matched' ? (
          <span className="an-ok">
            <CheckCircle2 size={14} />
            Run events match summary
          </span>
        ) : check.status === 'legacy' ? (
          <span>
            <Info size={14} />
            Saved batches · event details unavailable
          </span>
        ) : (
          <span className="an-warn">
            <Info size={14} />
            Summary mismatch · {check.differences.join(', ')}
          </span>
        )}
      </div>
      <Overview data={data} filter={filter} />
      <Geography key={params} data={data} filter={filter} />
      <Comparison data={data} onSelect={onSelect} />
      <Definitions data={data} />
    </div>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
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
import { api, label, mechanismNames as names, modes, type Dict, type Experiment, type Run } from './api'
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

type Props = {
  experiment: Experiment
  run: Run
  onSelect: (id: string) => void
  compare: boolean
  setCompare: (value: boolean) => void
}
type Filters = { platform?: string; start_s?: string; end_s?: string; parcel_type?: string; region?: string }
const colors = ['#245fe6', '#13aa9c', '#e59839', '#886bd4', '#dd6887', '#457d98', '#83a441', '#409fda']
const num = (v: number | null, dp = 0) =>
  v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: dp, minimumFractionDigits: dp })
const pct = (v: number) => num(v * 100, 1) + '%'
const pad = (v: number) => String(Math.floor(v)).padStart(2, '0')
const clock = (t: number) => [pad(t / 3600), pad((t / 60) % 60), pad(t % 60)].join(':')
const shortId = (id: string) => (id.startsWith('preset:') ? id.split(':')[1] + ' preset' : id.slice(0, 8))
const sourceLabel = ({ run, filters, profile, window: w }: Dict) =>
  [
    label(run.algorithm),
    'Seed ' + run.seed,
    shortId(run.id),
    filters.platform || profile.primary_platform || 'All platforms',
    clock(w.start_s) + '–' + clock(w.end_s),
  ].join(' · ')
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

function saveChart(chart: ECharts, title: string, source: string, format: string) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  const width = Math.max(chart.getWidth(), 420) + 32
  const ns = 'http://www.w3.org/2000/svg'
  const figure = document.createElementNS(ns, 'svg')
  figure.setAttribute('xmlns', ns)
  figure.setAttribute('width', String(width))
  figure.setAttribute('font-family', 'Arial, sans-serif')
  let y = 10
  function line(value: string, heading: boolean) {
    y += heading ? 22 : 18
    const text = document.createElementNS(ns, 'text')
    text.setAttribute('x', '16')
    text.setAttribute('y', String(y))
    text.setAttribute('fill', heading ? '#142337' : '#526277')
    text.setAttribute('font-size', heading ? '16' : '12')
    if (heading) text.setAttribute('font-weight', 'bold')
    text.textContent = value
    figure.append(text)
  }
  line(title, true)
  ctx.font = '12px Arial, sans-serif'
  let part = ''
  for (const word of source.split(' ')) {
    if (part && ctx.measureText(part + ' ' + word).width > width - 36) {
      line(part, false)
      part = ''
    }
    part = part ? part + ' ' + word : word
  }
  line(part, false)
  const plot = new DOMParser().parseFromString(chart.renderToSVGString(), 'image/svg+xml').documentElement
  plot.setAttribute('x', String((width - chart.getWidth()) / 2))
  plot.setAttribute('y', String(y + 12))
  figure.append(plot)
  const height = y + 24 + chart.getHeight()
  figure.setAttribute('height', String(height))
  figure.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
  const svg = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(figure.outerHTML)
  function download(href: string) {
    const a = document.createElement('a')
    a.href = href
    a.download = titleId(title + ' ' + source).replaceAll(':', '') + '.' + format
    a.click()
  }
  if (format === 'svg') return download(svg)
  const img = new Image()
  img.onload = () => {
    canvas.width = width * 2
    canvas.height = height * 2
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
  source,
  caption,
  onClick,
  height = 225,
}: {
  option: Dict
  title: string
  source: string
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
        <span>{source}</span>
        <div>
          {['png', 'svg'].map((format) => (
            <button
              key={format}
              title={'Download ' + title + ' as ' + format.toUpperCase()}
              onClick={() => saveChart(graph.current!, title, source, format)}
            >
              {format.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
      <p className="an-hint">{caption}</p>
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
  const source = sourceLabel(data)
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
      name: 'Operating profit (OP)',
      k: 'profit',
      v: num(m.profit, 2),
      note: 'Realized ledger gains',
      Icon: ChartNoAxesCombined,
    },
    {
      name: 'Assignment rate (AR)',
      k: 'assignment_rate',
      v: pct(m.assignment_rate),
      note: num(m.assigned) + ' of ' + num(m.total) + ' sampled pickups',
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
      name: 'Batch time (BPT)',
      k: 'bpt_s',
      v: num(m.bpt_s * 1000, 2),
      unit: 'ms',
      note:
        num(m.active_batches) +
        (m.active_batches === 1 ? ' active frame · ' : ' active frames · ') +
        (data.profile.primary_platform || 'all platforms'),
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
          subtitle={minute ? 'Ledger gains per decision minute' : 'Ledger gains since the selected start'}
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
            title={minute ? 'Profit per minute (currency)' : 'Cumulative operating profit (currency)'}
            onClick={jump}
            source={source}
            caption={
              minute
                ? 'Select a bar to replay its first frame.'
                : 'Select a point to inspect settlement in the full replay.'
            }
          />
        </Panel>
        <Panel title="Pickup assignments" subtitle="Committed pickups by origin">
          <Chart
            option={bars}
            title="Pickup assignments by origin (parcels)"
            onClick={(e) => filter({ platform: e.name })}
            height={Math.max(225, rows.length * 21 + 62)}
            source={source}
            caption={
              data.filters.platform || rows.length === 1
                ? 'Local and cross-platform assignments.'
                : 'Select a bar to filter the run by origin.'
            }
          />
        </Panel>
      </div>
      <Panel
        title="Platform ledger"
        subtitle="Profit includes local, cross-platform and drop-off gains. Travel cost is fixed at assignment."
      >
        <div className="an-scroll">
          <table>
            <thead>
              <tr>
                {[
                  'Platform',
                  'Assigned',
                  'AR',
                  'Local',
                  'Cross · origin',
                  'Cross · serving',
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
                    {data.platform_ids.length > 1 ? (
                      <button onClick={() => filter({ platform: data.filters.platform ? '' : r.platform })}>
                        {r.platform}
                        {data.filters.platform && ' ×'}
                      </button>
                    ) : (
                      r.platform
                    )}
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
              {k === 'delivered' ? 'Drop-offs delivered' : registry[k].name}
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
  const source = sourceLabel(data)
  const parcelSource = [source, f.region, f.parcel_type].filter(Boolean).join(' · ')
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
            origin: i ? undefined : platform,
            itemStyle: { color: colors[(Number(platform.slice(1)) - 1) % colors.length] },
          })),
        ),
        links: flow.map((r: Dict) => ({
          source: 'From ' + r.origin,
          target: 'To ' + r.serving,
          value: r.count,
          origin: r.origin,
        })),
      },
    ],
  }
  const d = p.density
  const peak = d && Math.max(...d.cells.map((c: number[]) => c[2]))
  const detail = (e: Dict) => {
    const [x, y, n] = e.value
    return (
      num(n) +
      (n === 1 ? ' arrival' : ' arrivals') +
      ' · ' +
      d.longitude[x].toFixed(4) +
      '°, ' +
      d.latitude[y].toFixed(4) +
      '°'
    )
  }
  const heat = d && {
    grid: { left: 65, right: 22, bottom: 30, top: 12 },
    tooltip: { confine: true, formatter: detail },
    xAxis: { ...category(d.longitude.map((v: number) => v.toFixed(4))), axisLabel: { hideOverlap: true } },
    yAxis: { ...category(d.latitude.map((v: number) => v.toFixed(4))), axisLabel: { hideOverlap: true } },
    visualMap: {
      show: false,
      min: 0,
      max: peak,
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
      <Panel title="Platform flows" subtitle="Pickup origin → serving platform">
        {flow.length ? (
          <Chart
            title="Assigned pickups by origin and serving platform"
            option={sankey}
            height={Math.max(252, data.platform_ids.length * 24)}
            source={source}
            caption={
              num(data.metrics.local_count) +
              ' local · ' +
              num(data.metrics.cross_count) +
              ' cross-platform' +
              (data.platform_ids.length > 1 ? ' · Select a flow to filter by origin.' : '')
            }
            onClick={(e) => {
              if (e.data.origin && data.platform_ids.length > 1) filter({ platform: e.data.origin })
            }}
          />
        ) : (
          <div className="an-empty">
            {run.preset ? 'This replay stores assignment totals only.' : 'No assignments in this window.'}
          </div>
        )}
      </Panel>
      <Panel title="Parcel activity" subtitle="Region and type apply only to this panel.">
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
          <b>
            {num(p.arrivals)} {p.arrivals === 1 ? 'arrival' : 'arrivals'}
          </b>
        </div>
        {heat ? (
          <Chart
            title="Parcel arrivals per cell · Longitude × latitude"
            option={heat}
            height={185}
            onClick={(e) => setLocation(detail(e))}
            source={parcelSource}
            caption={
              location ||
              'Longitude × latitude · ' +
                (peak === 1 ? '1 arrival per cell' : '1–' + num(peak) + ' arrivals per cell')
            }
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
function display(key: string, value: number | null, difference = false) {
  if (value == null) return '—'
  const unit = key === 'assignment_rate' ? (difference ? ' pp' : '%') : key === 'bpt_s' ? ' ms' : ''
  return num(scaled(key, value), 2) + unit
}

function Delta({ metric, value }: { metric: string; value: number | null }) {
  if (value == null) return null
  return (
    <span className="an-delta">
      {value > 0 && '+'}
      {display(metric, value, true)}
    </span>
  )
}

function ComparisonGroup({
  data,
  group,
  metric,
  onSelect,
}: {
  data: Dict
  group: Dict
  metric: string
  onSelect: Props['onSelect']
}) {
  const { methods, seeds, mechanism, baseline } = group
  const name = names[mechanism] ?? mechanism
  const paired = methods.length > 1
  const allSeeds = [...new Set<number>(methods.flatMap((m: Dict) => m.samples.map((s: Dict) => s.seed)))].sort(
    (a, b) => a - b,
  )
  const showSpread = seeds.length > 1
  const chart = {
    grid: { ...grid, left: 68, top: 38 },
    legend: { ...legend, type: 'scroll' },
    tooltip: {
      ...tip,
      valueFormatter: (v: number) =>
        num(v, 2) + (metric === 'assignment_rate' ? '%' : metric === 'bpt_s' ? ' ms' : ''),
    },
    yAxis: {
      ...valueAxis,
      scale: true,
      axisLabel: { formatter: metric === 'assignment_rate' ? '{value}%' : '{value}' },
    },
    xAxis: category(seeds.map((seed: number) => 'Seed ' + seed)),
    series: methods.map((method: Dict) => ({
      type: 'line',
      name: label(method.algorithm),
      symbol: 'circle',
      symbolSize: 9,
      data: seeds.map((seed: number) => {
        const sample = method.samples.find((s: Dict) => s.seed === seed)
        return { value: scaled(metric, sample[metric]), id: sample.id }
      }),
    })),
  }
  const metricName = data.registry[metric].name
  const unit = metric === 'assignment_rate' ? '%' : metric === 'bpt_s' ? 'ms' : 'currency'
  return (
    <Panel
      title={name}
      subtitle={modes[group.mode] + (group.owner ? ' · ' + group.owner : '')}
      tools={
        <b className="an-sample">
          n = {seeds.length} · {paired ? 'matched' : 'successful'} {seeds.length === 1 ? 'seed' : 'seeds'}
        </b>
      }
    >
      <div className="an-scroll">
        <table aria-label={name + ' means'}>
          <thead>
            <tr>
              <th>Method</th>
              <th>Local matcher</th>
              {Object.entries(metrics).map(([key, text]) => (
                <th key={key} title={data.registry[key].name}>
                  Mean {text}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {methods.map((method: Dict) => (
              <tr key={method.algorithm}>
                <td>
                  <b>{label(method.algorithm)}</b>
                  {paired && method.algorithm === baseline && <span className="an-baseline">Baseline</span>}
                  {method.future_orders && <small>Uses future orders</small>}
                </td>
                <td>{label(method.matcher)}</td>
                {Object.keys(metrics).map((key) => (
                  <td key={key}>
                    <b>{display(key, method.statistics[key].mean)}</b>
                    <Delta metric={key} value={method.statistics[key].delta} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {paired && (
        <p className="an-explain">
          {seeds.length
            ? 'Differences are relative to ' +
              label(baseline) +
              ' on matched seeds. AR changes are in percentage points (pp).'
            : 'No seed has a successful run for every method in this group.'}
        </p>
      )}
      <h4 className="an-subheading">{metricName} by seed</h4>
      <div className="an-scroll">
        <table className="an-seeds" aria-label={name + ' ' + metricName + ' by seed'}>
          <thead>
            <tr>
              <th>Method</th>
              {showSpread && (
                <>
                  <th>Sample SD</th>
                  <th>95% t interval for mean</th>
                </>
              )}
              {allSeeds.map((seed) => (
                <th key={seed}>
                  Seed {seed}
                  {!seeds.includes(seed) && ' *'}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {methods.map((method: Dict) => {
              const stats = method.statistics[metric]
              return (
                <tr key={method.algorithm}>
                  <td>
                    <b>{label(method.algorithm)}</b>
                  </td>
                  {showSpread && (
                    <>
                      <td>{display(metric, stats.sd, true)}</td>
                      <td>
                        {display(metric, stats.lower)} to {display(metric, stats.upper)}
                      </td>
                    </>
                  )}
                  {allSeeds.map((seed) => {
                    const s = method.samples.find((item: Dict) => item.seed === seed)
                    return (
                      <td key={seed}>
                        {s?.status === 'succeeded' ? (
                          <button
                            aria-current={s.id === data.run.id}
                            title={'Open ' + label(method.algorithm) + ' · Seed ' + seed + ' · ' + s.id}
                            onClick={() => onSelect(s.id)}
                          >
                            {display(metric, s[metric])}
                            <Delta metric={metric} value={s.delta[metric]} />
                            <ArrowUpRight size={12} />
                          </button>
                        ) : (
                          (s?.status ?? '—')
                        )}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="an-explain">
        {showSpread
          ? 'Two-sided 95% Student t intervals estimate each method’s mean. With few seeds, intervals can be wide.' +
            (metric === 'assignment_rate' ? ' Intervals may extend outside 0–100%.' : '')
          : 'Sample SD and 95% t intervals require at least two successful seeds.'}
        {allSeeds.length !== seeds.length && ' * Excluded from group statistics.'}
      </p>
      {showSpread && (
        <Chart
          title={metricName + ' by seed · ' + unit}
          source={[data.experiment, name, modes[group.mode], group.owner, 'n = ' + seeds.length]
            .filter(Boolean)
            .join(' · ')}
          caption={metricName + ' · ' + unit + ' · Select a point to open its run.'}
          height={194}
          option={chart}
          onClick={(e) => onSelect(e.data.id)}
        />
      )}
    </Panel>
  )
}

function Comparison({ data, onSelect }: { data: Dict; onSelect: Props['onSelect'] }) {
  const [metric, setMetric] = useState('profit')
  return (
    <div id="an-comparison" className="an-stack">
      <div className="an-between">
        <div>
          <h2>Experiment comparison</h2>
          <p>Full evaluation windows · latest successful run per method and seed</p>
          {data.comparison.length > 1 && <p>Each mechanism has its own comparison group.</p>}
        </div>
        <div className="an-switch" aria-label="Metric by seed" role="group">
          {Object.keys(metrics).map((key) => (
            <button key={key} aria-pressed={key === metric} onClick={() => setMetric(key)}>
              {data.registry[key].name}
            </button>
          ))}
        </div>
      </div>
      {data.comparison.map((group: Dict) => (
        <ComparisonGroup key={group.mechanism} data={data} group={group} metric={metric} onSelect={onSelect} />
      ))}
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

export default function Analysis({ experiment, run, onSelect, compare, setCompare }: Props) {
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
  const { window: w, filters: f, reconciliation: check, run: meta, profile } = data
  const [hour, minute] = (profile.window_end ?? clock(w.limit_s)).split(':').map(Number)
  const arrivalEnd = 3600 * hour + 60 * minute
  const arrivalsOnly = w.start_s === w.first_s && w.end_s === arrivalEnd
  const steps = Math.ceil((w.limit_s - w.first_s) / w.step_s)
  const bounds = Array.from({ length: steps }, (_, i) => w.first_s + i * w.step_s).filter(
    (v, i) => steps <= 500 || v % 60 === 0 || i === 0,
  )
  bounds.push(w.limit_s)
  const filter = (values: Filters) => setFilters((current) => ({ ...current, ...values }))
  const exportParams = compare ? '' : params
  const partial = w.start_s !== w.first_s || w.end_s !== w.limit_s
  function openSample(id: string) {
    if (id !== run.id) return onSelect(id)
    setFilters({})
    setCompare(false)
    window.scrollTo(0, 0)
  }
  return (
    <div className="an-wrap an-stack" aria-busy={query.isPlaceholderData}>
      <div className="an-between">
        <div className="an-switch an-views" role="group" aria-label="Analysis view">
          <button aria-pressed={!compare} onClick={() => setCompare(false)}>
            Run overview
          </button>
          <button aria-pressed={compare} onClick={() => setCompare(true)}>
            Compare runs <span aria-hidden="true">{experiment.runs.length}</span>
          </button>
        </div>
        <div className="an-window">
          {profile.dataset_name && <b title={profile.dataset_name}>{profile.dataset_name}</b>}
          <span>
            Arrivals {profile.window_start ?? clock(w.first_s)}–{profile.window_end ?? clock(w.limit_s)}
          </span>
          <span>
            Evaluation {clock(w.first_s)}–{clock(w.limit_s)}
          </span>
          <span>{w.step_s} s frames</span>
        </div>
        <div
          className="an-export"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setExport(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setExport(false)
          }}
        >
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
              <p>
                {!compare && (partial || f.platform || f.region || f.parcel_type) ? 'Filtered run' : 'Full run'} ·{' '}
                {label(run.algorithm)} · Seed {run.seed}
                <br />
                Includes the full comparison.
              </p>
              <a href={path + '.html' + exportParams} download onClick={() => setExport(false)}>
                <FileText size={15} />
                HTML report
              </a>
              {['csv', 'json'].map((ext) => (
                <a key={ext} download href={path + '.' + ext + exportParams} onClick={() => setExport(false)}>
                  <Download size={15} />
                  {ext.toUpperCase()} data
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
      {compare ? (
        <Comparison data={data} onSelect={openSample} />
      ) : (
        <>
          <div className="an-row an-filter">
            <select
              aria-label="Platform"
              value={f.platform}
              onChange={(e) => filter({ platform: e.target.value })}
            >
              <option value="">
                {data.platform_ids.length === 1 ? 'Target · ' + data.platform_ids[0] : 'All platforms'}
              </option>
              {data.platform_ids.length > 1 &&
                data.platform_ids.map((id: string) => <option key={id}>{id}</option>)}
            </select>
            <label>
              From{' '}
              <select aria-label="From" value={w.start_s} onChange={(e) => filter({ start_s: e.target.value })}>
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
              Until{' '}
              <select aria-label="Until" value={w.end_s} onChange={(e) => filter({ end_s: e.target.value })}>
                {bounds
                  .filter((t) => t > w.start_s)
                  .map((t) => (
                    <option value={t} key={t}>
                      {clock(t)}
                    </option>
                  ))}
              </select>
            </label>
            {arrivalEnd < w.limit_s && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  filter({ start_s: String(w.first_s), end_s: String(arrivalsOnly ? w.limit_s : arrivalEnd) })
                }
              >
                {arrivalsOnly ? 'Full evaluation' : 'Arrival window'}
              </Button>
            )}
            {(partial || f.platform || f.region || f.parcel_type) && (
              <Button variant="ghost" size="sm" onClick={() => setFilters({})}>
                Reset
              </Button>
            )}
            <span className="an-meta">End excluded · AR uses all sampled pickups for the selected origins.</span>
          </div>
          <div className="an-between an-meta">
            <span title={run.id}>
              {f.platform || modes[meta.mode]} · {names[meta.mechanism] ?? meta.mechanism} · {shortId(run.id)} ·
              Seed {run.seed}
            </span>
            {check.status === 'matched' ? (
              <span className="an-ok">
                <CheckCircle2 size={14} />
                Full run events match summary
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
        </>
      )}
      <Definitions data={data} />
    </div>
  )
}

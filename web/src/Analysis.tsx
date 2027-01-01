import { t } from './i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  Database,
  Download,
  FileText,
  Info,
  ListFilter,
  Split,
  X,
} from 'lucide-react'
import { init, use, type ECharts } from 'echarts/core'
import { BarChart, HeatmapChart, LineChart, SankeyChart } from 'echarts/charts'
import {
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import {
  api,
  label,
  methodLabel,
  methods as methodNames,
  mechanismNames as names,
  modes,
  type Dict,
  type Experiment,
  type Run,
} from './api'
import { platformColor } from './platforms'
import { BatchOverview } from './BatchOverview'
import { currentWindow, ledgerWindow, openBatch, openProfit, rememberWindow, stored, viewQuery } from './study'
import { Button, ErrorNotice, Loading } from './ui'
import './analysis.css'

use([
  BarChart,
  HeatmapChart,
  LineChart,
  SankeyChart,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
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
export const clock = (t: number) => [pad(t / 3600), pad((t / 60) % 60), pad(t % 60)].join(':')
const decisionTime = (t: number) => (t % 60 ? clock(t) : clock(t).slice(0, 5))
export type Translate = (key: string) => string
const english: Translate = (text) => text
const shortId = (id: string, tr: Translate = t) =>
  id.startsWith('preset:') ? id.split(':')[1] + ' ' + tr('preset') : id.slice(0, 8)
const sourceLabel =
  ({ run, filters, profile, window: w }: Dict) =>
  (tr: Translate) =>
    [
      run.variant_name ?? tr(methodNames[run.algorithm] ?? run.algorithm),
      tr('Seed') + ' ' + run.seed,
      shortId(run.id, tr),
      filters.platform || profile.primary_platform || tr('All platforms'),
      clock(w.start_s) + '–' + clock(w.end_s),
    ].join(' · ')
const grid = { top: 16, bottom: 32, left: 55, right: 23 }
const valueAxis = {
  type: 'value',
  splitNumber: 4,
  splitLine: { lineStyle: { color: '#e1e8f1', type: 'dashed' } },
}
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

export function Chart({
  option,
  title,
  source,
  caption,
  onClick,
  height = 225,
}: {
  option: (tr: Translate) => Dict
  title: string | ((tr: Translate) => string)
  source: (tr: Translate) => string
  caption: string
  onClick?: (e: Dict) => void
  height?: number
}) {
  const root = useRef<HTMLDivElement>(null)
  const graph = useRef<ECharts | null>(null)
  const heading = typeof title === 'string' ? t(title) : title(t)
  const settings = (tr: Translate): Dict => ({
    animation: false,
    color: colors,
    textStyle: { fontFamily: 'Inter Variable, Inter, sans-serif', fontSize: 11, color: '#607086' },
    ...option(tr),
  })
  function download(format: string) {
    const current = graph.current!
    const figure = init(null, undefined, {
      renderer: 'svg',
      ssr: true,
      width: current.getWidth(),
      height: current.getHeight(),
    })
    try {
      const plot = settings(english)
      if (plot.legend) {
        const live = current.getOption() as Dict
        const selected = live.legend[0].selected
        plot.legend = {
          ...plot.legend,
          selected: Object.fromEntries(
            plot.series.map((series: Dict, i: number) => [
              series.name,
              selected[live.series[i].name] !== false,
            ]),
          ),
        }
      }
      figure.setOption(plot)
      saveChart(figure, typeof title === 'string' ? title : title(english), source(english), format)
    } finally {
      figure.dispose()
    }
  }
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
    chart.setOption(settings(t), true)
    chart.off('click')
    if (onClick) chart.on('click', onClick)
  }, [option, onClick])
  return (
    <>
      <div className="an-plot" style={{ height }} role="img" aria-label={heading} ref={root} />
      <div className="an-footer">
        <div>
          <span>{source(t)}</span>
          <p className="an-hint">{caption}</p>
        </div>
        <div>
          {['png', 'svg'].map((format) => (
            <button
              key={format}
              title={t('Download {{title}} as {{format}}', { title: heading, format: format.toUpperCase() })}
              onClick={() => download(format)}
            >
              {format.toUpperCase()}
            </button>
          ))}
        </div>
      </div>
    </>
  )
}

export function Panel({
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

function ProfitTrend({ timeline, color }: { timeline: Dict[]; color: string }) {
  const values = timeline.map((frame) => frame.profit)
  const low = Math.min(0, ...values)
  const span = Math.max(0, ...values) - low || 1
  const points = values.map((v, i) => [
    2 + (84 * i) / Math.max(1, values.length - 1),
    33 - (29 * (v - low)) / span,
  ])
  const last = points.at(-1)
  if (!last) return null
  return (
    <svg className="an-trend" aria-hidden="true" viewBox="0 0 90 38" fill="none">
      <polygon points={[[2, 36], ...points, [last[0], 36]].join(' ')} fill={color} opacity={0.1} />
      <polyline points={points.join(' ')} stroke={color} strokeWidth="2" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} fill={color} r="3" />
    </svg>
  )
}

function Overview({
  data,
  filter,
  arrivalEnd,
}: {
  data: Dict
  filter: (value: Filters) => void
  arrivalEnd: number
}) {
  const [minute, setMinute] = useState(false)
  const { metrics: m, registry, platforms: rows, run, window: w } = data
  const source = sourceLabel(data)
  const points = minute ? data.minutes : data.timeline
  const platform = data.filters.platform || data.profile.primary_platform
  const profitColor = platform ? platformColor(platform, data.platform_order) : colors[0]
  const cutoff = points.findIndex((p: Dict) => p.time_s === arrivalEnd)
  const tickStep = Math.ceil((w.end_s - w.start_s) / (8 * 60)) * 60
  const profit = (tr: Translate) => ({
    tooltip: tip,
    color: [profitColor],
    grid: { ...grid, left: 50, top: 24, right: 28 },
    yAxis: valueAxis,
    xAxis: {
      ...category(points.map((p: Dict) => decisionTime(p.time_s))),
      boundaryGap: minute || points.length === 1,
      axisLabel: {
        hideOverlap: true,
        margin: 12,
        interval:
          w.end_s - w.start_s > 180 ? (i: number) => i === 0 || points[i].time_s % tickStep === 0 : 'auto',
      },
    },
    series: [
      {
        type: minute ? 'bar' : 'line',
        name: tr(minute ? 'Minute gain' : 'Cumulative profit'),
        data: points.map((p: Dict) => p.profit),
        barMaxWidth: 54,
        symbol: 'circle',
        symbolSize: points.length > 40 ? 3.5 : 8,
        lineStyle: { width: 2.6 },
        markLine: cutoff > 0 && {
          silent: true,
          symbol: 'none',
          lineStyle: { type: 'dashed', color: '#8496ac', width: 1.3 },
          label: {
            position: 'end',
            color: '#50647c',
            fontSize: 11,
            align: cutoff < points.length * 0.5 ? 'left' : 'right',
            formatter: tr('Arrivals close') + ' · ' + decisionTime(arrivalEnd),
          },
          data: [{ xAxis: cutoff }],
        },
        itemStyle: { borderRadius: [4, 4, 0, 0] },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: profitColor + '48' },
              { offset: 1, color: profitColor + '04' },
            ],
          },
        },
      },
    ],
  })
  function jump(e: Dict) {
    const time = Math.max(w.start_s, points[e.dataIndex].time_s)
    const index = Math.floor((time - w.first_s) / w.step_s)
    openBatch(run.id, index + 1)
  }
  const largest = Math.max(...rows.map((r: Dict) => r.total))
  const bars = (tr: Translate) => ({
    color: ['#5475c2', '#12a795', '#e2e9f3'],
    legend,
    grid: { ...grid, left: 48, top: 36, bottom: 28 },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: { ...valueAxis, minInterval: 1, splitNumber: 5 },
    yAxis: {
      ...category(rows.map((r: Dict) => r.platform)),
      inverse: true,
      axisLabel: {
        formatter: (id: string, i: number) => '{dot' + i + '|●} ' + id,
        rich: Object.fromEntries(
          rows.map((r: Dict, i: number) => [
            'dot' + i,
            { color: platformColor(r.platform, data.platform_order) },
          ]),
        ),
        color: '#31455f',
        fontWeight: 600,
      },
    },
    series: ['Local', 'Cross-platform', 'Unassigned in window'].map((name, i) => ({
      type: 'bar',
      stack: 'assignments',
      name: tr(name),
      barMaxWidth: 30,
      data: rows.map((r: Dict) => [r.local_count, r.cross_count, r.total - r.assigned][i]),
      label: {
        show: true,
        position: 'inside',
        fontWeight: 600,
        color: i === 2 ? '#43546a' : 'white',
        formatter: ({ value }: Dict) => (value > largest * 0.07 ? num(value) : ''),
      },
      itemStyle: { borderRadius: i === 0 ? [4, 0, 0, 4] : i === 2 ? [0, 4, 4, 0] : 0 },
    })),
  })
  const tiles = [
    {
      name: t('Operating profit (OP)'),
      k: 'profit',
      v: num(m.profit, 2),
      note: t('Realized ledger gains'),
      graphic: <ProfitTrend timeline={data.timeline} color={profitColor} />,
    },
    {
      name: t('Assignment rate (AR)'),
      k: 'assignment_rate',
      v: pct(m.assignment_rate),
      note: t('{{assigned}} of {{total}} sampled pickups', {
        assigned: num(m.assigned),
        total: num(m.total),
      }),
      graphic: (
        <svg className="an-ring" aria-hidden="true" viewBox="0 0 44 44">
          <circle cx="22" cy="22" r="18" stroke="#e3efee" />
          <circle
            cx="22"
            cy="22"
            r="18"
            stroke="#0ea58f"
            strokeDasharray={100 * m.assignment_rate + ' 100'}
            pathLength="100"
            transform="rotate(-90 22 22)"
          />
        </svg>
      ),
    },
    {
      name: t('Cross-platform'),
      k: 'cross_count',
      v: num(m.cross_count),
      note: t('{{local}} local · {{assigned}} assigned', {
        local: num(m.local_count),
        assigned: num(m.assigned),
      }),
      graphic: <Split className="an-cross" size={36} />,
    },
    {
      name: t('Batch time (BPT)'),
      k: 'bpt_s',
      v: num(m.bpt_s * 1000, 2),
      unit: 'ms',
      note:
        num(m.active_batches) +
        ' ' +
        t(m.active_batches === 1 ? 'active frame' : 'active frames') +
        ' · ' +
        (data.profile.primary_platform || t('all platforms')),
      graphic: <Clock3 className="an-clock" size={36} />,
    },
  ]
  return (
    <>
      <div className="an-card an-cards">
        {tiles.map(({ name, k, v, note, unit, graphic }) => (
          <div className="an-tile" key={k} title={t(registry[k].formula)}>
            <span>{name}</span>
            <div className="an-between">
              <strong>
                {v}
                <small>{unit}</small>
              </strong>
              {graphic}
            </div>
            <p>{note}</p>
          </div>
        ))}
      </div>
      <div className="an-grid">
        <Panel
          title={t('Operating profit')}
          subtitle={
            minute ? t('Ledger gains per decision minute') : t('Ledger gains since the selected start')
          }
          tools={
            <div className="an-switch">
              {['Cumulative', 'Per minute'].map((title, i) => (
                <button key={title} aria-pressed={minute === !!i} onClick={() => setMinute(!!i)}>
                  {t(title)}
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
                ? t('Select a bar to replay its first frame.')
                : t('Select a point to inspect settlement in the full replay.')
            }
          />
        </Panel>
        <Panel title={t('Pickup assignments')} subtitle={t('Full pickup sample by origin')}>
          <Chart
            option={bars}
            title="Pickup assignments by origin (parcels)"
            onClick={
              data.platform_ids.length > 1
                ? (e) => filter({ platform: data.filters.platform ? '' : e.name })
                : undefined
            }
            height={Math.max(225, rows.length * 21 + 62)}
            source={source}
            caption={
              data.filters.platform
                ? t('Select the bar to show all platforms.')
                : rows.length === 1
                  ? t('Local and cross-platform assignments.')
                  : t('Select a bar to filter the run by origin.')
            }
          />
        </Panel>
      </div>
      <Panel
        title={t('Platform ledger')}
        subtitle={t(
          'Profit includes local, cross-platform and drop-off gains. Travel cost is fixed at assignment.',
        )}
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
                ].map((column) => (
                  <th key={column}>{t(column)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r: Dict) => (
                <tr key={r.platform}>
                  <td>
                    <i
                      className="an-dot"
                      style={{ background: platformColor(r.platform, data.platform_order) }}
                    />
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
                  <td>
                    <span className="an-rate">
                      <i>
                        <span
                          style={{
                            width: 100 * r.assignment_rate + '%',
                            background: platformColor(r.platform, data.platform_order),
                          }}
                        />
                      </i>
                      {pct(r.assignment_rate)}
                    </span>
                  </td>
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
            <span key={k} title={t(registry[k].formula)}>
              {k === 'delivered' ? t('Drop-offs delivered') : t(registry[k].name)}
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
  const [location, setLocation] = useState<Dict | null>(null)
  const { run, parcels: p, filters: f, window: w } = data
  const [unit, setUnit] = useState('count')
  const [edge, setEdge] = useState('')
  const flow = data.flow.filter((r: Dict) => unit === 'count' || r.payment > 0)
  const key = (r: Dict) => r.origin + ' → ' + r.serving
  const selected = flow.find((r: Dict) => key(r) === edge)
  const cell = useQuery({
    queryKey: ['cell', run.id, w, f, location, viewQuery().toString()],
    enabled: !!location,
    queryFn: () => {
      const [x, y] = location!.value
      const search = viewQuery()
      for (const [k, v] of Object.entries({ ...f, x, y, start_s: w.start_s, end_s: w.end_s }))
        search.set(k, String(v))
      return api<Dict>('/api/runs/' + run.id + '/analysis/cell?' + search)
    },
  })
  const source = sourceLabel(data)
  const parcelSource = (tr: Translate) =>
    [source(tr), f.region, f.parcel_type && tr(f.parcel_type)].filter(Boolean).join(' · ')
  const sankey = (tr: Translate) => ({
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
            name: tr(i ? 'To' : 'From') + ' ' + platform,
            origin: i ? undefined : platform,
            itemStyle: { color: platformColor(platform, data.platform_order) },
          })),
        ),
        links: flow.map((r: Dict) => ({
          source: tr('From') + ' ' + r.origin,
          target: tr('To') + ' ' + r.serving,
          value: r[unit],
          edge: key(r),
          lineStyle: { opacity: key(r) === edge ? 0.83 : 0.32 },
        })),
      },
    ],
  })
  const d = p.density
  const peak = d && Math.max(...d.cells.map((c: number[]) => c[2]))
  const detail = (e: Dict) => {
    const [x, y, n] = e.value
    return (
      num(n) +
      ' ' +
      t(n === 1 ? 'arrival' : 'arrivals') +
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
    xAxis: {
      ...category(d.longitude.map((v: number) => v.toFixed(4))),
      axisLabel: { hideOverlap: true },
      splitLine: { show: true, lineStyle: { color: '#eef3f8' } },
    },
    yAxis: {
      ...category(d.latitude.map((v: number) => v.toFixed(4))),
      axisLabel: { hideOverlap: true },
      splitLine: { show: true, lineStyle: { color: '#eef3f8' } },
    },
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
      <Panel title={t('Platform flows')} subtitle={t('Pickup origin → serving platform')}>
        {data.flow.length > 0 && <div className="an-row">
          <select aria-label={t('Flow width')} value={unit} onChange={e => { setUnit(e.target.value); setEdge('') }}>
            <option value="count">{t('Pickup count')}</option>
            <option value="payment">{t('Payment transferred')}</option>
          </select>
          <select aria-label={t('Trace a flow')} value={edge} onChange={e => setEdge(e.target.value)}>
            <option value="">{t('Trace a flow')}</option>
            {flow.map((r: Dict) => <option key={key(r)} value={key(r)}>{key(r)} · {num(r[unit], 2)}</option>)}
          </select>
        </div>}
        {flow.length ? (
          <Chart
            title={unit === 'count' ? 'Assigned pickups by origin and serving platform' : 'Payment transferred'}
            option={sankey}
            height={Math.max(252, data.platform_ids.length * 24)}
            source={source}
            caption={
              t('{{local}} local · {{cross}} cross-platform', {
                local: num(data.metrics.local_count),
                cross: num(data.metrics.cross_count),
              }) + (data.platform_ids.length > 1 ? ' · ' + t('Select a link to trace its orders or a source to filter.') : '')
            }
            onClick={(e) => {
              if (e.data.edge) setEdge(e.data.edge)
              else if (e.data.origin && data.platform_ids.length > 1) filter({ platform: e.data.origin })
            }}
          />
        ) : (
          <div className="an-empty">
            {unit === 'payment' ? t('No payments in this window.') : run.preset
              ? t('This replay stores assignment totals only.')
              : t('No assignments in this window.')}
          </div>
        )}
        {selected && <div className="an-drill">
          <strong>{edge} · {t('Assignment')} → {t('Order trace')}</strong>
          {selected.orders.map((o: Dict) => <button key={o.assignment_id ?? o.parcel_id}
            title={o.parcel_id} onClick={() => openProfit(run.id, o.batch, o.parcel_id)}>
            B{o.batch} · {o.assignment_id?.slice(0, 19) ?? o.parcel_id}
            {o.payment != null && ' · ' + t('Payment') + ' ' + num(o.payment, 4)} <ArrowUpRight size={12}/>
          </button>)}
        </div>}
      </Panel>
      <Panel title={t('Parcel activity')} subtitle={t('Region and type apply only to this panel.')}>
        <div className="an-row">
          <select
            aria-label={t('Parcel region')}
            value={f.region}
            onChange={(e) => filter({ region: e.target.value })}
          >
            <option value="">{t('All regions')}</option>
            {p.regions.map((r: string) => (
              <option key={r}>{r}</option>
            ))}
          </select>
          <select
            aria-label={t('Parcel type')}
            value={f.parcel_type}
            onChange={(e) => filter({ parcel_type: e.target.value })}
          >
            <option value="">{t('All types')}</option>
            {p.types.map((kind: string) => (
              <option key={kind} value={kind}>
                {kind === 'pickup' ? t('Pickups') : t('Drop-offs')}
              </option>
            ))}
          </select>
          <b>
            {num(p.arrivals)} {t(p.arrivals === 1 ? 'arrival' : 'arrivals')}
          </b>
        </div>
        {heat ? (
          <Chart
            title="Parcel arrivals per cell · Longitude × latitude"
            option={() => heat}
            height={185}
            onClick={(e) => setLocation({ value: e.value })}
            source={parcelSource}
            caption={
              location
                ? detail(location)
                : t('Longitude × latitude') +
                  ' · ' +
                  (peak === 1
                    ? t('1 arrival per cell')
                    : t('1–{{peak}} arrivals per cell', { peak: num(peak) }))
            }
          />
        ) : (
          <div className="an-empty">{t('No arrivals match these filters.')}</div>
        )}
        {!!d?.bins?.length && <div className="an-drill">
          <select aria-label={t('Trace a cell')} value={location?.value.join(',') ?? ''}
            onChange={e => setLocation(e.target.value ? {value:e.target.value.split(',').map(Number)} : null)}>
            <option value="">{t('Trace a cell')}</option>
            {d.cells.map((value: number[]) => <option key={value.join(',')} value={value.join(',')}>{detail({value})}</option>)}
          </select>
          {location && cell.isFetching && <Loading text="Loading…" />}
          {location && cell.error && <ErrorNotice error={cell.error}/>}
          {location && cell.data?.orders.map((o: Dict) => <button key={o.parcel_id} title={o.parcel_id}
            onClick={() => openBatch(run.id, o.batch, o.parcel_id, 1, d.bins.find((v: Dict) =>
              v.x === location.value[0] && v.y === location.value[1])?.bounds)}>
            {o.label} · B{o.batch} · {clock(o.arrival_s)} <ArrowUpRight size={12}/>
          </button>)}
        </div>}
        {p.activity && (
          <p className="an-activity">
            {num(p.activity.collected)} {t('collected ·')} {num(p.activity.unloaded)} {t('unloaded ·')}{' '}
            {num(p.activity.delivered)} {t('delivered ·')} {num(p.activity.expired)} {t('expired')}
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

type SetBaseline = (key: string, algorithm: string) => void
export function Baseline({ group, change }: { group: Dict; change: SetBaseline }) {
  const missing = !group.methods.some((m: Dict) => m.algorithm === group.baseline)
  if (group.methods.length < 2 && !missing) return null
  return (
    <label>
      {t('Baseline')}
      <select value={group.baseline} onChange={(e) => change(group.key, e.target.value)}>
        {missing && <option value={group.baseline} disabled>{label(group.baseline)} · {t('Unavailable')}</option>}
        {group.methods.map(({ algorithm }: Dict) => (
          <option key={algorithm} value={algorithm}>
            {label(algorithm)}
          </option>
        ))}
      </select>
    </label>
  )
}

function ComparisonGroup({
  data,
  group,
  metric,
  onSelect,
  change,
}: {
  data: Dict
  group: Dict
  metric: string
  onSelect: Props['onSelect']
  change: SetBaseline
}) {
  const { methods, seeds, mechanism, baseline } = group
  const name = names[mechanism] ?? mechanism
  const paired = methods.length > 1
  const allSeeds = [
    ...new Set<number>(methods.flatMap((m: Dict) => m.samples.map((s: Dict) => s.seed))),
  ].sort((a, b) => a - b)
  const showSpread = seeds.length > 1
  const chart = (tr: Translate) => ({
    grid: { ...grid, left: 58, right: 16, top: 38 },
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
    xAxis: category(seeds.map((seed: number) => tr('Seed') + ' ' + seed)),
    series: methods.map((method: Dict, index: number) => ({
      type: 'line',
      name: tr(methodNames[method.algorithm] ?? method.algorithm),
      symbol: index % 2 ? 'diamond' : 'circle',
      symbolSize: index % 2 ? 13 : 10,
      lineStyle: { width: 2.6 },
      itemStyle: { borderColor: '#fff', borderWidth: 1.5 },
      data: seeds.map((seed: number) => {
        const sample = method.samples.find((s: Dict) => s.seed === seed)
        return { value: scaled(metric, sample[metric]), id: sample.id }
      }),
    })),
  })
  const metricName = data.registry[metric].name
  const unit = metric === 'assignment_rate' ? '%' : metric === 'bpt_s' ? 'ms' : 'currency'
  return (
    <Panel
      title={t(name)}
      subtitle={t(modes[group.mode]) + (group.owner ? ' · ' + group.owner : '')}
      tools={
        <div className="an-row">
          <Baseline group={group} change={change} />
          <b className="an-sample">
            n = {seeds.length} ·{' '}
            {paired
              ? t(seeds.length === 1 ? 'matched seed' : 'matched seeds')
              : t(seeds.length === 1 ? 'successful seed' : 'successful seeds')}
          </b>
        </div>
      }
    >
      <div className="an-scroll">
        <table className="an-means" aria-label={t(name) + ' ' + t('means')}>
          <thead>
            <tr>
              <th>{t('Method')}</th>
              <th>{t('Local matcher')}</th>
              {Object.entries(metrics).map(([key, text]) => (
                <th
                  key={key}
                  title={t(data.registry[key].name)}
                  className={key === metric ? 'an-selected' : ''}
                >
                  {t('Mean')} {text}
                  {paired && <span className="an-difference">Δ</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {methods.map((method: Dict, index: number) => (
              <tr key={method.algorithm}>
                <td>
                  <i className="an-dot" style={{ background: colors[index % colors.length] }} />
                  <b>{label(method.algorithm)}</b>
                  {paired && method.algorithm === baseline && (
                    <span className="an-baseline">{t('Baseline')}</span>
                  )}
                  {method.future_orders && <small>{t('Uses future orders')}</small>}
                </td>
                <td>{label(method.matcher)}</td>
                {Object.keys(metrics).map((key) => (
                  <td key={key} className={key === metric ? 'an-selected' : ''}>
                    <b>{display(key, method.statistics[key].mean)}</b>
                    {paired && (
                      <span className="an-difference">
                        {method.statistics[key].delta == null ? (
                          '—'
                        ) : (
                          <Delta metric={key} value={method.statistics[key].delta} />
                        )}
                      </span>
                    )}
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
            ? t(
                'Differences are relative to {{baseline}} on matched seeds. AR changes are in percentage points (pp).',
                { baseline: label(baseline) },
              )
            : t('No seed has a successful run for every method in this group.')}
        </p>
      )}
      {group.excluded.map((row: Dict) => (
        <p key={row.seed} className="an-explain">
          {t('Seed')} {row.seed} {t('excluded ·')}{' '}
          {row.reasons.map((reason: string) => t(reason)).join(' · ')}
        </p>
      ))}
      <h4 className="an-subheading">
        {t(metricName)} {t('by seed')}
      </h4>
      <div className={showSpread ? 'an-breakdown' : ''}>
        {showSpread && (
          <div className="an-graph">
            <Chart
              title={(tr) => tr(metricName) + ' ' + tr('by seed') + ' · ' + tr(unit)}
              source={(tr) =>
                [data.experiment, tr(name), tr(modes[group.mode]), group.owner, 'n = ' + seeds.length]
                  .filter(Boolean)
                  .join(' · ')
              }
              caption={t(metricName) + ' · ' + t(unit) + ' · ' + t('Select a point to open its run.')}
              height={198}
              option={chart}
              onClick={(e) => onSelect(e.data.id)}
            />
          </div>
        )}
        <div>
          <div className="an-scroll">
            <table className="an-seeds" aria-label={t(name) + ' ' + t(metricName) + ' ' + t('by seed')}>
              <thead>
                <tr>
                  <th>{t('Seed')}</th>
                  {methods.map((method: Dict, index: number) => (
                    <th key={method.algorithm}>
                      <i className="an-dot" style={{ background: colors[index % colors.length] }} />
                      {label(method.algorithm)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {allSeeds.map((seed) => (
                  <tr key={seed}>
                    <td>
                      <b>
                        {seed}
                        {!seeds.includes(seed) && ' *'}
                      </b>
                    </td>
                    {methods.map((method: Dict) => {
                      const sample = method.samples.find((item: Dict) => item.seed === seed)
                      return (
                        <td key={method.algorithm}>
                          {sample?.status === 'succeeded' ? (
                            <button
                              aria-current={sample.id === data.run.id}
                              title={t('Open {{method}} · Seed {{seed}} · {{id}}', {
                                method: label(method.algorithm),
                                seed,
                                id: sample.id,
                              })}
                              onClick={() => onSelect(sample.id)}
                            >
                              {display(metric, sample[metric])}
                              <Delta metric={metric} value={sample.delta[metric]} />
                              <ArrowUpRight size={12} />
                            </button>
                          ) : (
                            t(sample?.status ?? '—')
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
              {showSpread && (
                <tfoot>
                  <tr>
                    <td>{t('Sample SD')}</td>
                    {methods.map((method: Dict) => (
                      <td key={method.algorithm}>{display(metric, method.statistics[metric].sd, true)}</td>
                    ))}
                  </tr>
                  <tr>
                    <td>{t('95% t interval')}</td>
                    {methods.map((method: Dict) => {
                      const stats = method.statistics[metric]
                      return (
                        <td key={method.algorithm}>
                          {display(metric, stats.lower)} {t('to')} {display(metric, stats.upper)}
                        </td>
                      )
                    })}
                  </tr>
                  {paired && (
                    <tr>
                      <td>{t('Paired Δ · 95% t interval')}</td>
                      {methods.map((method: Dict) => {
                        const stats = method.differences[metric]
                        return (
                          <td key={method.algorithm}>
                            {stats.n > 1
                              ? display(metric, stats.lower, true) +
                                ' ' +
                                t('to') +
                                ' ' +
                                display(metric, stats.upper, true)
                              : '—'}
                          </td>
                        )
                      })}
                    </tr>
                  )}
                </tfoot>
              )}
            </table>
          </div>
          <p className="an-explain">
            {showSpread
              ? t(
                  'Two-sided 95% Student t intervals estimate each method’s mean. With few seeds, intervals can be wide.',
                ) + (metric === 'assignment_rate' ? ' ' + t('Intervals may extend outside 0–100%.') : '')
              : t('Sample SD and 95% t intervals require at least two successful seeds.')}
            {allSeeds.length !== seeds.length && ' ' + t('* Excluded from group statistics.')}
          </p>
        </div>
      </div>
    </Panel>
  )
}

function Comparison({
  data,
  onSelect,
  change,
}: {
  data: Dict
  onSelect: Props['onSelect']
  change: SetBaseline
}) {
  const [metric, setMetric] = useState('profit')
  return (
    <div id="an-comparison" className="an-stack">
      <div className="an-between">
        <div>
          <h2>{t('Experiment comparison')}</h2>
          <p>{t('Full evaluation windows · selected successful runs on matched seeds')}</p>
          {data.comparison.length > 1 && <p>{t('Each mechanism has its own comparison group.')}</p>}
        </div>
        <div className="an-switch" aria-label={t('Metric by seed')} role="group">
          {Object.keys(metrics).map((key) => (
            <button key={key} aria-pressed={key === metric} onClick={() => setMetric(key)}>
              {t(data.registry[key].name)}
            </button>
          ))}
        </div>
      </div>
      {data.comparison.map((group: Dict) => (
        <ComparisonGroup
          key={group.key}
          data={data}
          group={group}
          metric={metric}
          onSelect={onSelect}
          change={change}
        />
      ))}
    </div>
  )
}

function Definitions({ data }: { data: Dict }) {
  return (
    <details className="an-card an-def">
      <summary>
        <Info size={16} />
        {t('Metric definitions ·')} {data.registry.profit.version}
      </summary>
      <p>
        {t(
          'Frame windows include their start and exclude their end. The ledger and travel column refer to the platform earning or spending the amount. Assignments count parcels by origin.',
        )}
      </p>
      <dl>
        {Object.entries<Dict>(data.registry).map(([id, m]) => (
          <div key={id}>
            <dt>
              {t(m.name)} · {t(m.unit)}
            </dt>
            <dd>{t(m.formula)}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

export default function Analysis({ experiment, run, onSelect, compare, setCompare }: Props) {
  const storage = 'profit/' + experiment.id
  const [filters, setFilters] = useState<Filters>(() => {
    const state = stored(storage)
    const own = state.overview?.[run.id] ?? {}
    if (state.filters == null && !location.hash.includes('window=')) return own
    return Object.fromEntries(Object.entries({
      region: own.region, parcel_type: own.parcel_type, ...currentWindow(experiment.id),
    }).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)]))
  })
  const [baselines, setBaselines] = useState(() => stored(storage).baselines ?? {})
  const [undo, setUndo] = useState<Filters>()
  const [showExport, setExport] = useState(false)
  const changeBaseline = (key: string, method: string) => {
    const next = { ...baselines, [key]: method }
    setBaselines(next)
    sessionStorage.setItem(storage, JSON.stringify({ ...stored(storage), baselines: next }))
  }
  const path = '/api/runs/' + run.id + '/analysis'
  const search = viewQuery()
  search.set('baselines', JSON.stringify(baselines))
  const params = '?' + new URLSearchParams([...search, ...new URLSearchParams(filters)])
  useEffect(() => {
    const previous = stored(storage)
    const overview = { ...previous.overview, [run.id]: filters }
    const ledger = ledgerWindow(filters)
    sessionStorage.setItem(storage, JSON.stringify({ ...previous, overview, filters: ledger, focus: {}, page: 0 }))
    rememberWindow(ledger)
  }, [storage, run.id, filters])
  const query = useQuery({
    queryKey: ['analysis', run.id, experiment.name, params, experiment.runs.map((r) => [r.id, r.status])],
    queryFn: () => api<Dict>(path + params),
    placeholderData: keepPreviousData,
  })
  if (query.error)
    return (
      <>
        <ErrorNotice error={query.error} />
        <Button onClick={() => setFilters({})}>{t('Reset filters')}</Button>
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
    (v, i) => steps <= 500 || v % 60 === 0 || i === 0 || v === w.start_s || v === w.end_s,
  )
  bounds.push(w.limit_s)
  const filter = (values: Filters) => {
    setUndo(filters)
    setFilters({ ...filters, ...values })
  }
  const exportParams = compare ? '?' + search : params
  const partial = w.start_s !== w.first_s || w.end_s !== w.limit_s
  function openSample(id: string) {
    if (id !== run.id) return onSelect(id)
    setCompare(false)
    window.scrollTo(0, 0)
  }
  return (
    <div className="an-wrap an-stack" aria-busy={query.isPlaceholderData}>
      <div className="an-between">
        <div className="an-switch an-views" role="group" aria-label={t('Analysis view')}>
          <button aria-pressed={!compare} onClick={() => setCompare(false)}>
            {t('Run overview')}
          </button>
          <button aria-pressed={compare} onClick={() => setCompare(true)}>
            {run.settings.variant_id ? t('Compare variants') : t('Compare runs')}{' '}
            <span aria-hidden="true">{experiment.runs.length}</span>
          </button>
          <button onClick={() => openProfit(run.id)}>
            {run.settings.variant_id ? t('View ledger') : t('Explain OP gap')}
          </button>
        </div>
        <div className="an-window">
          {profile.dataset_name && (
            <b title={profile.dataset_name}>
              <Database size={14} /> {profile.dataset_name}
            </b>
          )}
          <span>
            {t('Arrivals {{start}}–{{end}}', {
              start: profile.window_start ?? clock(w.first_s),
              end: profile.window_end ?? clock(w.limit_s),
            })}
          </span>
          <span>{t('Evaluation {{start}}–{{end}}', { start: clock(w.first_s), end: clock(w.limit_s) })}</span>
          <span>
            {w.step_s} {t('s frames')}
          </span>
        </div>
        <div
          className="an-export"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setExport(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && showExport) {
              e.preventDefault()
              setExport(false)
            }
          }}
        >
          <Button
            size="sm"
            disabled={query.isPlaceholderData}
            aria-expanded={showExport}
            onClick={() => setExport(!showExport)}
          >
            <Download />
            {t('Export')}
          </Button>
          {showExport && !query.isPlaceholderData && (
            <div className="an-pop">
              <div className="an-between">
                <b>{t('Export results')}</b>
                <button title={t('Close exports')} onClick={() => setExport(false)}>
                  <X size={15} />
                </button>
              </div>
              <p>
                {!compare && (partial || f.platform || f.region || f.parcel_type)
                  ? t('Filtered run')
                  : t('Full run')}{' '}
                · {methodLabel(run)} {t('· Seed')} {run.seed}
                <br />
                {t('Includes the full comparison.')}
              </p>
              <a href={path + '.html' + exportParams} download onClick={() => setExport(false)}>
                <FileText size={15} />
                {t('HTML report')}
              </a>
              {['csv', 'json'].map((ext) => (
                <a key={ext} download href={path + '.' + ext + exportParams} onClick={() => setExport(false)}>
                  <Download size={15} />
                  {ext.toUpperCase()} {t('data')}
                </a>
              ))}
            </div>
          )}
        </div>
      </div>
      {!compare && profile.allocation && profile.sources && (
        <details className="an-sources">
          <summary>
            {profile.allocation === 'weighted' ? t('Daily split') : t('Source platforms')} ·{' '}
            {profile.platforms} {t('platforms')}
            {' · '}
            {profile.source_timezones?.join(', ') || profile.timezone}
            {profile.allocation === 'weighted' && ' · ' + t('Partition seed') + ' ' + profile.partition_seed}
          </summary>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('Platform')}</th>
                  <th>{t('Source day')}</th>
                  <th>{t('Daily share')}</th>
                  <th>{t('Sampled pickups')}</th>
                  <th>{t('Sampled drop-offs')}</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries<string>(profile.sources).map(([id, day]) => {
                  const n = Object.values(profile.sources).filter((d) => d === day).length
                  return (
                    <tr key={id}>
                      <th scope="row">{id}</th>
                      <td>{day}</td>
                      <td>
                        {profile.allocation === 'weighted'
                          ? (profile.weights?.[id] ?? 100 / n).toLocaleString(undefined, {
                              maximumFractionDigits: 2,
                            }) + '%'
                          : t('Original')}
                      </td>
                      <td>{profile.sample_counts?.[id]?.pickup ?? '—'}</td>
                      <td>{profile.sample_counts?.[id]?.dropoff ?? '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {compare ? (
        <Comparison data={data} onSelect={openSample} change={changeBaseline} />
      ) : (
        <>
          <div className="an-row an-filter">
            {undo && <button className="undo-window" onClick={() => {setFilters(undo);setUndo(undefined)}}>{t('Undo filter change')}</button>}
            <ListFilter size={16} />
            <select
              aria-label={t('Platform')}
              value={f.platform}
              onChange={(e) => filter({ platform: e.target.value })}
            >
              <option value="">
                {data.platform_ids.length === 1
                  ? t('Target') + ' · ' + data.platform_ids[0]
                  : t('All platforms')}
              </option>
              {data.platform_ids.length > 1 &&
                data.platform_ids.map((id: string) => <option key={id}>{id}</option>)}
            </select>
            <label>
              {t('From')}{' '}
              <select
                aria-label={t('From')}
                value={w.start_s}
                onChange={(e) => filter({ start_s: e.target.value })}
              >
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
              {t('Until')}{' '}
              <select
                aria-label={t('Until')}
                value={w.end_s}
                onChange={(e) => filter({ end_s: e.target.value })}
              >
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
                {arrivalsOnly ? t('Full evaluation') : t('Arrival window')}
              </Button>
            )}
            {(partial || f.platform || f.region || f.parcel_type) && (
              <Button variant="ghost" size="sm" onClick={() => { setUndo(filters); setFilters({}) }}>
                {t('Reset')}
              </Button>
            )}
            <span className="an-meta">
              {t('End excluded · AR uses all sampled pickups for the selected origins.')}
            </span>
          </div>
          <div className="an-between an-meta">
            <span title={run.id}>
              {f.platform || t(modes[meta.mode])} · {t(names[meta.mechanism] ?? meta.mechanism)} ·{' '}
              {shortId(run.id)} {t('· Seed')} {run.seed}
            </span>
            {check.status === 'matched' ? (
              <span className="an-ok">
                <CheckCircle2 size={14} />
                {t('Full run events match summary')}
              </span>
            ) : check.status === 'legacy' ? (
              <span>
                <Info size={14} />
                {t('Saved batches · event details unavailable')}
              </span>
            ) : (
              <span className="an-warn">
                <Info size={14} />
                {t('Summary mismatch ·')} {check.differences.join(', ')}
              </span>
            )}
          </div>
          <BatchOverview
            key={meta.id}
            frames={data.batch_overview ?? data.timeline}
            window={w}
            arrivalEnd={arrivalEnd}
            clock={clock}
            disabled={query.isPlaceholderData}
            onSelect={(start, end) => filter({ start_s: String(start), end_s: String(end) })}
          />
          <Overview data={data} filter={filter} arrivalEnd={arrivalEnd} />
          <Geography key={params} data={data} filter={filter} />
        </>
      )}
      <Definitions data={data} />
    </div>
  )
}

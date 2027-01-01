import { useState } from 'react'
import { Chart, Panel, clock, type Translate } from './Analysis'
import { label, methods, type Dict } from './api'
import { t } from './i18n'
import './ledgerBridge.css'

const fixed = (v: number) => (v > 0 ? '+' : '') + v.toFixed(4)
const tint = (v: number) => v === 0 ? '#8495a9' : v < 0 ? '#bb5d36' : '#09816f'

type Bar = { name: string; value: number; order?: string; batch?: number; total?: boolean }
type Props = { data: Dict; a: Dict; b: Dict; update: (v: Dict) => void; strict: boolean }

export function LedgerBridge({ data, a, b, update, strict }: Props) {
  const [table, setTable] = useState(false)
  const left = a.scope, right = b.scope
  if (left.profit == null || right.profit == null || left.legacy || right.legacy) return null
  const bars: Bar[] = []
  for (const [pid, p] of Object.entries<Dict>(data.parcels)) {
    const base = left.orders[pid], other = right.orders[pid]
    if (base?.profit == null || other?.profit == null || base.profit === other.profit) continue
    bars.push({ name: p.label, value: other.profit - base.profit, order: pid,
      batch: other.credits.length ? other.batch : base.batch })
  }
  bars.sort((x, y) => Math.abs(y.value) - Math.abs(x.value))
  const bridge = bars.slice(0, 5)
  if (bars.length > 5) bridge.push({ name: 'Remaining orders', value: bars.slice(5).reduce((s, item) => s + item.value, 0) })
  const unlinked = data.restricted ? 0 : right.unattributed - left.unattributed
  if (unlinked) bridge.push({ name: 'Unattributed', value: unlinked })
  const residual = right.profit - left.profit - bridge.reduce((sum, r) => sum + r.value, 0)
  if (Math.abs(residual) > 1e-8) bridge.push({ name: 'Reconciliation gap', value: residual })
  const sequence: Bar[] = [
    { name: methods[a.algorithm] ?? a.algorithm, value: left.profit, total: true },
    ...bridge,
    { name: methods[b.algorithm] ?? b.algorithm, value: right.profit, total: true },
  ]
  const platforms = right.platforms.flatMap((p: Dict) => {
    const prior = left.platforms.find((v: Dict) => v.platform === p.platform)
    return prior?.profit == null || p.profit == null ? [] :
      [{ name: p.platform, value: p.profit - prior.profit }]
  }) as Bar[]
  const source = (tr: Translate) => [
    tr(methods[b.algorithm] ?? b.algorithm) + ' − ' + tr(methods[a.algorithm] ?? a.algorithm),
    tr('Seed') + ' ' + data.seed, data.filters.platform || tr('All ledgers'),
    clock(data.filters.start_s) + '–' + clock(data.filters.end_s),
    !strict && tr('Descriptive only'), data.restricted && tr('Linked credits'),
    data.filters.region, data.filters.parcel_type && tr(data.filters.parcel_type),
    data.filters.status && tr(data.filters.status), data.filters.divergent && tr('Pool disagreements'),
    left.run_id.slice(0, 8) + ' / ' + right.run_id.slice(0, 8),
  ].filter(Boolean).join(' · ')
  const choose = (item: Bar) => {
    if (item.order) update({ focus: { parcel: item.order, batch: item.batch }, page: undefined })
    else setTable(true)
  }
  const choosePlatform = (item: Bar) => update({
    filters: { ...data.filters, platform: data.filters.platform === item.name ? '' : item.name }, page: 0,
  })
  const waterfall = (tr: Translate) => {
    let running = 0
    const offsets = sequence.map(r => {
      const start = r.total ? 0 : running
      running = start + r.value
      return Math.min(start, running)
    })
    return {
      grid: { left: 12, right: 14, top: 28, bottom: 5, containLabel: true },
      tooltip: { confine: true, trigger: 'item', renderMode: 'richText',
        formatter: (e: Dict) => tr(sequence[e.dataIndex].name) + '  ' + fixed(sequence[e.dataIndex].value) },
      xAxis: { type: 'category', data: sequence.map(item => tr(item.name)), axisLabel: { interval: 0, rotate: 24, fontSize: 10 } },
      yAxis: { type: 'value', name: 'OP', splitLine: { lineStyle: { color: '#edf1f5' } } },
      series: [
        { type: 'bar', stack: 'op', silent: true, itemStyle: { color: 'transparent' }, data: offsets },
        { type: 'bar', stack: 'op', stackStrategy: 'all', barMaxWidth: 44,
          data: sequence.map(r => ({ value: Math.abs(r.value), itemStyle: { color: r.total ? '#3b69cf' : tint(r.value) } })),
          label: { show: true, position: 'top', fontSize: 10, hideOverlap: true,
            formatter: (e: Dict) => sequence[e.dataIndex].value.toFixed(2) }, labelLayout: { hideOverlap: true } },
      ],
    }
  }
  const byPlatform = () => ({
    grid: { left: 60, right: 62, top: 20, bottom: 5, containLabel: true },
    tooltip: { trigger: 'item', confine: true, valueFormatter: fixed },
    xAxis: { type: 'value', name: 'Δ OP', splitLine: { lineStyle: { color: '#edf1f5' } } },
    yAxis: { type: 'category', inverse: true, data: platforms.map(item => item.name) },
    series: [{ type: 'bar', barMaxWidth: 24, data: platforms.map(item => ({
      value: item.value, itemStyle: { color: tint(item.value), borderRadius: 3 },
      label: { show: true, position: item.value < 0 ? 'right' : 'left', formatter: fixed(item.value), fontSize: 11 },
    })) }],
  })
  return (
    <section className="op-bridge" aria-label={t('Reconcile the gap')}>
      <div className="an-between">
        <strong>{t('Reconcile the gap')} · {label(b.algorithm)} − {label(a.algorithm)}</strong>
        <div className="an-switch">
          <button aria-pressed={!table} onClick={() => setTable(false)}>{t('Charts')}</button>
          <button aria-pressed={table} onClick={() => setTable(true)}>{t('Table')}</button>
        </div>
      </div>
      {table ? (
        <div className="an-grid an-equal">
          {[[...bars, ...bridge.filter(row => !row.order && row.name !== 'Remaining orders')], platforms].map((items, i) => (
            <div key={i} className="an-card an-scroll">
              <table><thead><tr><th>{t(i ? 'Earning platform' : 'Order')}</th><th>Δ OP</th></tr></thead>
                <tbody>{items.map((item, j) => <tr key={j}><td>{i || item.order
                  ? <button onClick={() => i ? choosePlatform(item) : choose(item)}>{item.name}</button>
                  : t(item.name)}</td><td>{fixed(item.value)}</td></tr>)}</tbody>
                <tfoot><tr><th>{t('Total')}</th><th>{fixed(items.reduce((s, v) => s + v.value, 0))}</th></tr></tfoot>
              </table>
            </div>
          ))}
        </div>
      ) : (
        <div className="an-grid an-equal">
          <Panel title={t('Order waterfall')} subtitle={t('From reference OP to comparison OP')}>
            <Chart option={waterfall} title="Order waterfall" source={source}
              onClick={e => choose(sequence[e.dataIndex])} caption={t('Select a contribution to trace its order.')} />
          </Panel>
          <Panel title={t('Platform contributions')} subtitle={t('Same gap grouped by earning platform')}>
            <Chart option={byPlatform} title="Platform contributions" source={source}
              height={Math.max(225, platforms.length * 26)}
              onClick={e => choosePlatform(platforms[e.dataIndex])} caption={t('Select an earning platform to filter both charts.')} />
          </Panel>
        </div>
      )}
    </section>
  )
}

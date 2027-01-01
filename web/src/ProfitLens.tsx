import { ArrowUpRight } from 'lucide-react'
import { label, paymentName, type Dict } from './api'
import { t } from './i18n'
import { BatchOverview } from './BatchOverview'
import './investigation.css'

type Method = { algorithm: string; scope: Dict; group: Dict; future_orders: boolean }
type Props = {
  data: Dict
  state: Dict
  update: (patch: Dict) => void
  inspect: (data: Dict, run: string, batch: number, parcel?: string, stage?: number) => void
  clock: (n: number) => string
  pending: boolean
}

const signed = (n: number) => (n > 0 ? '+' : '') + n.toFixed(4)
const amount = (n: number | null) => n == null ? '—' : n.toFixed(4)

function pairs(data: Dict): Method[] {
  return data.groups.flatMap((group: Dict) => group.methods
    .filter((m: Dict) => m.scope)
    .map((m: Dict) => ({ algorithm: m.algorithm, scope: m.scope, group, future_orders: m.future_orders })))
}

export function selectedPair(data: Dict, state: Dict) {
  const rows = pairs(data)
  if (rows.length < 2) return null
  if (state.lens && (!rows.some(m => m.scope.run_id === state.lens.base) ||
    !rows.some(m => m.scope.run_id === state.lens.target))) return null
  const paired = rows.find(m => m.group.seeds.includes(data.seed) && m.algorithm !== m.group.baseline)
  const base = rows.find(m => m.scope.run_id === state.lens?.base)
    ?? rows.find(m => m.algorithm === paired?.group.baseline && m.group === paired.group) ?? rows[0]
  const target = rows.find(m => m !== base && m.scope.run_id === state.lens?.target)
    ?? rows.find(m => m !== base && m.group === base.group) ?? rows.find(m => m !== base)!
  const strict = base.group === target.group && base.group.seeds.includes(data.seed)
  return { rows, base, target, strict }
}

// A descriptive pair never alters the matched samples used by the report.
export function ProfitLens({ data, state, update, inspect, clock, pending }: Props) {
  const selection = selectedPair(data, state)
  if (!selection) return state.lens ? <div className="op-warning">
    {t('The selected pair is unavailable. Restore the original runs or select a new pair.')}
    <button onClick={() => update({lens: undefined})}>{t('Reset comparison')}</button></div> : null
  const { rows, base, target, strict } = selection
  const choose = (which: string, id: string) => {
    const lens = { base: base.scope.run_id, target: target.scope.run_id }
    if (id === lens[which === 'base' ? 'target' : 'base']) {
      update({ lens: { base: lens.target, target: lens.base } })
    } else update({ lens: { ...lens, [which]: id } })
  }
  const a = base.scope, b = target.scope
  const gap = a.profit == null || b.profit == null ? null : b.profit - a.profit
  const title = label(target.algorithm) + ' − ' + label(base.algorithm)
  const ledger = data.filters.platform || t('All ledgers')
  const keys = Object.keys(data.parcels)
  const items = keys.flatMap(id => {
    const left = a.orders[id], right = b.orders[id]
    if (left?.profit == null || right?.profit == null) return []
    const delta = right.profit - left.profit
    const posting = (right.credits.length ? right : left)
    const batch = posting.batch ?? left.batch ?? right.batch
    return delta && batch ? [{ id, batch, delta, label: data.parcels[id].label }] : []
  }).sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
  const selected = items.find(item => item.id === state.focus?.parcel)
  const top = items.slice(0, 5)
  if (selected && !top.includes(selected)) top[4] = selected
  const offscreen = items.reduce((sum, item) => top.includes(item) ? sum : sum + item.delta, 0)
  const peak = Math.abs(top[0]?.delta ?? 1)
  const { first_s, limit_s, step_s } = data.window
  const leftPoints: Dict[] = a.batch_overview ?? a.timeline
  const rightPoints: Dict[] = b.batch_overview ?? b.timeline
  const complete = leftPoints.length === Math.ceil((limit_s - first_s) / step_s) &&
    leftPoints.length === rightPoints.length && leftPoints.every((p, i) =>
      p.time_s === rightPoints[i].time_s && p.delta != null && rightPoints[i].delta != null)
  const frames = complete ? rightPoints.map((p, i) => ({
    time_s: p.time_s, delta: p.delta - leftPoints[i].delta, assigned: 0,
  })) : []
  const inspectBatch = (batch: number) => {
    const item = items.find(r => r.batch === batch)
    inspect(data, b.run_id, batch, item?.id)
  }
  function focus(item: typeof items[number]) {
    update({ focus: { parcel: item.id, batch: item.batch }, page: undefined })
    requestAnimationFrame(() => document.querySelector('.order-trace')?.scrollIntoView({ block: 'nearest' }))
  }
  return (
    <section className="ledger-lens" aria-label={t('Investigate the gap')} aria-busy={pending}>
      <div className="lens-left">
        <div className="lens-header">
          <div>
            <strong>{t('Investigate the gap')}</strong>
            <p>{ledger} · {t('Seed')} {data.seed} · {strict ? t('Matched inputs') : t('Descriptive only')}</p>
          </div>
          {[base, target].map((m, i) => (
            <label key={m.scope.run_id}>
              <select aria-label={t(i ? 'Compare method' : 'Reference method')}
                value={m.scope.run_id} disabled={pending} onChange={e => choose(i ? 'target' : 'base', e.target.value)}>
                {rows.map(r => <option key={r.scope.run_id} value={r.scope.run_id}>{label(r.algorithm)}</option>)}
              </select>
              <b>{amount(m.scope.profit)}</b>
            </label>
          ))}
          <div className="lens-amount"><small>Δ OP</small><b>{gap == null ? '—' : signed(gap)}</b></div>
        </div>
        {!strict && <p className="lens-reason">{[base, target].map(m => [
          label(m.algorithm), paymentName(m.group.mechanism), t(m.future_orders ? 'Future orders' : 'Current orders'),
        ].join(' · ')).join(' / ')} · {t('Excluded from paired estimates')}</p>}
        {complete && !data.restricted ? (
          <BatchOverview frames={frames} clock={clock} gap={{ label: title, batch: state.focus?.batch, inspect: inspectBatch }}
            window={{ first_s, limit_s, step_s, start_s: data.filters.start_s, end_s: data.filters.end_s }}
            arrivalEnd={limit_s} disabled={pending}
            onSelect={(start_s, end_s) => update({ filters: { ...state.filters, start_s, end_s }, page: 0 })} />
        ) : <p>{t(data.restricted ? 'Clear order filters to brush the entire ledger.' : 'The complete batch series is unavailable.')}</p>}
      </div>
      <div className="lens-orders">
        <div className="an-between"><strong>{t('Order contributions')}</strong><small>{t('Signed OP')}</small></div>
        {top.map(item => (
          <div key={item.id} className="lens-item">
            <button disabled={pending} aria-pressed={state.focus?.parcel === item.id} onClick={() => focus(item)}>
              <span>{item.label}</span>
              <span className="lens-rail"><i className={item.delta > 0 ? 'gain' : 'loss'} style={{ width: Math.abs(item.delta) / peak * 50 + '%' }} /></span>
              <b>{signed(item.delta)}</b>
            </button>
            <button disabled={pending} title={t('Open batch')} onClick={() => inspect(data, b.run_id, item.batch, item.id)}>
              B{item.batch} <ArrowUpRight size={12} />
            </button>
          </div>
        ))}
        {!top.length && <p>{t('No recorded order differences for this selection.')}</p>}
        {items.length > top.length && <p>{t('Remaining orders')} · {signed(offscreen)}</p>}
        <p>{t('Choose a bar for evidence or a batch for the map.')}</p>
      </div>
    </section>
  )
}

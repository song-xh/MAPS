import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, GitFork, Package, X } from 'lucide-react'
import { api, label, paymentName, type Dict } from './api'
import { clock, PoolAction } from './simulationBatch'
import { pinRuns, runLink } from './study'
import { t } from './i18n'
import { findingRoute } from './Research'
import { OrderLineage } from './OrderLineage'
import './orderTrace.css'
import { OrderJourney } from './OrderJourney'

type Props = {
  data: Dict
  view?: Dict
  focus: Dict
  inspect: (data: Dict, run: string, batch: number, parcel?: string, stage?: number) => void
  change: (focus: Dict) => void
  money: (amount: number | null, signed?: boolean) => string
}

function outcome(events: Dict[]) {
  for (const event of events) {
    if (event.event_type === 'pickup_collected') return { event, text: t('Collected') }
    if (event.event_type === 'dropoff_delivered') return { event, text: t('Delivered') }
    if (event.to_status === 'expired') return { event, text: t('Expired') }
  }
}

function OrderProbe({
  data,
  parcel,
  batch,
  references,
}: {
  data: Dict
  parcel: Dict
  batch: number
  references: string[]
}) {
  const reference = references.includes(data.run_id) ? data.run_id : references[0]
  const query = pinRuns(data)
  const url = '/api/runs/' + reference + '/probes?' + query
  const { data: options } = useQuery({
    queryKey: ['probes', url, 'succeeded'],
    queryFn: () => api<Dict>(url),
    staleTime: 0,
  })
  const matching =
    options?.saved.filter(
      (s: Dict) =>
        s.batch === batch &&
        s.seed === data.seed &&
        s.parcel_id === parcel.parcel_id &&
        s.platform === parcel.origin &&
        s.mode === 'batch' &&
        references.includes(s.run_id),
    ) ?? []
  const saved = matching.find((s: Dict) => s.run_id === reference) ?? matching[0]
  if (!saved && (!options || options.reason || !options.platforms.includes(parcel.origin))) return null
  query.set('batch', String(batch))
  query.set('platform', parcel.origin)
  query.set('parcel', parcel.parcel_id)
  if (saved) query.set('probe', saved.id)
  return (
    <a className="trace-probe" href={'#' + runLink(saved?.run_id ?? reference, 'probe', query)}>
      <GitFork size={14} />
      {saved ? t('Open saved probe') : t('Probe this decision')}
    </a>
  )
}

export function OrderTrace({ data, view, focus, inspect, change, money }: Props) {
  const pid = focus.parcel
  const parcel = data.parcels[pid]
  const rows: Dict[] = data.groups.flatMap((g: Dict) =>
    g.methods.map((m: Dict) => ({
      algorithm: m.algorithm,
      mechanism: g.mechanism,
      base: g.baseline,
      run: m.scope?.run_id,
      order: m.scope?.orders[pid],
      reason: m.samples.find((s: Dict) => s.seed === data.seed)?.status,
    })),
  )
  if (!parcel)
    return (
      <div className="an-between op-warning">
        {t('The selected order is outside this cohort.')}
        <button onClick={() => change({})}>{t('Clear selection')}</button>
      </div>
    )
  const decisions = new Map<number, string[]>()
  for (const { order, run } of rows)
    for (const e of order?.events ?? [])
      if (e.type === 'decision') decisions.set(e.frame, [...(decisions.get(e.frame) ?? []), run])
  const batches = [...decisions.keys()]
  if (focus.batch && !decisions.has(focus.batch)) batches.push(focus.batch)
  batches.sort((a, b) => a - b)
  const batch = focus.batch ?? batches[0]
  const references = decisions.get(batch)
  const pinned =
    view?.probe &&
    view.seed === data.seed &&
    view.probe.batch === batch &&
    view.probe.parcel_id === pid &&
    view.probe.platform === parcel.origin
  const filtered =
    data.filters.platform ||
    data.filters.start_s !== data.window.first_s ||
    data.filters.end_s !== data.window.limit_s
  return (
    <section className="order-trace" aria-label={t('Order trace')}>
      <header className="an-between">
        <div className="an-row">
          <Package size={17} />
          <h3>{parcel.label}</h3>
          <small>
            {t(parcel.parcel_type)} · {parcel.region} · {t('Arrived')} {clock(parcel.arrival_s)}
          </small>
        </div>
        <div className="an-row">
          {batches.length > 0 && (
            <label>
              {t('Batch')}
              <select
                aria-label={t('Decision batch')}
                value={batch}
                onChange={(e) => change({ parcel: pid, batch: +e.target.value })}
              >
                {batches.map((b) => (
                  <option key={b} value={b}>
                    {b} · {clock(data.window.first_s + (b - 1) * data.window.step_s)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {pinned ? (
            !view.missing_probes.length && (
              <a className="trace-probe" href={'#' + findingRoute({ ...view, tab: 'probe', run_id: view.probe.references[0].run_id })}>
                <GitFork size={14} />
                {t('Open verified pair')}
              </a>
            )
          ) : (
            references && <OrderProbe data={data} parcel={parcel} batch={batch} references={references} />
          )}
          <button
            aria-label={t('Close order trace')}
            title={t('Close order trace')}
            onClick={() => change({})}
          >
            <X size={17} />
          </button>
        </div>
      </header>
      <div className="trace-scroll">
        <table>
          <thead>
            <tr>
              <th>{t('Method')}</th>
              <th>{t('Cooperation mechanism')}</th>
              <th>
                {t('Pool action')}
                {batch && ' · B' + batch}
              </th>
              <th>{t('Assignment')}</th>
              <th>{t('Pickup or delivery')}</th>
              <th>{t('Order OP')}</th>
              <th>{t('Δ vs. baseline')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ algorithm, mechanism, base, run, order, reason }) => {
              const events: Dict[] = order?.events ?? []
              const decision = events.find((e) => e.type === 'decision' && e.frame === batch)
              const assigned = events.find((e) => e.type === 'assignment')
              const end = outcome(events)
              const jump = (e: Dict) => inspect(data, run, e.frame, pid, e.type === 'decision' ? 2 : 4)
              const isBase = algorithm === base
              return (
                <tr key={algorithm}>
                  <td>
                    <strong>{label(algorithm)}</strong>
                  </td>
                  <td>{paymentName(mechanism)}</td>
                  {!order ? (
                    <td colSpan={5}>{!run && reason ? t(reason) : t('No record')}</td>
                  ) : (
                    <>
                      <td data-label={t('Pool action') + (batch ? ' · B' + batch : '')}>
                        {decision ? (
                          <button onClick={() => jump(decision)}>
                            <PoolAction action={decision.action} />
                          </button>
                        ) : (
                          <span title={t('No recorded pool action in this batch')}>—</span>
                        )}
                      </td>
                      <td data-label={t('Assignment')}>
                        {assigned ? (
                          <button title={assigned.vehicle_id} onClick={() => jump(assigned)}>
                            B{assigned.frame} · {assigned.vehicle_id}
                            <ArrowUpRight size={12} />
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td data-label={t('Pickup or delivery')}>
                        {end ? (
                          <button onClick={() => jump(end.event)}>
                            B{end.event.frame} · {end.text}
                            <ArrowUpRight size={12} />
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td data-label={t('Order OP')}>{money(order.profit)}</td>
                      <td data-label={t('Δ vs. baseline')}>
                        {isBase ? (
                          <small>{t('Baseline')}</small>
                        ) : (
                          <span
                            title={label(base)}
                            className={order.gap > 0 ? 'op-plus' : order.gap < 0 ? 'op-minus' : ''}
                          >
                            {money(order.gap, true)}
                          </span>
                        )}
                      </td>
                    </>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <footer>
        {filtered
          ? t('Events show the full run. Credits follow the selected window and ledger.')
          : t(
              'Select an action, assignment or outcome to replay it. Gaps use the baseline within each group.',
            )}
      </footer>
      <OrderJourney rows={rows} data={data} focus={batch}
        jump={(run, batch, stage) => inspect(data, run, batch, pid, stage)} />
      <OrderLineage runId={data.run_id} parcelId={pid} />
    </section>
  )
}

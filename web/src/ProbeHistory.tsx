import { Fragment, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { ArrowLeftRight, CheckCircle2 } from 'lucide-react'
import { api, methodKey, methodLabel, paymentName, type Experiment } from './api'
import { t } from './i18n'
import type { ProbeResult, Summary } from './probeReport'
import { PoolAction } from './simulationBatch'
import { Button } from './ui'

export const probeQuery = (run: string, id: string | null) => ({
  queryKey: ['probe', run, id],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api<ProbeResult>('/api/runs/' + run + '/probes/' + id, { signal }),
  staleTime: Infinity,
})

const mechanism = (id: string) => (id === 'pool-random' ? 'pool-random-fixed' : id)

function candidates(data: ProbeResult, records: Summary[], experiment: Experiment, parcel: string) {
  const runs = new Map(experiment.runs.map((r) => [r.id, r]))
  const original = runs.get(data.run_id)
  if (!original || !data.verification.matched || data.verification.prefix_frames !== data.batch - 1) return []
  return records
    .filter((r) => {
      if (
        r.mode !== 'batch' ||
        r.experiment_id !== data.experiment_id ||
        r.seed !== data.seed ||
        r.platform !== data.platform ||
        r.batch !== data.batch ||
        (r.parcel_id && r.parcel_id !== parcel) ||
        methodKey(r) === methodKey(data)
      )
        return false
      const other = runs.get(r.run_id)
      if (!other || mechanism(other.settings.cross_mechanism) !== mechanism(data.mechanism)) return false
      if (!data.results.some((m) => m.run_id === r.run_id && m.supported && m.outcome)) return false
      return [
        'primary_platform',
        'allocation',
        'weights',
        'pickups_per_platform',
        'dropoffs_per_platform',
        'vehicles_per_platform',
        'vehicle_capacity',
        'speed_kmh',
        'deadline_s',
        'service_radius_km',
        'reposition',
      ].every((key) => JSON.stringify(original.settings[key]) === JSON.stringify(other.settings[key]))
    })
    .sort((a, b) => Number(b.parcel_id === parcel) - Number(a.parcel_id === parcel))
}

function comparison(a: ProbeResult, b: ProbeResult, parcel: string) {
  if (
    !b.verification.matched ||
    b.verification.prefix_frames !== a.verification.prefix_frames ||
    a.profile !== b.profile ||
    a.allow_future !== b.allow_future ||
    a.decision_time_s !== b.decision_time_s ||
    mechanism(a.mechanism) !== mechanism(b.mechanism)
  )
    return
  const fields = [
    'dataset',
    'dataset_version',
    'network',
    'network_version',
    'split',
    'partition_seed',
    'sources',
    'window_start',
    'window_end',
    'step_size_s',
    'sharing_rate',
  ]
  if (fields.some((k) => JSON.stringify(a.source[k]) !== JSON.stringify(b.source[k]))) return
  const left = a.observation.waiting.find((p) => p.parcel_id === parcel)
  const right = b.observation.waiting.find((p) => p.parcel_id === parcel)
  if (
    !left ||
    !right ||
    left.node !== right.node ||
    left.fare !== right.fare ||
    left.arrival_s !== right.arrival_s ||
    left.deadline_s !== right.deadline_s ||
    left.capacity_units !== right.capacity_units
  )
    return

  const rows = a.results.flatMap((m) => {
    const n = b.results.find((r) => r.run_id === m.run_id && methodKey(r) === methodKey(m))
    if (
      !m.run_id ||
      !n ||
      !m.supported ||
      !n.supported ||
      !m.outcome ||
      !n.outcome ||
      m.outcome.end_s !== n.outcome.end_s ||
      m.future_orders !== n.future_orders ||
      (m.future_orders && !a.allow_future)
    )
      return []
    if (
      m.recorded?.decision_time_s !== a.decision_time_s ||
      n.recorded?.decision_time_s !== a.decision_time_s
    )
      return []
    const recorded = m.recorded.actions[parcel]
    const first = m.actions.find((p) => p.parcel_id === parcel)?.action
    const second = n.actions.find((p) => p.parcel_id === parcel)?.action
    if (!first || !second || !recorded || recorded !== n.recorded.actions[parcel]) return []
    return [
      {
        method: m,
        recorded,
        first,
        second,
        firstOP: m.outcome.delta,
        secondOP: n.outcome.delta,
        ownMechanism: m.recorded.mechanism,
      },
    ]
  })
  const first = rows.find((r) => r.method.run_id === a.run_id)
  const second = rows.find((r) => r.method.run_id === b.run_id)
  if (!first || !second) return
  const agree = first.first === second.first && first.second === second.second
  return { peer: b, rows: [first, second, ...rows.filter((r) => r !== first && r !== second)], agree }
}

type Props = {
  data: ProbeResult
  records: Summary[]
  experiment: Experiment
  parcel: string
  select: (parcel: string) => void
  reopen: (id: string, parcel: string) => void
  amount: (value: number) => string
}

export function ProbeHistory({ data, records, experiment, parcel, select, reopen, amount }: Props) {
  const [choice, setChoice] = useState('')
  const matches = candidates(data, records, experiment, parcel)
  const queries = useQueries({ queries: matches.map((r) => probeQuery(r.run_id, r.id)) })
  const pairs = queries.flatMap(({ data: saved }) => {
    const pair = saved && comparison(data, saved, parcel)
    return pair ? [pair] : []
  })
  if (!pairs.length) return null
  const { peer, rows, agree } = pairs.find((p) => p.peer.id === choice) ?? pairs[0]
  const { waiting } = data.observation
  const label = waiting.find((p) => p.parcel_id === parcel)!.label
  return (
    <section className="panel probe-history">
      <div className="between">
        <div>
          <h3>
            {label} ·{' '}
            {agree
              ? t('{{a}} and {{b}} agree within each history', { a: methodLabel(data), b: methodLabel(peer) })
              : t('Actions by reference history')}
          </h3>
          <p>
            <CheckCircle2 size={14} />{' '}
            {t('Both histories verified through {{count}} prior batches', {
              count: data.verification.prefix_frames,
            })}
            {' · '}
            {paymentName(data.mechanism)}
            {' · '}
            {t('Future access')} {t(data.allow_future ? 'allowed' : 'off')}
          </p>
        </div>
        <div className="row wrap">
          {waiting.length > 1 && (
            <select aria-label={t('Compare parcel')} value={parcel} onChange={(e) => select(e.target.value)}>
              {waiting.map((p) => (
                <option key={p.parcel_id} value={p.parcel_id}>
                  {p.label}
                </option>
              ))}
            </select>
          )}
          {pairs.length > 1 && (
            <select
              aria-label={t('Second reference')}
              value={peer.id}
              onChange={(e) => setChoice(e.target.value)}
            >
              {pairs.map(({ peer: b }) => (
                <option key={b.id} value={b.id}>
                  {methodLabel(b)} · #{b.id.slice(0, 6)}
                </option>
              ))}
            </select>
          )}
          <Button variant="outline" size="sm" onClick={() => reopen(peer.id, parcel)}>
            <ArrowLeftRight /> {t('Open {{method}}', { method: methodLabel(peer) })} · #{peer.id.slice(0, 6)}
          </Button>
        </div>
      </div>
      <div className="scroll">
        <table className="grid-table probe-methods" aria-label={t('Actions by reference history')}>
          <thead>
            <tr>
              <th>{t('Method')}</th>
              <th>{t('Own run')}</th>
              <th>{t('{{method}} history', { method: methodLabel(data) })}</th>
              <th>{t('Batch OP')}</th>
              <th>{t('{{method}} history', { method: methodLabel(peer) })}</th>
              <th>{t('Batch OP')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ method, recorded, ownMechanism, first, second, firstOP, secondOP }) => (
              <tr key={method.run_id}>
                <td>
                  <b>{methodLabel(method)}</b>
                  {method.future_orders && (
                    <span className="probe-warning">{t('Future orders visible')}</span>
                  )}
                </td>
                <td>
                  <PoolAction action={recorded} />
                  {ownMechanism && mechanism(ownMechanism) !== mechanism(data.mechanism) && (
                    <span>{paymentName(ownMechanism)}</span>
                  )}
                </td>
                <td>
                  <PoolAction action={first} />
                </td>
                <td>{amount(firstOP)}</td>
                <td>
                  <PoolAction action={second} />
                </td>
                <td>{amount(secondOP)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>{t('OP covers the whole batch under each history. Full-run effects require complete runs.')}</p>
      <CourierInputs first={data} second={peer} parcel={parcel} />
    </section>
  )
}

function CourierInputs({
  first,
  second,
  parcel,
}: {
  first: ProbeResult
  second: ProbeResult
  parcel: string
}) {
  const histories = [first, second].map((data) => ({
    id: data.id,
    name: methodLabel(data),
    fleet: new Map(data.observation.fleet.map((v) => [v.id, v])),
    assigned: data.results.find((m) => m.reference)?.outcome?.assignments.find((a) => a.parcel_id === parcel)
      ?.vehicle_id,
  }))
  const ids = new Set(histories.flatMap((h) => [...h.fleet.keys()]))
  if (!ids.size) return null
  const assigned = (id: string) => histories.some((h) => h.assigned === id)
  const couriers = [...ids].sort((a, b) => Number(assigned(b)) - Number(assigned(a)))
  return (
    <details
      className="probe-fleet"
      onToggle={({ currentTarget }) => {
        if (currentTarget.open) currentTarget.scrollIntoView({ block: 'nearest' })
      }}
    >
      <summary>{t('Compare courier inputs')}</summary>
      <div className="scroll">
        <table className="grid-table" aria-label={t('Compare courier inputs')}>
          <thead>
            <tr>
              <th rowSpan={2}>{t('Courier')}</th>
              {histories.map((h) => (
                <th key={h.id} colSpan={4} scope="colgroup">
                  {t('{{method}} history', { method: h.name })}
                </th>
              ))}
            </tr>
            <tr>
              {histories.map((h) => (
                <Fragment key={h.id}>
                  <th>{t('Free / capacity')}</th>
                  <th>{t('Stops')}</th>
                  <th>{t('Onboard')}</th>
                  <th>{t('Leg left')}</th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {couriers.map((id) => (
              <tr key={id}>
                <td>
                  <b>{id}</b>
                </td>
                {histories.map((h) => {
                  const v = h.fleet.get(id)
                  if (!v)
                    return (
                      <td colSpan={4} key={h.id}>
                        —
                      </td>
                    )
                  return (
                    <Fragment key={h.id}>
                      <td>
                        {v.remaining} / {v.capacity}
                        {h.assigned === id && (
                          <CheckCircle2 size={14} aria-label={t('Assigned in original trial')} />
                        )}
                      </td>
                      <td>{v.route.length}</td>
                      <td>{v.onboard.length}</td>
                      <td>{v.leg_remaining_km == null ? '—' : v.leg_remaining_km.toFixed(3) + ' km'}</td>
                    </Fragment>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {couriers.some(assigned) && (
        <p>
          <CheckCircle2 size={14} />{' '}
          {t(
            'Courier assigned this parcel in the original trial. Values show the fleet before the decision.',
          )}
        </p>
      )}
    </details>
  )
}

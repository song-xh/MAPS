import { Fragment, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, CheckCircle2, Download, LoaderCircle, RefreshCw } from 'lucide-react'
import { api, methodKey, methodLabel, paymentName, post } from './api'
import { t } from './i18n'
import { CopyLink } from './Research'
import type { ProbeResult, Summary } from './probeReport'
import { PoolAction } from './simulationBatch'
import { locationParams, probeQuery as setProbeParams, runLink, viewQuery, type ProbePosition } from './study'
import { Button, ErrorNotice } from './ui'

export const probeQuery = (run: string, id: string | null) => ({
  queryKey: ['probe', run, id],
  queryFn: ({ signal }: { signal: AbortSignal }) =>
    api<ProbeResult>('/api/runs/' + run + '/probes/' + id, { signal }),
  staleTime: Infinity,
})

const mechanism = (id: string) => (id === 'pool-random' ? 'pool-random-fixed' : id)

export type HistoryPosition = ProbePosition & {
  probe?: {
    references: { run_id: string; probe_id: string }[]
    parcel_id: string
  }
}

type Histories = {
  choices: Summary[]
  pair: {
    second: ProbeResult
    rows: {
      method: Pick<Summary, 'run_id' | 'algorithm' | 'variant_id' | 'variant_name'> & { future_orders: boolean }
      recorded: string
      own_mechanism: string
      first: string
      second: string
      first_op: number
      second_op: number
    }[]
    agree: boolean
    same_inputs: boolean
  } | null
}

type Props = {
  data: ProbeResult
  records: Summary[]
  parcel: string
  select: (parcel: string) => void
  onPosition: (value: HistoryPosition) => void
  amount: (value: number) => string
}

function pairLink(first: ProbeResult, second: ProbeResult, parcel: string, query = viewQuery()) {
  setProbeParams(query, { probe: first.id, peer: second.id, parcel, batch: first.batch, platform: first.platform })
  return runLink(first.run_id, 'probe', query)
}

async function repeat(data: ProbeResult, parcel: string) {
  const pins = data.results.filter((m) => m.run_id).map((m) => [methodKey(m), m.run_id])
  const params = new URLSearchParams({ pins: JSON.stringify(Object.fromEntries(pins)) })
  return post<ProbeResult>('/api/runs/' + data.run_id + '/probes?' + params, {
    mode: data.mode,
    batch: data.batch,
    platform: data.platform,
    allow_future: data.allow_future,
    parcel_id: parcel,
    extra_methods: data.results.filter((m) => !m.run_id && m.supported).map((m) => m.algorithm),
  })
}

export function ProbeHistory({ data, records, parcel, select, onPosition, amount }: Props) {
  const [choice, setChoice] = useState(() => locationParams().get('peer'))
  const params = viewQuery()
  params.delete('pins')
  params.set('parcel', parcel)
  if (choice !== null) params.set('peer', choice)
  const path = '/api/runs/' + data.run_id + '/probes/' + data.id
  const histories = useQuery({
    queryKey: ['histories', path, params.toString()],
    queryFn: ({ signal }) => api<Histories>(path + '/histories?' + params, { signal }),
    enabled: choice !== null || records.some(
      (r) => r.mode === 'batch' && r.run_id !== data.run_id && r.batch === data.batch && r.platform === data.platform,
    ),
    staleTime: 0,
    retry: false,
  })
  const pair = histories.error ? null : histories.data?.pair
  const peer = pair?.second
  useEffect(() => {
    const references = peer && [data, peer].map((p) => ({ run_id: p.run_id, probe_id: p.id }))
    onPosition({
      batch: String(data.batch),
      platform: data.platform,
      parcel,
      probe: references ? { references, parcel_id: parcel } : undefined,
    })
  }, [onPosition, data, peer, parcel])
  const client = useQueryClient()
  const rerun = useMutation({
    mutationFn: async (other: ProbeResult) => {
      const first = await repeat(data, parcel)
      const second = await repeat(other, parcel)
      return pairLink(first, second, parcel, new URLSearchParams())
    },
    onSuccess: (link) => {
      location.hash = link
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['probes'] })
      void client.invalidateQueries({ queryKey: ['histories'] })
    },
  })
  if (histories.error)
    return (
      <div className="row wrap">
        {choice && <strong>{t('Second reference')} · #{choice.slice(0, 8)}</strong>}
        <ErrorNotice error={histories.error} />
        {(choice || (choice === null && params.has('view'))) && (
          <Button size="sm" variant="outline" onClick={() => setChoice('')}>
            {t('Show available pairs')}
          </Button>
        )}
      </div>
    )
  if (!pair || !peer) return null
  const { rows, agree } = pair
  const choices = histories.data!.choices
  const download = new URLSearchParams(params)
  download.set('peer_run', peer.run_id)
  download.set('peer', peer.id)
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
            {data.verification.prefix_frames === 1
              ? t('Both histories verified through 1 prior batch')
              : t('Both histories verified through {{count}} prior batches', {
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
          {choices.length > 1 && (
            <select
              aria-label={t('Second reference')}
              value={peer.id}
              onChange={(e) => setChoice(e.target.value)}
            >
              {choices.map((b) => (
                <option key={b.id} value={b.id}>
                  {methodLabel(b)} · #{b.id.slice(0, 6)}
                </option>
              ))}
            </select>
          )}
          <Button variant="outline" size="sm" asChild>
            <a href={'#' + pairLink(peer, data, parcel)}>
              <ArrowLeftRight /> {t('Open {{method}}', { method: methodLabel(peer) })} · #{peer.id.slice(0, 6)}
            </a>
          </Button>
        </div>
      </div>
      <div className="scroll">
        <table className="grid-table probe-methods" aria-label={t('Actions by reference history')}>
          <thead>
            <tr>
              <th>{t('Fixed history')}</th>
              {rows.map(({ method }) => (
                <th key={method.run_id} scope="col">
                  {methodLabel(method)}
                  {method.future_orders && <span className="probe-warning">{t('Future orders visible')}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{t('Observed trajectories')}</th>
              {rows.map(({ method, recorded, own_mechanism }) => (
                <td key={method.run_id}>
                  <PoolAction action={recorded} />
                  {own_mechanism && mechanism(own_mechanism) !== mechanism(data.mechanism) && (
                    <span>{paymentName(own_mechanism)}</span>
                  )}
                </td>
              ))}
            </tr>
            {[data, peer].map((ref, i) => (
              <tr key={ref.id}>
                <th scope="row">{t('{{method}} history', { method: methodLabel(ref) })}</th>
                {rows.map(row => (
                  <td key={row.method.run_id} className={ref.run_id === row.method.run_id ? 'history-original' : ''}>
                    <PoolAction action={i ? row.second : row.first} />
                    <span>{t('Batch OP')} {amount(i ? row.second_op : row.first_op)}</span>
                    {ref.run_id === row.method.run_id && <small>{t('Original batch')}</small>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>{t('OP covers the whole batch under each history. Full-run effects require complete runs.')}</p>
      {pair.same_inputs && <p className="probe-warning">{t('Both references have identical recorded inputs for this decision.')}</p>}
      <CourierInputs first={data} second={peer} parcel={parcel} />
      <div className="between probe-tools">
        <small title={data.id + ' → ' + peer.id}>
          {t('Reference order')} · #{data.id.slice(0, 8)} → #{peer.id.slice(0, 8)}
        </small>
        <div className="row wrap">
          <CopyLink route={pairLink(data, peer, parcel)} />
          <Button variant="outline" size="sm" asChild>
            <a href={path + '/pair.html?' + download} download>
              <Download /> {t('Both histories · HTML')}
            </a>
          </Button>
          <Button variant="outline" size="sm" disabled={rerun.isPending} onClick={() => rerun.mutate(peer)}>
            {rerun.isPending ? <LoaderCircle className="spin" /> : <RefreshCw />}
            {t('Rerun both probes')}
          </Button>
        </div>
      </div>
      <ErrorNotice error={rerun.error} />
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

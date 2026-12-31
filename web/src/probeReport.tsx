import { locale, t } from './i18n'
import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, CheckCircle2, Download } from 'lucide-react'
import { label, methodKey, methodLabel, paymentName, shortDate, type Dict, type Experiment } from './api'
import { clock, PoolAction, status, words } from './simulationBatch'
import { locationParams, runLink, viewQuery, type ProbePosition } from './study'
import { ProbeHistory } from './ProbeHistory'
import { Button } from './ui'

export type Policy = {
  algorithm: string
  variant_id?: string | null
  variant_name?: string | null
  run_id: string | null
  history: string
  version: string | null
  model: string | null
  model_version: string | null
  future_orders: boolean
  supported: boolean
  reason: string | null
}
export type Summary = {
  id: string
  experiment_id: string
  run_id: string
  algorithm: string
  variant_id?: string | null
  variant_name?: string | null
  seed: number
  batch: number
  platform: string
  mode: 'pool' | 'batch' | 'mechanism'
  parcel_id: string | null
  created_at: string
}
type Observation = {
  waiting: {
    parcel_id: string
    label: string
    fare: number
    node: string
    capacity_units: number
    arrival_s: number
    deadline_s: number
  }[]
  shared: string[]
  fleet: {
    id: string
    capacity: number
    remaining: number
    route: string[]
    node: string
    leg_remaining_km?: number | null
    onboard: string[]
  }[]
  queues: Record<string, number>
  demand?: {
    start_s: number
    end_s: number
    regions: { region: string; arrivals: number; idle: number; ratio: number }[]
  }
}
type Outcome = {
  end_s: number
  delta: number
  by_platform: Record<string, number>
  assignments: {
    parcel_id: string
    origin: string
    serving: string
    vehicle_id: string
    payment: number | null
  }[]
  unfinished: string[]
  events: Dict[]
}
type Result = Policy & {
  mechanism: string
  reference: boolean
  recorded: {
    batch: number
    decision_time_s: number
    mechanism: string
    actions: Record<string, string>
    states: Record<string, string>
  } | null
  actions: { parcel_id: string; action: string; reason: string | null; evidence: Dict }[]
  outcome: Outcome | null
}
export type ProbeResult = Summary & {
  profile: string
  source: Dict
  decision_time_s: number
  mechanism: string
  platform_policies: Record<string, string>
  allow_future: boolean
  verification: { prefix_frames: number; checks: string[]; matched: boolean }
  observation: Observation
  results: Result[]
}
type ParcelLink = (parcel: string) => React.ReactNode
const amount = (n: number, signed = false) =>
  n.toLocaleString(locale(), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
    signDisplay: signed ? 'exceptZero' : 'auto',
  })

export function PolicyHistory({ method }: { method: Policy }) {
  return (
    <>
      {t(method.history)}
      {method.model && (
        <small>
          {t('Model')} {method.model} · {method.model_version}
        </small>
      )}
    </>
  )
}

export function ProbeReport({
  data,
  records,
  path,
  catalog,
  experiment,
  onPosition,
}: {
  data: ProbeResult
  records: Summary[]
  path: string
  catalog?: Dict
  experiment: Experiment
  onPosition: (position: ProbePosition) => void
}) {
  const { observation, results, verification, platform, batch, mode, parcel_id, decision_time_s } = data
  const { waiting } = observation
  const reference = results[0]
  const [parcel, setParcel] = useState(() => {
    const focus = locationParams().get('parcel')
    return waiting.find((p) => p.parcel_id === focus)?.parcel_id ?? parcel_id ?? waiting[0]?.parcel_id
  })
  const outside = parcel_id && !waiting.some((p) => p.parcel_id === parcel_id) ? parcel_id : null
  const history = mode === 'batch' && parcel && parcel !== outside
  useEffect(() => {
    if (!history) onPosition({ batch: String(batch), platform, parcel })
  }, [batch, platform, parcel, history, onPosition])
  const [selected, setSelected] = useState(reference)
  const name = (m: Result) => (mode === 'mechanism' ? paymentName(m.mechanism) : methodLabel(m))
  const policy = label(data.platform_policies[platform] || data.algorithm)
  const visible = new Set(experiment.runs.map((r) => r.id))
  function replay(
    focus?: string | null,
    id = data.run_id,
    at: Pick<ProbeResult, 'batch' | 'decision_time_s'> = data,
  ) {
    const query = viewQuery()
    if (!query.has('view')) {
      const pins = results
        .filter((m) => m.run_id && visible.has(m.run_id) && m.recorded)
        .map((m) => [methodKey(m), m.run_id])
      query.set('pins', JSON.stringify(Object.fromEntries(pins)))
    }
    query.set('batch', String(at.batch))
    query.set('decision_time_s', String(at.decision_time_s))
    query.set('stage', '1')
    query.set('platform', platform)
    if (focus) query.set('parcel', focus)
    return '#' + runLink(id, 'simulation', query)
  }
  const parcelLink = (id: string) => (
    <a href={replay(id)} title={t('Open recorded parcel · ') + id}>
      {catalog?.[id]?.label || waiting.find((p) => p.parcel_id === id)?.label || id}
    </a>
  )
  return (
    <>
      <section className="panel">
        <div className="probe-pad between">
          <div>
            <h3 title={data.run_id}>
              {methodLabel(data)} {t('· Seed')} {data.seed} {t('· Batch')} {batch} · {clock(decision_time_s)}
              {reference.outcome && ' – ' + clock(reference.outcome.end_s)}
            </h3>
            <p>
              {mode === 'mechanism' ? (
                <>
                  {t('All platforms ·')} {name(reference)} <ArrowRight size={14} /> {name(results[1])}{' '}
                  {t('· Local policies fixed')}
                </>
              ) : (
                <>
                  {platform} · {policy} ·{' '}
                  {mode === 'pool'
                    ? t('Pool decisions only · Clock fixed')
                    : data.algorithm === 'mixed'
                      ? t('Only the pool policy changes · Matcher fixed')
                      : t('Only the local policy and matcher change')}
                  {' · '}
                  {paymentName(data.mechanism)}
                </>
              )}
            </p>
            <small>
              {t('Reference #')}
              {data.run_id.slice(0, 8)} {t('· Saved')} {shortDate(data.created_at)} · #{data.id.slice(0, 8)}
            </small>
          </div>
          <div className="row wrap">
            <Button asChild variant="outline" size="sm">
              <a href={replay(parcel)}>
                <ArrowLeft /> {t('Recorded batch')}
              </a>
            </Button>
            {['html', 'csv', 'json'].map((format) => (
              <Button asChild variant="ghost" size="sm" key={format}>
                <a href={path + '.' + format} download>
                  <Download /> {format.toUpperCase()}
                </a>
              </Button>
            ))}
          </div>
        </div>
        <details className="probe-verified">
          <summary>
            <CheckCircle2 size={16} />{' '}
            {mode === 'pool' ? t('Original pool actions matched') : t('Original batch matched')}
            {' · '}
            {verification.prefix_frames}{' '}
            {t(verification.prefix_frames === 1 ? 'prior batch replayed' : 'prior batches replayed')}
            {' · '}
            {t('Future access')} {t(data.allow_future ? 'allowed' : 'off')}
          </summary>
          {verification.checks.map((check) => (
            <p key={check}>{t(words(check))}</p>
          ))}
        </details>
        <Inputs observation={observation} parcelLink={parcelLink} platform={platform} />
      </section>
      {history && (
        <ProbeHistory
          data={data}
          records={records}
          parcel={parcel}
          select={setParcel}
          onPosition={onPosition}
          amount={amount}
        />
      )}
      <section className="panel">
        <div className="between probe-pad">
          <div>
            <h3>
              {mode === 'pool' ? t('Pool actions') : t('One-batch outcomes')} · {platform} {t('decisions')}
            </h3>
            <p>
              {mode === 'mechanism' ? (
                t('Both trials use the recorded pool decisions. Only the global mechanism changes.')
              ) : (
                <>
                  {t('Recorded actions use each run’s own inputs. Probe actions use the')} {methodLabel(data)}{' '}
                  {t('inputs.')}
                </>
              )}
            </p>
            {mode !== 'pool' && (
              <p>{t('Operating profit (OP) covers this batch only. Later receipts are excluded.')}</p>
            )}
          </div>
          {parcel && (
            <div className="row wrap">
              <label htmlFor="probe-parcel">{t('Compare parcel')}</label>
              <select id="probe-parcel" value={parcel} onChange={(e) => setParcel(e.target.value)}>
                {outside && <option value={outside}>{catalog?.[outside]?.label ?? outside}</option>}
                {waiting.map((p) => (
                  <option key={p.parcel_id} value={p.parcel_id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <a href={replay(parcel)}>
                {t('View in Simulation')} <ArrowUpRight size={14} />
              </a>
            </div>
          )}
        </div>
        {!waiting.length && (
          <p className="notice">
            {t('No parcels awaited a pool decision on {{platform}} at this time.', { platform })}
          </p>
        )}
        {outside && parcel === outside && (
          <p className="notice">
            {t('Selected parcel')} {parcelLink(outside)} {t('was outside this decision set.')}
          </p>
        )}
        <div className="scroll">
          <table className="grid-table">
            <thead>
              <tr>
                <th>{mode === 'mechanism' ? t('Mechanism') : t('Method')}</th>
                <th>{t('Recorded')}</th>
                <th>{t('Probe action')}</th>
                <th>{t('Policy history and access')}</th>
                {mode !== 'pool' && (
                  <>
                    <th>{t('Batch OP')}</th>
                    <th>{t('vs. original')}</th>
                    <th>{t('Unfinished')}</th>
                    <th>{t('Details')}</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {results.map((m, i) => {
                const action = m.actions.find((a) => a.parcel_id === parcel)
                const recorded = m.recorded?.actions[parcel]
                const changed = !!recorded && !!action && recorded !== action.action
                const outcome = m.outcome
                const difference =
                  outcome && reference.outcome ? outcome.delta - reference.outcome.delta : null
                return (
                  <tr key={i} data-reference={m.reference} data-changed={changed}>
                    <td>
                      <b title={m.version ? t('Version ') + m.version : undefined}>{name(m)}</b>
                      {m.reference ? (
                        <small>{t('Original trial')}</small>
                      ) : (
                        !m.run_id && m.supported && <small>{t('Built-in')}</small>
                      )}
                    </td>
                    <td>
                      {recorded ? (
                        <PoolAction action={recorded} />
                      ) : m.recorded && parcel ? (
                        status(m.recorded.states[parcel])
                      ) : (
                        '—'
                      )}
                      {m.recorded && m.run_id && (
                        <small>
                          {visible.has(m.run_id) ? (
                            <a
                              href={replay(parcel, m.run_id, m.recorded)}
                              title={paymentName(m.recorded.mechanism) + ' · ' + m.run_id}
                            >
                              {t('Batch')} {m.recorded.batch} <ArrowUpRight size={13} />
                            </a>
                          ) : (
                            t('Run unavailable')
                          )}
                        </small>
                      )}
                    </td>
                    <td className="probe-action">
                      {!m.supported ? (
                        <span className="probe-warning">
                          <b>{t('Unavailable')}</b> · {m.reason && t(m.reason)}
                        </span>
                      ) : action ? (
                        <>
                          <div className="row">
                            <PoolAction action={action.action} />
                            {changed && <b>{t('Changed')}</b>}
                          </div>
                          {action.reason && <p>{t(words(action.reason))}</p>}
                          {Object.keys(action.evidence).length > 0 ? (
                            <details>
                              <summary>{t('Decision inputs')}</summary>
                              <dl>
                                {Object.entries(action.evidence).map(([key, value]) => (
                                  <div key={key}>
                                    <dt>{t(words(key))}</dt>
                                    <dd>
                                      {value == null
                                        ? '—'
                                        : typeof value === 'number'
                                          ? value.toLocaleString(locale(), { maximumFractionDigits: 5 })
                                          : key === 'legal_actions'
                                            ? String(value)
                                                .split(', ')
                                                .map((action) => t(action))
                                                .join(', ')
                                            : String(value)}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            </details>
                          ) : (
                            !action.reason && <small>{t('No rationale recorded')}</small>
                          )}
                        </>
                      ) : parcel ? (
                        t('No pool action')
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <PolicyHistory method={m} />
                      <small>
                        {t('Future orders ·')}{' '}
                        {m.future_orders ? (data.allow_future ? t('Allowed') : t('Blocked')) : t('Unused')}
                      </small>
                    </td>
                    {mode !== 'pool' &&
                      (!outcome ? (
                        <td colSpan={4}>—</td>
                      ) : (
                        <>
                          <td className="probe-number">{amount(outcome.delta)}</td>
                          <td className="probe-number">
                            {m.reference || difference == null ? '—' : amount(difference, true)}
                          </td>
                          <td>{outcome.unfinished.length}</td>
                          <td>
                            <button
                              className="probe-inspect"
                              aria-pressed={m === selected}
                              onClick={() => setSelected(m)}
                            >
                              {t('Inspect')}
                            </button>
                          </td>
                        </>
                      ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
      {selected.outcome && (
        <Settlement outcome={selected.outcome} name={name(selected)} parcelLink={parcelLink} />
      )}
    </>
  )
}

function Inputs({
  observation,
  platform,
  parcelLink,
}: {
  observation: Observation
  platform: string
  parcelLink: ParcelLink
}) {
  const { fleet, waiting, shared, queues, demand } = observation
  return (
    <details className="probe-inputs">
      <summary>
        {t('Pre-decision inputs ·')} {platform} · {waiting.length} {t('waiting ·')} {shared.length}{' '}
        {t('shared ·')} {fleet.length} {t('couriers')}
      </summary>
      <div className="probe-columns">
        <div className="scroll">
          <table className="grid-table">
            <thead>
              <tr>
                <th>{t('Parcel · node')}</th>
                <th>{t('Units')}</th>
                <th>{t('Fare')}</th>
                <th>{t('Arrival · deadline')}</th>
              </tr>
            </thead>
            <tbody>
              {waiting.map((p) => (
                <tr key={p.parcel_id}>
                  <td>
                    {parcelLink(p.parcel_id)}
                    <small>{p.node}</small>
                  </td>
                  <td>{p.capacity_units}</td>
                  <td>{amount(p.fare)}</td>
                  <td>
                    {clock(p.arrival_s)}
                    <small>{clock(p.deadline_s)}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            {t('Shared pool ·')}{' '}
            {shared.length ? shared.map((id) => <span key={id}>{parcelLink(id)} </span>) : t('Empty')}
          </p>
          {Object.entries(queues).map(([id, count]) => (
            <p key={id}>
              {t('Queue at')} {id} · {count}
            </p>
          ))}
        </div>
        <div className="scroll">
          <table className="grid-table">
            <thead>
              <tr>
                <th>{t('Courier · node')}</th>
                <th>{t('Free / capacity')}</th>
                <th>{t('Leg left')}</th>
                <th>{t('Route · onboard')}</th>
              </tr>
            </thead>
            <tbody>
              {fleet.map((v) => (
                <tr key={v.id}>
                  <td>
                    {v.id}
                    <small>{v.node}</small>
                  </td>
                  <td>
                    {v.remaining} / {v.capacity}
                  </td>
                  <td>{v.leg_remaining_km == null ? '—' : v.leg_remaining_km.toFixed(3) + ' km'}</td>
                  <td>
                    {v.route.join(' → ') || t('Empty')}
                    <small>
                      {v.onboard.map((id) => (
                        <span key={id}>{parcelLink(id)} </span>
                      ))}
                    </small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {demand && (
        <div className="probe-demand">
          <b>
            {t('Recent demand ·')} {clock(demand.start_s)} – {clock(demand.end_s)}
          </b>
          <p>{t('Up to 10 minutes · Arrivals ÷ (1 + idle couriers) · Context only')}</p>
          {demand.regions.length ? (
            <div className="scroll">
              <table className="grid-table">
                <thead>
                  <tr>
                    <th>{t('Region')}</th>
                    <th>{t('Arrivals')}</th>
                    <th>{t('Idle couriers')}</th>
                    <th>{t('Ratio')}</th>
                  </tr>
                </thead>
                <tbody>
                  {demand.regions.slice(0, 5).map((r) => (
                    <tr key={r.region}>
                      <td>{r.region}</td>
                      <td>{r.arrivals}</td>
                      <td>{r.idle}</td>
                      <td>{amount(r.ratio)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>
              {t('No recent demand on')} {platform}.
            </p>
          )}
        </div>
      )}
    </details>
  )
}

function Settlement({
  outcome,
  name,
  parcelLink,
}: {
  outcome: Outcome
  name: string
  parcelLink: ParcelLink
}) {
  const { by_platform, assignments, unfinished, events } = outcome
  return (
    <section className="panel probe-pad">
      <div className="between">
        <h3>
          {name} {t('· Settlement at')} {clock(outcome.end_s)}
        </h3>
        <div className="row wrap">
          {Object.entries(by_platform).map(([platform, profit]) => (
            <span key={platform}>
              {platform} OP <b>{amount(profit)}</b>
            </span>
          ))}
        </div>
      </div>
      <p>
        {t('Unfinished service ·')} {unfinished.length || t('None')}
      </p>
      <div className="row wrap">
        {unfinished.map((id) => (
          <span key={id}>{parcelLink(id)}</span>
        ))}
      </div>
      {assignments.length ? (
        <div className="scroll">
          <table className="grid-table">
            <thead>
              <tr>
                <th>{t('Assigned parcel')}</th>
                <th>{t('Origin')}</th>
                <th>{t('Serving')}</th>
                <th>{t('Courier')}</th>
                <th>{t('Payment')}</th>
              </tr>
            </thead>
            <tbody>
              {assignments.map((a) => (
                <tr key={a.parcel_id}>
                  <td>{parcelLink(a.parcel_id)}</td>
                  <td>{a.origin}</td>
                  <td>{a.serving}</td>
                  <td>{a.vehicle_id}</td>
                  <td>{a.payment == null ? '—' : amount(a.payment)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{t('No assignments this batch.')}</p>
      )}
      <details>
        <summary>
          {t('Batch events ·')} {events.length}
        </summary>
        <pre>{JSON.stringify(events, null, 2)}</pre>
      </details>
    </section>
  )
}

import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, CheckCircle2, Download } from 'lucide-react'
import { label, methodKey, methodLabel, paymentName, shortDate, type Dict, type Experiment } from './api'
import { clock, PoolAction, status, words } from './simulationBatch'
import { runLink, viewQuery, type ProbePosition } from './study'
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
    leg_remaining_km: number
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
  n.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
    signDisplay: signed ? 'exceptZero' : 'auto',
  })

export function PolicyHistory({ method }: { method: Policy }) {
  return (
    <>
      {method.history}
      {method.model && (
        <small>
          Model {method.model} · {method.model_version}
        </small>
      )}
    </>
  )
}

export function ProbeReport({
  data,
  path,
  catalog,
  experiment,
  onPosition,
}: {
  data: ProbeResult
  path: string
  catalog?: Dict
  experiment: Experiment
  onPosition: (position: ProbePosition) => void
}) {
  const { observation, results, verification, platform, batch, mode, parcel_id, decision_time_s } = data
  const { waiting } = observation
  const reference = results[0]
  const [parcel, setParcel] = useState(parcel_id ?? waiting[0]?.parcel_id)
  useEffect(
    () => onPosition({ batch: String(batch), platform, parcel }),
    [batch, platform, parcel, onPosition],
  )
  const outside = parcel_id && !waiting.some((p) => p.parcel_id === parcel_id) ? parcel_id : null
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
    <a href={replay(id)} title={'Open recorded parcel · ' + id}>
      {catalog?.[id]?.label || waiting.find((p) => p.parcel_id === id)?.label || id}
    </a>
  )
  return (
    <>
      <section className="panel">
        <div className="probe-pad between">
          <div>
            <h3 title={data.run_id}>
              {methodLabel(data)} · Seed {data.seed} · Batch {batch} · {clock(decision_time_s)}
              {reference.outcome && ' – ' + clock(reference.outcome.end_s)}
            </h3>
            <p>
              {mode === 'mechanism' ? (
                <>
                  All platforms · {name(reference)} <ArrowRight size={14} /> {name(results[1])} · Local
                  policies fixed
                </>
              ) : (
                <>
                  {platform} · {policy} ·{' '}
                  {mode === 'pool'
                    ? 'Pool decisions only · Clock fixed'
                    : data.algorithm === 'mixed'
                      ? 'Only the pool policy changes · Matcher fixed'
                      : 'Only the local policy and matcher change'}
                  {' · '}
                  {paymentName(data.mechanism)}
                </>
              )}
            </p>
            <small>
              Reference #{data.run_id.slice(0, 8)} · Saved {shortDate(data.created_at)} · #
              {data.id.slice(0, 8)}
            </small>
          </div>
          <div className="row wrap">
            <Button asChild variant="outline" size="sm">
              <a href={replay(parcel_id ?? parcel)}>
                <ArrowLeft /> Recorded batch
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
            {mode === 'pool' ? 'Original pool actions matched' : 'Original batch matched'}
            {' · '}
            {verification.prefix_frames} prior batches replayed
            {' · '}Future access {data.allow_future ? 'allowed' : 'off'}
          </summary>
          {verification.checks.map((check) => (
            <p key={check}>{words(check)}</p>
          ))}
        </details>
        <Inputs observation={observation} parcelLink={parcelLink} platform={platform} />
      </section>
      <section className="panel">
        <div className="between probe-pad">
          <div>
            <h3>
              {mode === 'pool' ? 'Pool actions' : 'One-batch outcomes'} · {platform} decisions
            </h3>
            <p>
              {mode === 'mechanism' ? (
                'Both trials use the recorded pool decisions. Only the global mechanism changes.'
              ) : (
                <>
                  Recorded actions use each run’s own inputs. Probe actions use the {methodLabel(data)}{' '}
                  inputs.
                </>
              )}
            </p>
            {mode !== 'pool' && (
              <p>Operating profit (OP) covers this batch only. Later receipts are excluded.</p>
            )}
          </div>
          {parcel && (
            <div className="row wrap">
              <label htmlFor="probe-parcel">Compare parcel</label>
              <select id="probe-parcel" value={parcel} onChange={(e) => setParcel(e.target.value)}>
                {outside && <option value={outside}>{catalog?.[outside]?.label ?? outside}</option>}
                {waiting.map((p) => (
                  <option key={p.parcel_id} value={p.parcel_id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <a href={replay(parcel)}>
                View in Simulation <ArrowUpRight size={14} />
              </a>
            </div>
          )}
        </div>
        {!waiting.length && (
          <p className="notice">No parcels awaited a pool decision on {platform} at this time.</p>
        )}
        {outside && parcel === outside && (
          <p className="notice">Selected parcel {parcelLink(outside)} was outside this decision set.</p>
        )}
        <div className="scroll">
          <table className="grid-table">
            <thead>
              <tr>
                <th>{mode === 'mechanism' ? 'Mechanism' : 'Method'}</th>
                <th>Recorded</th>
                <th>Probe action</th>
                <th>Policy history and access</th>
                {mode !== 'pool' && (
                  <>
                    <th>Batch OP</th>
                    <th>vs. original</th>
                    <th>Unfinished</th>
                    <th>Details</th>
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
                      <b title={m.version ? 'Version ' + m.version : undefined}>{name(m)}</b>
                      {m.reference ? (
                        <small>Original</small>
                      ) : (
                        !m.run_id && m.supported && <small>Built-in</small>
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
                              Batch {m.recorded.batch} <ArrowUpRight size={13} />
                            </a>
                          ) : (
                            'Run unavailable'
                          )}
                        </small>
                      )}
                    </td>
                    <td className="probe-action">
                      {!m.supported ? (
                        <span className="probe-warning">
                          <b>Unavailable</b> · {m.reason}
                        </span>
                      ) : action ? (
                        <>
                          <div className="row">
                            <PoolAction action={action.action} />
                            {changed && <b>Changed</b>}
                          </div>
                          {action.reason && <p>{words(action.reason)}</p>}
                          {Object.keys(action.evidence).length > 0 ? (
                            <details>
                              <summary>Decision inputs</summary>
                              <dl>
                                {Object.entries(action.evidence).map(([key, value]) => (
                                  <div key={key}>
                                    <dt>{words(key)}</dt>
                                    <dd>
                                      {value == null
                                        ? '—'
                                        : typeof value === 'number'
                                          ? value.toLocaleString('en-US', { maximumFractionDigits: 5 })
                                          : String(value)}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            </details>
                          ) : (
                            !action.reason && <small>No rationale recorded</small>
                          )}
                        </>
                      ) : parcel ? (
                        'No pool action'
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <PolicyHistory method={m} />
                      <small>
                        Future orders ·{' '}
                        {m.future_orders ? (data.allow_future ? 'Allowed' : 'Blocked') : 'Unused'}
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
                              Inspect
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
        Pre-decision inputs · {platform} · {waiting.length} waiting · {shared.length} shared · {fleet.length}{' '}
        couriers
      </summary>
      <div className="probe-columns">
        <div className="scroll">
          <table className="grid-table">
            <thead>
              <tr>
                <th>Parcel · node</th>
                <th>Units</th>
                <th>Fare</th>
                <th>Arrival · deadline</th>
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
            Shared pool ·{' '}
            {shared.length ? shared.map((id) => <span key={id}>{parcelLink(id)} </span>) : 'Empty'}
          </p>
          {Object.entries(queues).map(([id, count]) => (
            <p key={id}>
              Queue at {id} · {count}
            </p>
          ))}
        </div>
        <div className="scroll">
          <table className="grid-table">
            <thead>
              <tr>
                <th>Courier · node</th>
                <th>Free / capacity</th>
                <th>Leg left</th>
                <th>Route · onboard</th>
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
                  <td>{v.leg_remaining_km.toFixed(3)} km</td>
                  <td>
                    {v.route.join(' → ') || 'Empty'}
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
            Recent demand · {clock(demand.start_s)} – {clock(demand.end_s)}
          </b>
          <p>Up to 10 minutes · Arrivals ÷ (1 + idle couriers) · Context only</p>
          {demand.regions.length ? (
            <div className="scroll">
              <table className="grid-table">
                <thead>
                  <tr>
                    <th>Region</th>
                    <th>Arrivals</th>
                    <th>Idle couriers</th>
                    <th>Ratio</th>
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
            <p>No recent demand on {platform}.</p>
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
          {name} · Settlement at {clock(outcome.end_s)}
        </h3>
        <div className="row wrap">
          {Object.entries(by_platform).map(([platform, profit]) => (
            <span key={platform}>
              {platform} OP <b>{amount(profit)}</b>
            </span>
          ))}
        </div>
      </div>
      <p>Unfinished service · {unfinished.length || 'None'}</p>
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
                <th>Assigned parcel</th>
                <th>Origin</th>
                <th>Serving</th>
                <th>Courier</th>
                <th>Payment</th>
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
        <p>No assignments this batch.</p>
      )}
      <details>
        <summary>Batch events · {events.length}</summary>
        <pre>{JSON.stringify(events, null, 2)}</pre>
      </details>
    </section>
  )
}

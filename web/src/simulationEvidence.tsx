import { ArrowRight, Map, Package, X } from 'lucide-react'
import { methodLabel, methodKey, paymentName, type Dict } from './api'
import { ErrorNotice, Loading } from './ui'
import {
  clock,
  PoolAction,
  ReadStats,
  stageKeys,
  stages,
  status,
  useFacts,
  words,
  type Cell,
  type Method,
} from './simulationBatch'

type Trace = {
  batch: number
  decision_time_s: number
  action?: string
  before?: Dict
  after?: Dict
  events: string[]
  assignment_id?: string
  in_scope: boolean
}
type EvidenceCell = Omit<Cell, 'events'> & {
  details: Dict
  events: Dict[]
  thresholds: Dict
  vehicles: Dict
  trace: Trace[]
}
type Evidence = {
  parcel: Dict
  cells: EvidenceCell[]
  vehicle_diff: boolean | null
  diagnostics: string[]
  state_diff: boolean | null
  stats: Dict
}
type Go = (time: number, stage: number) => void

const fmt = (n: number) => (n == null ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 4 }))
const value = (v: unknown): string =>
  Array.isArray(v)
    ? v.map(value).join(', ') || 'None'
    : v == null
      ? 'Not recorded'
      : typeof v === 'number'
        ? fmt(v)
        : typeof v === 'object'
          ? JSON.stringify(v)
          : String(v)
type Courier = (id: string) => void
function RecordFacts({ fields, courier }: { fields: Dict; courier?: Courier }) {
  return (
    <dl className="sim-facts">
      {Object.entries(fields).map(
        ([key, v]) =>
          v !== undefined && (
            <div key={key}>
              <dt>{words(key)}</dt>
              <dd>
                {courier && key.toLowerCase().endsWith('courier') ? (
                  <button className="sim-link" onClick={() => courier(v)}>
                    {v}
                  </button>
                ) : (
                  value(v)
                )}
              </dd>
            </div>
          ),
      )}
    </dl>
  )
}

function DecisionFacts({ facts }: { facts: Dict[] }) {
  return (
    <>
      {facts.map(({ kind, reason, stage, parcel_id, ...fields }, i) => (
        <div className="pool-rule" key={i}>
          <b>{words(kind)}</b>
          {reason && <p>{reason}</p>}
          <RecordFacts fields={fields} />
        </div>
      ))}
    </>
  )
}

function TraceLinks({ cell, go }: { cell: EvidenceCell; go: Go }) {
  const entries = cell.trace ?? []
  const history = entries.filter(
    (t) =>
      t.action ||
      t.before?.status !== t.after?.status ||
      t.events.some((e) => ['assignment', 'awards', 'origin_receipt', 'serving_receipt'].includes(e)),
  )
  if (!history.length) return <p>No recorded transitions for this parcel.</p>
  return (
    <details className="pool-trace">
      <summary>
        Follow parcel · {history.length} {history.length === 1 ? 'transition' : 'transitions'}
      </summary>
      {history.map((t) => {
        const receipt = t.events.some((e) => e === 'origin_receipt' || e === 'serving_receipt')
        const assigned =
          t.events.includes('assignment') ||
          t.events.includes('awards') ||
          (t.after?.status !== t.before?.status &&
            ['cross_assigned', 'local_assigned'].includes(t.after?.status))
        return (
          <button
            key={t.batch}
            onClick={() => go(t.decision_time_s, receipt || assigned || !t.action ? 4 : 1)}
          >
            <b>B{t.batch}</b>
            <span>
              {[
                t.action,
                assigned ? 'Assignment' : null,
                receipt ? 'Pickup receipt' : null,
                t.before?.status !== t.after?.status ? status(t.after?.status) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              {t.in_scope === false && <em>Outside evaluation window</em>}
            </span>
            <ArrowRight />
          </button>
        )
      })}
    </details>
  )
}

function Workload({ cell }: { cell: EvidenceCell }) {
  const vehicles = Object.entries<Dict>(cell.vehicles ?? {})
  const active = vehicles.filter(([, v]) => v.route?.length)
  return (
    <>
      <RecordFacts
        fields={{
          'Opening state': status(cell.before?.status),
          'Serving platform': cell.before?.serving_platform || undefined,
          Courier: cell.before?.vehicle_id || undefined,
        }}
      />
      {vehicles.length ? (
        <details>
          <summary>
            Opening fleet · {active.length} / {vehicles.length} with routes
          </summary>
          {vehicles.map(([id, v]) => (
            <div className="pool-courier" key={id}>
              <b>{id}</b> · {v.platform} · {words(v.status)} · load {v.load}/{v.capacity}
              <p>
                {v.point?.map((x: number) => x.toFixed(5)).join(', ')}
                {v.route_version != null && ' · Route v' + v.route_version}
              </p>
              {v.route?.length > 0 && <p>{v.route.join(' → ')}</p>}
            </div>
          ))}
        </details>
      ) : (
        <p>Opening fleet not recorded.</p>
      )}
    </>
  )
}

function Parcel({ cell, origin, facts }: { cell: EvidenceCell; origin: string; facts: Dict[] }) {
  if (!cell.action) return <p>{status(cell.state)} · No pool action recorded.</p>
  const threshold = cell.thresholds?.[origin]
  return (
    <>
      <DecisionFacts facts={facts} />
      {threshold != null && !facts.some((f) => f.threshold != null) && (
        <RecordFacts fields={{ 'Platform threshold': threshold }} />
      )}
      {!facts.length && <p>Decision rationale not recorded.</p>}
    </>
  )
}

function Local({ cell, facts, courier }: { cell: EvidenceCell; facts: Dict[]; courier?: Courier }) {
  const d = cell.details ?? {}
  const options = d.local_options
  const proposals = d.local_matches ?? []
  return (
    <>
      {options?.length > 0 && (
        <details>
          <summary>Feasible insertions · {options.length}</summary>
          {options.map(({ parcel_id, ...v }: Dict, i: number) => (
            <RecordFacts key={i} fields={v} />
          ))}
        </details>
      )}
      {d.no_local_checks != null && <RecordFacts fields={{ 'Local checks': d.no_local_checks }} />}
      {proposals.map((p: Dict, i: number) => (
        <RecordFacts
          key={i}
          courier={courier}
          fields={{
            'Proposed courier': p.vehicle_id,
            'Extra distance': p.extra_km == null ? undefined : fmt(p.extra_km) + ' km',
            'Pickup ETA': p.eta_s == null ? undefined : clock(p.eta_s),
          }}
        />
      ))}
      <DecisionFacts facts={facts} />
      {!facts.length && (
        <p>
          {!proposals.length && cell.action !== 'LOCAL'
            ? 'No local proposal recorded.'
            : 'Local validation not recorded.'}
        </p>
      )}
    </>
  )
}

function Auction({ cell, method, facts }: { cell: EvidenceCell; method: Method; facts: Dict[] }) {
  const d = cell.details ?? {}
  const bids = d.platform_bids ?? d.valid_bids ?? []
  const awards = d.awards ?? []
  if (
    !d.auction_attempts &&
    !d.courier_bids &&
    !d.intent_candidates &&
    !bids.length &&
    !awards.length &&
    !facts.length
  )
    return <p>No auction activity recorded.</p>
  return (
    <>
      <RecordFacts
        fields={{
          Mechanism: paymentName(method.mechanism),
          'Offering platform': d.auction_attempts?.map((a: Dict) => a.platform),
        }}
      />
      {d.intent_candidates?.map((c: Dict, i: number) => (
        <RecordFacts key={i} fields={{ [c.platform + ' candidates']: c.vehicle_ids }} />
      ))}
      {d.courier_bids?.length > 0 && (
        <details>
          <summary>Courier bids · {d.courier_bids.length}</summary>
          {d.courier_bids.map((b: Dict, i: number) => (
            <RecordFacts key={i} fields={{ [b.vehicle_id]: b.amount }} />
          ))}
        </details>
      )}
      {bids.map((b: Dict, i: number) => (
        <RecordFacts
          key={i}
          fields={{
            [b.platform + ' bid']:
              fmt(b.amount) + (b.valid === false ? ' · Rejected' : b.valid === true ? ' · Valid' : ''),
          }}
        />
      ))}
      <DecisionFacts facts={facts} />
      {awards.map((a: Dict, i: number) => (
        <RecordFacts
          key={i}
          fields={{
            Winner: a.winner,
            'Winning bid': a.winner_bid,
            'Valid bidders': a.valid_bidder_count,
            'Pricing rule': a.pricing_rule,
            Payment: a.payment,
          }}
        />
      ))}
      {!awards.length && <p>No award recorded.</p>}
      {!facts.length && <p>Bid validation details not recorded.</p>}
    </>
  )
}

function Settlement({ cell, go, courier }: { cell: EvidenceCell; go: Go; courier?: Courier }) {
  const d = cell.details ?? {}
  const origin = d.origin_receipt
  const serving = d.serving_receipt
  const id = origin?.assignment_id ?? serving?.assignment_id ?? d.assignment_id
  const receipt = origin || serving
  const other = cell.trace?.find(
    (t) =>
      (!id || !t.assignment_id || t.assignment_id === id) &&
      (receipt
        ? t.batch < cell.batch! &&
          (t.batch === origin?.assignment_frame ||
            t.events.includes('assignment') ||
            (t.after?.status === 'cross_assigned' && t.before?.status !== 'cross_assigned'))
        : t.batch > cell.batch! &&
          (t.events.includes('origin_receipt') ||
            t.events.includes('serving_receipt') ||
            (t.after?.status === 'collected' && t.before?.status !== 'collected'))),
  )
  return (
    <>
      <RecordFacts
        courier={courier}
        fields={{
          'Closing state':
            cell.after?.status === 'cross_pool' ? 'In shared pool' : status(cell.after?.status),
          'Serving platform': cell.after?.serving_platform || serving?.platform || undefined,
          Courier: cell.after?.vehicle_id || serving?.vehicle_id || undefined,
          Outcome: d.outcome && words(d.outcome),
          'Item utility': d.item_utility,
          'Assignment ID': id,
          'Assigned at': d.assigned_time_s == null ? undefined : clock(d.assigned_time_s),
        }}
      />
      {receipt && (
        <div className="sim-receipt">
          <b>Pickup receipt{receipt.time_s != null && ' · ' + clock(receipt.time_s)}</b>
          <RecordFacts
            fields={{
              'Origin utility': origin?.utility,
              'Serving utility': serving?.utility,
              Payment: origin?.payment ?? serving?.payment,
            }}
          />
        </div>
      )}
      {other && (
        <button className="sim-link" onClick={() => go(other.decision_time_s, 4)}>
          {receipt ? 'Assignment' : other.events.includes('origin_receipt') ? 'Pickup receipt' : 'Collection'}{' '}
          · Batch {other.batch} <ArrowRight />
        </button>
      )}
    </>
  )
}

type EvidenceProps = {
  url: string
  methods: Method[]
  id: string
  stage: number
  runId: string
  go: Go
  clear: () => void
  onMap: (runId: string) => void
  onCourier: Courier
}
export default function ParcelEvidence({
  url,
  methods,
  id,
  stage,
  runId,
  go,
  clear,
  onMap,
  onCourier,
}: EvidenceProps) {
  const query = useFacts<Evidence>(url, methods)
  const data = query.data
  const parcel = data?.parcel
  return (
    <aside className="sim-inspector pool-evidence" aria-label="Parcel evidence">
      <div className="sim-inspector-head">
        <div>
          <Package />
          <strong>{parcel?.label ?? id}</strong>
          <small>
            {stages[stage]} · {methods.length} {methods.length === 1 ? 'method' : 'methods'}
          </small>
          <button title="Back to events" aria-label="Back to events" onClick={clear}>
            <X />
          </button>
        </div>
        {parcel && (
          <p>
            {words(parcel.parcel_type)} · Fare {fmt(parcel.fare)} · {clock(parcel.arrival_s)}
            {parcel.deadline_s != null && ' – ' + clock(parcel.deadline_s)}
          </p>
        )}
      </div>
      <div className="sim-scroll" key={id + '/' + stage}>
        {query.isPending && <Loading text="Reading parcel evidence…" />}
        <ErrorNotice error={query.error} />
        {data && (
          <>
            {methods.length > 1 && (
              <p className="pool-opening">
                {data.state_diff && 'Opening parcel states differ. '}
                {data.vehicle_diff === true
                  ? 'Opening fleets differ.'
                  : data.vehicle_diff === false
                    ? 'Recorded opening fleets agree.'
                    : 'Fleet comparison unavailable.'}
              </p>
            )}
            {data.cells.map((cell, i) => {
              const method = methods[i]
              const courier = method.id === runId ? onCourier : undefined
              const events = cell.events?.filter((e) => e.stage === stageKeys[stage]) ?? []
              const facts = cell.details?.evidence?.filter((e: Dict) => e.stage === stageKeys[stage]) ?? []
              return (
                <section key={methodKey(method)}>
                  <header>
                    <button
                      disabled={!method.id}
                      aria-pressed={method.id === runId}
                      onClick={() => onMap(method.id)}
                      title="Show on map"
                    >
                      {method.id === runId && <Map />}
                      {methodLabel(method)}
                    </button>
                    {stage > 0 && cell.action ? (
                      <PoolAction action={cell.action} />
                    ) : (
                      <span>{status(cell.state)}</span>
                    )}
                  </header>
                  {cell.in_scope === false && <p className="pool-warning">Outside evaluation window</p>}
                  {cell.batch == null ? (
                    <p>{method.message}</p>
                  ) : (
                    <>
                      {stage === 0 && <Workload cell={cell} />}
                      {stage === 1 && <Parcel cell={cell} origin={parcel?.origin} facts={facts} />}
                      {stage === 2 && <Local cell={cell} facts={facts} courier={courier} />}
                      {stage === 3 && <Auction cell={cell} method={method} facts={facts} />}
                      {stage === 4 && <Settlement cell={cell} go={go} courier={courier} />}
                      {events.length > 0 && (
                        <details>
                          <summary>Raw events · {events.length}</summary>
                          <p>
                            {method.id} · Batch {cell.batch}
                          </p>
                          {events.map((e, j) => (
                            <pre key={j}>{JSON.stringify(e, null, 2)}</pre>
                          ))}
                        </details>
                      )}
                    </>
                  )}
                  <TraceLinks cell={cell} go={go} />
                </section>
              )
            })}
            {parcel && (
              <details>
                <summary>Parcel identifiers &amp; position</summary>
                <RecordFacts
                  fields={{
                    ID: id,
                    'Road node': parcel.road_node_id,
                    Point: parcel.point,
                    Region: parcel.region,
                    'Capacity units': parcel.capacity_units,
                  }}
                />
              </details>
            )}
            <details>
              <summary>Evidence query</summary>
              <ReadStats stats={data.stats} />
            </details>
          </>
        )}
      </div>
    </aside>
  )
}

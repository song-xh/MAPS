import { locale, t } from './i18n'
import { useState } from 'react'
import { ArrowRight, Map, Package, X } from 'lucide-react'
import { methodLabel, methodKey, paymentName, type Dict } from './api'
import { ErrorNotice, Loading } from './ui'
import { traceGroups, type Trace } from './decisionDifferences'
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

const fmt = (n: number) => (n == null ? '—' : n.toLocaleString(locale(), { maximumFractionDigits: 4 }))
const value = (v: unknown): string =>
  Array.isArray(v)
    ? v.map(value).join(', ') || t('None')
    : v == null
      ? t('Not recorded')
      : typeof v === 'number'
        ? fmt(v)
        : typeof v === 'object'
          ? JSON.stringify(v)
          : typeof v === 'boolean'
            ? t(String(v))
            : String(v)
type Courier = (id: string) => void
function RecordFacts({ fields, courier }: { fields: Dict; courier?: Courier }) {
  return (
    <dl className="sim-facts">
      {Object.entries(fields).map(
        ([key, v]) =>
          v !== undefined && (
            <div key={key}>
              <dt>{t(words(key))}</dt>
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
          <b>{t(words(kind))}</b>
          {reason && <p>{t(reason)}</p>}
          <RecordFacts fields={fields} />
        </div>
      ))}
    </>
  )
}

function TraceLinks({ cell, go, url, methods, index }: {
  cell: EvidenceCell; go: Go; url: string; methods: Method[]; index: number
}) {
  const [open, setOpen] = useState(false)
  const retries = cell.trace?.some((e) => e.before?.status === 'cross_pool' && e.after?.status === 'cross_pool')
  const query = useFacts<Evidence>(open && retries ? url + '&differences=true' : '', methods)
  const groups = traceGroups(query.data?.cells[index].trace ?? cell.trace ?? [])
  const total = groups.reduce((n, group) => n + group.length, 0)
  if (!total) return <p>{t('No recorded transitions for this parcel.')}</p>
  function line(entry: Trace) {
    const receipt = entry.events.some((e) => e === 'origin_receipt' || e === 'serving_receipt')
    const assigned = entry.events.includes('assignment') || (
      entry.after?.status !== entry.before?.status &&
      ['cross_assigned', 'local_assigned'].includes(entry.after?.status)
    )
    const retry = entry.before?.status === 'cross_pool'
    const stage = receipt || assigned ? 4 : entry.action ? 2 : retry ? 3 : 4
    return (
      <button key={entry.batch} onClick={() => go(entry.decision_time_s, stage)}>
        <b>B{entry.batch}</b>
        <span>
          {[
            entry.action && t(entry.action),
            retry && t('Shared-pool retry'),
            entry.events.includes('awards') && t('Winning bid'),
            assigned && t('Assignment'),
            receipt && t('Pickup receipt'),
            entry.before?.status !== entry.after?.status && status(entry.after?.status),
          ].filter(Boolean).join(' · ')}
          {entry.in_scope === false && <em>{t('Outside evaluation window')}</em>}
        </span>
        <ArrowRight />
      </button>
    )
  }
  return (
    <details className="pool-trace" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {t('Follow parcel ·')} {total} {t(total === 1 ? 'transition' : 'transitions')}
      </summary>
      {open && <ErrorNotice error={query.error} />}
      {open && groups.map((group) => group.length === 1 ? line(group[0]) : (
        <details key={group[0].batch}>
          <summary>B{group[0].batch}–{group.at(-1)!.batch} · {t('Shared-pool retry')} × {group.length}</summary>
          {group.map(line)}
        </details>
      ))}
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
            {t('Opening fleet ·')} {active.length} / {vehicles.length} {t('with routes')}
          </summary>
          {vehicles.map(([id, v]) => (
            <div className="pool-courier" key={id}>
              <b>{id}</b> · {v.platform} · {t(words(v.status))} {t('· load')} {v.load}/{v.capacity}
              <p>
                {v.point?.map((x: number) => x.toFixed(5)).join(', ')}
                {v.route_version != null && t(' · Route v') + v.route_version}
              </p>
              {v.route?.length > 0 && <p>{v.route.join(' → ')}</p>}
            </div>
          ))}
        </details>
      ) : (
        <p>{t('Opening fleet not recorded.')}</p>
      )}
    </>
  )
}

function PoolRule({ cell, origin, facts }: { cell: EvidenceCell; origin: string; facts: Dict[] }) {
  if (!cell.action)
    return (
      <p>
        {status(cell.state)} {t('· No pool action recorded.')}
      </p>
    )
  const threshold = cell.thresholds?.[origin]
  return (
    <>
      <DecisionFacts facts={facts} />
      {threshold != null && !facts.some((f) => f.threshold != null) && (
        <RecordFacts fields={{ 'Platform threshold': threshold }} />
      )}
      {!facts.length && <p>{t('Decision rationale not recorded.')}</p>}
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
          <summary>
            {t('Feasible insertions ·')} {options.length}
          </summary>
          {options.map(({ parcel_id, vehicle_id, ...v }: Dict, i: number) => {
            const vehicle = cell.vehicles?.[vehicle_id]
            return <RecordFacts key={i} courier={courier} fields={{
              Courier: vehicle_id,
              ...v,
              'Opening capacity': vehicle?.capacity != null && vehicle.load != null
                ? (vehicle.capacity - vehicle.load) + '/' + vehicle.capacity : undefined,
              'Opening route': vehicle?.route,
            }} />
          })}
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
            ? t('No local proposal recorded.')
            : t('Local validation not recorded.')}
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
    return <p>{t('No auction activity recorded.')}</p>
  return (
    <>
      <RecordFacts
        fields={{
          Mechanism: paymentName(method.mechanism),
          'Offering platform': d.auction_attempts?.map((a: Dict) => a.platform),
        }}
      />
      {d.intent_candidates?.map((c: Dict, i: number) => (
        <RecordFacts key={i} fields={{ [c.platform + t(' candidates')]: c.vehicle_ids }} />
      ))}
      {d.courier_bids?.length > 0 && (
        <details>
          <summary>
            {t('Courier bids ·')} {d.courier_bids.length}
          </summary>
          {d.courier_bids.map((b: Dict, i: number) => (
            <RecordFacts key={i} fields={{ [b.vehicle_id]: b.amount }} />
          ))}
        </details>
      )}
      {bids.map((b: Dict, i: number) => (
        <RecordFacts
          key={i}
          fields={{
            [b.platform + t(' bid')]:
              fmt(b.amount) + (b.valid === false ? t(' · Rejected') : b.valid === true ? t(' · Valid') : ''),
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
      {!awards.length && <p>{t('No award recorded.')}</p>}
      {!facts.length && <p>{t('Bid validation details not recorded.')}</p>}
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
            cell.after?.status === 'cross_pool' ? t('In shared pool') : status(cell.after?.status),
          'Serving platform': cell.after?.serving_platform || serving?.platform || undefined,
          Courier: cell.after?.vehicle_id || serving?.vehicle_id || undefined,
          Outcome: d.outcome && t(words(d.outcome)),
          'Item utility': d.item_utility,
          'Assignment ID': id,
          'Assigned at': d.assigned_time_s == null ? undefined : clock(d.assigned_time_s),
        }}
      />
      {receipt && (
        <div className="sim-receipt">
          <b>
            {t('Pickup receipt')}
            {receipt.time_s != null && ' · ' + clock(receipt.time_s)}
          </b>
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
          {receipt
            ? t('Assignment')
            : other.events.includes('origin_receipt')
              ? t('Pickup receipt')
              : t('Collection')}{' '}
          {t('· Batch')} {other.batch} <ArrowRight />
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
    <aside className="sim-inspector pool-evidence" aria-label={t('Parcel evidence')}>
      <div className="sim-inspector-head">
        <div>
          <Package />
          <strong>{parcel?.label ?? id}</strong>
          <small>
            {t(stages[stage])} · {methods.length} {t(methods.length === 1 ? 'method' : 'methods')}
          </small>
          <button title={t('Back to events')} aria-label={t('Back to events')} onClick={clear}>
            <X />
          </button>
        </div>
        {parcel && stage > 0 && (
          <p>
            {t(words(parcel.parcel_type))} {t('· Fare')} {fmt(parcel.fare)} · {clock(parcel.arrival_s)}
            {parcel.deadline_s != null && ' – ' + clock(parcel.deadline_s)}
          </p>
        )}
      </div>
      <div className="sim-scroll" key={id + '/' + stage}>
        {query.isPending && <Loading text={t('Reading parcel evidence…')} />}
        <ErrorNotice error={query.error} />
        {data && (
          <>
            {methods.length > 1 && (
              <p className="pool-opening">
                {data.state_diff && t('Opening parcel states differ. ')}
                {data.vehicle_diff === true
                  ? t('Courier states differ at the start of this batch.')
                  : data.vehicle_diff === false
                    ? t('Recorded opening fleets agree.')
                    : t('Fleet comparison unavailable.')}
              </p>
            )}
            {data.cells.map((cell, i) => {
              const method = methods[i]
              const courier = method.id === runId ? onCourier : undefined
              const events = cell.events?.filter((e) => (e.stage === 'parcel' ? 'local' : e.stage) === stageKeys[stage]) ?? []
              const facts = cell.details?.evidence?.filter((e: Dict) => e.stage === stageKeys[stage]) ?? []
              return (
                <section key={methodKey(method)}>
                  <header>
                    <button
                      disabled={!method.id}
                      aria-pressed={method.id === runId}
                      onClick={() => onMap(method.id)}
                      title={t('Show on map')}
                    >
                      {method.id === runId && <Map />}
                      {methodLabel(method)}
                    </button>
                    {stage >= 2 && cell.action ? (
                      <PoolAction action={cell.action} />
                    ) : (
                      <span>{status(cell.state)}</span>
                    )}
                  </header>
                  {cell.in_scope === false && (
                    <p className="pool-warning">{t('Outside evaluation window')}</p>
                  )}
                  {cell.batch == null ? (
                    <p>{method.message}</p>
                  ) : (
                    <>
                      {stage === 0 && <Workload cell={cell} />}
                      {stage === 1 && <RecordFacts fields={{
                        Origin: parcel?.origin, 'Opening state': status(cell.before?.status),
                        'Capacity units': parcel?.capacity_units, Deadline: parcel?.deadline_s != null ? clock(parcel.deadline_s) : undefined,
                      }} />}
                      {stage === 2 && (
                        <>
                          <PoolRule cell={cell} origin={parcel?.origin}
                            facts={cell.details?.evidence?.filter((e: Dict) => e.stage === 'parcel') ?? []} />
                          <Local cell={cell} facts={facts} courier={courier} />
                        </>
                      )}
                      {stage === 3 && <Auction cell={cell} method={method} facts={facts} />}
                      {stage === 4 && <Settlement cell={cell} go={go} courier={courier} />}
                      {events.length > 0 && (
                        <details>
                          <summary>
                            {t('Raw events ·')} {events.length}
                          </summary>
                          <p>
                            {method.id} {t('· Batch')} {cell.batch}
                          </p>
                          {events.map((e, j) => (
                            <pre key={j}>{JSON.stringify(e, null, 2)}</pre>
                          ))}
                        </details>
                      )}
                    </>
                  )}
                  <TraceLinks cell={cell} go={go} url={url} methods={methods} index={i} />
                </section>
              )
            })}
            {parcel && (
              <details>
                <summary>{t('Parcel identifiers & position')}</summary>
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
              <summary>{t('Evidence query')}</summary>
              <ReadStats stats={data.stats} />
            </details>
          </>
        )}
      </div>
    </aside>
  )
}

import { t } from './i18n'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, ChevronRight, Download, GitCompareArrows } from 'lucide-react'
import { api, label, modes, paymentName, type Dict, type Experiment, type Run } from './api'
import { runLink, viewQuery } from './study'
import { Button, ErrorNotice, Loading } from './ui'
import './analysis.css'
import './contrasts.css'

type Props = { experiment: Experiment; run: Run }
type Pair = { data: Dict; design: Dict; row: Dict }
const factors: Record<string, string> = {
  vehicles_per_platform: 'Couriers per platform',
  vehicle_capacity: 'Courier capacity',
  speed_kmh: 'Speed (km/h)',
  sharing_rate: 'Revenue share',
  deadline_s: 'Pickup deadline (s)',
  reposition: 'Idle couriers',
  cross_mechanism: 'Cooperation',
  local_matcher: 'Local matcher',
  model: 'Checkpoint',
  'params.max_detour_km': 'Maximum detour (km)',
}
const visible = (v: number) => (Math.abs(v) <= 1e-9 ? 0 : v)
function number(value: number | null, signed = false, digits = 4) {
  if (value == null) return '—'
  return visible(value).toLocaleString('en-US', {
    minimumFractionDigits: 4,
    maximumFractionDigits: Math.abs(value) < 0.0001 ? 9 : digits,
    signDisplay: signed ? 'exceptZero' : 'auto',
  })
}
const clock = (seconds: number) =>
  [seconds / 3600, (seconds / 60) % 60, seconds % 60]
    .map((value) => String(Math.floor(value)).padStart(2, '0'))
    .join(':')

function setting(key: string, value: unknown) {
  if (value == null) return '—'
  if (key === 'cross_mechanism') return paymentName(String(value))
  if (key === 'params.max_detour_km' && value === 0) return t('Unlimited')
  if (key === 'reposition') return value ? t('Recent demand') : t('Off')
  if (key.startsWith('platform_policies.') || key === 'local_matcher') return label(String(value))
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function factorName(key: string) {
  if (factors[key]) return t(factors[key])
  return key
    .replace('platform_policies.', t('Policy') + ' · ')
    .replace('params.', '')
    .replaceAll('_', ' ')
}

function reasons(row: Dict, design: Dict) {
  return row.reasons
    .map((reason: string) => {
      const prefix = design.name + ' '
      if (reason.startsWith(prefix)) return prefix + t(reason.slice(prefix.length))
      return t(reason)
    })
    .join(' · ')
}

function change(design: Dict) {
  const key = design.factor
  return factorName(key) + ' · ' + setting(key, design.before) + ' → ' + setting(key, design.after)
}

function Gap({ value, digits }: { value: number | null; digits?: number }) {
  const color = value == null || !visible(value) ? '' : value > 0 ? 'an-ok' : 'an-warn'
  return <strong className={color}>{number(value, true, digits)}</strong>
}

function Summary({ data, active, select }: { data: Dict; active: string; select: (id: string) => void }) {
  return (
    <section className="an-card">
      <div className="an-between an-heading">
        <h3>{t('Change from baseline')}</h3>
        <span>{t('Paired by seed · 95% Student t intervals')}</span>
      </div>
      <div className="an-scroll">
        <table>
          <thead>
            <tr>
              <th>{t('Variant & effective change')}</th>
              <th>{t('Experiment')}</th>
              <th>{t('Paired seeds')}</th>
              <th>{t('Mean Δ OP')}</th>
              <th>{t('95% CI')}</th>
              <th>{t('Direction across seeds')}</th>
            </tr>
          </thead>
          <tbody>
            {data.variants.map((item: Dict) => {
              const s = item.stats
              return (
                <tr key={item.id} className={active === item.id ? 'ct-active' : ''}>
                  <td>
                    <button aria-pressed={active === item.id} onClick={() => select(item.id)}>
                      {item.name} <ChevronRight size={14} />
                    </button>
                    <small>{change(item)}</small>
                  </td>
                  <td>{t(item.kind)}</td>
                  <td>
                    {s.n} / {item.rows.length}
                  </td>
                  <td>
                    <Gap value={s.mean} />
                  </td>
                  <td>{s.n < 2 ? '—' : '[' + number(s.lower) + ', ' + number(s.upper) + ']'}</td>
                  <td>
                    {s.sign_reversal && <b className="ct-reversal">{t('Sign reversal')}</b>}
                    <small>
                      {s.positive} {t('higher ·')} {s.ties} {t('tied ·')} {s.negative} {t('lower')}
                    </small>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p>{t('Each variant uses its own matched seeds. Intervals require two or more pairs.')}</p>
    </section>
  )
}

function link(data: Dict, id: string, tab: string, spot?: Dict, stage = 1) {
  const query = viewQuery()
  const sources = Object.values<Dict>(data.sources).filter((s) => s.seed === data.sources[id].seed)
  query.set('pins', JSON.stringify(Object.fromEntries(sources.map((s) => [s.settings.variant_id, s.id]))))
  if (spot) {
    query.set('batch', String(spot.batch ?? spot.frame))
    query.set('stage', String(stage))
    if (spot.parcel_id) query.set('parcel', spot.parcel_id)
  }
  return '#' + runLink(id, tab, query)
}

function SeedTable({ data, design, row, select }: Pair & { select: (seed: number) => void }) {
  const reposition = design.factor === 'reposition'
  const scale = Math.max(...design.rows.map((r: Dict) => Math.abs(r.delta?.profit ?? 0))) || 1
  const hasSlope = design.rows.some((r: Dict) => r.slope != null)
  return (
    <section className="an-card">
      <div className="an-between an-heading">
        <div>
          <h3>
            {design.name} {t('by seed')}
          </h3>
          <p>{change(design)}</p>
        </div>
        {hasSlope && <span>{t('Slope = Δ OP / change in factor')}</span>}
        {reposition && <span>{t('Adjusted Δ = Δ OP − empty travel cost')}</span>}
      </div>
      <div className="an-scroll">
        <table>
          <thead>
            <tr>
              <th>{t('Seed')}</th>
              <th>{t('Baseline OP')}</th>
              <th>{t('Variant OP')}</th>
              <th>Δ OP</th>
              {hasSlope && <th>{t('Slope')}</th>}
              <th>{t('Assigned')}</th>
              <th>{t('Expired')}</th>
              {reposition && (
                <>
                  <th>{t('Empty km')}</th>
                  <th>{t('Move cost')}</th>
                  <th>{t('Adjusted Δ')}</th>
                </>
              )}
              <th>{t('First pool divergence')}</th>
              <th>{t('First changed match')}</th>
            </tr>
          </thead>
          <tbody>
            {design.rows.map((r: Dict) => {
              const base = data.sources[r.baseline_id]
              const trial = data.sources[r.run_id]
              const gap = visible(r.delta?.profit ?? 0)
              return (
                <tr key={r.seed} className={r.seed === row.seed ? 'ct-active' : ''}>
                  <td>
                    <button onClick={() => select(r.seed)} aria-pressed={r.seed === row.seed}>
                      {r.seed} <ChevronRight size={14} />
                    </button>
                  </td>
                  {[base, trial].map((source, i) => (
                    <td key={i}>
                      {source?.metrics.profit != null ? (
                        <a href={link(data, source.id, 'simulation')} title={t('Open run') + ' ' + source.id}>
                          {number(source.metrics.profit)}
                        </a>
                      ) : (
                        t(source?.status ?? 'Missing')
                      )}
                    </td>
                  ))}
                  {!r.delta ? (
                    <td colSpan={5 + Number(hasSlope) + Number(reposition) * 3} className="ct-issue">
                      {t('Excluded ·')} {reasons(r, design)}
                    </td>
                  ) : (
                    <>
                      <td>
                        <span className="ct-gap">
                          <i aria-hidden="true">
                            <b
                              style={{
                                width: (50 * Math.abs(gap)) / scale + '%',
                                [gap > 0 ? 'left' : 'right']: '50%',
                              }}
                            />
                          </i>
                          <Gap value={gap} />
                        </span>
                      </td>
                      {hasSlope && <td>{number(r.slope, true)}</td>}
                      {['assigned', 'expired'].map((metric) => (
                        <td key={metric}>
                          {base.metrics[metric]} → {trial.metrics[metric]}
                        </td>
                      ))}
                      {reposition && (
                        <>
                          <td>{number(r.delta.reposition_km)}</td>
                          <td>{number(r.delta.reposition_cost)}</td>
                          <td>
                            <Gap value={r.delta.profit_less_reposition} />
                          </td>
                        </>
                      )}
                      {['first_divergence', 'first_match'].map((key) => (
                        <td key={key}>
                          {r[key] ? (
                            <a
                              href={link(data, r.run_id, 'simulation', r[key], key === 'first_match' ? 4 : 1)}
                            >
                              {t('Batch')} {r[key].batch} · {r[key].label} <ArrowUpRight size={13} />
                            </a>
                          ) : r.replay_complete ? (
                            t('None')
                          ) : (
                            t('Unavailable')
                          )}
                        </td>
                      ))}
                    </>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {reposition && (
        <div className="ct-adjusted">
          {t('Mean adjusted Δ')} <Gap value={design.adjusted_stats.mean} />
          {design.adjusted_stats.n >= 2 && (
            <>
              {' '}
              {t('· 95% CI [')}
              {number(design.adjusted_stats.lower)}, {number(design.adjusted_stats.upper)}]
            </>
          )}
          {design.adjusted_stats.sign_reversal && <b className="ct-reversal"> {t('· Sign reversal')}</b>}
          <p>
            {t('Ledger OP excludes repositioning costs. The adjusted difference deducts these costs once.')}
          </p>
        </div>
      )}
      <p>
        {t(
          'Counts show baseline → variant. First differences use decision times within both evaluation windows.',
        )}
      </p>
    </section>
  )
}

function Evidence({ data, design, row }: Pair) {
  const base = data.sources[row.baseline_id]
  const trial = data.sources[row.run_id]
  const first = trial?.first_reposition
  const payment = row.first_payment
  return (
    <section className="an-card">
      <div className="an-between an-heading">
        <h3>
          {t('Evidence · Seed')} {row.seed}
        </h3>
        {row.delta ? (
          <span>
            {t('Same sampled demand · Initial fleet')} {row.fleet_changed ? t('changed') : t('unchanged')}
          </span>
        ) : (
          <span className="an-warn">{reasons(row, design)}</span>
        )}
      </div>
      <div className="ct-grid">
        <div>
          {row.delta && (
            <div className="an-scroll">
              <table aria-label={t('Operating profit by platform')}>
                <thead>
                  <tr>
                    <th>{t('Platform')}</th>
                    <th>{t('Baseline OP')}</th>
                    <th>{t('Variant OP')}</th>
                    <th>Δ OP</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries<Dict>(row.platforms).map(([platform, amounts]) => (
                    <tr key={platform}>
                      <td>{platform}</td>
                      <td>{number(amounts.before, false, 7)}</td>
                      <td>{number(amounts.after, false, 7)}</td>
                      <td>
                        <Gap value={amounts.delta} digits={7} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(payment || design.kind === 'Mechanism') && (
            <div className="ct-fact">
              <b>{t('First changed payment')}</b>
              {payment ? (
                <a href={link(data, row.run_id, 'simulation', payment, 4)}>
                  {t('Batch')} {payment.batch} · {clock(payment.decision_time_s)} · {payment.label}{' '}
                  <ArrowUpRight size={13} />
                  <small>
                    {payment.origin} {t('pays')} {payment.serving[0]} {number(payment.before, false, 8)} →{' '}
                    {payment.serving[1]} {number(payment.after, false, 8)}
                  </small>
                </a>
              ) : row.replay_complete ? (
                t('None among shared cross-platform matches')
              ) : (
                t('Unavailable')
              )}
            </div>
          )}
          {['first_divergence', 'first_match'].map((key, i) => {
            const spot = row[key]
            return (
              <div className="ct-fact" key={key}>
                <b>{i ? t('First changed match') : t('First pool divergence')}</b>
                {spot ? (
                  <a href={link(data, row.run_id, 'simulation', spot, i ? 4 : 1)}>
                    {t('Batch')} {spot.batch} · {clock(spot.decision_time_s)} · {spot.label}{' '}
                    <ArrowUpRight size={13} />
                    <small>
                      {spot.before ? t(spot.before) : t('No match')} →{' '}
                      {spot.after ? t(spot.after) : t('No match')}
                    </small>
                  </a>
                ) : row.replay_complete ? (
                  t('None observed')
                ) : (
                  t('Unavailable')
                )}
              </div>
            )
          })}
          {design.factor === 'reposition' && (
            <div className="ct-fact">
              <b>{t('First empty move')}</b>
              {first ? (
                <a href={link(data, trial.id, 'simulation', first, 4)}>
                  {t('Batch')} {first.frame} · {clock(first.sim_time_s)} <ArrowUpRight size={13} />
                  <small>
                    {first.vehicle_id} → {first.target_region} {t('· Node')} {first.target_node}
                  </small>
                </a>
              ) : trial?.status === 'succeeded' ? (
                t('None observed')
              ) : (
                t('Unavailable')
              )}
            </div>
          )}
          {Object.entries<[unknown, unknown]>(row.changes).map(([key, values]) => (
            <div className="ct-fact" key={key}>
              <b>{factorName(key)}</b>
              <span>{values.map((value) => setting(key, value)).join(' → ')}</span>
            </div>
          ))}
        </div>
        <div>
          {[base, trial].map(
            (source, index) =>
              source && (
                <div className="ct-source" key={source.id}>
                  <div className="an-between">
                    <b>
                      {index ? design.name : t('Baseline')} · {source.id.slice(0, 8)}
                    </b>
                    <span>
                      {source.analysis_end_s != null
                        ? t('Cutoff') + ' ' + clock(source.analysis_end_s)
                        : t(source.status)}
                    </span>
                  </div>
                  <div className="an-row">
                    {source.id === data.run_id ? (
                      <span>{t('Displayed run')}</span>
                    ) : (
                      <a href={link(data, source.id, 'contrasts')}>{t('Select for reproduction')}</a>
                    )}
                    <a href={'/api/runs/' + source.id + '/artifacts/snapshot.json'}>{t('Snapshot')}</a>
                    {source.status === 'succeeded' && (
                      <a href={'/api/runs/' + source.id + '/artifacts/events.jsonl'}>{t('Events')}</a>
                    )}
                  </div>
                  <details>
                    <summary>{t('Effective settings')}</summary>
                    <pre>{JSON.stringify(source.settings, null, 2)}</pre>
                  </details>
                </div>
              ),
          )}
        </div>
      </div>
    </section>
  )
}

function Results({ data, run }: { data: Dict; run: Run }) {
  const [chosen, setChosen] = useState(run.settings.variant_id)
  const [seed, setSeed] = useState(run.seed)
  const design = data.variants.find((v: Dict) => v.id === chosen) ?? data.variants[0]
  const row = design.rows.find((r: Dict) => r.seed === seed)
  function select(id: string, nextSeed: number) {
    const variant = data.variants.find((v: Dict) => v.id === id)
    const target = variant.rows.find((r: Dict) => r.seed === nextSeed).run_id
    if (target && target !== run.id) {
      location.hash = link(data, target, 'contrasts')
    } else {
      setChosen(id)
      setSeed(nextSeed)
    }
  }
  return (
    <>
      <Summary data={data} active={design.id} select={(id) => select(id, seed)} />
      <SeedTable data={data} design={design} row={row} select={(s) => select(design.id, s)} />
      <Evidence data={data} design={design} row={row} />
    </>
  )
}

export default function Contrasts({ experiment, run }: Props) {
  const path = '/api/runs/' + run.id + '/contrasts'
  const search = viewQuery()
  const query = useQuery({
    queryKey: ['contrasts', path, search.toString(), experiment.runs.map((r) => [r.id, r.status])],
    queryFn: ({ signal }) => api<Dict>(path + '?' + search, { signal }),
  })
  if (query.error) return <ErrorNotice error={query.error} />
  const data = query.data
  if (!data) return <Loading text="Pairing runs and checking starting conditions…" />
  const downloads = new URLSearchParams(search)
  downloads.set('selection', JSON.stringify(Object.keys(data.sources)))
  return (
    <div className="an-wrap an-stack ct-page">
      <div className="an-between">
        <div>
          <h2>
            <GitCompareArrows size={20} /> {t('Controlled variants')}
          </h2>
          <p>
            {label(run.algorithm)} · {t(modes[run.settings.mode])} · {run.settings.dataset_name} ·{' '}
            {run.settings.window_start}–{run.settings.window_end}
          </p>
        </div>
        <div className="an-row">
          {['html', 'csv', 'json'].map((ext) => (
            <Button asChild variant={ext === 'html' ? 'default' : 'outline'} size="sm" key={ext}>
              <a download href={path + '.' + ext + '?' + downloads}>
                {ext === 'html' && <Download />}
                {ext === 'html' ? t('HTML report') : ext.toUpperCase()}
              </a>
            </Button>
          ))}
        </div>
      </div>
      <Results data={data} run={run} key={run.id} />
      <details className="an-card">
        <summary>{t('Original configuration')}</summary>
        <pre>{JSON.stringify(data.spec, null, 2)}</pre>
      </details>
    </div>
  )
}

import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Download, GitFork, Plus } from 'lucide-react'
import { api, label, methodLabel, paymentName, post, shortDate, type Dict, type Run } from './api'
import type { Options } from './Probe'
import { locale, t } from './i18n'
import { clock, status } from './simulationBatch'
import { locationParams, openBatch, runLink, viewQuery, type ProbePosition } from './study'
import { Button, ErrorNotice, Loading, Status } from './ui'
import './probeBranch.css'

type Vehicle = {
  vehicle_id: string
  remaining: number
  stops: number
  reason: string | null
  eta_s: number | null
  extra_km: number | null
}
type Choice = { parcel_id: string; original: string; label: string; vehicles: Vehicle[] }
type Fleet = Record<string, { remaining: number; route: string[]; status: string }>
type Op = { delta: number; by_platform: Record<string, number>; unfinished: number }
type Side = Op & {
  fleet: Fleet
  decisions: Record<string, string>
  assignments: { parcel_id: string; vehicle_id: string; serving: string; payment: number | null }[]
}
type Comparison = {
  reference: Op
  branch: Op
  affected: string[]
  gap: number
  by_platform: Record<string, number>
}
type Step = Comparison & {
  batch: number
  decision_time_s: number
  end_s: number
  reference: Side
  branch: Side
  states: Record<string, { reference: string; branch: string }>
  draw_changes: { parcel_id: string; reference: string | null; branch: string | null }[]
}
type Branch = {
  id: string
  batch: number
  end_batch: number
  run_id: string
  platform: string
  parcel_id: string | null
  created_at: string
  mode: keyof typeof modes
  replacement: string
  method?: { algorithm: string; variant_name?: string }
  settings: Dict
  allow_future: boolean
  status: string
  stage: string
  current: number
  error?: string
  labels: Record<string, string>
  opening_fleet: Fleet
  timeline: Step[]
  summary: Comparison & { first_difference: number | null }
  verification: { prefix_frames: number; control_frames: number }
}
const modes = {
  policy: 'Local policy',
  mechanism: 'Global mechanism',
  courier: 'Local courier',
}
const stages: Record<string, string> = {
  preparing: 'Preparing scenario',
  prefix: 'Verifying prefix',
  control: 'Verifying unchanged control',
  branch: 'Advancing branch',
  saving: 'Saving branch',
}
const money = (value: number, signed = false) =>
  value.toLocaleString(locale(), { minimumFractionDigits: 4, maximumFractionDigits: 4,
    signDisplay: signed ? 'exceptZero' : 'auto' })
const span = (row: Branch) => 'B' + row.batch + (row.end_batch === row.batch ? '' : '–' + row.end_batch)
const replacement = (row: Branch) =>
  row.method ? methodLabel(row.method) : row.mode === 'mechanism' ? paymentName(row.replacement) : row.replacement

export function openBranch(run: string, batch: number, platform: string, parcel?: string | null, id = 'new') {
  const query = viewQuery()
  query.set('batch', String(batch))
  query.set('platform', platform)
  if (parcel) query.set('parcel', parcel)
  if (id) query.set('branch', id)
  location.hash = runLink(run, 'probe', query)
}

function openSaved(row: Branch) {
  openBranch(row.run_id, row.batch, row.platform, row.parcel_id, row.id)
}

type Props = {
  run: Run
  options: Options
  branch: string
  onPosition: (position: ProbePosition) => void
}

export function ProbeBranch({ run, options, branch, onPosition }: Props) {
  const url = '/api/runs/' + run.id + '/probes/branches'
  const saved = useQuery({
    queryKey: ['branches', run.id],
    queryFn: () => api<Branch[]>(url),
    refetchOnMount: 'always',
    refetchInterval: (query) => query.state.data?.some((b) => b.status === 'running') ? 1000 : false,
  })
  const record = useQuery({
    queryKey: ['branch', run.id, branch],
    queryFn: () => api<Branch>(url + '/' + branch),
    enabled: branch !== 'new',
    retry: false,
    refetchInterval: (query) => query.state.data?.status === 'running' ? 550 : false,
  })
  const cancel = useMutation({ mutationFn: () => post(url + '/' + branch + '/cancel') })
  const params = locationParams()
  const data = record.data
  const start = data?.batch ?? Number(params.get('batch') || 1)
  const origin = data?.platform ?? params.get('platform') ?? options.platforms[0]
  const parcel = data?.parcel_id ?? params.get('parcel')
  useEffect(() => {
    if (data) onPosition({ batch: String(data.batch), platform: data.platform, parcel: data.parcel_id })
  }, [data, onPosition])
  return (
    <>
      <header className="between wrap">
        <div>
          <h2 className="row"><GitFork size={19} /> {t('Short branch')}</h2>
          <p>{methodLabel(run)} · {t('Seed')} {run.seed} · #{run.id.slice(0, 8)}</p>
        </div>
        <div className="row wrap">
          <Button variant="outline" onClick={() => openBranch(run.id, start, origin, parcel, '')}>
            <ArrowLeft /> {t('Decision probe')}
          </Button>
          <select
            aria-label={t('Saved branches')}
            value={branch}
            disabled={!saved.data?.length}
            onChange={(e) => openSaved(saved.data!.find((b) => b.id === e.target.value)!)}
          >
            <option value="new" disabled>{t('Saved branches')} · {saved.data?.length ?? 0}</option>
            {saved.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {span(b)} · {b.mode === 'mechanism' ? t('Global mechanism') : b.platform} · {replacement(b)}
                {' · '}{t(b.status)} · {shortDate(b.created_at)} · #{b.id.slice(0, 6)}
              </option>
            ))}
          </select>
          {branch !== 'new' && (
            <Button variant="outline" onClick={() => openBranch(run.id, start, origin, parcel)}>
              <Plus /> {t('New branch')}
            </Button>
          )}
        </div>
      </header>
      <ErrorNotice error={record.error || saved.error || cancel.error} />
      {branch === 'new' ? (
        <Setup run={run} options={options} url={url} onPosition={onPosition} />
      ) : record.isLoading ? <Loading /> : data && !record.error && (
        <>
          <div className="panel probe-pad between wrap">
            <div>
              <h3>{span(data)} · {t(modes[data.mode])} · {data.mode !== 'mechanism' && data.platform + ' · '}
                {replacement(data)}</h3>
              <p>
                {t('Change once at B{{batch}}, then resume the reference rules.', { batch: data.batch })}
                {' · '}{t('Future orders')} · {data.allow_future ? t('Allowed') : t('Access off')}
              </p>
            </div>
            <div className="row wrap">
              <Status status={data.status} />
              {data.status === 'running' && (
                <>
                  <span role="status">{t(stages[data.stage])} {data.current > 0 && '· B' + data.current}</span>
                  <Button variant="outline" onClick={() => cancel.mutate()} disabled={cancel.isPending || cancel.isSuccess}>
                    {cancel.isSuccess ? t('Cancelling…') : t('Cancel branch')}
                  </Button>
                </>
              )}
            </div>
          </div>
          {data.error && <ErrorNotice error={data.error} />}
          {data.status === 'succeeded' && <Report data={data} url={url + '/' + branch} />}
        </>
      )}
    </>
  )
}

function Setup({ run, options, url, onPosition }: Omit<Props, 'branch'> & { url: string }) {
  const params = locationParams()
  const [batch, setBatch] = useState(params.get('batch') || '1')
  const [platform, setPlatform] = useState(params.get('platform') || options.platforms[0])
  const [mode, setMode] = useState<keyof typeof modes>('policy')
  const [future, setFuture] = useState(false)
  const [policy, setPolicy] = useState('')
  const [mechanism, setMechanism] = useState(options.mechanisms[0])
  const [parcel, setParcel] = useState(params.get('parcel') || '')
  const [courier, setCourier] = useState('')
  const [count, setCount] = useState(1)
  const [until, setUntil] = useState(batch)
  const first = Number(batch)
  const end = count ? first + count - 1 : Number(until)
  const origin = run.settings.platform_policies?.[platform] || run.algorithm
  const candidates = [...options.methods.slice(1), ...options.extras].filter((m) =>
    run.algorithm !== 'mixed' || m.algorithm !== origin)
  const chosen = candidates.find((m) => (m.run_id || m.algorithm) === policy)
    ?? candidates.find((m) => m.supported && (!m.future_orders || future))
  const ready = Number.isInteger(first) && first >= 1 && first <= options.frames
    && (!options.methods[0].future_orders || future) && !options.reason
  const boundary = { platform, batch: first, allow_future: future }
  const choices = useQuery({
    queryKey: ['branch-couriers', url, boundary, String(viewQuery())],
    queryFn: () => post<Choice[]>(url + '/couriers?' + viewQuery(), boundary),
    enabled: mode === 'courier' && ready,
    retry: false,
    staleTime: Infinity,
  })
  const order = parcel ? choices.data?.find((c) => c.parcel_id === parcel) : choices.data?.[0]
  const valid = order?.vehicles.filter((v) => !v.reason) ?? []
  const selected = mode === 'mechanism' ? mechanism : mode === 'policy' ? chosen?.run_id || chosen?.algorithm
    : valid.find((v) => v.vehicle_id === courier)?.vehicle_id ?? valid[0]?.vehicle_id
  const focus = mode === 'courier' ? order?.parcel_id : params.get('parcel')
  useEffect(() => onPosition({ batch, platform, parcel: focus }), [onPosition, batch, platform, focus])
  const execute = useMutation({
    mutationFn: () => post<Branch>(url + '?' + viewQuery(), {
      ...boundary, end_batch: end, mode, parcel_id: focus, replacement: selected,
    }),
    onSuccess: openSaved,
  })
  if (options.reason) return <p className="notice">{t(options.reason)}</p>
  return (
    <form className="probe-setup" onSubmit={(event) => { event.preventDefault(); execute.mutate() }}>
      <fieldset className="panel probe-controls" disabled={execute.isPending}>
        <div className="probe-fields">
          <label>{t('Intervention batch')}
            <input type="number" required min={1} max={options.frames} value={batch}
              onChange={(e) => setBatch(e.target.value)} />
          </label>
          <label>{t('Target platform')}
            <select value={platform} disabled={mode === 'mechanism' || options.platforms.length === 1}
              onChange={(e) => setPlatform(e.target.value)}>
              {options.platforms.map((p) => <option key={p}>{p}</option>)}
            </select>
          </label>
        </div>
        <label>{t('Intervention')}
          <select value={mode} onChange={(e) => setMode(e.target.value as keyof typeof modes)}>
            {(Object.keys(modes) as (keyof typeof modes)[]).map((key) =>
              <option key={key} value={key} disabled={key === 'mechanism' && !options.mechanisms.length}>
                {t(modes[key])}
              </option>)}
          </select>
        </label>
        {mode === 'policy' && (
          <label>{t('Replacement policy')}
            <select value={selected ?? ''} required onChange={(e) => setPolicy(e.target.value)}>
              {!chosen && <option value="">{t('Unavailable')}</option>}
              {candidates.map((m) => (
                <option key={m.run_id || m.algorithm} value={m.run_id || m.algorithm}
                  disabled={!m.supported || (m.future_orders && !future)}>
                  {methodLabel(m)} · {m.run_id ? '#' + m.run_id.slice(0, 8) : t('Built-in defaults')}
                  {m.future_orders && ' · ' + t('Future orders')}
                  {!m.supported && ' · ' + t(m.reason || 'Unsupported')}
                </option>
              ))}
            </select>
          </label>
        )}
        {mode === 'mechanism' && (
          <label>{t('Replacement mechanism')}
            <select value={mechanism} onChange={(e) => setMechanism(e.target.value)}>
              {options.mechanisms.map((m) => <option key={m} value={m}>{paymentName(m)}</option>)}
            </select>
          </label>
        )}
        {mode === 'courier' && !!choices.data?.length && (
          <>
            <label>{t('Local assignment')}
              <select required value={order?.parcel_id ?? ''} onChange={(e) => setParcel(e.target.value)}>
                {!order && <option value="">{t('Choose a local assignment.')}</option>}
                {choices.data!.map((c) => <option key={c.parcel_id} value={c.parcel_id}>{c.label}</option>)}
              </select>
            </label>
            <label>{t('Replacement courier')}
              <select required value={selected ?? ''} disabled={!valid.length} onChange={(e) => setCourier(e.target.value)}>
                {!valid.length && <option value="">{t('No eligible alternative')}</option>}
                {valid.map((v) => <option key={v.vehicle_id}>{v.vehicle_id}</option>)}
              </select>
            </label>
          </>
        )}
        <label>{t('Length including the intervention')}
          <select value={count} onChange={(e) => { setUntil(String(end)); setCount(Number(e.target.value)) }}>
            {[1, 5, 10].map((n) => (
              <option key={n} value={n} disabled={first + n - 1 > options.frames}>
                {n} · B{first}–{first + n - 1}
              </option>
            ))}
            <option value={0}>{t('Choose end batch')}</option>
          </select>
        </label>
        {count === 0 && (
          <label>{t('End batch · inclusive')}
            <input type="number" required min={first} max={options.frames} value={until}
              onChange={(e) => setUntil(e.target.value)} />
          </label>
        )}
        <label className="probe-choice">
          <input type="checkbox" checked={future} onChange={(e) => setFuture(e.target.checked)} />
          {t('Allow access to future orders')}
        </label>
        {options.methods[0].future_orders && !future &&
          <p className="notice">{t('The reference needs access to future orders for verification.')}</p>}
        <Button disabled={!ready || !selected || end < first || end > options.frames ||
          (mode === 'policy' && !!chosen?.future_orders && !future)}>
          <GitFork /> {t('Run & save branch')}
        </Button>
        <ErrorNotice error={execute.error} />
      </fieldset>
      <section className="panel probe-pad">
          <h3>{mode === 'mechanism' ? paymentName(options.mechanism)
            : mode === 'courier' ? order?.original ?? t('Local courier') : platform + ' · ' + label(origin)}
          {' '}<ArrowRight size={15} />{' '}
          {mode === 'mechanism' ? paymentName(mechanism) : mode === 'policy' && chosen ? methodLabel(chosen)
            : selected ?? '—'}
        </h3>
        <p>{t('Change once at B{{batch}}, then resume the reference rules.', { batch })}</p>
        <p>{mode === 'policy' ? run.algorithm === 'mixed'
          ? t('Replace only the pool policy. Keep the matcher and cooperation mechanism fixed.')
          : t('Replace the policy and its local matcher on one platform. Keep the mechanism fixed.')
          : mode === 'mechanism' ? t('Change cooperation across all platforms. Keep every local policy fixed.')
          : t('Only a verified local insertion can replace the original courier. Other local proposals stay fixed.')}</p>
        {mode === 'policy' && chosen && <p>{t(chosen.history)}</p>}
        {mode === 'courier' && (
          <>
            {choices.isLoading && <Loading text={t('Checking local assignments…')} />}
            <ErrorNotice error={choices.error} />
            {choices.data && !choices.data.length && <p className="notice">{t('No local assignment at this batch.')}</p>}
            {choices.data?.length && !order ? <p className="notice">
              {t('The focused order has no local assignment here. Select another order.')}
            </p> : null}
            {order && (
              <>
                <div className="scroll">
                  <table className="grid-table">
                    <thead><tr><th>{order.label}</th><th>{t('Free capacity')}</th><th>{t('Stops')}</th>
                      <th>{t('Extra km')}</th><th>{t('Pickup ETA')}</th><th>{t('Availability')}</th></tr></thead>
                    <tbody>{order.vehicles.map((v) => (
                      <tr key={v.vehicle_id} data-reference={selected === v.vehicle_id}>
                        <td>{v.vehicle_id}</td><td>{v.remaining}</td><td>{v.stops}</td>
                        <td>{v.extra_km === null ? '—' : v.extra_km.toFixed(3)}</td>
                        <td>{v.eta_s === null ? '—' : clock(v.eta_s)}</td>
                        <td>{v.reason ? t(v.reason) :
                          <button className="probe-inspect" type="button" onClick={() => setCourier(v.vehicle_id)}>
                            {t('Feasible')}
                          </button>}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
        <div className="branch-note">
          {t('Each control batch is checked against the recorded events and ledger. Branch results stay outside paired statistics.')}
        </div>
      </section>
    </form>
  )
}

function Report({ data, url }: { data: Branch; url: string }) {
  const [index, select] = useState(data.timeline.length - 1)
  const { summary, timeline, verification } = data
  const first = timeline[0]
  const row = timeline[index]
  const end = timeline[timeline.length - 1]
  const query = viewQuery()
  query.set('branch', data.id)
  query.set('branchFrom', String(first.decision_time_s))
  query.set('branchUntil', String(end.end_s))
  query.set('batch', String(data.batch))
  query.set('stage', '4')
  query.set('compare', '1')
  if (data.parcel_id) query.set('parcel', data.parcel_id)
  const ledger = (record: Op, platform: string) => platform ? record.by_platform[platform] : record.delta
  const platforms = Object.keys(summary.by_platform)
  const change = (record: Comparison, platform: string) => platform ? record.by_platform[platform] : record.gap
  return (
    <>
      <section className="panel branch-result">
        <div className="probe-pad between wrap">
          <div>
            <h3>{t('Branch − reference')} · {span(data)} · OP {money(summary.gap, true)}</h3>
            <p>[{clock(first.decision_time_s)}, {clock(end.end_s)}) · {t('Affected orders')} {summary.affected.length}
              {' · '}{t('First difference')} {summary.first_difference ? 'B' + summary.first_difference : '—'}
              {' · '}{t('Unfinished at end')} {summary.reference.unfinished} → {summary.branch.unfinished}</p>
          </div>
          <div className="row wrap">
            <Button variant="outline" size="sm" asChild>
              <a href={'#' + runLink(data.run_id, 'simulation', query)}>{t('Check branch ledger')}</a>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <a href={url} download={'maps-branch-' + data.id + '.json'}><Download /> JSON</a>
            </Button>
          </div>
        </div>
        <div className="probe-verified">
          {t('Verified {{prefix}} prior batches and {{control}} unchanged control batches.', {
            prefix: verification.prefix_frames, control: verification.control_frames,
          })}
        </div>
        <div className="scroll">
          <table className="grid-table branch-money">
            <thead><tr><th>{t('Earning platform')}</th><th>{t('Original')} · B{first.batch}</th>
              <th>{t('Isolated step')} · B{first.batch}</th><th>Δ OP · B{first.batch}</th>
              <th>{t('Original')} · {span(data)}</th><th>{t('Short branch')} · {span(data)}</th>
              <th>Δ OP · {span(data)}</th></tr></thead>
            <tbody>{['', ...platforms].map((platform) => (
              <tr key={platform}>
                <td>{platform || (platforms.length === 1 ? t('Target total') : t('System'))}</td>
                {[first, summary].map((item, i) => (
                  <MoneyCells key={i} reference={ledger(item.reference, platform)}
                    branch={ledger(item.branch, platform)} gap={change(item, platform)} />
                ))}
              </tr>
            ))}</tbody>
          </table>
        </div>
        <Trajectory timeline={timeline} index={index} select={select} />
      </section>
      <section className="panel branch-result">
        <div className="probe-pad between wrap">
          <div>
            <h3>B{row.batch} · {clock(row.decision_time_s)} · Δ OP {money(row.gap, true)}</h3>
            <p>{index === 0 ? t('Intervention') : t('Reference rules resumed')} · {t('Affected orders')} {row.affected.length}
              {' · '}{t('Changed courier draws')} {row.draw_changes.length}</p>
          </div>
          <div className="row wrap">
            <select aria-label={t('Inspect branch batch')} value={index} onChange={(e) => select(Number(e.target.value))}>
              {timeline.map((r, i) => <option key={r.batch} value={i}>B{r.batch} · {money(r.gap, true)}</option>)}
            </select>
            <Button size="sm" variant="outline" onClick={() => openBatch(data.run_id, row.batch, data.parcel_id ?? undefined)}>
              {t('Open original batch')}
            </Button>
          </div>
        </div>
        <BatchEvidence data={data} row={row} prior={timeline[index - 1]} />
      </section>
    </>
  )
}

function MoneyCells({ reference, branch, gap }: { reference: number; branch: number; gap: number }) {
  return (
    <>
      <td title={String(reference)}>{money(reference)}</td>
      <td title={String(branch)}>{money(branch)}</td>
      <td title={String(gap)}><b>{money(gap, true)}</b></td>
    </>
  )
}

function Trajectory({ timeline, index, select }: { timeline: Step[]; index: number; select: (i: number) => void }) {
  let sum = 0
  const values = timeline.map((r) => (sum += r.gap))
  const limit = Math.max(...values.map(Math.abs)) || 1
  const x = (i: number) => ((i + 0.5) / timeline.length) * 100
  const y = (value: number) => 50 - (value / limit) * 44
  return (
    <div className="probe-pad">
      <h3>{t('Cumulative OP difference')} · B{timeline[index].batch} · {money(values[index], true)}</h3>
      <div className="branch-plot">
        <div><span>{money(limit, true)}</span><span>0</span><span>{money(-limit)}</span></div>
        <div>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path d="M0 50H100" stroke="#8698b0" vectorEffect="non-scaling-stroke" />
            <path d={'M' + x(index) + ' 0V100'} stroke="#173058" vectorEffect="non-scaling-stroke" />
            <polyline points={values.map((v, i) => x(i) + ',' + y(v)).join(' ')} stroke="#2359bc"
              strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none" />
          </svg>
          <span className="branch-point" style={{ left: x(index) + '%', top: y(values[index]) + '%' }} />
          <input type="range" min={0} max={timeline.length - 1} value={index} aria-label={t('Inspect branch batch')}
            aria-valuetext={'B' + timeline[index].batch + ' · ' + money(values[index], true)}
            onChange={(e) => select(Number(e.target.value))} />
        </div>
      </div>
      <div className="between branch-axis">
        <span>B{timeline[0].batch}</span>
        {timeline.length > 1 && <span>B{timeline[timeline.length - 1].batch}</span>}
      </div>
      <details>
        <summary>{t('Batch values')}</summary>
        <div className="scroll">
          <table className="grid-table branch-money">
            <thead><tr><th>{t('Batch')}</th><th>{t('Original')}</th><th>{t('Short branch')}</th>
              <th>Δ OP</th><th>{t('Cumulative OP difference')}</th><th>{t('Affected orders')}</th></tr></thead>
            <tbody>{timeline.map((r, i) => (
              <tr key={r.batch} data-reference={i === index}>
                <td><button className="probe-inspect" onClick={() => select(i)}>B{r.batch}</button></td>
                <MoneyCells reference={r.reference.delta} branch={r.branch.delta} gap={r.gap} />
                <td>{money(values[i], true)}</td><td>{r.affected.length}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

function BatchEvidence({ data, row, prior }: { data: Branch; row: Step; prior?: Step }) {
  const { reference, branch } = row
  const orders = new Set([
    ...row.affected, ...Object.keys(reference.decisions), ...Object.keys(branch.decisions),
    ...reference.assignments.map((a) => a.parcel_id), ...branch.assignments.map((a) => a.parcel_id),
    ...row.draw_changes.map((d) => d.parcel_id),
  ])
  function orderResult(side: Side, pid: string) {
    const assignment = side.assignments.find((a) => a.parcel_id === pid)
    return [side.decisions[pid], assignment?.vehicle_id, assignment?.payment != null ? money(assignment.payment) : '']
      .filter(Boolean).join(' · ') || '—'
  }
  function fleetResult(fleet: Fleet, vehicle: string) {
    const v = fleet[vehicle]
    return <>{v.remaining} · {v.route.length} <small>{v.route.join(' → ') || '—'}</small></>
  }
  return (
    <div className="branch-evidence">
      <div className="scroll">
        <table className="grid-table">
          <thead><tr><th>{t('Order')}</th><th>{t('Original')}</th><th>{t('Short branch')}</th></tr></thead>
          <tbody>{[...orders].map((pid) => {
            const draw = row.draw_changes.find((d) => d.parcel_id === pid)
            return (
              <tr key={pid} data-reference={pid === data.parcel_id}>
                <td title={pid}>{data.labels[pid]}{row.affected.includes(pid) && <small>{t('Affected')}</small>}</td>
                <td>{orderResult(reference, pid)}{row.states[pid] && <small>{status(row.states[pid].reference)}</small>}
                  {draw && <small>{t('Draw')} · {draw.reference || '—'}</small>}</td>
                <td>{orderResult(branch, pid)}{row.states[pid] && <small>{status(row.states[pid].branch)}</small>}
                  {draw && <small>{t('Draw')} · {draw.branch || '—'}</small>}</td>
              </tr>
            )
          })}</tbody>
        </table>
        {!orders.size && <p className="probe-pad">{t('No changed order or new assignment.')}</p>}
      </div>
      <div className="scroll">
        <table className="grid-table">
          <thead><tr><th>{t('Courier')}</th><th>{t('Original')}</th><th>{t('Short branch')}</th></tr></thead>
          <tbody>{Object.keys(reference.fleet).map((id) => (
            <tr key={id}>
              <td>{id}</td>
              <td>{fleetResult(prior?.reference.fleet ?? data.opening_fleet, id)}</td>
              <td>{fleetResult(prior?.branch.fleet ?? data.opening_fleet, id)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p>{t('Action · assigned courier · payment. Draws are shown when they change.')}</p>
      <p>{t('Before the decision · free capacity · stops · route nodes')}</p>
    </div>
  )
}

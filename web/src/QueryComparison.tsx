import { useEffect, useRef, useState } from 'react'
import { Database, X } from 'lucide-react'
import { api, methodKey, methodLabel, type Dict } from './api'
import { locale, t } from './i18n'
import { Button, ErrorNotice } from './ui'
import { viewQuery, locationParams, openBatch } from './study'
import { useQuery } from '@tanstack/react-query'
import type { Trajectory } from './simulationBatch'
import './queryComparison.css'

const questions = {
  first: 'First pool divergence',
  parcel: 'Parcel history',
  assignment: 'Commitment and receipts',
  window: 'Window OP',
  change: 'First change in assignment or feasibility',
  courier: 'Courier load and commitments',
  chain: 'Order to receipts',
  handoff: 'Same release, different service',
  platform_gap: 'Platform OP gap by order',
}
const modes = { scan: 'Sequential scan', index: 'Index lookup', reuse: 'Repeat lookup' }
type Query = Dict & { kind: keyof typeof questions; answer: Dict; matched: boolean; diagnostics: string[] }
type Comparison = { queries: Query[]; run_ids: string[]; parcel_id: string }
type Props = {
  ledgerWindow?: Dict
  baselines?: Record<string, string>
  close?: () => void
  courier?: string
  couriers: string[]
  pair: string
  go: (second: number, stage:number, pid?:string) => void
  data: Trajectory
  runId: string
  pause: () => void
  parcel?: string
  catalog?: Dict
  platforms: string[]
  clock: (seconds: number) => string
  status: (key?: string) => string
}

const amount = (n?: number) => (n == null ? '—' : n.toFixed(4))
const bytes = (n: number) => n.toLocaleString(locale())

function Answer({ query, props }: { query: Query; props: Props }) {
  const { answer, kind } = query
  const parcel = (pid: string) => props.catalog?.[pid]?.label ?? pid
  function method(id: string) {
    const m = props.data.methods.find(m => m.id === id)
    return m ? methodLabel(m) : id.slice(0,8)
  }
  const jump = (row: Dict, key = props.runId, stage = 4, pid = row.parcel_id ?? props.parcel) => {
    if (key === props.runId) props.go(row.decision_time_s, stage, pid)
    else openBatch(key, row.batch, pid, stage)
    props.close?.()
  }
  if (!answer) return null
  if (kind === 'first' || kind === 'change') {
    const r = kind === 'change' ? answer : answer.first
    const stage = r?.dimensions?.includes('assignment') ? 4 : 2
    return <p>
      {r && <button onClick={() => jump(r, props.runId, stage)}>{props.clock(r.decision_time_s)} · {parcel(r.parcel_id)} ↗</button>}
      {r?.dimensions?.map((s:string) => ' · ' + t(s))}
      {answer.reason && t(answer.reason)}
    </p>
  }
  if (kind === 'handoff') return answer.map((r:Dict) =>
    <div className="query-result" key={r.parcel_id + r.batch}>
      <button onClick={() => jump(r, props.runId, 3)}>B{r.batch} · {parcel(r.parcel_id)} ↗</button>
      {Object.entries<Dict>(r.runs).map(([key,v]) =>
        <button key={key} onClick={() => jump({...v, decision_time_s: props.data.timeline[v.batch-1]?.decision_time_s},key,4,r.parcel_id)}>
          {method(key)} · B{v.batch} · {v.serving ?? props.status(v.status)}
        </button>)}
    </div>)
  return props.data.methods.map((m) => {
    const result = answer[m.id]
    if (!result) return null
    if (kind === 'platform_gap') return <div key={m.id}>
      <b>{method(m.id)} − {method(result.baseline)} · Δ OP {amount(result.gap)}</b>
      {!result.same_group && ' · ' + t('Descriptive only')}
      {Object.entries<Dict>(result.platforms).map(([p,v]) => <div className="query-result" key={p}>
        <b>{p} · {amount(v.target)} − {amount(v.base)} = {amount(v.gap)}</b>
        <span>{t('Unattributed')} {amount(v.unattributed_gap)} · {t('Reconciliation gap')} {amount(v.residual)}</span>
        {v.orders.filter((o:Dict) => o.gap !== 0).map((o:Dict) =>
          <button key={o.parcel_id} onClick={() => jump(o.target[0] ?? o.base[0],o.target.length ? m.id : result.baseline,4,o.parcel_id)}>
            {parcel(o.parcel_id)} {amount(o.gap)} ↗
          </button>)}
      </div>)}
    </div>
    if (kind === 'window') return <div className="query-result" key={m.id}>
      <b>{method(m.id)}</b>
      {result.branch && <b>{t('Short branch')} · {result.branch.slice(0,8)}</b>}
      <span>OP {amount(result.profit)} · {result.entries.length} {t('Ledger entries')}</span>
      {result.platforms && <span>{Object.entries<number>(result.platforms).map(([p,n]) => p + ' ' + amount(n)).join(' · ')}
        {' · '}{t('Unattributed')} {amount(result.unattributed)}</span>}
    </div>
    return <div className="query-result" key={m.id}>
      <b>{method(m.id)} · {result.length}</b>
      {!result.length && <span>{t('No matching record')}</span>}
      {result.map((r: Dict) => {
        if (kind === 'courier') return <span key={r.batch}>B{r.batch} · {r.load}/{r.capacity}
          {r.assignments.map((a:Dict) => <button key={a.assignment_id} onClick={() => jump(a,m.id)}>
            {parcel(a.parcel_id)} · B{a.batch} ↗
          </button>)}</span>
        const detail = kind === 'parcel' ? (r.action ? t(r.action) : props.status(r.after?.status))
          : kind === 'chain' ? [...new Set<string>(r.events.map((e:Dict) => t(e.type)))].join(' · ') || t('Archive')
          : [r.origin_profit != null && t('Origin utility') + ' ' + amount(r.origin_profit),
             r.serving_profit != null && t('Serving utility') + ' ' + amount(r.serving_profit),
             r.payment != null && t('Payment') + ' ' + amount(r.payment),
             r.origin_receipt && t('Origin receipt'),r.serving_receipt && t('Serving receipt'),
             r.linked_by === 'parcel' && t('Linked by parcel in the archive')].filter(Boolean).join(' · ')
        return <button key={r.batch} onClick={() => jump(r,m.id,r.action ? 2 : 4)}>B{r.batch} · {detail} ↗</button>
      })}
    </div>
  })
}

function BlockReads({query, props}:{query: Query; props:Props}) {
  const max = Math.max(1, ...Object.keys(modes).map(k => query[k].bytes_read))
  return <div className="read-strip">
    {Object.entries(modes).map(([mode,name]) => {
      const stats = query[mode]
      return <div key={mode}>
        <span>{t(name)}</span>
        <div><i style={{width:(stats.bytes_read / max * 100) + '%'}} /></div>
        <span>{(stats.bytes_read / 1024).toFixed(1)} KiB</span>
      </div>
    })}
    <details>
      <summary>{t('Replay blocks read and skipped')} · {t('Index lookup')}</summary>
      {props.data.methods.map(m => {
        const blocks = query.index.blocks.filter((b:Dict) => b.run_id === m.id)
        const n = Math.ceil(m.frames / 10)
        if (!blocks.length) return null
        return <div key={m.id}>{methodLabel(m)} · {Array.from({length:n},(_,i) => {
          const source = blocks.filter((b:Dict) => b.block === i).map((b:Dict) => b.source).join(' + ')
          return <span key={i} className="read-block" data-used={!!source} title={source || t('Skipped')}>
            {i*10+1}–{Math.min(m.frames,i*10+10)}
          </span>
        })}</div>
      })}
    </details>
  </div>
}

function Result({ query, props }: { query: Query; props: Props }) {
  const [expanded, setExpanded] = useState(false)
  const empty =
    query.kind !== 'first' && Object.values(query.answer ?? {}).every((r) => !r || (Array.isArray(r) && !r.length))
  const checked = !empty && query.matched && !query.diagnostics.length
  return (
    <section>
      <h3>
        {t(questions[query.kind])}
        <span data-ok={checked}>
          {t(
            !query.matched
              ? 'Results differ'
              : empty
                ? 'No matching record'
                : checked
                  ? 'Results match'
                  : 'Match with diagnostics',
          )}
        </span>
      </h3>
      <Answer query={query} props={props} />
      {query.diagnostics.map((message) => {
        const [method, note] = message.split(': ')
        return (
          <p key={message} role="status">
            {note ? method + ' · ' + t(note) : t(message)}
          </p>
        )
      })}
      <BlockReads query={query} props={props} />
      <div className="query-table">
        <table>
          <thead>
            <tr>
              {[
                'Read path',
                'Replay blocks',
                'Partitions decoded',
                'Directory checks',
                'Parts inflated',
                'Read (B)',
                'Index read (B)',
                'Written (B)',
                'Build (ms)',
                'Server (ms)',
              ].map((key) => (
                <th key={key}>{t(key)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Object.entries(modes).map(([mode, name]) => {
              const stats = query[mode]
              return (
                <tr key={mode}>
                  <th scope="row">{t(name)}</th>
                  <td>{stats.blocks_read}</td>
                  <td>{stats.partitions_decoded}</td>
                  <td>{stats.directory_checks}</td><td>{stats.decoded_parts}</td>
                  <td>{bytes(stats.bytes_read)}</td>
                  <td>{bytes(stats.index_read_bytes)}</td>
                  <td>{bytes(stats.write_bytes)}</td>
                  <td>{stats.build_ms.toFixed(2)}</td>
                  <td>{stats.query_ms.toFixed(2)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary>{t('Inspect answers and measurements')}</summary>
        {expanded && <pre>{JSON.stringify(query, null, 2)}</pre>}
      </details>
    </section>
  )
}

function CompareDialog(props: Props & { close: () => void }) {
  const { data, parcel, catalog, runId, platforms, clock, close } = props
  const ref = useRef<HTMLDialogElement>(null)
  const [branch, setBranch] = useState(locationParams().get('branch') ?? '')
  const [kind, setKind] = useState(branch ? 'window' : parcel && !runId.startsWith('preset:') ? 'all' : 'first')
  const [courier, setCourier] = useState(props.courier ?? props.couriers[0] ?? '')
  const [baseline, setBaseline] = useState('')
  const [specific, setSpecific] = useState(false)
  const branches = useQuery({
    queryKey: ['branches', runId],
    queryFn: () => api<Dict[]>('/api/runs/' + runId + '/probes/branches'),
    enabled: kind === 'window' && !runId.startsWith('preset:'),
  })
  const branchOnly = kind === 'window' && !!branch
  const methods = data.methods.filter(m => m.id &&
    (branchOnly ? m.id === runId : !props.pair || props.pair.split(',').includes(m.id)))
  const ledger = props.ledgerWindow ?? {}
  const [platform, setPlatform] = useState(branch ? '' : ledger.platform ?? '')
  const end = Math.min(...methods.map((m) => m.analysis_end_s ?? Infinity))
  const moments = data.timeline.filter((m) => m.decision_time_s < end)
  const [left, setLeft] = useState<number>(() => locationParams().has('branchFrom')
    ? Number(locationParams().get('branchFrom')) : ledger.start_s ?? moments[0]?.decision_time_s)
  const [requestedRight, setRight] = useState<number>(() => locationParams().has('branchUntil')
    ? Number(locationParams().get('branchUntil')) : ledger.end_s ?? end)
  const right = Math.min(requestedRight, end)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>()
  const [result, setResult] = useState<Comparison>()
  const [elapsed, setElapsed] = useState<number>()
  const start = useRef(0)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useEffect(() => {
    if (!result) return
    const handle = requestAnimationFrame(() => setElapsed(performance.now() - start.current))
    return () => cancelAnimationFrame(handle)
  }, [result])
  const windowed = ['all','window','platform_gap'].includes(kind) && isFinite(end) && moments.length > 0
  const withGap = kind === 'all' || kind === 'platform_gap'
  const groupBaselines = withGap && !baseline ? props.baselines : undefined
  const queryParcel = kind === 'change' && !specific ? undefined : parcel
  async function compare() {
    const params = viewQuery()
    params.set(
      'pins',
      JSON.stringify(Object.fromEntries(data.methods.filter((m) => m.id).map((m) => [methodKey(m), m.id]))),
    )
    if (kind) params.set('kind', kind)
    if (props.pair && !branchOnly) params.set('pair', props.pair)
    if (queryParcel) params.set('parcel', queryParcel)
    if (courier && ['all','courier'].includes(kind)) params.set('courier', courier)
    if (baseline && withGap) params.set('baseline', baseline)
    if (groupBaselines) params.set('baselines', JSON.stringify(groupBaselines))
    if (branchOnly) params.set('branch', branch)
    if (windowed) {
      params.set('start_s', String(left))
      params.set('end_s', String(right))
      if (platform) params.set('platform', platform)
    }
    setResult(undefined)
    setElapsed(undefined)
    setError(undefined)
    setPending(true)
    start.current = performance.now()
    try {
      setResult(await api<Comparison>('/api/runs/' + runId + '/trajectory/compare?' + params))
    } catch (e) {
      setError(e)
    } finally {
      setPending(false)
    }
  }
  return (
    <dialog className="query-dialog" ref={ref} onCancel={close} aria-label={t('Compare reads')}>
      <header>
        <h2>{t('Compare reads')}</h2>
        <Button variant="ghost" size="icon" aria-label={t('Close')} onClick={close}>
          <X />
        </Button>
      </header>
      <p>
        {methods.map(methodLabel).join(' · ')}
        {parcel
          ? ' / ' + (catalog?.[parcel]?.label ?? parcel)
          : ' / ' + t('Select a parcel in the matrix to compare its history.')}
      </p>
      <fieldset disabled={pending} onChange={() => setResult(undefined)}>
        <label>
          {t('Evidence query')}
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {parcel && <option value="all">{t('All available queries')}</option>}
            {Object.entries(questions).map(([id, name]) => (
              <option key={id} value={id} disabled={(!parcel && ['parcel', 'assignment','chain'].includes(id)) || (id==='courier' && !courier)}>
                {t(name)}
              </option>
            ))}
          </select>
        </label>
        {parcel && kind === 'change' && <label>
          {t('Order')}
          <select value={specific ? 'one' : 'all'} onChange={e => setSpecific(e.target.value === 'one')}>
            <option value="all">{t('All orders')}</option>
            <option value="one">{catalog?.[parcel]?.label ?? parcel}</option>
          </select>
        </label>}
        {['all','courier'].includes(kind) && !!courier && <label>
          {t('Courier')}
          <select value={courier} onChange={e => setCourier(e.target.value)}>
            {props.couriers.map(id => <option key={id}>{id}</option>)}
          </select>
        </label>}
        {withGap && <label>
          {t('OP reference')}
          <select value={baseline} onChange={e => setBaseline(e.target.value)}>
            <option value="">{t('Within each group')}</option>
            {methods.filter(m => m.status === 'succeeded').map(m =>
              <option key={m.id} value={m.id}>{methodLabel(m)} · {m.id.slice(0,8)}</option>)}
          </select>
        </label>}
        {kind === 'window' && (branch || branches.data?.length) ? <label>
          {t('Ledger source')}
          <select value={branch} onChange={e => setBranch(e.target.value)}>
            <option value="">{t('Observed runs')}</option>
            {branches.data?.filter(b => b.status === 'succeeded').map(b =>
              <option key={b.id} value={b.id}>{t('Short branch')} · B{b.batch}–{b.end_batch} · {b.id.slice(0,8)}</option>)}
          </select>
        </label> : null}
        {windowed && (
          <>
            <label>
              {t('Platform')}
              <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
                <option value="">{t('All')}</option>
                {platforms.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            <label>
              {t('OP from (inclusive)')}
              <select value={left} onChange={(e) => setLeft(+e.target.value)}>
                {moments.map(({ decision_time_s: s }) => (
                  <option key={s} value={s} disabled={s >= right}>
                    {clock(s)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('OP until (exclusive)')}
              <select value={right} onChange={(e) => setRight(+e.target.value)}>
                {[...moments.slice(1).map((m) => m.decision_time_s), end].map((s) => (
                  <option key={s} value={s} disabled={s <= left}>
                    {clock(s)}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {windowed && !branchOnly && requestedRight > end && <span>{t('Query ends at the common deadline')} · {clock(end)}</span>}
        {windowed && left >= right && <span>{t('Choose a window within the common deadline.')}</span>}
        <Button size="sm" disabled={windowed && left >= right} onClick={compare}>
          {t(pending ? 'Comparing…' : 'Run comparison')}
        </Button>
      </fieldset>
      <p>
        {t(
          'Server time includes any index build. Repeat lookup uses the same process. Browser time covers the entire comparison.',
        )}
      </p>
      {branchOnly && <p>{t('Only the selected isolated branch is read. Its ledger is excluded from observed runs.')}</p>}
      <ErrorNotice error={error} />
      {result && (
        <>
          <p role="status">
            {t('Browser time')} · {elapsed?.toFixed(1) ?? '…'} ms
          </p>
          <Button size="sm" variant="outline" onClick={() => {
            const a = document.createElement('a')
            a.href = URL.createObjectURL(new Blob([JSON.stringify({result, browser_ms:elapsed,
              filters:{kind, parcel: queryParcel, courier, platform, baseline: withGap ? baseline : undefined,
                baselines: groupBaselines, branch: branchOnly ? branch : undefined,
                start_s: windowed ? left : undefined, end_s:windowed ? right : undefined}},null,2)],{type:'application/json'}))
            a.download = 'maps-reads-' + runId.slice(0,8) + '.json'
            a.click()
            URL.revokeObjectURL(a.href)
          }}>{t('Download query results')} · JSON</Button>
          {result.queries.map((q) => (
            <Result key={q.kind} query={q} props={props} />
          ))}
        </>
      )}
    </dialog>
  )
}

export default function QueryComparison(props: Props) {
  const [open, setOpen] = useState(() => !!locationParams().get('branch'))
  return (
    <div>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          props.pause()
          setOpen(true)
        }}
      >
        <Database /> {t('Compare reads')}
      </Button>
      {open && <CompareDialog {...props} close={() => setOpen(false)} />}
    </div>
  )
}

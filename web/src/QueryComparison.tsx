import { useEffect, useRef, useState } from 'react'
import { Database, X } from 'lucide-react'
import { api, methodKey, methodLabel, type Dict } from './api'
import { locale, t } from './i18n'
import { Button, ErrorNotice } from './ui'
import { viewQuery } from './study'
import type { Trajectory } from './simulationBatch'
import './queryComparison.css'

const questions = {
  first: 'First pool divergence',
  parcel: 'Parcel history',
  assignment: 'Commitment and receipts',
  window: 'Window OP',
}
const modes = { scan: 'Sequential scan', index: 'Index lookup', reuse: 'Repeat lookup' }
type Query = Dict & { kind: keyof typeof questions; answer: Dict; matched: boolean; diagnostics: string[] }
type Comparison = { queries: Query[]; run_ids: string[]; parcel_id: string }
type Props = {
  ledgerWindow?: Dict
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
  if (kind === 'first')
    return answer.first ? (
      <p>
        {props.clock(answer.first.decision_time_s)} ·{' '}
        {props.catalog?.[answer.first.parcel_id]?.label ?? answer.first.parcel_id}
      </p>
    ) : (
      <p>{t(answer.reason)}</p>
    )
  return props.data.methods.map((m) => {
    const result = answer[m.id]
    if (!result) return null
    return (
      <div className="query-result" key={m.id}>
        <b>{methodLabel(m)}</b>
        {kind === 'window' ? (
          <span>
            OP {amount(result.profit)} ·{' '}
            {Object.entries<number>(result.platforms)
              .map(([p, n]) => p + ' ' + amount(n))
              .join(' · ')}
            {' · '}
            {t('Unattributed')} {amount(result.unattributed)}
          </span>
        ) : result.length ? (
          result.map((r: Dict) => (
            <span key={r.batch}>
              B{r.batch}{' '}
              {kind === 'parcel' ? (
                r.action ? (
                  t(r.action)
                ) : (
                  props.status(r.after?.status)
                )
              ) : (
                <>
                  {r.origin_profit != null && (
                    <>
                      {t('Origin utility')} {amount(r.origin_profit)}{' '}
                    </>
                  )}
                  {r.serving_profit != null && (
                    <>
                      {t('Serving utility')} {amount(r.serving_profit)}{' '}
                    </>
                  )}
                  {r.payment != null && (
                    <>
                      {t('Payment')} {amount(r.payment)}{' '}
                    </>
                  )}
                  {r.origin_receipt && t('Origin receipt')} {r.serving_receipt && t('Serving receipt')}{' '}
                  {r.linked_by === 'parcel' && t('Linked by parcel in the archive')}
                </>
              )}
            </span>
          ))
        ) : (
          <span>{t('No matching record')}</span>
        )}
      </div>
    )
  })
}

function Result({ query, props }: { query: Query; props: Props }) {
  const [expanded, setExpanded] = useState(false)
  const empty =
    query.kind !== 'first' && Object.values(query.answer).every((r) => !r || (Array.isArray(r) && !r.length))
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
      <div className="query-table">
        <table>
          <thead>
            <tr>
              {[
                'Read path',
                'Replay blocks',
                'Partitions decoded',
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
  const [kind, setKind] = useState(parcel && !runId.startsWith('preset:') ? '' : 'first')
  const ledger = props.ledgerWindow ?? {}
  const [platform, setPlatform] = useState(ledger.platform ?? '')
  const end = Math.min(...data.methods.map((m) => m.analysis_end_s ?? Infinity))
  const moments = data.timeline.filter((m) => m.decision_time_s < end)
  const [left, setLeft] = useState<number>(ledger.start_s ?? moments[0]?.decision_time_s)
  const [right, setRight] = useState<number>(Math.min(ledger.end_s ?? end, end))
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
  const windowed = (!kind || kind === 'window') && isFinite(end) && moments.length > 0
  async function compare() {
    const params = viewQuery()
    params.set(
      'pins',
      JSON.stringify(Object.fromEntries(data.methods.filter((m) => m.id).map((m) => [methodKey(m), m.id]))),
    )
    if (kind) params.set('kind', kind)
    if (parcel) params.set('parcel', parcel)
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
        {data.methods
          .filter((m) => m.id)
          .map(methodLabel)
          .join(' · ')}
        {parcel
          ? ' / ' + (catalog?.[parcel]?.label ?? parcel)
          : ' / ' + t('Select a parcel in the matrix to compare its history.')}
      </p>
      <fieldset disabled={pending} onChange={() => setResult(undefined)}>
        <label>
          {t('Evidence query')}
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            {parcel && <option value="">{t('All four queries')}</option>}
            {Object.entries(questions).map(([id, name]) => (
              <option key={id} value={id} disabled={!parcel && ['parcel', 'assignment'].includes(id)}>
                {t(name)}
              </option>
            ))}
          </select>
        </label>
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
        {windowed && ledger.end_s > end && <span>{t('Query ends at the common deadline')} · {clock(end)}</span>}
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
      <ErrorNotice error={error} />
      {result && (
        <>
          <p role="status">
            {t('Browser time')} · {elapsed?.toFixed(1) ?? '…'} ms
          </p>
          {result.queries.map((q) => (
            <Result key={q.kind} query={q} props={props} />
          ))}
        </>
      )}
    </dialog>
  )
}

export default function QueryComparison(props: Props) {
  const [open, setOpen] = useState(false)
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

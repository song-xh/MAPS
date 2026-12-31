import { t } from './i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Check, Database, RefreshCw, Upload, X } from 'lucide-react'
import { api, post, type Dict } from './api'
import { Button, ErrorNotice } from './ui'
import { NetworkImport } from './NetworkImport'
import { OrderNetwork } from './OrderNetwork'
import {
  DuplicateRules,
  FieldMapping,
  GroupSettings,
  ReadSettings,
  TimeRules,
  groupLabel,
  quantity,
} from './OrderMapping'
import { Adaptation, Templates, attributePolicy, groupLabels } from './OrderPolicies'
import './order-import.css'

export async function runImport(endpoint: string, input: Dict, signal: AbortSignal, track: (v: Dict) => void) {
  const { job } = await post('/api/imports/' + endpoint + '?background=true', input)
  const url = '/api/imports/' + job + '/progress'
  const stop = () => void api(url, { method: 'DELETE', keepalive: true }).catch(console.error)
  if (signal.aborted) {
    stop()
    return
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    while (!signal.aborted) {
      const result = await api(url, { signal })
      if (result.status === 'completed') return result.result
      if (result.status !== 'running') throw new Error(result.error || t('Import cancelled'))
      track(result)
      await new Promise((resolve) => setTimeout(resolve, 350))
    }
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

export function DailyCounts({ days, acceptedLabel }: { days: Dict[]; acceptedLabel?: string }) {
  const [filter, set] = useState('')
  const valid = days[0]?.valid_rows != null
  const raw = days[0]?.raw_rows != null
  const rows = days.filter((d) => d.date.includes(filter))
  const max = Math.max(...days.map((d) => d.raw_rows ?? d.valid_rows), 1)
  if (!days.length) return null
  return (
    <section className="day-counts">
      <div className="between">
        <h3>{days[0].date === 'undated' ? t('Time of day only') : quantity(days.length, 'source day')}</h3>
        {days.length > 8 && (
          <input
            type="search"
            aria-label={t('Filter days')}
            placeholder={t('Filter by date')}
            value={filter}
            onChange={(e) => set(e.target.value)}
          />
        )}
      </div>
      <div className="scroll">
        <table className="grid-table">
          <thead>
            <tr>
              <th>{t('Date / source')}</th>
              {raw && <th>{t('Source rows')}</th>}
              {valid && (
                <>
                  <th>{acceptedLabel ?? t('Accepted')}</th>
                  <th>{t('Pickups')}</th>
                  <th>{t('Dropoffs')}</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((day) => (
              <tr key={day.date}>
                <th scope="row">{day.date === 'undated' ? t('undated') : day.date}</th>
                {raw && (
                  <td>
                    <div className="day-volume">
                      <span style={{ width: (100 * day.raw_rows) / max + '%' }} />
                      {day.raw_rows.toLocaleString()}
                    </div>
                  </td>
                )}
                {valid &&
                  [day.valid_rows, day.pickup, day.dropoff].map((v, i) => (
                    <td key={i}>{v?.toLocaleString() ?? '—'}</td>
                  ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p>{t('No dates match this filter.')}</p>}
      </div>
    </section>
  )
}

type Props = {
  networks: Dict[]
  networkId: string
  close: () => void
  done: (data: Dict) => void
  report: (data: Dict) => ReactNode
}

const steps = ['Sources', 'Inspect', 'Field mapping', 'Adaptation', 'Network', 'Review & save']
const nextLabel = [
  'Inspect sources',
  'Map fields',
  'Set adaptation',
  'Choose network',
  'Validate & preview',
  'Confirm import',
]

function SourceStats({ data }: { data: Dict }) {
  return (
    <div className="oi-summary">
      {[
        [data.files, 'Files'],
        [data.groups.length, 'Layouts'],
        [data.raw_rows, 'Rows'],
        [data.days.length, 'Source days'],
      ].map(([value, label]) => (
        <div key={label}>
          <b>{value.toLocaleString()}</b>
          <small>{t(value === 1 ? label.slice(0, -1) : label)}</small>
        </div>
      ))}
    </div>
  )
}

function GroupStats({ group: g }: { group: Dict }) {
  const s = g.stats
  const owners = Object.entries<number>(s.platforms ?? {})
  return (
    <>
      <div className="oi-summary">
        {[
          [g.raw_rows, 'Source rows'],
          [g.invalid_rows, 'Invalid rows'],
          [s.distinct_ids, 'Distinct IDs'],
          [s.missing_ids, 'Missing IDs'],
        ].map(([v, label]) => (
          <div key={label}>
            <b>{v?.toLocaleString() ?? '—'}</b>
            <small>{t(v === 1 ? label.slice(0, -1) : label)}</small>
          </div>
        ))}
      </div>
      <div className="oi-block">
        <div className="between">
          <b>
            {t('Source platforms ·')} {owners.length}
          </b>
          <small>
            {quantity(s.missing_platforms ?? 0, 'row')} {t('without a platform')}
          </small>
        </div>
        {owners.length ? (
          <div className="row wrap oi-owners">
            {owners.map(([name, n]) => (
              <span className="tag" key={name}>
                {name} · {n.toLocaleString()}
              </span>
            ))}
          </div>
        ) : (
          <p>
            {t(
              'No source platform detected. You can map a column or split daily orders between platforms when creating an experiment.',
            )}
          </p>
        )}
      </div>
      {g.mapping.arrival_time ? (
        <>
          <div className="between">
            <b>
              {t('Arrivals ·')} {g.timezone}
            </b>
            <small>{[s.min_time, s.max_time].filter((v) => v != null).join(' – ')}</small>
          </div>
          <DailyCounts days={g.days} />
        </>
      ) : (
        <p className="oi-notice">
          {t('Choose an arrival column in Field mapping to calculate daily counts.')}
        </p>
      )}
      {(!!s.invalid_end_times || !!s.reversed_timestamps) && (
        <small>
          {quantity(s.invalid_end_times, 'invalid end time')} · {quantity(s.reversed_timestamps, 'end time')}{' '}
          {t('before arrival')}
        </small>
      )}
      {!!g.errors.length && (
        <details>
          <summary>{t('Invalid row examples')}</summary>
          <pre>{g.errors.join('\n')}</pre>
        </details>
      )}
      {g.warnings?.map((w: string) => (
        <p className="oi-notice" key={t(w)}>
          {t(w)}
        </p>
      ))}
    </>
  )
}

function mappingIssue(groups: Dict[]) {
  for (const g of groups) {
    const m = g.mapping
    const missing = !m.arrival_time
      ? t('Map arrival time.')
      : !m.road_node_id && !(m.longitude && m.latitude)
        ? t('Map a road node or both origin coordinates.')
        : Boolean(m.destination_lon) !== Boolean(m.destination_lat)
          ? t('Map both destination coordinates or neither.')
          : ''
    if (missing) return groupLabel(g) + ' · ' + missing
  }
  return ''
}

export function OrderImport({ networks, networkId, close, done, report }: Props) {
  const [step, go] = useState(0)
  const [local, setLocal] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [read, setRead] = useState<Dict>({ format: 'auto' })
  const [options, setOptions] = useState<Dict>({
    name: '',
    source: '',
    description: '',
    url: '',
    network: networkId,
    networkExplicit: !!networkId,
    crs: 'EPSG:4326',
    max_distance_m: 1000,
    invalid_rows: 'filter',
    unmatched: 'filter',
  })
  const [inspection, inspect] = useState<Dict>()
  const [preview, show] = useState<Dict>()
  const [edits, setEdits] = useState<Record<string, Dict>>({})
  const [active, focus] = useState('')
  const [dirty, mark] = useState(false)
  const [adding, setAdding] = useState(false)
  const [progress, track] = useState<Dict>()
  const [error, fail] = useState<unknown>()
  const [saving, save] = useState(false)
  const [retry, refresh] = useState(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const paths = useRef<string[]>([])
  const draft = useRef('')
  const task = useRef<AbortController | undefined>(undefined)
  const delay = useRef<number | undefined>(undefined)
  const patch = (values: Dict) => {
    fail(undefined)
    setOptions((old) => ({ ...old, ...values }))
  }
  const groups: Dict[] = (inspection?.groups ?? []).map((g: Dict) => {
    const edit = edits[g.id]
    return { ...g, enabled: edit?.enabled ?? g.enabled, mapping: { ...g.mapping, ...edit?.mapping } }
  })
  const selected = groups.filter((g) => g.enabled)
  const visible = step === 1 ? groups : selected
  const group = visible.find((g) => g.id === active) ?? visible[0]
  const edit = edits[group?.id] ?? {}
  const policy = attributePolicy(selected, options).selected
  const mappings: Dict[] = groups.map((g) => {
    const { pickup_value, dropoff_value, ...change } = edits[g.id] ?? {}
    return {
      id: g.id,
      ...change,
      enabled: g.enabled,
      deduplication: change?.deduplication ?? g.recommended?.deduplication,
    }
  })
  function change(values: Dict, id = group.id) {
    setEdits((previous) => ({ ...previous, [id]: { ...previous[id], ...values } }))
    if (
      Object.keys(values).some(
        (k) => !['deduplication', 'dedup_fields', 'pickup_value', 'dropoff_value'].includes(k),
      )
    )
      mark(true)
    fail(undefined)
  }
  const discard = async () => {
    if (draft.current) await api('/api/imports/' + draft.current, { method: 'DELETE', keepalive: true })
    draft.current = ''
  }
  function cancel() {
    window.clearTimeout(delay.current)
    task.current?.abort()
    task.current = undefined
    track(undefined)
  }
  useEffect(() => {
    const leave = () => {
      cancel()
      void discard().catch(console.error)
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [])
  async function process(kind: 'inspect' | 'validate', next?: number) {
    cancel()
    const controller = new AbortController()
    task.current = controller
    const signal = controller.signal
    fail(undefined)
    track({ stage: kind === 'validate' ? 'Validating orders' : 'Inspecting sources' })
    try {
      if (!paths.current.length && files.length) {
        const body = new FormData()
        files.forEach((f) => body.append('files', f))
        const uploaded = await api<string[]>('/api/uploads', { method: 'POST', body, signal })
        if (signal.aborted) return
        paths.current = uploaded
      }
      const source = {
        ...read,
        paths: files.length
          ? paths.current
          : local
              .split('\n')
              .map((s) => s.trim())
              .filter(Boolean),
      }
      if (kind === 'inspect') {
        const result = await runImport('inspect', { ...source, groups: step === 0 ? [] : mappings }, signal, track)
        if (!result || signal.aborted) return
        // Keep automatic suggestions separate from the edits used to compute fresh counts.
        const refreshed = result.groups.map((g: Dict) => {
          const first = inspection?.groups.find((p: Dict) => p.id === g.id)
          return first &&
            first.header === g.header &&
            first.columns.length === g.columns.length &&
            first.columns.every((c: string, i: number) => c === g.columns[i])
            ? { ...g, mapping: first.mapping, fields: first.fields }
            : g
        })
        inspect({ ...result, groups: refreshed })
        mark(false)
        if (next === 3 || next === 4) {
          const reason = mappingIssue(result.groups.filter((g: Dict) => g.enabled))
          if (reason) throw new Error(reason)
        }
      } else {
        const {
          name,
          source: origin,
          url,
          description,
          network,
          crs,
          max_distance_m,
          invalid_rows,
          unmatched,
        } = options
        const zones = new Set(selected.map((g) => g.timezone))
        const result = await runImport(
          'datasets/preview',
          {
            ...source,
            name,
            source: origin,
            url,
            description,
            network,
            crs,
            max_distance_m,
            invalid_rows,
            unmatched,
            ...policy,
            schema: 'mapped-parcel-v2',
            timezone: zones.size === 1 ? selected[0].timezone : undefined,
            groups: mappings.map((m, i) => ({
              ...m,
              mapping: groups[i].mapping,
              ...groupLabels(groups[i], edits[m.id] ?? {}, policy.adaptation.parcel_type),
            })),
          },
          signal,
          track,
        )
        if (!result || signal.aborted) return
        draft.current = result.registered ? '' : result.id
        show(result)
      }
      if (next !== undefined) go(next)
    } catch (exc) {
      if (!signal.aborted) fail(exc)
    } finally {
      if (!signal.aborted) {
        track(undefined)
        task.current = undefined
      }
    }
  }
  useEffect(() => {
    inspect(undefined)
    setEdits({})
    focus('')
    mark(false)
    fail(undefined)
    if (!local.trim() && !files.length) return
    track({ stage: 'Inspecting sources' })
    delay.current = window.setTimeout(() => void process('inspect'), 450)
    return cancel
  }, [local, files, read, retry])
  const issue =
    step === 1 && !selected.length
      ? t('Include at least one source group.')
      : step === 2
        ? mappingIssue(selected)
        : step === 3
          ? mappings.some(
              (m, i) =>
                m.enabled &&
                m.deduplication === 'custom' &&
                (!m.dedup_fields?.length || m.dedup_fields.some((f: string) => !groups[i].mapping[f])),
            )
            ? t('Choose fields for custom deduplication in each included group.')
            : mappings.some(
                  (m, i) => m.enabled && m.deduplication === 'order_id' && !groups[i].mapping.order_id,
                )
              ? t('Map the order ID or choose a different duplicate rule.')
              : Object.entries(policy.adaptation).some(
                    ([key, rule]) => rule === 'source' && selected.some((g) => !g.mapping[key]),
                  )
                ? t('Map source-only attributes for every group or choose a generation rule.')
                : ''
          : step === 4 && !networks.some((n) => n.available && n.id === options.network)
            ? t('Select a road network to validate all orders.')
            : ''
  async function advance() {
    if (progress || saving || issue) return
    fail(undefined)
    if (step === 4) return process('validate', 5)
    if (step === 5) {
      save(true)
      try {
        const saved = await post('/api/imports/' + preview!.id + '/confirm')
        draft.current = ''
        await done(saved)
      } catch (e) {
        fail(e)
      } finally {
        save(false)
      }
    } else if (dirty && (step === 1 || step === 2 || step === 3)) await process('inspect', step + 1)
    else go(step + 1)
  }
  async function back(index: number) {
    fail(undefined)
    try {
      if (step === 5) {
        await discard()
        show(undefined)
      }
      go(index)
    } catch (e) {
      fail(e)
    }
  }
  if (adding)
    return (
      <NetworkImport
        close={() => setAdding(false)}
        done={(n) => {
          patch({ network: n.id, networkExplicit: true })
          setAdding(false)
        }}
        report={report}
      />
    )
  const busy = !!progress || saving
  return (
    <div className="scrim oi-scrim">
      <section
        className="panel dialog import-dialog orders-dialog oi-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('Import dataset')}
      >
        <header>
          <div className="between">
            <div className="row">
              <span className="asset-icon">
                <Database size={18} />
              </span>
              <div>
                <h2>{t('Import order dataset')}</h2>
                <small>
                  {options.name || t('Local workspace')} {t('· Step')} {step + 1} {t('of 6')}
                </small>
              </div>
            </div>
            <Button variant="ghost" size="icon" aria-label={t('Close')} disabled={saving} onClick={close}>
              <X />
            </Button>
          </div>
          <nav aria-label={t('Import steps')} className="oi-steps">
            {steps.map((title, i) => (
              <button
                type="button"
                key={title}
                aria-current={step === i ? 'step' : undefined}
                disabled={i >= step || busy}
                onClick={() => void back(i)}
              >
                <span>{i < step ? <Check size={14} /> : i + 1}</span>
                {t(title)}
              </button>
            ))}
          </nav>
        </header>
        <form
          id="import-orders"
          className="import-body"
          key={step}
          inert={busy && step !== 0}
          onSubmit={(e) => {
            e.preventDefault()
            void advance()
          }}
        >
          {step === 0 && (
            <>
              <div className="between">
                <div>
                  <h3>{t('Choose order files')}</h3>
                  <p>
                    {t(
                      'CSV, TSV, TXT, gzip, Parquet or Excel. Files with the same layout are grouped automatically.',
                    )}
                  </p>
                </div>
                <select
                  className="oi-inline"
                  aria-label={t('File format')}
                  value={read.format}
                  onChange={(e) => setRead({ ...read, format: e.target.value })}
                >
                  <option value="auto">{t('Auto detect format')}</option>
                  {['csv', 'tsv', 'txt', 'parquet', 'xlsx', 'xls'].map((v) => (
                    <option value={v} key={v}>
                      {v.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
              <div className="oi-source">
                <label className="file-drop">
                  <Upload size={22} />
                  <b>
                    {files.length ? quantity(files.length, 'file') + t(' selected') : t('Choose local files')}
                  </b>
                  <small>{files[0]?.name || t('Upload a copy to this workspace')}</small>
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    onChange={(e) => {
                      paths.current = []
                      setFiles(Array.from(e.target.files ?? []))
                      setLocal('')
                    }}
                  />
                </label>
                <label>
                  {t('Local directory or file paths · one per line')}
                  <textarea
                    rows={3}
                    aria-label={t('Local directory or file paths')}
                    placeholder={t('Paste paths to inspect files in place')}
                    value={local}
                    onChange={(e) => {
                      if (fileInput.current) fileInput.current.value = ''
                      paths.current = []
                      setLocal(e.target.value)
                      setFiles([])
                    }}
                  />
                </label>
              </div>
              <details>
                <summary>{t('Reading options')}</summary>
                <ReadSettings edit={read} patch={(v) => setRead({ ...read, ...v })} />
              </details>
              {inspection && (
                <>
                  <SourceStats data={inspection} />
                  <DailyCounts days={inspection.days} />
                </>
              )}
              <div className="form-grid">
                <label>
                  {t('Asset name')}
                  <input
                    placeholder={t('Defaults to the first filename')}
                    value={options.name}
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                </label>
                <label>
                  {t('Source')}
                  <input
                    placeholder={t('Provider or collection')}
                    value={options.source}
                    onChange={(e) => patch({ source: e.target.value })}
                  />
                </label>
              </div>
              <details>
                <summary>{t('Description & URL')}</summary>
                <label>
                  {t('Description')}
                  <textarea
                    rows={2}
                    value={options.description}
                    onChange={(e) => patch({ description: e.target.value })}
                  />
                </label>
                <label>
                  {t('Source URL')}
                  <input type="url" value={options.url} onChange={(e) => patch({ url: e.target.value })} />
                </label>
              </details>
            </>
          )}
          {step >= 1 && step <= 3 && group && (
            <>
              <div className="oi-tabs">
                {visible.map((g, i) => (
                  <div key={g.id} className={group.id === g.id ? 'oi-active' : ''}>
                    {step === 1 && (
                      <input
                        type="checkbox"
                        aria-label={t('Include group ') + (i + 1)}
                        checked={g.enabled}
                        onChange={(e) => change({ enabled: e.target.checked }, g.id)}
                      />
                    )}
                    <button
                      type="button"
                      aria-pressed={g.id === group.id}
                      title={groupLabel(g)}
                      onClick={() => focus(g.id)}
                    >
                      <small>
                        {t('Group')} {groups.indexOf(g) + 1} · {quantity(g.raw_rows, 'row')}
                      </small>
                      <b>{groupLabel(g)}</b>
                    </button>
                  </div>
                ))}
              </div>
              {step !== 1 && (
                <Templates
                  key={group.id}
                  group={group}
                  edit={edit}
                  settings={{ ...policy, crs: options.crs }}
                  apply={(values, opts) => {
                    change(values)
                    patch(opts)
                  }}
                />
              )}
              {step === 1 && (
                <>
                  <GroupSettings {...{ group, edit, patch: change }} />
                  {group.enabled ? (
                    <GroupStats key={group.id} group={group} />
                  ) : (
                    <p className="oi-notice">
                      {t('This group is excluded. Select it to include its orders.')}
                    </p>
                  )}
                </>
              )}
              {step === 2 && (
                <>
                  <TimeRules {...{ group, edit, patch: change }} />
                  {!dirty && group.days.length > 0 && (
                    <details>
                      <summary>
                        {t('Mapped arrivals ·')} {quantity(group.days.length, 'source day')} ·{' '}
                        {quantity(group.invalid_rows, 'invalid row')}
                      </summary>
                      <DailyCounts key={group.id} days={group.days} />
                    </details>
                  )}
                  <FieldMapping {...{ group, edit, patch: change }} />
                </>
              )}
              {step === 3 && (
                <>
                  <DuplicateRules {...{ group, edit, patch: change }} />
                  <Adaptation
                    groups={selected}
                    options={options}
                    patch={patch}
                    group={group}
                    edit={edit}
                    change={change}
                  />
                </>
              )}
              {dirty && (
                <small className="oi-notice">
                  {t(
                    'Settings changed. Reinspect to update counts now, or continue to check them automatically.',
                  )}
                </small>
              )}
            </>
          )}
          {step === 4 && (
            <OrderNetwork
              networks={networks}
              groups={selected}
              options={options}
              patch={patch}
              add={() => setAdding(true)}
            />
          )}
          {step === 5 && preview && (
            <>
              <div className="between">
                <div>
                  <h3>
                    {preview.name} · v{preview.version}
                    {preview.reused ? t(' · Reused') : ''}
                  </h3>
                  <small>
                    {quantity(selected.length, 'source group')} ·{' '}
                    {networks.find((n) => n.id === preview.network)?.name} · {preview.crs}
                  </small>
                </div>
                <span className="tag good">
                  <Check size={14} /> {t('Validation complete')}
                </span>
              </div>
              {report(preview)}
            </>
          )}
        </form>
        <footer>
          {progress && (
            <div className="import-progress" role="status">
              <div className="between">
                <b>
                  {t(progress.stage)} {progress.total ? progress.current + ' / ' + progress.total : ''}
                </b>
                <small>{progress.file}</small>
              </div>
              <progress max={progress.total || 1} value={progress.total ? progress.current : undefined} />
            </div>
          )}
          <ErrorNotice error={error} />
          <div className="between">
            <div className="row wrap">
              <Button
                variant="outline"
                disabled={busy}
                onClick={step === 0 ? close : () => void back(step - 1)}
              >
                {step === 0 ? (
                  t('Cancel')
                ) : (
                  <>
                    <ArrowLeft />
                    {t('Back')}
                  </>
                )}
              </Button>
              {!!progress && (
                <Button variant="destructive" onClick={cancel}>
                  {t('Cancel task')}
                </Button>
              )}
              {step === 0 && !busy && !inspection && (local.trim() || files.length > 0) && (
                <Button variant="outline" onClick={() => refresh(retry + 1)}>
                  {t('Retry inspection')}
                </Button>
              )}
              {step > 0 && step < 4 && (
                <Button
                  variant="ghost"
                  disabled={busy || !selected.length}
                  onClick={() => void process('inspect')}
                >
                  <RefreshCw />
                  {t('Reinspect')}
                </Button>
              )}
            </div>
            {issue && <small className="field-error">{issue}</small>}
            <Button type="submit" form="import-orders" disabled={busy || !inspection || !!issue}>
              {saving ? t('Saving…') : t(nextLabel[step])}
              {step === 5 ? <Check /> : <ArrowRight />}
            </Button>
          </div>
        </footer>
      </section>
    </div>
  )
}

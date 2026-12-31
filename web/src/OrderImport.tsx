import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Check, Upload, X } from 'lucide-react'
import { api, post, type Dict } from './api'
import { Button, ErrorNotice } from './ui'

const fields = {
  arrival_time: 'Arrival time',
  longitude: 'Longitude',
  latitude: 'Latitude',
  order_id: 'Order ID',
  platform_id: 'Source platform',
  end_time: 'End time',
  destination_lon: 'Destination longitude',
  destination_lat: 'Destination latitude',
  parcel_type: 'Parcel type',
  fare_amount: 'Fare',
  capacity_units: 'Capacity demand',
}
const required = ['arrival_time', 'longitude', 'latitude']
const attributes = ['parcel_type', 'fare_amount', 'capacity_units'] as const

export function DailyCounts({ days }: { days: Dict[] }) {
  const [filter, set] = useState('')
  const valid = days[0]?.valid_rows != null
  const rows = days.filter((d) => d.date.includes(filter))
  const max = Math.max(...days.map((d) => d.raw_rows), 1)
  if (!days.length) return null
  return (
    <section className="day-counts">
      <div className="between">
        <h3>
          {days[0].date === 'undated' ? 'Time of day only' : days.length.toLocaleString() + ' source days'}
        </h3>
        {days.length > 8 && (
          <input
            type="search"
            aria-label="Filter days"
            placeholder="Filter by date"
            value={filter}
            onChange={(e) => set(e.target.value)}
          />
        )}
      </div>
      <div className="scroll">
        <table className="grid-table">
          <thead>
            <tr>
              <th>Date / source</th>
              <th>Source rows</th>
              {valid && (
                <>
                  <th>Accepted</th>
                  <th>Pickups</th>
                  <th>Dropoffs</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((day) => (
              <tr key={day.date}>
                <th scope="row">{day.date}</th>
                <td>
                  <div className="day-volume">
                    <span style={{ width: (100 * day.raw_rows) / max + '%' }} />
                    {day.raw_rows.toLocaleString()}
                  </div>
                </td>
                {valid &&
                  [day.valid_rows, day.pickup, day.dropoff].map((v, i) => (
                    <td key={i}>{v?.toLocaleString() ?? '—'}</td>
                  ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <p>No dates match this filter.</p>}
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

export function OrderImport({ networks, networkId, close, done, report }: Props) {
  const [options, set] = useState<Dict>({
    schema: 'mapped-parcel-v2',
    name: '',
    source: '',
    description: '',
    url: '',
    format: 'csv',
    network: networkId,
    crs: 'EPSG:4326',
    timezone: 'Asia/Shanghai',
    seed: 42,
    max_distance_m: 1000,
    invalid_rows: 'filter',
    unmatched: 'filter',
    adaptation: { parcel_type: 'fill', fare_amount: 'fill', capacity_units: 'fill' },
    pickup_probability: 0.7,
    pickup_fare: [10, 15],
    dropoff_fare: 0,
    capacity_units: [2, 10],
    pickup_value: 'pickup',
    dropoff_value: 'dropoff',
  })
  const [local, setLocal] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [inspection, inspect] = useState<Dict>()
  const [mapping, map] = useState<Dict>({})
  const [step, change] = useState(0)
  const [preview, show] = useState<Dict>()
  const [progress, track] = useState<Dict>()
  const [error, fail] = useState<unknown>()
  const [retry, refresh] = useState(0)
  const [saving, save] = useState(false)
  const job = useRef('')
  const draft = useRef('')
  const paths = useRef<string[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const timeColumn = mapping.arrival_time
  const update = (key: string, value: unknown) => set((prev) => ({ ...prev, [key]: value }))
  const cancelJob = () => {
    if (job.current)
      void api('/api/imports/' + job.current + '/progress', { method: 'DELETE', keepalive: true }).catch(
        console.error,
      )
    job.current = ''
  }
  const discard = async () => {
    if (draft.current) await api('/api/imports/' + draft.current, { method: 'DELETE', keepalive: true })
    draft.current = ''
  }
  useEffect(() => {
    const leave = () => {
      cancelJob()
      void discard().catch(console.error)
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [])
  async function run(endpoint: string, input: Dict, current = () => true) {
    const { job: id } = await post('/api/imports/' + endpoint + '?background=true', input)
    const url = '/api/imports/' + id + '/progress'
    if (!current()) {
      await api(url, { method: 'DELETE' })
      return
    }
    job.current = id
    while (job.current === id) {
      const result = await api(url)
      if (job.current !== id || !current()) return
      if (result.status !== 'running') {
        job.current = ''
        if (result.status === 'completed') return result.result
        throw new Error(result.error || 'Import cancelled')
      }
      track(result)
      await new Promise((resolve) => setTimeout(resolve, 350))
    }
  }
  useEffect(() => {
    let current = true
    if (!local.trim() && !files.length) {
      inspect(undefined)
      track(undefined)
      return
    }
    fail(undefined)
    track({ stage: 'Inspecting source' })
    const timer = setTimeout(async () => {
      try {
        let selected = local
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
        if (files.length) {
          if (!paths.current.length) {
            const data = new FormData()
            files.forEach((f) => data.append('files', f))
            const uploaded = await api<string[]>('/api/uploads', { method: 'POST', body: data })
            if (!current) return
            paths.current = uploaded
          }
          selected = paths.current
        }
        paths.current = selected
        const data = await run(
          'inspect',
          {
            paths: selected,
            format: options.format,
            header: options.header,
            timezone: options.timezone,
            mapping: timeColumn === undefined ? {} : { arrival_time: timeColumn },
          },
          () => current,
        )
        if (data && current) inspect(data)
      } catch (e) {
        if (current) {
          fail(e)
          inspect(undefined)
        }
      } finally {
        if (current) track(undefined)
      }
    }, 450)
    return () => {
      current = false
      clearTimeout(timer)
      cancelJob()
    }
  }, [local, files, options.format, options.header, options.timezone, timeColumn, retry])

  const columns: string[] = inspection?.columns ?? []
  const mapped = { ...inspection?.mapping, ...mapping }
  const incomplete =
    required.some((k) => !mapped[k]) ||
    attributes.some((k) => options.adaptation[k] === 'source' && !mapped[k])
  function selectColumn(k: keyof typeof fields) {
    return (
      <label key={k}>
        {fields[k]}
        <select
          aria-label={fields[k]}
          value={mapped[k] ?? ''}
          required={required.includes(k)}
          disabled={options.adaptation[k] === 'generate'}
          onChange={(e) => map({ ...mapping, [k]: e.target.value })}
        >
          <option value="">{required.includes(k) ? 'Select a column' : 'Unmapped'}</option>
          {columns.map((c, i) => (
            <option value={c} key={c}>
              {inspection?.header ? c : 'Column ' + c} · {inspection?.example[i] || '(empty)'}
            </option>
          ))}
        </select>
      </label>
    )
  }
  function input(k: string, label: string, type = 'text', min?: number) {
    return (
      <label>
        {label}
        <input
          aria-label={label}
          type={type}
          min={min}
          step={type === 'number' ? (k === 'seed' ? 1 : 'any') : undefined}
          required={type === 'number' || k === 'timezone'}
          value={options[k]}
          onChange={(e) =>
            update(k, type === 'number' && e.target.value !== '' ? e.target.valueAsNumber : e.target.value)
          }
        />
      </label>
    )
  }
  function range(k: string, label: string) {
    return ['min', 'max'].map((side, i) => (
      <label key={side}>
        {label} {side}
        <input
          required
          type="number"
          min={k === 'capacity_units' ? 1 : 0}
          step={k === 'capacity_units' ? 1 : 0.01}
          value={options[k][i]}
          onChange={(e) =>
            update(
              k,
              options[k].map((v: number, j: number) =>
                i === j ? (e.target.value ? e.target.valueAsNumber : '') : v,
              ),
            )
          }
        />
      </label>
    ))
  }
  async function advance() {
    fail(undefined)
    if (step === 0) {
      change(1)
      return
    }
    if (step === 1) {
      track({ stage: 'Validating orders' })
      try {
        const result = await run('datasets/preview', {
          ...options,
          paths: paths.current,
          header: inspection?.header,
          mapping: mapped,
        })
        if (!result) return
        draft.current = result.registered ? '' : result.id
        show(result)
        change(2)
      } catch (e) {
        fail(e)
      } finally {
        track(undefined)
      }
    } else {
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
    }
  }
  async function back() {
    fail(undefined)
    try {
      await discard()
      show(undefined)
      change(step - 1)
    } catch (e) {
      fail(e)
    }
  }
  const sourceReady = inspection && inspection.raw_rows > inspection.invalid_rows
  return (
    <div className="scrim">
      <section
        className="panel dialog import-dialog orders-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Import dataset"
      >
        <header className="between">
          <div>
            <h2>Import order dataset</h2>
            <div className="import-steps">
              {['Source & inspection', 'Field mapping', 'Review'].map((title, i) => (
                <span key={title} aria-current={i === step ? 'step' : undefined}>
                  {i + 1} · {title}
                </span>
              ))}
            </div>
          </div>
          <Button size="icon" variant="ghost" aria-label="Close" disabled={saving} onClick={close}>
            <X />
          </Button>
        </header>
        <form
          className="import-body"
          id="import-orders"
          key={step}
          onSubmit={(e) => {
            e.preventDefault()
            void advance()
          }}
        >
          {step === 0 && (
            <>
              <div className="form-grid import-settings">
                {input('name', 'Asset name')}
                <label>
                  File format
                  <select
                    value={options.format}
                    onChange={(e) => {
                      const format = e.target.value
                      map({})
                      inspect(undefined)
                      const matches = networks.filter((n) => n.available && /haikou|海口/i.test(n.name))
                      const network =
                        !options.network && format === 'haikou' && matches.length === 1
                          ? matches[0].id
                          : options.network
                      set({
                        ...options,
                        format,
                        network,
                        header: format === 'haikou' ? false : undefined,
                        crs: format === 'haikou' ? 'GCJ-02' : 'EPSG:4326',
                      })
                    }}
                  >
                    <option value="csv">CSV / CSV.gz</option>
                    <option value="parquet">Parquet</option>
                    <option value="haikou">Haikou · 7 columns</option>
                  </select>
                </label>
                <label>
                  Road network
                  <select
                    aria-label="Road network"
                    required
                    value={options.network}
                    onChange={(e) => update('network', e.target.value)}
                  >
                    <option value="">Choose a road network</option>
                    {networks.map((n) => (
                      <option key={n.id} disabled={!n.available} value={n.id}>
                        {n.name} · {n.builtin ? 'Built-in' : 'v' + n.version}
                        {!n.available ? ' · Missing' : ''}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="import-source">
                <label className="file-drop">
                  <Upload size={18} />
                  {files.length ? files.length + ' files selected' : 'Choose local files'}
                  <input
                    ref={fileInput}
                    type="file"
                    multiple
                    onChange={(e) => {
                      paths.current = []
                      map({})
                      inspect(undefined)
                      setFiles(Array.from(e.target.files ?? []))
                      setLocal('')
                    }}
                  />
                </label>
                <label>
                  Local directory or file paths · one per line
                  <textarea
                    rows={2}
                    placeholder="Paste a folder path to inspect all matching files"
                    value={local}
                    onChange={(e) => {
                      if (fileInput.current) fileInput.current.value = ''
                      paths.current = []
                      map({})
                      inspect(undefined)
                      setLocal(e.target.value)
                      setFiles([])
                    }}
                  />
                </label>
              </div>
              <div className="form-grid import-settings">
                <label>
                  Header row
                  <select
                    disabled={options.format === 'parquet'}
                    value={
                      options.format === 'parquet'
                        ? 'yes'
                        : options.header == null
                          ? 'auto'
                          : options.header
                            ? 'yes'
                            : 'no'
                    }
                    onChange={(e) => {
                      inspect(undefined)
                      map({})
                      update('header', e.target.value === 'auto' ? undefined : e.target.value === 'yes')
                    }}
                  >
                    <option value="auto">Auto detect</option>
                    <option value="yes">First row is a header</option>
                    <option value="no">No header · column numbers</option>
                  </select>
                </label>
                {input('timezone', 'Time zone')}
                <label>
                  Order coordinates
                  <select value={options.crs} onChange={(e) => update('crs', e.target.value)}>
                    <option>EPSG:4326</option>
                    <option>GCJ-02</option>
                  </select>
                </label>
              </div>
              {options.format === 'haikou' && (
                <small>
                  GCJ-02 is inferred. Dates follow the arrival timestamp in column 2, including dates outside
                  the filename.
                </small>
              )}
              <details>
                <summary>Source, description &amp; URL</summary>
                <div className="form-grid">
                  {input('source', 'Source')}
                  {input('url', 'Source URL', 'url')}
                </div>
                <label>
                  Description
                  <textarea
                    rows={2}
                    value={options.description}
                    onChange={(e) => update('description', e.target.value)}
                  />
                </label>
              </details>
              {inspection && (
                <section className="inspection">
                  <div className="between">
                    <h3>Data inspection</h3>
                    <small>
                      {inspection.files} files · {columns.length} columns ·{' '}
                      {inspection.header ? 'Header detected' : 'No header'}
                    </small>
                  </div>
                  <div className="form-grid">
                    {selectColumn('arrival_time')}
                    <div className="inspect-summary">
                      {mapped.arrival_time ? (
                        <>
                          <b>{inspection.raw_rows.toLocaleString()} rows</b>
                          <small>{inspection.invalid_rows.toLocaleString()} invalid times or rows</small>
                        </>
                      ) : (
                        <small>Select the arrival column to count days.</small>
                      )}
                    </div>
                  </div>
                  {inspection.errors.length > 0 && (
                    <details>
                      <summary>Invalid row examples</summary>
                      <pre>{inspection.errors.join('\n')}</pre>
                    </details>
                  )}
                  <DailyCounts days={inspection.days} />
                </section>
              )}
            </>
          )}
          {step === 1 && (
            <>
              <div className="between">
                <h3>Field mapping</h3>
                <small>
                  {inspection?.header ? 'Select header names' : 'Columns start at 1'} · First row shown
                </small>
              </div>
              <div className="form-grid import-settings">
                {(Object.keys(fields) as (keyof typeof fields)[]).slice(0, 8).map(selectColumn)}
              </div>
              <small>
                One location serves both types. With destination coordinates, pickups use the origin and
                dropoffs use the destination. Blank IDs use the source file and row.
              </small>
              <div className="between">
                <h3>Parcel attributes</h3>
                <button
                  className="text-link"
                  type="button"
                  onClick={() =>
                    update('adaptation', Object.fromEntries(attributes.map((k) => [k, 'source'])))
                  }
                >
                  Use source values only
                </button>
              </div>
              <div className="form-grid import-settings">
                {attributes.map((k) => (
                  <div className="field-rule" key={k}>
                    {selectColumn(k)}
                    <select
                      aria-label={fields[k] + ' rule'}
                      value={options.adaptation[k]}
                      onChange={(e) => update('adaptation', { ...options.adaptation, [k]: e.target.value })}
                    >
                      <option value="source">Source only</option>
                      <option value="fill">Fill missing values</option>
                      <option value="generate">Generate all</option>
                    </select>
                  </div>
                ))}
              </div>
              {mapped.parcel_type && options.adaptation.parcel_type !== 'generate' && (
                <div className="form-grid">
                  {input('pickup_value', 'Pickup label')}
                  {input('dropoff_value', 'Dropoff label')}
                </div>
              )}
              {options.adaptation.parcel_type !== 'source' && (
                <label>
                  Generated labels · {Math.round(options.pickup_probability * 100)}% pickup /{' '}
                  {100 - Math.round(options.pickup_probability * 100)}% dropoff
                  <input
                    type="range"
                    aria-label="Pickup probability"
                    min="0"
                    max="100"
                    value={Math.round(options.pickup_probability * 100)}
                    onChange={(e) => update('pickup_probability', +e.target.value / 100)}
                  />
                </label>
              )}
              <div className="form-grid import-settings">
                {options.adaptation.fare_amount !== 'source' && (
                  <>
                    {range('pickup_fare', 'Pickup fare')}
                    {input('dropoff_fare', 'Dropoff fare', 'number', 0)}
                  </>
                )}
                {options.adaptation.capacity_units !== 'source' && range('capacity_units', 'Capacity')}
                {attributes.some((k) => options.adaptation[k] !== 'source') &&
                  input('seed', 'Generation seed', 'number', 0)}
              </div>
              <h3>Validation &amp; road matching</h3>
              <div className="form-grid import-settings">
                {input('max_distance_m', 'Snap distance (m)', 'number', 0.01)}
                {['invalid_rows', 'unmatched'].map((k, i) => (
                  <label key={k}>
                    {i ? 'Beyond snap distance' : 'Invalid rows'}
                    <select value={options[k]} onChange={(e) => update(k, e.target.value)}>
                      <option value="filter">Filter and report</option>
                      <option value="reject">Reject import</option>
                      {i === 1 && <option value="snap">Snap to nearest node</option>}
                    </select>
                  </label>
                ))}
              </div>
              {incomplete && (
                <small className="field-error">
                  Map the time, location and every source-only field to continue.
                </small>
              )}
            </>
          )}
          {step === 2 && preview && (
            <>
              <h3>
                {preview.name} · v{preview.version}
                {preview.reused ? ' · Reused' : ''}
              </h3>
              {report(preview)}
            </>
          )}
        </form>
        <footer>
          {progress && (
            <div className="import-progress" role="status">
              <div className="between">
                <b>
                  {progress.stage} {progress.total ? progress.current + ' / ' + progress.total : ''}
                </b>
                <small>{progress.file}</small>
              </div>
              <progress max={progress.total || 1} value={progress.current} />
            </div>
          )}
          <ErrorNotice error={error} />
          <div className="between">
            <Button
              variant="outline"
              disabled={saving}
              onClick={step === 0 ? close : progress ? close : back}
            >
              {step === 0 || progress ? 'Cancel' : 'Back'}
            </Button>
            {step === 0 && !!error && !inspection && (
              <Button variant="outline" onClick={() => refresh(retry + 1)}>
                Retry inspection
              </Button>
            )}
            <Button
              form="import-orders"
              type="submit"
              disabled={!!progress || saving || (step === 0 ? !sourceReady : step === 1 && incomplete)}
            >
              {step === 2 ? <Check /> : <ArrowRight />}
              {step === 0 ? 'Map fields' : step === 1 ? 'Validate & preview' : 'Confirm import'}
            </Button>
          </div>
        </footer>
      </section>
    </div>
  )
}

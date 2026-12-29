import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArrowRight,
  Blocks,
  Box,
  Check,
  Cpu,
  Database,
  Download,
  FileCheck2,
  FileUp,
  Map,
  Play,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { ALL, MIXED, TARGET, api, label, modes, post, type Dict } from './api'
import { base, fromDataset, ProfileSummary, useAssets } from './Builder'
import { NetworkPreview, type Create } from './Experiments'
import { Button, ErrorNotice, Loading } from './ui'

function Report({ data: d }: { data: Dict }) {
  return (
    <>
      {d.spatial_preview && (
        <div className="map-preview">
          <NetworkPreview data={d} />
        </div>
      )}
      <ProfileSummary
        pairs={
          [
            ['Source CRS', d.crs],
            ['Format', d.format],
            ['Version', d.version],
            ...(d.platforms
              ? [
                  ['Platforms', d.platforms],
                  ['Arrival window', d.window_start + ' – ' + d.window_end],
                  ['Splits', d.splits.join(', ')],
                ]
              : []),
            ...(d.node_count
              ? [
                  ['Nodes', d.node_count.toLocaleString()],
                  ['Arcs', d.arc_count.toLocaleString()],
                  ['Direction', d.directed ? 'Directed' : 'Undirected'],
                ]
              : []),
            ...(d.coverage != null ? [['Coverage', (d.coverage * 100).toFixed(1) + '%']] : []),
            ...Object.entries(d.stats || {}).map(([k, v]: [string, any]) => [
              k.replaceAll('_', ' '),
              v.toLocaleString(),
            ]),
          ] as [string, any][]
        }
      />
      {d.warnings?.map((w: string) => (
        <div className="notice" key={w}>
          {w}
        </div>
      ))}
      {d.errors?.length > 0 && (
        <details open>
          <summary>Row diagnostics</summary>
          <pre>{JSON.stringify(d.errors, null, 2)}</pre>
        </details>
      )}
      {d.preview?.length > 0 && (
        <details open>
          <summary>Sample rows</summary>
          <div className="scroll">
            <table className="grid-table">
              <thead>
                <tr>
                  {Object.keys(d.preview[0]).map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.preview.map((r: Dict, i: number) => (
                  <tr key={i}>
                    {Object.entries(r).map(([k, v]) => (
                      <td key={k}>{String(v ?? '—')}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {(d.counts || d.options) && (
        <details>
          <summary>Sources & preparation</summary>
          <pre>
            {JSON.stringify(
              { counts: d.counts, platform_map: d.platform_map, derivation: d.derivation, options: d.options },
              null,
              2,
            )}
          </pre>
        </details>
      )}
    </>
  )
}

const fields = [
  'order_id',
  'platform_id',
  'parcel_type',
  'arrival_time',
  'longitude',
  'latitude',
  'fare_amount',
  'capacity_units',
]
function Importer({
  kind,
  networks,
  close,
  done,
}: {
  kind: string
  networks: Dict[]
  close: () => void
  done: (d: Dict) => void
}) {
  const orders = kind === 'datasets'
  const [options, set] = useState<Dict>({
    name: '',
    format: orders ? 'csv' : 'graphml',
    crs: 'EPSG:4326',
    network: networks[0]?.id,
    timezone: 'Asia/Shanghai',
    window_start: '09:00',
    window_end: '09:05',
    seed: 42,
    max_distance_m: 1000,
    invalid_rows: 'filter',
    unmatched: 'filter',
    mapping: {},
  })
  const [local, setLocal] = useState(''),
    [files, setFiles] = useState<File[]>([])
  const draft = useRef<string | null>(null)
  const discard = useCallback(async () => {
    if (!draft.current) return
    await api('/api/imports/' + draft.current, { method: 'DELETE', keepalive: true })
    draft.current = null
  }, [])
  useEffect(() => {
    const leave = () => {
      void discard().catch(console.error)
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [discard])
  const preview = useMutation({
    mutationFn: async () => {
      let paths = local
        .split('\n')
        .map((p) => p.trim())
        .filter(Boolean)
      if (files.length) {
        const body = new FormData()
        files.forEach((file) => body.append('files', file))
        paths = await api<string[]>('/api/uploads', { method: 'POST', body })
      }
      const opts = orders
        ? options
        : { format: options.format, name: options.name, crs: 'EPSG:4326', mapping: options.mapping }
      return post<Dict>('/api/imports/' + kind + '/preview', { ...opts, paths })
    },
    onSuccess: (data) => {
      draft.current = data.registered ? null : data.id
    },
  })
  const save = useMutation({
    mutationFn: (id: string) => post<Dict>('/api/imports/' + id + '/confirm'),
    onSuccess: (data) => {
      draft.current = null
      return done(data)
    },
  })
  const cancel = useMutation({
    mutationFn: async (edit: boolean) => {
      await discard()
      if (edit) {
        preview.reset()
        save.reset()
      } else close()
    },
  })
  const pending = preview.isPending || save.isPending || cancel.isPending
  const input = (key: string, title: string, type = 'text') => (
    <label>
      {title}
      <input
        type={type}
        value={options[key]}
        onChange={(e) => set({ ...options, [key]: type === 'number' ? +e.target.value : e.target.value })}
      />
    </label>
  )
  return (
    <div className="scrim">
      <section className="panel dialog wide" role="dialog" aria-label="Import assets">
        <div className="between">
          <h2>{preview.data ? 'Import review' : orders ? 'Import order dataset' : 'Import road network'}</h2>
          <Button
            size="icon"
            variant="ghost"
            disabled={pending}
            onClick={() => cancel.mutate(false)}
            aria-label="Close"
          >
            <X />
          </Button>
        </div>
        {preview.data ? (
          <>
            <p>
              {preview.data.name} · v{preview.data.version}
              {preview.data.reused ? ' · Parsed data reused' : ''}
            </p>
            <Report data={preview.data} />
            <div className="between">
              <Button variant="outline" disabled={pending} onClick={() => cancel.mutate(true)}>
                Edit inputs
              </Button>
              <Button disabled={pending} onClick={() => save.mutate(preview.data.id)}>
                <Check />
                Confirm import
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="form-grid">
              {input('name', 'Asset name')}
              <label>
                File format
                <select
                  value={options.format}
                  onChange={(e) =>
                    set({
                      ...options,
                      format: e.target.value,
                      mapping: {},
                      crs: e.target.value === 'haikou' ? 'GCJ-02' : 'EPSG:4326',
                    })
                  }
                >
                  {orders ? (
                    <>
                      <option value="csv">CSV · with header</option>
                      <option value="parquet">Parquet</option>
                      <option value="haikou">Haikou · 7 columns, no header</option>
                    </>
                  ) : (
                    <>
                      <option value="graphml">GraphML · OSMnx</option>
                      <option value="compiled">MPCS compiled directory</option>
                    </>
                  )}
                </select>
              </label>
            </div>
            {options.format !== 'compiled' && (
              <label className="file-drop">
                <Upload size={20} />
                {files.length ? files.map((f) => f.name).join(', ') : 'Choose local files'}
                <input
                  type="file"
                  multiple={orders}
                  onChange={(e) => {
                    setFiles(Array.from(e.target.files ?? []))
                    setLocal('')
                  }}
                />
              </label>
            )}
            <label>
              Local {options.format === 'compiled' ? 'directory' : 'paths · one per line'}
              <textarea
                rows={orders ? 3 : 2}
                placeholder={
                  options.format === 'haikou'
                    ? 'order_YYYYMMDD files, one per platform'
                    : 'Enter paths on this computer'
                }
                value={local}
                onChange={(e) => {
                  setLocal(e.target.value)
                  setFiles([])
                }}
              />
            </label>
            {orders && (
              <>
                {options.format === 'haikou' && (
                  <div className="notice">
                    Each file represents one platform in the selected order. The date comes from order_YYYYMMDD.
                    Type, fare and capacity are derived from the seed. GCJ-02 is inferred and can be changed.
                  </div>
                )}
                <div className="form-grid">
                  <label>
                    Road network
                    <select
                      value={options.network || ''}
                      onChange={(e) => set({ ...options, network: e.target.value })}
                    >
                      {networks.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name} · v{n.version}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Order coordinates
                    <select value={options.crs} onChange={(e) => set({ ...options, crs: e.target.value })}>
                      <option>EPSG:4326</option>
                      <option>GCJ-02</option>
                    </select>
                  </label>
                  {input('window_start', 'Window start', 'time')}
                  {input('window_end', 'Window end', 'time')}
                  {input('timezone', 'Time zone')}
                  {input('max_distance_m', 'Snap distance (m)', 'number')}
                  <label>
                    Invalid rows
                    <select
                      value={options.invalid_rows}
                      onChange={(e) => set({ ...options, invalid_rows: e.target.value })}
                    >
                      <option value="filter">Filter and report</option>
                      <option value="reject">Reject import</option>
                    </select>
                  </label>
                  <label>
                    Out-of-range points
                    <select
                      value={options.unmatched}
                      onChange={(e) => set({ ...options, unmatched: e.target.value })}
                    >
                      <option value="filter">Filter and report</option>
                      <option value="reject">Reject import</option>
                      <option value="snap">Snap to nearest node</option>
                    </select>
                  </label>
                  {options.format === 'haikou' && input('seed', 'Parcel generation seed', 'number')}
                </div>
              </>
            )}
            {options.format === 'graphml' && (
              <p>Use WGS84 coordinates and positive edge lengths in metres. Directed edges are preserved.</p>
            )}
            {!['compiled', 'haikou'].includes(options.format) && (
              <details>
                <summary>Field mapping</summary>
                <p>Enter a source column only when its name differs from the field shown.</p>
                <div className="form-grid">
                  {(orders ? fields : ['x', 'y', 'length_m']).map((k) => (
                    <label key={k}>
                      {k}
                      <input
                        value={options.mapping[k] ?? ''}
                        placeholder={k}
                        onChange={(e) => {
                          const mapping = { ...options.mapping }
                          if (e.target.value) mapping[k] = e.target.value
                          else delete mapping[k]
                          set({ ...options, mapping })
                        }}
                      />
                    </label>
                  ))}
                </div>
              </details>
            )}
            <Button disabled={pending || (!local.trim() && !files.length)} onClick={() => preview.mutate()}>
              <FileCheck2 />
              {preview.isPending ? 'Validating files…' : 'Validate & preview'}
            </Button>
          </>
        )}
        <ErrorNotice error={preview.error || save.error || cancel.error} />
      </section>
    </div>
  )
}
export function Assets({ create }: { create: Create }) {
  const [kind, choose] = useState('datasets'),
    [focus, setFocus] = useState(''),
    [dialog, setDialog] = useState(false)
  const ds = useAssets('datasets'),
    net = useAssets('networks')
  const q = useQueryClient()
  const orders = kind === 'datasets',
    records = (orders ? ds.data : net.data) ?? []
  const selected = records.find((r) => r.id === focus) ?? records[0]
  const networks = net.data?.filter((x) => !x.builtin) ?? []
  const refresh = async (d?: Dict) => {
    await Promise.all(['datasets', 'networks'].map((k) => q.invalidateQueries({ queryKey: [k] })))
    setFocus(d?.id ?? '')
    setDialog(false)
  }
  const sample = useMutation({
    mutationFn: () => post<Dict>('/api/sample'),
    onSuccess: async (d) => {
      choose('datasets')
      await refresh(d)
    },
  })
  const remove = useMutation({
    mutationFn: (id: string) => api('/api/assets/' + id, { method: 'DELETE' }),
    onSuccess: () => refresh(),
  })
  return (
    <>
      <div className="page-head between">
        <div>
          <h1>Data Center</h1>
          <p>Manage local orders, routable networks and validated versions.</p>
        </div>
        <div className="row">
          <Button variant="outline" disabled={sample.isPending} onClick={() => sample.mutate()}>
            <Box />
            Load example
          </Button>
          <Button
            onClick={() => {
              if (orders && !networks.length) choose('networks')
              setDialog(true)
            }}
          >
            <FileUp />
            {orders && networks.length ? 'Import dataset' : 'Import network'}
          </Button>
        </div>
      </div>
      <div className="tabs">
        {['datasets', 'networks'].map((k, i) => (
          <button
            aria-pressed={kind === k}
            key={k}
            onClick={() => {
              choose(k)
              setFocus('')
              remove.reset()
            }}
          >
            {i ? <Map /> : <Database />}
            {i ? 'Road networks' : 'Datasets'}
          </button>
        ))}
      </div>
      <ErrorNotice error={ds.error || net.error || sample.error || remove.error} />
      {orders && !networks.length && (
        <div className="notice">
          Import a road network first, then select it when mapping order coordinates. Load example imports both
          bundled files.
        </div>
      )}
      {selected ? (
        <div className="split">
          <section className="panel asset-list">
            {records.map((d) => (
              <button
                key={d.id}
                onClick={() => {
                  setFocus(d.id)
                  remove.reset()
                }}
                className={d.id === selected.id ? 'chosen' : ''}
              >
                <span className="asset-icon">{orders ? <Database /> : <Map />}</span>
                <div>
                  <b>{d.name}</b>
                  <small>
                    {d.format} · {d.builtin ? 'Built-in' : 'v' + d.version}
                  </small>
                </div>
                <span className={'tag ' + (d.available ? 'good' : '')}>{d.available ? 'Ready' : 'Missing'}</span>
              </button>
            ))}
          </section>
          <section className="panel form-panel">
            <div className="between">
              <h2>{selected.name}</h2>
              <div className="row">
                {!selected.builtin && (
                  <Button asChild variant="outline" size="sm">
                    <a href={'/api/assets/' + selected.id + '/quality.json'} download>
                      <Download /> Quality report
                    </a>
                  </Button>
                )}
                {!selected.builtin && (
                  <Button
                    title="Remove version"
                    variant="ghost"
                    size="icon"
                    onClick={() => {
                      if (confirm('Remove this local version?')) remove.mutate(selected.id)
                    }}
                  >
                    <Trash2 />
                  </Button>
                )}
                {orders ? (
                  <Button disabled={!selected.available} onClick={() => create(fromDataset(selected))}>
                    Use dataset
                    <ArrowRight />
                  </Button>
                ) : (
                  !selected.builtin && (
                    <Button
                      onClick={() => {
                        choose('datasets')
                        setDialog(true)
                      }}
                    >
                      Import orders
                      <ArrowRight />
                    </Button>
                  )
                )}
              </div>
            </div>
            <Report data={selected} />
          </section>
        </div>
      ) : (
        <Loading />
      )}
      {dialog && (
        <Importer
          kind={kind}
          networks={[...networks].sort((a, b) => Number(b.id === focus) - Number(a.id === focus))}
          done={refresh}
          close={() => setDialog(false)}
        />
      )}
    </>
  )
}
function algorithmSpec(m: Dict, model?: Dict) {
  const mode = model?.mode ?? (m.modes.includes(ALL) ? ALL : m.modes[0])
  const mixed = mode === MIXED
  const p = model?.platform_ids[0] ?? 'P1'
  const platforms = model && !mixed ? model.platform_ids.length : Math.max(2, Number(p.slice(1)))
  return {
    ...base,
    name: m.name + ' evaluation',
    scenario: { ...base.scenario, platforms },
    profile: {
      ...base.profile,
      mode,
      learner_platform: p,
      platform_policies: mixed
        ? Object.fromEntries(
            Array.from({ length: platforms }, (_, i) => ['P' + (i + 1), 'P' + (i + 1) === p ? m.id : 'localsum']),
          )
        : {},
    },
    algorithms: [mixed ? 'mixed' : m.id],
    models: model ? { [mixed ? 'mixed' : 'ppo']: model.id } : {},
  }
}
export function Hub({ create }: { create: Create }) {
  const [form, setForm] = useState<Dict | null>(null),
    [tab, setTab] = useState('algorithms')
  const alg = useAssets('algorithms'),
    models = useAssets('models'),
    mech = useAssets('mechanisms'),
    mat = useAssets('matchers')
  const qc = useQueryClient()
  const save = useMutation({
    mutationFn: () => post('/api/' + form?.kind, { ...form, kind: undefined }),
    onSuccess: async () => {
      await Promise.all(
        ['algorithms', 'models', 'matchers', 'mechanisms'].map((k) => qc.invalidateQueries({ queryKey: [k] })),
      )
      setTab(form?.kind === 'models' ? 'models' : 'algorithms')
      setForm(null)
    },
  })
  const check = useMutation({ mutationFn: (spec: Dict) => post('/api/algorithms/dry-run', spec) })
  const register = (kind: string) => {
    save.reset()
    setForm({ kind, path: '', name: '' })
  }
  const tabs = ['Algorithms', 'Models', 'Components']
  function actions(m: Dict, model?: Dict) {
    const spec = algorithmSpec(m, model)
    return (
      <div className="row">
        <Button size="sm" disabled={check.isPending} variant="outline" onClick={() => check.mutate(spec)}>
          <Play />
          Dry run
        </Button>
        <Button size="sm" onClick={() => create(spec)}>
          Use in experiment
          <ArrowRight />
        </Button>
      </div>
    )
  }
  return (
    <>
      <div className="page-head between">
        <div>
          <h1>Algorithm Hub</h1>
          <p>Inspect capabilities and verify trusted local code on a small synthetic workload.</p>
        </div>
        <div className="row">
          <Button variant="outline" onClick={() => register('models')}>
            <Cpu />
            Register model
          </Button>
          <Button onClick={() => register('plugins')}>
            <Plus />
            Register plugin
          </Button>
        </div>
      </div>
      <div className="tabs">
        {tabs.map((t) => (
          <button key={t} aria-pressed={tab === t.toLowerCase()} onClick={() => setTab(t.toLowerCase())}>
            {t}
          </button>
        ))}
      </div>
      <ErrorNotice error={check.error || alg.error || models.error || mech.error || mat.error} />
      {check.isPending && <Loading text="Testing in a local worker…" />}
      {check.data?.results.map((r: Dict) => (
        <div key={r.algorithm} className="valid">
          <Check />
          {label(r.algorithm)} passed · {r.batches} frames · {r.assigned_pickups}/{r.total_pickups} assigned · OP{' '}
          {r.operating_profit.toFixed(2)}
        </div>
      ))}
      <div className="hub-grid">
        {tab === 'algorithms' ? (
          alg.data?.map((m) => (
            <article key={m.id} className="panel hub-card">
              <div className="row">
                <span className="asset-icon">
                  <Blocks />
                </span>
                <h3>{m.name}</h3>
                <span className="tag">
                  {m.builtin ? m.category : 'Local plugin'} · v{m.version}
                </span>
              </div>
              <p>{m.description}</p>
              <div className="row wrap">
                {m.modes.map((mode: string) => (
                  <span key={mode} className="tag">
                    {modes[mode]}
                  </span>
                ))}
                {m.future_orders && <span className="tag warn">Future orders</span>}
              </div>
              {Object.keys(m.schema?.properties ?? {}).length > 0 && (
                <details>
                  <summary>Parameters</summary>
                  <pre>{JSON.stringify(m.schema.properties, null, 2)}</pre>
                </details>
              )}
              {m.needs_model ? (
                <Button size="sm" onClick={() => setTab('models')}>
                  Choose checkpoint
                  <ArrowRight />
                </Button>
              ) : (
                actions(m)
              )}
            </article>
          ))
        ) : tab === 'models' ? (
          models.data?.length ? (
            models.data.map((m) => (
              <article className="panel hub-card" key={m.id}>
                <div className="row">
                  <Cpu />
                  <h3>{m.name}</h3>
                  <span className="tag">v{m.version}</span>
                </div>
                <p>
                  {m.framework} · {modes[m.mode]} · {m.platform_ids.join(', ')}
                </p>
                <small>{m.source}</small>
                {m.available ? (
                  actions({ id: 'ppo', name: 'PPO' }, m)
                ) : (
                  <span className="tag warn">Missing checkpoint</span>
                )}
              </article>
            ))
          ) : (
            <div className="panel empty">Register a local PPO checkpoint to run frozen inference.</div>
          )
        ) : (
          [
            ['Local matchers', mat.data],
            ['Cooperation mechanisms', mech.data],
          ].map(([k, v]: any) => (
            <section className="panel hub-card" key={k}>
              <h3>{k}</h3>
              {v?.map((m: Dict) => (
                <div className="between" key={m.id}>
                  <b>{m.name}</b>
                  <code>{m.id}</code>
                </div>
              ))}
            </section>
          ))
        )}
      </div>
      {form && (
        <div className="scrim">
          <section className="panel form-panel dialog" role="dialog">
            <div className="between">
              <h2>Register {form.kind === 'plugins' ? 'plugin' : 'model'}</h2>
              <Button size="icon" variant="ghost" onClick={() => setForm(null)}>
                <X />
              </Button>
            </div>
            <p>
              {form.kind === 'plugins'
                ? 'Choose a trusted .py file or a plugin directory with plugin.py or __init__.py defining register(runner).'
                : 'Load a local MPCS PyTorch checkpoint for frozen inference.'}
            </p>
            <label>
              Local path
              <input
                value={form.path}
                onChange={(e) => setForm({ ...form, path: e.target.value })}
                placeholder={form.kind === 'plugins' ? 'examples/threshold_policy.py' : 'D:/models/episode.pt'}
              />
            </label>
            <label>
              Name (optional)
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            {form.kind === 'models' && (
              <>
                <label>
                  Training dataset
                  <input onChange={(e) => setForm({ ...form, dataset: e.target.value })} />
                </label>
                <label>
                  Training seed
                  <input
                    type="number"
                    min="0"
                    onChange={(e) =>
                      setForm({ ...form, training_seed: e.target.value ? Number(e.target.value) : undefined })
                    }
                  />
                </label>
              </>
            )}
            <ErrorNotice error={save.error} />
            <Button disabled={!form.path || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? 'Checking compatibility…' : 'Verify & register'}
            </Button>
          </section>
        </div>
      )}
    </>
  )
}

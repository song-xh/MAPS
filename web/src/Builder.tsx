import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CircleCheck,
  Database,
  MapPinned,
  Play,
  Plus,
  Settings2,
  X,
} from 'lucide-react'
import { ALL, MIXED, TARGET, api, label, modes, post, type Dict, type Experiment } from './api'
import { NetworkPreview, type Open } from './Experiments'
import { Button, ErrorNotice, Loading } from './ui'

export const base: Dict = {
  name: 'Platform evaluation',
  scenario: {
    dataset: 'synthetic',
    network: 'synthetic',
    platforms: 4,
    split: 'test',
    sources: {},
    window_start: '00:00',
    window_end: '00:01',
    pickups_per_platform: 10,
    dropoffs_per_platform: 0,
    vehicles_per_platform: 2,
    step_size_s: 30,
    deadline_s: 60,
    service_radius_km: 10,
    sharing_rate: 0.3,
  },
  profile: {
    mode: ALL,
    primary_platform: 'P1',
    cross_mechanism: 'paper',
    local_matcher: 'greedy',
    platform_policies: {},
    learner_platform: 'P1',
  },
  algorithms: ['greedy'],
  seeds: [11],
  parameters: {},
  models: {},
}
export function fromDataset(d: Dict): Dict {
  const city = d.builtin && d.id !== 'synthetic'
  return {
    ...base,
    name: d.name + ' evaluation',
    scenario: {
      ...base.scenario,
      dataset: d.id,
      network: d.network,
      platforms: d.platforms,
      sources: d.default_sources?.test ?? {},
      window_start: d.window_start,
      window_end: d.window_end,
      pickups_per_platform: d.format === 'csv' || d.format === 'parquet' ? 'all' : 10,
      dropoffs_per_platform: d.format === 'csv' || d.format === 'parquet' ? 'all' : d.id === 'synthetic' ? 0 : 2,
      vehicles_per_platform: city ? 10 : d.format === 'haikou' ? 5 : 2,
      service_radius_km: d.format === 'haikou' ? 4 : 10,
      deadline_s: d.id === 'synthetic' ? 60 : 720,
      step_size_s: d.id === 'synthetic' ? 30 : 20,
    },
  }
}
export function useAssets(kind: string) {
  return useQuery({ queryKey: [kind], queryFn: () => api<Dict[]>('/api/' + kind) })
}
export function ProfileSummary({ pairs }: { pairs: [string, any][] }) {
  return (
    <dl className="summary-list">
      {pairs.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}
function Params({
  method,
  mode,
  value,
  change,
}: {
  method: Dict
  mode: string
  value: Dict
  change: (v: Dict) => void
}) {
  return (
    <>
      {Object.entries(method.schema?.properties ?? {}).map(([key, field]: [string, any]) => {
        if (field.modes && !field.modes.includes(mode)) return null
        const v = value[key] ?? field.default ?? ''
        const update = (input: any) => change({ ...value, [key]: input })
        return (
          <label key={key}>
            {field.title ?? key.replaceAll('_', ' ')}
            {field.enum ? (
              <select
                value={v}
                onChange={(e) => update(field.enum.find((a: any) => String(a) === e.target.value))}
              >
                {field.enum.map((x: string) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            ) : field.type === 'boolean' ? (
              <input type="checkbox" checked={!!v} onChange={(e) => update(e.target.checked)} />
            ) : field.type === 'number' || field.type === 'integer' ? (
              <input
                type="number"
                min={field.minimum}
                max={field.maximum}
                step={field.type === 'integer' ? 1 : 'any'}
                value={v}
                onChange={(e) => update(+e.target.value)}
              />
            ) : (
              <input value={v} onChange={(e) => update(e.target.value)} />
            )}
          </label>
        )
      })}
    </>
  )
}
export function Builder({ onOpen }: { onOpen: Open }) {
  const [spec, setSpec] = useState<Dict>(() => JSON.parse(sessionStorage.getItem('draft') || 'null') ?? base)
  const [seedText, setSeedText] = useState(spec.seeds.join(', '))
  const [step, setStep] = useState(0)
  const [message, setMessage] = useState('')
  const ds = useAssets('datasets'),
    nets = useAssets('networks'),
    alg = useAssets('algorithms')
  const models = useAssets('models'),
    matchers = useAssets('matchers'),
    mechanisms = useAssets('mechanisms')
  const query = useQueryClient()
  const s = spec.scenario,
    p = spec.profile,
    mixed = p.mode === MIXED
  const platforms = Array.from({ length: Math.min(16, Math.max(0, s.platforms)) }, (_, i) => 'P' + (i + 1))
  const d = ds.data?.find((d) => d.id === s.dataset),
    n = nets.data?.find((n) => n.id === s.network)
  const city = ['chengdu', 'shanghai', 'shanghai16'].includes(s.dataset)
  const cityKey = s.dataset === 'shanghai16' ? 'shanghai' : s.dataset
  const presets = useQuery({
    queryKey: ['presets'],
    queryFn: () => api<Experiment[]>('/api/presets'),
    enabled: city,
  })
  const hasPreview = city && presets.data?.some((e) => e.id === 'preset:' + cityKey)
  const preview = useQuery({
    queryKey: ['preview', cityKey],
    queryFn: () => api('/api/presets/' + cityKey + '/preview'),
    enabled: !!hasPreview,
    retry: false,
  })
  const methods = (alg.data ?? []).filter((m) => m.modes.includes(p.mode))
  const selected: string[] = mixed ? [...new Set(Object.values(p.platform_policies) as string[])] : spec.algorithms
  const learner = platforms.find((k) => p.platform_policies[k] === 'ppo')
  const checkpoint =
    models.data?.filter(
      (m) =>
        m.available &&
        m.mode === p.mode &&
        (mixed ? m.platform_ids.includes(learner) : m.platform_ids.length === s.platforms),
    ) ?? []
  const modelKey = mixed ? 'mixed' : 'ppo'
  const check = useMutation({ mutationFn: (data: Dict) => post<Dict[]>('/api/experiments/validate', data) })
  const submit = useMutation({
    mutationFn: (data: Dict) => post<Experiment>('/api/experiments', data),
    onSuccess: async (e) => {
      await query.invalidateQueries({ queryKey: ['experiments'] })
      sessionStorage.removeItem('draft')
      onOpen(e.runs[0].id)
    },
  })
  const sample = useMutation({
    mutationFn: () => post<Dict>('/api/sample'),
    onSuccess: async (data) => {
      await Promise.all(['datasets', 'networks'].map((k) => query.invalidateQueries({ queryKey: [k] })))
      chooseDataset(data)
    },
  })
  useEffect(() => {
    sessionStorage.setItem('draft', JSON.stringify(spec))
  }, [spec])
  function update(values: Dict) {
    const next = { ...spec, ...values }
    if (next.profile.mode === MIXED) {
      const used = Object.values(next.profile.platform_policies)
      if (!used.includes('ppo')) next.models = {}
      else if (matchers.data?.some((m) => m.id === next.profile.local_matcher && !m.supports_ppo)) {
        next.profile = { ...next.profile, local_matcher: 'greedy' }
      }
      if (next.parameters.mixed) {
        next.parameters = {
          mixed: Object.fromEntries(Object.entries(next.parameters.mixed).filter(([name]) => used.includes(name))),
        }
      }
    } else if (!next.algorithms.includes('ppo')) next.models = {}
    setSpec(next)
    setMessage('')
    check.reset()
    submit.reset()
  }
  const scenario = (v: Dict) => update({ scenario: { ...s, ...v } })
  function lineup(count: number) {
    return Object.fromEntries(
      Array.from({ length: Math.min(16, count) }, (_, i) => [
        'P' + (i + 1),
        p.platform_policies['P' + (i + 1)] ?? (i % 2 ? 'mra' : 'localsum'),
      ]),
    )
  }
  function chooseDataset(dataset: Dict) {
    if (dataset.id === s.dataset) return
    const { scenario } = fromDataset(dataset)
    const policies = mixed ? lineup(scenario.platforms) : {}
    const primary = Number(p.primary_platform.slice(1)) <= scenario.platforms ? p.primary_platform : 'P1'
    update({
      scenario,
      profile: { ...p, primary_platform: primary, platform_policies: policies },
      models: mixed || s.platforms === scenario.platforms ? spec.models : {},
    })
  }
  function profile(mode: string) {
    update({
      profile: { ...base.profile, mode, platform_policies: mode === MIXED ? lineup(s.platforms) : {} },
      algorithms: [mode === MIXED ? 'mixed' : 'greedy'],
      models: {},
      parameters: {},
    })
  }
  function numeric(title: string, k: string, min: number, max?: number, decimal = false) {
    return (
      <label>
        {title}
        <input
          type="number"
          min={min}
          max={max}
          step={decimal ? 'any' : 1}
          value={s[k]}
          onChange={(e) => {
            const v = e.target.value === '' ? '' : Number(e.target.value)
            if (k === 'platforms')
              update({
                scenario: { ...s, platforms: v },
                profile: { ...p, primary_platform: 'P1', platform_policies: mixed ? lineup(+v) : {} },
                models: {},
              })
            else scenario({ [k]: v })
          }}
        />
      </label>
    )
  }
  function quota(title: string, k: string) {
    return (
      <label>
        {title}
        <div className="row">
          <input
            type="number"
            min={0}
            disabled={s[k] === 'all'}
            placeholder="All"
            value={s[k] === 'all' ? '' : s[k]}
            onChange={(e) => scenario({ [k]: e.target.value === '' ? '' : +e.target.value })}
          />
          {s.dataset !== 'synthetic' && (
            <button
              type="button"
              className={'choice-sm ' + (s[k] === 'all' ? 'on' : '')}
              onClick={() => scenario({ [k]: s[k] === 'all' ? 1 : 'all' })}
            >
              All
            </button>
          )}
        </div>
      </label>
    )
  }
  const basicError = !spec.name.trim()
    ? 'Name this experiment.'
    : !d?.available || !n?.available
      ? 'Select available assets.'
      : d.network !== s.network
        ? 'The dataset is bound to a different road network.'
        : city && new Set(Object.values(s.sources)).size !== s.platforms
          ? 'Select one distinct date per platform.'
          : ''
  const scenarioError =
    s.window_start >= s.window_end
      ? 'Check the arrival window.'
      : s.platforms < 2 || s.platforms > 16
        ? 'Use 2–16 platforms.'
        : !(s.vehicles_per_platform > 0 && s.deadline_s > 0 && s.service_radius_km > 0)
          ? 'Courier count, deadline and radius must be positive.'
          : !/^\s*\d+(\s*,\s*\d+)*\s*$/.test(seedText) || new Set(spec.seeds).size !== spec.seeds.length
            ? 'Use distinct seeds separated by commas.'
            : ''
  const modelError = !selected.length
    ? 'Choose at least one method.'
    : selected.some((id) => !methods.some((m) => m.id === id))
      ? 'Choose methods available for this evaluation scope.'
      : selected.includes('ppo') && !checkpoint.some((m) => m.id === spec.models[modelKey])
        ? 'Select a compatible model.'
        : ''
  const error = basicError || (step > 0 ? scenarioError : '') || (step > 1 ? modelError : '')
  async function advance() {
    if (error) {
      setMessage(error)
      return
    }
    if (step === 2) {
      try {
        await check.mutateAsync(spec)
      } catch {
        return
      }
    }
    if (step === 3) {
      submit.mutate(spec)
      return
    }
    setStep(step + 1)
  }
  if (ds.isLoading || nets.isLoading || alg.isLoading) return <Loading />
  const steps = ['Data & network', 'Scenario', 'Algorithms', 'Review']
  return (
    <>
      <div className="page-head">
        <h1>New experiment</h1>
        <p>Configure a shared workload, then evaluate one or more methods.</p>
      </div>
      <div className="steps">
        {steps.map((title, i) => (
          <button key={title} disabled={i > step} onClick={() => setStep(i)} className={i <= step ? 'on' : ''}>
            <span>{i < step ? <Check size={16} /> : i + 1}</span>
            {title}
          </button>
        ))}
      </div>
      <div className="builder">
        <section className="panel form-panel">
          <ErrorNotice error={ds.error || nets.error || alg.error || models.error || sample.error} />
          {step === 0 && (
            <>
              <h2>Data & network</h2>
              <label>
                Experiment name
                <input value={spec.name} onChange={(e) => update({ name: e.target.value })} />
              </label>
              <div className="between">
                <b>Order dataset</b>
                <a className="text-link" href="#data">
                  <Plus size={15} />
                  Import assets
                </a>
              </div>
              <div className="choices">
                {ds.data?.map((a) => (
                  <button
                    key={a.id}
                    className={'choice ' + (d?.id === a.id ? 'on' : '')}
                    disabled={!a.available}
                    onClick={() => chooseDataset(a)}
                  >
                    <span className="between">
                      <Database size={18} />
                      {d?.id === a.id && <CircleCheck size={17} />}
                    </span>
                    <b>{a.name}</b>
                    <small>
                      {!a.available
                        ? 'Missing local data'
                        : a.id === 'synthetic'
                          ? '2–16 platforms · Generated'
                          : a.platforms + ' platforms · ' + (a.builtin ? 'Local preset' : 'v' + a.version)}
                    </small>
                  </button>
                ))}
              </div>
              <button className="text-link" disabled={sample.isPending} onClick={() => sample.mutate()}>
                <MapPinned size={16} />
                Load bundled CSV + GraphML example
              </button>
              <div className="form-grid">
                <label>
                  Road network
                  <select value={s.network} onChange={(e) => scenario({ network: e.target.value })}>
                    {nets.data?.map((a) => (
                      <option key={a.id} value={a.id} disabled={a.id !== d?.network}>
                        {a.name}
                        {!a.builtin ? ' · v' + a.version : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Data split
                  <select
                    value={s.split}
                    onChange={(e) =>
                      scenario({ split: e.target.value, sources: d?.default_sources?.[e.target.value] ?? {} })
                    }
                  >
                    {d?.splits.map((t: string) => (
                      <option key={t} value={t}>
                        {t[0].toUpperCase() + t.slice(1)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {city && (
                <details>
                  <summary>Source dates by platform</summary>
                  <div className="form-grid">
                    {platforms.map((k) => (
                      <label key={k}>
                        {k}
                        <select
                          value={s.sources[k]}
                          onChange={(e) => scenario({ sources: { ...s.sources, [k]: e.target.value } })}
                        >
                          {d?.sources.map((v: string) => <option key={v}>{v}</option>)}
                        </select>
                      </label>
                    ))}
                  </div>
                </details>
              )}
            </>
          )}
          {step === 1 && (
            <>
              <h2>Scenario settings</h2>
              <div className="form-grid">
                <label>
                  Evaluation scope
                  <select value={p.mode} onChange={(e) => profile(e.target.value)}>
                    {Object.entries(modes).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                {s.dataset === 'synthetic' ? (
                  numeric('Platforms', 'platforms', 2, 16)
                ) : (
                  <label>
                    Platforms
                    <input readOnly value={s.platforms} />
                  </label>
                )}
                {p.mode === TARGET && (
                  <label>
                    Target platform
                    <select
                      value={p.primary_platform}
                      onChange={(e) => update({ profile: { ...p, primary_platform: e.target.value } })}
                    >
                      {platforms.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  Random seeds
                  <input
                    value={seedText}
                    placeholder="11, 17"
                    onChange={(e) => {
                      setSeedText(e.target.value)
                      update({ seeds: e.target.value.split(',').map(Number) })
                    }}
                  />
                </label>
                <label>
                  Arrival start
                  <input
                    type="time"
                    value={s.window_start}
                    onChange={(e) => scenario({ window_start: e.target.value })}
                  />
                </label>
                <label>
                  Arrival end
                  <input
                    type={s.window_end === '24:00' ? 'text' : 'time'}
                    value={s.window_end}
                    onChange={(e) => scenario({ window_end: e.target.value })}
                  />
                </label>
                {quota('Pickups / platform', 'pickups_per_platform')}
                {quota('Dropoffs / platform', 'dropoffs_per_platform')}
              </div>
              <hr />
              <h3>Fleet & service rules</h3>
              <div className="form-grid">
                {numeric('Couriers / platform', 'vehicles_per_platform', 1)}
                {numeric('Service radius (km)', 'service_radius_km', 0, undefined, true)}
                {numeric('Pickup deadline (s)', 'deadline_s', 1)}
                {numeric('Revenue share (0–1)', 'sharing_rate', 0, 1, true)}
                <label>
                  Frame interval (s)
                  <select value={s.step_size_s} onChange={(e) => scenario({ step_size_s: +e.target.value })}>
                    {[10, 15, 20, 30, 60].map((i) => (
                      <option key={i}>{i}</option>
                    ))}
                  </select>
                </label>
              </div>
            </>
          )}
          {step === 2 && (
            <>
              <div className="between">
                <h2>{mixed ? 'Platform lineup' : 'Select algorithms'}</h2>
                <a href="#algorithms" className="text-link">
                  <Plus size={16} />
                  Register
                </a>
              </div>
              {mixed ? (
                <div className="form-grid">
                  {platforms.map((k) => (
                    <label key={k}>
                      {k} policy
                      <select
                        value={p.platform_policies[k]}
                        onChange={(e) =>
                          update({
                            profile: {
                              ...p,
                              platform_policies: { ...p.platform_policies, [k]: e.target.value },
                              learner_platform: e.target.value === 'ppo' ? k : p.learner_platform,
                            },
                          })
                        }
                      >
                        {methods.map((m) => (
                          <option key={m.id} disabled={m.id === 'ppo' && !!learner && learner !== k} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                  <label>
                    Local matcher
                    <select
                      value={p.local_matcher}
                      onChange={(e) => update({ profile: { ...p, local_matcher: e.target.value } })}
                    >
                      {matchers.data?.map((m) => (
                        <option key={m.id} value={m.id} disabled={!!learner && !m.supports_ppo}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Cooperation mechanism
                    <select
                      value={p.cross_mechanism}
                      onChange={(e) => update({ profile: { ...p, cross_mechanism: e.target.value } })}
                    >
                      {mechanisms.data?.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : (
                <div className="method-list">
                  {methods.map((m) => (
                    <label className={'method ' + (selected.includes(m.id) ? 'on' : '')} key={m.id}>
                      <input
                        type="checkbox"
                        checked={selected.includes(m.id)}
                        onChange={(e) =>
                          update({
                            algorithms: e.target.checked
                              ? [...selected, m.id]
                              : selected.filter((v) => v !== m.id),
                          })
                        }
                      />
                      <span>
                        <b>{m.name}</b>
                        <small>{m.description}</small>
                      </span>
                      <span className="tag">
                        {m.id === 'rl-capa' && p.mode === TARGET
                          ? 'DAPA'
                          : (spec.parameters[m.id]?.cross_mechanism ?? m.mechanism)}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              {selected.includes('ppo') && (
                <label>
                  Frozen checkpoint
                  <select
                    value={spec.models[modelKey] ?? ''}
                    onChange={(e) => update({ models: { [modelKey]: e.target.value } })}
                  >
                    <option value="">Choose a compatible checkpoint</option>
                    {checkpoint.map((m) => (
                      <option value={m.id} key={m.id}>
                        {m.name} · v{m.version}
                      </option>
                    ))}
                  </select>
                  {!checkpoint.length && (
                    <small>No matching weights. Register a model for the selected platforms.</small>
                  )}
                </label>
              )}
              {methods
                .filter((m) => selected.includes(m.id))
                .map((m) => (
                  <Params
                    key={m.id}
                    method={m}
                    mode={p.mode}
                    value={(mixed ? spec.parameters.mixed?.[m.id] : spec.parameters[m.id]) ?? {}}
                    change={(v) =>
                      update({
                        parameters: mixed
                          ? { mixed: { ...spec.parameters.mixed, [m.id]: v } }
                          : { ...spec.parameters, [m.id]: v },
                      })
                    }
                  />
                ))}
            </>
          )}
          {step === 3 && (
            <>
              <h2>Review & run</h2>
              <p>Each method and seed has an independent run and a saved configuration.</p>
              <ProfileSummary
                pairs={[
                  ['Name', spec.name],
                  ['Scope', modes[p.mode]],
                  ['Seeds', spec.seeds.join(', ')],
                  ['Couriers per platform', s.vehicles_per_platform],
                  ['Pickup / dropoff quota', s.pickups_per_platform + ' / ' + s.dropoffs_per_platform],
                  ['Radius / deadline', s.service_radius_km + ' km · ' + s.deadline_s + ' s'],
                  ['Frame interval', s.step_size_s + ' s'],
                  ['Revenue share', s.sharing_rate],
                ]}
              />
              {check.data
                ?.filter((r, i, a) => a.findIndex((c) => c.algorithm === r.algorithm) === i)
                .map((r) => (
                  <div key={r.algorithm} className="method">
                    <CircleCheck className="good" size={18} />
                    <span>
                      <b>{label(r.algorithm)}</b>
                      <small>
                        {mixed
                          ? Object.entries(p.platform_policies)
                              .map(([k, v]) => k + ' ' + label(String(v)))
                              .join(' · ')
                          : 'Matcher: ' + r.local_matcher}{' '}
                        · {r.cross_mechanism}
                      </small>
                    </span>
                  </div>
                ))}
              <details>
                <summary>Experiment JSON</summary>
                <pre>{JSON.stringify(spec, null, 2)}</pre>
              </details>
            </>
          )}
          <ErrorNotice error={message || check.error || submit.error} />
          <div className="between foot-actions">
            <Button
              variant="outline"
              onClick={() => {
                if (step) {
                  setStep(step - 1)
                  setMessage('')
                  check.reset()
                } else location.hash = 'experiments'
              }}
            >
              <ArrowLeft />
              {step ? 'Back' : 'Cancel'}
            </Button>
            <Button disabled={check.isPending || submit.isPending} onClick={advance}>
              {step === 3 ? (
                <>
                  <Play />
                  {submit.isPending ? 'Submitting…' : 'Run experiment'}
                </>
              ) : (
                <>
                  {check.isPending ? 'Validating…' : 'Continue'}
                  <ArrowRight />
                </>
              )}
            </Button>
          </div>
        </section>
        <aside className="panel preview">
          <div className="between">
            <h3>Scenario preview</h3>
            <Settings2 size={18} />
          </div>
          <div className="map-preview">
            {city && preview.data ? (
              <NetworkPreview data={preview.data} />
            ) : d?.spatial_preview ? (
              <NetworkPreview data={{ ...n, spatial_preview: d.spatial_preview }} />
            ) : s.dataset === 'synthetic' ? (
              <div className="synthetic">
                <i />
                <span>100 m</span>
                <i />
              </div>
            ) : (
              <div className="empty">
                {preview.isLoading ? 'Loading city preview…' : 'No map preview available'}
              </div>
            )}
          </div>
          {city && preview.data && <small>Overview from the saved city replay</small>}
          <h2>{d?.name}</h2>
          <p>
            {n?.name} · {n?.crs}
          </p>
          <ProfileSummary
            pairs={[
              ['Platforms', s.platforms],
              ['Window', s.window_start + ' – ' + s.window_end],
              ['Couriers', s.vehicles_per_platform * s.platforms],
              ['Scope', modes[p.mode]],
              ['Methods', selected.map(label).join(', ') || '—'],
              ['Runs', spec.algorithms.length * spec.seeds.length],
            ]}
          />
          {error ? (
            <ErrorNotice error={error} />
          ) : (
            <div className="valid">
              <CircleCheck size={17} />
              {step === 3 ? 'Configuration validated' : 'Inputs selected'}
            </div>
          )}
        </aside>
      </div>
    </>
  )
}

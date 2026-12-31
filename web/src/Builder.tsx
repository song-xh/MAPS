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
  Download,
} from 'lucide-react'
import { ALL, MIXED, TARGET, api, label, modes, post, type Dict, type Experiment } from './api'
import { NetworkPreview, type Open } from './Experiments'
import { Button, ErrorNotice, Loading } from './ui'

import {
  CityPresets,
  ScenarioFields,
  Workload,
  parseSeeds,
  useScenarioPreview,
  type CityPreset,
} from './ScenarioFields'
import { Allocation, initialAllocation } from './Allocation'
import './builder.css'

import { paymentName } from './api'
import { defaultQuestion, QuestionPicker } from './Research'
import { VariantBuilder, VariantReview, variantFactors, variantIssues, type Variant } from './VariantBuilder'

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
    vehicle_capacity: 3,
    speed_kmh: 72,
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
      ...initialAllocation(d),
      dataset: d.id,
      vehicle_capacity: d.id === 'synthetic' ? 3 : 30,
      network: d.network,
      platforms: d.platforms,
      sources: d.default_sources?.test ?? {},
      window_start: d.window_start,
      window_end: d.window_end,
      pickups_per_platform:
        d.schema === 'mapped-parcel-v2' ? 20 : d.format === 'csv' || d.format === 'parquet' ? 'all' : 10,
      dropoffs_per_platform:
        d.schema === 'mapped-parcel-v2'
          ? 5
          : d.format === 'csv' || d.format === 'parquet'
            ? 'all'
            : d.id === 'synthetic'
              ? 0
              : 2,
      vehicles_per_platform: city ? 10 : d.schema === 'mapped-parcel-v2' ? 5 : 2,
      service_radius_km: d.schema === 'mapped-parcel-v2' ? 4 : 10,
      deadline_s: d.id === 'synthetic' ? 60 : 720,
      step_size_s: d.id === 'synthetic' ? 30 : 20,
      ...d.suggestion?.scenario,
    },
  }
}
export const assetChanges = new BroadcastChannel('maps-assets')

export function useAssetSync() {
  const client = useQueryClient()
  useEffect(() => {
    function receive(event: MessageEvent<string>) {
      const id = event.data
      if (id) {
        const draft = JSON.parse(sessionStorage.getItem('draft') || 'null')?.scenario
        if (draft?.dataset === id || draft?.network === id) clearDraft()
        client.removeQueries({ queryKey: ['availability', id] })
      }
      for (const kind of ['datasets', 'networks']) {
        if (id) {
          client.setQueryData<Dict[]>([kind], (old) => old?.filter((d) => d.id !== id))
          client.removeQueries({ queryKey: [kind, id] })
        }
        void client.invalidateQueries({ queryKey: [kind] })
      }
    }
    assetChanges.addEventListener('message', receive)
    return () => assetChanges.removeEventListener('message', receive)
  }, [client])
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
                  <option key={x} value={x}>
                    {key === 'cross_mechanism' ? paymentName(x) : x}
                  </option>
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
                onChange={(e) => update(e.target.value === '' ? '' : e.target.valueAsNumber)}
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
export function clearDraft() {
  for (const k of ['draft', 'draftStep', 'draftSeeds']) sessionStorage.removeItem(k)
}
export function Builder({ onOpen }: { onOpen: Open }) {
  const [spec, setSpec] = useState<Dict>(() => {
    const draft =
      JSON.parse(sessionStorage.getItem('draft') || 'null') ??
      (location.hash === '#new/question'
        ? {
            ...base,
            question: defaultQuestion,
            algorithms: ['greedy', 'mra'],
            parameters: { greedy: { cross_mechanism: 'pool-random' } },
          }
        : base)
    const s = draft.scenario
    return {
      ...draft,
      scenario: {
        ...s,
        vehicle_capacity: s.vehicle_capacity ?? (s.dataset === 'synthetic' ? 3 : 30),
        speed_kmh: s.speed_kmh ?? 72,
      },
    }
  })
  const [seedText, setSeedText] = useState(sessionStorage.getItem('draftSeeds') ?? spec.seeds.join(', '))
  const [step, setStep] = useState(Math.min(2, Number(sessionStorage.getItem('draftStep'))))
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
    queryKey: ['scenario-presets'],
    queryFn: () => api<CityPreset[]>('/api/scenario-presets'),
  })
  const cityPreset = presets.data?.find((entry) => entry.spec.scenario.dataset === cityKey)
  const info = useScenarioPreview(s, d, spec.seeds)
  const preview = useQuery({
    queryKey: ['preview', cityKey],
    queryFn: () => api('/api/presets/' + cityKey + '/preview'),
    enabled: step === 0 && !!cityPreset?.replay_id,
    retry: false,
  })
  const methods = (alg.data ?? []).filter((m) => m.modes.includes(p.mode))
  const selected: string[] = mixed
    ? [...new Set(Object.values(p.platform_policies) as string[])]
    : spec.algorithms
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
      clearDraft()
      onOpen(e.runs[0].id)
    },
  })
  const sample = useMutation({
    mutationFn: () => post<Dict>('/api/sample'),
    onSuccess: async (data) => {
      assetChanges.postMessage('')
      await Promise.all(['datasets', 'networks'].map((k) => query.invalidateQueries({ queryKey: [k] })))
      chooseDataset(data)
    },
  })
  useEffect(() => {
    if (ds.data && !d) {
      setStep(0)
      clearDraft()
      return
    }
    sessionStorage.setItem('draft', JSON.stringify(spec))
    sessionStorage.setItem('draftStep', String(step))
    sessionStorage.setItem('draftSeeds', seedText)
  }, [spec, step, seedText, ds.data, d])
  useEffect(() => {
    const top = document.querySelector('.steps')
    if (step && top) top.scrollIntoView({ block: 'start' })
  }, [step])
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
          mixed: Object.fromEntries(
            Object.entries(next.parameters.mixed).filter(([name]) => used.includes(name)),
          ),
        }
      }
    } else {
      if (!next.algorithms.includes('ppo')) next.models = {}
      next.parameters = Object.fromEntries(
        Object.entries(next.parameters).filter(([id]) => next.algorithms.includes(id)),
      )
    }
    setSpec(next)
    setMessage('')
    check.reset()
    submit.reset()
  }
  function scenario(v: Dict) {
    if ('platforms' in v)
      update({
        scenario: { ...s, ...v },
        profile: { ...p, primary_platform: 'P1', platform_policies: mixed ? lineup(+v.platforms) : {} },
        models: {},
      })
    else update({ scenario: { ...s, ...v } })
  }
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
    replaceScenario(fromDataset(dataset).scenario)
  }
  function replaceScenario(scenario: Dict, name = spec.name) {
    const policies = mixed ? lineup(scenario.platforms) : {}
    const primary = Number(p.primary_platform.slice(1)) <= scenario.platforms ? p.primary_platform : 'P1'
    update({
      name,
      scenario,
      profile: { ...p, primary_platform: primary, platform_policies: policies },
      models: mixed || s.platforms === scenario.platforms ? spec.models : {},
    })
  }
  function applyPreset(preset: Dict, full: boolean) {
    const generatedName =
      !spec.name.trim() ||
      spec.name === base.name ||
      presets.data?.some((entry) => entry.spec.name === spec.name)
    const name = generatedName ? preset.name : spec.name
    if (full) {
      setSeedText(preset.seeds.join(', '))
      update({ ...preset, name, question: spec.question, variants: preset.variants })
    } else {
      replaceScenario(preset.scenario, name)
    }
    setStep(1)
  }
  function profile(mode: string) {
    const compatible = selected.filter((k) => methods.find((m) => m.id === k)?.modes.includes(mode))
    const retain = !mixed && mode !== MIXED && compatible.length > 0
    update({
      profile: { ...base.profile, mode, platform_policies: mode === MIXED ? lineup(s.platforms) : {} },
      algorithms: retain ? compatible : [mode === MIXED ? 'mixed' : 'greedy'],
      models: {},
      parameters: {},
    })
  }
  function mechanism(method: Dict): string {
    if (method.id === 'rl-capa' && p.mode === TARGET) return 'dapa'
    const id = spec.parameters[method.id]?.cross_mechanism ?? method.mechanism
    return id === 'pool-random-fixed' ? 'pool-random' : id
  }
  const selectedMethods = selected.map((id) => methods.find((m) => m.id === id)).filter((m): m is Dict => !!m)
  const groups = new Set(selectedMethods.map(mechanism))
  const otherGroups = new Set(selectedMethods.filter((m) => m.id !== 'greedy').map(mechanism))
  const alignWith =
    otherGroups.size === 1 && p.mode === ALL && selected.includes('greedy') && groups.size > 1
      ? [...otherGroups][0]
      : null
  const comparable = alignWith && ['paper', 'regional-fixed', 'pool-random'].includes(alignWith)
  const methodName = (key: string) => methods.find((m) => m.id === key)?.name ?? label(key)
  const names = selected.map(methodName)
  const variants: Variant[] = spec.variants ?? []
  const controlled = variants.length > 0
  const combinations = spec.algorithms.length + variants.length
  const runs = combinations * spec.seeds.length
  const factors = variantFactors(
    spec,
    selectedMethods,
    methods,
    checkpoint,
    matchers.data ?? [],
    mechanisms.data ?? [],
  )
  const issues = variantIssues(variants, factors)
  const variantError = issues.find((issue) => issue.name || issue.factor || issue.value)
  const model = checkpoint.find((m) => m.id === spec.models[modelKey])
  const basicError =
    spec.question && !spec.question.text.trim()
      ? 'Enter a research question or select Free experiment.'
      : !spec.name.trim()
        ? 'Name this experiment.'
        : !d?.available || !n?.available
          ? 'Select available assets.'
          : d.network !== s.network
            ? 'The dataset is bound to a different road network.'
            : ''
  const scenarioError = Object.values(info.errors)[0]
  const dapaError = selected.includes('rl-capa') && p.mode === TARGET && s.sharing_rate > 0.7
  const modelError = dapaError
    ? 'DAPA requires a revenue share of 0.7 or less. Adjust Scenario settings.'
    : !selected.length
      ? 'Choose at least one method.'
      : selected.some((id) => !methods.some((m) => m.id === id))
        ? 'Choose methods available for this evaluation scope.'
        : selected.includes('ppo') && !checkpoint.some((m) => m.id === spec.models[modelKey])
          ? 'Select a compatible model.'
          : ''
  const error = basicError || (step > 0 ? scenarioError : '') || (step > 1 ? modelError : '')
  async function advance() {
    const issue = error || (step > 1 && (variantError?.name || variantError?.factor || variantError?.value))
    if (issue) {
      setMessage(issue)
      document.querySelector<HTMLElement>('.form-panel [aria-invalid=true]')?.focus()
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
  if (
    ds.isLoading ||
    nets.isLoading ||
    alg.isLoading ||
    models.isLoading ||
    matchers.isLoading ||
    mechanisms.isLoading
  )
    return <Loading />
  function changeParams(id: string, v: Dict) {
    update({
      parameters: mixed ? { mixed: { ...spec.parameters.mixed, [id]: v } } : { ...spec.parameters, [id]: v },
    })
  }
  function form(m: Dict) {
    const show = Object.values<Dict>(m.schema?.properties ?? {}).some(
      (f) => !f.modes || f.modes.includes(p.mode),
    )
    if (!show) return null
    return (
      <fieldset key={m.id} className="study-schema">
        <legend>{m.name} parameters</legend>
        <Params
          method={m}
          mode={p.mode}
          value={(mixed ? spec.parameters.mixed?.[m.id] : spec.parameters[m.id]) ?? {}}
          change={(v) => changeParams(m.id, v)}
        />
      </fieldset>
    )
  }
  const steps = ['Data & network', 'Scenario', 'Algorithms', 'Review']
  const presetPicker = (
    <CityPresets
      city={cityKey}
      choices={presets.data}
      error={presets.error}
      datasets={ds.data ?? []}
      networks={nets.data ?? []}
      openReplay={onOpen}
      apply={applyPreset}
    />
  )
  return (
    <>
      <div className="page-head between">
        <h1>New experiment</h1>
        <span className="study-run-count">
          {combinations} {controlled ? 'combinations' : combinations === 1 ? 'method' : 'methods'} ×{' '}
          {spec.seeds.length} {spec.seeds.length === 1 ? 'seed' : 'seeds'}{' '}
          <strong>
            {runs} {runs === 1 ? 'run' : 'runs'}
          </strong>
        </span>
      </div>
      <div className="steps">
        {steps.map((title, i) => (
          <button
            key={title}
            aria-current={i === step ? 'step' : undefined}
            disabled={i > step || check.isPending || submit.isPending}
            onClick={() => {
              setStep(i)
              setMessage('')
              check.reset()
            }}
            className={i <= step ? 'on' : ''}
          >
            <span>{i < step ? <Check size={16} /> : i + 1}</span>
            {title}
          </button>
        ))}
      </div>
      <div className="builder">
        <section className="panel form-panel">
          <ErrorNotice
            error={
              ds.error ||
              nets.error ||
              alg.error ||
              models.error ||
              matchers.error ||
              mechanisms.error ||
              sample.error
            }
          />
          {step === 0 && (
            <>
              <div className="between">
                <h2>Data & network</h2>
                {presetPicker}
              </div>
              <QuestionPicker question={spec.question} update={(question) => update({ question })} />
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
                          : (a.days?.length
                              ? a.days.length + (a.days.length === 1 ? ' day' : ' days')
                              : a.platforms + ' platforms') +
                            ' · ' +
                            (a.builtin ? 'Built-in' : 'User imported · v' + a.version)}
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
                  Linked road network
                  <input readOnly value={n ? n.name + ' · v' + n.version : 'Network unavailable'} />
                </label>
                <label>
                  Data split
                  <select
                    disabled={d?.splits.length === 1}
                    value={s.split}
                    onChange={(e) =>
                      scenario({
                        split: e.target.value,
                        sources: d?.default_sources?.[e.target.value] ?? {},
                        platforms: d?.platforms,
                        weights: {},
                        allocation: null,
                      })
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
              <small>
                Orders are matched to this road network. To use another, import the orders against it in Data
                Center.
              </small>
              {d && d.id !== 'synthetic' && (
                <Allocation d={d} s={s} change={scenario} platforms={platforms} daily={info.daily} />
              )}
              {d?.suggestion && (
                <div className="between supply-suggestion">
                  <span>
                    <b>
                      Suggested window · {d.suggestion.scenario.window_start}–
                      {d.suggestion.scenario.window_end}
                    </b>
                    <small>{d.suggestion.reason}</small>
                  </span>
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => replaceScenario(d.suggestion.scenario)}
                  >
                    Reset to suggestion
                  </button>
                </div>
              )}
              {info.errors.sample && <ErrorNotice error={info.errors.sample} />}
            </>
          )}
          {step === 1 && d && (
            <ScenarioFields
              key={s.dataset}
              presets={presetPicker}
              s={s}
              p={p}
              d={d}
              info={info}
              platforms={platforms}
              seeds={seedText}
              setSeeds={(text) => {
                setSeedText(text)
                update({ seeds: parseSeeds(text) })
              }}
              update={update}
              change={scenario}
              profile={profile}
            />
          )}
          {step === 2 && (
            <>
              <div className="between">
                <h2>
                  {controlled ? 'Baseline & variants' : mixed ? 'Platform lineup' : 'Select algorithms'}
                </h2>
                <a href="#algorithms" className="text-link">
                  <Plus size={16} />
                  Register
                </a>
              </div>
              <VariantBuilder
                rows={variants}
                factors={factors}
                issues={issues}
                baseline={mixed ? 'lineup' : selected.length === 1 ? names[0] : ''}
                change={(rows) => update({ variants: rows.length ? rows : undefined })}
              />
              {!mixed && selectedMethods.length > 1 && (
                <div className={'study-comparison ' + (groups.size === 1 ? 'matched' : 'separate')}>
                  <div>
                    <b>{groups.size === 1 ? 'Paired comparison' : groups.size + ' comparison groups'}</b>
                    <p>
                      {groups.size === 1
                        ? 'Baseline is ' + names[0] + '. Differences use the same successful seeds.'
                        : 'Different cooperation mechanisms have separate statistics.'}
                    </p>
                  </div>
                  {comparable && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => changeParams('greedy', { cross_mechanism: alignWith })}
                    >
                      Match Greedy to {methodName(selected.find((k) => k !== 'greedy')!)}
                    </Button>
                  )}
                  {groups.size === 1 && (
                    <label>
                      Baseline
                      <select
                        value={selected[0]}
                        onChange={(e) =>
                          update({
                            algorithms: [e.target.value, ...selected.filter((v) => v !== e.target.value)],
                          })
                        }
                      >
                        {selected.map((id) => (
                          <option key={id} value={id}>
                            {methodName(id)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
              {mixed && controlled && <h3>Baseline lineup</h3>}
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
                          <option
                            key={m.id}
                            disabled={m.id === 'ppo' && !!learner && learner !== k}
                            value={m.id}
                          >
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
              ) : controlled ? (
                <>
                  <label>
                    Baseline algorithm
                    <select
                      value={selected[0] ?? ''}
                      onChange={(e) => update({ algorithms: [e.target.value] })}
                    >
                      {!selectedMethods.length && <option value="">Select an algorithm</option>}
                      {methods.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} · {paymentName(mechanism(m))}
                          {m.future_orders ? ' · Future orders' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selectedMethods.map(form)}
                </>
              ) : (
                <div className="method-list">
                  {methods.map((m) => (
                    <div key={m.id} className={'study-method ' + (selected.includes(m.id) ? 'chosen' : '')}>
                      <label className={'method ' + (selected.includes(m.id) ? 'on' : '')}>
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
                          {m.future_orders && <span className="tag warn">Future orders</span>}
                          <small>{m.description}</small>
                        </span>
                        <span className="tag">{paymentName(mechanism(m))}</span>
                      </label>
                      {selected.includes(m.id) && form(m)}
                    </div>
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
              {mixed && selectedMethods.map(form)}
              {selected
                .filter((id) => !methods.some((m) => m.id === id))
                .map((id) => (
                  <div key={id} className="between notice">
                    <span>{id} is unavailable in this scope.</span>
                    {!mixed && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => update({ algorithms: selected.filter((k) => k !== id) })}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                ))}
            </>
          )}
          {step === 3 && (
            <>
              <div className="between">
                <h2>Review & run</h2>
                <a
                  className="file"
                  download="experiment.json"
                  href={
                    'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(spec, null, 2))
                  }
                >
                  <Download size={15} /> Save spec
                </a>
              </div>
              {controlled && (
                <section className="study-horizon">
                  <div className="between">
                    <b>
                      {combinations} combinations · {runs} runs
                    </b>
                    <span>
                      {variants.length} {variants.length === 1 ? 'comparison' : 'comparisons'} with Baseline
                    </span>
                  </div>
                  Each variant is paired with Baseline on shared seeds. These comparisons are separate from
                  algorithm rankings.
                </section>
              )}
              <ProfileSummary
                pairs={[
                  ['Name', spec.name],
                  ...(spec.question
                    ? ([
                        ['Question', spec.question.text],
                        ['Metric / scope', [spec.question.metric, spec.question.scope].join(' · ')],
                      ] as [string, string][])
                    : []),
                  ['Dataset', d?.name + ' · v' + d?.version + ' · ' + s.split],
                  ['Road network', n?.name + ' · v' + n?.version],
                  ['Scope', modes[p.mode] + (p.mode === TARGET ? ' · ' + p.primary_platform : '')],
                  ['Seeds', spec.seeds.join(', ')],
                  ['Arrival window', s.window_start + ' – ' + s.window_end + ' ' + (d?.timezone ?? '')],
                  ...(Object.keys(s.sources).length
                    ? [
                        [
                          'Source days',
                          platforms
                            .map(
                              (k) =>
                                k + ' ' + s.sources[k] + (s.weights?.[k] ? ' (' + s.weights[k] + '%)' : ''),
                            )
                            .join(' · '),
                        ] as [string, string],
                      ]
                    : []),
                  ...(s.allocation === 'weighted'
                    ? [['Partition seed', s.partition_seed ?? 42] as [string, number]]
                    : []),
                  [
                    controlled ? 'Baseline fleet per platform' : 'Fleet per platform',
                    s.vehicles_per_platform +
                      ' couriers · ' +
                      s.vehicle_capacity +
                      ' units each · ' +
                      s.speed_kmh +
                      ' km/h',
                  ],
                  [
                    'Pickup / dropoff limits per platform',
                    s.pickups_per_platform + ' / ' + s.dropoffs_per_platform,
                  ],
                  [
                    controlled ? 'Baseline radius / deadline' : 'Radius / deadline',
                    s.service_radius_km + ' km · ' + s.deadline_s + ' s',
                  ],
                  ['Frame interval', s.step_size_s + ' s'],
                  [controlled ? 'Baseline revenue share' : 'Revenue share', s.sharing_rate],
                  ...(model
                    ? [
                        [
                          controlled ? 'Baseline checkpoint' : 'Checkpoint',
                          model.name + ' · v' + model.version,
                        ] as [string, string],
                      ]
                    : []),
                ]}
              />
              {groups.size > 1 && !mixed && (
                <div className="notice">
                  {groups.size} comparison groups. Paired statistics only compare methods with the same
                  cooperation mechanism.
                </div>
              )}
              {spec.question && (
                <p className="notice">
                  {combinations < 2
                    ? 'A second method with recorded actions is needed to find pool disagreements.'
                    : 'Inspect every method at the same decision time. Only explicit differences in pool actions trigger navigation.'}
                </p>
              )}
              {check.data
                ?.filter((r) => r.seed === spec.seeds[0])
                .map((r) => (
                  <div key={controlled ? r.variant_id : r.algorithm} className="method">
                    <CircleCheck className="good" size={18} />
                    <span>
                      <b>
                        {controlled && r.variant_name + ' · '}
                        {methodName(r.algorithm)} · v{r.algorithm_version}
                      </b>
                      {controlled && <VariantReview run={r} factors={factors} />}
                      {mixed && (
                        <small>
                          {Object.entries<string>(r.platform_policies)
                            .map(([k, v]) => k + ' ' + methodName(v) + ' v' + r.policy_versions[v])
                            .join(' · ')}
                        </small>
                      )}
                      <small>
                        Matcher · {r.local_matcher} · {paymentName(r.cross_mechanism)}
                      </small>
                      {controlled && r.model && (
                        <small>
                          Checkpoint · {checkpoint.find((m) => m.id === r.model)?.name} · v{r.model_version}
                        </small>
                      )}
                      {r.future_orders && <small>Uses future orders</small>}
                      <small>
                        Evidence ·{' '}
                        {mixed
                          ? 'Platform actions, shared matching and settlement'
                          : methods.find((m) => m.id === r.algorithm)?.evidence}
                      </small>
                      {Object.keys(r.params ?? {}).length > 0 && (
                        <small>
                          {Object.entries(r.params)
                            .filter(([, v]) => !mixed || Object.keys(v as Dict).length > 0)
                            .map(
                              ([k, v]) =>
                                k.replaceAll('_', ' ') +
                                ' = ' +
                                (typeof v === 'object' ? JSON.stringify(v) : v),
                            )
                            .join(' · ')}
                        </small>
                      )}
                    </span>
                  </div>
                ))}
              <details>
                <summary>Experiment JSON</summary>
                <pre>{JSON.stringify(spec, null, 2)}</pre>
              </details>
            </>
          )}
          <div className="study-actions">
            <ErrorNotice error={check.error || submit.error || (step === 1 ? undefined : message)} />
            <div className="between foot-actions">
              <Button
                variant="outline"
                onClick={() => {
                  if (step) {
                    setStep(step - 1)
                    setMessage('')
                    check.reset()
                  } else {
                    clearDraft()
                    location.hash = 'experiments'
                  }
                }}
              >
                <ArrowLeft />
                {step ? 'Back' : 'Cancel'}
              </Button>
              <small>Step {step + 1} of 4</small>
              <Button
                disabled={check.isPending || submit.isPending || (step > 0 && info.loading)}
                onClick={advance}
              >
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
          </div>
        </section>
        <aside className="panel preview">
          <div className="between">
            <h3>{controlled ? 'Baseline preview' : 'Scenario preview'}</h3>
            <Settings2 size={18} />
          </div>
          {step === 0 && (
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
          )}
          {step === 0 && city && preview.data && <small>Overview from the saved city replay</small>}
          <h2>{d?.name}</h2>
          <p>
            {n?.name} · {n?.crs}
          </p>
          {d && (step > 0 || s.dataset !== 'synthetic') && <Workload info={info} d={d} s={s} p={p} />}
          <ProfileSummary
            pairs={[
              ['Platforms', s.platforms || '—'],
              ...(step === 0
                ? [['Arrival window', s.window_start + ' – ' + s.window_end] as [string, string]]
                : []),
              [
                'Couriers',
                Number.isInteger(s.vehicles_per_platform) && s.vehicles_per_platform > 0
                  ? s.vehicles_per_platform * s.platforms
                  : '—',
              ],
              ['Scope', modes[p.mode] + (p.mode === TARGET ? ' · ' + p.primary_platform : '')],
              [controlled ? 'Baseline' : 'Methods', names.join(', ') || '—'],
              ...(controlled ? [['Combinations', combinations] as [string, number]] : []),
              ['Runs', runs],
            ]}
          />
          {error ? (
            <ErrorNotice error={error} />
          ) : step === 3 && check.data ? (
            <div className="valid">
              <CircleCheck size={17} />
              Configuration validated
            </div>
          ) : null}
        </aside>
      </div>
    </>
  )
}

import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, CheckCircle2, CirclePlay, Cpu, FileText, Square } from 'lucide-react'
import { ALL, MIXED, api, modes, paymentName, post, shortDate, type Dict } from './api'
import { Params, base, fromDataset, useAssets } from './Builder'
import { rules } from './ScenarioFields'
import type { Create } from './Experiments'
import { Button, ErrorNotice, Loading, Status } from './ui'
import { t, messageText } from './i18n'

const endpoint = '/api/training'
const busy = (job: Dict) => job.status === 'queued' || job.status === 'running'
const platforms = (count: number) => Array.from({ length: count }, (_, i) => 'P' + (i + 1))
const total = (s: Dict) => Object.values<Dict>(s.sample_counts).reduce((n, v) => n + v.pickup + v.dropoff, 0)
function sourceDefaults(dataset: Dict, scenario: Dict) {
  const ids = platforms(scenario.platforms)
  const sources: string[] = dataset.sources ?? []
  const fixed = dataset.schema === 'mapped-parcel-v1'
  const evalSources = scenario.sources ?? {}
  const used = new Set(Object.values(evalSources))
  const other = sources.find((day) => !used.has(day))
  const training: Dict = { window_start: scenario.window_start, window_end: scenario.window_end, sources: {} }
  if (!fixed && dataset.id !== 'synthetic') {
    for (const id of ids) training.sources[id] = dataset.default_sources?.train?.[id] ?? other ?? sources[0]
  }
  return training
}

function TrainingForm({
  method,
  methods,
  ds,
  networks,
  matchers,
  mechanisms,
}: {
  method: Dict
  methods: Dict[]
  ds: Dict[]
  networks: Dict[]
  matchers: Dict[]
  mechanisms: Dict[]
}) {
  const draft = new URLSearchParams(location.hash.split('?')[1]).has('draft')
    ? JSON.parse(sessionStorage.getItem('draft') ?? 'null')
    : null
  const [sc, setScenario] = useState<Dict>(draft?.scenario ?? base.scenario)
  const asset = ds.find((d) => d.id === sc.dataset)
  const dataset = asset ?? { id: sc.dataset, name: sc.dataset }
  const network = networks.find((n) => n.id === sc.network)
  const [source, setSource] = useState<Dict>(() => sourceDefaults(dataset, sc))
  const [name, setName] = useState(draft?.name ?? method.name + ' · ' + dataset.name)
  const [seed, setSeed] = useState(draft?.seeds?.[0] ?? 11)
  const [episodes, setEpisodes] = useState(Math.max(4, sc.platforms))
  const [device, setDevice] = useState('cpu')
  const [params, setParams] = useState<Dict>({})
  const [profile, setProfile] = useState<Dict>(() =>
    draft?.profile
      ? {
          ...draft.profile,
          local_matcher: draft.parameters?.[method.id]?.local_matcher ?? draft.profile.local_matcher,
        }
      : { ...base.profile, mode: method.modes.includes(ALL) ? ALL : MIXED },
  )
  const [review, setReview] = useState<Dict>()
  const ids = platforms(sc.platforms)
  const mixed = profile.mode === MIXED
  const learner = ids.includes(profile.learner_platform) ? profile.learner_platform : 'P1'
  const fixed = dataset.schema === 'mapped-parcel-v1'
  const synthetic = dataset.id === 'synthetic'
  const supported = dataset.available && (!dataset.builtin || dataset.splits.includes('train'))
  const opponents = methods.filter((m) => m.modes.includes(MIXED) && !m.needs_model)
  const policies = mixed
    ? Object.fromEntries(
        ids.map((id) => {
          const current = profile.platform_policies[id]
          return [
            id,
            id === learner ? method.id : opponents.some((m) => m.id === current) ? current : 'localsum',
          ]
        }),
      )
    : {}
  function applicable(values: Dict, schema: Dict) {
    return Object.fromEntries(
      Object.entries(values).filter(([k]) => {
        const modes = schema.properties[k]?.modes
        return !modes || modes.includes(profile.mode)
      }),
    )
  }
  const usedParams = draft?.parameters?.[mixed ? 'mixed' : method.id] ?? {}
  const evaluation_parameters = mixed
    ? Object.fromEntries(Object.entries(usedParams).filter(([k]) => Object.values(policies).includes(k)))
    : applicable(usedParams, method.schema)
  const localMatcher = matchers.find((m) => m.id === profile.local_matcher)
  const matcherId = method.id === 'ppo' && !localMatcher?.supports_ppo ? 'greedy' : profile.local_matcher
  const spec = {
    name,
    algorithm: method.id,
    parameters: applicable(params, method.training_schema),
    evaluation_parameters,
    seed,
    device,
    episodes,
    scenario: { ...sc, ...source, split: 'train' },
    evaluation: { ...sc, split: 'test' },
    profile: {
      ...profile,
      local_matcher: matcherId,
      learner_platform: learner,
      platform_policies: policies,
      cross_mechanism: mixed ? profile.cross_mechanism : 'paper',
    },
  }
  const validate = useMutation({
    mutationFn: () => post(endpoint + '/validate', spec),
    onSuccess: (data) => {
      setReview(data)
      window.scrollTo(0, 0)
    },
  })
  const qc = useQueryClient()
  const submit = useMutation({
    mutationFn: () => post(endpoint, spec),
    onSuccess: async (job) => {
      await qc.invalidateQueries({ queryKey: ['training'] })
      location.hash = 'algorithms/training/' + job.id
    },
  })
  function chooseDataset(d: Dict) {
    const next = fromDataset(d).scenario
    if (name === method.name + ' · ' + dataset.name) setName(method.name + ' · ' + d.name)
    setScenario(next)
    setSource(sourceDefaults(d, next))
    setEpisodes((n) => Math.max(n, next.platforms))
  }
  function resize(count: number) {
    function fit(sources: Dict) {
      return synthetic || fixed
        ? {}
        : Object.fromEntries(platforms(count).map((id) => [id, sources[id] ?? sources.P1]))
    }
    setScenario({
      ...sc,
      platforms: count,
      sources: fit(sc.sources),
      weights: {},
      ...(!synthetic && { allocation: fixed ? 'original' : 'weighted' }),
    })
    setSource({ ...source, sources: fit(source.sources) })
    if (!mixed && method.id === 'ppo') setEpisodes((n) => Math.max(n, count))
  }
  if (!asset)
    return (
      <ErrorNotice
        error={t('The dataset is no longer available. Choose a different dataset in the experiment draft.')}
      />
    )
  function role(training: boolean) {
    const roleName = training ? 'Training' : 'Evaluation'
    const item = training ? source : sc
    const change = (v: Dict) => (training ? setSource({ ...source, ...v }) : setScenario({ ...sc, ...v }))
    const days: string[] = dataset.builtin
      ? [...new Set<string>(Object.values(dataset.default_sources?.[training ? 'train' : 'test'] ?? {}))]
      : (dataset.sources ?? [])
    return (
      <section className="tr-role" key={roleName}>
        <h3>{t(training ? 'Training source' : 'Reserved evaluation')}</h3>
        {synthetic || fixed ? (
          <small>{t(synthetic ? 'Generated independently for this split' : 'Fixed source platforms')}</small>
        ) : (
          <>
            {days.length > 0 && (
              <label>
                {t('Day for all platforms')}
                <select
                  aria-label={t(roleName) + ' · ' + t('Day for all platforms')}
                  value={new Set(Object.values(item.sources)).size === 1 ? item.sources.P1 : ''}
                  onChange={(e) =>
                    change({ sources: Object.fromEntries(ids.map((k) => [k, e.target.value])) })
                  }
                >
                  <option disabled value="">
                    {t('Individual sources')}
                  </option>
                  {days.map((day) => (
                    <option key={day}>{day}</option>
                  ))}
                </select>
              </label>
            )}
            <details>
              <summary>{t('Per-platform sources')}</summary>
              {ids.map((id) => (
                <label key={id}>
                  {id}
                  <select
                    aria-label={t(roleName) + ' · ' + id}
                    value={item.sources[id] ?? ''}
                    onChange={(e) => change({ sources: { ...item.sources, [id]: e.target.value } })}
                  >
                    {days.map((day) => (
                      <option key={day}>{day}</option>
                    ))}
                  </select>
                </label>
              ))}
            </details>
          </>
        )}
        <div className="form-grid">
          {['window_start', 'window_end'].map((k) => (
            <label key={k}>
              {t(k === 'window_start' ? 'Start' : 'End')}
              <input
                aria-label={t(roleName) + ' · ' + t(k === 'window_start' ? 'Start' : 'End')}
                value={item[k]}
                placeholder="HH:MM"
                onChange={(e) => change({ [k]: e.target.value })}
              />
            </label>
          ))}
        </div>
      </section>
    )
  }
  if (review)
    return (
      <div className="tr-page">
        <section className="panel form-panel">
          <h2>
            {t('Review training')} · {name}
          </h2>
          <small>
            {method.name} · {t(modes[profile.mode])} · {episodes} {t('episodes')} · {device.toUpperCase()} ·{' '}
            {t('Seed')} {seed}
          </small>
          <TrainingSources validation={review} />
          <p className="notice">
            {t(
              'All episodes use the same prepared orders and opening fleet. Episode seeds vary. Evaluation orders are held out.',
            )}
          </p>
          <details>
            <summary>{t('Effective training parameters')}</summary>
            <pre>{JSON.stringify(review.parameters, null, 2)}</pre>
          </details>
          <ErrorNotice error={submit.error} />
          <div className="between">
            <Button
              variant="outline"
              disabled={submit.isPending}
              onClick={() => {
                setReview(undefined)
                submit.reset()
              }}
            >
              <ArrowLeft />
              {t('Edit settings')}
            </Button>
            <Button disabled={submit.isPending} onClick={() => submit.mutate()}>
              <CirclePlay />
              {t('Start training')}
            </Button>
          </div>
        </section>
      </div>
    )
  return (
    <form
      className="tr-form tr-page"
      onSubmit={(e) => {
        e.preventDefault()
        validate.mutate()
      }}
      onChange={() => {
        validate.reset()
      }}
    >
      <fieldset disabled={validate.isPending} className="panel form-panel">
        <div className="between">
          <h2>
            {t('Train')} · {method.name}
          </h2>
          <span className="tag">{method.framework}</span>
        </div>
        <div className="form-grid tr-identity">
          <label>
            {t('Training name')}
            <input required value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            {t('Dataset')}
            <select
              value={dataset.id}
              onChange={(e) => chooseDataset(ds.find((d) => d.id === e.target.value)!)}
            >
              {ds.map((d) => (
                <option key={d.id} value={d.id} disabled={!d.available}>
                  {d.name} · v{d.version}
                </option>
              ))}
            </select>
          </label>
        </div>
        {supported ? (
          <small>
            {network?.name} · {dataset.timezone ?? dataset.crs}
            {!dataset.builtin && ' · ' + t('Use separate days or non-overlapping windows.')}
          </small>
        ) : (
          <p role="alert" className="notice">
            {t('This dataset has no available training split.')}
          </p>
        )}
        {supported && (
          <div className="tr-sources">
            {role(true)}
            {role(false)}
          </div>
        )}
        <h3>{t('Shared scenario')}</h3>
        <div className="form-grid study-triple">
          <label>
            {t('Platforms')}
            <select value={sc.platforms} disabled={fixed} onChange={(e) => resize(+e.target.value)}>
              {Array.from({ length: 15 }, (_, i) => (
                <option key={i}>{i + 2}</option>
              ))}
            </select>
          </label>
          {Object.entries(rules)
            .filter(([k]) => k !== 'platforms')
            .map(([k, [title, min, max, decimal]]) => (
              <label key={k}>
                {t(title)}
                <input
                  type="number"
                  min={min}
                  max={max}
                  step={decimal ? 'any' : 1}
                  required={sc[k] !== 'all'}
                  placeholder={sc[k] === 'all' ? t('All') : ''}
                  value={sc[k] === 'all' ? '' : sc[k]}
                  onChange={(e) =>
                    setScenario({
                      ...sc,
                      [k]:
                        e.target.value === ''
                          ? !synthetic && (k === 'pickups_per_platform' || k === 'dropoffs_per_platform')
                            ? 'all'
                            : ''
                          : e.target.valueAsNumber,
                    })
                  }
                />
              </label>
            ))}
          <label>
            {t('Frame interval (s)')}
            <select
              value={sc.step_size_s}
              onChange={(e) => setScenario({ ...sc, step_size_s: +e.target.value })}
            >
              {[10, 15, 20, 30, 60].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        </div>
        {!synthetic && !fixed && (
          <details>
            <summary>{t('Platform allocation')}</summary>
            <label>
              {t('Order ownership')}
              <select
                value={sc.allocation ?? 'original'}
                onChange={(e) =>
                  setScenario({
                    ...sc,
                    allocation: e.target.value === 'original' && dataset.builtin ? null : e.target.value,
                    weights: {},
                  })
                }
              >
                {sc.platforms === dataset.platforms &&
                  (dataset.builtin ||
                    (!dataset.stats?.unowned_rows &&
                      Object.keys(dataset.platform_map ?? {}).length === dataset.platforms)) && (
                    <option value="original">
                      {t(dataset.builtin ? 'City preset' : 'Source platforms')}
                    </option>
                  )}
                <option value="weighted">{t('Split by day')}</option>
              </select>
            </label>
            {sc.allocation === 'weighted' && (
              <div className="form-grid study-triple">
                <label>
                  {t('Partition seed')}
                  <input
                    type="number"
                    min={0}
                    required
                    value={sc.partition_seed ?? 42}
                    onChange={(e) => setScenario({ ...sc, partition_seed: +e.target.value })}
                  />
                </label>
                {ids.map((p) => (
                  <label key={p}>
                    {p} · {t('Share (%)')}
                    <input
                      type="number"
                      step="any"
                      min="0.01"
                      max="100"
                      value={sc.weights?.[p] ?? ''}
                      placeholder={t('Equal')}
                      onChange={(e) => {
                        const weights = { ...sc.weights }
                        if (e.target.value) weights[p] = +e.target.value
                        else delete weights[p]
                        setScenario({ ...sc, weights })
                      }}
                    />
                  </label>
                ))}
              </div>
            )}
          </details>
        )}
      </fieldset>
      <fieldset disabled={validate.isPending} className="panel form-panel tr-config">
        <h2>{t('Training settings')}</h2>
        <label>
          {t('Evaluation scope')}
          <select value={profile.mode} onChange={(e) => setProfile({ ...profile, mode: e.target.value })}>
            {method.modes
              .filter((m: string) => m === ALL || m === MIXED)
              .map((m: string) => (
                <option key={m} value={m}>
                  {t(modes[m])}
                </option>
              ))}
          </select>
        </label>
        {mixed && (
          <>
            <label>
              {t('Learning platform')}
              <select
                value={learner}
                onChange={(e) => setProfile({ ...profile, learner_platform: e.target.value })}
              >
                {ids.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </select>
            </label>
            {ids
              .filter((p) => p !== learner)
              .map((p) => (
                <label key={p}>
                  {p} · {t('Pool policy')}
                  <select
                    value={policies[p]}
                    onChange={(e) =>
                      setProfile({
                        ...profile,
                        platform_policies: { ...profile.platform_policies, [p]: e.target.value },
                      })
                    }
                  >
                    {opponents.map((m) => (
                      <option value={m.id} key={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            <label>
              {t('Cooperation mechanism')}
              <select
                value={profile.cross_mechanism}
                onChange={(e) => setProfile({ ...profile, cross_mechanism: e.target.value })}
              >
                {mechanisms.map((m) => (
                  <option key={m.id} value={m.id}>
                    {paymentName(m.id)}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {(mixed || method.id === 'ppo') && (
          <label>
            {t('Local matcher')}
            <select
              value={matcherId}
              onChange={(e) => setProfile({ ...profile, local_matcher: e.target.value })}
            >
              {matchers
                .filter((m) => m.supports_ppo || method.id !== 'ppo')
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        <div className="form-grid">
          <label>
            {t('Episodes')}
            <input
              required
              type="number"
              min={!mixed && method.id === 'ppo' ? sc.platforms : 1}
              value={episodes}
              onChange={(e) => setEpisodes(+e.target.value)}
            />
          </label>
          <label>
            {t('Training seed')}
            <input required type="number" min={0} value={seed} onChange={(e) => setSeed(+e.target.value)} />
          </label>
        </div>
        <label>
          {t('Device')}
          <select value={device} onChange={(e) => setDevice(e.target.value)}>
            <option value="cpu">CPU</option>
            <option value="cuda">CUDA</option>
          </select>
        </label>
        <details>
          <summary>{t('Advanced settings')}</summary>
          <div className="form-grid">
            <Params
              method={{ schema: method.training_schema }}
              mode={profile.mode}
              value={params}
              change={setParams}
            />
          </div>
        </details>
        <small>{t('Training uses a fixed scenario. Inspect both samples before starting.')}</small>
        <ErrorNotice error={validate.error} />
        <Button type="submit" disabled={!supported || validate.isPending}>
          {t('Review training')}
          <ArrowRight />
        </Button>
      </fieldset>
    </form>
  )
}

function TrainingSources({ validation }: { validation: Dict }) {
  return (
    <div className="tr-sources">
      {['scenario', 'evaluation'].map((key) => {
        const s = validation[key]
        return (
          <section key={key} className="tr-role">
            <h3>{t(key === 'scenario' ? 'Training source' : 'Reserved evaluation')}</h3>
            <b>
              {s.dataset_name} · v{s.dataset_version}
            </b>
            <small>
              {s.network_name} · {s.window_start}–{s.window_end}
            </small>
            <strong>
              {total(s)} {t('orders')}
            </strong>
            {Object.entries<Dict>(s.sample_counts).map(([id, v]) => (
              <small key={id}>
                {id} · {s.sources[id] || t('Generated')} · {v.pickup} {t('pickups')} / {v.dropoff}{' '}
                {t('dropoffs')}
              </small>
            ))}
          </section>
        )
      })}
    </div>
  )
}
const fields: Record<string, string> = {
  operating_profit: 'Operating profit',
  assignment_rate: 'Assignment rate',
  reward: 'Reward',
  actor_loss: 'Actor loss',
  critic_loss: 'Critic loss',
  loss: 'Loss',
}
function Metric({ rows, field }: { rows: Dict[]; field: string }) {
  const data = rows.filter((r) => typeof r[field] === 'number')
  if (!data.length) return null
  const fmt = (v: number) =>
    field === 'assignment_rate' ? (v * 100).toFixed(1) + '%' : String(+v.toFixed(5))
  const values = data.map((r) => r[field])
  const min = Math.min(...values),
    max = Math.max(...values)
  const coords = data.map((r) => [
    8 + (264 * (r.episode - 1)) / Math.max(1, rows.length - 1),
    max === min ? 40 : 72 - (64 * (r[field] - min)) / (max - min),
  ])
  return (
    <section className="tr-metric">
      <small>{t(fields[field])}</small>
      <b>{fmt(values[values.length - 1])}</b>
      <svg role="img" aria-label={t(fields[field])} viewBox="0 0 280 80">
        <path d="M8 8H272 M8 40H272 M8 72H272" stroke="#dae3ee" strokeDasharray="3 3" />
        <polyline
          points={coords.map((p) => p.join(',')).join(' ')}
          fill="none"
          stroke="#2063dd"
          strokeWidth="2"
        />
        {coords.map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={coords.length > 75 ? 1 : 3} fill="#2063dd">
            <title>
              {t('Episode')} {data[i].episode} · {data[i].learner} · {fmt(values[i])}
            </title>
          </circle>
        ))}
      </svg>
      <div className="between">
        <small>
          {t('Episode')} {data[0].episode}
        </small>
        <small>{data.at(-1)?.episode}</small>
      </div>
    </section>
  )
}

function Episodes({ rows }: { rows: Dict[] }) {
  const keys = Object.keys(fields).filter((k) => rows.some((r) => typeof r[k] === 'number'))
  return (
    <details>
      <summary>
        {t('Episode details')} · {rows.length}
      </summary>
      <div className="tr-table">
        <table>
          <thead>
            <tr>
              <th>{t('Episode')}</th>
              <th>{t('Learning platform')}</th>
              <th>{t('Seed')}</th>
              {keys.map((k) => (
                <th key={k}>{t(fields[k])}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.episode}>
                <td>{row.episode}</td>
                <td>{row.learner}</td>
                <td>{row.seed}</td>
                {keys.map((k) => (
                  <td key={k}>
                    {row[k] == null
                      ? '—'
                      : k === 'assignment_rate'
                        ? (100 * row[k]).toFixed(1) + '%'
                        : +row[k].toFixed(5)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
function Monitor({ id, create }: { id: string; create: Create }) {
  const path = endpoint + '/' + id
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['training', id],
    queryFn: () => api<Dict>(path),
    refetchInterval: (q) => (q.state.data && busy(q.state.data) ? 900 : false),
  })
  const job = query.data
  const cancel = useMutation({
    mutationFn: () => post(path + '/cancel'),
    onSuccess: () => client.invalidateQueries({ queryKey: ['training'] }),
  })
  const metrics = useQuery({
    queryKey: ['training', id, 'metrics', job?.episode],
    queryFn: () => api<Dict[]>(path + '/metrics'),
    enabled: !!job?.episode,
  })
  useEffect(() => {
    if (job?.status === 'succeeded') void client.invalidateQueries({ queryKey: ['models'] })
  }, [client, job?.status])
  if (query.error) return <ErrorNotice error={query.error} />
  if (!job) return <Loading />
  const rows = metrics.data ?? []
  return (
    <div className="tr-page panel form-panel">
      <div className="between">
        <h2>{job.name}</h2>
        <Status status={job.status} />
      </div>
      <div className="between">
        <span>
          {job.algorithm} · {t(modes[job.spec.profile.mode])} · {job.spec.device.toUpperCase()} · {t('Seed')}{' '}
          {job.spec.seed}
        </span>
        <strong>
          {t('Episodes')} {job.episode} / {job.spec.episodes} · {Math.floor(job.progress)}%
        </strong>
      </div>
      <progress max={100} value={job.progress} />
      <div className="between">
        <small>
          {messageText(job.message)}{' '}
          {rows.at(-1)?.learner && ' · ' + t('Learning platform') + ' ' + rows.at(-1)?.learner}
        </small>
        {busy(job) && (
          <Button
            disabled={job.cancel_requested || cancel.isPending}
            variant="destructive"
            onClick={() => cancel.mutate()}
          >
            <Square />
            {t('Cancel training')}
          </Button>
        )}
      </div>
      <ErrorNotice error={cancel.error || metrics.error} />
      {job.error && (
        <details>
          <summary>{t('Details')}</summary>
          <pre>{job.error}</pre>
        </details>
      )}
      {job.draft && (
        <div className="between tr-ready">
          <div>
            <strong>
              <CheckCircle2 size={16} /> {t('Model registered')}
            </strong>{' '}
            <small>{job.model_id}</small>
          </div>
          <Button onClick={() => create(job.draft)}>
            {t('Open evaluation draft')}
            <ArrowRight />
          </Button>
        </div>
      )}
      {rows.length > 0 && (
        <div className="tr-plots">
          {Object.keys(fields).map((field) => (
            <Metric key={field} rows={rows} field={field} />
          ))}
        </div>
      )}
      {rows.length > 0 && <Episodes rows={rows} />}
      <TrainingSources validation={job.validation} />
      <details>
        <summary>{t('Effective training parameters')}</summary>
        <pre>{JSON.stringify(job.validation.parameters, null, 2)}</pre>
      </details>
      <div className="row wrap">
        {['snapshot.json', 'metrics.jsonl', 'run.log'].map((name) => (
          <a key={name} download href={path + '/artifacts/' + name}>
            <FileText size={14} /> {name}
          </a>
        ))}
      </div>
    </div>
  )
}

export function Training({ route, target, create }: { route: string; target?: string; create: Create }) {
  const alg = useAssets('algorithms'),
    ds = useAssets('datasets'),
    networks = useAssets('networks')
  const matchers = useAssets('matchers'),
    mechanisms = useAssets('mechanisms')
  const history = useQuery({
    queryKey: ['training'],
    queryFn: () => api<Dict[]>(endpoint),
    enabled: !target,
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.some(busy) ? 1200 : false),
  })
  if (target && route === 'jobs') return <Monitor id={target} create={create} />
  const error = alg.error || ds.error || networks.error || matchers.error || mechanisms.error
  if (error) return <ErrorNotice error={error} />
  if (!alg.data || !ds.data || !networks.data || !matchers.data || !mechanisms.data) return <Loading />
  const learners = alg.data.filter((m) => m.trainable)
  const method = learners.find((m) => m.id === target)
  if (route === 'form')
    return method ? (
      <TrainingForm
        key={method.id}
        method={method}
        methods={alg.data}
        ds={ds.data}
        matchers={matchers.data}
        mechanisms={mechanisms.data}
        networks={networks.data}
      />
    ) : (
      <p>{t('Algorithm version unavailable')}</p>
    )
  return (
    <div className="tr-page panel form-panel">
      <div className="between">
        <h2>{t('Training history')}</h2>
        <div className="row wrap">
          {learners.map((m) => (
            <Button key={m.id} asChild>
              <a href={'#algorithms/train/' + encodeURIComponent(m.id)}>
                <Cpu />
                {t('Train')} {m.name}
              </a>
            </Button>
          ))}
        </div>
      </div>
      <ErrorNotice error={history.error} />
      {history.isLoading ? (
        <Loading />
      ) : history.data?.length === 0 ? (
        <div className="empty">{t('No training jobs yet. Choose a learning algorithm to get started.')}</div>
      ) : (
        history.data?.map((job) => (
          <a key={job.id} className="tr-item" href={'#algorithms/training/' + job.id}>
            <span>
              <strong>{job.name}</strong>
              <small>
                {job.algorithm} · {job.validation.scenario.dataset_name} · {shortDate(job.created_at)}
              </small>
            </span>
            <small>
              {job.episode} / {job.spec.episodes} {t('episodes')}
            </small>
            <Status status={job.status} />
            <ArrowRight size={16} />
          </a>
        ))
      )}
    </div>
  )
}

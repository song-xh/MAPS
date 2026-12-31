import { Allocation } from './Allocation'
import { locale, t } from './i18n'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CirclePlay, Clock3, Copy, Layers, MapPinned, Plus, Truck, X } from 'lucide-react'
import { api, label, modes, TARGET, type Dict } from './api'
import { Button, ErrorNotice, Loading } from './ui'

type Demand = { pickup: number; dropoff: number }
type Counts = Record<string, Demand>
type Issues = Record<string, string>
export type CityPreset = { spec: Dict; counts: Counts | null; replay_id: string | null }

type PresetProps = {
  city: string
  choices?: CityPreset[]
  error: unknown
  datasets: Dict[]
  networks: Dict[]
  openReplay: (key: string) => void
  apply: (spec: Dict, full: boolean) => void
}

export function CityPresets({ city, choices, error, datasets, networks, openReplay, apply }: PresetProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [selection, select] = useState(city)
  const current = choices?.find((c) => c.spec.scenario.dataset === selection) ?? choices?.[0]
  const spec = current?.spec
  const s = spec?.scenario
  const dataset = datasets.find((d) => d.id === s?.dataset)
  const ready =
    dataset?.available &&
    networks.some((n) => n.id === s.network && n.available) &&
    Object.values(s.sources).every((file) => dataset.sources.includes(file))
  function copySettings(full: boolean) {
    dialog.current?.close()
    if (spec) apply(spec, full)
  }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="city-presets-button"
        onClick={() => {
          select(city)
          dialog.current?.showModal()
        }}
      >
        <MapPinned />
        {t('City presets')}
      </Button>
      <dialog className="panel city-presets" ref={dialog} aria-label={t('City presets')}>
        <div className="between">
          <h2>{t('City presets')}</h2>
          <Button size="icon" variant="ghost" aria-label={t('Close')} onClick={() => dialog.current?.close()}>
            <X />
          </Button>
        </div>
        {error ? <ErrorNotice error={error} /> : !choices && <Loading text="Loading presets…" />}
        {current && spec && (
          <>
            <div className="tabs">
              {choices?.map(({ spec: entry }) => (
                <button
                  key={entry.scenario.dataset}
                  aria-pressed={entry === spec}
                  onClick={() => select(entry.scenario.dataset)}
                >
                  {t(entry.name)}
                </button>
              ))}
            </div>
            <div className="city-preset-info">
              <b>
                {t('{{n}} platforms', { n: s.platforms })} · {t('{{platform}} target', { platform: spec.profile.primary_platform })} · {t('Seed')}{' '}
                {spec.seeds.join(', ')}
              </b>
              <span>{spec.algorithms.map(label).join(' · ')}</span>
              <span>
                {t('{{n}} couriers per platform · {{capacity}} units each · {{speed}} km/h', {
                  n: s.vehicles_per_platform, capacity: s.vehicle_capacity, speed: s.speed_kmh,
                })}
              </span>
              <span>
                {t('{{step}} s frames · {{deadline}} s deadline · {{radius}} km radius · {{rate}}% share', {
                  step: s.step_size_s, deadline: s.deadline_s, radius: s.service_radius_km, rate: s.sharing_rate * 100,
                })}
              </span>
            </div>
            <div className="scroll">
              <table className="grid-table">
                <thead>
                  <tr>
                    <th>{t('Platform')}</th>
                    <th>{t('{{split}} source', { split: t(s.split === 'test' ? 'Test' : s.split) })}</th>
                    <th>{t('Pickups')}</th>
                    <th>{t('Dropoffs')}</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries<string>(s.sources).map(([platform, source]) => (
                    <tr key={platform}>
                      <td>{platform}</td>
                      <td>{source}</td>
                      <td>{current.counts?.[platform].pickup.toLocaleString(locale()) ?? t('All')}</td>
                      <td>{current.counts?.[platform].dropoff.toLocaleString(locale()) ?? t('All')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <small>{t('All eligible orders · Target analysis ends at {{end}}.', { end: s.window_end })}</small>
            <div className="city-preset-action">
              <div>
                <h3>{t('Precomputed comparison')}</h3>
                <small>
                  {current.replay_id
                    ? t('Watch the saved run. Your draft stays unchanged.')
                    : t('The full comparison replay is unavailable on this machine.')}
                </small>
              </div>
              <Button
                disabled={!current.replay_id}
                onClick={() => current.replay_id && openReplay(current.replay_id)}
              >
                <CirclePlay /> {t('Open saved replay')}
              </Button>
            </div>
            <div className="city-preset-action">
              <div>
                <h3>{t('Editable experiment')}</h3>
                <small>
                  {ready
                    ? t('The full preset sets the target, methods and seed. Scenario only keeps your evaluation settings.')
                    : t('The order files and road network must be available locally to edit this preset.')}
                </small>
              </div>
              <div className="row wrap">
                <Button variant="outline" disabled={!ready} onClick={() => copySettings(false)}>
                  {t('Scenario only')}
                </Button>
                <Button variant="outline" disabled={!ready} onClick={() => copySettings(true)}>
                  <Copy /> {t('Use full preset')}
                </Button>
              </div>
            </div>
          </>
        )}
      </dialog>
    </>
  )
}

export function parseSeeds(input: string) {
  const seeds = input.trim().split(/(?:\s*[,，;；]\s*|\s+)/)
  if (seeds.some((s) => !/^\d+$/.test(s) || !Number.isSafeInteger(Number(s)))) return []
  return seeds.map(Number)
}

export const rules: Record<string, [string, number, number?, boolean?]> = {
  platforms: ['Platforms', 2, 16],
  pickups_per_platform: ['Pickups / platform', 0],
  dropoffs_per_platform: ['Dropoffs / platform', 0],
  vehicles_per_platform: ['Couriers / platform', 1],
  vehicle_capacity: ['Capacity / courier (units)', 1],
  speed_kmh: ['Travel speed (km/h)', 0, undefined, true],
  deadline_s: ['Pickup deadline (s)', 1],
  service_radius_km: ['Service radius (km)', 0, undefined, true],
  sharing_rate: ['Revenue share (0–1)', 0, 1, true],
}

function allocationMessage(message: string) {
  const source = message.match(/^Shares for (.+) must total 100%\.$/)
  if (source) return t('Shares for {{source}} must total 100%.', { source: source[1] })
  const empty = message.match(/^(P\d+) has no tasks\. Check the arrival window and pickup or dropoff limits\.$/)
  if (empty) return t('{{platform}} has no tasks. Check the arrival window and pickup or dropoff limits.', {
    platform: empty[1],
  })
  return t(message)
}

export function useScenarioPreview(s: Dict, d: Dict | undefined, seeds: number[]) {
  const errors: Issues = {}
  const imported = d && !d.builtin
  const start = s.window_start,
    end = s.window_end
  if (!start) errors.window_start = t('Enter a start time.')
  if (!end || (end !== '24:00' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(end))) errors.window_end = t('Use HH:MM.')
  if (start && end && start >= end) errors.window_end = t('End must be after start.')
  if (imported && start < d.window_start) errors.window_start = t('Earliest start is {{time}}.', { time: d.window_start })
  if (imported && end > d.window_end) errors.window_end = t('Latest end is {{time}}.', { time: d.window_end })
  if (s.dataset === 'synthetic' && end === '24:00') errors.window_end = t('Latest end is 23:59.')
  if (!seeds.length) errors.seeds = t('Enter nonnegative whole numbers.')
  else if (new Set(seeds).size !== seeds.length) errors.seeds = t('Each seed must be unique.')
  for (const [key, [, min, max, decimal]] of Object.entries(rules)) {
    const v = s[key]
    if (v === 'all' && key.endsWith('s_per_platform') && key !== 'vehicles_per_platform') continue
    if (v === '' || !Number.isFinite(v)) errors[key] = t('Enter a value.')
    else if (!decimal && !Number.isInteger(v)) errors[key] = t('Use a whole number.')
    else if (decimal && max === undefined && v <= 0) errors[key] = t('Must be greater than zero.')
    else if (v < min || (max !== undefined && v > max))
      errors[key] =
        max === undefined ? t('Minimum is {{n}}.', { n: min }) : t('Use a value from {{min}} to {{max}}.', { min, max })
  }
  if (s.pickups_per_platform === 0 && s.dropoffs_per_platform === 0)
    errors.pickups_per_platform = t('Select at least one pickup or dropoff.')
  const timesValid = !errors.window_start && !errors.window_end
  const real = !!d && d.id !== 'synthetic'
  const key = JSON.stringify({
    dataset: s.dataset,
    network: s.network,
    split: s.split,
    platforms: s.platforms,
    sources: s.sources,
    weights: s.weights,
    partition_seed: s.partition_seed,
    allocation: s.allocation,
    window_start: start,
    window_end: end,
    pickups_per_platform: s.pickups_per_platform,
    dropoffs_per_platform: s.dropoffs_per_platform,
  })
  const [debounced, setKey] = useState(key)
  useEffect(() => {
    const timer = setTimeout(() => setKey(key), 250)
    return () => clearTimeout(timer)
  }, [key])
  const validQuota = !errors.pickups_per_platform && !errors.dropoffs_per_platform
  const eligible = real && timesValid && validQuota && !errors.platforms
  const query = useQuery({
    queryKey: ['availability', s.dataset, key],
    queryFn: ({ signal }) =>
      api<{ daily: Counts; available: Counts; sampled: Counts; errors: string[] }>(
        '/api/scenarios/availability',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: key, signal },
      ),
    enabled: eligible && key === debounced,
    staleTime: Infinity,
    retry: false,
  })
  const values = eligible ? query.data : undefined
  const available = values?.available
  const sample: Counts = values?.sampled ?? {}
  const capped = new Set<string>()
  if (available) {
    for (const [p, v] of Object.entries(available)) {
      if (
        (s.pickups_per_platform !== 'all' && s.pickups_per_platform > v.pickup) ||
        (s.dropoffs_per_platform !== 'all' && s.dropoffs_per_platform > v.dropoff)
      )
        capped.add(p)
    }
  } else if (validQuota && s.dataset === 'synthetic' && !errors.platforms) {
    for (let i = 1; i <= s.platforms; i++)
      sample['P' + i] = { pickup: s.pickups_per_platform, dropoff: s.dropoffs_per_platform }
  }
  if (eligible && query.error) errors.sample = allocationMessage(query.error.message)
  if (values?.errors?.length) errors.sample = values.errors.map(allocationMessage).join(' ')
  const totals = Object.values(sample).reduce(
    (acc, v) => ({ pickup: acc.pickup + v.pickup, dropoff: acc.dropoff + v.dropoff }),
    { pickup: 0, dropoff: 0 },
  )
  const hasCounts =
    !!Object.keys(sample).length && !errors.pickups_per_platform && !errors.dropoffs_per_platform
  const seconds = (clock: string) => Number(clock.slice(0, 2)) * 3600 + Number(clock.slice(3)) * 60
  const duration = timesValid ? seconds(end) - seconds(start) : 0
  const frames = duration && !errors.deadline_s ? Math.ceil((duration + s.deadline_s) / s.step_size_s) : 0
  const finish = seconds(end) + Number(s.deadline_s)
  const pad = (n: number) => String(n).padStart(2, '0')
  const horizon = frames
    ? pad(Math.floor(finish / 3600)) +
      ':' +
      pad(Math.floor((finish % 3600) / 60)) +
      (finish % 60 ? ':' + pad(finish % 60) : '')
    : '—'
  return {
    available,
    sample,
    totals,
    hasCounts,
    errors,
    frames,
    duration,
    horizon,
    capped: [...capped],
    daily: values?.daily,
    loading: eligible && (query.isLoading || key !== debounced),
    retry: query.refetch,
  }
}

type Preview = ReturnType<typeof useScenarioPreview>

export function Workload({ info, d, s, p }: { info: Preview; d: Dict; s: Dict; p: Dict }) {
  const { totals, sample, available, hasCounts, frames, horizon, duration, capped } = info
  const supply = Object.values(available ?? {}).reduce(
    (sum, counts) => ({ pickup: sum.pickup + counts.pickup, dropoff: sum.dropoff + counts.dropoff }),
    { pickup: 0, dropoff: 0 },
  )
  return (
    <>
      {frames > 0 && (
        <section className="study-horizon">
          <div className="between">
            <b>{t('{{n}} frames', { n: frames })}</b>
            <span>{t('{{step}} s each', { step: s.step_size_s })}</span>
          </div>
          <div className="study-band">
            <i style={{ width: (100 * duration) / (duration + s.deadline_s) + '%' }} />
          </div>
          <div className="between">
            <span>{t('Arrival window')}</span>
            <strong>
              {s.window_start} – {s.window_end}
            </strong>
          </div>
          <div className="between">
            <span>{t('Simulation ends')}</span>
            <strong>{horizon}</strong>
          </div>
          <div className="between">
            <span>{t('Analysis through')}</span>
            <strong>{p.mode === TARGET ? s.window_end : horizon}</strong>
          </div>
        </section>
      )}
      {info.loading && <small>{t('Counting eligible orders…')}</small>}
      {hasCounts && (
        <section className="study-sample">
          <div className="between">
            <h3>{t('Orders per run')}</h3>
            <b>
              {(totals.pickup + totals.dropoff).toLocaleString(locale())}
              {available && ' / ' + (supply.pickup + supply.dropoff).toLocaleString(locale())}
            </b>
          </div>
          {available ? (
            <>
              <small>{t('Selected / available in this window')}</small>
              <div className="study-counts">
                <table>
                  <thead>
                    <tr>
                      <th>{t('Origin')}</th>
                      <th>{t('Pickups')}</th>
                      <th>{t('Dropoffs')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(sample).map(([key, counts]) => (
                      <tr key={key}>
                        <th>{key}</th>
                        {(['pickup', 'dropoff'] as const).map((kind) => (
                          <td key={kind}>
                            {counts[kind].toLocaleString(locale())}{' '}
                            <span>/ {available[key][kind].toLocaleString(locale())}</span>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th>{t('Total')}</th>
                      <td>
                        {totals.pickup.toLocaleString(locale())} <span>/ {supply.pickup.toLocaleString(locale())}</span>
                      </td>
                      <td>
                        {totals.dropoff.toLocaleString(locale())} <span>/ {supply.dropoff.toLocaleString(locale())}</span>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              {capped.length > 0 && (
                <p className="study-hint">
                  {t('Limits exceed supply for {{platforms}}. All available orders of the affected type will be used.', {
                    platforms: capped.join(', '),
                  })}
                </p>
              )}
            </>
          ) : (
            <small>
              {t('{{pickups}} pickups · {{dropoffs}} dropoffs', { pickups: totals.pickup, dropoffs: totals.dropoff })}
            </small>
          )}
          {d.derivation && (
            <small>
              {t('Parcel generation seed {{seed}}', { seed: d.seed })} · {d.timezone}
            </small>
          )}
        </section>
      )}
    </>
  )
}

type Props = {
  s: Dict
  p: Dict
  d: Dict
  info: Preview
  platforms: string[]
  change: (v: Dict) => void
  profile: (mode: string) => void
  seeds: string
  setSeeds: (s: string) => void
  update: (values: Dict) => void
  presets: ReactNode
}

export function ScenarioFields({
  s,
  p,
  d,
  info,
  platforms,
  change,
  profile,
  seeds,
  setSeeds,
  update,
  presets,
}: Props) {
  const [limits, remember] = useState<Dict>({})
  const { errors } = info
  function invalid(k: string) {
    return { 'aria-invalid': !!errors[k], 'aria-describedby': errors[k] ? 'issue-' + k : undefined }
  }
  function issue(k: string) {
    return (
      errors[k] && (
        <small id={'issue-' + k} className="field-error">
          {errors[k]}
        </small>
      )
    )
  }
  function field(k: string, quota = false) {
    const [title, min, max, decimal] = rules[k]
    const all = s[k] === 'all'
    return (
      <div className="study-field">
        <label htmlFor={k}>{t(title)}</label>
        <div className="row">
          <input
            id={k}
            type="number"
            step={decimal ? 'any' : 1}
            min={min}
            max={max}
            {...invalid(k)}
            value={all ? '' : s[k]}
            placeholder={all ? t('All') : ''}
            disabled={all}
            onChange={(e) => change({ [k]: e.target.value === '' ? '' : e.target.valueAsNumber })}
          />
          {quota && s.dataset !== 'synthetic' && (
            <button
              className={'choice-sm ' + (all ? 'on' : '')}
              type="button"
              aria-label={t(k === 'pickups_per_platform' ? 'All pickups' : 'All dropoffs')}
              aria-pressed={all}
              title={t(all ? 'Restore numeric limit' : 'Use every available order of this type')}
              onClick={() => {
                if (!all) remember({ ...limits, [k]: s[k] })
                change({ [k]: all ? (limits[k] ?? 1) : 'all' })
              }}
            >
              {t('All')}
            </button>
          )}
        </div>
        {issue(k)}
      </div>
    )
  }
  const parsed = parseSeeds(seeds)
  return (
    <>
      <section className="study-fields">
        <div className="between">
          <h2>{t('Scenario settings')}</h2>
          <div className="row">
            <span className="tag">{t('{{n}} platforms', { n: s.platforms || '—' })}</span>
            {presets}
          </div>
        </div>
        <div className="form-grid">
          <label>
            {t('Evaluation scope')}
            <select value={p.mode} onChange={(e) => profile(e.target.value)}>
              {Object.entries(modes).map(([k, v]) => (
                <option key={k} value={k}>
                  {t(v)}
                </option>
              ))}
            </select>
          </label>
          <div className="study-field">
            <label htmlFor="study-seeds">{t('Random seeds')}</label>
            <div className="row">
              <input
                id="study-seeds"
                placeholder="11, 42"
                value={seeds}
                {...invalid('seeds')}
                onChange={(e) => setSeeds(e.target.value)}
              />
              <button
                type="button"
                className="choice-sm"
                title={t('Append the next seed')}
                aria-label={t('Add seed')}
                disabled={!!seeds && !!errors.seeds}
                onClick={() => setSeeds([...parsed, parsed.length ? Math.max(...parsed) + 1 : 0].join(', '))}
              >
                <Plus size={16} />
              </button>
            </div>
            {issue('seeds')}
          </div>
          {s.dataset === 'synthetic' && field('platforms')}
          {p.mode === TARGET && (
            <label>
              {t('Target platform')}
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
        </div>
        <small>
          {p.mode === TARGET
            ? t('Only the target releases pickups. Analysis stops at the arrival cutoff.')
            : p.mode === 'custom_mixed_policy'
              ? t('One policy per platform with shared matching and payment rules.')
              : t('Each method runs on every platform. Methods share orders and initial fleets per seed unless you vary the fleet.')}
        </small>
      </section>
      {s.dataset !== 'synthetic' && (
        <Allocation d={d} s={s} platforms={platforms} daily={info.daily} change={change} />
      )}
      <section className="study-fields">
        <div className="between">
          <h3>
            <Clock3 />
            {t('Arrival window')}
          </h3>
          {s.dataset !== 'synthetic' && (
            <button
              className="text-link"
              type="button"
              onClick={() =>
                change({
                  window_start: d.builtin ? '00:00' : d.window_start,
                  window_end: d.builtin ? '24:00' : d.window_end,
                })
              }
            >
              {t('Use full window')} · {d.builtin ? '00:00' : d.window_start}–{d.builtin ? '24:00' : d.window_end}
            </button>
          )}
        </div>
        <div className="form-grid study-triple">
          {['window_start', 'window_end'].map((key, i) => (
            <div key={key} className="study-field">
              <label htmlFor={key}>{t(i ? 'Arrival end' : 'Arrival start')}</label>
              <input
                type={key === 'window_end' && s.dataset !== 'synthetic' ? 'text' : 'time'}
                id={key}
                min={d.builtin ? undefined : d.window_start}
                max={d.builtin ? undefined : d.window_end}
                value={s[key]}
                {...invalid(key)}
                onChange={(e) => change({ [key]: e.target.value })}
              />
              {issue(key)}
            </div>
          ))}
          <label>
            {t('Frame interval (s)')}
            <select value={s.step_size_s} onChange={(e) => change({ step_size_s: +e.target.value })}>
              {[10, 15, 20, 30, 60].map((i) => (
                <option key={i}>{i}</option>
              ))}
            </select>
          </label>
        </div>
      </section>
      <section className="study-fields">
        <div className="between">
          <h3>
            <Layers />
            {t(s.dataset === 'synthetic' ? 'Generated orders' : d.builtin ? 'Order counts' : 'Order limits')}
          </h3>
          {s.dataset !== 'synthetic' && <small>{t('Per platform, without replacement')}</small>}
        </div>
        <div className="form-grid">
          {field('pickups_per_platform', true)}
          {field('dropoffs_per_platform', true)}
        </div>
        {errors.sample && (
          <div role="alert" className="field-error">
            {errors.sample}{' '}
            {!info.available && (
              <button className="text-link" onClick={() => info.retry()}>
                {t('Retry')}
              </button>
            )}
          </div>
        )}
      </section>
      <section className="study-fields">
        <h3>
          <Truck />
          {t('Fleet & service rules')}
        </h3>
        <div className="form-grid study-triple">
          {field('vehicles_per_platform')}
          {field('vehicle_capacity')}
          {field('speed_kmh')}
          {field('service_radius_km')}
          {field('deadline_s')}
          {field('sharing_rate')}
        </div>
        <small>
          {t('Pickup deadlines start at arrival. The simulator continues for {{seconds}} s after arrivals close.', {
            seconds: s.deadline_s || 0,
          })}
        </small>
      </section>
    </>
  )
}

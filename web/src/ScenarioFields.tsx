import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Clock3, Layers, Plus, Truck } from 'lucide-react'
import { api, modes, TARGET, type Dict } from './api'

type Demand = { pickup: number; dropoff: number }
type Counts = Record<string, Demand>
type Issues = Record<string, string>

export function parseSeeds(input: string) {
  const seeds = input.trim().split(/(?:\s*[,，;；]\s*|\s+)/)
  if (seeds.some((s) => !/^\d+$/.test(s) || !Number.isSafeInteger(Number(s)))) return []
  return seeds.map(Number)
}

const rules: Record<string, [string, number, number?, boolean?]> = {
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

export function useScenarioPreview(s: Dict, d: Dict | undefined, seeds: number[]) {
  const errors: Issues = {}
  const imported = d && !d.builtin
  const start = s.window_start,
    end = s.window_end
  if (!start) errors.window_start = 'Enter a start time.'
  if (!end || (end !== '24:00' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(end))) errors.window_end = 'Use HH:MM.'
  if (start && end && start >= end) errors.window_end = 'End must be after start.'
  if (imported && start < d.window_start) errors.window_start = 'Earliest start is ' + d.window_start + '.'
  if (imported && end > d.window_end) errors.window_end = 'Latest end is ' + d.window_end + '.'
  if (!imported && end === '24:00') errors.window_end = 'Latest end is 23:59.'
  if (!seeds.length) errors.seeds = 'Enter nonnegative whole numbers.'
  else if (new Set(seeds).size !== seeds.length) errors.seeds = 'Each seed must be unique.'
  for (const [key, [, min, max, decimal]] of Object.entries(rules)) {
    const v = s[key]
    if (v === 'all' && key.endsWith('s_per_platform') && key !== 'vehicles_per_platform') continue
    if (v === '' || !Number.isFinite(v)) errors[key] = 'Enter a value.'
    else if (!decimal && !Number.isInteger(v)) errors[key] = 'Use a whole number.'
    else if (decimal && max === undefined && v <= 0) errors[key] = 'Must be greater than zero.'
    else if (v < min || (max !== undefined && v > max))
      errors[key] = max === undefined ? 'Minimum is ' + min + '.' : 'Use a value from ' + min + ' to ' + max + '.'
  }
  if (s.pickups_per_platform === 0 && s.dropoffs_per_platform === 0)
    errors.pickups_per_platform = 'Select at least one pickup or dropoff.'
  const timesValid = !errors.window_start && !errors.window_end
  const full = imported && start === d.window_start && end === d.window_end
  const query = useQuery({
    queryKey: ['availability', s.dataset, start, end],
    queryFn: ({ signal }) =>
      api<Counts>('/api/datasets/' + s.dataset + '/availability?' + new URLSearchParams({ start, end }), {
        signal,
      }),
    enabled: !!imported && timesValid && !full,
    staleTime: Infinity,
    retry: false,
  })
  const available: Counts | undefined = timesValid && imported ? (full ? d.counts : query.data) : undefined
  const sample: Counts = {}
  const validQuota = !errors.pickups_per_platform && !errors.dropoffs_per_platform
  const capped = new Set<string>()
  if (validQuota && available) {
    for (const [p, amount] of Object.entries(available)) {
      function limit(kind: keyof Demand) {
        const cap = s[kind + 's_per_platform']
        if (cap === 'all') return amount[kind]
        if (cap > amount[kind]) capped.add(p)
        return Math.min(cap, amount[kind])
      }
      sample[p] = { pickup: limit('pickup'), dropoff: limit('dropoff') }
      if (!sample[p].pickup && !sample[p].dropoff && !errors.sample)
        errors.sample = p + ' has no tasks. Widen the window or change the limits.'
    }
  } else if (validQuota && s.dataset === 'synthetic' && !errors.platforms) {
    for (let i = 1; i <= s.platforms; i++)
      sample['P' + i] = { pickup: s.pickups_per_platform, dropoff: s.dropoffs_per_platform }
  }
  if (query.error && timesValid && imported && !full) errors.sample = query.error.message
  const totals = Object.values(sample).reduce(
    (acc, v) => ({ pickup: acc.pickup + v.pickup, dropoff: acc.dropoff + v.dropoff }),
    { pickup: 0, dropoff: 0 },
  )
  const hasCounts = !!Object.keys(sample).length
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
    loading: query.isLoading,
    retry: query.refetch,
  }
}

type Preview = ReturnType<typeof useScenarioPreview>

export function Workload({ info, d, s, p }: { info: Preview; d: Dict; s: Dict; p: Dict }) {
  const { totals, sample, available, hasCounts, frames, horizon, duration, capped } = info
  return (
    <>
      {frames > 0 && (
        <section className="study-horizon">
          <div className="between">
            <b>{frames} frames</b>
            <span>{s.step_size_s} s each</span>
          </div>
          <div className="study-band">
            <i style={{ width: (100 * duration) / (duration + s.deadline_s) + '%' }} />
          </div>
          <div className="between">
            <span>Arrivals</span>
            <strong>
              {s.window_start} – {s.window_end}
            </strong>
          </div>
          <div className="between">
            <span>Simulation ends</span>
            <strong>{horizon}</strong>
          </div>
          <div className="between">
            <span>Analysis through</span>
            <strong>{p.mode === TARGET ? s.window_end : horizon}</strong>
          </div>
        </section>
      )}
      {info.loading && <small>Counting eligible orders…</small>}
      {hasCounts && (
        <section className="study-sample">
          <div className="between">
            <h3>Orders per run</h3>
            <b>{(totals.pickup + totals.dropoff).toLocaleString()}</b>
          </div>
          {available ? (
            <>
              <small>Selected / available in this window</small>
              <div className="study-counts">
                <table>
                  <thead>
                    <tr>
                      <th>Origin</th>
                      <th>Pickups</th>
                      <th>Dropoffs</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(sample).map(([key, counts]) => (
                      <tr key={key}>
                        <th>{key}</th>
                        {(['pickup', 'dropoff'] as const).map((kind) => (
                          <td key={kind}>
                            {counts[kind].toLocaleString()} <span>/ {available[key][kind].toLocaleString()}</span>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th>Total</th>
                      <td>{totals.pickup.toLocaleString()}</td>
                      <td>{totals.dropoff.toLocaleString()}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              {capped.length > 0 && (
                <p className="study-hint">
                  Limits exceed supply for {capped.join(', ')}. All available orders of the affected type will be
                  used.
                </p>
              )}
            </>
          ) : (
            <small>
              {totals.pickup} pickups · {totals.dropoff} dropoffs
            </small>
          )}
          {d.derivation && (
            <small>
              Parcel generation seed {d.seed} · {d.timezone}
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
}

export function ScenarioFields({ s, p, d, info, platforms, change, profile, seeds, setSeeds, update }: Props) {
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
        <label htmlFor={k}>{title}</label>
        <div className="row">
          <input
            id={k}
            type="number"
            step={decimal ? 'any' : 1}
            min={min}
            max={max}
            {...invalid(k)}
            value={all ? '' : s[k]}
            placeholder={all ? 'All' : ''}
            disabled={all}
            onChange={(e) => change({ [k]: e.target.value === '' ? '' : e.target.valueAsNumber })}
          />
          {quota && s.dataset !== 'synthetic' && (
            <button
              className={'choice-sm ' + (all ? 'on' : '')}
              type="button"
              aria-label={'All ' + (k === 'pickups_per_platform' ? 'pickups' : 'dropoffs')}
              aria-pressed={all}
              title={all ? 'Restore numeric limit' : 'Use every available order of this type'}
              onClick={() => {
                if (!all) remember({ ...limits, [k]: s[k] })
                change({ [k]: all ? (limits[k] ?? 1) : 'all' })
              }}
            >
              All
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
          <h2>Scenario settings</h2>
          <span className="tag">{s.platforms || '—'} platforms</span>
        </div>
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
          <div className="study-field">
            <label htmlFor="study-seeds">Random seeds</label>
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
                title="Append the next seed"
                aria-label="Add seed"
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
        </div>
        <small>
          {p.mode === TARGET
            ? 'Only the target releases pickups. Analysis stops at the arrival cutoff.'
            : p.mode === 'custom_mixed_policy'
              ? 'One policy per platform with shared matching and payment rules.'
              : 'Each method runs on every platform. Methods with the same seed share orders and initial fleets.'}
        </small>
      </section>
      <section className="study-fields">
        <div className="between">
          <h3>
            <Clock3 />
            Arrival window
          </h3>
          {!d.builtin && (
            <button
              className="text-link"
              type="button"
              onClick={() => change({ window_start: d.window_start, window_end: d.window_end })}
            >
              Use full window · {d.window_start}–{d.window_end}
            </button>
          )}
        </div>
        <div className="form-grid study-triple">
          {['window_start', 'window_end'].map((key, i) => (
            <div key={key} className="study-field">
              <label htmlFor={key}>{i ? 'Arrival end' : 'Arrival start'}</label>
              <input
                type={key === 'window_end' && d.window_end === '24:00' ? 'text' : 'time'}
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
            Frame interval (s)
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
            {s.dataset === 'synthetic' ? 'Generated orders' : 'Order limits'}
          </h3>
          {!d.builtin && <small>Per platform, without replacement</small>}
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
                Retry
              </button>
            )}
          </div>
        )}
      </section>
      <section className="study-fields">
        <h3>
          <Truck />
          Fleet & service rules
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
          Pickup deadlines start at arrival. The simulator continues for {s.deadline_s || 0} s after arrivals
          close.
        </small>
      </section>
    </>
  )
}

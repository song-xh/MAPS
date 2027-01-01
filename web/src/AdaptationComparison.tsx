import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, post, type Dict, type Experiment } from './api'
import { assetChanges } from './Builder'
import { runImport } from './OrderImport'
import { fields } from './OrderMapping'
import { t } from './i18n'
import { runLink } from './study'
import { Button, ErrorNotice, Loading } from './ui'
import './lineage.css'

const factors = { max_distance_m: 'Snap distance (m)', pickup_probability: 'Pickup probability' }
type Factor = keyof typeof factors
const label = (key: string) => t(fields[key] ?? (key === 'map_distance_m' ? 'Distance (m)' : 'Platform'))

function SourceDiff({ rows, title }: { rows: Dict; title: string }) {
  if (!rows) return null
  return (
    <details className="source-diff">
      <summary>
        {title} · {t('{{n}} common', { n: rows.common })} · {t('{{n}} changed', { n: rows.changed })}
      </summary>
      <p>
        {Object.entries<number>(rows.attributes)
          .map(([k, n]) => label(k) + ' ' + n)
          .join(' · ')}
      </p>
      {!!rows.examples.length && (
        <div className="source-grid">
          <table>
            <caption>{t('Source row examples')}</caption>
            <thead>
              <tr>
                <th>{t('Source')}</th>
                <th>{t('Order ID')}</th>
                <th>{t('Before → after')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.examples.map(({ before, after, fields }: Dict) => {
                const row = before ?? after
                const text = (v: string | number) => (typeof v === 'string' ? t(v) : v)
                return (
                  <tr key={[row.source_table, row.source, row.source_row].join('/')}>
                    <th>
                      {row.source_table != null && t('Table {{n}}', { n: row.source_table + 1 }) + ' · '}
                      {row.source} · {t('Row {{n}}', { n: row.source_row })}
                    </th>
                    <td>{row.source_order_id || '—'}</td>
                    <td>
                      {fields ? (
                        fields.map((name: string) => (
                          <div key={name}>
                            {label(name)} · {text(before[name])} → {text(after[name])}
                          </div>
                        ))
                      ) : (
                        <>
                          {t(before ? 'Baseline only' : 'Copy only')} · {row.platform} · {t(row.parcel_type)}{' '}
                          · {row.map_distance_m} m
                        </>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </details>
  )
}

function SourceResults({ data }: { data: Dict }) {
  const { before, after, candidates, input, retained, sampled } = data
  const count = (n: number, total: number) => n + (total ? ' · ' + ((100 * n) / total).toFixed(1) + '%' : '')
  const rows: [string, ...any[]][] = [
    [t(factors[input.factor as Factor]), data.previous, input.value],
    [t('Raw candidates'), candidates, candidates],
    [t('Excluded in cleaning'), candidates - before.retained, candidates - after.retained],
    [t('Retained orders'), before.retained, after.retained],
    [t('Retained pickups'), ...[before, after].map((r) => count(r.retained_pickups ?? 0, r.retained))],
    [t('Retained on this side only'), retained?.before_only, retained?.after_only],
    [t('Actual sample'), ...[before, after].map((r) => r.fleet && r.sampled)],
    [t('Sampled pickups'), ...[before, after].map((r) => r.fleet && count(r.sampled_pickups, r.sampled))],
    [t('Sampled on this side only'), sampled?.before_only, sampled?.after_only],
  ]
  for (const p of ['P1', 'P2']) {
    for (const stage of ['retained', 'sampled']) {
      rows.push([
        p + ' · ' + t(stage === 'retained' ? 'Retained share' : 'Sample share'),
        ...[before, after].map((r) =>
          r.platforms[p] && (stage === 'retained' || r.fleet) ? count(r.platforms[p][stage], r[stage]) : null,
        ),
      ])
    }
  }
  return (
    <>
      <div className="source-grid">
        <table>
          <thead>
            <tr>
              <th>
                {t(input.day)} · [{input.window_start}, {input.window_end})
              </th>
              <th>
                {t('Baseline')} · v{before.version}
              </th>
              <th>
                {t('Copy')} · v{after.version}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, a, b]) => (
              <tr key={name}>
                <th>{name}</th>
                <td>{a ?? '—'}</td>
                <td>{b ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!retained && <p>{t('Source rows cannot be matched uniquely. Only totals are compared.')}</p>}
      <SourceDiff rows={retained} title={t('Retained orders')} />
      <SourceDiff rows={sampled} title={t('Actual sample')} />
      {!data.experiments.length ? (
        <p>{t('A platform has no tasks. Adjust the window or quotas.')}</p>
      ) : (
        <div className="notice">
          <strong>{t(data.fleet_changed ? 'Initial fleet changed' : 'Same initial fleet')}</strong>
          {sampled &&
            ' · ' +
              t(
                sampled.before_only || sampled.after_only ? 'Sample membership changed' : 'Same sampled rows',
              )}
          <p>{t('Common rows describe overlap. Each version uses its own sample and initial fleet.')}</p>
        </div>
      )}
    </>
  )
}

function ExperimentResults({ submitted }: { submitted: Experiment[] }) {
  const experiments = useQuery({
    queryKey: ['experiments'],
    queryFn: () => api<Experiment[]>('/api/experiments'),
  })
  return (
    <div className="source-grid">
      <table>
        <thead>
          <tr>
            <th>{t('Experiment')}</th>
            <th>Greedy OP</th>
            <th>MRA OP</th>
            <th>MRA − Greedy</th>
          </tr>
        </thead>
        <tbody>
          {submitted.map((original) => {
            const exp = experiments.data?.find((e) => e.id === original.id)
            if (!exp) return null
            const runs = exp.runs.filter((r) => original.runs.some((initial) => initial.id === r.id))
            const methods = ['greedy', 'mra'].map((name) => runs.find((r) => r.algorithm === name))
            const [a, b] = methods.map((run) => run?.summary?.profit)
            const target = runs.find((r) => r.status === 'succeeded')
            const query = new URLSearchParams({ restore: JSON.stringify({ selection: runs.map((r) => r.id) }) })
            return (
              <tr key={original.id}>
                <th>
                  {target ? <a href={'#' + runLink(target.id, 'profit', query)}>{exp.name}</a> : exp.name}
                </th>
                {methods.map((r, i) => (
                  <td key={i}>{r ? r.summary?.profit.toFixed(4) ?? t(r.status) : t('Run unavailable')}</td>
                ))}
                <td>{a != null && b != null ? (b - a).toFixed(4) : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Compare({ dataset: d, day, defaults }: { dataset: Dict; day: string; defaults: Dict }) {
  const query = useQueryClient()
  const [factor, setFactor] = useState<Factor>('max_distance_m')
  const [values, set] = useState<Dict>({
    ...defaults,
    pickup_probability: d.derivation.pickup_probability === 0.5 ? 0.7 : 0.5,
    pickups_per_platform: 20,
    dropoffs_per_platform: 5,
    partition_seed: 42,
    seed: 11,
  })
  const [result, show] = useState<Dict>()
  const [tracking, track] = useState<Dict>()
  const [saving, save] = useState(false)
  const [submitted, submit] = useState<Experiment[]>([])
  const [error, fail] = useState<unknown>()
  const draft = useRef('')
  const task = useRef<AbortController | undefined>(undefined)
  const discard = () => {
    if (draft.current) void api('/api/imports/' + draft.current, { method: 'DELETE', keepalive: true })
    draft.current = ''
  }
  useEffect(
    () => () => {
      task.current?.abort()
      discard()
    },
    [],
  )
  async function preview() {
    const controller = new AbortController()
    task.current = controller
    track({ stage: 'Validating orders' })
    fail(undefined)
    try {
      const { max_distance_m, pickup_probability, ...controls } = values
      const data = await runImport(
        d.id + '/adaptation',
        {
          ...controls,
          day,
          factor,
          value: values[factor],
        },
        controller.signal,
        track,
      )
      if (controller.signal.aborted || !data) return
      if (!data.registered) draft.current = data.id
      show(data)
    } catch (e) {
      if (!controller.signal.aborted) fail(e)
    } finally {
      track(undefined)
    }
  }
  async function register(run: boolean) {
    if (!result) return
    save(true)
    fail(undefined)
    try {
      if (!result.registered) {
        await post('/api/imports/' + result.id + '/confirm')
        draft.current = ''
        show({ ...result, registered: true })
        assetChanges.postMessage('')
        await query.invalidateQueries({ queryKey: ['datasets'] })
      }
      if (run) {
        for (const spec of result.experiments.slice(submitted.length)) {
          const exp = await post<Experiment>('/api/experiments', spec)
          submit((old) => [...old, exp])
          void query.invalidateQueries({ queryKey: ['experiments'] })
        }
      }
    } catch (e) {
      fail(e)
    } finally {
      save(false)
    }
  }
  const input = (key: string, name: string, numeric = true) => (
    <label>
      {t(name)}
      <input
        required
        type={numeric ? 'number' : 'text'}
        value={values[key]}
        min={0}
        max={key === 'pickup_probability' ? 1 : undefined}
        step={key === factor ? 'any' : 1}
        onChange={(e) =>
          set({ ...values, [key]: numeric && e.target.value !== '' ? +e.target.value : e.target.value })
        }
      />
    </label>
  )
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void preview()
        }}
      >
        <fieldset disabled={!!result || !!tracking}>
          <label>
            {t('Change one rule')}
            <select value={factor} onChange={(e) => setFactor(e.target.value as Factor)}>
              <option value="max_distance_m">{t(factors.max_distance_m)}</option>
              {d.derivation.pickup_probability != null && d.generated.parcel_type > 0 && (
                <option value="pickup_probability">{t(factors.pickup_probability)}</option>
              )}
            </select>
          </label>
          {input(factor, 'New value')}
          {input('window_start', 'Window start', false)}
          {input('window_end', 'Window end', false)}
          {input('pickups_per_platform', 'Pickups per platform')}
          {input('dropoffs_per_platform', 'Drop-offs per platform')}
          {input('partition_seed', 'Partition seed')}
          {input('seed', 'Run seed')}
        </fieldset>
        <p>
          {t('Baseline')} · {t(factors[factor])}{' '}
          {factor === 'max_distance_m' ? d.max_distance_m : d.derivation.pickup_probability}
          {' · '}
          {t('Import seed')} {d.seed} · {t('Two platforms split the day equally. Five couriers each.')}
        </p>
        {!result && !tracking && <Button size="sm">{t('Preview comparison')}</Button>}
      </form>
      {tracking && (
        <div className="row">
          <Loading text={tracking.stage} />
          <Button variant="outline" size="sm" onClick={() => task.current?.abort()}>
            {t('Cancel')}
          </Button>
        </div>
      )}
      <ErrorNotice error={error} />
      {result && (
        <>
          <SourceResults data={result} />
          <div className="row wrap">
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => {
                discard()
                show(undefined)
                submit([])
                fail(undefined)
              }}
            >
              {t('Change settings')}
            </Button>
            {result.registered ? (
              <small>
                {t('Registered')} · v{result.after.version}
              </small>
            ) : (
              <Button variant="outline" size="sm" disabled={saving} onClick={() => register(false)}>
                {t('Save new version')}
              </Button>
            )}
            {submitted.length < result.experiments.length && (
              <Button size="sm" disabled={saving} onClick={() => register(true)}>
                {t(result.registered ? 'Run both versions' : 'Save and run both versions')} · Greedy + MRA
              </Button>
            )}
          </div>
          {!!submitted.length && <ExperimentResults submitted={submitted} />}
        </>
      )}
    </>
  )
}

export function AdaptationComparison({ dataset: d }: { dataset: Dict }) {
  const [open, toggle] = useState(false)
  const [day, select] = useState(d.default_sources.test.P1)
  const defaults = useQuery({
    queryKey: ['adaptation-window', d.id, day],
    queryFn: ({ signal }) => api<Dict>('/api/datasets/' + d.id + '/adaptation-window?day=' + day, { signal }),
    enabled: open,
  })
  return (
    <details className="adaptation-compare" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>{t('Copy this version and compare one rule')}</summary>
      <div>
        <label>
          {t('Source date')}
          <select value={day} onChange={(e) => select(e.target.value)}>
            {d.sources.map((s: string) => (
              <option key={s} value={s}>
                {t(s)}
              </option>
            ))}
          </select>
        </label>
        <ErrorNotice error={defaults.error} />
        {defaults.isLoading && <Loading text={t('Reading source details…')} />}
        {defaults.data && <Compare key={day} dataset={d} day={day} defaults={defaults.data} />}
      </div>
    </details>
  )
}

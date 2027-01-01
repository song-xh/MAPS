import { t } from './i18n'
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, BookmarkCheck, GitFork, LoaderCircle, Plus, Save } from 'lucide-react'
import {
  api,
  label,
  methodLabel,
  methodKey,
  paymentName,
  post,
  shortDate,
  type Dict,
  type Experiment,
  type Run,
} from './api'
import { locationParams, runLink, viewQuery, type ProbePosition } from './study'
import { Button, ErrorNotice, Loading } from './ui'
import { PolicyHistory, ProbeReport, type Policy, type ProbeResult, type Summary } from './probeReport'
import { probeQuery } from './ProbeHistory'
import { ProbeBranch, openBranch } from './ProbeBranch'
import './probe.css'

export type Options = {
  platforms: string[]
  frames: number
  reason: string | null
  mechanism: string
  mechanisms: string[]
  methods: Policy[]
  extras: Policy[]
  saved: Summary[]
}
const modes = {
  pool: 'Pool actions',
  batch: 'One batch · platform policy',
  mechanism: 'One batch · global mechanism',
}

function openRecord(saved: Summary, query: URLSearchParams, draft = false, parcel = saved.parcel_id) {
  query.set('batch', String(saved.batch))
  query.set('platform', saved.platform)
  if (parcel) query.set('parcel', parcel)
  if (!draft) query.set('probe', saved.id)
  location.hash = runLink(saved.run_id, 'probe', query)
}

type TrackPosition = { onPosition: (position: ProbePosition) => void }

export default function Probe({
  run,
  experiment,
  onPosition,
}: { run: Run; experiment: Experiment } & TrackPosition) {
  const id = locationParams().get('probe')
  const branch = locationParams().get('branch')
  const path = '/api/runs/' + run.id + '/probes'
  const url = path + '?' + viewQuery()
  const options = useQuery({
    queryKey: ['probes', url, run.status],
    queryFn: () => api<Options>(url),
    staleTime: 0,
  })
  const saved = useQuery({
    ...probeQuery(run.id, id),
    enabled: !!id,
    refetchOnMount: 'always',
    retry: false,
  })
  const shared = useQuery({
    queryKey: ['shared', run.id],
    queryFn: ({ signal }) => api<Dict>('/api/runs/' + run.id + '/shared', { signal }),
    enabled: !!run.frames && (!!id || locationParams().has('parcel')),
    staleTime: Infinity,
    structuralSharing: false,
  })
  const records = options.data?.saved ?? []
  if (branch) {
    return (
      <div className="probe">
        <ErrorNotice error={options.error} />
        {options.isLoading && <Loading text={t('Reading probe…')} />}
        {options.data && (
          <ProbeBranch run={run} options={options.data} branch={branch} onPosition={onPosition} />
        )}
      </div>
    )
  }
  function reopen(key: string, parcel?: string) {
    const record = records.find((r) => r.id === key)
    if (!record) return
    const query = viewQuery()
    if (record.seed !== run.seed) query.delete('pins')
    openRecord(record, query, false, parcel)
  }
  return (
    <div className="probe">
      <header className="between">
        <div>
          <h2 className="row">
            {id ? <BookmarkCheck size={19} /> : <GitFork size={19} />}
            {id ? t('Saved probe') : t('Decision probe')}
          </h2>
          <p>{t('Probes are saved separately and excluded from paired statistics.')}</p>
        </div>
        <div className="row wrap">
          {saved.data && (
            <Button variant="outline" onClick={() =>
              openBranch(run.id, saved.data!.batch, saved.data!.platform, saved.data!.parcel_id)
            }>
              <GitFork /> {t('Short branch')}
            </Button>
          )}
          <select
            aria-label={t('Saved probes')}
            disabled={!records.length}
            value={id ?? ''}
            onChange={(e) => reopen(e.target.value)}
          >
            <option value="" disabled>
              {t('Saved probes ·')} {records.length}
            </option>
            {records.map((r) => (
              <option value={r.id} key={r.id}>
                B{r.batch} · {r.platform} · {t(modes[r.mode])} · {methodLabel(r)} {t('· Seed')} {r.seed}
                {' · '}
                {shortDate(r.created_at)} · #{r.id.slice(0, 6)}
              </option>
            ))}
          </select>
          {id && (
            <Button
              variant="outline"
              onClick={() =>
                saved.data
                  ? openRecord(saved.data, viewQuery(), true)
                  : (location.hash = runLink(run.id, 'probe'))
              }
            >
              <Plus /> {t('New probe')}
            </Button>
          )}
        </div>
      </header>
      <ErrorNotice error={options.error || saved.error} />
      {(id ? saved.isLoading : options.isLoading) && <Loading text={t('Reading probe…')} />}
      {id && saved.data && !saved.error && (
        <ProbeReport
          data={saved.data}
          records={records}
          path={path + '/' + id}
          catalog={shared.data?.catalog}
          experiment={experiment}
          onPosition={onPosition}
        />
      )}
      {!id && options.data && (
        <Setup
          options={options.data}
          url={url}
          run={run}
          catalog={shared.data?.catalog}
          onPosition={onPosition}
        />
      )}
    </div>
  )
}

function Setup({
  options,
  run,
  url,
  catalog,
  onPosition,
}: { options: Options; run: Run; url: string; catalog?: Dict } & TrackPosition) {
  const params = locationParams()
  const { methods, extras, platforms, frames, mechanism, mechanisms } = options
  const [batch, setBatch] = useState(params.get('batch') ?? '1')
  const preferred = params.get('platform') || run.settings.primary_platform
  const [platform, setPlatform] = useState(platforms.includes(preferred) ? preferred : platforms[0])
  const [mode, setMode] = useState<Summary['mode']>('pool')
  const [replacement, setReplacement] = useState(mechanisms[0])
  const [future, setFuture] = useState(false)
  const [additional, setAdditional] = useState<string[]>([])
  const focus = params.get('parcel')
  const owner = focus && (catalog?.[focus]?.origin || params.get('platform'))
  const parcel = owner && owner !== platform ? null : focus
  useEffect(() => onPosition({ batch, platform, parcel }), [batch, platform, parcel, onPosition])
  const reference = methods[0]
  const candidates = mode === 'mechanism' ? [reference] : methods
  const origin = run.settings.platform_policies?.[platform] || run.algorithm
  const client = useQueryClient()
  const execute = useMutation({
    mutationFn: () =>
      post<ProbeResult>(url, {
        batch: Number(batch),
        platform,
        parcel_id: parcel,
        mode,
        allow_future: future,
        ...(mode === 'mechanism' ? { mechanism: replacement } : { extra_methods: additional }),
      }),
    onSuccess: (result) => {
      client.setQueryData(['probe', run.id, result.id], result)
      void client.invalidateQueries({ queryKey: ['probes'] })
    },
  })
  if (options.reason) return <p className="notice">{t(options.reason)}</p>
  return (
    <form
      className="probe-setup"
      onSubmit={(event) => {
        event.preventDefault()
        execute.mutate(undefined, { onSuccess: (result) => openRecord(result, viewQuery()) })
      }}
    >
      <fieldset className="panel probe-controls" disabled={execute.isPending}>
        <div>
          <h3>
            {methodLabel(run)} {t('· Seed')} {run.seed}
          </h3>
          <small title={run.id}>
            {t('Reference #')}
            {run.id.slice(0, 8)} · {paymentName(mechanism)}
          </small>
        </div>
        <div className="probe-fields">
          <label>
            {t('Physical batch · 1–')}
            {frames}
            <input
              type="number"
              required
              min={1}
              max={frames}
              value={batch}
              onChange={(e) => setBatch(e.target.value)}
            />
          </label>
          <label>
            {t('Target platform')}
            <select
              required
              disabled={platforms.length === 1}
              value={platform}
              onChange={(e) => setPlatform(e.target.value)}
            >
              {platforms.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
        </div>
        {parcel && (
          <small title={parcel}>
            {t('Selected parcel ·')} {catalog?.[parcel]?.label ?? parcel}
          </small>
        )}
        <hr />
        <h3>{t('Probe scope')}</h3>
        {(Object.keys(modes) as Summary['mode'][]).map((key) => (
          <label className="probe-choice" key={key}>
            <input
              type="radio"
              name="probe-scope"
              checked={mode === key}
              disabled={key === 'mechanism' && !mechanisms.length}
              onChange={() => setMode(key)}
            />
            <span>
              <b>{t(modes[key])}</b>
              <small>
                {key === 'pool'
                  ? t('Compare decisions on the same inputs. The clock stays fixed.')
                  : key === 'batch'
                    ? run.algorithm === 'mixed'
                      ? t('Replace only the pool policy. Keep the matcher and cooperation mechanism fixed.')
                      : t(
                          'Replace the policy and its local matcher on one platform. Keep the mechanism fixed.',
                        )
                    : t('Change cooperation across all platforms. Keep every local policy fixed.')}
              </small>
            </span>
          </label>
        ))}
        <Button
          type="button"
          variant="outline"
          onClick={() => openBranch(run.id, Number(batch), platform, parcel)}
          disabled={!Number.isInteger(Number(batch)) || Number(batch) < 1 || Number(batch) > frames}
        >
          <GitFork /> {t('Short branch')}
        </Button>
        {mode === 'mechanism' && (
          <label>
            {t('Replacement mechanism')}
            <select required value={replacement} onChange={(e) => setReplacement(e.target.value)}>
              {mechanisms.map((m) => (
                <option key={m} value={m}>
                  {paymentName(m)}
                </option>
              ))}
            </select>
          </label>
        )}
        <hr />
        <label className="probe-choice">
          <input type="checkbox" checked={future} onChange={(e) => setFuture(e.target.checked)} />
          <span>{t('Allow access to future orders')}</span>
        </label>
        {reference?.future_orders && !future && (
          <p className="notice">{t('The reference needs access to future orders for verification.')}</p>
        )}
        <Button disabled={execute.isPending || (reference?.future_orders && !future)}>
          {execute.isPending ? <LoaderCircle className="spin" /> : <Save />}
          {execute.isPending ? t('Replaying reference…') : t('Run & save probe')}
        </Button>
        <ErrorNotice error={execute.error} />
      </fieldset>
      <section className="panel probe-policies">
        <div className="probe-pad">
          <h3>
            {mode === 'mechanism' ? (
              <>
                {paymentName(mechanism)} <ArrowRight size={15} /> {paymentName(replacement)}
              </>
            ) : (
              <>
                {platform} · {label(origin)} {t('and alternatives')}
              </>
            )}
          </h3>
          <p>
            {mode === 'pool'
              ? t('Verify the original pool actions, then compare methods on the same pre-decision inputs.')
              : t('Verify the original batch, then test each change in isolation. Profit covers one batch.')}
          </p>
        </div>
        <PolicyTable methods={candidates} reference={run.id} future={future} />
        {run.settings.variant_id && (
          <p>
            {t(
              'Probes keep the reference fleet and history. Open Variants to compare complete runs under different operating conditions.',
            )}
          </p>
        )}
        {mode !== 'mechanism' && extras.length > 0 && (
          <details>
            <summary>
              {t('Additional policies ·')} {additional.length} {t('selected')}
            </summary>
            <p>{t('Built-in defaults. These policies have no recorded run in this comparison.')}</p>
            <PolicyTable methods={extras} future={future} selected={additional} change={setAdditional} />
          </details>
        )}
      </section>
    </form>
  )
}

function PolicyTable({
  methods,
  reference,
  future,
  selected,
  change,
}: {
  methods: Policy[]
  reference?: string
  future: boolean
  selected?: string[]
  change?: (algorithms: string[]) => void
}) {
  return (
    <div className="scroll">
      <table className="grid-table">
        <thead>
          <tr>
            <th>{t('Method')}</th>
            <th>{t('Policy history')}</th>
            <th>{t('Future orders')}</th>
            <th>{t('Availability')}</th>
          </tr>
        </thead>
        <tbody>
          {methods.map((m) => {
            const blocked = m.future_orders && !future
            return (
              <tr key={methodKey(m)}>
                <td>
                  <label className="row">
                    {selected && change && (
                      <input
                        type="checkbox"
                        disabled={!m.supported}
                        checked={selected.includes(m.algorithm)}
                        onChange={(e) =>
                          change(
                            e.target.checked
                              ? [...selected, m.algorithm]
                              : selected.filter((name) => name !== m.algorithm),
                          )
                        }
                      />
                    )}
                    <b>{methodLabel(m)}</b>
                  </label>
                  {m.run_id === reference && <small>{t('Reference')}</small>}
                  {m.run_id && <small title={m.run_id}>#{m.run_id.slice(0, 8)}</small>}
                </td>
                <td>
                  <PolicyHistory method={m} />
                </td>
                <td>{m.future_orders ? t('Required') : t('Unused')}</td>
                <td className={!m.supported || blocked ? 'probe-warning' : 'probe-ok'}>
                  {!m.supported ? t(m.reason || 'Unsupported') : blocked ? t('Access off') : t('Available')}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

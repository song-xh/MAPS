import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, BookmarkCheck, GitFork, LoaderCircle, Plus, Save } from 'lucide-react'
import { api, label, methodLabel, methodKey, paymentName, post, shortDate, type Dict, type Experiment, type Run } from './api'
import { locationParams, runLink, viewQuery, type ProbePosition } from './study'
import { Button, ErrorNotice, Loading } from './ui'
import { PolicyHistory, ProbeReport, type Policy, type ProbeResult, type Summary } from './probeReport'
import './probe.css'

type Options = {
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

function openRecord(saved: Summary, query: URLSearchParams, draft = false) {
  query.set('batch', String(saved.batch))
  query.set('platform', saved.platform)
  if (saved.parcel_id) query.set('parcel', saved.parcel_id)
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
  const path = '/api/runs/' + run.id + '/probes'
  const url = path + '?' + viewQuery()
  const options = useQuery({
    queryKey: ['probes', url, run.status],
    queryFn: () => api<Options>(url),
    staleTime: 0,
  })
  const saved = useQuery({
    queryKey: ['probe', run.id, id],
    queryFn: () => api<ProbeResult>(path + '/' + id),
    enabled: !!id,
    staleTime: Infinity,
  })
  const shared = useQuery({
    queryKey: ['shared', run.id],
    queryFn: ({ signal }) => api<Dict>('/api/runs/' + run.id + '/shared', { signal }),
    enabled: !!run.frames && (!!id || locationParams().has('parcel')),
    staleTime: Infinity,
    structuralSharing: false,
  })
  const records = options.data?.saved ?? []
  function reopen(key: string) {
    const record = records.find((r) => r.id === key)
    if (!record) return
    const query = viewQuery()
    if (record.seed !== run.seed) query.delete('pins')
    openRecord(record, query)
  }
  return (
    <div className="probe">
      <header className="between">
        <div>
          <h2 className="row">
            {id ? <BookmarkCheck size={19} /> : <GitFork size={19} />}
            {id ? 'Saved probe' : 'Decision probe'}
          </h2>
          <p>Probes are saved separately and excluded from paired statistics.</p>
        </div>
        <div className="row wrap">
          <select
            aria-label="Saved probes"
            disabled={!records.length}
            value={id ?? ''}
            onChange={(e) => reopen(e.target.value)}
          >
            <option value="" disabled>
              Saved probes · {records.length}
            </option>
            {records.map((r) => (
              <option value={r.id} key={r.id}>
                B{r.batch} · {r.platform} · {modes[r.mode]} · {methodLabel(r)} · Seed {r.seed}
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
              <Plus /> New probe
            </Button>
          )}
        </div>
      </header>
      <ErrorNotice error={options.error || saved.error} />
      {(id ? saved.isLoading : options.isLoading) && <Loading text="Reading probe…" />}
      {id && saved.data && (
        <ProbeReport
          data={saved.data}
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
  if (options.reason) return <p className="notice">{options.reason}</p>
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
            {methodLabel(run)} · Seed {run.seed}
          </h3>
          <small title={run.id}>
            Reference #{run.id.slice(0, 8)} · {paymentName(mechanism)}
          </small>
        </div>
        <div className="probe-fields">
          <label>
            Physical batch · 1–{frames}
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
            Target platform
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
        {parcel && <small title={parcel}>Selected parcel · {catalog?.[parcel]?.label ?? parcel}</small>}
        <hr />
        <h3>Probe scope</h3>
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
              <b>{modes[key]}</b>
              <small>
                {key === 'pool'
                  ? 'Compare decisions on the same inputs. The clock stays fixed.'
                  : key === 'batch'
                    ? run.algorithm === 'mixed'
                      ? 'Replace only the pool policy. Keep the matcher and cooperation mechanism fixed.'
                      : 'Replace the policy and its local matcher on one platform. Keep the mechanism fixed.'
                    : 'Change cooperation across all platforms. Keep every local policy fixed.'}
              </small>
            </span>
          </label>
        ))}
        {mode === 'mechanism' && (
          <label>
            Replacement mechanism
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
          <span>Allow access to future orders</span>
        </label>
        {reference?.future_orders && !future && (
          <p className="notice">The reference needs access to future orders for verification.</p>
        )}
        <Button disabled={execute.isPending || (reference?.future_orders && !future)}>
          {execute.isPending ? <LoaderCircle className="spin" /> : <Save />}
          {execute.isPending ? 'Replaying reference…' : 'Run & save probe'}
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
                {platform} · {label(origin)} and alternatives
              </>
            )}
          </h3>
          <p>
            {mode === 'pool'
              ? 'Verify the original pool actions, then compare methods on the same pre-decision inputs.'
              : 'Verify the original batch, then test each change in isolation. Profit covers one batch.'}
          </p>
        </div>
        <PolicyTable methods={candidates} reference={run.id} future={future} />
        {run.settings.variant_id && (
          <p>
            Probes keep the reference fleet and history. Open Variants to compare complete runs under
            different operating conditions.
          </p>
        )}
        {mode !== 'mechanism' && extras.length > 0 && (
          <details>
            <summary>Additional policies · {additional.length} selected</summary>
            <p>Built-in defaults. These policies have no recorded run in this comparison.</p>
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
            <th>Method</th>
            <th>Policy history</th>
            <th>Future orders</th>
            <th>Availability</th>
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
                  {m.run_id === reference && <small>Reference</small>}
                  {m.run_id && <small title={m.run_id}>#{m.run_id.slice(0, 8)}</small>}
                </td>
                <td>
                  <PolicyHistory method={m} />
                </td>
                <td>{m.future_orders ? 'Required' : 'Unused'}</td>
                <td className={!m.supported || blocked ? 'probe-warning' : 'probe-ok'}>
                  {!m.supported ? m.reason || 'Unsupported' : blocked ? 'Access off' : 'Available'}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowUpRight, ChevronDown, Download, ListFilter } from 'lucide-react'
import { api, label, mechanismNames, modes, type Dict, type Experiment, type Run } from './api'
import { Baseline, Chart, clock, Panel } from './Analysis'
import { locationParams, runLink, stored, viewQuery } from './study'
import { Button, ErrorNotice, Loading } from './ui'
import './analysis.css'

type Props = { experiment: Experiment; run: Run }
type Patch = (next: Dict) => void
type Section = { data: Dict; group: Dict; state: Dict; update: Patch }
const money = (n?: number | null, signed = false) =>
  n == null
    ? '—'
    : (signed && n > 0 ? '+' : '') +
      n.toLocaleString('en-US', {
        minimumFractionDigits: 4,
        maximumFractionDigits: 4,
      })
const format = (s: string) => s.replaceAll('_', ' ')
const chartGrid = { top: 33, bottom: 30, left: 48, right: 22 }
const legend = { type: 'scroll', top: 0, left: 0, textStyle: { fontSize: 11 } }
const yAxis = {
  type: 'value',
  splitNumber: 4,
  splitLine: { lineStyle: { type: 'dashed', color: '#dee7f2' } },
}
const tooltip = { trigger: 'axis', confine: true, valueFormatter: (n: number) => money(n, true) }
const dataRows = (group: Dict) => group.methods.filter((m: Dict) => m.scope) as Dict[]
const status = (m: Dict, seed: number) => m.samples.find((s: Dict) => s.seed === seed)?.status ?? 'missing'

function inspect(data: Dict, run: string, batch: number, parcel?: string, stage = 4) {
  const search = viewQuery()
  const methods = data.sources.filter((r: Dict) => r.seed === data.seed)
  search.set('pins', JSON.stringify(Object.fromEntries(methods.map((r: Dict) => [r.variant_id || r.algorithm, r.id]))))
  search.set('batch', String(batch))
  search.set('stage', String(stage))
  if (parcel) search.set('parcel', parcel)
  location.hash = runLink(run, 'simulation', search)
}

function Gap({ value }: { value?: number | null }) {
  const color = value == null || value === 0 ? '' : value > 0 ? 'op-plus' : 'op-minus'
  return <strong className={color}>{money(value, true)}</strong>
}

function Controls({ data, state, update }: { data: Dict; state: Dict; update: Patch }) {
  const w = data.window
  const f: Dict = { start_s: w.first_s, end_s: w.limit_s, divergent: false, ...state.filters }
  const set = (patch: Dict) => update({ filters: { ...f, ...patch }, page: 0 })
  const bounds = Array.from(
    { length: Math.ceil((w.limit_s - w.first_s) / w.step_s) },
    (_, i) => w.first_s + i * w.step_s,
  )
  bounds.push(w.limit_s)
  return (
    <div className="op-filters an-row">
      <ListFilter size={17} />
      {['start_s', 'end_s'].map((key, i) => (
        <label key={key}>
          {i ? 'Until' : 'From'}
          <select value={f[key]} onChange={(e) => set({ [key]: Number(e.target.value) })}>
            {bounds
              .filter((t) => (i ? t > f.start_s : t < f.end_s))
              .map((t) => (
                <option key={t} value={t}>
                  {clock(t)}
                </option>
              ))}
          </select>
        </label>
      ))}
      {Object.entries({
        platform: 'All ledgers',
        region: 'All regions',
        parcel_type: 'All types',
        status: 'All outcomes',
      }).map(([key, title]) => (
        <select
          key={key}
          aria-label={title}
          value={f[key] ?? ''}
          onChange={(e) => set({ [key]: e.target.value })}
        >
          <option value="">{title}</option>
          {[...new Set<string>([...data.options[key], f[key]].filter(Boolean))].map((v) => (
            <option key={v} value={v}>
              {format(v)}
            </option>
          ))}
        </select>
      ))}
      <label>
        <input type="checkbox" checked={f.divergent} onChange={(e) => set({ divergent: e.target.checked })} />
        Pool disagreements only
      </label>
      <button onClick={() => update({ filters: {}, page: 0 })}>Reset</button>
    </div>
  )
}

function Headline({ data, group, update, state }: Section) {
  const rows = dataRows(group)
  return (
    <section className="an-card">
      <div className="an-between an-heading">
        <div>
          <h3>{mechanismNames[group.mechanism] ?? group.mechanism}</h3>
          <p>
            {modes[group.mode]} {group.owner} · Seed {data.seed} ·{' '}
            {data.restricted ? 'Linked credits' : 'Ledger OP'}
          </p>
        </div>
        <Baseline
          group={group}
          change={(key, method) => update({ baselines: { ...state.baselines, [key]: method }, page: 0 })}
        />
      </div>
      <div className="op-headlines">
        {group.methods.map((m: Dict) => {
          const s = m.scope
          const source = data.sources.find((r: Dict) => r.id === s?.run_id)
          const base = m.algorithm === group.baseline
          return (
            <div key={m.algorithm}>
              <span>
                {label(m.algorithm)} {base && group.methods.length > 1 && <small>Baseline</small>}
              </span>
              {s ? (
                <>
                  <div>
                    {base || s.gap == null ? <strong>{money(s.profit)}</strong> : <Gap value={s.gap} />}
                  </div>
                  <p>{base || s.gap == null ? 'OP' : 'Δ OP · ' + money(s.profit) + ' earned'}</p>
                  <small>
                    {source.local_matcher ? label(source.local_matcher) + ' matcher' : 'Matcher unavailable'}
                    {' · '}
                    {source.algorithm_version
                      ? 'Version ' + source.algorithm_version
                      : 'Version unavailable'}{' '}
                    ·{' '}
                    {source.future_orders == null
                      ? 'Future access unknown'
                      : source.future_orders
                        ? 'Future orders visible'
                        : 'No future orders'}
                  </small>
                </>
              ) : (
                <p>{status(m, data.seed)}</p>
              )}
            </div>
          )
        })}
      </div>
      {group.excluded.map((e: Dict) => (
        <p key={e.seed} className="op-warning">
          Seed {e.seed} excluded · {e.reasons.join(' · ')}
        </p>
      ))}
      {group.methods.length > 1 && !group.seeds.includes(data.seed) && (
        <p>
          This seed does not have a comparable, successful run for every method. Only individual results are
          shown.
        </p>
      )}
      {rows.map(
        ({ algorithm, scope }: Dict) =>
          scope.diagnostics.length > 0 && (
            <details key={algorithm} className="op-warning" open>
              <summary>{label(algorithm)} · Evidence limits</summary>
              {scope.diagnostics.slice(0, 5).map((message: string) => (
                <div key={message}>{message}</div>
              ))}
              {scope.diagnostics.length > 5 && <div>{scope.diagnostics.length - 5} more in the report.</div>}
            </details>
          ),
      )}
    </section>
  )
}

function Trend({ data, group, state, update }: Section) {
  const rows = dataRows(group)
  if (!rows.length) return null
  const paired = rows.length > 1 && group.seeds.includes(data.seed)
  const batch = state.perBatch
  const value = paired ? (batch ? 'batch_gap' : 'gap') : batch ? 'delta' : 'profit'
  const shown = rows.filter((m) => !paired || m.algorithm !== group.baseline)
  const points: Dict[] = shown[0].scope.timeline
  const selected = points.find((p) => p.batch === state.focus?.batch)
  const title = (batch ? 'Batch' : 'Cumulative') + (paired ? ' OP gap' : ' OP')
  const option = {
    grid: chartGrid,
    legend,
    yAxis,
    tooltip,
    xAxis: {
      type: 'category',
      data: points.map((p) => '#' + p.batch + ' · ' + clock(p.time_s)),
      axisLabel: { hideOverlap: true, formatter: (s: string) => s.split(' · ')[1] },
    },
    series: shown.map((m, i) => ({
      type: batch ? 'bar' : 'line',
      name: label(m.algorithm),
      symbol: i % 2 ? 'diamond' : 'circle',
      symbolSize: points.length > 40 ? 5 : 8,
      barMaxWidth: 36,
      data: m.scope.timeline.map((p: Dict) => p[value]),
      markLine: !i &&
        selected && {
          silent: true,
          symbol: 'none',
          lineStyle: { type: 'dashed', color: '#7083a1' },
          label: { formatter: '#' + selected.batch },
          data: [{ xAxis: points.indexOf(selected) }],
        },
    })),
  }
  const f = data.filters
  const source = [
    'Seed ' + data.seed,
    paired && 'vs ' + label(group.baseline),
    f.platform || 'All ledgers',
    clock(f.start_s) + '–' + clock(f.end_s),
    f.region,
    f.parcel_type,
    f.status,
    f.divergent && 'Pool disagreements',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Panel
      title={title}
      subtitle={paired ? 'Method minus ' + label(group.baseline) : 'Selected decision window'}
      tools={
        <div className="an-switch">
          {['Cumulative', 'Per batch'].map((s, i) => (
            <button key={s} aria-pressed={!!batch === !!i} onClick={() => update({ perBatch: !!i })}>
              {s}
            </button>
          ))}
        </div>
      }
    >
      <Chart
        title={title}
        option={option}
        source={source}
        caption="Select a point or bar to open that batch."
        onClick={(e) => inspect(data, shown[e.seriesIndex].scope.run_id, points[e.dataIndex].batch)}
      />
      {selected && (
        <div className="an-row op-batch">
          <button onClick={() => inspect(data, data.run_id, selected.batch, state.focus.parcel)}>
            Batch {selected.batch} <ArrowUpRight size={13} />
          </button>
          {shown.map((m) => (
            <span key={m.algorithm}>
              {label(m.algorithm)}{' '}
              <Gap value={m.scope.timeline[points.indexOf(selected)][paired ? 'batch_gap' : 'delta']} />
            </span>
          ))}
        </div>
      )}
      {state.focus?.batch && !selected && <p>Batch {state.focus.batch} falls outside this window.</p>}
    </Panel>
  )
}

function Seeds({ data, group, go }: { data: Dict; group: Dict; go: (seed: number) => void }) {
  const paired = group.methods.length > 1
  const shown: Dict[] = group.methods.filter((m: Dict) => !paired || m.algorithm !== group.baseline)
  const value = (m: Dict, seed: number) => {
    const row = m.samples.find((s: Dict) => s.seed === seed)
    return (paired ? row?.delta.profit : row?.profit) ?? null
  }
  const chart = {
    grid: chartGrid,
    legend,
    tooltip,
    yAxis,
    xAxis: { type: 'category', data: data.seeds.map((s: number) => 'Seed ' + s) },
    series: shown.map((m) => ({
      type: 'bar',
      name: label(m.algorithm),
      barMaxWidth: 55,
      data: data.seeds.map((s: number) => value(m, s)),
      label: {
        show: data.seeds.length * shown.length <= 6,
        position: 'inside',
        formatter: ({ value }: Dict) => money(value, paired),
      },
    })),
  }
  const title = paired ? 'Paired OP differences' : 'OP by seed'
  return (
    <Panel
      title={title}
      subtitle={'Full runs · ' + (paired ? 'vs ' + label(group.baseline) : 'Single method')}
      tools={<b className="an-sample">n = {group.seeds.length}</b>}
    >
      {!!group.seeds.length && (
        <Chart
          title={title}
          height={148}
          option={chart}
          source={[data.experiment, group.mechanism, paired && 'vs ' + label(group.baseline)]
            .filter(Boolean)
            .join(' · ')}
          caption="Select a bar to inspect a seed."
          onClick={(e) => go(data.seeds[e.dataIndex])}
        />
      )}
      <div className="an-scroll op-seeds">
        <table>
          <thead>
            <tr>
              <th>Method</th>
              {data.seeds.map((s: number) => (
                <th key={s}>
                  <button onClick={() => go(s)}>Seed {s}</button>
                </th>
              ))}
              <th>Mean</th>
              <th>SD</th>
              <th>95% t interval</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((m) => {
              const stats = (paired ? m.differences : m.statistics).profit
              const signs = data.seeds.map((s: number) => Math.sign(value(m, s)))
              return (
                <tr key={m.algorithm}>
                  <td>
                    {label(m.algorithm)}
                    {paired && signs.includes(-1) && signs.includes(1) && <small>Sign reversal</small>}
                  </td>
                  {data.seeds.map((s: number) => (
                    <td key={s}>
                      {value(m, s) == null ? (
                        status(m, s) === 'succeeded' ? (
                          'Unpaired'
                        ) : (
                          status(m, s)
                        )
                      ) : (
                        <button onClick={() => go(s)}>
                          <Gap value={value(m, s)} />
                        </button>
                      )}
                    </td>
                  ))}
                  <td>
                    <Gap value={stats.mean} />
                  </td>
                  <td>{money(stats.sd)}</td>
                  <td>
                    {stats.n > 1 ? (
                      <>
                        {money(stats.lower)}
                        <br />
                        to {money(stats.upper)}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p>
        {group.seeds.length < 2
          ? 'Intervals need at least two shared successful seeds.'
          : 'Small samples can give wide intervals. Select a seed to inspect all methods.'}
      </p>
    </Panel>
  )
}

function Ledgers({ data, group, update, state }: Section) {
  const rows = dataRows(group)
  if (!rows.length) return null
  return (
    <Panel title="Platform contributions" subtitle="Select an earning platform to filter its order credits.">
      <div className="an-scroll">
        <table>
          <thead>
            <tr>
              {[
                'Ledger',
                'Method',
                'Local',
                'Cross · origin',
                'Cross · serving',
                'Drop-off',
                'OP',
                'Δ OP',
                'Unattributed',
              ].map((s) => (
                <th key={s}>{s}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows[0].scope.platforms.flatMap(({ platform }: Dict) =>
              rows.map((m) => {
                const row = m.scope.platforms.find((p: Dict) => p.platform === platform)
                if (!row) return null
                return (
                  <tr key={platform + m.algorithm}>
                    <td>
                      <button
                        onClick={() =>
                          update({
                            filters: { ...state.filters, platform: data.filters.platform ? '' : platform },
                          })
                        }
                      >
                        {platform}
                        {data.filters.platform && ' ×'}
                      </button>
                    </td>
                    <td>{label(m.algorithm)}</td>
                    {['local_profit', 'origin_profit', 'serving_profit', 'dropoff_profit', 'profit'].map(
                      (k) => (
                        <td key={k}>{money(row[k])}</td>
                      ),
                    )}
                    <td>
                      <Gap value={row.gap} />
                    </td>
                    <td>{money(row.unattributed)}</td>
                  </tr>
                )
              }),
            )}
          </tbody>
        </table>
      </div>
      <details className="op-audit">
        <summary>
          Ledger reconciliation ·{' '}
          {rows.every((m) => !m.scope.diagnostics.length) ? 'Matched' : 'Review evidence'}
        </summary>
        <p>
          Attribution covers the selected time and ledgers before order filters. The full-run gap compares the
          summary with all entries.
        </p>
        <div className="an-scroll">
          <table>
            <thead>
              <tr>
                {[
                  'Method',
                  'Ledger',
                  'Attributed',
                  'Unattributed',
                  'Full ledger',
                  'Summary gap',
                  'Events',
                ].map((s) => (
                  <th key={s}>{s}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ algorithm, scope: s }) => (
                <tr key={algorithm}>
                  <td>{label(algorithm)}</td>
                  {['ledger', 'attributed', 'unattributed', 'ledger_total', 'summary_gap'].map((k) => (
                    <td key={k}>{money(s[k])}</td>
                  ))}
                  <td>
                    {!s.legacy && (
                      <a href={'/api/runs/' + s.run_id + '/artifacts/events.jsonl'}>events.jsonl</a>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Panel>
  )
}

function Evidence({ data, rows, pid }: { data: Dict; rows: Dict[]; pid: string }) {
  const parcel = data.parcels[pid]
  return (
    <div className="op-evidence">
      <div className="an-between">
        <b>
          {parcel.label} · {format(parcel.parcel_type)} · {parcel.region} · Arrived {clock(parcel.arrival_s)}
        </b>
        <code>{pid}</code>
      </div>
      <div className="op-methods">
        {rows.map(({ algorithm, scope: s }) => {
          const order = s.orders[pid]
          if (!order) return <p key={algorithm}>{label(algorithm)} · No matching catalog entry</p>
          const links = order.events.filter((e: Dict) => e.type !== 'item_economic_attribution')
          return (
            <div key={algorithm}>
              <div className="an-between">
                <strong>{label(algorithm)}</strong>
                <b>{money(order.profit)} OP</b>
              </div>
              <p>
                {format(order.status)} {order.serving && ' · ' + parcel.origin + ' → ' + order.serving}
                {order.payment != null && ' · Transfer ' + money(order.payment)} {order.contract}
              </p>
              {order.assignment_id && <code>{order.assignment_id}</code>}
              {order.credits.map((credit: Dict) => (
                <div className="op-credit" key={credit.platform}>
                  <span>
                    {credit.platform} · {format(credit.component)}
                    <small>
                      Event {credit.line} · ledger line {credit.ledger_line ?? 'unavailable'}
                    </small>
                  </span>
                  <b>{money(credit.amount)}</b>
                </div>
              ))}
              {!order.credits.length && (
                <p>{order.profit == null ? 'Order credit unavailable.' : 'No credit in this selection.'}</p>
              )}
              <div className="op-events">
                {links.map((e: Dict) => {
                  const name = e.action || format(e.event_type || e.to_status || e.type)
                  const time = data.window.first_s + (e.frame - 1) * data.window.step_s
                  return (
                    <button
                      key={e.line}
                      title={'Open batch ' + e.frame + ' · events.jsonl line ' + e.line}
                      onClick={() => inspect(data, s.run_id, e.frame, pid, e.type === 'decision' ? 1 : 4)}
                    >
                      #{e.frame} · {name}
                      {time >= data.window.limit_s && ' · after cutoff'} <ArrowUpRight size={12} />
                    </button>
                  )
                })}
              </div>
              {!!links.length && (
                <details>
                  <summary>Raw events · {s.run_id.slice(0, 8)}</summary>
                  <pre>{JSON.stringify(order.events, null, 2)}</pre>
                </details>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Orders({ data, group, state, update }: Section) {
  const heading = useRef<HTMLDivElement>(null)
  const rows = dataRows(group)
  if (!rows.length || !rows.some((m) => !m.scope.legacy)) return null
  const paired = rows.length > 1 && group.seeds.includes(data.seed)
  const parcels: Dict[] = Object.values(data.parcels)
  const score = (p: Dict) =>
    Math.max(
      ...rows.map((m) => {
        const o = m.scope.orders[p.parcel_id]
        return Math.abs((paired ? o?.gap : o?.profit) ?? 0)
      }),
    )
  const ordered = parcels.sort(
    (a, b) =>
      (state.sort !== 'parcel' ? score(b) - score(a) : 0) ||
      a.label.localeCompare(b.label, 'en', { numeric: true }),
  )
  const pageSize = 15
  const focus = state.focus?.parcel
  const selected = focus && data.parcels[focus]
  const page = Math.max(
    0,
    Math.min(
      state.page ?? Math.floor(ordered.indexOf(selected) / pageSize),
      Math.ceil(ordered.length / pageSize) - 1,
    ),
  )
  const showPage = (page: number) => update({ page, focus: {} })
  return (
    <Panel
      title="Order contributions"
      subtitle="The same amounts grouped by origin order. Transfers are already included."
      tools={
        <select
          aria-label="Order sort"
          value={state.sort ?? 'amount'}
          onChange={(e) => update({ sort: e.target.value, page: undefined })}
        >
          <option value="amount">{paired ? 'Largest absolute gap' : 'Largest absolute OP'}</option>
          <option value="parcel">Order number</option>
        </select>
      }
    >
      {selected && <Evidence data={data} rows={rows} pid={focus} />}
      {focus && !selected && <p className="op-warning">The selected order is outside this cohort.</p>}
      {!!ordered.length ? (
        <>
          <div className="an-scroll op-orders" ref={heading}>
            <table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Region</th>
                  <th>Type</th>
                  {rows.map((m) => (
                    <th key={m.algorithm}>
                      {label(m.algorithm)} · OP
                      {m.algorithm !== group.baseline && paired && ' / Δ'}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {ordered.slice(page * pageSize, (page + 1) * pageSize).map((p) => {
                  const pid = p.parcel_id
                  const list: Dict[] = rows.map((m) => m.scope.orders[pid])
                  const choose = () => {
                    update({
                      page,
                      focus:
                        pid === focus
                          ? {}
                          : {
                              parcel: pid,
                              batch:
                                list.find((o) => o?.batch)?.batch ??
                                list.find((o) => o?.events.length)?.events[0].frame,
                            },
                    })
                    const panel = heading.current?.closest('.an-card')
                    if (panel && panel.getBoundingClientRect().top < 0) panel.scrollIntoView()
                  }
                  return (
                    <tr key={pid} aria-selected={pid === focus} onClick={choose}>
                      <td>
                        <button aria-expanded={pid === focus}>
                          {p.label} <ChevronDown size={12} />
                        </button>
                      </td>
                      <td>{p.region ?? '—'}</td>
                      <td>{p.parcel_type}</td>
                      {list.map((o, i) => (
                        <td key={rows[i].algorithm}>
                          {money(o?.profit)} {o?.gap != null && <Gap value={o.gap} />}
                          <small>
                            {o ? format(o.status) : 'No evidence'}
                            {o?.batch && ' · #' + o.batch}
                          </small>
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {ordered.length > pageSize && (
            <div className="an-between op-pagination">
              <Button size="sm" variant="outline" disabled={!page} onClick={() => showPage(page - 1)}>
                Previous
              </Button>
              <span>
                {page * pageSize + 1}–{Math.min((page + 1) * pageSize, ordered.length)} of {ordered.length}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={(page + 1) * pageSize >= ordered.length}
                onClick={() => showPage(page + 1)}
              >
                Next
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="an-empty">No orders match this selection.</div>
      )}
      <p>
        Each row shows recorded outcomes. A difference in earnings alone cannot identify which earlier action
        caused it.
      </p>
    </Panel>
  )
}

export default function Profit(props: Props) {
  return <ProfitView key={location.hash} {...props} />
}

function ProfitView({ experiment, run }: Props) {
  const storage = 'profit/' + experiment.id
  const focusKey = 'profitFocus/' + run.id
  const [state, setState] = useState<Dict>(() => {
    const restore = locationParams().get('restore')
    const state = restore ? JSON.parse(restore) : stored(storage)
    if (state.selection && !state.selection.includes(run.id)) delete state.selection
    if (sessionStorage.getItem(focusKey)) return { ...state, focus: stored(focusKey), top: 0 }
    if (state.seed != null && state.seed !== run.seed) return { ...state, focus: {}, page: 0, top: 0 }
    return state
  })
  const update: Patch = (next) => setState((s) => ({ ...s, ...next }))
  useEffect(() => {
    sessionStorage.removeItem(focusKey)
    sessionStorage.setItem(storage, JSON.stringify({ ...state, seed: run.seed }))
  }, [storage, state, focusKey, run.seed])
  const search = viewQuery()
  for (const key of ['baselines', 'filters', 'selection']) {
    if (state[key]) search.set(key, JSON.stringify(state[key]))
  }
  const path = '/api/runs/' + run.id + '/profit'
  const query = useQuery({
    queryKey: [
      'profit',
      path,
      search.toString(),
      experiment.runs.map((r) => [r.id, r.status]),
      experiment.name,
    ],
    queryFn: () => api<Dict>(path + '?' + search),
    placeholderData: keepPreviousData,
  })
  const data = query.data
  const restored = useRef(false)
  useLayoutEffect(() => {
    if (data && !restored.current) {
      restored.current = true
      window.scrollTo(0, state.top ?? 0)
    }
  }, [data, state.top])
  const go = (seed: number) => {
    const rows: Dict[] = data?.sources.filter((r: Dict) => r.seed === seed && r.status === 'succeeded')
    const target = run.settings.variant_id
      ? rows.find((r) => r.variant_id === run.settings.variant_id)
      : rows.find((r) => r.algorithm === run.algorithm) ?? rows[0]
    if (!target || seed === run.seed) return
    const params = viewQuery()
    params.delete('pins')
    if (state.selection)
      params.set('pins', JSON.stringify(Object.fromEntries(rows.map((r) => [r.variant_id || r.algorithm, r.id]))))
    location.hash = runLink(target.id, 'profit', params)
  }
  if (query.error)
    return (
      <>
        <ErrorNotice error={query.error} />
        <Button onClick={() => setState({})}>Clear selection</Button>
      </>
    )
  if (!data) return <Loading text="Reading ledger entries and matched seeds…" />
  const downloads = new URLSearchParams(search)
  downloads.set('focus', JSON.stringify(state.focus ?? {}))
  downloads.set('selection', JSON.stringify(data.sources.map((s: Dict) => s.id)))
  const remember = () =>
    sessionStorage.setItem(storage, JSON.stringify({ ...state, seed: run.seed, top: window.scrollY }))
  return (
    <div className="an-wrap an-stack op-page" aria-busy={query.isPlaceholderData} onClickCapture={remember}>
      <div className="an-between">
        <div>
          <h2>{run.settings.variant_id ? 'Ledger · ' + run.settings.variant_name : 'Operating profit gap'}</h2>
          <p>Recorded earnings by decision batch, platform and order.{run.settings.variant_id && ' Open Variants for paired changes against the baseline.'}</p>
        </div>
        <div className="an-row">
          <Button
            size="sm"
            variant="outline"
            onClick={() => inspect(data, run.id, state.focus?.batch ?? 1, state.focus?.parcel)}
          >
            {state.focus?.parcel && data.parcels[state.focus.parcel]
              ? data.parcels[state.focus.parcel].label
              : 'Simulation'}
            {state.focus?.batch && ' · Batch ' + state.focus.batch} <ArrowUpRight />
          </Button>
          <label>
            Seed
            <select value={run.seed} onChange={(e) => go(Number(e.target.value))}>
              {data.seeds.map((s: number) => (
                <option
                  key={s}
                  disabled={!data.sources.some((r: Dict) => r.seed === s && r.status === 'succeeded'
                    && (!run.settings.variant_id || run.settings.variant_id === r.variant_id))}
                >
                  {s}
                </option>
              ))}
            </select>
          </label>
          {!query.isPlaceholderData &&
            ['html', 'csv', 'json'].map((ext) => (
              <Button asChild variant={ext === 'html' ? 'default' : 'outline'} size="sm" key={ext}>
                <a download href={path + '.' + ext + '?' + downloads}>
                  {ext === 'html' && <Download />}
                  {ext === 'html' ? 'HTML report' : ext.toUpperCase()}
                </a>
              </Button>
            ))}
        </div>
      </div>
      {state.selection && (
        <div className="an-row">
          Pinned report runs
          <button
            onClick={() => {
              update({ selection: undefined })
              location.hash = runLink(run.id, 'profit', new URLSearchParams())
            }}
          >
            Latest attempts
          </button>
        </div>
      )}
      <div>
        <Controls data={data} state={state} update={update} />
        <p>
          {Object.keys(data.parcels).length} of {data.sample_size} orders · End excluded · Region and type
          follow the origin order. Outcomes match any method. Disagreements can occur in any batch.
        </p>
      </div>
      {data.missing_methods.length > 0 && (
        <p>Unavailable for this seed · {data.missing_methods.map(label).join(', ')}</p>
      )}
      {data.groups.length > 1 && (
        <p>Each mechanism and evaluation profile has its own baseline and sample.</p>
      )}
      {data.groups.map((group: Dict) => {
        const section = { group, data, update, state }
        return (
          <div className="an-stack" key={group.key}>
            <Headline {...section} />
            <div className="an-grid">
              <Trend {...section} />
              <Seeds group={group} data={data} go={go} />
            </div>
            <Ledgers {...section} />
            <Orders {...section} />
          </div>
        )
      })}
    </div>
  )
}

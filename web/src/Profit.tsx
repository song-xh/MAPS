import { t } from './i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowUpRight, ChevronDown, Download, ListFilter } from 'lucide-react'
import {
  api,
  label,
  paymentName,
  methods as methodNames,
  modes,
  type Dict,
  type Experiment,
  type Run,
} from './api'
import { Baseline, Chart, clock, Panel, type Translate } from './Analysis'
import { ledgerWindow, locationParams, pinRuns, rememberWindow, runLink, stored, viewQuery } from './study'
import { Button, ErrorNotice, Loading } from './ui'
import { CopyLink } from './Research'
import { LedgerBridge } from './LedgerBridge'
import { ProfitLens, selectedPair } from './ProfitLens'
import { DecisionFinder } from './DecisionFinder'
import { OrderTrace } from './OrderTrace'
import './analysis.css'

type Props = { experiment: Experiment; run: Run; view?: Dict }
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
const format = (s: string) => t(s.replaceAll('_', ' '))

function diagnostic(message: string) {
  const incomplete = message.match(/^Batch (\d+) has incomplete or duplicate ledger or timing events\.$/)
  if (incomplete)
    return t('Batch {{batch}} has incomplete or duplicate ledger or timing events.', { batch: incomplete[1] })
  const credit = message.match(/^Batch (\d+) · (.+) has no recorded credit for (.+)\.$/)
  if (credit)
    return t('Batch {{batch}} · {{parcel}} has no recorded credit for {{platforms}}.', {
      batch: credit[1],
      parcel: credit[2],
      platforms: credit[3],
    })
  const ledger = message.match(/^Batch (\d+) · (\S+) ledger components differ from its OP increment\.$/)
  if (ledger)
    return t('Batch {{batch}} · {{platform}} ledger components differ from its OP increment.', {
      batch: ledger[1],
      platform: ledger[2],
    })
  const component = message.match(/^Batch (\d+) · (\S+) (.+) differs from order credits\.$/)
  if (component)
    return t('Batch {{batch}} · {{platform}} {{component}} differs from order credits.', {
      batch: component[1],
      platform: component[2],
      component: t(component[3]),
    })
  return t(message)
}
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
  const search = pinRuns(data)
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
          {i ? t('Until') : t('From')}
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
        platform: t('All ledgers'),
        region: t('All regions'),
        parcel_type: t('All types'),
        status: t('All outcomes'),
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
              {key === 'region' || key === 'platform' ? v : format(v)}
            </option>
          ))}
        </select>
      ))}
      <label>
        <input type="checkbox" checked={f.divergent} onChange={(e) => set({ divergent: e.target.checked })} />
        {t('Pool disagreements only')}
      </label>
      <button onClick={() => update({ filters: {}, page: 0 })}>{t('Reset')}</button>
    </div>
  )
}

function Headline({ data, group, update, state }: Section) {
  const rows = dataRows(group)
  return (
    <section className="an-card">
      <div className="an-between an-heading">
        <div>
          <h3>{paymentName(group.mechanism)}</h3>
          <p>
            {t(modes[group.mode])} {group.owner} {t('· Seed')} {data.seed} ·{' '}
            {t(group.future_orders == null ? 'Mixed order access' : group.future_orders ? 'Future orders' : 'Current orders')} ·{' '}
            {data.restricted ? t('Linked credits') : t('Ledger OP')}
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
                {label(m.algorithm)} {base && group.methods.length > 1 && <small>{t('Baseline')}</small>}
              </span>
              {s ? (
                <>
                  <div>
                    {base || s.gap == null ? <strong>{money(s.profit)}</strong> : <Gap value={s.gap} />}
                  </div>
                  <p>
                    {base || s.gap == null
                      ? 'OP'
                      : t('Δ OP · {{amount}} earned', { amount: money(s.profit) })}
                  </p>
                  <small>
                    {source.local_matcher
                      ? t('{{method}} matcher', { method: label(source.local_matcher) })
                      : t('Matcher unavailable')}
                    {' · '}
                    {source.algorithm_version
                      ? t('Version') + ' ' + source.algorithm_version
                      : t('Version unavailable')}{' '}
                    ·{' '}
                    {source.future_orders == null
                      ? t('Future access unknown')
                      : source.future_orders
                        ? t('Future orders visible')
                        : t('No future orders')}
                  </small>
                </>
              ) : (
                <p>{t(status(m, data.seed))}</p>
              )}
            </div>
          )
        })}
      </div>
      {group.excluded.map((e: Dict) => (
        <p key={e.seed} className="op-warning">
          {t('Seed')} {e.seed} {t('excluded ·')} {e.reasons.map((reason: string) => t(reason)).join(' · ')}
        </p>
      ))}
      {group.methods.length > 1 && !group.seeds.includes(data.seed) && (
        <p>
          {t(
            'This seed does not have a comparable, successful run for every method. Only individual results are shown.',
          )}
        </p>
      )}
      {rows.map(
        ({ algorithm, scope }: Dict) =>
          scope.diagnostics.length > 0 && (
            <details key={algorithm} className="op-warning" open>
              <summary>
                {label(algorithm)} {t('· Evidence limits')}
              </summary>
              {scope.diagnostics.slice(0, 5).map((message: string) => (
                <div key={message}>{diagnostic(message)}</div>
              ))}
              {scope.diagnostics.length > 5 && (
                <div>
                  {scope.diagnostics.length - 5} {t('more in the report.')}
                </div>
              )}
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
  const option = (tr: Translate) => ({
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
      name: tr(methodNames[m.algorithm] ?? m.algorithm),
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
  })
  const f = data.filters
  const source = (tr: Translate) =>
    [
      tr('Seed') + ' ' + data.seed,
      paired && tr('vs') + ' ' + tr(methodNames[group.baseline] ?? group.baseline),
      f.platform || tr('All ledgers'),
      clock(f.start_s) + '–' + clock(f.end_s),
      f.region,
      f.parcel_type && tr(f.parcel_type),
      f.status && tr(f.status),
      f.divergent && tr('Pool disagreements'),
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <Panel
      title={t(title)}
      subtitle={
        paired
          ? t('Method minus {{method}}', { method: label(group.baseline) })
          : t('Selected decision window')
      }
      tools={
        <div className="an-switch">
          {['Cumulative', 'Per batch'].map((s, i) => (
            <button key={s} aria-pressed={!!batch === !!i} onClick={() => update({ perBatch: !!i })}>
              {t(s)}
            </button>
          ))}
        </div>
      }
    >
      <Chart
        title={title}
        option={option}
        source={source}
        caption={t('Select a point or bar to open that batch.')}
        onClick={(e) => inspect(data, shown[e.seriesIndex].scope.run_id, points[e.dataIndex].batch)}
      />
      {selected && (
        <div className="an-row op-batch">
          <button onClick={() => inspect(data, data.run_id, selected.batch, state.focus.parcel)}>
            {t('Batch')} {selected.batch} <ArrowUpRight size={13} />
          </button>
          {shown.map((m) => (
            <span key={m.algorithm}>
              {label(m.algorithm)}{' '}
              <Gap value={m.scope.timeline[points.indexOf(selected)][paired ? 'batch_gap' : 'delta']} />
            </span>
          ))}
        </div>
      )}
      {state.focus?.batch && !selected && (
        <p>
          {t('Batch')} {state.focus.batch} {t('falls outside this window.')}
        </p>
      )}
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
  const chart = (tr: Translate) => ({
    grid: chartGrid,
    legend,
    tooltip,
    yAxis,
    xAxis: { type: 'category', data: data.seeds.map((s: number) => tr('Seed') + ' ' + s) },
    series: shown.map((m) => ({
      type: 'bar',
      name: tr(methodNames[m.algorithm] ?? m.algorithm),
      barMaxWidth: 55,
      data: data.seeds.map((s: number) => value(m, s)),
      label: {
        show: data.seeds.length * shown.length <= 6,
        position: 'inside',
        formatter: ({ value }: Dict) => money(value, paired),
      },
    })),
  })
  const title = paired ? 'Paired OP differences' : 'OP by seed'
  return (
    <Panel
      title={t(title)}
      subtitle={
        t('Full runs') + ' · ' + (paired ? t('vs') + ' ' + label(group.baseline) : t('Single method'))
      }
      tools={<b className="an-sample">n = {group.seeds.length}</b>}
    >
      {!!group.seeds.length && (
        <Chart
          title={title}
          height={148}
          option={chart}
          source={(tr) =>
            [
              data.experiment,
              group.mechanism,
              paired && tr('vs') + ' ' + tr(methodNames[group.baseline] ?? group.baseline),
            ]
              .filter(Boolean)
              .join(' · ')
          }
          caption={t('Select a bar to inspect a seed.')}
          onClick={(e) => go(data.seeds[e.dataIndex])}
        />
      )}
      <div className="an-scroll op-seeds">
        <table>
          <thead>
            <tr>
              <th>{t('Method')}</th>
              {data.seeds.map((s: number) => (
                <th key={s}>
                  <button onClick={() => go(s)}>
                    {t('Seed')} {s}
                  </button>
                </th>
              ))}
              <th>{t('Mean')}</th>
              <th>{t('SD')}</th>
              <th>{t('95% t interval')}</th>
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
                    {paired && signs.includes(-1) && signs.includes(1) && <small>{t('Sign reversal')}</small>}
                  </td>
                  {data.seeds.map((s: number) => (
                    <td key={s}>
                      {value(m, s) == null ? (
                        status(m, s) === 'succeeded' ? (
                          t('Unpaired')
                        ) : (
                          t(status(m, s))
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
                        {t('to')} {money(stats.upper)}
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
          ? t('Intervals need at least two shared successful seeds.')
          : t('Small samples can give wide intervals. Select a seed to inspect all methods.')}
      </p>
    </Panel>
  )
}

function Ledgers({ data, group, update, state }: Section) {
  const rows = dataRows(group)
  if (!rows.length) return null
  return (
    <Panel
      title={t('Platform contributions')}
      subtitle={t('Select an earning platform to filter its order credits.')}
    >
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
                'Repositioning cost',
                'Reconciliation gap',
              ].map((s) => (
                <th key={s}>{t(s)}</th>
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
                    <td>{money(row.reposition_cost)}</td>
                    <td>{money(row.residual)}</td>
                  </tr>
                )
              }),
            )}
          </tbody>
        </table>
      </div>
      <details className="op-audit">
        <summary>
          {t('Ledger reconciliation ·')}{' '}
          {rows.every((m) => !m.scope.diagnostics.length) ? t('Matched') : t('Review evidence')}
        </summary>
        <p>
          {t(
            'Attribution covers the selected time and ledgers before order filters. The full-run gap compares the summary with all entries.',
          )}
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
                  <th key={s}>{t(s)}</th>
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
          {parcel.label} · {format(parcel.parcel_type)} · {parcel.region} {t('· Arrived')}{' '}
          {clock(parcel.arrival_s)}
        </b>
        <code>{pid}</code>
      </div>
      <div className="op-methods">
        {rows.map(({ algorithm, scope: s }) => {
          const order = s.orders[pid]
          if (!order)
            return (
              <p key={algorithm}>
                {label(algorithm)} {t('· No matching catalog entry')}
              </p>
            )
          const links = order.events.filter((e: Dict) => e.type !== 'item_economic_attribution')
          return (
            <div key={algorithm}>
              <div className="an-between">
                <strong>{label(algorithm)}</strong>
                <b>{money(order.profit)} OP</b>
              </div>
              <p>
                {format(order.status)} {order.serving && ' · ' + parcel.origin + ' → ' + order.serving}
                {order.payment != null && ' · ' + t('Transfer') + ' ' + money(order.payment)} {order.contract}
              </p>
              {order.assignment_id && <code>{order.assignment_id}</code>}
              {order.credits.map((credit: Dict) => (
                <div className="op-credit" key={credit.platform}>
                  <span>
                    {credit.platform} · {format(credit.component)}
                    <small>
                      {t('Event')} {credit.line} {t('· ledger line')} {credit.ledger_line ?? t('unavailable')}
                    </small>
                  </span>
                  <b>{money(credit.amount)}</b>
                </div>
              ))}
              {!order.credits.length && (
                <p>
                  {order.profit == null ? t('Order credit unavailable.') : t('No credit in this selection.')}
                </p>
              )}
              <div className="op-events">
                {links.map((e: Dict) => {
                  const name = e.action ? t(e.action) : format(e.event_type || e.to_status || e.type)
                  const time = data.window.first_s + (e.frame - 1) * data.window.step_s
                  return (
                    <button
                      key={e.line}
                      title={t('Open batch {{batch}} · events.jsonl line {{line}}', {
                        batch: e.frame,
                        line: e.line,
                      })}
                      onClick={() => inspect(data, s.run_id, e.frame, pid, e.type === 'decision' ? 2 : 4)}
                    >
                      #{e.frame} · {name}
                      {time >= data.window.limit_s && ' · ' + t('after cutoff')} <ArrowUpRight size={12} />
                    </button>
                  )
                })}
              </div>
              {!!links.length && (
                <details>
                  <summary>
                    {t('Raw events ·')} {s.run_id.slice(0, 8)}
                  </summary>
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
      title={t('Order contributions')}
      subtitle={t('The same amounts grouped by origin order. Transfers are already included.')}
      tools={
        <select
          aria-label={t('Order sort')}
          value={state.sort ?? 'amount'}
          onChange={(e) => update({ sort: e.target.value, page: undefined })}
        >
          <option value="amount">{paired ? t('Largest absolute gap') : t('Largest absolute OP')}</option>
          <option value="parcel">{t('Order number')}</option>
        </select>
      }
    >
      {selected && <Evidence data={data} rows={rows} pid={focus} />}

      {!!ordered.length ? (
        <>
          <div className="an-scroll op-orders">
            <table>
              <thead>
                <tr>
                  <th>{t('Order')}</th>
                  <th>{t('Region')}</th>
                  <th>{t('Type')}</th>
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
                    const events: Dict[] = list.flatMap((o) => o?.events ?? [])
                    const decisions = events.filter((e) => e.type === 'decision')
                    const frames = (decisions.length ? decisions : events).map((e) => e.frame)
                    update({
                      page,
                      focus:
                        pid === focus
                          ? {}
                          : { parcel: pid, batch: frames.length ? Math.min(...frames) : undefined },
                    })
                    if (pid !== focus) window.scrollTo(0, 0)
                  }
                  return (
                    <tr key={pid} aria-selected={pid === focus} onClick={choose}>
                      <td>
                        <button aria-expanded={pid === focus}>
                          {p.label} <ChevronDown size={12} />
                        </button>
                      </td>
                      <td>{p.region ?? '—'}</td>
                      <td>{t(p.parcel_type)}</td>
                      {list.map((o, i) => (
                        <td key={rows[i].algorithm}>
                          {money(o?.profit)} {o?.gap != null && <Gap value={o.gap} />}
                          <small>
                            {o ? format(o.status) : t('No evidence')}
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
                {t('Previous')}
              </Button>
              <span>
                {t('{{first}}–{{last}} of {{total}}', {
                  first: page * pageSize + 1,
                  last: Math.min((page + 1) * pageSize, ordered.length),
                  total: ordered.length,
                })}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={(page + 1) * pageSize >= ordered.length}
                onClick={() => showPage(page + 1)}
              >
                {t('Next')}
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className="an-empty">{t('No orders match this selection.')}</div>
      )}
      <p>
        {t(
          'Each row shows recorded outcomes. A difference in earnings alone cannot identify which earlier action caused it.',
        )}
      </p>
    </Panel>
  )
}

function ViewLink({ data, focus, find, lens }: { data: Dict; focus: Dict; find?: string; lens?: Dict }) {
  const params = pinRuns(data)
  params.set(
    'restore',
    JSON.stringify({
      filters: data.filters,
      baselines: Object.fromEntries(data.groups.map((g: Dict) => [g.key, g.baseline])),
      focus,
      find,
      lens,
      ...(data.view ? {} : { selection: data.sources.map((s: Dict) => s.id) }),
    }),
  )
  return <CopyLink route={runLink(data.run_id, 'profit', params)} />
}

function initialView(storage: string, run: Run) {
  const params = locationParams()
  const restore = params.get('restore')
  const state = restore ? JSON.parse(restore) : stored(storage)
  if (!restore && params.has('window')) {
    const { start_s, end_s, platform, ...orderFilters } = state.filters ?? {}
    state.filters = { ...orderFilters, ...ledgerWindow(JSON.parse(params.get('window')!)) }
  }
  if (params.has('find') && !restore) return { find: params.get('find'), top: 0 }
  if (state.selection && !state.selection.includes(run.id)) delete state.selection
  if (params.has('batch') || params.has('parcel'))
    return {
      ...state,
      focus: { batch: Number(params.get('batch')) || undefined, parcel: params.get('parcel') || undefined },
      top: 0,
      page: undefined,
    }
  if (state.seed != null && state.seed !== run.seed) return { ...state, lens: undefined, focus: {}, page: 0, top: 0 }
  return state
}

export default function Profit({ experiment, run, view }: Props) {
  const storage = 'profit/' + experiment.id
  const [state, setState] = useState<Dict>(() => initialView(storage, run))
  useEffect(() => {
    const navigate = () => {
      if (location.hash.split('?')[0] === '#runs/' + run.id + '/profit') setState(initialView(storage, run))
    }
    window.addEventListener('hashchange', navigate)
    return () => window.removeEventListener('hashchange', navigate)
  }, [storage, run])
  const [undo, setUndo] = useState<Dict>()
  const update: Patch = (next) => {
    if (next.filters) setUndo(state.filters ?? {})
    const params = locationParams()
    const restore = params.get('restore')
    if (restore || next.focus) {
      if (restore) params.set('restore', JSON.stringify({ ...JSON.parse(restore), ...next }))
      if (next.focus) {
        params.delete('find')
        for (const key of ['batch', 'parcel']) {
          if (!restore && next.focus[key]) params.set(key, String(next.focus[key]))
          else params.delete(key)
        }
      }
      window.history.replaceState(null, '', '#' + runLink(run.id, 'profit', params))
    }
    setState((s) => ({ ...s, ...next }))
  }
  useEffect(() => {
    sessionStorage.setItem(storage, JSON.stringify({ ...state, seed: run.seed }))
    rememberWindow(state.filters ?? {})
  }, [storage, state, run.seed])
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
      : (rows.find((r) => r.algorithm === run.algorithm) ?? rows[0])
    if (!target || seed === run.seed) return
    const params = viewQuery()
    params.delete('pins')
    if (state.selection)
      params.set(
        'pins',
        JSON.stringify(Object.fromEntries(rows.map((r) => [r.variant_id || r.algorithm, r.id]))),
      )
    location.hash = runLink(target.id, 'profit', params)
  }
  if (query.error)
    return (
      <>
        <ErrorNotice error={query.error} />
        <Button onClick={() => setState({})}>{t('Clear selection')}</Button>
      </>
    )
  if (!data) return <Loading text="Reading ledger entries and matched seeds…" />
  const pair = selectedPair(data, state)
  const downloads = new URLSearchParams(search)
  if (state.lens) downloads.set('lens', JSON.stringify(state.lens))
  downloads.set('focus', JSON.stringify(state.focus ?? {}))
  downloads.set('selection', JSON.stringify(data.sources.map((s: Dict) => s.id)))
  const remember = () =>
    sessionStorage.setItem(storage, JSON.stringify({ ...state, seed: run.seed, top: window.scrollY }))
  return (
    <div className="an-wrap an-stack op-page" aria-busy={query.isPlaceholderData} onClickCapture={remember}>
      <div className="an-between">
        <div>
          <h2>
            {run.settings.variant_id
              ? t('Ledger') + ' · ' + run.settings.variant_name
              : t('Operating profit gap')}
          </h2>
          <p>
            {t('Recorded earnings by decision batch, platform and order.')}
            {run.settings.variant_id && ' ' + t('Open Variants for paired changes against the baseline.')}
          </p>
        </div>
        <div className="an-row">
          <Button
            size="sm"
            variant="outline"
            onClick={() => inspect(data, run.id, state.focus?.batch ?? 1, state.focus?.parcel)}
          >
            {state.focus?.parcel && data.parcels[state.focus.parcel]
              ? data.parcels[state.focus.parcel].label
              : t('Simulation')}
            {state.focus?.batch && ' · ' + t('Batch') + ' ' + state.focus.batch} <ArrowUpRight />
          </Button>
          <label>
            {t('Seed')}
            <select value={run.seed} onChange={(e) => go(Number(e.target.value))}>
              {data.seeds.map((s: number) => (
                <option
                  key={s}
                  disabled={
                    !data.sources.some(
                      (r: Dict) =>
                        r.seed === s &&
                        r.status === 'succeeded' &&
                        (!run.settings.variant_id || run.settings.variant_id === r.variant_id),
                    )
                  }
                >
                  {s}
                </option>
              ))}
            </select>
          </label>
          {!query.isPlaceholderData && <ViewLink data={data} focus={state.focus} find={state.find} lens={state.lens} />}
          {!query.isPlaceholderData &&
            ['html', 'csv', 'json'].map((ext) => (
              <Button asChild variant={ext === 'html' ? 'default' : 'outline'} size="sm" key={ext}>
                <a download href={path + '.' + ext + '?' + downloads}>
                  {ext === 'html' && <Download />}
                  {ext === 'html' ? t('HTML report') : ext.toUpperCase()}
                </a>
              </Button>
            ))}
        </div>
      </div>
      {state.selection && (
        <div className="an-row">
          {t('Pinned report runs')}
          <button
            onClick={() => {
              update({ selection: undefined })
              location.hash = runLink(run.id, 'profit', new URLSearchParams())
            }}
          >
            {t('Latest attempts')}
          </button>
        </div>
      )}
      <div>
        <Controls data={data} state={state} update={update} />
        <p>
          {t('{{shown}} of {{total}} orders', {
            shown: Object.keys(data.parcels).length,
            total: data.sample_size,
          })}
          {' · '}
          {t(
            'End excluded · Region and type follow the origin order. Outcomes match any method. Disagreements can occur in any batch.',
          )}
        </p>
      </div>
      {undo && <div className="an-row">
        <button className="undo-window" onClick={() => {update({filters:undo,page:0});setUndo(undefined)}}>
          {t('Undo filter change')} · {undo.platform || t('All ledgers')} · {clock(undo.start_s ?? data.window.first_s)}–{clock(undo.end_s ?? data.window.limit_s)}
        </button>
      </div>}
      <ProfitLens data={data} state={state} update={update} inspect={inspect} clock={clock} pending={query.isPlaceholderData} />
      {!query.isPlaceholderData &&
        data.groups.flatMap((g: Dict) => dataRows(g)).filter((m: Dict) => !m.scope.legacy).length > 1 && (
          <DecisionFinder data={data} state={state} update={update} />
        )}
      {state.focus?.parcel && !query.isPlaceholderData && (
        <OrderTrace
          data={data}
          view={view}
          focus={state.focus}
          change={(focus) => update({ focus })}
          money={money}
          inspect={inspect}
        />
      )}
      {pair && <LedgerBridge data={data} a={pair.base} b={pair.target} strict={pair.strict} update={update} />}
      {data.missing_methods.length > 0 && (
        <p>
          {t('Unavailable for this seed ·')} {data.missing_methods.map(label).join(', ')}
        </p>
      )}
      {data.groups.length > 1 && (
        <p>{t('Each mechanism and evaluation profile has its own baseline and sample.')}</p>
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

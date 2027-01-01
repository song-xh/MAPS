import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, ChevronLeft, ChevronRight, ScanSearch } from 'lucide-react'
import { api, label, type Dict } from './api'
import { t } from './i18n'
import { focusedProbe, pairRoute } from './Research'
import { locationParams, pinRuns } from './study'

const prompts = {
  amount: 'Largest absolute contribution',
  first: 'First pool divergence',
  equal: 'Different actions · same selected OP',
  outcome: 'Same action · different outcome',
  assignment: 'Different assignments',
  feasibility: 'Different feasible options',
  bid: 'Different bid evidence',
  settlement: 'Different settlement',
  fulfillment: 'Different fulfillment',
  handoff: 'Same pool action · different handoff',
  agreement: 'Disagreement disappears in both probes',
}

function agreement(row: Dict, seed: number) {
  return {
    seed, batch: row.batch, platform: row.platform, parcel_id: row.parcel,
    references: [
      { run_id: row.run, probe_id: row.probe },
      { run_id: row.peer_run, probe_id: row.peer },
    ],
  }
}

export function DecisionFinder({
  data,
  state,
  update,
}: {
  data: Dict
  state: Dict
  update: (next: Dict) => void
}) {
  const kind: keyof typeof prompts = state.find ?? locationParams().get('find') ?? 'amount'
  const pins = pinRuns(data)
  const url = '/api/runs/' + data.run_id + '/verified-agreements?' + pins
  const archived = useQuery({
    queryKey: ['verified-agreements', url],
    queryFn: () => api<Dict[]>(url),
    enabled: kind === 'agreement',
    staleTime: 0,
  })
  const choices: Dict[] =
    kind === 'agreement'
      ? (archived.data ?? []).filter((r) => data.parcels[r.parcel])
      : (data.patterns[kind] ?? [])
  const index = choices.findIndex((c) => c.parcel === state.focus?.parcel && c.batch === state.focus?.batch)
  const pick = (i: number) => {
    const row = choices[i]
    if (!row) return
    const probe = kind === 'agreement' ? agreement(row, data.seed) : undefined
    update({ focus: { parcel: row.parcel, batch: row.batch, probe }, page: undefined })
  }
  const first = data.patterns.first[0]
  const hit = choices[index]
  const pair = kind === 'agreement' && hit && (focusedProbe(state.focus, data.seed) ?? agreement(hit, data.seed))
  useEffect(() => {
    if (pair && !data.view && !state.focus.probe) update({ focus: { ...state.focus, probe: pair } })
  }, [pair, data.view, state.focus, update])
  const fetching = kind === 'agreement' && archived.isLoading
  return (
    <section className="case-finder" aria-label={t('Find a decision')}>
      <ScanSearch size={17} />
      <select
        aria-label={t('Find a decision')}
        value={kind}
        onChange={(e) => update({ find: e.target.value })}
      >
        {Object.entries(prompts).map(([id, name]) => (
          <option value={id} key={id}>
            {t(name)}
          </option>
        ))}
      </select>
      {choices.length ? (
        <>
          <select aria-label={t('Matching orders')} value={index} onChange={(e) => pick(+e.target.value)}>
            <option value={-1} disabled>
              {t('Choose an order · {{count}} matches', { count: choices.length })}
            </option>
            {choices.map((r, i) => (
              <option value={i} key={r.parcel}>
                {data.parcels[r.parcel].label} · {r.batch ? 'B' + r.batch + ' · ' : ''}
                {r.methods.map(label).join(' / ')}
                {r.gap != null ? ' · Δ ' + (r.gap > 0 ? '+' : '') + r.gap.toFixed(4) : ''}
                {r.separate ? ' · ' + t('Separate groups') : ''}
              </option>
            ))}
          </select>
          <button aria-label={t('Previous order')} disabled={index <= 0} onClick={() => pick(index - 1)}>
            <ChevronLeft size={17} />
          </button>
          <span className="case-count">
            {Math.max(0, index + 1)} / {choices.length}
          </span>
          <button disabled={index === choices.length - 1} onClick={() => pick(index + 1)}>
            {index < 0 ? t('Show first') : t('Next order')}
            <ChevronRight size={17} />
          </button>
          {pair && (
            <a href={'#' + pairRoute(pair, pins)}>
              {t('Open verified pair')} <ArrowUpRight size={13} />
            </a>
          )}
        </>
      ) : (
        <span>
          {fetching
            ? t('Loading…')
            : kind === 'agreement'
              ? archived.error
                ? archived.error.message
                : t('No matching pair. Save a one-batch probe on each history.')
              : t('No matching orders in this selection.')}
        </span>
      )}
      {kind === 'agreement' && !fetching && !choices.length && first && (
        <button
          onClick={() =>
            update({ find: 'first', focus: { parcel: first.parcel, batch: first.batch }, page: undefined })
          }
        >
          {t('Inspect first divergence')}
          <ChevronRight size={16} />
        </button>
      )}
    </section>
  )
}

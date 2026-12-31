import { Layers } from 'lucide-react'
import type { Dict } from './api'

export function initialAllocation(d: Dict) {
  if (d.schema !== 'mapped-parcel-v2') return {}
  const owners = Object.keys(d.platform_map).length
  return {
    partition_seed: 42,
    weights: {},
    allocation: owners >= 2 && owners <= 16 && !d.stats?.unowned_rows ? 'original' : 'weighted',
  }
}

type Props = {
  s: Dict
  d: Dict
  platforms: string[]
  change: (values: Dict) => void
  daily?: Record<string, { pickup: number; dropoff: number }>
}

export function Allocation({ s, d, platforms, change, daily }: Props) {
  const owners = Object.fromEntries(
    Object.entries<string>(d.platform_map ?? {}).map(([source, p]) => [p, source]),
  )
  const sources: string[] = d.sources ?? Object.keys(d.platform_map)
  const defaults = d.default_sources?.[s.split] ?? owners
  const weighted = (s.allocation ?? initialAllocation(d).allocation) === 'weighted'
  const fixed = !weighted && !d.builtin && d.schema !== 'mapped-parcel-v2'
  const originalAllowed = d.builtin || (Object.keys(owners).length === d.platforms && !d.stats?.unowned_rows)
  const current = Object.fromEntries(
    platforms.map((p, i) => [p, s.sources[p] ?? defaults[p] ?? sources[i % sources.length]]),
  )
  const groups: Record<string, string[]> = {}
  for (const p of platforms) (groups[current[p]] ??= []).push(p)
  const shared = Object.values(groups).some((members) => members.length > 1)
  const weights = s.weights ?? {}
  const split = (count: number) =>
    change({
      platforms: count,
      allocation: 'weighted',
      partition_seed: s.partition_seed ?? 42,
      weights: {},
      sources: Object.fromEntries(
        Array.from({ length: count }, (_, i) => {
          const p = 'P' + (i + 1)
          return [p, current[p] ?? defaults[p] ?? sources[i % sources.length]]
        }),
      ),
    })
  function editWeight(key: string, amount: string) {
    const group = groups[current[key]]
    const equal = Math.floor(10000 / group.length) / 100
    const next = { ...weights }
    group.forEach(
      (p, i) => (next[p] ??= i === group.length - 1 ? Math.round((100 - i * equal) * 100) / 100 : equal),
    )
    next[key] = amount === '' ? '' : Number(amount)
    change({ weights: next })
  }
  return (
    <section className="study-fields allocation">
      <div className="between">
        <h3>
          <Layers />
          Platform allocation
        </h3>
        <button
          type="button"
          className="text-link"
          onClick={() =>
            change({
              platforms: d.platforms,
              allocation: initialAllocation(d).allocation ?? null,
              weights: {},
              partition_seed: 42,
              sources: d.default_sources?.[s.split] ?? {},
            })
          }
        >
          Reset allocation
        </button>
      </div>
      <div className="form-grid study-triple">
        <label>
          Platforms
          <select aria-label="Platforms" value={s.platforms} onChange={(e) => split(+e.target.value)}>
            {Array.from({ length: 15 }, (_, i) => (
              <option key={i}>{i + 2}</option>
            ))}
          </select>
        </label>
        <label>
          Order ownership
          <select
            aria-label="Order ownership"
            value={weighted ? 'weighted' : 'original'}
            onChange={(e) =>
              e.target.value === 'weighted'
                ? split(s.platforms)
                : change({
                    allocation: d.builtin ? null : 'original',
                    weights: {},
                    sources: d.default_sources?.[s.split] ?? {},
                    platforms: d.platforms,
                  })
            }
          >
            {originalAllowed && (
              <option value="original">{d.builtin ? 'City preset' : 'Source platforms'}</option>
            )}
            <option value="weighted">Split by day</option>
          </select>
        </label>
        {weighted && (
          <label>
            Partition seed
            <input
              type="number"
              min="0"
              step="1"
              value={s.partition_seed ?? 42}
              onChange={(e) => change({ partition_seed: e.target.value === '' ? '' : +e.target.value })}
            />
          </label>
        )}
      </div>
      <small>
        {weighted
          ? 'Each order belongs to one platform. Shares apply to a full day, separately for pickups and dropoffs. Window shares can vary.'
          : d.builtin
            ? 'Select the same day twice to split its orders. Changing platform count also enables splitting.'
            : 'Keep original ownership or choose Split by day to redistribute orders.'}
      </small>
      {d.builtin && weighted && (
        <small>
          Split by day uses the full deduplicated source and matches orders to the nearest node. City preset
          uses the original station grid and service area.
        </small>
      )}
      <div className="scroll allocation-grid">
        <table className="grid-table">
          <thead>
            <tr>
              <th>Platform</th>
              <th>Source day / file</th>
              {weighted && <th>Share (%)</th>}
              <th>Assigned / day</th>
            </tr>
          </thead>
          <tbody>
            {platforms.map((p) => {
              const group = groups[current[p]]
              const counts = daily?.[p]
              return (
                <tr key={p}>
                  <th scope="row">
                    {p}
                    {!weighted && !fixed && owners[p] && <small>{owners[p]}</small>}
                  </th>
                  <td>
                    <select
                      aria-label={p + ' source'}
                      disabled={fixed}
                      value={current[p]}
                      onChange={(e) => {
                        const next = { ...current, [p]: e.target.value }
                        const share =
                          weighted || (d.builtin && new Set(Object.values(next)).size !== platforms.length)
                        change({
                          sources: next,
                          weights: {},
                          ...(share
                            ? { allocation: 'weighted', partition_seed: s.partition_seed ?? 42 }
                            : {}),
                        })
                      }}
                    >
                      {sources.map((day) => (
                        <option key={day} value={day}>
                          {day}
                        </option>
                      ))}
                    </select>
                  </td>
                  {weighted && (
                    <td>
                      {group.length === 1 ? (
                        '100'
                      ) : (
                        <input
                          type="number"
                          step="any"
                          min="0.01"
                          max="100"
                          aria-label={p + ' share (%)'}
                          placeholder={(100 / group.length).toFixed(2)}
                          value={weights[p] ?? ''}
                          onChange={(e) => editWeight(p, e.target.value)}
                        />
                      )}
                    </td>
                  )}
                  <td>{counts ? (counts.pickup + counts.dropoff).toLocaleString() : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {weighted && shared && (
        <div className="between">
          <small>Shares for each shared day must total 100%. Blank shares split equally.</small>
          <button type="button" className="text-link" onClick={() => change({ weights: {} })}>
            Split equally
          </button>
        </div>
      )}
    </section>
  )
}

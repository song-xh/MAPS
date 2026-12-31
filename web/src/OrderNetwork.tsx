import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { MapPinned, Plus, Check } from 'lucide-react'
import { api, type Dict } from './api'
import { Button, ErrorNotice } from './ui'

type Props = {
  networks: Dict[]
  groups: Dict[]
  options: Dict
  patch: (changes: Dict) => void
  add: () => void
}

export function OrderNetwork({ networks, groups, options, patch, add }: Props) {
  const { network, crs, max_distance_m, networkExplicit } = options
  const select = (id: string) => patch({ network: id, networkExplicit: !!id })
  const points = groups
    .filter((g) => !g.mapping.road_node_id || g.stats?.missing?.road_node_id || g.mapping.destination_lon)
    .flatMap((g) => g.points)
  const node_ids = groups.filter((g) => g.mapping.road_node_id).flatMap((g) => g.node_ids)
  const key = JSON.stringify({
    node_ids,
    points,
    crs,
    max_distance_m,
    network: networkExplicit ? network : undefined,
  })
  const [debounced, setKey] = useState(key)
  useEffect(() => {
    const timer = setTimeout(() => setKey(key), 350)
    return () => clearTimeout(timer)
  }, [key])
  const candidates = useQuery({
    queryKey: ['network-candidates', networks.map((n) => n.id), key],
    queryFn: ({ signal }) =>
      api<Dict>('/api/imports/network-candidates', {
        method: 'POST',
        body: key,
        headers: { 'Content-Type': 'application/json' },
        signal,
      }),
    enabled: debounced === key && !!(points.length || node_ids.length) && !!crs && max_distance_m > 0,
    retry: false,
  })
  const recommended = candidates.data?.recommended
  useEffect(() => {
    if (!networkExplicit && network !== (recommended ?? '')) patch({ network: recommended ?? '' })
  }, [networkExplicit, network, recommended])
  const results: Dict[] = candidates.data?.candidates ?? []
  const sorted = results.filter((c) => networks.some((n) => n.id === c.id && n.available))
  const selected = networks.find((n) => n.id === network)
  return (
    <section className="oi-stack">
      <div className="between">
        <div>
          <h3>Road network</h3>
          <p>Compare sample coverage before matching all orders. Select a network or import another one.</p>
        </div>
        <Button variant="outline" size="sm" type="button" onClick={add}>
          <Plus />
          Import network
        </Button>
      </div>
      <div className="oi-grid oi-three">
        <label>
          Order coordinates
          <input
            list="oi-crs"
            aria-label="Order coordinates"
            value={crs}
            required
            pattern="EPSG:[0-9]+|GCJ-02"
            placeholder="EPSG:4326"
            onChange={(e) => patch({ crs: e.target.value.toUpperCase() })}
          />
          <datalist id="oi-crs">
            <option value="EPSG:4326" />
            <option value="GCJ-02" />
            <option value="EPSG:3857" />
          </datalist>
        </label>
        <label>
          Snap distance (m)
          <input
            type="number"
            min="0.01"
            required
            step="any"
            value={max_distance_m}
            onChange={(e) => patch({ max_distance_m: e.target.value === '' ? '' : +e.target.value })}
          />
        </label>
        <label>
          Road network
          <select aria-label="Road network" value={network} required onChange={(e) => select(e.target.value)}>
            <option value="">Auto · unique match only</option>
            {networks.map((n) => (
              <option key={n.id} value={n.id} disabled={!n.available}>
                {n.name} · {n.builtin ? 'Built-in' : 'v' + n.version}
                {!n.available && ' · Missing'}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!!points.length && (
        <small>
          Verify the source CRS. Geographic coordinates alone cannot distinguish WGS 84 and GCJ-02. Enter an
          EPSG code for projected coordinates.
        </small>
      )}
      {candidates.isFetching && <p role="status">Checking network coverage…</p>}
      <ErrorNotice error={candidates.error} />
      {candidates.data && (
        <>
          <div className="between">
            <b>{recommended ? 'Recommended network' : 'Network candidates'}</b>
            <small>
              {[
                candidates.data.sampled?.node_ids && candidates.data.sampled.node_ids + ' node IDs',
                candidates.data.sampled?.points && candidates.data.sampled.points + ' points',
              ]
                .filter(Boolean)
                .join(' · ')}{' '}
              sampled
            </small>
          </div>
          <div className="oi-networks">
            {sorted.map((candidate) => (
              <button
                type="button"
                key={candidate.id}
                aria-pressed={network === candidate.id}
                onClick={() => select(candidate.id)}
              >
                <div className="between">
                  <b>
                    <MapPinned size={15} /> {candidate.name} ·{' '}
                    {candidate.builtin ? 'Built-in' : 'v' + candidate.version}
                  </b>
                  {network === candidate.id && <Check size={16} />}
                </div>
                <div className="between">
                  <small>
                    {candidate.method === 'mixed'
                      ? 'Node IDs + nearest nodes'
                      : candidate.method === 'nearest'
                        ? 'Nearest node'
                        : candidate.method === 'bounds'
                          ? 'Within bounds'
                          : 'Node IDs'}
                  </small>
                  <strong>{(100 * candidate.coverage).toFixed(1)}%</strong>
                </div>
                <div className="oi-bar">
                  <span style={{ width: 100 * candidate.coverage + '%' }} />
                </div>
                {candidate.method === 'mixed' && (
                  <small>
                    Node IDs {candidate.matched_nodes}/{candidates.data.sampled.node_ids} · Points{' '}
                    {candidate.matched_points}/{candidates.data.sampled.points}
                  </small>
                )}
                <div className="between">
                  <small>
                    {candidate.matched} of {candidate.total}
                    {candidate.median_distance_m != null &&
                      ' · Median ' + candidate.median_distance_m.toFixed(1) + ' m'}
                  </small>
                  {candidate.id === recommended && <span className="tag good">Recommended</span>}
                </div>
              </button>
            ))}
          </div>
          {candidates.data.warnings.map((message: string) => (
            <p className="oi-notice" key={message}>
              {message}
            </p>
          ))}
        </>
      )}
      {selected && (
        <small>
          {networkExplicit ? 'Selected' : 'Automatically selected'} · {selected.name}. The saved dataset will
          use this network version.
        </small>
      )}
      <div className="form-grid">
        {['invalid_rows', 'unmatched'].map((key, i) => (
          <label key={key}>
            {i ? 'Beyond snap distance' : 'Invalid rows'}
            <select value={options[key]} onChange={(e) => patch({ [key]: e.target.value })}>
              <option value="filter">Filter and report</option>
              <option value="reject">Reject import</option>
              {i === 1 && <option value="snap">Snap to nearest node</option>}
            </select>
          </label>
        ))}
      </div>
    </section>
  )
}

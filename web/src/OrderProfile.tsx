import { useState } from 'react'
import type { Dict } from './api'

const attributes: Record<string, string> = {
  fare_amount: 'Fare',
  capacity_units: 'Capacity demand',
  map_distance_m: 'Road distance (m)',
}

export function OrderProfile({ dataset: d }: { dataset: Dict }) {
  const { hourly, attributes: stats, accepted_by_group: accepted } = d.profile
  const max = Math.max(...hourly.map((h: Dict) => h.total), 1)
  const [active, setActive] = useState<number>()
  const hour = hourly[active ?? hourly.findIndex((h: Dict) => h.total === max)]
  return (
    <section className="order-profile">
      <div className="between">
        <h3>Hourly arrivals</h3>
        <small>Accepted orders · all source days</small>
      </div>
      <div className="between hourly-summary">
        <b>
          {String(hour.hour).padStart(2, '0')}:00 · {hour.total.toLocaleString()} orders
        </b>
        <span>
          <i />
          {hour.pickup.toLocaleString()} pickups
        </span>
        <span>
          <i />
          {hour.dropoff.toLocaleString()} drop-offs
        </span>
      </div>
      <div className="hourly-plot">
        {hourly.map((h: Dict) => (
          <button
            key={h.hour}
            type="button"
            aria-label={h.hour + ':00 · ' + h.total.toLocaleString() + ' orders'}
            onFocus={() => setActive(h.hour)}
            onMouseEnter={() => setActive(h.hour)}
            onClick={() => setActive(h.hour)}
            aria-pressed={hour.hour === h.hour}
          >
            <i style={{ height: (h.dropoff / max) * 94 + '%' }} />
            <i style={{ height: (h.pickup / max) * 94 + '%' }} />
            <small>{h.hour % 3 === 0 ? String(h.hour).padStart(2, '0') : ''}</small>
          </button>
        ))}
      </div>
      <div className="scroll">
        <table className="grid-table">
          <thead>
            <tr>
              <th>Attribute</th>
              <th>Min</th>
              <th>Mean</th>
              <th>Max</th>
              <th>Generated</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries<Dict>(stats).map(([name, v]) => (
              <tr key={name}>
                <th scope="row">{attributes[name]}</th>
                <td>{v.min.toLocaleString()}</td>
                <td>{v.mean.toLocaleString()}</td>
                <td>{v.max.toLocaleString()}</td>
                <td>{name === 'map_distance_m' ? '—' : v.generated.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary>
          Mappings and duplicate rules · {d.groups.length} {d.groups.length === 1 ? 'layout' : 'layouts'}
        </summary>
        {d.groups.map((g: Dict) => (
          <div key={g.id} className="layout-summary">
            <b>
              {g.id.toUpperCase()} · {(accepted[g.id] ?? 0).toLocaleString()} accepted · {g.timezone}
            </b>
            <p>
              Duplicate rule ·{' '}
              {
                (
                  {
                    exact: 'Identical rows',
                    none: 'Keep all rows',
                    custom: 'Composite key',
                    order_id: 'Order ID',
                  } as Record<string, string>
                )[d.deduplication[g.id].method]
              }{' '}
              {d.deduplication[g.id].fields.join(' + ')}
            </p>
            <p>
              {Object.entries(g.mapping)
                .map(([k, v]) => k.replaceAll('_', ' ') + ' → ' + (g.header ? '' : 'column ') + v)
                .join(' · ')}
            </p>
          </div>
        ))}
      </details>
    </section>
  )
}

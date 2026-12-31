import { useState } from 'react'
import { t } from './i18n'
import type { Dict } from './api'

const attributes: Record<string, string> = {
  fare_amount: 'Fare',
  capacity_units: 'Capacity demand',
  map_distance_m: 'Snap distance (m)',
}

export function OrderProfile({ profile }: { profile: Dict }) {
  const { hourly, attributes: stats } = profile
  const max = Math.max(...hourly.map((h: Dict) => h.total), 1)
  const [active, setActive] = useState<number>()
  const hour = hourly[active ?? hourly.findIndex((h: Dict) => h.total === max)]
  return (
    <section className="order-profile">
      <div className="between">
        <h3>{t('Hourly arrivals')}</h3>
        <small>{t('Local time')}</small>
      </div>
      <div className="between hourly-summary">
        <b>
          {String(hour.hour).padStart(2, '0')}:00 · {hour.total.toLocaleString()} {t('orders')}
        </b>
        <span>
          <i />
          {hour.pickup.toLocaleString()} {t('pickups')}
        </span>
        <span>
          <i />
          {hour.dropoff.toLocaleString()} {t('drop-offs')}
        </span>
      </div>
      <div className="hourly-plot">
        {hourly.map((h: Dict) => (
          <button
            key={h.hour}
            type="button"
            aria-label={h.hour + ':00 · ' + h.total.toLocaleString() + ' ' + t('orders')}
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
              <th>{t('Attribute')}</th>
              <th>{t('Min')}</th>
              <th>{t('Mean')}</th>
              <th>{t('Max')}</th>
              <th>{t('Generated')}</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries<Dict>(stats).map(([name, v]) => (
              <tr key={name}>
                <th scope="row">{t(attributes[name])}</th>
                <td>{v.min.toLocaleString()}</td>
                <td>{v.mean.toLocaleString()}</td>
                <td>{v.max.toLocaleString()}</td>
                <td>{name === 'map_distance_m' ? '—' : (v.generated?.toLocaleString() ?? '—')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

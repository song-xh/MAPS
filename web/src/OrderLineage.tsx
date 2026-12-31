import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, type Dict } from './api'
import { t } from './i18n'
import { fields } from './OrderMapping'
import { ErrorNotice, Loading } from './ui'
import './lineage.css'

function rule(data: Dict, name: string) {
  const { derivation: d, generated, parcel, raw } = data
  if (!generated.includes(name)) {
    if (name === 'parcel_type' && d.labels)
      return Object.entries<string>(d.labels)
        .map(([code, kind]) => code + ' → ' + t(kind))
        .join(' · ')
    return t('From source')
  }
  if (data.allocation.mode === 'synthetic')
    return name === 'parcel_type' ? t('Scenario quotas') : t('Synthetic preset')
  const mode = d.adaptation?.[name] === 'fill' && raw?.[name] === '' ? t('Filled') : t('Generated')
  const value =
    name === 'parcel_type'
      ? t('Pickup probability') + ' ' + (d.pickup_probability * 100).toFixed(1) + '%'
      : name === 'capacity_units'
        ? (d.capacity_units?.join('–') ?? '1')
        : parcel.parcel_type === 'pickup'
          ? d.pickup_fare?.join('–')
          : d.dropoff_fare
  return mode + ' · ' + value
}

function Details({ data }: { data: Dict }) {
  const { dataset, network, source, time, match, allocation: a, parcel, mapping, raw } = data
  if (!data.available) return <p>{t(data.reason)}</p>
  const synthetic = a.mode === 'synthetic'
  const values: Dict = {
    parcel_type: t(parcel.parcel_type),
    fare_amount: parcel.fare,
    capacity_units: parcel.capacity_units,
  }
  const names = [...new Set([...Object.keys(values), ...Object.keys(mapping)])]
  const point = (coords: number[]) => coords.map((v) => v.toFixed(6)).join(', ')
  const share =
    a.mode === 'weighted'
      ? (a.weights?.[a.platform] ??
        100 / Object.values(a.sources).filter((day) => day === a.sources[a.platform]).length)
      : null
  const when = new Date(parcel.arrival_s * 1000).toISOString().slice(11, 19)
  return (
    <>
      <dl className="source-facts">
        <div>
          <dt>{t('Source')}</dt>
          <dd>
            {dataset.name} · v{dataset.version}
            {source.group && ' · ' + source.group}
          </dd>
          {synthetic ? (
            <dd>
              {t('Generated pool')} · {data.derivation.pool}
            </dd>
          ) : (
            <dd>
              {source.table != null && t('Table {{n}}', { n: source.table + 1 }) + ' · '}
              {[source.file, source.sheet].filter(Boolean).join(' / ')} · {t('Row {{n}}', { n: source.row })}
            </dd>
          )}
          <dd>
            {t('Order ID')} · {source.order_id || t('Missing')}
          </dd>
        </div>
        <div>
          <dt>{t('Arrival time')}</dt>
          <dd>
            {t(source.date ?? '')} {when} · {time.timezone ?? t('Simulation clock')}
          </dd>
          {!synthetic && (
            <dd>
              {t('Time format')} · {t(time.time_format)} · {t('Date source')} ·{' '}
              {t(fields[time.date_source] ?? time.date_source)}
            </dd>
          )}
          <dd>
            {t('Arrival window')} · [{a.window.join(', ')})
          </dd>
        </div>
        <div>
          <dt>{t('Platform allocation')}</dt>
          <dd>
            {a.platform} ·{' '}
            {t(a.mode === 'weighted' ? 'Weighted split' : synthetic ? 'Generated' : 'Original platform')}
            {share != null && ' · ' + share.toFixed(1) + '%'}
          </dd>
          {data.import_seed != null && (
            <dd>
              {t('Import seed')} · {data.import_seed}
            </dd>
          )}
          {a.partition_seed != null && (
            <dd>
              {t('Partition seed')} · {a.partition_seed}
            </dd>
          )}
          <dd>
            {t('Run seed')} · {a.run_seed} · {t('Sampling seed')} · {a.sample_seed}
          </dd>
        </div>
        <div>
          <dt>
            {t('Network')} · {network.name} · v{network.version}
          </dt>
          <dd>
            {synthetic
              ? t('Generated network')
              : match.crs === match.normalized_crs
                ? match.crs
                : match.crs + ' → ' + match.normalized_crs}{' '}
            · {point(match.before_snap ?? match.point)}
          </dd>
          <dd>
            {t('Road node ID')} · {match.node} · {match.distance_m} m
            {match.max_distance_m != null && ' / ' + match.max_distance_m + ' m'}
          </dd>
          {match.snapped && (
            <dd>
              {t('Snapped beyond threshold')} · {point(match.point)}
            </dd>
          )}
        </div>
      </dl>
      {!raw && <p>{t('This import did not retain raw field values.')}</p>}
      {data.raw_source === 'source_file' && <p>{t('Raw values read from the original source file.')}</p>}
      <div className="source-grid">
        <table>
          <thead>
            <tr>
              <th>{t('Order field')}</th>
              {!synthetic && (
                <>
                  <th>{t('Source column')}</th>
                  <th>{t('Raw value')}</th>
                </>
              )}
              <th>{t('Run value')}</th>
              <th>{t('Preparation')}</th>
            </tr>
          </thead>
          <tbody>
            {names.map((name) => (
              <tr key={name}>
                <th>{t(fields[name] ?? name)}</th>
                {!synthetic && (
                  <>
                    <td>
                      {mapping[name] ? (data.header ? '' : t('Column ')) + mapping[name] : t('Unmapped')}
                    </td>
                    <td>{raw?.[name] === '' ? t('Missing') : (raw?.[name] ?? '—')}</td>
                  </>
                )}
                <td>
                  {values[name] ??
                    (name === 'arrival_time' ? when : name === 'platform_id' ? a.platform : '—')}
                </td>
                <td>{name in values ? rule(data, name) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

export function OrderLineage({ runId, parcelId }: { runId: string; parcelId: string }) {
  const [open, setOpen] = useState(false)
  const { data, error, isLoading } = useQuery({
    queryKey: ['order-source', runId, parcelId],
    queryFn: ({ signal }) =>
      api<Dict>('/api/runs/' + runId + '/lineage?' + new URLSearchParams({ parcel: parcelId }), { signal }),
    enabled: open && !!runId,
    retry: false,
  })
  return (
    <details className="order-source" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t('Order source and preparation')}</summary>
      <ErrorNotice error={error} />
      {isLoading && <Loading text={t('Reading source details…')} />}
      {data && <Details data={data} />}
    </details>
  )
}

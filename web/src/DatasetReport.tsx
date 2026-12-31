import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, type Dict } from './api'
import { ProfileSummary } from './Builder'
import { NetworkPreview } from './Experiments'
import { DailyCounts } from './OrderImport'
import { OrderProfile } from './OrderProfile'
import { ErrorNotice, Loading } from './ui'
import { t } from './i18n'
import './data.css'

type Props = { dataset: Dict; network?: Dict }

export function DatasetDetails({ dataset, network }: Props) {
  const [open, setOpen] = useState(false)
  const detail = useQuery({
    queryKey: ['datasets', dataset.id],
    queryFn: ({ signal }) => api<Dict>('/api/datasets/' + dataset.id, { signal }),
    enabled: open && dataset.available,
    retry: false,
  })
  return (
    <details className="dataset-details" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t('Dataset details')}</summary>
      {!dataset.available ? (
        <p>{t('Source files unavailable. Check the local path.')}</p>
      ) : detail.error ? (
        <ErrorNotice error={detail.error} />
      ) : detail.data ? (
        <DatasetReport dataset={detail.data} network={network} />
      ) : (
        open && <Loading text={t('Reading source details…')} />
      )}
    </details>
  )
}

function OrderSources({ data: d, days }: { data: Dict; days?: Dict[] }) {
  const [split, select] = useState('test')
  const sources = d.builtin ? d.default_sources[split] : undefined
  const owners = Object.entries<string>(d.platform_map ?? {})
  return (
    <>
      {!!days?.length && (
        <DailyCounts days={days} acceptedLabel={d.builtin ? t('Unique orders') : t('Accepted')} />
      )}
      {d.schema === 'mapped-parcel-v1' && (
        <small>{t('This snapshot stores only matched orders. Raw counts per day were not recorded.')}</small>
      )}
      {sources ? (
        <>
          <div className="between">
            <h3>{t('Default platform sources')}</h3>
            <select value={split} aria-label={t('Split')} onChange={(e) => select(e.target.value)}>
              {d.splits.map((s: string) => (
                <option key={s} value={s}>
                  {t(s)}
                </option>
              ))}
            </select>
          </div>
          <ProfileSummary pairs={Object.entries(sources)} />
        </>
      ) : owners.length ? (
        <div className="scroll">
          <table className="grid-table quality-platforms">
            <thead>
              <tr>
                <th>{t('Platform')}</th>
                <th>{d.derivation && !d.days ? t('Source file') : t('Source platform')}</th>
                <th>{t('Pickups')}</th>
                <th>{t('Drop-offs')}</th>
                <th>{t('Total')}</th>
              </tr>
            </thead>
            <tbody>
              {owners.map(([source, platform]) => {
                const { pickup, dropoff } = d.counts[platform]
                return (
                  <tr key={platform}>
                    <th scope="row">{platform}</th>
                    <td>{source}</td>
                    <td>{pickup.toLocaleString()}</td>
                    <td>{dropoff.toLocaleString()}</td>
                    <td>{(pickup + dropoff).toLocaleString()}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        !d.builtin && (
          <p>{t('No source platform recorded. Split daily orders when creating an experiment.')}</p>
        )
      )}
      {d.stats.unowned_rows > 0 && owners.length > 0 && (
        <p>
          {t('Orders without a source platform')} · {d.stats.unowned_rows.toLocaleString()}
        </p>
      )}
      {d.preview?.length > 0 && (
        <details>
          <summary>{t('Sample rows')}</summary>
          <div className="scroll">
            <table className="grid-table">
              <thead>
                <tr>
                  {Object.keys(d.preview[0]).map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.preview.map((r: Dict, i: number) => (
                  <tr key={i}>
                    {Object.keys(d.preview[0]).map((k) => (
                      <td key={k}>{String(r[k] ?? '—')}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {d.path && (
        <details>
          <summary>{t('Local path')}</summary>
          <pre>{d.path}</pre>
        </details>
      )}
    </>
  )
}

function Preparation({ data: d, profile }: { data: Dict; profile?: Dict }) {
  const s = d.stats
  const rules = d.derivation
  const generated = d.generated ?? profile?.generated
  const diagnostics = [
    ['Duplicates', s.duplicate_rows],
    ['Invalid rows', s.invalid_rows],
    ['Outside source date', s.outside_date],
    ['Outside arrival window', s.outside_window],
    ['Beyond snap distance', s.unmatched_rows],
    ['Snapped beyond threshold', s.snapped_rows],
    ['Filtered including date and time exclusions', s.filtered_rows],
    ['Generated order IDs', s.anonymous_rows],
    ['Reversed timestamps', s.reversed_timestamps],
    ['Invalid end times', s.invalid_end_times],
  ]
  const duplicateRules: Record<string, string> = {
    exact: 'Identical rows',
    none: 'Keep all rows',
    custom: 'Composite key',
    order_id: 'Order ID',
  }
  return (
    <>
      <h3>{t('Row diagnostics')}</h3>
      <ProfileSummary
        pairs={diagnostics
          .filter(([, count]) => count != null)
          .map(([label, count]) => [t(label), count.toLocaleString()])}
      />
      {d.builtin ? (
        <p>{t('Duplicates ignore trip end time. Type, fare and capacity come from the source rows.')}</p>
      ) : (
        <>
          <p>{t('Road coverage counts unique orders within the snap distance before snapping.')}</p>
          {s.before_pickup != null && (
            <ProfileSummary
              pairs={[
                [
                  t('Pickup share · before / after matching'),
                  ((100 * s.before_pickup) / (s.before_pickup + s.before_dropoff)).toFixed(1) +
                    '% / ' +
                    ((100 * s.pickup) / s.valid_rows).toFixed(1) +
                    '%',
                ],
              ]}
            />
          )}
          {!!d.errors?.length && <pre>{d.errors.join('\n')}</pre>}
        </>
      )}
      {rules && generated && Object.values<number>(generated).some((v) => v > 0) && (
        <>
          <h3>
            {t('Generated attributes')} · {t('Seed')} {d.seed}
          </h3>
          <ProfileSummary
            pairs={[
              [
                t('Generated · type / fare / capacity'),
                ['parcel_type', 'fare_amount', 'capacity_units']
                  .map((k) => generated[k]?.toLocaleString() ?? '—')
                  .join(' / '),
              ],
              ...(rules.pickup_probability != null
                ? [
                    [t('Pickup probability'), Math.round(100 * rules.pickup_probability) + '%'] as [
                      string,
                      string,
                    ],
                  ]
                : []),
              ...(rules.pickup_fare
                ? [
                    [
                      t('Fare · pickup / drop-off'),
                      rules.pickup_fare.join('–') + ' / ' + rules.dropoff_fare,
                    ] as [string, string],
                  ]
                : []),
              ...(rules.capacity_units
                ? [[t('Capacity demand'), rules.capacity_units.join('–')] as [string, string]]
                : []),
            ]}
          />
          <p>{t('The import seed fixes parcel attributes across runs.')}</p>
        </>
      )}
      {!d.builtin && !d.groups?.length && (
        <details>
          <summary>{t('Field mapping')}</summary>
          <p>{t('This version records fields without separate source groups.')}</p>
          {Object.keys(d.mapping).length > 0 && <ProfileSummary pairs={Object.entries(d.mapping)} />}
        </details>
      )}
      {!!d.groups?.length && (
        <details>
          <summary>
            {t('Mappings and duplicate rules')} · {d.groups.length}
          </summary>
          {d.groups.map((g: Dict) => {
            const rule = d.deduplication[g.id]
            return (
              <div key={g.id} className="layout-summary">
                <b>
                  {g.id.toUpperCase()} · {(profile?.accepted_by_group[g.id] ?? 0).toLocaleString()}{' '}
                  {t('accepted')} · {g.timezone}
                </b>
                <p>
                  {t(duplicateRules[rule.method])} {rule.fields.join(' + ')}
                </p>
                <p>
                  {Object.entries(g.mapping)
                    .map(([k, v]) => k + ' → ' + (g.header ? '' : t('Column ')) + v)
                    .join(' · ')}
                </p>
              </div>
            )
          })}
        </details>
      )}
      <details>
        <summary>{t('Sources & preparation')}</summary>
        <p>
          {t('Order fields')} · {d.fields.join(', ')}
        </p>
        <pre>{JSON.stringify(d.options ?? { path: d.path, sources: d.sources }, null, 2)}</pre>
      </details>
    </>
  )
}

export function DatasetReport({ dataset: d, network, preview = false }: Props & { preview?: boolean }) {
  const [tab, select] = useState(0)
  const s = d.stats
  const synthetic = d.id === 'synthetic'
  const fixed = d.schema === 'mapped-parcel-v1'
  const saved = useQuery({
    queryKey: ['datasets', d.id, 'profile'],
    queryFn: ({ signal }) => api<Dict>('/api/datasets/' + d.id + '/profile', { signal }),
    enabled: !synthetic && !d.profile && (!preview || !!d.registered),
    retry: false,
  })
  const profile = d.profile ?? saved.data
  const totals = Object.values<Dict>(d.counts ?? {})
  const pickup = s.pickup ?? totals.reduce((n, row) => n + row.pickup, 0)
  const dropoff = s.dropoff ?? totals.reduce((n, row) => n + row.dropoff, 0)
  const metrics = [
    [t('Source rows'), s.raw_rows],
    [d.builtin ? t('Unique orders') : t('Valid orders'), s.valid_rows],
    [t('Pickups'), pickup],
    [t('Drop-offs'), dropoff],
  ]
  const scope = synthetic
    ? t(
        'Orders are generated for each scenario. Counts, locations and arrival times depend on the selected settings.',
      )
    : d.builtin
      ? t('Unique orders before road coverage, arrival windows and sampling.')
      : fixed
        ? t('Matched orders in the saved arrival window. Daily counts cover this window only.')
        : t('Matched orders across all source days, before platform allocation and sampling.')
  return (
    <div className="quality-report">
      <div className="dataset-tabs" role="group" aria-label={t('Dataset details')}>
        {['Overview', 'Sources', 'Preparation'].map((title, i) => (
          <button type="button" key={title} aria-pressed={tab === i} onClick={() => select(i)}>
            {t(title)}
          </button>
        ))}
      </div>
      {!synthetic && (
        <dl className="quality-metrics">
          {metrics.map(([title, count]) => (
            <div key={title}>
              <dt>{title}</dt>
              <dd>{count.toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      )}
      <small>{scope}</small>
      {saved.error && <ErrorNotice error={saved.error} />}
      {tab === 0 && (
        <>
          <div className="quality-overview">
            {synthetic ? (
              <div className="map-preview">
                <div className="synthetic">
                  <i />
                  <span>100 m</span>
                  <i />
                </div>
              </div>
            ) : (
              <figure>
                <div className="map-preview">
                  <NetworkPreview data={d} />
                </div>
                <figcaption>
                  {t('Sampled order locations')} · {d.spatial_preview.length}
                </figcaption>
              </figure>
            )}
            <ProfileSummary
              pairs={[
                [t('Network'), network ? network.name + ' · v' + network.version : d.network],
                [
                  d.builtin ? t('Default window') : t('Arrival window'),
                  d.window_start + ' – ' + d.window_end,
                ],
                [t('Time zone'), d.source_timezones?.join(', ') || d.timezone || t('Simulation clock')],
                [
                  t('Coordinates'),
                  d.normalized_crs && d.crs !== d.normalized_crs ? d.crs + ' → ' + d.normalized_crs : d.crs,
                ],
                [
                  t('Format / split'),
                  (d.formats?.join(', ') || (synthetic ? t('Generated') : d.format)) +
                    ' · ' +
                    d.splits.map((s: string) => t(s)).join(', '),
                ],
                [t('Default platforms'), d.platforms],
                [
                  t('Road coverage'),
                  d.coverage != null
                    ? (100 * d.coverage).toFixed(1) + '% · ' + d.max_distance_m.toLocaleString() + ' m'
                    : synthetic
                      ? t('Generated network')
                      : t('Not measured'),
                ],
              ]}
            />
          </div>
          {(d.source || d.description || d.url) && (
            <div>
              <b>{d.source}</b>
              <p>{d.description}</p>
              <small>{d.url}</small>
            </div>
          )}
          {profile?.hourly && <OrderProfile profile={profile} />}
        </>
      )}
      {saved.isLoading && <Loading text={t('Summarizing saved orders…')} />}
      {synthetic && tab !== 0 && (
        <p>
          {tab === 1
            ? t('Each platform has its own generated orders. There are no stored source days or sample rows.')
            : t(
                'The split and platform determine the generated pool. The scenario sets the arrival window and pickup and drop-off quotas.',
              )}
        </p>
      )}
      {!synthetic && tab === 1 && <OrderSources data={d} days={d.days ?? profile?.days} />}
      {!synthetic && tab === 2 && <Preparation data={d} profile={profile} />}
      {!!d.warnings?.length && (
        <details className="quality-issues">
          <summary>
            {t('Import notes')} ({d.warnings.length})
          </summary>
          <ul>
            {d.warnings.map((warning: string) => (
              <li key={warning}>{t(warning)}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

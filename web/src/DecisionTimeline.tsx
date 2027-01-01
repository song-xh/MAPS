import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { methodLabel, type Dict } from './api'
import { t } from './i18n'
import { ErrorNotice, Loading } from './ui'
import { axes, dimensions, idsAt, comparisonUrl, type Dimension } from './decisionDifferences'
import { clock, useFacts, type Moment, type Trajectory } from './simulationBatch'
import './decisionTimeline.css'

type TrackPoint = {
  batch: number
  decision_time_s: number
  capacity?: number
  remaining?: number
  route?: string[]
  onboard: string[]
  reserved: string[]
  assignments: { parcel_id: string; batch: number; decision_time_s: number; assignment_id: string }[]
}
type TrackData = { tracks: { run_id: string; points: TrackPoint[]; missing_blocks: number[] }[] }
type Props = {
  data: Trajectory
  navigation?: Trajectory
  error: unknown
  moment?: Moment
  url: string
  pair: string
  couriers: string[]
  courier?: string
  catalog?: Dict
  go: (time: number, stage: number, parcel?: string) => void
  close: () => void
  setDimension: (key: Dimension) => void
}

export default function DecisionTimeline(props: Props) {
  const { data, navigation, error, url, pair, moment, couriers, close, catalog } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const [courier, setCourier] = useState(props.courier || couriers[0] || '')
  const [at, setAt] = useState(moment?.decision_time_s)
  const [preview, setPreview] = useState<number>()
  const query = useFacts<TrackData>(comparisonUrl(url, '/courier', pair, courier), data.methods)
  const timeline = navigation?.timeline ?? []
  const methods = data.methods.filter((m) => m.id && (!pair || pair.split(',').includes(m.id)))
  const index = timeline.findIndex((m) => m.decision_time_s === (preview ?? at))
  const current = timeline[index]
  const tracks = useMemo(() => new Map(query.data?.tracks.map((r) => [
    r.run_id, { points: new Map(r.points.map((p) => [p.decision_time_s, p])), missing: r.missing_blocks },
  ])), [query.data])
  const label = (id: string) => catalog?.[id]?.label ?? id
  const batch = (point: Moment) => point.cells.find((c) => c.batch != null)?.batch
  const title = (point: Moment) => (batch(point) == null ? '' : 'B' + batch(point) + ' · ') + clock(point.decision_time_s)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    dialog.current?.querySelector('thead [aria-current=true]')?.scrollIntoView({ inline: 'center', block: 'nearest' })
  }, [navigation])
  function visit(time: number, dimension: Dimension, id?: string) {
    props.setDimension(dimension)
    props.go(time, dimensions[dimension].stage, id)
    close()
  }
  return (
    <dialog className="decision-timeline" aria-label={t('Decision timeline')} ref={dialog} onCancel={close}>
      <header>
        <h2>{t('Decision timeline')}</h2>
        <span>{methods.map(methodLabel).join(' / ')}</span>
        <button aria-label={t('Close')} onClick={close}><X /></button>
      </header>
      {error ? <ErrorNotice error={error} /> : !navigation ? <Loading text={t('Reading batch…')} /> : (
        <>
          <p>
            {t('Select a symbol to open its first parcel. Shading marks incomplete frames.')}
            {' · '}{t('Opening capacity')} {t('(units)')}
          </p>
          <div className="decision-axis" onMouseLeave={() => setPreview(undefined)}>
            <table>
              <thead><tr>
                <th>{t('Batch')}</th>
                {timeline.map((p, i) => (
                  <th key={p.decision_time_s} aria-current={p === current} title={title(p)}>
                    {p === current || i === 0 || (batch(p) ?? 1) % 5 === 0 ? batch(p) : ''}
                  </th>
                ))}
              </tr></thead>
              <tbody>
                {axes.map((key) => (
                  <tr key={key}>
                    <th scope="row">{dimensions[key].symbol} {t(dimensions[key].label)}</th>
                    {timeline.map((point) => {
                      const ids = idsAt(point, key)
                      const description = [title(point), t(dimensions[key].label), ...ids.map(label)].join(' · ')
                      return (
                        <td key={point.decision_time_s} aria-current={point === current} data-gap={!point.complete}>
                          <button title={description} aria-label={description} data-hit={!!ids.length}
                            onMouseEnter={() => setPreview(point.decision_time_s)}
                            onFocus={() => setPreview(point.decision_time_s)}
                            onBlur={() => setPreview(undefined)}
                            tabIndex={ids.length ? 0 : -1}
                            onClick={() => ids.length ? visit(point.decision_time_s, key, ids[0]) : setAt(point.decision_time_s)}>
                            {ids.length > 0 ? dimensions[key].symbol : '·'}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
                {methods.map((method) => (
                  <tr key={method.id}>
                    <th scope="row">{methodLabel(method)}</th>
                    {timeline.map((p) => {
                      const item = tracks.get(method.id)?.points.get(p.decision_time_s)
                      const free = item?.remaining
                      return (
                        <td key={p.decision_time_s} aria-current={p === current} data-gap={!item}>
                          <button className="decision-capacity" tabIndex={-1}
                            title={title(p) + ' · ' + methodLabel(method) + ' · ' + (free == null ? '—' : free + '/' + item?.capacity)}
                            onMouseEnter={() => setPreview(p.decision_time_s)} onClick={() => setAt(p.decision_time_s)}>
                            {free != null && item?.capacity ? (
                              <i style={{ height: 100 * free / item.capacity + '%' }} />
                            ) : '—'}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="decision-time-control">
            <label>{t('Courier')}
              <select value={courier} onChange={(e) => setCourier(e.target.value)}>
                {couriers.map((id) => <option key={id}>{id}</option>)}
              </select>
            </label>
            <input type="range" min={0} max={Math.max(0, timeline.length - 1)} value={Math.max(0, index)}
              aria-label={t('Inspect opening capacity')} aria-valuetext={current && title(current)}
              onChange={(e) => {
                const i = Number(e.target.value)
                setAt(timeline[i].decision_time_s)
                dialog.current?.querySelectorAll('thead th')[i + 1]?.scrollIntoView({ inline: 'center', block: 'nearest' })
              }} />
            <strong>{current && title(current)}</strong>
          </div>
          {query.error ? <ErrorNotice error={query.error} /> : query.isPending ? <Loading text={t('Reading batch…')} /> :
            <div className="decision-track-list">
              {methods.map((method) => {
                const track = tracks.get(method.id)
                const point = current && track?.points.get(current.decision_time_s)
                return (
                  <section key={method.id}>
                    <strong>{methodLabel(method)}</strong>
                    {point ? (
                      <>
                        <p>B{point.batch} · {t('Opening capacity')} {point.remaining ?? '—'}/{point.capacity ?? '—'}</p>
                        <p>{t('Route')} · {point.route?.join(' → ') ?? '—'}{point.route?.length === 0 && t('None')}</p>
                        {(['onboard', 'reserved'] as const).map((field) => (
                          <div key={field}>
                            {t(field === 'onboard' ? 'On board' : 'Awaiting pickup')} · {!point[field].length && t('None')}
                            {point[field].map((id) => {
                              const source = point.assignments.find((a) => a.parcel_id === id)
                              return source ? (
                                <button key={id} title={source.assignment_id}
                                  onClick={() => visit(source.decision_time_s, 'assignment', id)}>
                                  {label(id)} ↗ B{source.batch}
                                </button>
                              ) : <span key={id}>{label(id)} · {t('Assignment not recorded')}</span>
                            })}
                          </div>
                        ))}
                      </>
                    ) : <p>{t('Opening fleet not recorded.')}</p>}
                    {!!track?.missing.length && <p>{t('Missing blocks')} · {track.missing.join(', ')}</p>}
                  </section>
                )
              })}
            </div>}
        </>
      )}
    </dialog>
  )
}

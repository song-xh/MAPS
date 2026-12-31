import { useMemo, useState, type MouseEvent } from 'react'
import type { Dict } from './api'
import { t } from './i18n'

const fields: Record<string, string> = {
  operating_profit: 'Operating profit',
  assignment_rate: 'Assignment rate',
  reward: 'Reward',
  actor_loss: 'Actor loss',
  critic_loss: 'Critic loss',
  loss: 'Loss',
}

function metricValue(field: string, value?: number) {
  if (typeof value !== 'number') return '—'
  return field === 'assignment_rate' ? (value * 100).toFixed(1) + '%' : String(+value.toFixed(5))
}

function trainingSeries(rows: Dict[]) {
  const keys = Object.keys(fields).filter((k) => rows.some((r) => typeof r[k] === 'number'))
  const learners = new Map<string | undefined, Dict[]>()
  const means = rows.map((row) => {
    const mean: Dict = {}
    const history = learners.get(row.learner) ?? []
    history.push(row)
    learners.set(row.learner, history)
    if (row.learner && history.length >= 3) {
      const trailing = history.slice(-3)
      for (const k of keys) {
        if (trailing.every((item) => Number.isFinite(item[k]))) {
          mean[k] = trailing.reduce((sum, item) => sum + item[k], 0) / 3
        }
      }
    }
    return mean
  })
  return { keys, learners, means, canSmooth: means.some((m) => Object.keys(m).length > 0) }
}

type MetricProps = {
  rows: Dict[]
  learners: Map<string | undefined, Dict[]>
  field: string
  current: Dict
  means?: Dict[]
  preview: (episode?: number) => void
  select: (episode: number) => void
}

function Metric({ rows, learners, field, current, means, preview, select }: MetricProps) {
  const values = rows.map((r) => r[field]).filter(Number.isFinite)
  const min = Math.min(...values)
  const max = Math.max(...values)
  const x = (episode: number) => (rows.length === 1 ? 140 : 8 + (264 * (episode - 1)) / (rows.length - 1))
  const y = (value: number) => (max === min ? 40 : 72 - (64 * (value - min)) / (max - min))
  function episodeAt(e: MouseEvent<SVGSVGElement>) {
    const bounds = e.currentTarget.getBoundingClientRect()
    const position = ((e.clientX - bounds.left) * 280) / bounds.width
    const fraction = Math.max(0, Math.min(1, (position - 8) / 264))
    return 1 + Math.round(fraction * (rows.length - 1))
  }
  const aggregate = field === 'operating_profit' || field === 'assignment_rate'
  const series = aggregate ? [rows] : Array.from(learners.values())
  const trend = learners.get(current.learner)
  function line(series: Dict[], value: (row: Dict) => number) {
    return series
      .map((row, i) => {
        if (!Number.isFinite(value(row))) return ''
        const command = i && Number.isFinite(value(series[i - 1])) ? 'L' : 'M'
        return command + x(row.episode) + ',' + y(value(row))
      })
      .join(' ')
  }
  return (
    <section className="tr-metric">
      <small>{t(fields[field])}</small>
      <b>{metricValue(field, current[field])}</b>
      {means && (
        <small className="tr-mean">
          {t('Mean')} · {metricValue(field, means[current.episode - 1][field])}
        </small>
      )}
      <svg
        role="img"
        aria-label={t(fields[field])}
        viewBox="0 0 280 80"
        onMouseMove={(e) => preview(episodeAt(e))}
        onMouseLeave={() => preview()}
        onClick={(e) => select(episodeAt(e))}
      >
        <path d="M8 8H272 M8 40H272 M8 72H272" stroke="#dae3ee" strokeDasharray="3 3" />
        <path
          d={series.map((group) => line(group, (r) => r[field])).join(' ')}
          fill="none"
          stroke="#2063dd"
          strokeWidth="2"
        />
        {rows.map(
          (r) =>
            Number.isFinite(r[field]) && (
              <circle
                key={r.episode}
                cx={x(r.episode)}
                cy={y(r[field])}
                r={rows.length > 75 ? 1 : 3}
                fill="#2063dd"
              />
            ),
        )}
        {means && trend && (
          <g className="tr-mean">
            <path
              d={line(trend, (r) => means[r.episode - 1][field])}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            />
            {trend.map(({ episode }) => {
              const mean = means[episode - 1][field]
              return (
                mean != null && (
                  <circle key={episode} cx={x(episode)} cy={y(mean)} r="3" fill="currentColor" />
                )
              )
            })}
          </g>
        )}
        <line
          x1={x(current.episode)}
          x2={x(current.episode)}
          y1="1"
          y2="79"
          stroke="#34465d"
          strokeDasharray="4 2"
        />
        {current[field] != null && (
          <circle
            cx={x(current.episode)}
            cy={y(current[field])}
            r="5"
            stroke="#2063dd"
            strokeWidth="3"
            fill="white"
          />
        )}
      </svg>
      <div className="between">
        <small>{t('Episode')} 1</small>
        {rows.length > 1 && <small>{rows.length}</small>}
      </div>
    </section>
  )
}

export function TrainingCurves({ rows, ppo }: { rows: Dict[]; ppo: boolean }) {
  const [selected, setSelected] = useState<number>()
  const [hovered, preview] = useState<number>()
  const [smooth, setSmooth] = useState(false)
  const { keys, learners, means, canSmooth } = useMemo(() => trainingSeries(rows), [rows])
  const current = rows[(hovered ?? selected ?? rows.length) - 1]
  function select(episode?: number) {
    preview(undefined)
    setSelected(episode)
  }
  return (
    <>
      <section className="tr-curves">
        <div className="between">
          <div className="row wrap tr-reading" aria-live="polite">
            <strong>
              {t('Episode')} {current.episode} / {rows.length}
            </strong>
            <span>
              {t('Learning platform')} <b>{current.learner ?? '—'}</b>
            </span>
            <span>
              {t('Seed')} <b>{current.seed ?? '—'}</b>
            </span>
          </div>
          {canSmooth && (
            <label className="tr-smooth">
              <input type="checkbox" checked={smooth} onChange={(e) => setSmooth(e.target.checked)} />
              {t('3-episode mean for the selected learner')}
            </label>
          )}
        </div>
        {rows.length > 1 && (
          <div className="row tr-seek">
            <input
              type="range"
              aria-label={t('Episode')}
              min={1}
              max={rows.length}
              value={current.episode}
              onChange={(e) => select(e.target.valueAsNumber)}
            />
            <button type="button" disabled={!selected} onClick={() => select()}>
              {t('Latest episode')}
            </button>
          </div>
        )}
        <div className="tr-plots">
          {keys.map((field) => (
            <Metric
              key={field}
              field={field}
              rows={rows}
              learners={learners}
              current={current}
              means={smooth ? means : undefined}
              preview={preview}
              select={select}
            />
          ))}
        </div>
        {ppo && (
          <small>
            {t(
              'Profit and assignment rate cover all platforms. Reward and loss curves connect episodes with the same learner.',
            )}
          </small>
        )}
      </section>
      <details>
        <summary>
          {t('Episode details')} · {rows.length}
        </summary>
        <div className="tr-table">
          <table>
            <thead>
              <tr>
                <th>{t('Episode')}</th>
                <th>{t('Learning platform')}</th>
                <th>{t('Seed')}</th>
                {keys.map((k) => (
                  <th key={k}>{t(fields[k])}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.episode}
                  className={row === current ? 'selected' : ''}
                  onClick={() => select(row.episode)}
                >
                  <td>
                    <button
                      type="button"
                      aria-pressed={row === current}
                      aria-label={t('Episode') + ' ' + row.episode}
                    >
                      {row.episode}
                    </button>
                  </td>
                  <td>{row.learner ?? '—'}</td>
                  <td>{row.seed ?? '—'}</td>
                  {keys.map((k) => (
                    <td key={k}>{metricValue(k, row[k])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  )
}

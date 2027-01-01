import { useId, useMemo, useState, type PointerEvent } from 'react'
import { RotateCcw } from 'lucide-react'
import { t } from './i18n'
import './batchOverview.css'

type Frame = { time_s: number; delta: number; assigned: number }
type Props = {
  gap?: { label: string; batch?: number; inspect: (batch: number) => void }
  frames: Frame[]
  window: { first_s: number; limit_s: number; step_s: number; start_s: number; end_s: number }
  arrivalEnd: number
  clock: (second: number) => string
  disabled: boolean
  onSelect: (start: number, end: number) => void
}

export function BatchOverview({ frames, gap, window: w, arrivalEnd, clock, disabled, onSelect }: Props) {
  const clip = useId()
  const [metric, setMetric] = useState<'delta' | 'assigned'>('delta')
  const [anchor, setAnchor] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const { first_s: first, limit_s: limit, step_s: step } = w
  const span = limit - first
  const { bars, low, high, zero } = useMemo(() => {
    const values = frames.map((frame) => frame[metric])
    const low = Math.min(0, ...values)
    const high = Math.max(0, ...values)
    const scale = 100 / (high - low || 1)
    const zero = high || low ? high * scale : 100
    const bars = frames.map((frame) => {
      const width = Math.min(step, limit - frame.time_s)
      const x = frame.time_s - first + width * 0.09
      return frame[metric] ? `M${x} ${zero}v${-frame[metric] * scale}h${width * 0.82}V${zero}Z` : ''
    }).join('')
    return { bars, low, high, zero }
  }, [frames, metric, first, limit, step])

  if (!frames.length) return null
  const title = gap ? gap.label : metric === 'delta' ? t('OP per batch') : t('Assignments per batch')
  const percent = (second: number) => ((second - first) / span) * 100
  const batch = (second: number) => Math.floor((second - first) / step) + 1
  const endOf = (second: number) => Math.min(limit, second + step)
  const start = anchor == null || hover == null ? w.start_s : Math.min(anchor, hover)
  const end = anchor == null || hover == null ? w.end_s : endOf(Math.max(anchor, hover))
  const left = percent(start)
  const right = 100 - percent(end)
  const frame = hover == null ? null : frames.find((f) => f.time_s === hover)
  const marker = hover == null ? 0 : percent((hover + endOf(hover)) / 2)
  const tick = (value: number) => String(Number(value.toFixed(2)))
  function hit(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect()
    const elapsed = Math.max(0, Math.min(span - 1, ((event.clientX - left) / width) * span))
    return first + Math.floor(elapsed / step) * step
  }
  function select(start: number, end: number) {
    if (start !== w.start_s || end !== w.end_s) onSelect(start, end)
  }

  return (
    <section className="an-card batch-overview" aria-label={t('Batch overview')}>
      <div className="an-between">
        <div className="an-row">
          {gap ? <strong>{gap.label}</strong> : <div className="an-switch">
            <button aria-pressed={metric === 'delta'} onClick={() => setMetric('delta')}>
              {t('OP per batch')}
            </button>
            <button aria-pressed={metric === 'assigned'} onClick={() => setMetric('assigned')}>
              {t('Assignments per batch')}
            </button>
          </div>}
          <span>{t(gap ? 'Click to inspect · drag to filter' : 'Click a batch or drag across several.')}</span>
        </div>
        <div className="an-row">
          <strong>
            {t('Batch')} {batch(start)}{end > start + step && '–' + batch(end - 1)}
          </strong>
          <span>{clock(start)}–{clock(end)}</span>
          <button
            className="batch-restore"
            disabled={disabled || (w.start_s === first && w.end_s === limit)}
            onClick={() => select(first, limit)}
          >
            <RotateCcw size={12} /> {t('Full range')}
          </button>
        </div>
      </div>
      <div className="batch-axes">
        <div className="batch-scale">
          <span>{high !== low && tick(high)}</span>
          <span>{tick(low)}</span>
        </div>
        <div
          className="batch-strip"
          role="slider"
          tabIndex={0}
          aria-valuemin={1}
          aria-valuemax={batch(limit - 1)}
          aria-valuenow={batch(hover ?? start)}
          aria-valuetext={'B' + batch(hover ?? start) + ' · ' + clock(hover ?? start)}
          onKeyDown={(e) => {
            if (disabled) return
            const x = hover ?? start
            if (e.key === 'Enter') {
              if (gap) gap.inspect(batch(x))
              else select(x, endOf(x))
            }
            else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              const next = Math.max(first, Math.min(first + (batch(limit - 1) - 1) * step, x + (e.key === 'ArrowLeft' ? -step : step)))
              setHover(next)
              if (e.shiftKey) select(Math.min(w.start_s, next), Math.max(w.end_s, endOf(next)))
            } else if (e.key === 'Escape') setHover(null)
            else return
            e.preventDefault()
          }}
          onBlur={() => setHover(null)}
          aria-label={title + ' · ' + clock(first) + '–' + clock(limit)}
          onPointerDown={(event) => {
            if (disabled || !event.isPrimary || event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            const second = hit(event)
            setAnchor(second)
            setHover(second)
          }}
          onPointerMove={(event) => {
            if (event.isPrimary) setHover(hit(event))
          }}
          onPointerUp={(event) => {
            if (anchor == null || !event.isPrimary) return
            const second = hit(event)
            setAnchor(null)
            if (disabled) return
            if (gap && second === anchor) gap.inspect(batch(second))
            else select(Math.min(anchor, second), endOf(Math.max(anchor, second)))
          }}
          onLostPointerCapture={() => setAnchor(null)}
          onPointerLeave={() => setHover(null)}
        >
          <div className="batch-selection" style={{ left: left + '%', right: right + '%' }} />
          <svg viewBox={`0 0 ${span} 100`} preserveAspectRatio="none">
            <clipPath id={clip}>
              <rect x={start - first} width={end - start} height="100" />
            </clipPath>
            <path d={bars} fill="currentColor" opacity={0.24} />
            <path d={bars} fill="currentColor" clipPath={`url(#${clip})`} />
          </svg>
          {gap?.batch && <div className="batch-cursor pinned" style={{ left: percent(first + (gap.batch - .5)*step) + '%' }} />}
          <div className="batch-zero" style={{ top: zero + '%' }} />
          <div className="batch-axis">
            <span>{clock(first)}</span>
            <span>{clock(limit)}</span>
          </div>
          {arrivalEnd > first && arrivalEnd < limit && (
            <div className="batch-cutoff" style={{ left: percent(arrivalEnd) + '%' }}>
              {percent(arrivalEnd) > 20 && percent(arrivalEnd) < 80 && (
                <span>{t('Arrivals close')} · {clock(arrivalEnd)}</span>
              )}
            </div>
          )}
          {frame && (
            <>
              <div className="batch-cursor" style={{ left: marker + '%' }} />
              <div className="batch-tooltip" style={{ left: `clamp(98px, ${marker}%, 100% - 98px)` }}>
                <strong>{t('Batch')} {batch(frame.time_s)} · {clock(frame.time_s)}</strong>
                <div className="an-between">
                  <span>{gap && 'Δ '}OP {frame.delta.toFixed(4)}</span>
                  {!gap && <span>{t('Assigned')} {frame.assigned}</span>}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  )
}

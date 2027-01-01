import { useState } from 'react'
import { label, type Dict } from './api'
import { t } from './i18n'
import './orderJourney.css'

function mark(e: Dict): string | undefined {
  switch (e.type) {
    case 'decision': return t(e.action)
    case 'auction_attempts': return t('Auction')
    case 'intent_candidates': return e.platform + ' · ' + (e.vehicle_ids?.length ?? '—') + ' ' + t('Candidates')
    case 'valid_bids': return t('Bid') + ' ' + e.platform + ' ' + amount(e.amount)
    case 'awards': return e.winner + ' · ' + t('Payment') + ' ' + amount(e.payment)
    case 'assignment': return e.vehicle_id ?? t('Assignment')
    case 'origin_receipt': return t('Origin receipt')
    case 'serving_receipt': return t('Serving receipt')
    case 'lifecycle': {
      const name: Record<string,string> = { waiting:'Arrived', collected:'Collected', station_queued:'Queued at station', unloaded:'Unloaded',
        expired:'Expired', delivered:'Delivered' }
      return name[e.to_status] && t(name[e.to_status])
    }
  }
}
function amount(value: number | null) {
  return value == null ? '—' : value.toFixed(4)
}

export function OrderJourney({rows, data, focus, jump}: {
  rows: Dict[]
  data: Dict
  focus: number
  jump: (run: string, batch: number, stage: number) => void
}) {
  const [attempts, setAttempts] = useState(false)
  const times = new Set<number>()
  const lanes = rows.flatMap(({algorithm, order, run}) => {
    if (!order?.events?.length) return []
    const cells = new Map<number,Dict[]>()
    for (const e of order.events) {
      if (!mark(e)) continue
      times.add(e.frame)
      if (!cells.has(e.frame)) cells.set(e.frame, [])
      cells.get(e.frame)!.push(e)
    }
    return [{algorithm, order, run, cells}]
  })
  if (!times.size) return null
  const all = [...times].sort((a,b) => a-b)
  const milestones = all.filter(batch => focus === batch || lanes.some(({cells}) =>
    cells.get(batch)?.some(e => !['auction_attempts','intent_candidates'].includes(e.type))))
  const frames = attempts || !milestones.length ? all : milestones
  const inside = (frame:number) => {
    const s = data.window.first_s + (frame - 1) * data.window.step_s
    return s >= data.filters.start_s && s < data.filters.end_s
  }
  return <div className="order-journey">
    <div className="an-between">
      <strong>{t('Order history')}</strong>
      {milestones.length > 0 && milestones.length < all.length &&
        <button aria-pressed={attempts} onClick={() => setAttempts(!attempts)}>
          {attempts ? t('Key events') : t('Show auction attempts')} · {all.length - milestones.length}
        </button>}
      <small>{t('Shaded batches are outside the ledger window. Each column is a recorded batch.')}</small>
    </div>
    <div className="journey-grid" style={{gridTemplateColumns:'auto repeat(' + frames.length + ', minmax(138px, 1fr))'}}>
      <b>{t('Method')}</b>
      {frames.map(batch => <b key={batch} data-current={focus === batch} data-out={!inside(batch)}>B{batch}</b>)}
      {lanes.map(({algorithm, cells, run}) => <div className="journey-row" key={run}>
        <b>{label(algorithm)}</b>
        {frames.map(batch => <div key={batch} data-current={focus === batch} data-out={!inside(batch)}>
          {cells.get(batch)?.map(e => <button key={e.line} data-kind={e.type}
            title={['events.jsonl · ' + e.line, e.vehicle_ids?.join(', '), e.assignment_id].filter(Boolean).join(' · ')} onClick={() => jump(run,batch,e.type === 'decision' ? 2 : e.stage === 'auction' ? 3 : 4)}>
            {mark(e)}
            {e.type.endsWith('_receipt') && !cells.get(batch)?.some(r => r.type === 'assignment') && ' · OP +0'}
          </button>)}
        </div>)}
      </div>)}
    </div>
    {lanes.map(({algorithm, order:o, run}) => <div className="journey-ledger" key={run}>
      <div className="an-row">
        <strong>{label(algorithm)}</strong>
        {o.assignment_id && <button title={o.assignment_id} onClick={() => jump(run, o.batch, 4)}>
          {o.assignment_id.slice(0,19)} ↗
        </button>}
        <span>{t('Fare')} {amount(o.fare)}</span>
        {o.status === 'cross' && <span>{t('Payment transferred')} {amount(o.payment)}</span>}
        <span>{t('Travel cost')} {amount(o.travel_cost)}</span>
        <b>{t('Order OP')} {amount(o.profit)}</b>
      </div>
      <div className="an-row">
        {o.all_credits?.map((c:Dict,i:number) =>
          <button key={i} data-out={!c.in_scope} onClick={() => jump(run,c.batch,4)}
            title={'events.jsonl · ' + c.line + ' → ' + c.ledger_line}>
            B{c.batch} · {c.platform} · {t(c.component.replaceAll('_',' '))} {amount(c.amount)}
            {!c.in_scope && ' · ' + t('Outside selection')} ↗
          </button>)}
        {o.missing?.map((reason:string) => <small key={reason}>{t(reason)}</small>)}
      </div>
    </div>)}
    <small>{t('Payment moves between platforms. Pickup receipts confirm service. OP counts only the selected ledger entries.')}</small>
  </div>
}

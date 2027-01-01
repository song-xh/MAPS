import type { Dict } from './api'

export const dimensions = {
  pool: { label: 'Pool actions', symbol: '◆', stage: 2 },
  assignment: { label: 'Assignment', symbol: '■', stage: 4 },
  feasibility: { label: 'Feasibility', symbol: '△', stage: 2 },
  bid: { label: 'Bids', symbol: '●', stage: 3 },
  settlement: { label: 'Payment & settlement', symbol: '±', stage: 4 },
  outcome: { label: 'Fulfillment', symbol: '✓', stage: 4 },
}
export type Dimension = keyof typeof dimensions
export const axes = Object.keys(dimensions) as Dimension[]
export type Differences = Partial<Record<Dimension, string[]>>

export function idsAt(moment: { divergences: string[]; differences?: Differences }, dimension: Dimension) {
  return dimension === 'pool' ? moment.divergences : (moment.differences?.[dimension] ?? [])
}

export type Trace = {
  batch: number
  decision_time_s: number
  action?: string
  before?: Dict
  after?: Dict
  events: string[]
  assignment_id?: string
  in_scope: boolean
  dimensions?: Dict
}
export function traceGroups(entries: Trace[]) {
  const groups: Trace[][] = []
  let previous: string | undefined
  for (const entry of entries) {
    const { before, after, dimensions, events, action } = entry
    const retry = before?.status === 'cross_pool' && after?.status === 'cross_pool' && !action
    const milestone = action || before?.status !== after?.status ||
      events.some((e) => ['assignment', 'awards', 'origin_receipt', 'serving_receipt'].includes(e))
    if (!retry && !milestone) continue
    const key = retry && dimensions && !milestone && (dimensions.bid != null || dimensions.feasibility != null)
      ? JSON.stringify([dimensions, events, entry.in_scope]) : undefined
    const last = groups.at(-1)
    if (key && previous === key && last?.at(-1)?.batch === entry.batch - 1) last.push(entry)
    else groups.push([entry])
    previous = key
  }
  return groups
}

export function comparisonUrl(batchUrl: string, endpoint: '' | '/courier', pair: string, courier?: string) {
  if (!batchUrl) return ''
  const [path, query] = batchUrl.split('?')
  const params = new URLSearchParams(query)
  params.delete('decision_time_s')
  if (pair) params.set('pair', pair)
  if (endpoint === '/courier') {
    if (!courier) return ''
    params.set('vehicle_id', courier)
  } else params.set('differences', 'true')
  return path.replace(/\/batch$/, endpoint) + '?' + params
}

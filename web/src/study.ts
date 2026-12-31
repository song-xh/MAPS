import type { Dict, Run } from './api'

export function locationParams() {
  return new URLSearchParams(location.hash.split('?')[1])
}

export function viewQuery() {
  const params = locationParams()
  const query = new URLSearchParams()
  for (const key of ['view', 'pins']) {
    if (params.get(key)) query.set(key, params.get(key)!)
  }
  return query
}

export function pinRuns(data: Dict) {
  const search = viewQuery()
  const methods = data.sources.filter((r: Dict) => r.seed === data.seed)
  search.set(
    'pins',
    JSON.stringify(Object.fromEntries(methods.map((r: Dict) => [r.variant_id || r.algorithm, r.id]))),
  )
  return search
}

export function runLink(runId: string, tab: string, query = viewQuery()) {
  const search = query.toString()
  return 'runs/' + runId + '/' + tab + (search ? '?' + search : '')
}

export function openBatch(runId: string, batch: number, parcel?: string, stage = 4) {
  const query = viewQuery()
  query.set('batch', String(batch))
  query.set('stage', String(stage))
  if (parcel) query.set('parcel', parcel)
  location.hash = runLink(runId, 'simulation', query)
}

export function openProfit(runId: string, batch?: number, parcel?: string) {
  const query = viewQuery()
  if (batch) query.set('batch', String(batch))
  if (parcel) query.set('parcel', parcel)
  location.hash = runLink(runId, 'profit', query)
}

export function stored(key: string): Dict {
  return JSON.parse(sessionStorage.getItem(key) ?? '{}')
}

export type ProbePosition = { batch: string; platform: string; parcel?: string | null }

export function openProbe(run: Run, experiment: string) {
  const query = viewQuery()
  const state = stored('replay/' + run.id)
  const platform = state.platform || stored('map/' + experiment + '/' + run.seed + '/layers').platform
  if (platform) query.set('platform', platform)
  if (state.physical_batch !== undefined) query.set('batch', String(state.physical_batch ?? ''))
  if (state.selection?.kind === 'parcel') query.set('parcel', state.selection.id)
  location.hash = runLink(run.id, 'probe', query)
}

export function positionReplay(id: string, params: URLSearchParams) {
  const batch = Number(params.get('batch'))
  if (!Number.isInteger(batch) || batch < 1) return
  const stage = Number(params.get('stage') ?? '4')
  const parcel = params.get('parcel')
  const platform = params.get('platform')
  const state = stored('replay/' + id)
  sessionStorage.setItem(
    'replay/' + id,
    JSON.stringify({
      ...state,
      follow: false,
      position: (batch - 1) * 5 + Math.max(0, Math.min(4, stage)),
      decision_time_s: params.has('decision_time_s') ? Number(params.get('decision_time_s')) : undefined,
      selection: parcel
        ? { kind: 'parcel', id: parcel }
        : platform
          ? { kind: 'platform', id: platform }
          : undefined,
    }),
  )
}

import { locale, t } from './i18n'
export type Dict = Record<string, any>
export type Run = {
  id: string
  experiment_id?: string
  status: string
  algorithm: string
  seed: number
  frames: number
  message: string
  progress: number
  settings: Dict
  summary: Dict | null
  error?: string
  preset?: boolean
  created_at?: string
  repeat_of?: string
  cancel_requested?: boolean
}
export type Experiment = {
  id: string
  name: string
  spec: Dict
  runs: Run[]
  created_at: string
  preset?: boolean
}
export const ALL = 'all_platform_evaluation'
export const TARGET = 'target_platform_demo'
export const MIXED = 'custom_mixed_policy'
export const modes: Record<string, string> = {
  [ALL]: 'All platforms',
  [TARGET]: 'Target platform',
  [MIXED]: 'Mixed policies',
}
export const methods: Record<string, string> = {
  greedy: 'Greedy',
  'rl-capa': 'RL-CAPA',
  mra: 'MRA',
  impgta: 'ImpGTA',
  ramcom: 'RamCOM',
  'fed-ltd': 'Fed-LTD',
  localsum: 'LocalSum',
  ppo: 'PPO',
  mixed: 'Mixed policies',
}
export const label = (method: string) => t(methods[method] ?? method)
type Method = {
  algorithm: string
  settings?: Dict
  variant_id?: string | null
  variant_name?: string | null
}
export const methodKey = (m: Method): string => m.variant_id ?? m.settings?.variant_id ?? m.algorithm
export const methodLabel = (m: Method): string =>
  m.variant_name ?? m.settings?.variant_name ?? label(m.algorithm)
export const mechanismNames: Record<string, string> = {
  'regional-fixed': 'Regional fixed payment',
  'pool-random-fixed': 'Random pool · fixed payment',
  paper: 'Paper auction',
  dapa: 'DAPA',
  ramcom: 'RamCOM',
  'pool-random': 'Random pool · fixed payment',
  'residual-random': 'Random residual assignment',
}
export const paymentName = (id: string) => t(mechanismNames[id] ?? id)
export const active = (r: Run) => r.status === 'queued' || r.status === 'running'
export class WorkbenchError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message)
  }
}
export async function api<T = any>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(path, options)
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    const detail = body.detail
    throw new WorkbenchError(
      Array.isArray(detail)
        ? detail.map((e) => e.loc.slice(1).join('.') + ' ' + e.msg).join(' · ')
        : detail || res.statusText,
      body.code,
    )
  }
  return res.json()
}
export function post<T = any>(path: string, body?: unknown) {
  return api<T>(path, {
    method: 'POST',
    body: body ? JSON.stringify(body) : undefined,
    headers: { 'Content-Type': 'application/json' },
  })
}
export const shortDate = (s: string) =>
  new Date(s).toLocaleString(locale(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })

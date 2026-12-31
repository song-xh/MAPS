import { ALL, MIXED, type Dict } from './api'
import { t } from './i18n'

export function compatible(algorithm: Dict, model: Dict, mode: string, platforms: string[]) {
  return (
    !!model.available &&
    model.algorithm === algorithm.id &&
    String(model.algorithm_version) === String(algorithm.version) &&
    (model.plugin_id ?? null) === (algorithm.plugin_id ?? null) &&
    mode === model.mode &&
    platforms.length === model.platform_ids.length &&
    platforms.every((p, i) => model.platform_ids[i] === p)
  )
}

export function decisionLabels(algorithm: Dict, mode = ALL) {
  const names: Record<string, string> = {
    pool: 'Pool decision',
    local: 'Local matching',
    cross: 'Cross-platform auction',
  }
  const points: string[] = mode === MIXED ? ['pool'] : (algorithm.decision_points ?? [])
  return points.map((p) => t(names[p] ?? p)).join(' · ')
}

export function familyLabel(method: Dict) {
  return t(method.family === 'deep_learning' ? 'Deep learning' : 'Heuristic')
}

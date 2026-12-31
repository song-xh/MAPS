import { active, methodKey, type Experiment, type Run } from './api'

export function experimentSummary(exp: Experiment) {
  const attempts = exp.runs
  const results = new Map<string, Run>()
  const successes = new Set<string>()
  let completed: Run | undefined
  for (const run of attempts) {
    const key = methodKey(run) + '#' + run.seed
    results.set(key, run)
    if (run.status === 'succeeded') {
      successes.add(key)
      completed = run
    }
  }
  const pending = attempts.find((r) => r.status === 'running') ?? attempts.find(active)
  const cells = [...results.values()]
  const failure = cells.find((r) => r.status === 'failed') ?? cells.find((r) => r.status === 'cancelled')
  const status = pending?.status ?? failure?.status ?? 'succeeded'
  const representative = pending ?? completed ?? failure ?? attempts.at(-1)!
  const spec = exp.spec
  const conditions = spec?.variants?.length
    ? 1 + spec.variants.length
    : (spec?.algorithms?.length ?? new Set(cells.map(methodKey)).size)
  const seeds = spec?.seeds?.length ?? new Set(cells.map((r) => r.seed)).size
  const total = conditions * seeds
  const tab = spec?.variants?.length ? 'contrasts' : total > 1 ? 'compare' : 'analysis'
  const resultAction =
    tab === 'contrasts' ? 'Compare variants' : tab === 'compare' ? 'Compare runs' : 'View analysis'
  const action = pending ? 'View progress' : !completed ? 'View details' : resultAction
  return {
    status,
    conditions,
    seeds,
    total,
    representative,
    completed,
    resultAction,
    action,
    tab,
    primaryTab: pending || !completed || exp.preset ? 'simulation' : tab,
    done: successes.size,
    repeats: attempts.filter((r) => r.repeat_of).length,
  }
}

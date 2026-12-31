import { ArrowRight, Plus, Trash2 } from 'lucide-react'
import { t } from './i18n'
import { ALL, MIXED, TARGET, paymentName, type Dict } from './api'
import { rules } from './ScenarioFields'
import { Button } from './ui'
import './variantBuilder.css'

type Value = string | number | boolean
export type Variant = { id: string; name: string; factor: string; value: Value }
type Choice = { value: Value; name: string }
type Factor = {
  title: string
  before: Value | undefined
  choices?: Choice[]
  type?: string
  minimum?: number
  maximum?: number
}
type Factors = Record<string, Factor>

function choices(items: Dict[]) {
  return items.filter((item) => item.available !== false).map((item) => ({ value: item.id, name: item.builtin ? t(item.name) : item.name }))
}

export function variantFactors(
  spec: Dict,
  selected: Dict[],
  methods: Dict[],
  checkpoints: Dict[],
  matchers: Dict[],
  mechanisms: Dict[],
) {
  const { profile, scenario, parameters } = spec
  const mixed = profile.mode === MIXED
  const learner = selected.find((m) => m.needs_model)
  const factors: Factors = {}
  if (mixed) {
    const policies = choices(methods.filter((m) => !m.needs_model))
    for (const [platform, policy] of Object.entries<string>(profile.platform_policies)) {
      if (policy !== learner?.id)
        factors['platform_policies.' + platform] = {
          title: t('{{platform}} policy', { platform }),
          before: policy,
          choices: policies,
        }
    }
  }
  for (const method of selected) {
    const params = mixed ? parameters.mixed?.[method.id] : parameters[method.id]
    for (const [key, field] of Object.entries<Dict>(method.schema?.properties ?? {})) {
      if (field.modes && !field.modes.includes(profile.mode)) continue
      if (field.type === 'object' || field.type === 'array') continue
      const component =
        profile.mode === ALL &&
        ((method.id === 'greedy' && key === 'cross_mechanism') ||
          (method.id === 'ppo' && key === 'local_matcher'))
      const path = component ? key : mixed ? 'params.' + method.id + '.' + key : 'params.' + key
      const values = field.enum ?? (field.type === 'boolean' ? [true, false] : undefined)
      factors[path] = {
        ...field,
        title:
          path === 'params.max_detour_km'
            ? t('Maximum detour (km)')
            : (mixed ? method.name + ' · ' : '') + t(field.title ?? key.replaceAll('_', ' ')),
        before: params?.[key] ?? field.default,
        choices: values?.map((value: Value) => ({
          value,
          name: key === 'cross_mechanism' ? paymentName(String(value)) : t(String(value)),
        })),
      }
    }
  }
  if (mixed) {
    factors.local_matcher = {
      title: t('Local matcher'),
      before: profile.local_matcher,
      choices: choices(matchers.filter((m) => learner?.id !== 'ppo' || m.supports_ppo)),
    }
    factors.cross_mechanism = {
      title: t('Cooperation mechanism'),
      before: profile.cross_mechanism,
      choices: choices(mechanisms),
    }
  }
  if (learner) {
    factors.model = {
      title: t('Frozen checkpoint'),
      before: spec.models[mixed ? 'mixed' : learner.id],
      choices: checkpoints.map((m) => ({ value: m.id, name: m.name + ' · v' + m.version })),
    }
  }
  for (const key of [
    'vehicles_per_platform',
    'speed_kmh',
    'vehicle_capacity',
    'sharing_rate',
    'deadline_s',
  ]) {
    const [title, minimum, maximum, decimal] = rules[key]
    factors[key] = { title: t(title), before: scenario[key], minimum, maximum, type: decimal ? 'number' : 'integer' }
  }
  if (profile.mode !== TARGET) {
    factors.reposition = {
      title: t('Idle courier repositioning'),
      before: false,
      choices: [
        { value: false, name: t('Off') },
        { value: true, name: t('Recent demand') },
      ],
    }
  }
  return factors
}

function controls(key: string) {
  switch (key) {
    case 'vehicles_per_platform':
    case 'vehicle_capacity':
    case 'speed_kmh':
      return t('Supply experiment · Initial fleet changes. Demand and seeds stay fixed.')
    case 'sharing_rate':
    case 'cross_mechanism':
      return t('Mechanism experiment · Separate groups with the same orders and initial fleet.')
    case 'deadline_s':
      return t('Deadline experiment · Same demand and initial fleet. The simulation end time changes.')
    case 'reposition':
      return t('Repositioning experiment · Same demand and initial fleet. Idle couriers follow recent demand.')
    default:
      return t('Policy comparison · Same prepared scenario and initial fleet.')
  }
}

function display(key: string, field: Factor, value?: Value) {
  if (key === 'params.max_detour_km' && value === 0) return t('Unlimited')
  return field.choices?.find((c) => c.value === value)?.name ?? String(value ?? t('Unset'))
}

export function variantIssues(rows: Variant[], factors: Factors) {
  return rows.map((row, index) => {
    const field = factors[row.factor]
    const name = row.name.trim().toLowerCase()
    if (
      !name ||
      name === 'baseline' ||
      rows.slice(0, index).some((r) => r.name.trim().toLowerCase() === name)
    )
      return { name: t('Give each variant a unique name.') }
    if (!field) return { factor: t('Choose a factor available for this baseline.') }
    if (field.before === undefined)
      return { factor: t('Set the baseline {{field}} below.', { field: field.title.toLowerCase() }) }
    const v = row.value
    if (row.factor === 'model' && field.choices!.length < 2)
      return { value: t('Register a second compatible checkpoint in Algorithm Hub.') }
    if (v === '' || (field.choices && !field.choices.some((c) => c.value === v)))
      return { value: field.choices ? t('Choose an available value.') : t('Enter a new value.') }
    if (field.before === v) return { value: t('Choose a value different from the baseline.') }
    if (rows.slice(0, index).some((r) => r.factor === row.factor && r.value === v))
      return { value: t('This change is already in the experiment.') }
    if (field.type === 'integer' && !Number.isInteger(v)) return { value: t('Use a whole number.') }
    if (row.factor === 'speed_kmh' && v === 0) return { value: t('Speed must be greater than zero.') }
    if (typeof v === 'number') {
      if (field.minimum !== undefined && v < field.minimum)
        return { value: t('Minimum is {{n}}.', { n: field.minimum }) }
      if (field.maximum !== undefined && v > field.maximum)
        return { value: t('Maximum is {{n}}.', { n: field.maximum }) }
    }
    return {}
  })
}

export function VariantBuilder({
  rows,
  factors,
  issues,
  baseline,
  change,
}: {
  rows: Variant[]
  factors: Factors
  issues: ReturnType<typeof variantIssues>
  baseline: string
  change: (rows: Variant[]) => void
}) {
  function initial(factor: string) {
    const field = factors[factor]
    const choice = field.choices?.find(
      (c) => c.value !== field.before && !rows.some((r) => r.factor === factor && r.value === c.value),
    )
    return { factor, value: choice?.value ?? '' }
  }
  function add() {
    let n = rows.length + 1
    while (rows.some((r) => r.id === 'v' + n || r.name === t('Variant {{n}}', { n }))) n++
    const last = rows.at(-1)?.factor
    const keys = Object.keys(factors)
    const key = last && factors[last] ? last : (keys.find((k) => k.startsWith('params.')) ?? keys[0])
    change([...rows, { id: 'v' + n, name: t('Variant {{n}}', { n }), ...initial(key) }])
  }
  return (
    <section className="variant-editor">
      <div className="between">
        <div>
          <h3>{t('Controlled variants')}</h3>
          <small>
            {baseline
              ? t('Vary one setting per row. Every row uses the same {{baseline}} baseline.', { baseline })
              : t('Select one algorithm to vary its settings.')}
          </small>
        </div>
        <Button size="sm" variant="outline" disabled={!baseline} onClick={add}>
          <Plus /> {t('Add variant')}
        </Button>
      </div>
      {rows.map((row, index) => {
        const field = factors[row.factor]
        const issue = issues[index]
        const number = index + 1
        const error = issue.name || issue.factor || issue.value
        const options = field?.choices
        const edit = (values: Partial<Variant>) =>
          change(rows.map((r) => (r === row ? { ...row, ...values } : r)))
        const numeric = field?.type === 'number' || field?.type === 'integer'
        const input = { 'aria-label': t('New value') + ' ' + number, 'aria-invalid': !!issue.value }
        return (
          <div key={row.id} className="variant-row">
            <label>
              {t('Variant name')}
              <input
                aria-label={t('Variant name') + ' ' + number}
                aria-invalid={!!issue.name}
                value={row.name}
                onChange={(e) => edit({ name: e.target.value })}
              />
            </label>
            <label>
              {t('Factor')}
              <select
                aria-label={t('Factor') + ' ' + number}
                aria-invalid={!!issue.factor}
                title={field?.title}
                value={row.factor}
                onChange={(e) => edit(initial(e.target.value))}
              >
                {!field && <option value={row.factor}>{row.factor} · {t('unavailable')}</option>}
                {Object.entries(factors).map(([key, item]) => (
                  <option key={key} value={key}>
                    {item.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('New value')}
              {options ? (
                <select
                  {...input}
                  value={options.some((c) => c.value === row.value) ? String(row.value) : ''}
                  onChange={(e) => edit({ value: options[e.target.selectedIndex - 1].value })}
                >
                  <option value="" disabled>
                    {t('Choose value')}
                  </option>
                  {options.map((c) => (
                    <option key={String(c.value)} value={String(c.value)} disabled={c.value === field.before}>
                      {c.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  {...input}
                  type={numeric ? 'number' : 'text'}
                  disabled={!field}
                  min={field?.minimum}
                  max={field?.maximum}
                  step={field?.type === 'integer' ? 1 : 'any'}
                  value={String(row.value)}
                  onChange={(e) =>
                    edit({ value: numeric && e.target.value ? e.target.valueAsNumber : e.target.value })
                  }
                />
              )}
            </label>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('Remove variant') + ' ' + number}
              onClick={() => change(rows.filter((r) => r !== row))}
            >
              <Trash2 />
            </Button>
            <small className="variant-note">
              {field && (
                <b>
                  {t('Baseline')} · {display(row.factor, field, field.before)}
                  {!error && ' → ' + display(row.factor, field, row.value)}
                </b>
              )}
              {error ? <span className="field-error">{error}</span> : controls(row.factor)}
            </small>
          </div>
        )
      })}
    </section>
  )
}

export function VariantReview({ run, factors }: { run: Dict; factors: Factors }) {
  const field = factors[run.factor]
  if (!field) return null
  return (
    <>
      <span className="variant-change">
        {field.title} · {display(run.factor, field, run.before)} <ArrowRight size={13} />{' '}
        {display(run.factor, field, run.after)}
      </span>
      <small>{controls(run.factor)}</small>
    </>
  )
}

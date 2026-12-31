import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Blocks, Check, Cpu, Play, Plus, X } from 'lucide-react'
import { ALL, MIXED, api, label, modes, post, type Dict } from './api'
import { base, useAssets } from './Builder'
import type { Create } from './Experiments'
import { Button, ErrorNotice, Loading } from './ui'
import { t } from './i18n'
import { decisionLabels, familyLabel } from './capabilities'
import { Training } from './Training'
import './data.css'
import './training.css'

function algorithmSpec(m: Dict, model?: Dict) {
  const mode = model?.mode ?? (m.modes.includes(ALL) ? ALL : m.modes[0])
  const mixed = mode === MIXED
  const p = model?.platform_ids[0] ?? 'P1'
  const platforms = model && !mixed ? model.platform_ids.length : Math.max(2, Number(p.slice(1)))
  return {
    ...base,
    name: m.name + ' evaluation',
    scenario: { ...base.scenario, platforms },
    profile: {
      ...base.profile,
      mode,
      learner_platform: p,
      platform_policies: mixed
        ? Object.fromEntries(
            Array.from({ length: platforms }, (_, i) => [
              'P' + (i + 1),
              'P' + (i + 1) === p ? m.id : 'localsum',
            ]),
          )
        : {},
    },
    algorithms: [mixed ? 'mixed' : m.id],
    models: model ? { [mixed ? 'mixed' : m.id]: model.id } : {},
  }
}
export function Hub({ create, section, target }: { create: Create; section?: string; target?: string }) {
  const [form, setForm] = useState<Dict | null>(null)
  const [filters, filter] = useState<Dict>({})
  const tab = section === 'train' ? 'training' : section || 'algorithms'
  const setTab = (value: string) => {
    location.hash = 'algorithms/' + value
  }
  const alg = useAssets('algorithms'),
    models = useAssets('models'),
    mech = useAssets('mechanisms'),
    mat = useAssets('matchers')
  const qc = useQueryClient()
  useEffect(() => {
    if (tab === 'models') void qc.invalidateQueries({ queryKey: ['models'] })
  }, [tab, qc])
  const evaluate = useMutation({
    mutationFn: async (trainingId: string) => (await api('/api/training/' + trainingId)).draft,
    onSuccess: (draft) => create(draft),
  })
  const save = useMutation({
    mutationFn: () => post('/api/' + form?.kind, { ...form, kind: undefined }),
    onSuccess: async () => {
      await Promise.all(
        ['algorithms', 'models', 'matchers', 'mechanisms'].map((k) =>
          qc.invalidateQueries({ queryKey: [k] }),
        ),
      )
      setTab(form?.kind === 'models' ? 'models' : 'algorithms')
      setForm(null)
    },
  })
  const check = useMutation({ mutationFn: (spec: Dict) => post('/api/algorithms/dry-run', spec) })
  const register = (kind: string) => {
    save.reset()
    setForm({ kind, path: '', name: '', ...(kind === 'models' && { algorithm: 'ppo' }) })
  }
  const tabs = ['Algorithms', 'Training', 'Models', 'Components']
  const visible = alg.data?.filter(
    (m) =>
      (!filters.family || m.family === filters.family) &&
      (!filters.origin || (m.builtin ? 'builtin' : 'plugin') === filters.origin) &&
      (!filters.train || (m.trainable ? 'yes' : 'no') === filters.train) &&
      (!filters.point || m.decision_points?.includes(filters.point)) &&
      (!filters.mode || m.modes.includes(filters.mode)),
  )
  const availableModels = models.data?.filter((m) => !target || m.algorithm === decodeURIComponent(target))
  const filterOptions: Record<string, Record<string, string>> = {
    family: { '': 'All families', heuristic: 'Heuristic', deep_learning: 'Deep learning' },
    origin: { '': 'All sources', builtin: 'Built-in', plugin: 'Local plugin' },
    point: {
      '': 'All decision points',
      pool: 'Pool decision',
      local: 'Local matching',
      cross: 'Cross-platform auction',
    },
    train: { '': 'Training support', yes: 'Trainable', no: 'No training' },
    mode: { '': 'All scopes', ...modes },
  }
  function actions(m: Dict, model?: Dict) {
    const spec = algorithmSpec(m, model)
    return (
      <div className="row">
        <Button size="sm" disabled={check.isPending} variant="outline" onClick={() => check.mutate(spec)}>
          <Play />
          {t('Dry run')}{' '}
        </Button>
        <Button
          size="sm"
          disabled={evaluate.isPending}
          onClick={() => (model?.training_id ? evaluate.mutate(model.training_id) : create(spec))}
        >
          {t('Use in experiment')} <ArrowRight />
        </Button>
      </div>
    )
  }
  return (
    <>
      <div className="page-head between">
        <div>
          <h1>{t('Algorithm Hub')}</h1>
          <p>
            {t(
              tab === 'training'
                ? 'Train a policy, inspect episodes and evaluate the frozen model on held-out orders.'
                : 'Inspect capabilities and verify trusted local code on a small synthetic workload.',
            )}
          </p>
        </div>
        <div className="row">
          <Button variant="outline" onClick={() => register('models')}>
            <Cpu />
            {t('Register model')}{' '}
          </Button>
          <Button onClick={() => register('plugins')}>
            <Plus />
            {t('Register plugin')}{' '}
          </Button>
        </div>
      </div>
      <div className="tabs">
        {tabs.map((title) => (
          <button
            key={title}
            aria-pressed={tab === title.toLowerCase()}
            onClick={() => setTab(title.toLowerCase())}
          >
            {t(title)}
          </button>
        ))}
      </div>
      <ErrorNotice
        error={evaluate.error || check.error || alg.error || models.error || mech.error || mat.error}
      />
      {check.isPending && <Loading text={t('Testing in a local worker…')} />}
      {check.data?.results.map((r: Dict) => (
        <div key={r.algorithm} className="valid">
          <Check />
          {label(r.algorithm)} {t('passed ·')} {r.batches} {t('frames ·')} {r.assigned_pickups}/
          {r.total_pickups} {t('assigned · OP')} {r.operating_profit.toFixed(2)}
        </div>
      ))}
      {tab === 'algorithms' && (
        <div className="hub-filters">
          {Object.entries(filterOptions).map(([key, options]) => (
            <select
              key={key}
              value={filters[key] ?? ''}
              aria-label={t(options[''])}
              onChange={(e) => filter({ ...filters, [key]: e.target.value })}
            >
              {Object.entries(options).map(([id, name]) => (
                <option key={id} value={id}>
                  {t(name)}
                </option>
              ))}
            </select>
          ))}
          {visible?.length === 0 && (
            <button className="text-link" onClick={() => filter({})}>
              {t('Clear filters')}
            </button>
          )}
        </div>
      )}
      {tab === 'models' && target && (
        <p>
          <a href="#algorithms/models">{t('All models')}</a> / {decodeURIComponent(target)}
        </p>
      )}
      {tab === 'training' ? (
        <Training
          create={create}
          route={section === 'train' ? 'form' : 'jobs'}
          target={target && decodeURIComponent(target)}
        />
      ) : (
        <div className="hub-grid">
          {tab === 'algorithms' ? (
            visible?.map((m) => (
              <article key={m.id} className="panel hub-card">
                <div className="row">
                  <span className="asset-icon">
                    <Blocks />
                  </span>
                  <h3>{m.name}</h3>
                  <span className="tag">
                    {familyLabel(m)} · v{m.version}
                  </span>
                </div>
                <small>
                  {t(m.builtin ? 'Built-in' : 'Local plugin')} · {decisionLabels(m)}
                </small>
                <p>{t(m.description)}</p>
                <div className="row wrap">
                  {m.modes.map((mode: string) => (
                    <span key={mode} className="tag">
                      {t(modes[mode])}
                    </span>
                  ))}
                  {m.future_orders && <span className="tag warn">{t('Future orders')}</span>}
                </div>
                <details>
                  <summary>{t('Decision evidence & parameters')}</summary>
                  <p>{t(m.evidence)}</p>
                  {m.modes.includes(MIXED) && (
                    <small>{t('Mixed policies share the matcher and cooperation mechanism.')}</small>
                  )}
                  {Object.entries<Dict>(m.schema?.properties ?? {}).map(([k, v]) => (
                    <small key={k}>
                      {t(v.title ?? k)} · {String(v.default ?? v.type)}
                    </small>
                  ))}
                </details>
                {m.needs_model ? (
                  <div className="row wrap">
                    {m.trainable && (
                      <Button size="sm" onClick={() => setTab('train/' + encodeURIComponent(m.id))}>
                        <Play />
                        {t('Train')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setTab('models/' + encodeURIComponent(m.id))}
                    >
                      {t('Choose checkpoint')}
                      <ArrowRight />
                    </Button>
                  </div>
                ) : (
                  actions(m)
                )}
              </article>
            ))
          ) : tab === 'models' ? (
            availableModels?.length ? (
              availableModels.map((m) => {
                const algorithm = alg.data?.find(
                  (a) =>
                    a.id === m.algorithm &&
                    (a.plugin_id ?? null) === (m.plugin_id ?? null) &&
                    String(a.version) === String(m.algorithm_version),
                )
                return (
                  <article className="panel hub-card" key={m.id}>
                    <div className="row">
                      <Cpu />
                      <h3>{m.name}</h3>
                      <span className="tag">v{m.version}</span>
                    </div>
                    <p>
                      {algorithm?.name ?? m.algorithm} · {m.framework} · {t(modes[m.mode])} ·{' '}
                      {m.platform_ids.join(', ')}
                    </p>
                    <small>{m.source}</small>
                    {m.training_id && (
                      <a href={'#algorithms/training/' + m.training_id}>
                        {t('Training history')} · {m.episodes} {t('episodes')} →
                      </a>
                    )}
                    {m.available && algorithm ? (
                      actions(algorithm, m)
                    ) : (
                      <span className="tag warn">
                        {t(m.available ? 'Algorithm version unavailable' : 'Missing checkpoint')}
                      </span>
                    )}
                  </article>
                )
              })
            ) : (
              <div className="panel empty">{t('Register a compatible checkpoint or train a model.')}</div>
            )
          ) : (
            [
              ['Local matchers', mat.data],
              ['Cooperation mechanisms', mech.data],
            ].map(([k, v]: any) => (
              <section className="panel hub-card" key={k}>
                <h3>{t(k)}</h3>
                {v?.map((m: Dict) => (
                  <div className="between" key={m.id}>
                    <b>{m.name}</b>
                    <code>{m.id}</code>
                  </div>
                ))}
              </section>
            ))
          )}
        </div>
      )}
      {form && (
        <div className="scrim">
          <section className="panel form-panel dialog" role="dialog">
            <div className="between">
              <h2>{t(form.kind === 'plugins' ? 'Register plugin' : 'Register model')}</h2>
              <Button size="icon" variant="ghost" onClick={() => setForm(null)}>
                <X />
              </Button>
            </div>
            <p>
              {form.kind === 'plugins'
                ? t(
                    'Choose a trusted .py file or a plugin directory with plugin.py or __init__.py defining register(runner).',
                  )
                : t('Load a local checkpoint for frozen inference.')}
            </p>
            <label>
              {t('Local path')}{' '}
              <input
                value={form.path}
                onChange={(e) => setForm({ ...form, path: e.target.value })}
                placeholder={
                  form.kind === 'plugins' ? 'examples/threshold_policy.py' : 'D:/models/episode.pt'
                }
              />
            </label>
            <label>
              {t('Name (optional)')}{' '}
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            {form.kind === 'models' && (
              <>
                <label>
                  {t('Algorithm')}
                  <select
                    value={form.algorithm}
                    onChange={(e) => setForm({ ...form, algorithm: e.target.value })}
                  >
                    {alg.data
                      ?.filter((a) => a.needs_model)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  {t('Training dataset')}{' '}
                  <input onChange={(e) => setForm({ ...form, dataset: e.target.value })} />
                </label>
                <label>
                  {t('Training seed')}{' '}
                  <input
                    type="number"
                    min="0"
                    onChange={(e) =>
                      setForm({ ...form, training_seed: e.target.value ? Number(e.target.value) : undefined })
                    }
                  />
                </label>
              </>
            )}
            <ErrorNotice error={save.error} />
            <Button disabled={!form.path || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? t('Checking compatibility…') : t('Verify & register')}
            </Button>
          </section>
        </div>
      )}
    </>
  )
}

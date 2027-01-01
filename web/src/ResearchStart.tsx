import { useRef, useState } from 'react'
import { ArrowUpRight, ChartNoAxesColumn, GitCompareArrows, NotebookTabs, Split, X } from 'lucide-react'
import { base } from './Builder'
import { t } from './i18n'
import { Button } from './ui'
import { runLink } from './study'
import { methodKey, type Dict, type Experiment, type Run } from './api'
import './investigation.css'

const questions = [
  {
    id: 'first',
    title: 'Find a decision divergence',
    icon: Split,
    text: 'Where do the methods first choose different pool actions for the same pickup?',
    metric: 'First pool divergence',
  },
  {
    id: 'amount',
    title: 'Explain a profit gap',
    icon: ChartNoAxesColumn,
    text: 'Which orders and platforms account for the operating profit difference?',
    metric: 'Operating profit',
  },
  {
    id: 'agreement',
    title: 'Test an alternative decision',
    icon: GitCompareArrows,
    text: 'Do the methods still disagree when they see the same fleet and pending orders?',
    metric: 'Pool action and one-batch profit',
  },
]

function comparisonRun(experiment: Experiment) {
  if (experiment.spec.variants?.length) return
  const bySeed = new Map<number, Map<string, Run>>()
  for (const run of experiment.runs) {
    if (run.status !== 'succeeded') continue
    const methods = bySeed.get(run.seed) ?? new Map<string, Run>()
    methods.set(methodKey(run), run)
    bySeed.set(run.seed, methods)
  }
  for (const methods of bySeed.values()) {
    if (methods.size > 1) return methods.values().next().value
  }
}

export function ResearchStart({ history, create }: { history: Experiment[]; create: (spec: Dict) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [source, setSource] = useState('')
  const choices = history.flatMap((experiment) => {
    const run = comparisonRun(experiment)
    return run ? [{ experiment, run }] : []
  })
  const current = choices.find(({ experiment }) => experiment.id === source)
  function open(question: (typeof questions)[number]) {
    dialog.current?.close()
    if (current) {
      location.hash = runLink(current.run.id, 'profit', new URLSearchParams({ find: question.id }))
      return
    }
    create({
      ...base,
      name: t(question.title),
      algorithms: ['greedy', 'mra'],
      parameters: { greedy: { cross_mechanism: 'pool-random' } },
      question: {
        text: t(question.text),
        metric: t(question.metric),
        factor: t('Dispatch method'),
        scope: t('All sampled pickups'),
        controls: t('Same sampled orders, initial fleet and seed'),
      },
    })
  }
  return (
    <>
      <Button onClick={() => dialog.current?.showModal()}>
        <NotebookTabs />
        {t('Investigate a question')}
      </Button>
      <dialog ref={dialog} className="question-start" aria-label={t('Investigate a question')}>
        <div className="between">
          <h2>{t('Investigate a question')}</h2>
          <Button variant="ghost" size="icon" aria-label={t('Close')} onClick={() => dialog.current?.close()}>
            <X />
          </Button>
        </div>
        <label>
          {t('Workload')}
          <select value={current?.experiment.id ?? ''} onChange={(e) => setSource(e.target.value)}>
            <option value="">{t('New editable example · Synthetic · Greedy + MRA')}</option>
            {choices.map(({ experiment: e, run }) => (
              <option key={e.id} value={e.id}>
                {e.name} · {t('Seed')} {run.seed} · {e.id.slice(0, 6)}
              </option>
            ))}
          </select>
        </label>
        <p>
          {current
            ? t('Explore recorded decisions without starting another run.')
            : t(
                'Four platforms, 40 pickups and a shared fixed-payment mechanism. Edit any setting before running.',
              )}
        </p>
        {questions.map((q) => (
          <button className="question-option" key={q.id} onClick={() => open(q)}>
            <q.icon size={20} />
            <span>
              <strong>{t(q.title)}</strong>
              <small>{t(q.text)}</small>
            </span>
            <ArrowUpRight size={16} />
          </button>
        ))}
      </dialog>
    </>
  )
}

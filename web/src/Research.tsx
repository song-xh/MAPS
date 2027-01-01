import { useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from './i18n'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, BookMarked, BookmarkPlus, Download, FlaskConical, Link2, Pencil, X } from 'lucide-react'
import { api, methodLabel, post, shortDate, type Dict, type Experiment, type Run } from './api'
import { Button, ErrorNotice, Loading } from './ui'
import type { HistoryPosition } from './ProbeHistory'
import { currentWindow, locationParams, positionReplay, probeQuery, runLink, runRoute, stored, viewQuery } from './study'
import './research.css'

export const defaultQuestion = {
  text: 'Where do pool actions diverge, and which parcels and platforms account for the profit gap?',
  metric: 'Operating profit',
  factor: 'Dispatch method',
  controls: 'Same sampled orders, initial fleet and seed',
  scope: 'All sampled pickups',
}
function defaultLabel(key: string, value: string) {
  return value === defaultQuestion[key as keyof typeof defaultQuestion] ? t(value) : value
}

function tabLabel(key: string) {
  const labels: Record<string, string> = {
    simulation: 'Simulation', analysis: 'Analysis', compare: 'Compare',
    contrasts: 'Variants', profit: 'Profit', probe: 'Probe',
  }
  return labels[key] ? t(labels[key]) : key
}

export function QuestionFields({ question, update }: { question: Dict; update: (v: Dict) => void }) {
  return (
    <div className="question-fields">
      <label>
        {t('Research question')}
        <textarea
          required
          rows={2}
          value={defaultLabel('text', question.text)}
          onChange={(e) => update({ ...question, text: e.target.value })}
        />
      </label>
      <div>
        {Object.entries({
          factor: 'Comparison factor',
          metric: 'Primary metric',
          scope: 'Observation scope',
          controls: 'Controls',
        }).map(([key, title]) => (
          <label key={key}>
            {t(title)}
            <input value={defaultLabel(key, question[key])} onChange={(e) => update({ ...question, [key]: e.target.value })} />
          </label>
        ))}
      </div>
    </div>
  )
}

export function QuestionPicker({ question, update }: { question?: Dict; update: (v: Dict | null) => void }) {
  return (
    <section className="question-picker">
      <div className="tabs">
        <button aria-pressed={!question} onClick={() => update(null)}>
          <FlaskConical />
          {t('Free experiment')}
        </button>
        <button
          aria-pressed={!!question}
          onClick={() => {
            if (!question) update(defaultQuestion)
          }}
        >
          <BookMarked />
          {t('Investigate a question')}
        </button>
      </div>
      {question && <QuestionFields question={question} update={update} />}
    </section>
  )
}

export function CopyLink({ route }: { route: string }) {
  const href = location.href.split('#')[0] + '#' + route
  const [copied, setCopied] = useState('')
  const [manual, setManual] = useState('')
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(''), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])
  async function copy() {
    try {
      await navigator.clipboard.writeText(href)
      setCopied(href)
    } catch {
      setManual(href)
    }
  }
  return manual === href ? (
    <input
      readOnly
      autoFocus
      aria-label={t('Select and copy the view link')}
      value={href}
      onFocus={(e) => e.target.select()}
      onBlur={() => setManual('')}
    />
  ) : (
    <Button variant="outline" size="sm" onClick={copy}>
      <Link2 /> {copied === href ? t('Link copied') : t('Copy view link')}
    </Button>
  )
}

export function focusedProbe(focus: Dict, seed: number, view?: Dict): Dict | undefined {
  const probe = focus.probe?.seed === seed ? focus.probe : view?.seed === seed ? view.probe : undefined
  if (probe && probe.parcel_id === focus.parcel && probe.batch === focus.batch) return probe
}

function pairQuery(probe: Dict, query: URLSearchParams) {
  const [first, second] = probe.references
  return probeQuery(query, { probe: first.probe_id, peer: second.probe_id, batch: probe.batch,
    platform: probe.platform, parcel: probe.parcel_id })
}

export function pairRoute(probe: Dict, query: URLSearchParams) {
  return runLink(probe.references[0].run_id, 'probe', pairQuery(probe, query))
}

export function findingRoute(view: Dict) {
  const query = new URLSearchParams({ view: view.id })
  if (view.probe && view.tab === 'probe') pairQuery(view.probe, query)
  return runRoute(view.run_id, view.tab, query)
}

function MissingProbes({ view }: { view: Dict }) {
  if (!view.missing_probes?.length) return null
  return <p className="notice">{t('Missing probes')} · {view.missing_probes.join(', ')}</p>
}

type Props = { exp: Experiment; run: Run; tab: string; view?: Dict; probePosition?: HistoryPosition }
function EvidenceDialog({ exp, run, tab, view, probePosition, close }: Props & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const savedQuestion = view ? view.question : exp.spec?.question
  const [editing, setEditing] = useState(false)
  const [question, setQuestion] = useState<Dict>(savedQuestion || defaultQuestion)
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const client = useQueryClient()
  const path = '/api/experiments/' + exp.id
  const mapKey = 'map/' + exp.id + '/' + run.seed
  const selection = tab === 'probe' ? probePosition?.probe : undefined
  const profit = stored('profit/' + exp.id)
  const replay = stored('replay/' + run.id)
  const focus = tab === 'simulation'
    ? { parcel: replay.selection?.id, batch: replay.physical_batch }
    : tab === 'profit' ? profit.focus ?? {} : {}
  const citation = focusedProbe(focus, run.seed, view)
  const probe: Dict | undefined = tab === 'probe'
    ? selection?.references[0].probe_id === locationParams().get('probe') ? selection : undefined
    : citation === view?.probe && view?.missing_probes.length ? undefined : citation
  const views = useQuery({
    queryKey: ['research-views', exp.id],
    queryFn: () => api<Dict[]>(path + '/views'),
    staleTime: 0,
  })
  const change = useMutation({
    mutationFn: () =>
      api(path + '/question', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(question),
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['experiments'] })
      setEditing(false)
    },
  })
  const save = useMutation({
    mutationFn: () =>
      post<Dict>(path + '/views', {
        title: title.trim(),
        notes: notes.trim(),
        tab,
        run_id: run.id,
        probe,
        view: view?.id,
        pins: JSON.parse(viewQuery().get('pins') || '{}'),
        replay: { ...stored('replay/' + run.id), follow: false },
        map_state: Object.fromEntries(
          ['', '/layers', '/matrix'].map((suffix) => [
            suffix,
            JSON.parse(sessionStorage.getItem(mapKey + suffix) || 'null'),
          ]),
        ),
        profit: { ...profit, focus: profit.focus && { ...profit.focus, probe: undefined } },
        scope: { filters: currentWindow(exp.id) },
      }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['research-views', exp.id] })
      setTitle('')
      setNotes('')
    },
  })
  useEffect(() => {
    const dlg = ref.current!
    dlg.showModal()
    return () => dlg.close()
  }, [])
  return (
    <dialog className="research-dialog" ref={ref} onCancel={close} aria-label={t('Research notebook')}>
      <div className="between">
        <h2>{t('Research notebook')}</h2>
        <Button variant="ghost" size="icon" title={t('Close notebook')} onClick={close}>
          <X />
        </Button>
      </div>
      <div className="research-question">
        {editing ? (
          <>
            <QuestionFields question={question} update={setQuestion} />
            <div className="row">
              <Button disabled={!question.text.trim() || change.isPending} onClick={() => change.mutate()}>
                {t('Save question')}
              </Button>
              <Button variant="ghost" onClick={() => setEditing(false)}>
                {t('Cancel')}
              </Button>
            </div>
            <ErrorNotice error={change.error} />
          </>
        ) : (
          <>
            <div className="between">
              <strong>{savedQuestion ? defaultLabel('text', savedQuestion.text) : t('Free experiment')}</strong>
              {!exp.preset && !view && (
                <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                  <Pencil />
                  {t(savedQuestion ? 'Edit question' : 'Add question')}
                </Button>
              )}
            </div>
            {savedQuestion && (
              <p>
                {['factor', 'metric', 'scope', 'controls']
                  .map((key) => defaultLabel(key, savedQuestion[key]))
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
            {view && (
              <p>
                {t('Saved finding')} · {view.title}
                <br />
                {view.notes}
              </p>
            )}
          </>
        )}
      </div>
      {!editing && (tab !== 'probe' || probe) && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save.mutate()
          }}
        >
          <h3>{t('Save current evidence')}</h3>
          <p>
            {methodLabel(run)} · {t('Seed')} {run.seed} ·{' '}
            {t(exp.runs.some((r) => ['queued', 'running'].includes(r.status))
              ? 'Provisional · active runs may publish more frames'
              : 'Fixed run references')}{' '}
            · {tabLabel(tab)}
            {probe && (
              <>
                <br />
                {t('Batch')} {probe.batch ?? probePosition?.batch} · {probe.platform ?? probePosition?.platform} · {probe.parcel_id} ·{' '}
                {probe.references.map((r: Dict) => '#' + r.probe_id.slice(0, 8)).join(' → ')}
              </>
            )}
          </p>
          <label>
            {t('Finding title')}
            <input
              required
              placeholder={t('e.g. First shared-pool disagreement')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label>
            {t('Interpretation')}
            <textarea
              rows={2}
              value={notes}
              placeholder={t('What did the evidence show?')}
              onChange={(e) => setNotes(e.target.value)}
            />
          </label>
          <div className="row">
            <Button disabled={save.isPending || !title.trim()}>
              <BookmarkPlus />
              {t('Save evidence')}
            </Button>
            {save.isSuccess && <small role="status">{t('Saved to this experiment')}</small>}
          </div>
          <ErrorNotice error={save.error} />
        </form>
      )}
      <h3>{t('Saved findings')}</h3>
      <ErrorNotice error={views.error} />
      {!views.data?.length && <p>{t('No saved findings yet.')}</p>}
      {views.data?.map((v) => {
        const unavailable = v.missing_runs.includes(v.run_id)
        const current = exp.runs.find((r) => r.id === v.run_id)
        const link = findingRoute(v)
        return (
          <div className="finding" key={v.id}>
            <div>
              <b>{v.title}</b>
              <p>
                {shortDate(v.created_at)} · {tabLabel(v.tab)}{current && ' · ' + t('Seed') + ' ' + current.seed} ·{' '}
                {t(v.run_ids.length === 1 ? '{{n}} run' : '{{n}} runs', { n: v.run_ids.length })}
              </p>
              {v.notes && <p>{v.notes}</p>}
              {v.probe && (
                <p>
                  {t('Batch')} {v.probe.batch} · {v.probe.platform} · {v.probe.parcel_id} ·{' '}
                  {v.probe.references.map((r: Dict) => '#' + r.probe_id.slice(0, 8)).join(' → ')}
                </p>
              )}
              <MissingProbes view={v} />
              {v.missing_runs.length > 0 && (
                <p>
                  {t('Missing runs')} · {v.missing_runs.map((id: string) => id.slice(0, 8)).join(', ')}.{' '}
                  <a href="#trash">{t('Check recycle bin')}</a>
                </p>
              )}
            </div>
            <div className="row wrap">
              <Button
                size="sm"
                variant="outline"
                disabled={unavailable}
                onClick={() => {
                  if (view?.id === v.id) {
                    history.replaceState(history.state, '', '#' + link)
                    location.reload()
                  } else location.hash = link
                  close()
                }}
              >
                {t(v.probe ? 'View records' : 'Reopen')}
                <ArrowUpRight />
              </Button>
              <CopyLink route={link} />
              {current?.status === 'succeeded' && (
                <Button size="sm" variant="outline" asChild>
                  <a href={'/api/views/' + v.id + '/package.zip'} download>
                    <Download /> {t('Evidence ZIP')}
                  </a>
                </Button>
              )}
            </div>
          </div>
        )
      })}
    </dialog>
  )
}

export function ResearchBar(props: Props) {
  const [open, setOpen] = useState(false)
  const { exp, view, run, tab } = props
  const text = defaultLabel('text', (view ? view.question : exp.spec?.question)?.text)
  return (
    <>
      <div className="research-strip">
        <button onClick={() => setOpen(true)} title={text || t('Research notebook')}>
          <BookMarked size={16} />
          <span>{view ? t('Saved') + ' · ' + view.title : text || t('Research notebook')}</span>
          <b>{t(view ? 'View evidence' : 'Question & findings')}</b>
        </button>
        {view && <a href={'#' + runLink(run.id, tab, new URLSearchParams())}>{t('Latest attempts')}</a>}
      </div>
      {view?.missing_runs?.length > 0 && (
        <p className="notice">
          {t('Some cited runs are unavailable.')} <a href="#trash">{t('Check recycle bin')}</a>
        </p>
      )}
      {view?.legacy_scope && <p className="notice">{t('Earlier finding · original comparison rules')}</p>}
      {view && <MissingProbes view={view} />}
      {open && <EvidenceDialog {...props} close={() => setOpen(false)} />}
    </>
  )
}

export function SavedEvidence({ id, children }: { id: string; children: (v: Dict) => ReactNode }) {
  const query = useQuery({
    queryKey: ['evidence', id],
    queryFn: () => api<Dict>('/api/views/' + id),
    refetchOnMount: 'always',
  })
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const v = query.data
    if (!v || ready) return
    sessionStorage.setItem('replay/' + v.run_id, JSON.stringify(v.replay))
    sessionStorage.setItem('profit/' + v.experiment_id, JSON.stringify(v.profit))
    for (const suffix of ['', '/layers', '/matrix']) {
      const key = 'map/' + v.experiment_id + '/' + v.seed + suffix
      const value = v.map_state?.[suffix]
      if (value) sessionStorage.setItem(key, JSON.stringify(value))
      else sessionStorage.removeItem(key)
    }
    const [route, search] = location.hash.split('?')
    const params = new URLSearchParams(search)
    if (v.probe && route === '#runs/' + v.run_id + '/probe' && !params.has('probe') && !params.has('batch')) {
      location.replace('#' + pairRoute(v.probe, params))
    }
    if (route.endsWith('/simulation')) positionReplay(route.split('/')[1], params)
    setReady(true)
  }, [query.data, ready])
  if (query.error) return <ErrorNotice error={query.error} />
  if (!ready || !query.data) return <Loading />
  return children(query.data)
}

import { useEffect, useRef, useState } from 'react'
import { t } from './i18n'
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { ArrowLeft, RotateCcw, Trash2 } from 'lucide-react'
import { api, methodLabel, post, shortDate, type Experiment, type Run } from './api'
import { Button, ErrorNotice, Loading, Status } from './ui'
import './history.css'

type TrashItem = {
  id: string
  kind: 'runs' | 'experiments'
  name: string
  experiment_hidden: boolean
  deleted_at: string
  views?: string[]
  probe_count: number
  runs: (Pick<Run, 'id' | 'algorithm' | 'seed' | 'status'> & { variant_name?: string })[]
}

export type Change =
  | { action: 'rename'; experiment: Experiment }
  | { action: 'trash'; experiments: Experiment[] }
  | { action: 'remove'; experiment: Experiment; run: Run }
  | { action: 'cancel'; run: Run }
  | { action: 'restore' | 'purge'; item: TrashItem }

const channel = new BroadcastChannel('maps-history')

async function refresh(client: QueryClient, purged: string[]) {
  if (purged.length) {
    for (const id of purged) sessionStorage.removeItem('replay/' + id)
    client.removeQueries({ predicate: (q) => purged.includes(String(q.queryKey[1])) })
  }
  await Promise.all(['experiments', 'trash'].map((key) => client.invalidateQueries({ queryKey: [key] })))
}

export function useHistorySync() {
  const client = useQueryClient()
  useEffect(() => {
    const onChange = (event: MessageEvent<string[]>) => void refresh(client, event.data)
    channel.addEventListener('message', onChange)
    return () => channel.removeEventListener('message', onChange)
  }, [client])
}

const runName = (r: Pick<Run, 'algorithm' | 'seed'>) => methodLabel(r) + ' · ' + t('Seed') + ' ' + r.seed
const runCount = (n: number) => t(n === 1 ? '{{n}} run' : '{{n}} runs', { n })

function request(change: Change) {
  switch (change.action) {
    case 'rename':
      return {
        title: t('Rename experiment'),
        note: t('This changes the display name and copied configuration. Original run snapshots stay unchanged.'),
        submit: t('Save name'),
        send: (name: string) =>
          api('/api/experiments/' + change.experiment.id, {
            method: 'PATCH',
            body: JSON.stringify({ name }),
            headers: { 'Content-Type': 'application/json' },
          }),
      }
    case 'trash': {
      const list = change.experiments
      const subject = list.length === 1 ? '“' + list[0].name + '”' : t('{{n}} experiments', { n: list.length })
      return {
        title: t('Move to recycle bin?'),
        note: t('{{subject}} and {{runs}} will leave your history. You can restore them with all saved files.', {
          subject, runs: runCount(list.flatMap((e) => e.runs).length),
        }),
        submit: t('Move to recycle bin'),
        send: () => post('/api/experiments/trash', { ids: list.map((e) => e.id) }),
      }
    }
    case 'remove': {
      const last = change.experiment.runs.length === 1
      return {
        title: t(last ? 'Move the last run and experiment?' : 'Move run to recycle bin?'),
        note: t(last
          ? '{{run}} is the last run in “{{name}}”. The experiment will also move to the recycle bin.'
          : '{{run}} will be excluded from comparisons until restored. Other runs stay in your history.',
          { run: runName(change.run), name: change.experiment.name }),
        submit: t(last ? 'Move both to recycle bin' : 'Move to recycle bin'),
        send: () =>
          api('/api/runs/' + change.run.id + (last ? '?include_experiment=true' : ''), { method: 'DELETE' }),
      }
    }
    case 'cancel':
      return {
        title: t('Cancel run?'),
        note: t('{{run}} will stop. Wait for cancellation to finish before removing it.', { run: runName(change.run) }),
        submit: t('Cancel run'),
        send: () => post('/api/runs/' + change.run.id + '/cancel'),
      }
    case 'restore':
    case 'purge': {
      const { item } = change
      const path = '/api/' + item.kind + '/' + item.id
      const subject =
        '“' + item.name + '” · ' + (item.kind === 'runs' ? runName(item.runs[0]) : runCount(item.runs.length))
      if (change.action === 'restore')
        return {
          title: t('Restore to experiment history?'),
          note: t(item.kind === 'runs' && item.experiment_hidden
            ? '{{subject}} will return with its parent experiment. Other deleted runs stay in the recycle bin.'
            : '{{subject}} will return to your history and comparisons.', { subject }),
          submit: t('Restore'),
          send: () => post(path + '/restore'),
        }
      return {
        title: t('Delete permanently?'),
        note: [
          t('{{subject}} and its saved results, logs and replay files will be erased. This cannot be undone. Datasets and networks are kept.', { subject }),
          item.probe_count > 0 && t(item.probe_count === 1
            ? 'This also removes {{n}} saved probe.'
            : 'This also removes {{n}} saved probes.', { n: item.probe_count }),
          item.views?.length && t('The following saved findings will lose evidence. {{views}}', {
            views: item.views.join(', '),
          }),
        ].filter(Boolean).join(' '),
        submit: t('Delete permanently'),
        send: () => api(path + '/purge?confirm=true', { method: 'DELETE' }),
      }
    }
  }
}

export function HistoryDialog({ change, close }: { change: Change; close: (saved: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const client = useQueryClient()
  const [name, setName] = useState(change.action === 'rename' ? change.experiment.name : '')
  const { title, note, send, submit } = request(change)
  const save = useMutation({
    mutationFn: () => send(name.trim()),
    onSuccess: async (result) => {
      const purged = change.action === 'purge' ? result.run_ids : []
      channel.postMessage(purged)
      await refresh(client, purged)
      close(true)
    },
  })
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector('input')?.select()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="history-dialog"
      aria-labelledby="history-title"
      onCancel={(event) => {
        event.preventDefault()
        if (!save.isPending) close(false)
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          save.mutate()
        }}
      >
        <h2 id="history-title">{title}</h2>
        {change.action === 'rename' && (
          <input
            required
            aria-label={t('Experiment name')}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        )}
        <p>{note}</p>
        <ErrorNotice error={save.error} />
        <div className="row">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={() => close(false)}>
            {t(change.action === 'cancel' ? 'Keep running' : 'Cancel')}
          </Button>
          <Button
            type="submit"
            variant={['rename', 'restore'].includes(change.action) ? 'default' : 'destructive'}
            disabled={save.isPending || (change.action === 'rename' && !name.trim())}
          >
            {save.isPending ? t('Saving…') : submit}
          </Button>
        </div>
      </form>
    </dialog>
  )
}

export function RecycleBin() {
  const [change, setChange] = useState<Change>()
  const query = useQuery({
    queryKey: ['trash'],
    queryFn: () => api<TrashItem[]>('/api/trash'),
    refetchInterval: 10000,
  })
  return (
    <>
      <div className="page-head between">
        <div>
          <h1>{t('Recycle bin')}</h1>
          <p>{t('Items stay here until you restore or permanently delete them.')}</p>
        </div>
        <Button variant="outline" asChild>
          <a href="#experiments">
            <ArrowLeft />
            {t('Experiments')}
          </a>
        </Button>
      </div>
      <ErrorNotice error={query.error} />
      {query.isLoading && <Loading />}
      {query.data && (
        <section className="panel history-bin">
          {query.data.length === 0 && (
            <div className="empty">
              <Trash2 />
              <b>{t('Recycle bin is empty')}</b>
            </div>
          )}
          {query.data.map((item) => (
            <article className="between" key={item.id}>
              <div>
                <div className="row wrap">
                  <span className="tag">{t(item.kind === 'experiments' ? 'Experiment' : 'Run')}</span>
                  <b>{item.name}</b>
                </div>
                <small>
                  {t('Removed {{date}}', { date: shortDate(item.deleted_at) })} · {runCount(item.runs.length)}
                  {item.probe_count > 0 && ' · ' + t(item.probe_count === 1 ? '{{n}} probe' : '{{n}} probes', { n: item.probe_count })}
                </small>
                {item.kind === 'runs' ? (
                  <div className="row wrap">
                    {runName(item.runs[0])} <Status status={item.runs[0].status} />
                    <small>#{item.id.slice(0, 8)}</small>
                    {item.experiment_hidden && <small>{t('Restores the experiment too')}</small>}
                  </div>
                ) : (
                  <details>
                    <summary>{t('Included runs')}</summary>
                    {item.runs.map((r) => (
                      <div className="row" key={r.id}>
                        {runName(r)}
                        <Status status={r.status} />
                        <small>#{r.id.slice(0, 8)}</small>
                      </div>
                    ))}
                  </details>
                )}
              </div>
              <div className="row wrap">
                <Button size="sm" variant="outline" onClick={() => setChange({ action: 'restore', item })}>
                  <RotateCcw />
                  {t('Restore')}
                </Button>
                <Button size="sm" variant="destructive" onClick={() => setChange({ action: 'purge', item })}>
                  <Trash2 />
                  {t('Delete permanently')}
                </Button>
              </div>
            </article>
          ))}
        </section>
      )}
      {change && <HistoryDialog change={change} close={() => setChange(undefined)} />}
    </>
  )
}

import { Component, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import {
  Blocks,
  Box,
  ChevronRight,
  CircleHelp,
  Database,
  FlaskConical,
  FolderOpen,
  Gauge,
  HardDrive,
  History,
  Map,
  Maximize2,
  Minimize2,
  Plus,
  Radio,
  Server,
  WifiOff,
  X,
} from 'lucide-react'
import '@fontsource-variable/inter/index.css'
import './style.css'
import { active, api, type Dict, type Experiment } from './api'
import { Button, ErrorNotice, Loading } from './ui'
import { Builder, clearDraft, useAssetSync } from './Builder'
import { Assets, Hub } from './Library'
import { Experiments, RunPage } from './Experiments'
import { RecycleBin, useHistorySync } from './History'
import { positionReplay, runLink, viewQuery } from './study'
import { SavedEvidence } from './Research'

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 20000, refetchOnWindowFocus: false } },
})
class Boundary extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {}
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    return this.state.error ? (
      <>
        <ErrorNotice error={this.state.error} />
        <Button onClick={() => location.reload()}>Reload view</Button>
      </>
    ) : (
      this.props.children
    )
  }
}
const routes = [
  ['experiments', 'Experiments', FlaskConical],
  ['data', 'Data Center', Database],
  ['algorithms', 'Algorithm Hub', Blocks],
  ['replays', 'Replay Library', History],
] as const
function App() {
  useHistorySync()
  useAssetSync()
  const [route, setRoute] = useState(location.hash.slice(1) || 'experiments')
  const [help, setHelp] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [path, search] = route.split('?')
  const [page, id, tab] = path.split('/')
  const viewId = new URLSearchParams(search).get('view')
  const refreshing = page === 'runs'
  useEffect(() => {
    if (!refreshing) setExpanded(false)
    if (!expanded) return
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setExpanded(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [expanded, refreshing])
  useEffect(() => {
    const change = () => {
      const [path, search] = location.hash.slice(1).split('?')
      if (path.endsWith('/simulation')) positionReplay(path.split('/')[1], new URLSearchParams(search))
      setRoute(location.hash.slice(1) || 'experiments')
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  const q = useQuery({
    queryKey: ['experiments'],
    queryFn: () => api<Experiment[]>('/api/experiments'),
    refetchInterval: (q) =>
      q.state.data?.some((e) => e.runs.some(active)) ? 900 : refreshing ? 4000 : 10000,
  })
  const p = useQuery({ queryKey: ['presets'], queryFn: () => api<Experiment[]>('/api/presets') })
  const experiments = q.data ?? [],
    presets = p.data ?? []
  const count = experiments.flatMap((e) => e.runs).filter(active).length
  const exp = [...experiments, ...presets].find((e) => e.runs.some((r) => r.id === id))
  const run = exp?.runs.find((r) => r.id === id)
  const current =
    page === 'runs'
      ? exp?.preset
        ? 'replays'
        : 'experiments'
      : page === 'new' || page === 'trash'
        ? 'experiments'
        : page
  const heading = routes.find((r) => r[0] === current)?.[1] || 'Experiments'
  function create(spec?: Dict) {
    clearDraft()
    if (spec) sessionStorage.setItem('draft', JSON.stringify(spec))
    if (page === 'new') setRoute('new/' + Date.now())
    location.hash = 'new'
  }
  function openRun(key: string, view = 'simulation') {
    void queryClient.invalidateQueries({ queryKey: ['experiments'] })
    const next = exp?.runs.find((r) => r.id === key)
    const params = next ? viewQuery() : new URLSearchParams()
    if (next?.seed !== run?.seed) params.delete('pins')
    location.hash = runLink(key, view, params)
  }
  const loading = q.isLoading || p.isLoading
  return (
    <div className={refreshing && expanded ? 'shell expanded' : 'shell'}>
      <aside className="sidebar">
        <a href="#experiments" className="brand" aria-label="MAPS experiments">
          <svg width="36" height="36" viewBox="0 0 36 36" fill="none">
            <path d="M3 29V10L12 5l6 4 6-4 9 5v19l-9-5-6 4-6-4Z" fill="#4076ff" />
            <path d="M3 10l9 5v9l-9 5ZM24 5l9 5-9 5Z" fill="#729aff" />
            <path d="m7 23 7-11 5 7 9-7" stroke="white" strokeWidth="2.3" strokeLinejoin="round" />
            <circle cx="28" cy="12" r="3.3" fill="#83f0d0" />
          </svg>
          <strong>MAPS</strong>
        </a>
        <div className="side-action">
          <Button onClick={() => create()}>
            <Plus size={17} />
            New experiment
          </Button>
        </div>
        <div className="nav-section">Workspace</div>
        <nav>
          {routes.map(([url, title, Icon]) => (
            <a key={url} href={'#' + url} className={url === current ? 'selected' : ''}>
              <Icon size={18} />
              {title}
            </a>
          ))}
        </nav>
        {experiments.length > 0 && (
          <>
            <div className="nav-section">Recent</div>
            <nav className="recent">
              {experiments.slice(0, 4).map((e) => (
                <a href={'#runs/' + e.runs.at(-1)?.id + '/simulation'} key={e.id} title={e.name}>
                  <span className={'pin ' + e.runs.at(-1)?.status} />
                  <span>{e.name}</span>
                </a>
              ))}
            </nav>
          </>
        )}
        <div className="side-bottom">
          <button className="help-link" onClick={() => setHelp(true)}>
            <CircleHelp size={17} />
            Quick guide
          </button>
          <div className="machine">
            <Server size={18} />
            <div>
              Local workspace<small>MPCS engine</small>
            </div>
          </div>
        </div>
      </aside>
      <main>
        <header className="top">
          <div className="crumb">
            <FolderOpen size={17} />
            <a href={'#' + current}>{heading}</a>
            {(page === 'runs' || page === 'new') && (
              <>
                <ChevronRight size={15} />
                <strong>{exp?.name || (page === 'new' ? 'New experiment' : 'Run')}</strong>
              </>
            )}
          </div>
          <div className="row">
            {refreshing && (
              <button
                className="expand-run"
                aria-pressed={expanded}
                onClick={() => setExpanded(!expanded)}
                title={expanded ? 'Restore workspace (Esc)' : 'Hide navigation and expand this run'}
              >
                {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                {expanded ? 'Exit focus' : 'Focus view'}
              </button>
            )}
            {page !== 'new' && sessionStorage.getItem('draft') && (
              <a href="#new" className="resume-link">
                Resume experiment
              </a>
            )}
            {page === 'experiments' && (
              <button className="mobile-new" onClick={() => create()}>
                <Plus size={15} /> New experiment
              </button>
            )}
            <span className="system">
              {q.isError ? (
                <>
                  <WifiOff size={15} />
                  Disconnected
                </>
              ) : (
                <>
                  <span className="online" />
                  {count ? count + ' active' : 'System ready'}
                </>
              )}
            </span>
          </div>
        </header>
        <div className={'content page-' + page}>
          <Boundary key={page === 'runs' ? exp?.id : route}>
            <ErrorNotice error={q.error || p.error} />
            {page === 'new' ? (
              <Builder key={route} onOpen={openRun} />
            ) : page === 'data' ? (
              <Assets create={create} />
            ) : page === 'algorithms' ? (
              <Hub create={create} />
            ) : page === 'trash' ? (
              <RecycleBin />
            ) : loading ? (
              <Loading />
            ) : page === 'runs' ? (
              exp && run ? (
                viewId ? (
                  <SavedEvidence key={viewId} id={viewId}>
                    {(saved) =>
                      saved.experiment_id === exp.id && saved.run_ids.includes(id) ? (
                        <RunPage
                          experiment={{ ...exp, runs: exp.runs.filter((r) => saved.run_ids.includes(r.id)) }}
                          view={saved}
                          run={run}
                          tab={tab}
                          select={openRun}
                          create={create}
                        />
                      ) : (
                        <div className="empty">
                          This run is outside the saved evidence. <a href="#experiments">View experiments</a>
                        </div>
                      )
                    }
                  </SavedEvidence>
                ) : (
                  <RunPage experiment={exp} run={run} tab={tab} select={openRun} create={create} />
                )
              ) : q.isFetching ? (
                <Loading />
              ) : (
                <div className="empty">
                  This run is unavailable. <a href="#experiments">View experiments</a>
                  <a href="#trash">Check recycle bin</a>
                </div>
              )
            ) : (
              <Experiments
                history={experiments}
                presets={presets}
                create={create}
                replayOnly={page === 'replays'}
                open={openRun}
              />
            )}
          </Boundary>
        </div>
      </main>
      {help && (
        <div className="scrim" onClick={() => setHelp(false)}>
          <div
            role="dialog"
            aria-label="Quick guide"
            className="panel dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="between">
              <h2>Run your first experiment</h2>
              <Button variant="ghost" size="icon" aria-label="Close" onClick={() => setHelp(false)}>
                <X />
              </Button>
            </div>
            {[
              [
                HardDrive,
                'Select a workload',
                'Start with Synthetic, open City presets for Chengdu or Shanghai, or import a network and orders in Data Center.',
              ],
              [
                Box,
                'Set the experiment',
                'Choose an evaluation scope, fleet, time window and service rules.',
              ],
              [
                Gauge,
                'Choose methods',
                'Pair algorithms with the same seeds. Select a compatible checkpoint for PPO.',
              ],
              [
                Map,
                'Inspect decisions',
                'Open a parcel to trace local matching, bids, payments and collection.',
              ],
              [
                Radio,
                'Compare results',
                'Use Analysis to inspect each platform, compare seeds and export a report.',
              ],
            ].map(([Icon, title, body]: any) => (
              <div className="tip" key={title}>
                <Icon size={19} />
                <div>
                  <b>{title}</b>
                  <p>{body}</p>
                </div>
              </div>
            ))}
            <Button
              onClick={() => {
                setHelp(false)
                create()
              }}
            >
              New experiment
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
const [initialPath, initialSearch] = location.hash.slice(1).split('?')
if (initialPath.endsWith('/simulation'))
  positionReplay(initialPath.split('/')[1], new URLSearchParams(initialSearch))
createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <App />
  </QueryClientProvider>,
)

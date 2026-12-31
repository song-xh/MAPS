import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Box, Database, Download, FileUp, Map, Trash2 } from 'lucide-react'
import { api, post, type Dict } from './api'
import { assetChanges, clearDraft, fromDataset, ProfileSummary, useAssets } from './Builder'
import { NetworkPreview, type Create } from './Experiments'
import { Button, ErrorNotice, Loading } from './ui'
import { OrderImport } from './OrderImport'
import { NetworkImport } from './NetworkImport'
import { DatasetReport } from './DatasetReport'
import { AdaptationComparison } from './AdaptationComparison'
import { t } from './i18n'
import './data.css'

function Report({ data: d, network, preview = false }: { data: Dict; network?: Dict; preview?: boolean }) {
  if (d.network) return <DatasetReport key={d.id} dataset={d} network={network} preview={preview} />
  const s = d.stats
  const metrics = [
    [t('Retained nodes'), s.retained_nodes, s.input_nodes.toLocaleString() + t(' input nodes')],
    [t('Retained arcs'), s.retained_arcs, s.input_arcs.toLocaleString() + t(' input arcs')],
    [
      t('Excluded nodes'),
      s.excluded_nodes,
      s.isolated_scope === 'retained'
        ? t('After MPCS simplification')
        : s.isolated_nodes.toLocaleString() + t(' isolated'),
    ],
    [
      t('Excluded arcs'),
      s.excluded_arcs,
      s.isolated_scope === 'retained' ? t('After simplification') : t('Outside component'),
    ],
  ]
  return (
    <div className="quality-report">
      {(d.source || d.description || d.url) && (
        <div>
          <b>{d.source}</b>
          <p>{d.description}</p>
          <small>{d.url}</small>
        </div>
      )}
      <dl className="quality-metrics">
        {metrics.map(([name, value, note]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value.toLocaleString()}</dd>
            <small>{note}</small>
          </div>
        ))}
      </dl>
      <div className="quality-overview">
        <div className="map-preview">
          <NetworkPreview data={d} />
        </div>
        <ProfileSummary
          pairs={[
            [t('Source'), d.format + ' · ' + d.crs],
            [t('Direction'), d.directed ? t('Directed') : t('Undirected')],
            [t('Connected components'), s.components.toLocaleString()],
            [t('Routing'), t('Shortest distance (m)')],
          ]}
        />
      </div>
      {s.generated_lengths > 0 && (
        <p>
          <b>{t('Distance estimates')}</b> · {(s.geometry_lengths ?? s.generated_lengths).toLocaleString()}{' '}
          {t('measured along geometry')}
          {' · '}
          {(s.straight_line_lengths ?? 0).toLocaleString()} {t('measured between endpoints')}
        </p>
      )}
      {!!d.warnings?.length && (
        <details className="quality-issues">
          <summary>
            {t('Import notes')} ({d.warnings.length})
          </summary>
          <ul>
            {d.warnings.map((warning: string) => (
              <li key={warning}>{t(warning)}</li>
            ))}
          </ul>
        </details>
      )}
      <details>
        <summary>{t('Sources & preparation')}</summary>
        <p>
          <b>{t('Network fields')}</b> · {d.fields.join(', ')}
        </p>
        {s.source_edges != null && (
          <p>
            {s.source_edges.toLocaleString()} {t('source edges before routing conversion.')}
          </p>
        )}
        <pre>
          {JSON.stringify(
            d.options ?? { source: d.source_path, path: d.path, parser: d.parser, bounds: d.bounds },
            null,
            2,
          )}
        </pre>
      </details>
    </div>
  )
}

export function Assets({ create }: { create: Create }) {
  const [kind, choose] = useState('datasets'),
    [focus, setFocus] = useState(''),
    [networkId, setNetworkId] = useState(''),
    [dialog, setDialog] = useState(false)
  const ds = useAssets('datasets'),
    net = useAssets('networks')
  const q = useQueryClient()
  const orders = kind === 'datasets',
    records = (orders ? ds.data : net.data) ?? []
  const selected = records.find((r) => r.id === focus) ?? records[0]
  const networks = net.data ?? []
  const detail = useQuery({
    queryKey: [kind, selected?.id],
    queryFn: ({ signal }) => api<Dict>('/api/' + kind + '/' + selected.id, { signal }),
    enabled: !!selected?.available,
    retry: false,
  })
  const refresh = async (d?: Dict) => {
    assetChanges.postMessage(d ? '' : selected.id)
    await Promise.all(['datasets', 'networks'].map((k) => q.invalidateQueries({ queryKey: [k] })))
    setFocus(d?.id ?? '')
    setDialog(false)
  }
  const sample = useMutation({
    mutationFn: () => post<Dict>('/api/sample'),
    onSuccess: async (d) => {
      choose('datasets')
      await refresh(d)
    },
  })
  const remove = useMutation({
    mutationFn: (id: string) => api('/api/assets/' + id, { method: 'DELETE' }),
    onSuccess: async (_, id) => {
      const draft = JSON.parse(sessionStorage.getItem('draft') || 'null')?.scenario
      if (draft?.dataset === id || draft?.network === id) clearDraft()
      q.setQueryData<Dict[]>([kind], (old) => old?.filter((d) => d.id !== id))
      q.removeQueries({ queryKey: [kind, id] })
      q.removeQueries({ queryKey: ['availability', id] })
      await refresh()
    },
    onError: () => q.invalidateQueries({ queryKey: [kind] }),
  })
  return (
    <>
      <div className="page-head between">
        <div>
          <h1>{t('Data Center')}</h1>
          <p>{t('Manage local orders, routable networks and validated versions.')}</p>
        </div>
        <div className="row">
          <Button variant="outline" disabled={sample.isPending} onClick={() => sample.mutate()}>
            <Box />
            {t('Load example')}
          </Button>
          <Button
            onClick={() => {
              if (orders && !networks.length) choose('networks')
              setNetworkId('')
              setDialog(true)
            }}
          >
            <FileUp />
            {orders && networks.length ? t('Import dataset') : t('Import network')}
          </Button>
        </div>
      </div>
      <div className="tabs">
        {['datasets', 'networks'].map((k, i) => (
          <button
            aria-pressed={kind === k}
            key={k}
            onClick={() => {
              choose(k)
              setFocus('')
              remove.reset()
            }}
          >
            {i ? <Map /> : <Database />}
            {i ? t('Road networks') : t('Datasets')}
          </button>
        ))}
      </div>
      <ErrorNotice error={ds.error || net.error || sample.error || remove.error} />
      {orders && !networks.length && (
        <div className="notice">
          {t(
            'Import a road network first, then select it when mapping order coordinates. Load example imports both bundled files.',
          )}
        </div>
      )}
      {selected ? (
        <div className="split">
          <section className="panel asset-list">
            {records.map((d) => (
              <button
                key={d.id}
                onClick={() => {
                  setFocus(d.id)
                  remove.reset()
                }}
                className={d.id === selected.id ? 'chosen' : ''}
              >
                <span className="asset-icon">{orders ? <Database /> : <Map />}</span>
                <div>
                  <b>{d.name}</b>
                  <small>
                    {d.builtin ? t('Built-in') : t('User imported')} · v{d.version}
                  </small>
                </div>
                <span className={'tag ' + (d.available ? 'good' : '')}>
                  {d.available ? t('Ready') : t('Missing')}
                </span>
              </button>
            ))}
          </section>
          <section className="panel form-panel asset-details">
            <div className="between">
              <h2>
                {selected.name} <span className="counter">v{selected.version}</span>
              </h2>
              <div className="row wrap">
                {detail.data && (
                  <Button asChild variant="outline" size="sm">
                    <a href={'/api/assets/' + selected.id + '/quality.json?kind=' + kind} download>
                      <Download /> {t('Quality report')}
                    </a>
                  </Button>
                )}
                {orders && detail.data && selected.id !== 'synthetic' && (
                  <Button asChild variant="outline" size="sm">
                    <a
                      href={'/api/datasets/' + selected.id + '/profile'}
                      download={selected.name + ' profile.json'}
                    >
                      <Download /> {t('Profile')}
                    </a>
                  </Button>
                )}
                {!selected.builtin && (
                  <Button
                    title={t('Remove version')}
                    disabled={remove.isPending}
                    variant="ghost"
                    size="icon"
                    onClick={() => {
                      if (confirm(t('Remove this local version?'))) remove.mutate(selected.id)
                    }}
                  >
                    <Trash2 />
                  </Button>
                )}
                {orders ? (
                  <Button disabled={!selected.available} onClick={() => create(fromDataset(selected))}>
                    {t('Use dataset')}
                    <ArrowRight />
                  </Button>
                ) : (
                  <Button
                    disabled={!selected.available}
                    onClick={() => {
                      setNetworkId(selected.id)
                      choose('datasets')
                      setDialog(true)
                    }}
                  >
                    {t('Import orders')}
                    <ArrowRight />
                  </Button>
                )}
              </div>
            </div>
            {!selected.available ? (
              <p>{t('Source files unavailable. Check the local path.')}</p>
            ) : detail.error ? (
              <ErrorNotice error={detail.error} />
            ) : detail.data ? (
              <>
                {orders && detail.data.schema === 'mapped-parcel-v2' && (
                  <AdaptationComparison key={selected.id} dataset={detail.data} />
                )}
                <Report
                  key={kind + selected.id}
                  data={detail.data}
                  network={networks.find((n) => n.id === selected.network)}
                />
              </>
            ) : (
              <Loading text={orders ? t('Reading source details…') : t('Preparing road network…')} />
            )}
          </section>
        </div>
      ) : (
        <Loading />
      )}
      {dialog &&
        (orders ? (
          <OrderImport
            networks={networks}
            networkId={networkId}
            report={(d) => <Report preview data={d} network={networks.find((n) => n.id === d.network)} />}
            done={refresh}
            close={() => setDialog(false)}
          />
        ) : (
          <NetworkImport report={(d) => <Report data={d} />} done={refresh} close={() => setDialog(false)} />
        ))}
    </>
  )
}

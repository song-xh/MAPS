import { t } from './i18n'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, Check, FileCheck2, MapPinned, Upload, X } from 'lucide-react'
import { api, post, type Dict } from './api'
import { Button, ErrorNotice, Loading } from './ui'
import './network-import.css'

const formats: Record<string, string> = {
  graphml: 'GraphML',
  geojson: 'GeoJSON',
  tables: 'Node + edge tables',
  compiled: 'Compiled MPCS graph',
  'legacy-chengdu-v1': 'OSM XML · MPCS streets',
}

type Props = { close: () => void; done: (d: Dict) => void; report: (d: Dict) => ReactNode }

export function NetworkImport({ close, done, report }: Props) {
  const client = useQueryClient()
  const [local, setLocal] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [inputs, setInputs] = useState<Dict>({})
  const [meta, setMeta] = useState<Dict>({ name: '', source: '', description: '' })
  const [info, inspect] = useState<Dict>()
  const [options, setOptions] = useState<Dict>({})
  const [problem, fail] = useState<unknown>()
  const [reading, busy] = useState(false)
  const uploaded = useRef<string[]>([])
  const draft = useRef<string | null>(null)
  const discard = useCallback(async () => {
    if (!draft.current) return
    await api('/api/imports/' + draft.current, { method: 'DELETE', keepalive: true })
    draft.current = null
  }, [])
  useEffect(() => {
    const leave = () => {
      void discard().catch(console.error)
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [discard])
  useEffect(() => {
    let active = true
    inspect(undefined)
    fail(undefined)
    busy(false)
    if (!files.length && !local.trim()) return
    busy(true)
    const run = setTimeout(async () => {
      try {
        let paths = local
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
        if (files.length) {
          if (!uploaded.current.length) {
            const form = new FormData()
            files.forEach((f) => form.append('files', f))
            const result = await api<string[]>('/api/uploads', { method: 'POST', body: form })
            if (!active) return
            uploaded.current = result
          }
          paths = uploaded.current
        }
        const data = await post<Dict>('/api/imports/networks/inspect', { ...inputs, paths })
        if (active) {
          inspect(data)
          setOptions(data.options)
        }
      } catch (error) {
        if (active) fail(error)
      } finally {
        if (active) busy(false)
      }
    }, 350)
    return () => {
      active = false
      clearTimeout(run)
    }
  }, [local, files, inputs])

  const preview = useMutation({
    mutationFn: () => post<Dict>('/api/imports/networks/preview', { ...options, ...meta }),
    onSuccess: (data) => {
      draft.current = data.registered ? null : data.id
    },
  })
  const save = useMutation({
    mutationFn: (id: string) => post<Dict>('/api/imports/' + id + '/confirm'),
    onSuccess: async (data) => {
      draft.current = null
      await client.invalidateQueries({ queryKey: ['networks'] })
      done(data)
    },
  })
  const cancel = useMutation({
    mutationFn: async (edit: boolean) => {
      await discard()
      if (edit) {
        preview.reset()
        save.reset()
      } else close()
    },
  })
  const pending = preview.isPending || save.isPending || cancel.isPending
  const patch = (change: Dict) => setOptions({ ...options, ...change })
  const mapping = options.mapping ?? {}
  const nodeSelect = (key: string, label: string) => column(key, label, info?.node_fields, info?.node_sample)
  const edgeSelect = (key: string, label: string, optional = '') =>
    column(key, label, info?.edge_fields, info?.edge_sample, optional)
  function column(key: string, label: string, fields: string[], sample: string[] | undefined, optional = '') {
    return (
      <label>
        {label}
        <select
          required={!optional}
          value={mapping[key] ?? ''}
          onChange={(e) => {
            const next = { ...mapping }
            if (e.target.value || (info?.format === 'graphml' && (key.startsWith('name') || ['geometry', 'length_m'].includes(key))))
              next[key] = e.target.value
            else delete next[key]
            patch({ mapping: next, ...(!key.startsWith('name') && { allow_straight_line: false }) })
          }}
        >
          <option value="">{optional || t('Select field')}</option>
          {fields.map((f, i) => (
            <option key={f} value={f}>
              {f}
              {sample?.[i] && ' · ' + sample[i].slice(0, 36)}
            </option>
          ))}
        </select>
      </label>
    )
  }
  function changeSource(value: string, chosen: File[]) {
    uploaded.current = []
    setFiles(chosen)
    setLocal(value)
    setInputs({})
    inspect(undefined)
  }
  const tables = info?.format === 'tables'
  const xml = info?.format === 'graphml'
  const lines = tables || info?.format === 'geojson'
  const styleNative = options.format === 'osm-shanghai-v1'
  const measureEdges = !styleNative && (tables || xml) && !mapping.length_m
  const needsConsent = measureEdges && !mapping.geometry && !options.allow_straight_line

  return (
    <div className="scrim network-scrim">
      <section
        className="panel dialog import-dialog network-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('Import road network')}
      >
        <header className="between">
          <div>
            <h2>{preview.data ? t('Review road network') : t('Import road network')}</h2>
            <div className="import-steps">
              {[t('Source'), t('Fields & routing'), t('Quality review')].map((step, i) => (
                <span key={step} aria-current={(preview.data ? 2 : info ? 1 : 0) === i ? 'step' : undefined}>
                  {i + 1} · {step}
                </span>
              ))}
            </div>
          </div>
          <Button
            size="icon"
            variant="ghost"
            disabled={pending}
            onClick={() => cancel.mutate(false)}
            aria-label={t('Close network import')}
          >
            <X />
          </Button>
        </header>
        {preview.data ? (
          <div className="import-body">
            <h3>
              {preview.data.name} · v{preview.data.version}
            </h3>
            <p>
              {preview.data.reused ? t('Reused compiled network · ') : ''}
              {preview.data.parser} · {preview.data.directed ? t('Directed') : t('Undirected')} ·{' '}
              {preview.data.source_crs && preview.data.source_crs !== 'EPSG:4326'
                ? preview.data.source_crs + ' → '
                : ''}
              EPSG:4326
            </p>
            {preview.data.map_names && (
              <p>
                {t('Offline names')} · {preview.data.map_names.count.toLocaleString()} ·{' '}
                {preview.data.map_names.source} {preview.data.map_names.attribution}
              </p>
            )}
            {report(preview.data)}
          </div>
        ) : (
          <form
            id="network-import"
            className="import-body"
            inert={pending}
            onChange={() => {
              if (preview.isError) preview.reset()
            }}
            onSubmit={(e) => {
              e.preventDefault()
              if (info && !reading && !needsConsent) preview.mutate()
            }}
          >
            <div className="import-source">
              <label className="file-drop">
                <Upload size={20} />
                {files.length ? files.map((f) => f.name).join(', ') : t('Choose road files')}
                <input
                  aria-label={t('Choose road files')}
                  multiple
                  type="file"
                  onChange={(e) => {
                    changeSource('', Array.from(e.target.files ?? []))
                    e.target.value = ''
                  }}
                />
              </label>
              <label>
                {t('Local paths · one per line')}
                <textarea
                  rows={2}
                  value={local}
                  placeholder={t('Road file, node and edge tables, or MPCS directory')}
                  onChange={(e) => changeSource(e.target.value, [])}
                />
              </label>
            </div>
            {!info && !reading && (
              <p>
                {t(
                  'GraphML, GeoJSON, OSM XML or a compiled MPCS directory. For node and edge tables, choose two CSV, Excel or Parquet files, or a workbook with two sheets.',
                )}
              </p>
            )}
            {reading && <Loading text={t('Detecting format and fields…')} />}
            {info && (
              <>
                <div className="network-detected">
                  <MapPinned size={20} />
                  <div>
                    <h3>{t(formats[info.format])}</h3>
                    <p>
                      {tables ? info.node_table + ' · ' + info.edge_table : info.name}
                      {info.node_count && ' · ' + info.node_count.toLocaleString() + t(' nodes')}
                      {info.feature_count && ' · ' + info.feature_count.toLocaleString() + t(' features')}
                    </p>
                  </div>
                  <span className="tag good">
                    {lines && mapping.oneway
                      ? t('Per edge')
                      : options.directed && !styleNative
                        ? t('Directed')
                        : t('Undirected')}
                  </span>
                </div>
                <div className="form-grid">
                  <label>
                    {t('Asset name')}
                    <input
                      placeholder={info.name}
                      value={meta.name}
                      onChange={(e) => setMeta({ ...meta, name: e.target.value })}
                    />
                  </label>
                  {(xml || lines) && (
                    <label>
                      {t('Source CRS')}
                      <input
                        required
                        placeholder="EPSG:4326"
                        value={options.crs}
                        disabled={styleNative || (xml && !!info.crs)}
                        onChange={(e) => patch({ crs: e.target.value })}
                      />
                    </label>
                  )}
                </div>
                {tables && (
                  <div className="between">
                    <label>
                      {t('Table headers')}
                      <select
                        value={inputs.header == null ? 'auto' : String(inputs.header)}
                        onChange={(e) =>
                          setInputs({
                            ...inputs,
                            header: e.target.value === 'auto' ? undefined : e.target.value === 'true',
                          })
                        }
                      >
                        <option value="auto">{t('Detect automatically')}</option>
                        <option value="true">{t('Use header row')}</option>
                        <option value="false">{t('Number columns')}</option>
                      </select>
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setInputs({ ...inputs, node_table: 1 - options.node_table })}
                    >
                      <ArrowLeftRight />
                      {t('Swap tables')}
                    </Button>
                  </div>
                )}
                {xml &&
                  info.crs === 'EPSG:4326' &&
                  info.mapping.x === 'x' &&
                  info.mapping.y === 'y' &&
                  ['length', 'length_m'].includes(info.mapping.length_m) && (
                    <label>
                      {t('Routing semantics')}
                      <select value={options.format} onChange={(e) => patch({ format: e.target.value })}>
                        <option value="graphml">{t('Preserve GraphML direction')}</option>
                        <option value="osm-shanghai-v1">
                          {t('MPCS Shanghai preset · simplify as undirected')}
                        </option>
                      </select>
                    </label>
                  )}
                {!styleNative && (tables || xml) && (
                  <div className="network-fields">
                    <h3>{tables ? t('Nodes · ') + info.node_table : t('Node coordinates')}</h3>
                    <div className="form-grid import-settings">
                      {tables && nodeSelect('node_id', t('Node ID'))}
                      {nodeSelect('x', t('Longitude / X'))}
                      {nodeSelect('y', t('Latitude / Y'))}
                    </div>
                  </div>
                )}
                {!styleNative && (lines || xml) && (
                  <div className="network-fields">
                    <h3>{tables ? t('Edges · ') + info.edge_table : t('Edge attributes')}</h3>
                    <div className="form-grid import-settings">
                      {tables && (
                        <>
                          {edgeSelect('source', t('From node'))}
                          {edgeSelect('target', t('To node'))}
                        </>
                      )}
                      {edgeSelect('length_m', t('Length'), t('Measure from geometry'))}
                      {measureEdges && edgeSelect('geometry', 'WKT LINESTRING', t('No line geometry'))}
                      {mapping.length_m && (
                        <label>
                          {t('Length units')}
                          <select
                            value={options.length_unit}
                            onChange={(e) => patch({ length_unit: e.target.value })}
                          >
                            <option value="m">{t('Metres')}</option>
                            <option value="km">{t('Kilometres')}</option>
                          </select>
                        </label>
                      )}
                      {lines && edgeSelect('oneway', t('One-way field'), t('Use fixed direction'))}
                      {lines && !mapping.oneway && (
                        <label>
                          {t('Direction')}
                          <select
                            value={options.directed ? 'yes' : 'no'}
                            onChange={(e) => patch({ directed: e.target.value === 'yes' })}
                          >
                            <option value="no">{t('Both ways')}</option>
                            <option value="yes">{t('From → To')}</option>
                          </select>
                        </label>
                      )}
                    </div>
                    {measureEdges && (
                      <div className="network-estimate">
                        {mapping.geometry && (
                          <p>{t('Measure distance along each WKT LINESTRING in metres.')}</p>
                        )}
                        <label>
                          <input
                            type="checkbox"
                            checked={!!options.allow_straight_line}
                            onChange={(e) => patch({ allow_straight_line: e.target.checked })}
                          />
                          {t('Allow straight-line estimates for edges without geometry')}
                        </label>
                        <p>
                          {t(
                            'Endpoint distances can underestimate road travel. Map lengths or geometry, or explicitly allow these estimates before continuing.',
                          )}
                        </p>
                      </div>
                    )}
                  </div>
                )}
                <div className="network-fields">
                  <label>
                    <input
                      type="checkbox"
                      checked={options.map_names !== false}
                      onChange={(e) => patch({ map_names: e.target.checked })}
                    />
                    {t('Keep offline names when available')}
                  </label>
                  {options.map_names !== false && (xml || lines) && (
                    <div className="form-grid import-settings">
                      {edgeSelect('name', t('Road name'), t('No field'))}
                      {edgeSelect('name:zh', t('Chinese name'), t('No field'))}
                      {edgeSelect('name:en', t('English name'), t('No field'))}
                    </div>
                  )}
                </div>
                <div className="network-notes">
                  {info.format === 'geojson' && !mapping.length_m && (
                    <p>{t('Lengths will be measured along the GeoJSON lines in metres.')}</p>
                  )}
                  {lines && mapping.oneway && (
                    <p>{t('Use 1 or yes for forward, −1 for reverse, and 0 or no for both ways.')}</p>
                  )}
                  {info.warnings.map((w: string) => (
                    <p key={w}>{t(w)}</p>
                  ))}
                  <p>
                    {styleNative
                      ? t('MPCS merges reverse and parallel roads for this preset.')
                      : t('Routing uses metres and the largest mutually reachable group of nodes.')}
                  </p>
                </div>
                <details>
                  <summary>{t('Source and description')}</summary>
                  <div className="form-grid">
                    <label>
                      {t('Source')}
                      <input
                        value={meta.source}
                        onChange={(e) => setMeta({ ...meta, source: e.target.value })}
                      />
                    </label>
                    <label>
                      {t('Description')}
                      <input
                        value={meta.description}
                        onChange={(e) => setMeta({ ...meta, description: e.target.value })}
                      />
                    </label>
                    {info.format !== 'compiled' && options.map_names !== false && (
                      <label>
                        {t('Map attribution')}
                        <input
                          value={options.attribution ?? ''}
                          onChange={(e) => patch({ attribution: e.target.value })}
                        />
                      </label>
                    )}
                  </div>
                </details>
              </>
            )}
          </form>
        )}
        <footer>
          <ErrorNotice error={problem || preview.error || save.error || cancel.error} />
          <div className="between">
            <Button variant="outline" disabled={pending} onClick={() => cancel.mutate(Boolean(preview.data))}>
              {preview.data ? t('Edit inputs') : t('Cancel')}
            </Button>
            {preview.data ? (
              <Button disabled={pending} onClick={() => save.mutate(preview.data.id)}>
                <Check />
                {preview.data.registered ? t('Use existing network') : t('Confirm import')}
              </Button>
            ) : (
              <Button
                form="network-import"
                type="submit"
                disabled={pending || reading || !info || needsConsent}
              >
                <FileCheck2 />
                {preview.isPending ? t('Compiling road network…') : t('Validate & preview')}
              </Button>
            )}
          </div>
        </footer>
      </section>
    </div>
  )
}

import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, Download, Save, Trash2, Upload } from 'lucide-react'
import { api, type Dict } from './api'
import { Button, ErrorNotice } from './ui'
import { fields, groupLabel } from './OrderMapping'

const attributes = ['parcel_type', 'fare_amount', 'capacity_units']
const defaults: Dict = {
  seed: 42,
  pickup_probability: 0.7,
  pickup_fare: [10, 15],
  dropoff_fare: 0,
  capacity_units: [2, 10],
}

export function groupLabels(group: Dict, edit: Dict, mode: string): Dict {
  if (mode === 'generate' || !group.mapping.parcel_type) return {}
  return {
    pickup_value: edit.pickup_value ?? group.recommended.pickup_value ?? 'pickup',
    dropoff_value: edit.dropoff_value ?? group.recommended.dropoff_value ?? 'dropoff',
  }
}

export function attributePolicy(groups: Dict[], options: Dict) {
  const rules: Dict = {}
  for (const key of attributes) {
    const mapped = groups.filter((g) => g.mapping[key])
    rules[key] = !mapped.length
      ? 'generate'
      : mapped.length !== groups.length || mapped.some((g) => g.stats.missing[key])
        ? 'fill'
        : 'source'
  }
  const values = { ...defaults, ...options }
  const adaptation = { ...rules, ...options.adaptation }
  const selected: Dict = { adaptation }
  if (adaptation.parcel_type !== 'source') selected.pickup_probability = values.pickup_probability
  if (adaptation.fare_amount !== 'source') {
    selected.pickup_fare = values.pickup_fare
    selected.dropoff_fare = values.dropoff_fare
  }
  if (adaptation.capacity_units !== 'source') selected.capacity_units = values.capacity_units
  if (Object.values(adaptation).some((v) => v !== 'source')) selected.seed = values.seed
  return { selected, rules }
}

type Props = {
  groups: Dict[]
  options: Dict
  patch: (v: Dict) => void
  group: Dict
  edit: Dict
  change: (v: Dict) => void
}
export function Adaptation({ groups, options, patch, group, edit, change }: Props) {
  const { selected, rules } = attributePolicy(groups, options)
  const modes = selected.adaptation
  const types = Object.keys(group.stats.parcel_types)
  const labels = groupLabels(group, edit, modes.parcel_type)
  const pct = Math.round(100 * selected.pickup_probability)
  function range(key: string, title: string) {
    const units = key === 'capacity_units'
    return ['min', 'max'].map((side, i) => (
      <label key={side}>
        {title} {side}
        <input
          type="number"
          required
          min={units ? 1 : 0}
          step={units ? 1 : 0.01}
          value={selected[key][i]}
          onChange={(e) =>
            patch({
              [key]: selected[key].map((v: number, j: number) =>
                i === j ? (e.target.value === '' ? '' : +e.target.value) : v,
              ),
            })
          }
        />
      </label>
    ))
  }
  return (
    <section className="oi-stack">
      <div className="between">
        <div>
          <h3>Parcel attributes</h3>
          <p>Rules apply across included groups. Generated values are frozen on import.</p>
        </div>
        <div className="row wrap">
          <Button type="button" variant="ghost" size="sm" onClick={() => patch({ adaptation: {} })}>
            Use suggested rules
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={attributes.some((k) => groups.some((g) => !g.mapping[k]))}
            onClick={() => patch({ adaptation: Object.fromEntries(attributes.map((k) => [k, 'source'])) })}
          >
            Use source values only
          </Button>
        </div>
      </div>
      <div className="oi-policy-grid">
        {attributes.map((k) => {
          const present = groups.filter((g) => g.mapping[k]).length
          const missing = groups.reduce(
            (n, g) => n + (g.mapping[k] ? (g.stats.missing[k] ?? 0) : g.raw_rows),
            0,
          )
          return (
            <div className="oi-block" key={k}>
              <label>
                {fields[k]}
                <select
                  aria-label={fields[k] + ' rule'}
                  value={modes[k]}
                  onChange={(e) => patch({ adaptation: { ...options.adaptation, [k]: e.target.value } })}
                >
                  {Object.entries({
                    source: 'Source only',
                    fill: 'Fill missing values',
                    generate: 'Generate all',
                  }).map(([v, label]) => (
                    <option key={v} value={v} disabled={v === 'source' && present < groups.length}>
                      {label}
                      {v === rules[k] ? ' · Suggested' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                {present}/{groups.length} {groups.length === 1 ? 'group' : 'groups'} mapped ·{' '}
                {missing.toLocaleString()} missing
              </small>
            </div>
          )
        })}
      </div>
      {'pickup_value' in labels && (
        <div className="oi-stack">
          <h3>Source labels · {groupLabel(group)}</h3>
          <div className="form-grid">
            {['pickup', 'dropoff'].map((kind, i) => (
              <label key={kind}>
                {i === 0 ? 'Pickup label' : 'Dropoff label'}
                <input
                  required
                  list="oi-types"
                  value={labels[kind + '_value']}
                  onChange={(e) => change({ [kind + '_value']: e.target.value })}
                />
              </label>
            ))}
            <datalist id="oi-types">
              {types.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>
          {!!types.length && (
            <small>
              Observed codes · {types.slice(0, 10).join(', ')}. These labels apply to this group only.
            </small>
          )}
        </div>
      )}
      {modes.parcel_type !== 'source' && (
        <label className="oi-block">
          <div className="between">
            <strong>Generated labels</strong>
            <b>
              {pct}% pickup · {100 - pct}% dropoff
            </b>
          </div>
          <input
            type="range"
            aria-label="Pickup probability"
            min="0"
            max="100"
            value={pct}
            onChange={(e) => patch({ pickup_probability: +e.target.value / 100 })}
          />
          <small>
            Probability per generated parcel. The observed mix can vary after matching and filtering.
          </small>
        </label>
      )}
      <div className="oi-grid">
        {modes.fare_amount !== 'source' && (
          <>
            {range('pickup_fare', 'Pickup fare')}
            <label>
              Dropoff fare
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={selected.dropoff_fare}
                onChange={(e) => patch({ dropoff_fare: e.target.value === '' ? '' : +e.target.value })}
              />
            </label>
          </>
        )}
        {modes.capacity_units !== 'source' && range('capacity_units', 'Capacity')}
        {'seed' in selected && (
          <label>
            Generation seed
            <input
              type="number"
              required
              min="0"
              step="1"
              value={selected.seed}
              onChange={(e) => patch({ seed: e.target.value === '' ? '' : +e.target.value })}
            />
          </label>
        )}
      </div>
      <small>
        Source only follows your invalid row policy for empty or unknown values. Time and location must come
        from the files.
      </small>
    </section>
  )
}

const templateUrl = '/api/mapping-templates'
const structureKeys = [
  'header_row',
  'delimiter',
  'encoding',
  'timezone',
  'time_format',
  'date_format',
  'date_source',
  'deduplication',
  'dedup_fields',
]
const policyKeys = ['adaptation', 'crs', ...Object.keys(defaults)]
const pick = (d: Dict, keys: string[]) => Object.fromEntries(keys.filter((k) => k in d).map((k) => [k, d[k]]))

export function Templates({
  group,
  edit,
  apply,
  settings,
}: {
  group: Dict
  edit: Dict
  apply: (values: Dict, options: Dict) => void
  settings: Dict
}) {
  const client = useQueryClient()
  const query = useQuery({ queryKey: ['mapping-templates'], queryFn: () => api<Dict[]>(templateUrl) })
  const file = useRef<HTMLInputElement>(null)
  const [id, select] = useState('')
  const [name, setName] = useState('')
  const [notice, notify] = useState('')
  const templates = query.data ?? []
  const selected = templates.find((t) => t.id === id)
  const matches = (t: Dict) =>
    t.settings.header === group.header &&
    t.settings.columns.length === group.columns.length &&
    (!group.header || t.settings.columns.every((c: string) => group.columns.includes(c)))
  const match = templates.filter(matches)
  const choose = (t?: Dict) => {
    select(t?.id ?? '')
    setName(t?.name ?? '')
    notify('')
  }
  const save = useMutation({
    mutationFn: async (mode: 'create' | 'update' | 'delete' | File) => {
      if (mode === 'delete') {
        await api(templateUrl + '/' + id, { method: 'DELETE' })
        return undefined
      }
      const rules = pick(edit, structureKeys)
      if (rules.date_source === 'manual') delete rules.date_source
      const payload =
        typeof mode === 'string'
          ? {
              name: name.trim(),
              settings: {
                ...rules,
                ...pick(settings, policyKeys),
                ...groupLabels(group, edit, settings.adaptation.parcel_type),
                columns: group.columns,
                header: group.header,
                mapping: { ...group.mapping, ...edit.mapping },
                deduplication: edit.deduplication ?? group.recommended.deduplication,
              },
            }
          : JSON.parse(await mode.text())
      return api<Dict>(templateUrl + (mode === 'update' ? '/' + id : ''), {
        method: mode === 'update' ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    },
    onSuccess: async (item) => {
      await client.invalidateQueries({ queryKey: ['mapping-templates'] })
      choose(item)
      notify(item ? 'Template saved.' : 'Template deleted.')
    },
  })
  function download() {
    if (!selected) return
    const blob = new Blob([JSON.stringify({ name: selected.name, settings: selected.settings }, null, 2)], {
      type: 'application/json',
    })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = selected.name + '.json'
    link.click()
    URL.revokeObjectURL(link.href)
  }
  return (
    <details className="oi-block oi-templates">
      <summary>
        <BookOpen size={16} /> Mapping templates · {match.length} compatible
      </summary>
      <p>
        Templates store column layouts, mapping and adaptation rules. Applying one updates this group and the
        shared attribute rules.
      </p>
      <div className="row wrap">
        <select
          className="oi-flex"
          aria-label="Mapping template"
          value={id}
          onChange={(e) => choose(templates.find((t) => t.id === e.target.value))}
        >
          <option value="">Select a saved template</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
              {matches(t) ? ' · Recommended' : ' · Different layout'}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          type="button"
          disabled={!selected || !matches(selected)}
          onClick={() => {
            const source = selected!.settings
            apply(
              {
                ...pick(source, structureKeys),
                header: source.header,
                mapping: source.mapping,
                pickup_value: source.pickup_value,
                dropoff_value: source.dropoff_value,
              },
              pick(source, policyKeys),
            )
            notify('Template applied. Reinspect to check the mapped columns.')
          }}
        >
          Apply template
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={!selected} onClick={download}>
          <Download />
          Export JSON
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => file.current?.click()}>
          <Upload />
          Import JSON
        </Button>
        <input
          hidden
          type="file"
          ref={file}
          accept=".json,application/json"
          onChange={(e) => {
            const upload = e.target.files?.[0]
            if (upload) save.mutate(upload)
            e.target.value = ''
          }}
        />
      </div>
      <div className="row wrap">
        <input
          className="oi-flex"
          aria-label="Template name"
          placeholder="Template name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={!name.trim() || save.isPending}
          onClick={() => save.mutate('create')}
        >
          <Save />
          Save as new
        </Button>
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={!selected || !name.trim() || save.isPending}
          onClick={() => save.mutate('update')}
        >
          Update template
        </Button>
        <Button
          size="sm"
          type="button"
          variant="destructive"
          disabled={!selected || save.isPending}
          onClick={() => {
            if (confirm('Delete template “' + selected?.name + '”?')) save.mutate('delete')
          }}
        >
          <Trash2 />
          Delete
        </Button>
      </div>
      <ErrorNotice error={save.error ?? query.error} />
      {notice && !save.error && <small role="status">{notice}</small>}
    </details>
  )
}

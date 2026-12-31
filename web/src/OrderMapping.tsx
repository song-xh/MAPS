import { useState } from 'react'
import { ChevronDown, RotateCcw } from 'lucide-react'
import type { Dict } from './api'
import { Button } from './ui'

export function quantity(count: number, singular: string) {
  return count.toLocaleString() + ' ' + singular + (count === 1 ? '' : 's')
}

export const fields: Record<string, string> = {
  arrival_time: 'Arrival time',
  date: 'Source date',
  end_time: 'End time',
  order_id: 'Order ID',
  platform_id: 'Source platform',
  longitude: 'Longitude',
  latitude: 'Latitude',
  destination_lon: 'Destination longitude',
  destination_lat: 'Destination latitude',
  road_node_id: 'Road node ID',
  parcel_type: 'Parcel type',
  fare_amount: 'Fare',
  capacity_units: 'Capacity demand',
}

export const groupLabel = (g: Dict) =>
  g.files[0].name +
  (g.files[0].sheet ? ' / ' + g.files[0].sheet : '') +
  (g.files.length > 1 ? ' +' + (g.files.length - 1) : '')

type GroupProps = {
  group: Dict
  edit: Dict
  patch: (changes: Dict) => void
}

export function FileSample({ group }: { group: Dict }) {
  return (
    <details className="oi-sample">
      <summary>Source rows · {quantity(group.columns.length, 'column')}</summary>
      <div className="scroll">
        <table className="grid-table">
          <thead>
            <tr>
              {group.columns.map((col: string) => (
                <th key={col}>{group.header ? col : 'Column ' + col}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(group.samples ?? [group.example]).slice(0, 5).map((row: string[], i: number) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j}>{cell || '—'}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

export function ReadSettings({ edit, patch }: { edit: Dict; patch: (changes: Dict) => void }) {
  return (
    <div className="oi-grid">
      <label>
        Header row
        <select
          value={edit.header == null ? 'auto' : String(edit.header)}
          onChange={(e) =>
            patch({ header: e.target.value === 'auto' ? undefined : e.target.value === 'true', mapping: {} })
          }
        >
          <option value="auto">Auto detect</option>
          <option value="true">Use column names</option>
          <option value="false">No header · column numbers</option>
        </select>
      </label>
      <label>
        Header / first data row
        <input
          type="number"
          min="1"
          step="1"
          value={edit.header_row ?? ''}
          placeholder="Auto"
          onChange={(e) => patch({ header_row: e.target.value ? +e.target.value : undefined, mapping: {} })}
        />
      </label>
      <label>
        Delimiter
        <select
          value={edit.delimiter ?? 'auto'}
          onChange={(e) => patch({ delimiter: e.target.value, mapping: {} })}
        >
          <option value="auto">Auto detect</option>
          <option value=",">Comma</option>
          <option value={'\t'}>Tab</option>
          <option value=";">Semicolon</option>
          <option value="|">Pipe</option>
        </select>
      </label>
      <label>
        Encoding
        <select
          value={edit.encoding ?? 'auto'}
          onChange={(e) => patch({ encoding: e.target.value, mapping: {} })}
        >
          <option value="auto">Auto detect</option>
          <option value="utf-8-sig">UTF-8</option>
          <option value="gb18030">GB18030</option>
          <option value="utf-16">UTF-16</option>
          <option value="cp1252">Windows-1252</option>
        </select>
      </label>
    </div>
  )
}

export function GroupSettings({ group, edit, patch }: GroupProps) {
  const sheets = Array.from(new Set(group.files.map((f: Dict) => f.sheet).filter(Boolean))) as string[]
  const selected: string[] = edit.sheets ?? sheets
  return (
    <div className="oi-stack">
      <div className="oi-file-list">
        {group.files.map((f: Dict, i: number) => (
          <div className="between" key={i}>
            <span title={f.path}>
              {f.name}
              {f.sheet && ' / ' + f.sheet}
            </span>
            <small>
              {[
                f.format?.toUpperCase(),
                group.header ? 'Header on row ' + f.header_row : 'Numbered columns',
                f.encoding,
                f.delimiter === '\t' ? 'Tab' : f.delimiter && 'Separator “' + f.delimiter + '”',
                f.suggested_date && 'Suggested ' + f.suggested_date,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </div>
        ))}
      </div>
      {sheets.length > 1 && (
        <div className="row wrap">
          <b>Include sheets</b>
          {sheets.map((sheet) => (
            <label key={sheet} className="oi-check">
              <input
                type="checkbox"
                checked={selected.includes(sheet)}
                disabled={selected.includes(sheet) && selected.length === 1}
                onChange={(e) =>
                  patch({
                    sheets: e.target.checked ? [...selected, sheet] : selected.filter((s) => s !== sheet),
                  })
                }
              />
              {sheet}
            </label>
          ))}
        </div>
      )}
      <ReadSettings edit={edit} patch={patch} />
      <FileSample group={group} />
    </div>
  )
}

export function TimeRules({ group, edit, patch }: GroupProps) {
  const suggested = group.files.some((f: Dict) => f.suggested_date)
  return (
    <div className="oi-stack">
      <div className="oi-grid">
        <label>
          Time zone
          <input
            value={edit.timezone ?? group.timezone ?? 'Asia/Shanghai'}
            placeholder="Asia/Shanghai"
            onChange={(e) => patch({ timezone: e.target.value })}
          />
        </label>
        <label>
          Time format
          <input
            list="oi-formats"
            placeholder="Auto detect"
            value={edit.time_format ?? ''}
            onChange={(e) => patch({ time_format: e.target.value || undefined })}
          />
          <datalist id="oi-formats">
            <option value="auto">Auto detect</option>
            <option value="unix_s">Unix seconds</option>
            <option value="unix_ms">Unix milliseconds</option>
            <option value="unix_us">Unix microseconds</option>
            <option value="%H:%M:%S" />
            <option value="%Y-%m-%d %H:%M:%S" />
            <option value="%d/%m/%Y %H:%M" />
          </datalist>
        </label>
        <label>
          Date source
          <select value={edit.date_source ?? 'auto'} onChange={(e) => patch({ date_source: e.target.value })}>
            <option value="auto">Timestamp / mapped date</option>
            <option value="suggestion" disabled={!suggested}>
              Use filename suggestions
            </option>
            <option value="manual">Set one date</option>
          </select>
        </label>
        {edit.date_source === 'manual' ? (
          <label>
            Source date
            <input
              type="date"
              required
              value={edit.date_value ?? ''}
              onChange={(e) => patch({ date_value: e.target.value })}
            />
          </label>
        ) : (
          <label>
            Date format
            <input
              placeholder="Auto · e.g. %Y-%m-%d"
              value={edit.date_format ?? ''}
              onChange={(e) => patch({ date_format: e.target.value || undefined })}
            />
          </label>
        )}
      </div>
      <small>
        {edit.date_source === 'manual' || edit.date_source === 'suggestion'
          ? 'The selected date replaces each arrival date, including dates in timestamps.'
          : group.mapping.date
            ? 'The mapped date takes precedence over the date in each timestamp.'
            : 'Clock-only arrivals share an undated pool unless you supply a date.'}{' '}
        Use a Python strptime pattern for a custom format.
      </small>
    </div>
  )
}

export function FieldMapping({ group, edit, patch }: GroupProps) {
  const [showAll, toggle] = useState(false)
  const mapping = { ...group.mapping, ...edit.mapping }
  const columns = group.columns as string[]
  return (
    <div className="oi-stack">
      <div className="between">
        <b>
          {group.header ? 'Column names' : 'Column numbers'} · {columns.length} detected
        </b>
        <div className="row">
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-expanded={showAll}
            onClick={() => toggle(!showAll)}
          >
            <ChevronDown />
            {showAll ? 'Hide evidence' : 'Show evidence'}
          </Button>
          <Button variant="ghost" size="sm" type="button" onClick={() => patch({ mapping: {} })}>
            <RotateCcw /> Reset mapping
          </Button>
        </div>
      </div>
      <div className="oi-mapping">
        <div className="oi-map-row oi-heading">
          <span>Order field</span>
          <span>Source column</span>
          <span>First value</span>
          <span>Mapping basis</span>
        </div>
        {Object.entries(fields).map(([field, title]) => {
          const source = mapping[field] ?? ''
          const basis = group.fields?.[field]
          const manual = field in (edit.mapping ?? {})
          const required =
            field === 'arrival_time' || (!mapping.road_node_id && ['longitude', 'latitude'].includes(field))
          return (
            <div className="oi-map-row" key={field}>
              <label htmlFor={'oi-' + field}>
                {title}
                {required && ' *'}
              </label>
              <select
                id={'oi-' + field}
                aria-label={title}
                value={source}
                onChange={(e) => patch({ mapping: { ...edit.mapping, [field]: e.target.value } })}
              >
                <option value="">{required ? 'Select a column' : 'Unmapped'}</option>
                {columns.map((c, i) => (
                  <option key={c} value={c}>
                    {group.header ? c : 'Column ' + c} · {group.example[i] || '(empty)'}
                  </option>
                ))}
              </select>
              <span className="oi-cell" title={group.example[columns.indexOf(source)]}>
                {group.example[columns.indexOf(source)] || '—'}
              </span>
              <div>
                <span
                  title={manual ? 'Selected manually' : basis?.evidence}
                  className={'oi-confidence ' + (manual ? 'manual' : (basis?.confidence ?? ''))}
                >
                  {manual
                    ? source
                      ? 'Manual'
                      : 'Skipped'
                    : (basis?.confidence ?? (source ? 'Detected' : '—'))}
                </span>
                {showAll && !manual && basis?.evidence && <small>{basis.evidence}</small>}
              </div>
            </div>
          )
        })}
      </div>
      <div className="between">
        <small>
          * Required · Map an origin pair or a road node. Destination coordinates are optional as a pair.
        </small>
        <small>Pickups use the origin or node. Dropoffs use the destination when mapped.</small>
      </div>
      <FileSample group={group} />
    </div>
  )
}

export function DuplicateRules({ group, edit, patch }: GroupProps) {
  const mapping = { ...group.mapping, ...edit.mapping }
  const recommended = group.recommended?.deduplication ?? 'exact'
  const mode = edit.deduplication ?? recommended
  const custom: string[] = edit.dedup_fields ?? []
  return (
    <div className="oi-stack">
      <div className="between">
        <div>
          <h3>Duplicate handling</h3>
          <small>Only orders in the same group, source day and source platform are compared.</small>
          <small>
            {quantity(group.stats.duplicate_rows, 'exact repeat')} ·{' '}
            {quantity(group.stats.duplicate_ids, 'repeated ID')}
          </small>
        </div>
        <select
          className="oi-inline"
          aria-label="Deduplication"
          value={mode}
          onChange={(e) => patch({ deduplication: e.target.value })}
        >
          {Object.entries({
            exact: 'Exact rows',
            order_id: 'Order ID',
            none: 'Keep all rows',
            custom: 'Custom fields',
          }).map(([id, label]) => (
            <option key={id} value={id} disabled={id === 'order_id' && !mapping.order_id}>
              {label}
              {id === recommended ? ' · Recommended' : ''}
            </option>
          ))}
        </select>
      </div>
      {group.stats.conflicting_ids > 0 && (
        <p className="oi-notice">
          {quantity(group.stats.conflicting_ids, 'ID')}{' '}
          {group.stats.conflicting_ids === 1 ? 'occurs' : 'occur'} on distinct rows. Matching only the ID can
          discard valid orders.
        </p>
      )}
      {mode === 'custom' && (
        <div className="row wrap">
          {Object.keys(fields)
            .filter((k) => mapping[k])
            .map((k) => (
              <label key={k} className="oi-check">
                <input
                  type="checkbox"
                  checked={custom.includes(k)}
                  onChange={(e) =>
                    patch({ dedup_fields: e.target.checked ? [...custom, k] : custom.filter((v) => v !== k) })
                  }
                />
                {fields[k]}
              </label>
            ))}
        </div>
      )}
    </div>
  )
}

import { t } from './i18n'
import { useState } from 'react'
import { ChevronDown, RotateCcw } from 'lucide-react'
import type { Dict } from './api'
import { Button } from './ui'

export function quantity(count: number, singular: string) {
  return count.toLocaleString() + ' ' + t(singular + (count === 1 ? '' : 's'))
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
      <summary>
        {t('Source rows ·')} {quantity(group.columns.length, 'column')}
      </summary>
      <div className="scroll">
        <table className="grid-table">
          <thead>
            <tr>
              {group.columns.map((col: string) => (
                <th key={col}>{group.header ? col : t('Column ') + col}</th>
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
        {t('Header row')}
        <select
          value={edit.header == null ? 'auto' : String(edit.header)}
          onChange={(e) =>
            patch({ header: e.target.value === 'auto' ? undefined : e.target.value === 'true', mapping: {} })
          }
        >
          <option value="auto">{t('Auto detect')}</option>
          <option value="true">{t('Use column names')}</option>
          <option value="false">{t('No header · column numbers')}</option>
        </select>
      </label>
      <label>
        {t('Header / first data row')}
        <input
          type="number"
          min="1"
          step="1"
          value={edit.header_row ?? ''}
          placeholder={t('Auto')}
          onChange={(e) => patch({ header_row: e.target.value ? +e.target.value : undefined, mapping: {} })}
        />
      </label>
      <label>
        {t('Delimiter')}
        <select
          value={edit.delimiter ?? 'auto'}
          onChange={(e) => patch({ delimiter: e.target.value, mapping: {} })}
        >
          <option value="auto">{t('Auto detect')}</option>
          <option value=",">{t('Comma')}</option>
          <option value={'\t'}>{t('Tab')}</option>
          <option value=";">{t('Semicolon')}</option>
          <option value="|">{t('Pipe')}</option>
        </select>
      </label>
      <label>
        {t('Encoding')}
        <select
          value={edit.encoding ?? 'auto'}
          onChange={(e) => patch({ encoding: e.target.value, mapping: {} })}
        >
          <option value="auto">{t('Auto detect')}</option>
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
                group.header ? t('Header on row ') + f.header_row : t('Numbered columns'),
                f.encoding,
                f.delimiter === '\t' ? t('Tab') : f.delimiter && t('Separator “') + f.delimiter + '”',
                f.suggested_date && t('Suggested ') + f.suggested_date,
              ]
                .filter(Boolean)
                .join(' · ')}
            </small>
          </div>
        ))}
      </div>
      {sheets.length > 1 && (
        <div className="row wrap">
          <b>{t('Include sheets')}</b>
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
          {t('Time zone')}
          <input
            value={edit.timezone ?? group.timezone ?? 'Asia/Shanghai'}
            placeholder="Asia/Shanghai"
            onChange={(e) => patch({ timezone: e.target.value })}
          />
        </label>
        <label>
          {t('Time format')}
          <input
            list="oi-formats"
            placeholder={t('Auto detect')}
            value={edit.time_format ?? ''}
            onChange={(e) => patch({ time_format: e.target.value || undefined })}
          />
          <datalist id="oi-formats">
            <option value="auto">{t('Auto detect')}</option>
            <option value="unix_s">{t('Unix seconds')}</option>
            <option value="unix_ms">{t('Unix milliseconds')}</option>
            <option value="unix_us">{t('Unix microseconds')}</option>
            <option value="%H:%M:%S" />
            <option value="%Y-%m-%d %H:%M:%S" />
            <option value="%d/%m/%Y %H:%M" />
          </datalist>
        </label>
        <label>
          {t('Date source')}
          <select value={edit.date_source ?? 'auto'} onChange={(e) => patch({ date_source: e.target.value })}>
            <option value="auto">{t('Timestamp / mapped date')}</option>
            <option value="suggestion" disabled={!suggested}>
              {t('Use filename suggestions')}
            </option>
            <option value="manual">{t('Set one date')}</option>
          </select>
        </label>
        {edit.date_source === 'manual' ? (
          <label>
            {t('Source date')}
            <input
              type="date"
              required
              value={edit.date_value ?? ''}
              onChange={(e) => patch({ date_value: e.target.value })}
            />
          </label>
        ) : (
          <label>
            {t('Date format')}
            <input
              placeholder={t('Auto · e.g. %Y-%m-%d')}
              value={edit.date_format ?? ''}
              onChange={(e) => patch({ date_format: e.target.value || undefined })}
            />
          </label>
        )}
      </div>
      <small>
        {edit.date_source === 'manual' || edit.date_source === 'suggestion'
          ? t('The selected date replaces each arrival date, including dates in timestamps.')
          : group.mapping.date
            ? t('The mapped date takes precedence over the date in each timestamp.')
            : t('Clock-only arrivals share an undated pool unless you supply a date.')}{' '}
        {t('Use a Python strptime pattern for a custom format.')}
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
          {group.header ? t('Column names') : t('Column numbers')} · {columns.length} {t('detected')}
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
            {showAll ? t('Hide evidence') : t('Show evidence')}
          </Button>
          <Button variant="ghost" size="sm" type="button" onClick={() => patch({ mapping: {} })}>
            <RotateCcw /> {t('Reset mapping')}
          </Button>
        </div>
      </div>
      <div className="oi-mapping">
        <div className="oi-map-row oi-heading">
          <span>{t('Order field')}</span>
          <span>{t('Source column')}</span>
          <span>{t('First value')}</span>
          <span>{t('Mapping basis')}</span>
        </div>
        {Object.entries(fields).map(([field, title]) => {
          const source = mapping[field] ?? ''
          const basis = group.fields?.[field]
          const evidence = basis?.evidence?.startsWith('Recognized header ')
            ? t('Recognized header {{column}}.', { column: basis.column })
            : t(basis?.evidence)
          const manual = field in (edit.mapping ?? {})
          const required =
            field === 'arrival_time' || (!mapping.road_node_id && ['longitude', 'latitude'].includes(field))
          return (
            <div className="oi-map-row" key={field}>
              <label htmlFor={'oi-' + field}>
                {t(title)}
                {required && ' *'}
              </label>
              <select
                id={'oi-' + field}
                aria-label={t(title)}
                value={source}
                onChange={(e) => patch({ mapping: { ...edit.mapping, [field]: e.target.value } })}
              >
                <option value="">{required ? t('Select a column') : t('Unmapped')}</option>
                {columns.map((c, i) => (
                  <option key={c} value={c}>
                    {group.header ? c : t('Column ') + c} · {group.example[i] || t('(empty)')}
                  </option>
                ))}
              </select>
              <span className="oi-cell" title={group.example[columns.indexOf(source)]}>
                {group.example[columns.indexOf(source)] || '—'}
              </span>
              <div>
                <span
                  title={manual ? t('Selected manually') : evidence}
                  className={'oi-confidence ' + (manual ? 'manual' : (basis?.confidence ?? ''))}
                >
                  {manual
                    ? source
                      ? t('Manual')
                      : t('Skipped')
                    : basis?.confidence
                      ? t(basis.confidence)
                      : source
                        ? t('Detected')
                        : '—'}
                </span>
                {showAll && !manual && basis?.evidence && <small>{evidence}</small>}
              </div>
            </div>
          )
        })}
      </div>
      <div className="between">
        <small>
          {t(
            '* Required · Map an origin pair or a road node. Destination coordinates are optional as a pair.',
          )}
        </small>
        <small>{t('Pickups use the origin or node. Dropoffs use the destination when mapped.')}</small>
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
          <h3>{t('Duplicate handling')}</h3>
          <small>{t('Only orders in the same group, source day and source platform are compared.')}</small>
          <small>
            {quantity(group.stats.duplicate_rows, 'exact repeat')} ·{' '}
            {quantity(group.stats.duplicate_ids, 'repeated ID')}
          </small>
        </div>
        <select
          className="oi-inline"
          aria-label={t('Deduplication')}
          value={mode}
          onChange={(e) => patch({ deduplication: e.target.value })}
        >
          {Object.entries({
            exact: t('Exact rows'),
            order_id: t('Order ID'),
            none: t('Keep all rows'),
            custom: t('Custom fields'),
          }).map(([id, label]) => (
            <option key={id} value={id} disabled={id === 'order_id' && !mapping.order_id}>
              {label}
              {id === recommended ? t(' · Recommended') : ''}
            </option>
          ))}
        </select>
      </div>
      {group.stats.conflicting_ids > 0 && (
        <p className="oi-notice">
          {quantity(group.stats.conflicting_ids, 'ID')}{' '}
          {group.stats.conflicting_ids === 1 ? t('occurs') : t('occur')}{' '}
          {t('on distinct rows. Matching only the ID can discard valid orders.')}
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
                {t(fields[k])}
              </label>
            ))}
        </div>
      )}
    </div>
  )
}

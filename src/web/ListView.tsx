import { useEffect, useState } from 'react'
import type { Field, ListBlock } from '../shared/description.ts'
import type { Value } from '../shared/values.ts'
import { call, errorCode, type AppInfo, type RecordList } from './api.ts'
import { useLanguage } from './language.ts'

const isNumber = (field: Field) => field.type === 'whole_number' || field.type === 'decimal'

function Cell({ app, field, value }: { app: AppInfo; field: Field; value: Value | undefined }) {
  const { t, l, locale } = useLanguage()
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return t(value ? 'yes' : 'no')
  switch (field.type) {
    case 'choice': {
      const option = app.description.lists.find((x) => x.id === field.list)?.options.find((o) => o.code === value)
      return option ? l(option.label) : value
    }
    case 'date':
      return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`))
    case 'whole_number':
    case 'decimal':
      // Given as text, so that long numbers keep every digit.
      return new Intl.NumberFormat(locale, { minimumFractionDigits: field.decimals ?? 0, maximumFractionDigits: field.decimals ?? 0 })
        .format(value as `${number}`)
    default:
      return value
  }
}

export function ListView({ app, block, reload }: { app: AppInfo; block: ListBlock; reload: () => void }) {
  const { t, l } = useLanguage()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [list, setList] = useState<RecordList | null>(null)
  const [error, setError] = useState('')

  const { description, version } = app
  const type = description.contentTypes.find((x) => x.id === block.contentType)!
  const fields = block.columns.map((id) => type.fields.find((f) => f.id === id)!)
  const target = description.pages.find((p) => p.id === block.opens)
  const canAdd = block.actions.includes('add') && description.roles[0]?.rights[type.id]?.can.includes('add')

  useEffect(() => {
    let current = true
    const timer = setTimeout(async () => {
      try {
        const result = await call<RecordList>('GET', `lists/${block.id}?${new URLSearchParams({ search, page: String(page) })}`)
        if (!current) return
        setError('')
        setList(result)
        // A new version was published since the app was loaded.
        if (result.version !== version) reload()
      } catch (e) {
        if (!current) return
        setError(errorCode(e))
        if (errorCode(e) === 'not_signed_in' || errorCode(e) === 'not_found') reload()
      }
    }, search ? 200 : 0)
    return () => { current = false; clearTimeout(timer) }
  }, [block.id, search, page, version, reload])

  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1
  return (
    <section>
      {block.label && <h2 className="mb-3 text-lg font-medium">{l(block.label)}</h2>}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        {block.search.length > 0 && (
          <input type="search" aria-label={t('search')} placeholder={t('search')} value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1) }} className="input max-w-xs" />
        )}
        {canAdd && target && <a className="button primary ml-auto" href={`#/${target.key}/new`}>{t('add')}</a>}
      </div>
      {error && <p role="alert" className="notice mb-4">{t(error)}</p>}
      <div className="overflow-x-auto rounded-md border border-stone-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-stone-200 text-stone-600">
            <tr>{fields.map((f) => <th key={f.id} scope="col" className={`px-4 py-3 font-medium ${isNumber(f) ? 'text-right' : ''}`}>{l(f.label)}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {list?.records.map((record) => (
              <tr key={record.id} className="hover:bg-stone-50">
                {fields.map((f, i) => {
                  const cell = <Cell app={app} field={f} value={record.values[f.id]} />
                  return (
                    <td key={f.id} className={`max-w-md truncate px-4 py-3 ${isNumber(f) ? 'text-right tabular-nums' : ''}`}>
                      {i === 0 && target
                        ? <a className="font-medium text-teal-900 underline-offset-4 hover:underline" href={`#/${target.key}/${record.id}`}>
                            {record.values[f.id] === null ? t('open') : cell}
                          </a>
                        : cell}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {list?.total === 0 && <p className="px-4 py-6 text-sm text-stone-600">{t(search ? 'no_matches' : 'no_records')}</p>}
      </div>
      {pages > 1 && (
        <div className="mt-4 flex items-center gap-3 text-sm">
          <button className="button quiet" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('previous')}</button>
          <span>{page} / {pages}</span>
          <button className="button quiet" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t('next')}</button>
        </div>
      )}
    </section>
  )
}

import { useEffect, useState, type FormEvent } from 'react'
import type { Field, FormBlock, Page } from '../shared/description.ts'
import type { Value } from '../shared/values.ts'
import { ApiError, call, errorCode, type AppInfo, type AppRecord, type FieldErrors } from './api.ts'
import { useLanguage } from './language.ts'

type Values = { [fieldId: string]: Value }

function Input({ app, field, value, error, disabled, onChange }: {
  app: AppInfo; field: Field; value: Value; error: string | undefined; disabled: boolean; onChange: (value: Value) => void
}) {
  const { t, l } = useLanguage()
  const common = {
    id: field.id,
    disabled,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${field.id}-error` : field.help ? `${field.id}-help` : undefined,
  }
  const text = typeof value === 'string' ? value : ''
  const options = app.description.lists.find((x) => x.id === field.list)?.options ?? []

  let input
  if (field.type === 'yes_no') {
    input = <input {...common} type="checkbox" className="size-5 accent-teal-800" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
  } else if (field.type === 'long_text') {
    input = <textarea {...common} className="input" rows={4} value={text} onChange={(e) => onChange(e.target.value)} />
  } else if (field.type === 'choice') {
    input = (
      <select {...common} className="input" value={text} onChange={(e) => onChange(e.target.value)}>
        <option value="" />
        {options.map((o) => <option key={o.id} value={o.code}>{l(o.label)}</option>)}
      </select>
    )
  } else {
    const kinds: Partial<Record<Field['type'], string>> = { date: 'date', email: 'email', web_address: 'url' }
    input = (
      <input {...common} className="input" type={kinds[field.type] ?? 'text'} value={text} onChange={(e) => onChange(e.target.value)}
        inputMode={field.type === 'whole_number' ? 'numeric' : field.type === 'decimal' ? 'decimal' : undefined} />
    )
  }
  return (
    <div>
      <label htmlFor={field.id} className="mb-1 block text-sm font-medium">
        {l(field.label)}{field.required && field.type !== 'yes_no' && <span className="font-normal text-stone-500"> ({t('required_mark')})</span>}
      </label>
      {input}
      {field.help && <p id={`${field.id}-help`} className="mt-1 text-sm text-stone-600">{l(field.help)}</p>}
      {error && <p id={`${field.id}-error`} className="mt-1 text-sm text-red-700">{t(error)}</p>}
    </div>
  )
}

export function FormView({ app, page, block, record, reload }: {
  app: AppInfo; page: Page; block: FormBlock; record: string | undefined; reload: () => void
}) {
  const { t, l } = useLanguage()
  const { description } = app
  const type = description.contentTypes.find((x) => x.id === block.contentType)!
  const fields = block.inputs.map((id) => type.fields.find((f) => f.id === id)!)
  const rights = description.roles[0]?.rights[type.id]?.can ?? []
  const isNew = record === 'new'
  const writable = rights.includes(isNew ? 'add' : 'edit')
  const list = description.pages.find((p) => p.blocks.some((b) => b.type === 'list' && b.opens === page.id))
  const back = `#/${list?.key ?? ''}`

  const blank = (f: Field): Value => (f.default === undefined ? (f.type === 'yes_no' ? false : null) : typeof f.default === 'boolean' ? f.default : String(f.default))
  const [version, setVersion] = useState<number | null>(isNew ? 0 : null)
  const [saved, setSaved] = useState<Values>({})
  const [typed, setTyped] = useState<Values>({})
  const [errors, setErrors] = useState<FieldErrors>({})
  const [problem, setProblem] = useState(record ? '' : 'not_found')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!record || isNew) return
    let current = true
    call<AppRecord>('GET', `records/${type.id}/${record}`).then(
      (r) => { if (current) { setVersion(r.version); setSaved(r.values) } },
      (e) => { if (current) setProblem(errorCode(e)) },
    )
    return () => { current = false }
  }, [record, isNew, type.id])

  const valueOf = (f: Field) => typed[f.id] ?? saved[f.id] ?? (isNew ? blank(f) : null)

  async function run(work: () => Promise<unknown>) {
    setBusy(true)
    setProblem('')
    setErrors({})
    try {
      await work()
      location.hash = back
    } catch (e) {
      setProblem(errorCode(e))
      if (e instanceof ApiError) {
        setErrors(e.fields)
        if (e.code === 'app_changed' || e.code === 'not_signed_in') reload()
      }
    } finally {
      setBusy(false)
    }
  }
  function save(event: FormEvent) {
    event.preventDefault()
    // Only what was changed is sent, so values this form does not know about stay as they are.
    const known = Object.fromEntries(Object.entries(typed).filter(([id]) => fields.some((f) => f.id === id)))
    const all = Object.fromEntries(fields.map((f) => [f.id, valueOf(f)]))
    void run(() => isNew
      ? call('POST', `records/${type.id}`, { values: all })
      : call('PUT', `records/${type.id}/${record}`, { version, values: known }))
  }
  function remove() {
    if (confirm(t('confirm_delete'))) void run(() => call('DELETE', `records/${type.id}/${record}`))
  }

  if (version === null) return <p role={problem ? 'alert' : 'status'}>{t(problem || 'loading')}</p>
  return (
    <form onSubmit={save} noValidate className="max-w-xl space-y-5">
      {block.label && <h2 className="text-lg font-medium">{l(block.label)}</h2>}
      {problem && <p role="alert" className="notice">{t(problem)}</p>}
      {fields.map((f) => (
        <Input key={f.id} app={app} field={f} value={valueOf(f)} error={errors[f.id]} disabled={!writable || busy}
          onChange={(value) => setTyped({ ...typed, [f.id]: value })} />
      ))}
      <div className="flex items-center gap-3 pt-2">
        {writable && <button className="button primary" disabled={busy}>{t('save')}</button>}
        <a className="button quiet" href={back}>{t('cancel')}</a>
        {!isNew && rights.includes('delete') && <button type="button" className="button danger ml-auto" disabled={busy} onClick={remove}>{t('delete')}</button>}
      </div>
    </form>
  )
}

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { Menu } from '../shared/description.ts'
import { call, errorCode, type AppInfo } from './api.ts'
import { FormView } from './FormView.tsx'
import { Language, speak, useLanguage } from './language.ts'
import { ListView } from './ListView.tsx'
import './style.css'

function useRoute() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const update = () => setHash(location.hash)
    addEventListener('hashchange', update)
    return () => removeEventListener('hashchange', update)
  }, [])
  const [page = '', record] = hash.replace(/^#\/?/, '').split('/')
  return { page, record }
}

function SignIn({ onDone }: { onDone: () => void }) {
  const { t } = useLanguage()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    try {
      await call('POST', 'session', { email: form.get('email'), password: form.get('password') })
      onDone()
    } catch (e) {
      setError(errorCode(e))
      setBusy(false)
    }
  }
  return (
    <main className="mx-auto mt-24 max-w-sm px-6">
      <h1 className="mb-6 text-2xl font-semibold">{t('sign_in')}</h1>
      <form onSubmit={submit} className="space-y-4">
        <label className="block text-sm font-medium">{t('email')}
          <input className="input mt-1" name="email" type="email" autoComplete="username" required />
        </label>
        <label className="block text-sm font-medium">{t('password')}
          <input className="input mt-1" name="password" type="password" autoComplete="current-password" required />
        </label>
        {error && <p role="alert" className="notice">{t(error)}</p>}
        <button className="button primary" disabled={busy}>{t('sign_in')}</button>
      </form>
    </main>
  )
}

function MenuEntries({ entries, app, current }: { entries: Menu[]; app: AppInfo; current: string | undefined }) {
  const { l } = useLanguage()
  return entries.map((entry) => {
    if (entry.children) {
      return (
        <div key={entry.id} className="flex flex-wrap items-center gap-1 md:block md:space-y-1">
          <p className="px-3 py-2 text-sm text-stone-500">{l(entry.label)}</p>
          <MenuEntries entries={entry.children as Menu[]} app={app} current={current} />
        </div>
      )
    }
    const page = app.description.pages.find((p) => p.id === entry.page)!
    // The page of one record belongs to the menu entry whose list opens it.
    const active = page.id === current || page.blocks.some((b) => b.type === 'list' && b.opens === current)
    return (
      <a key={entry.id} href={`#/${page.key}`} aria-current={active ? 'page' : undefined}
        className="block rounded-md px-3 py-2 text-sm hover:bg-stone-200 aria-[current]:bg-teal-100 aria-[current]:font-medium aria-[current]:text-teal-950">
        {l(entry.label)}
      </a>
    )
  })
}

function Shell({ app, reload, onLanguage, onSignOut }: {
  app: AppInfo; reload: () => void; onLanguage: (language: string) => void; onSignOut: () => void
}) {
  const { language, t, l } = useLanguage()
  const route = useRoute()
  const { pages, menus, languages } = app.description
  const first = menus.flatMap((m) => m.page ?? m.children?.map((c) => c.page) ?? [])[0]
  const page = route.page ? pages.find((p) => p.key === route.page) : pages.find((p) => p.id === first)
  const title = page ? l(page.label) : l(app.description.app.label)

  useEffect(() => { document.title = title }, [title])

  const names = new Intl.DisplayNames([language], { type: 'language' })
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-stone-200 bg-white px-6 py-3">
        <strong className="font-semibold">{l(app.description.app.label)}</strong>
        <nav className="flex flex-wrap gap-1"><MenuEntries entries={menus.filter((m) => m.area === 'top')} app={app} current={page?.id} /></nav>
        <div className="ml-auto flex items-center gap-4 text-sm">
          <select aria-label={t('language')} value={language} onChange={(e) => onLanguage(e.target.value)} className="rounded-md bg-transparent py-1">
            {languages.available.map((code) => <option key={code} value={code}>{names.of(code)}</option>)}
          </select>
          <span className="hidden text-stone-600 sm:inline">{app.account.name}</span>
          <button className="underline-offset-4 hover:underline" onClick={onSignOut}>{t('sign_out')}</button>
        </div>
      </header>
      <div className="flex flex-1 flex-col md:flex-row">
        <nav aria-label={t('menu')} className="flex flex-wrap gap-1 border-stone-200 p-3 max-md:border-b md:block md:w-56 md:shrink-0 md:space-y-1 md:border-r">
          <MenuEntries entries={menus.filter((m) => m.area === 'side')} app={app} current={page?.id} />
        </nav>
        <main className="min-w-0 flex-1 px-6 py-8 md:px-10">
          <h1 className="mb-6 text-2xl font-semibold">{title}</h1>
          {!page && <p>{t(route.page ? 'not_found' : 'empty_app')}</p>}
          <div className="space-y-10">
            {page?.blocks.map((block) => block.type === 'list'
              ? <ListView key={block.id} app={app} block={block} reload={reload} />
              : <FormView key={`${block.id}/${route.record}`} app={app} page={page} block={block} record={route.record} reload={reload} />)}
          </div>
        </main>
      </div>
    </div>
  )
}

function Root() {
  const [app, setApp] = useState<AppInfo | null>(null)
  const [state, setState] = useState('loading')
  const [chosen, setChosen] = useState(() => localStorage.getItem('language') ?? navigator.language.slice(0, 2))

  const load = useCallback(async () => {
    try {
      setApp(await call<AppInfo>('GET', 'app'))
      setState('ready')
    } catch (e) {
      setState(errorCode(e))
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const languages = app?.description.languages
  const language = !languages || languages.available.includes(chosen) ? chosen : languages.default
  const words = speak(language, languages?.default ?? 'en')
  useEffect(() => { document.documentElement.lang = language }, [language])

  function choose(next: string) {
    localStorage.setItem('language', next)
    setChosen(next)
  }
  async function signOut() {
    await call('DELETE', 'session').catch(() => {})
    location.hash = ''
    setApp(null)
    await load()
  }

  return (
    <Language value={words}>
      {state === 'not_signed_in' ? <SignIn onDone={load} />
        : state !== 'ready' || !app ? <p role="status" className="p-6">{words.t(state)}</p>
        : <Shell app={app} reload={load} onLanguage={choose} onSignOut={signOut} />}
    </Language>
  )
}

createRoot(document.getElementById('root')!).render(<Root />)

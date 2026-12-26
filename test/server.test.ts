import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/server/app.ts'
import { createAccount } from '../src/server/auth.ts'
import type { Db } from '../src/server/db.ts'
import { customer, freshDatabase, mustApply, rows, starter } from './helpers.ts'

let db: Db
let app: FastifyInstance
let admin: string
let reader: string
const password = 'only-for-this-test'

async function signIn(email: string) {
  const response = await app.inject({ method: 'POST', url: '/api/session', payload: { email, password } })
  expect(response.statusCode).toBe(200)
  const cookie = response.headers['set-cookie'] as string
  expect(cookie).toMatch(/HttpOnly.*SameSite=Strict/)
  return cookie.split(';')[0]!
}
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: object, cookie = admin) {
  const response = await app.inject({ method, url: `/api/${path}`, headers: { cookie }, ...(body ? { payload: body } : {}) })
  return { status: response.statusCode, body: response.json() }
}
const add = (values: object, cookie?: string) => call('POST', 'records/typ_c1', { values }, cookie)

beforeAll(async () => {
  db = await freshDatabase()
  await mustApply(db, starter())
  await createAccount(db, { email: 'Admin@Example.com', name: 'Admin', role: 'rol_adm', password })
  await createAccount(db, { email: 'reader@example.com', name: 'Reader', role: 'rol_con', password })
  app = await buildApp(db)
  admin = await signIn('admin@example.com')
  reader = await signIn('reader@example.com')
})
beforeEach(() => rows(db, 'TRUNCATE app.client'))
afterAll(async () => {
  await app.close()
  await db.destroy()
})

describe('sign-in', () => {
  it('is needed for everything', async () => {
    for (const path of ['app', 'lists/blk_c1', 'records/typ_c1/x']) {
      expect(await call('GET', path, undefined, '')).toEqual({ status: 401, body: { error: 'not_signed_in' } })
    }
  })
  it('gives the same answer for a wrong password and an unknown email', async () => {
    for (const email of ['admin@example.com', 'nobody@example.com']) {
      expect(await call('POST', 'session', { email, password: 'wrong' })).toEqual({ status: 401, body: { error: 'wrong_credentials' } })
    }
  })
  it('ends on sign-out', async () => {
    const cookie = await signIn('admin@example.com')
    await call('DELETE', 'session', undefined, cookie)
    expect((await call('GET', 'app', undefined, cookie)).status).toBe(401)
  })
})

describe('records', () => {
  it('are added, listed, searched, edited and deleted', async () => {
    const { status, body } = await add({ fld_c1: 'Alpha', fld_c2: 'public', fld_c4: 'hello' })
    expect(status).toBe(201)
    await add({ fld_c1: '100% Beta' })
    const names = async (search: string) =>
      (await call('GET', `lists/blk_c1?search=${encodeURIComponent(search)}`)).body.records.map((r: any) => r.values.fld_c1)
    expect(await names('')).toEqual(['100% Beta', 'Alpha'])
    expect(await names('alph')).toEqual(['Alpha'])
    expect(await names('%')).toEqual(['100% Beta'])

    expect((await call('PUT', `records/typ_c1/${body.id}`, { version: 1, values: { fld_c1: 'Omega' } })).status).toBe(200)
    expect((await call('GET', `records/typ_c1/${body.id}`)).body).toEqual({
      id: body.id, version: 2, values: { fld_c1: 'Omega', fld_c2: 'public', fld_c3: null, fld_c4: 'hello' },
    })
    expect((await call('DELETE', `records/typ_c1/${body.id}`)).status).toBe(200)
    expect((await call('GET', `records/typ_c1/${body.id}`)).status).toBe(404)
  })

  it('are checked field by field', async () => {
    expect(await add({ fld_c2: 'nope', fld_c3: 'nope' })).toEqual({
      status: 422, body: { error: 'invalid_values', fields: { fld_c1: 'required', fld_c2: 'not_allowed', fld_c3: 'invalid' } },
    })
    await add({ fld_c1: 'Alpha' })
    expect((await add({ fld_c1: 'Alpha' })).body.fields).toEqual({ fld_c1: 'not_unique' })
  })

  it('warn the second person who saves the same one', async () => {
    const { body } = await add({ fld_c1: 'Alpha' })
    const save = () => call('PUT', `records/typ_c1/${body.id}`, { version: 1, values: { fld_c4: 'mine' } })
    expect((await save()).status).toBe(200)
    expect(await save()).toEqual({ status: 409, body: { error: 'changed_by_someone_else' } })
  })

  it('follow the rights of the role', async () => {
    const { body } = await add({ fld_c1: 'Alpha' })
    expect((await call('GET', 'lists/blk_c1', undefined, reader)).body.total).toBe(1)
    expect((await add({ fld_c1: 'Beta' }, reader)).status).toBe(403)
    expect((await call('PUT', `records/typ_c1/${body.id}`, { version: 1, values: {} }, reader)).status).toBe(403)
    expect((await call('DELETE', `records/typ_c1/${body.id}`, undefined, reader)).status).toBe(403)
  })
})

describe('a new version of the description', () => {
  it('reaches the running server, and an open form still saves', async () => {
    const { body } = await add({ fld_c1: 'Alpha', fld_c3: 'a@alpha.fr' })
    await mustApply(db, customer())

    const { body: now } = await call('GET', 'app')
    expect(now.version).toBe(2)
    expect(now.description.menus[0].label.en).toBe('Customers')
    expect(now.description.contentTypes[0].fields.map((f: any) => f.key)).toEqual(['name', 'sector', 'contact_email', 'since', 'active'])
    expect((await call('GET', 'lists/blk_c1')).body.records[0].values).toEqual({ fld_c1: 'Alpha', fld_c2: null, fld_c5: null, fld_c6: true })

    // The form was opened before the email column was renamed and the notes were removed.
    const save = (values: object) => call('PUT', `records/typ_c1/${body.id}`, { version: 1, values })
    expect(await save({ fld_c4: 'gone' })).toEqual({ status: 409, body: { error: 'app_changed' } })
    expect((await save({ fld_c3: 'b@alpha.fr' })).status).toBe(200)
    expect(await rows(db, 'SELECT contact_email FROM app.customer')).toEqual([{ contact_email: 'b@alpha.fr' }])
  })
})

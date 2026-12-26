import cookie from '@fastify/cookie'
import rateLimit from '@fastify/rate-limit'
import files from '@fastify/static'
import Fastify, { type FastifyRequest } from 'fastify'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { forRole } from '../shared/description.ts'
import { findAccount, SESSION_HOURS, signIn, signOut, type Account } from './auth.ts'
import { lockForUse, readLive, type Db, type Live } from './db.ts'
import { Records, RequestError } from './records.ts'

const COOKIE = 'omnitam_session'
const SCREENS = fileURLToPath(new URL('../../dist', import.meta.url))

const credentials = z.object({ email: z.string().max(320), password: z.string().max(1000) })
const listQuery = z.object({ search: z.string().max(200).default(''), page: z.coerce.number().int().min(1).max(1_000_000).default(1) })
const newRecord = z.object({ values: z.record(z.string(), z.unknown()) })
const editedRecord = newRecord.extend({ version: z.int().min(1).max(2 ** 31 - 1) })

export async function buildApp(db: Db, options: { trustProxy?: boolean; logger?: boolean } = {}) {
  const app = Fastify({ trustProxy: options.trustProxy ?? false, logger: options.logger ?? false })
  await app.register(cookie)
  await app.register(rateLimit, { global: false })

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff')
    reply.header('content-security-policy', "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'")
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store')
  })

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error instanceof RequestError) return reply.code(error.status).send({ error: error.code, fields: error.fields })
    if (error instanceof z.ZodError) return reply.code(400).send({ error: 'bad_request' })
    const status = error.statusCode ?? 500
    if (status >= 500) {
      request.log.error(error)
      return reply.code(500).send({ error: 'server_error' })
    }
    return reply.code(status).send({ error: status === 429 ? 'too_many_attempts' : 'bad_request' })
  })

  /** Runs a request as the signed-in person, against one version of the app from start to end. */
  async function use<T>(request: FastifyRequest, work: (records: Records, live: Live, account: Account) => Promise<T> | T): Promise<T> {
    const account = await findAccount(db, request.cookies[COOKIE])
    if (!account) throw new RequestError(401, 'not_signed_in')
    return db.transaction().execute(async (tx) => {
      await lockForUse(tx)
      const live = await readLive(tx)
      if (!live) throw new RequestError(503, 'nothing_published')
      return work(new Records(tx, live.description, account), live, account)
    })
  }

  app.post('/api/session', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { email, password } = credentials.parse(request.body)
    const token = await signIn(db, email, password)
    if (!token) throw new RequestError(401, 'wrong_credentials')
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'strict', secure: 'auto', maxAge: SESSION_HOURS * 3600 })
    return { ok: true }
  })

  app.delete('/api/session', async (request, reply) => {
    const token = request.cookies[COOKIE]
    if (token) await signOut(db, token)
    reply.clearCookie(COOKIE, { path: '/' })
    return { ok: true }
  })

  app.get('/api/app', (request) => use(request, (_, live, account) => ({
    version: live.number,
    account: { name: account.name, email: account.email },
    description: forRole(live.description, account.role),
  })))

  app.get<{ Params: { block: string } }>('/api/lists/:block', (request) => {
    const { search, page } = listQuery.parse(request.query)
    return use(request, async (records, live) => ({ version: live.number, ...(await records.list(request.params.block, search, page)) }))
  })

  type One = { Params: { type: string; id: string } }
  app.post<{ Params: { type: string } }>('/api/records/:type', async (request, reply) => {
    const { values } = newRecord.parse(request.body)
    const added = await use(request, (records) => records.add(request.params.type, values))
    return reply.code(201).send(added)
  })
  app.get<One>('/api/records/:type/:id', (request) => use(request, (records) => records.read(request.params.type, request.params.id)))
  app.put<One>('/api/records/:type/:id', async (request) => {
    const { version, values } = editedRecord.parse(request.body)
    await use(request, (records) => records.edit(request.params.type, request.params.id, version, values))
    return { ok: true }
  })
  app.delete<One>('/api/records/:type/:id', async (request) => {
    await use(request, (records) => records.remove(request.params.type, request.params.id))
    return { ok: true }
  })

  if (existsSync(SCREENS)) await app.register(files, { root: SCREENS })
  app.setNotFoundHandler((_, reply) => reply.code(404).send({ error: 'not_found' }))
  return app
}

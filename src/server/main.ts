import { buildApp } from './app.ts'
import { connect } from './db.ts'

const db = connect()
const app = await buildApp(db, { trustProxy: process.env.TRUST_PROXY === 'true', logger: true })
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? 3000) })

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close()
    await db.destroy()
  })
}

import { sql } from 'kysely'
import { readFileSync } from 'node:fs'
import type { Description, Field } from '../src/shared/description.ts'
import { connect, createSystemTables, type Db } from '../src/server/db.ts'
import { publish, type Answers } from '../src/server/publish.ts'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
/** Fresh copies, so that a test can change them freely. */
export const starter = (): Description => JSON.parse(read('../app/starter.json'))
export const customer = (): Description => JSON.parse(read('../examples/customer.json'))

/** An empty database with Omnitam's own tables. */
export async function freshDatabase(): Promise<Db> {
  const url = process.env.TEST_DATABASE_URL
  if (!url || !new URL(url).pathname.endsWith('_test')) {
    throw new Error('Set TEST_DATABASE_URL to a database whose name ends in _test. The tests erase it.')
  }
  const db = connect(url)
  await sql`SET client_min_messages = warning; DROP SCHEMA IF EXISTS app CASCADE; DROP SCHEMA IF EXISTS omnitam CASCADE`.execute(db)
  await createSystemTables(db)
  return db
}

export const apply = (db: Db, description: unknown, answers: Answers = {}) => publish(db, description, { apply: true, answers })

export async function mustApply(db: Db, description: unknown, answers: Answers = {}) {
  const report = await apply(db, description, answers)
  if (report.problems.length) throw new Error(report.problems.join('\n'))
  return report
}

export const fieldOf = (d: Description, id: string): Field => d.contentTypes.flatMap((t) => t.fields).find((f) => f.id === id)!

export async function columns(db: Db, table: string): Promise<Record<string, string>> {
  const { rows } = await sql<{ column_name: string; data_type: string }>`
    SELECT column_name, data_type FROM information_schema.columns
    WHERE table_schema = 'app' AND table_name = ${table} ORDER BY ordinal_position`.execute(db)
  return Object.fromEntries(rows.map((r) => [r.column_name, r.data_type]))
}

export async function rows(db: Db, query: string): Promise<Record<string, unknown>[]> {
  return (await sql<Record<string, unknown>>`${sql.raw(query)}`.execute(db)).rows
}

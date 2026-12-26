import { Kysely, PostgresDialect, sql, type Generated, type Transaction } from 'kysely'
import pg from 'pg'
import type { Description } from '../shared/description.ts'

/** Omnitam's own tables. The tables of the app itself live in the schema "app" and are only known at run time. */
interface Tables {
  'omnitam.version': { number: number; description: string; published_at: Generated<Date> }
  'omnitam.account': { id: Generated<string>; email: string; name: string; password: string; role: string }
  'omnitam.session': { token_hash: string; account_id: string; expires_at: Date }
}
export type Db = Kysely<Tables>
export type Tx = Transaction<Tables>

export function connect(url = process.env.DATABASE_URL): Db {
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.')
  const pool = new pg.Pool({
    connectionString: url,
    options: '-c datestyle=ISO -c timezone=UTC',
    types: {
      // Keep dates as they are stored: the default turns them into a moment in the local time zone.
      getTypeParser: (oid, format) =>
        oid === pg.types.builtins.DATE ? (v: string) => v : pg.types.getTypeParser(oid, format as 'text'),
    },
  })
  pool.on('error', (error) => console.error('Lost a database connection:', error.message))
  return new Kysely<Tables>({ dialect: new PostgresDialect({ pool }) })
}

/** Creates Omnitam's own tables when they are missing. */
export async function createSystemTables(db: Db): Promise<void> {
  await sql`
    CREATE SCHEMA IF NOT EXISTS omnitam;
    CREATE SCHEMA IF NOT EXISTS app;
    CREATE TABLE IF NOT EXISTS omnitam.version (
      number integer PRIMARY KEY,
      description jsonb NOT NULL,
      published_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS omnitam.account (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text NOT NULL UNIQUE CHECK (email = lower(email)),
      name text NOT NULL,
      password text NOT NULL,
      role text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS omnitam.session (
      token_hash text PRIMARY KEY,
      account_id uuid NOT NULL REFERENCES omnitam.account ON DELETE CASCADE,
      expires_at timestamptz NOT NULL
    );
  `.execute(db)
}

export interface Live { number: number; description: Description }

const PUBLISHING = sql.lit(7_300_141)
/** Held while records are read or saved, so that the tables cannot change in the middle. */
export const lockForUse = (tx: Tx) => sql`SELECT pg_advisory_xact_lock_shared(${PUBLISHING})`.execute(tx)
/** Held while publishing: waits for running requests, and makes new ones wait. */
export const lockForPublishing = (tx: Tx) => sql`SELECT pg_advisory_xact_lock(${PUBLISHING})`.execute(tx)

export async function readLive(tx: Tx): Promise<Live | null> {
  const row = await tx.selectFrom('omnitam.version').selectAll().orderBy('number', 'desc').limit(1).executeTakeFirst()
  // Every stored description was checked when it was published.
  return row ? { number: row.number, description: row.description as unknown as Description } : null
}

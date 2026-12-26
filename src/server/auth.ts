import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import { promisify } from 'node:util'
import type { Db } from './db.ts'

export interface Account { id: string; email: string; name: string; role: string }

export const SESSION_HOURS = 12
const derive = promisify<string, Buffer, number, ScryptOptions, Buffer>(scrypt)
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password.normalize('NFKC'), salt, 32, COST)
  return `${salt.toString('base64')}:${key.toString('base64')}`
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, key] = stored.split(':').map((part) => Buffer.from(part, 'base64'))
  return timingSafeEqual(await derive(password.normalize('NFKC'), salt!, 32, COST), key!)
}

export async function createAccount(db: Db, account: Omit<Account, 'id'> & { password: string }): Promise<void> {
  await db.insertInto('omnitam.account').values({
    ...account,
    email: account.email.trim().toLowerCase(),
    password: await hashPassword(account.password),
  }).execute()
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
let decoy: Promise<string> | undefined

/** Returns the token of a new session, or null when the email or password is wrong. */
export async function signIn(db: Db, email: string, password: string): Promise<string | null> {
  const account = await db.selectFrom('omnitam.account').select(['id', 'password'])
    .where('email', '=', email.trim().toLowerCase()).executeTakeFirst()
  // An unknown email takes as long as a wrong password, so the answer does not tell them apart.
  const valid = await verifyPassword(password, account?.password ?? (await (decoy ??= hashPassword(randomBytes(16).toString('hex')))))
  if (!account || !valid) return null

  const token = randomBytes(32).toString('base64url')
  await db.deleteFrom('omnitam.session').where('expires_at', '<', new Date()).execute()
  await db.insertInto('omnitam.session').values({
    token_hash: hashToken(token),
    account_id: account.id,
    expires_at: new Date(Date.now() + SESSION_HOURS * 3_600_000),
  }).execute()
  return token
}

export async function findAccount(db: Db, token: string | undefined): Promise<Account | null> {
  if (!token) return null
  const account = await db.selectFrom('omnitam.session as s').innerJoin('omnitam.account as a', 'a.id', 's.account_id')
    .select(['a.id', 'a.email', 'a.name', 'a.role'])
    .where('s.token_hash', '=', hashToken(token)).where('s.expires_at', '>', new Date())
    .executeTakeFirst()
  return account ?? null
}

export const signOut = (db: Db, token: string) =>
  db.deleteFrom('omnitam.session').where('token_hash', '=', hashToken(token)).execute()

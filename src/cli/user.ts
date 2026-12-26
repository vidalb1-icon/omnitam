import { randomBytes } from 'node:crypto'
import { parseArgs } from 'node:util'
import { ADMINISTRATOR } from '../shared/description.ts'
import { createAccount } from '../server/auth.ts'
import { connect, readLive } from '../server/db.ts'

const { values } = parseArgs({ options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' } } })
const { email, name } = values
if (!email?.includes('@') || !name) {
  console.error('Usage: npm run user:create -- --email you@example.com --name "Your name" [--role administrator]')
  process.exit(1)
}

const db = connect()
try {
  const live = await db.transaction().execute(readLive)
  if (!live) throw new Error('Run "npm run db:setup" first.')
  const roles = live.description.roles
  const role = roles.find((r) => (values.role ? r.key === values.role : r.id === ADMINISTRATOR))
  if (!role) throw new Error(`Unknown role. Choose one of: ${roles.map((r) => r.key).join(', ')}`)

  const password = randomBytes(12).toString('base64url')
  await createAccount(db, { email, name, role: role.id, password })
  console.log(`Created ${email} as ${role.key}.\nPassword, shown only once: ${password}`)
} catch (error) {
  const taken = (error as { code?: string }).code === '23505'
  console.error(taken ? `There is already an account for ${email}.` : (error as Error).message)
  process.exitCode = 1
} finally {
  await db.destroy()
}

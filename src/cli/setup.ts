import { readFile } from 'node:fs/promises'
import { connect, createSystemTables } from '../server/db.ts'
import { publish } from '../server/publish.ts'

const db = connect()
try {
  await createSystemTables(db)
  const { count } = await db.selectFrom('omnitam.version').select((q) => q.fn.countAll().as('count')).executeTakeFirstOrThrow()
  if (Number(count)) {
    console.log('The database is ready. The published app was left as it is.')
  } else {
    const starter = JSON.parse(await readFile(new URL('../../app/starter.json', import.meta.url), 'utf8'))
    const report = await publish(db, starter, { apply: true })
    if (!report.published) throw new Error(report.problems.join('\n'))
    console.log('The database is ready and the starter app is published as version 1.')
  }
} finally {
  await db.destroy()
}

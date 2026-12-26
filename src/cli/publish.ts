import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { connect } from '../server/db.ts'
import { publish } from '../server/publish.ts'

const USAGE = `Usage: npm run app:publish -- <description.json> [options]
Without --yes, this only shows what would change.

  --yes                 publish
  --fill field=value    value for records that have none in a required field
  --replace value=code  code that replaces a removed allowed value
  --erase id=number     confirm that this many values or records may be erased`

function pairs(entries: string[] = []): Record<string, string> {
  return Object.fromEntries(entries.map((entry) => {
    const at = entry.indexOf('=')
    if (at < 1) throw new Error(`"${entry}" must look like id=value`)
    return [entry.slice(0, at), entry.slice(at + 1)]
  }))
}

async function run() {
  const many = { type: 'string', multiple: true } as const
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { yes: { type: 'boolean' }, fill: many, replace: many, erase: many },
  })
  const [file] = positionals
  if (!file) throw new Error(USAGE)
  const description = JSON.parse(await readFile(file, 'utf8'))
  const erase = Object.fromEntries(Object.entries(pairs(values.erase)).map(([id, n]) => [id, Number(n)]))
  const answers = { fill: pairs(values.fill), replace: pairs(values.replace), erase }

  const db = connect()
  try {
    const report = await publish(db, description, { apply: values.yes ?? false, answers })
    if (!report.changes.length) return console.log('Nothing to change.')
    console.log(`Changes:\n${report.changes.map((c) => `  - ${c}`).join('\n')}`)
    if (report.problems.length) {
      console.error(`\nNot ready to publish:\n${report.problems.map((p) => `  - ${p}`).join('\n')}`)
      process.exitCode = 1
    } else {
      console.log(report.published ? `\nPublished as version ${report.published}.` : '\nNothing was changed yet. Add --yes to publish.')
    }
  } finally {
    await db.destroy()
  }
}

try {
  await run()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}

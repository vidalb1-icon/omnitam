import { sql, type RawBuilder } from 'kysely'
import { parseDescription, type ContentType, type Description, type Field } from '../shared/description.ts'
import { EMAIL, parseValue, WEB_ADDRESS, type Value } from '../shared/values.ts'
import { lockForPublishing, lockForUse, readLive, type Db, type Tx } from './db.ts'

/** What the administrator answers to the questions of a preview. */
export interface Answers {
  /** Field identity: value for the records that have none. */
  fill?: Record<string, string>
  /** Allowed value identity: code of the value that replaces it. */
  replace?: Record<string, string>
  /** Content type or field identity: number of records or values that may be erased. */
  erase?: Record<string, number>
}

export interface Report {
  /** Every change, in plain words. */
  changes: string[]
  /** Questions to answer and data to correct before publishing. */
  problems: string[]
  /** The new version number, or null when nothing was published. */
  published: number | null
}

type Sql = RawBuilder<unknown>
const table = (type: ContentType) => sql.table(`app.${type.key}`)
const col = (field: Field) => sql.ref(field.key)
const constraint = (field: Field, kind: string) => sql.ref(`${field.id}_${kind}`)
const codes = (field: Field, d: Description) => d.lists.find((l) => l.id === field.list)?.options.map((o) => o.code) ?? []
const codeList = (field: Field, d: Description) => sql.join(codes(field, d).map((c) => sql.lit(c)))
const quoted = (text: string) => `"${text}"`

function columnType(field: Field): Sql {
  switch (field.type) {
    case 'whole_number': return sql`bigint`
    case 'decimal': return sql`numeric(18, ${sql.lit(field.decimals ?? 0)})`
    case 'yes_no': return sql`boolean`
    case 'date': return sql`date`
    default: return sql`text`
  }
}

/** The stored value as trimmed text, or null when it is blank. */
const asText = (field: Field) => sql`nullif(btrim(${col(field)}::text), '')`

/** True for records whose value does not fit the new type of the field without losing something. */
function doesNotFit(old: Field, next: Field, d: Description): Sql {
  const text = asText(old)
  switch (next.type) {
    case 'whole_number':
      return sql`CASE WHEN ${text} ~ '^-?[0-9]+([.]0*)?$' THEN NOT pg_input_is_valid(split_part(${text}, '.', 1), 'bigint') ELSE true END`
    case 'decimal': {
      const type = sql.lit(`numeric(18,${next.decimals ?? 0})`)
      return sql`CASE WHEN ${text} ~ '^-?[0-9]+([.][0-9]+)?$' AND pg_input_is_valid(${text}, ${type})
        THEN round(${text}::numeric, ${sql.lit(next.decimals ?? 0)}) <> ${text}::numeric ELSE true END`
    }
    case 'yes_no': return sql`lower(${text}) NOT IN ('true', 'false', 'yes', 'no')`
    case 'date': return sql`CASE WHEN ${text} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN NOT pg_input_is_valid(${text}, 'date') ELSE true END`
    case 'email': return sql`${text} !~ ${sql.lit(EMAIL)}`
    case 'web_address': return sql`${text} !~* ${sql.lit(WEB_ADDRESS)}`
    case 'choice': return sql`${text} NOT IN (${codeList(next, d)})`
    default: return sql`false`
  }
}

function converted(old: Field, next: Field): Sql {
  const text = asText(old)
  switch (next.type) {
    case 'whole_number': return sql`split_part(${text}, '.', 1)::bigint`
    case 'decimal': return sql`${text}::${columnType(next)}`
    case 'yes_no': return sql`lower(${text})::boolean`
    case 'date': return sql`${text}::date`
    case 'text': case 'long_text': return sql`${col(old)}::text`
    default: return text
  }
}

async function count(tx: Tx, type: ContentType, where: Sql = sql`true`): Promise<number> {
  const { rows } = await sql<{ n: string }>`SELECT count(*) AS n FROM ${table(type)} WHERE ${where}`.execute(tx)
  return Number(rows[0]!.n)
}

/** Works out one publication: what changes, what stands in the way, and the statements to run. */
class Plan {
  changes: string[] = []
  problems: string[] = []
  // Statements run in this order, so that a freed name can be used again at once.
  drops: Sql[] = []
  frees: Sql[] = []
  renames: Sql[] = []
  creates: Sql[] = []
  alters: Sql[] = []

  tx: Tx
  live: Description | null
  next: Description
  answers: Answers

  constructor(tx: Tx, live: Description | null, next: Description, answers: Answers) {
    this.tx = tx
    this.live = live
    this.next = next
    this.answers = answers
  }

  statements = () => [...this.drops, ...this.frees, ...this.renames, ...this.creates, ...this.alters]

  confirmErase(id: string, found: number, what: string) {
    this.changes.push(`${what} will be erased for good`)
    if (found > (this.answers.erase?.[id] ?? 0)) this.problems.push(`${what} will be erased for good. Confirm with: --erase ${id}=${found}`)
  }

  async build() {
    const nextTypes = new Map(this.next.contentTypes.map((t) => [t.id, t]))
    for (const old of this.live?.contentTypes ?? []) {
      const type = nextTypes.get(old.id)
      if (type) {
        await this.changeType(old, type)
      } else {
        this.changes.push(`Remove the content type ${quoted(old.key)}`)
        const records = await count(this.tx, old)
        this.confirmErase(old.id, records, `${records} record(s) of ${quoted(old.key)}`)
        this.drops.push(sql`DROP TABLE ${table(old)}`)
      }
    }
    for (const type of this.next.contentTypes) {
      if (!this.live?.contentTypes.some((t) => t.id === type.id)) this.createType(type)
    }
    await this.checkRoles()
    this.compareScreens()
  }

  createType(type: ContentType) {
    this.changes.push(`Create the table ${quoted(type.key)} with ${type.fields.map((f) => f.key).join(', ')}`)
    this.creates.push(sql`CREATE TABLE ${table(type)} (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at timestamptz NOT NULL DEFAULT now(),
      created_by uuid,
      updated_at timestamptz NOT NULL DEFAULT now(),
      updated_by uuid,
      record_version integer NOT NULL DEFAULT 1
    )`)
    for (const field of type.fields) {
      this.creates.push(sql`ALTER TABLE ${table(type)} ADD COLUMN ${col(field)} ${columnType(field)}`)
      this.addRules(type, field)
    }
  }

  async changeType(old: ContentType, type: ContentType) {
    if (old.key !== type.key) {
      this.changes.push(`Rename the table ${quoted(old.key)} to ${quoted(type.key)}`)
      // Two steps, because two tables may swap names.
      this.frees.push(sql`ALTER TABLE ${table(old)} RENAME TO ${sql.ref(`renaming_${type.id}`)}`)
      this.renames.push(sql`ALTER TABLE ${sql.table(`app.renaming_${type.id}`)} RENAME TO ${sql.ref(type.key)}`)
    }
    for (const was of old.fields) {
      if (type.fields.some((f) => f.id === was.id)) continue
      const values = await count(this.tx, old, sql`${col(was)} IS NOT NULL`)
      this.changes.push(`Remove the column ${quoted(was.key)} from ${quoted(type.key)}`)
      this.confirmErase(was.id, values, `${values} value(s) of ${quoted(was.key)}`)
      this.drops.push(sql`ALTER TABLE ${table(old)} DROP COLUMN ${col(was)}`)
    }
    for (const field of type.fields) {
      const was = old.fields.find((f) => f.id === field.id)
      if (was) await this.changeField(old, type, was, field)
      else await this.addField(old, type, field)
    }
  }

  async addField(old: ContentType, type: ContentType, field: Field) {
    this.changes.push(`Add the column ${quoted(field.key)} to ${quoted(type.key)}`)
    this.creates.push(sql`ALTER TABLE ${table(type)} ADD COLUMN ${col(field)} ${columnType(field)}`)
    if (field.required) this.fillEmpty(type, field, await count(this.tx, old))
    this.addRules(type, field)
  }

  async changeField(oldType: ContentType, type: ContentType, was: Field, field: Field) {
    const live = this.live!
    if (was.key !== field.key) {
      this.changes.push(`Rename the column ${quoted(was.key)} of ${quoted(type.key)} to ${quoted(field.key)}`)
      // Runs before the tables are renamed.
      this.frees.unshift(sql`ALTER TABLE ${table(oldType)} RENAME COLUMN ${col(was)} TO ${sql.ref(`renaming_${field.id}`)}`)
      // Runs after the tables have their final names.
      this.creates.unshift(sql`ALTER TABLE ${table(type)} RENAME COLUMN ${sql.ref(`renaming_${field.id}`)} TO ${col(field)}`)
    }

    const retyped = was.type !== field.type || was.decimals !== field.decimals || was.list !== field.list
    const recoded = codes(was, live).join() !== codes(field, this.next).join()
    const settings = (f: Field) => JSON.stringify([f.required, f.unique, f.default])
    if (!retyped && !recoded && settings(was) === settings(field)) return

    const t = table(type)
    this.alters.push(sql`ALTER TABLE ${t}
      DROP CONSTRAINT IF EXISTS ${constraint(field, 'values')},
      DROP CONSTRAINT IF EXISTS ${constraint(field, 'format')},
      DROP CONSTRAINT IF EXISTS ${constraint(field, 'unique')},
      ALTER COLUMN ${col(field)} DROP DEFAULT,
      ALTER COLUMN ${col(field)} DROP NOT NULL`)

    if (retyped) {
      this.changes.push(`Change the type of ${quoted(field.key)} from ${was.type} to ${field.type}`)
      const misfits = await count(this.tx, oldType, sql`${asText(was)} IS NOT NULL AND (${doesNotFit(was, field, this.next)})`)
      if (misfits) this.problems.push(`${misfits} value(s) of ${quoted(field.key)} do not fit the new type. Correct them first`)
      this.alters.push(sql`ALTER TABLE ${t} ALTER COLUMN ${col(field)} TYPE ${columnType(field)} USING ${converted({ ...was, key: field.key }, field)}`)
    } else if (recoded) {
      await this.changeCodes(oldType, type, was, field)
    }

    if (field.required) {
      const blank = await count(this.tx, oldType, sql`${asText(was)} IS NULL`)
      if (!was.required) this.changes.push(`Make ${quoted(field.key)} required`)
      this.fillEmpty(type, field, blank)
    } else if (was.required) {
      this.changes.push(`Make ${quoted(field.key)} optional`)
    }

    if (field.unique && !was.unique) {
      this.changes.push(`Make ${quoted(field.key)} unique`)
      const { rows } = await sql<{ n: string }>`SELECT count(*) AS n FROM (
        SELECT 1 FROM ${table(oldType)} WHERE ${col(was)} IS NOT NULL GROUP BY ${col(was)} HAVING count(*) > 1) AS shared`.execute(this.tx)
      if (Number(rows[0]!.n)) this.problems.push(`${rows[0]!.n} value(s) of ${quoted(field.key)} are shared by several records. Correct them first`)
    } else if (was.unique && !field.unique) {
      this.changes.push(`Stop requiring ${quoted(field.key)} to be unique`)
    }
    if (was.default !== field.default) this.changes.push(`Change the default value of ${quoted(field.key)}`)
    this.addRules(type, field)
  }

  /** Allowed values were added, removed or given another code. */
  async changeCodes(oldType: ContentType, type: ContentType, was: Field, field: Field) {
    this.changes.push(`Change the allowed values of ${quoted(field.key)}`)
    const before = this.live!.lists.find((l) => l.id === was.list)!.options
    const after = this.next.lists.find((l) => l.id === field.list)!.options
    const moves: [string, string][] = []
    for (const option of before) {
      const same = after.find((o) => o.id === option.id)
      if (same) {
        if (same.code !== option.code) moves.push([option.code, same.code])
        continue
      }
      const used = await count(this.tx, oldType, sql`${col(was)} = ${option.code}`)
      if (!used) continue
      const code = this.answers.replace?.[option.id]
      if (code !== undefined && after.some((o) => o.code === code)) {
        this.changes.push(`Replace ${quoted(option.code)} with ${quoted(code)} in ${used} record(s)`)
        moves.push([option.code, code])
      } else {
        this.problems.push(`${used} record(s) use the removed value ${quoted(option.code)}. Choose another with: --replace ${option.id}=<code>, one of ${after.map((o) => o.code).join(', ')}`)
      }
    }
    if (!moves.length) return
    // One statement, because two values may swap codes.
    this.alters.push(sql`UPDATE ${table(type)}
      SET ${col(field)} = CASE ${col(field)} ${sql.join(moves.map(([from, to]) => sql`WHEN ${from} THEN ${to}`), sql` `)} END
      WHERE ${col(field)} IN (${sql.join(moves.map(([from]) => from))})`)
  }

  /** A required field needs a value in the records that have none. */
  fillEmpty(type: ContentType, field: Field, empty: number) {
    if (!empty) return
    const parsed = parseValue(field, this.next.lists, this.answers.fill?.[field.id] ?? field.default)
    if ('error' in parsed) {
      const given = this.answers.fill?.[field.id] !== undefined
      this.problems.push(`${empty} record(s) have no value for the required ${quoted(field.key)}. ${given ? 'The value given is not valid. ' : ''}Choose one with: --fill ${field.id}=<value>`)
      return
    }
    if (field.unique && empty > 1) {
      this.problems.push(`${quoted(field.key)} is unique, so ${empty} records cannot all get the same value. Add it as optional first`)
      return
    }
    this.changes.push(`Set ${quoted(field.key)} to ${quoted(String(parsed.value))} in ${empty} record(s)`)
    this.alters.push(sql`UPDATE ${table(type)} SET ${col(field)} = ${this.literal(field, parsed.value)} WHERE nullif(btrim(${col(field)}::text), '') IS NULL`)
  }

  literal = (field: Field, value: Value): Sql => sql`${sql.lit(value === null ? null : String(value))}::${columnType(field)}`

  /** The rules PostgreSQL enforces itself. They are named after the identity, so a rename leaves them alone. */
  addRules(type: ContentType, field: Field) {
    const t = table(type)
    const c = col(field)
    if (field.required) this.alters.push(sql`ALTER TABLE ${t} ALTER COLUMN ${c} SET NOT NULL`)
    if (field.default !== undefined) {
      const parsed = parseValue(field, this.next.lists, field.default)
      if ('value' in parsed) this.alters.push(sql`ALTER TABLE ${t} ALTER COLUMN ${c} SET DEFAULT ${this.literal(field, parsed.value)}`)
    }
    if (field.unique) this.alters.push(sql`ALTER TABLE ${t} ADD CONSTRAINT ${constraint(field, 'unique')} UNIQUE (${c})`)
    if (field.type === 'choice') this.alters.push(sql`ALTER TABLE ${t} ADD CONSTRAINT ${constraint(field, 'values')} CHECK (${c} IN (${codeList(field, this.next)}))`)
    if (field.type === 'email') this.alters.push(sql`ALTER TABLE ${t} ADD CONSTRAINT ${constraint(field, 'format')} CHECK (${c} ~ ${sql.lit(EMAIL)})`)
    if (field.type === 'web_address') this.alters.push(sql`ALTER TABLE ${t} ADD CONSTRAINT ${constraint(field, 'format')} CHECK (${c} ~* ${sql.lit(WEB_ADDRESS)})`)
  }

  async checkRoles() {
    const kept = this.next.roles.map((r) => r.id)
    const orphans = await this.tx.selectFrom('omnitam.account').select('email').where('role', 'not in', kept).execute()
    if (orphans.length) this.problems.push(`${orphans.length} account(s) have a role that no longer exists. Give them another role first`)
  }

  /** Everything that has no effect on the database. */
  compareScreens() {
    const parts = {
      'name of the app': (d: Description) => d.app,
      languages: (d: Description) => d.languages,
      pages: (d: Description) => d.pages,
      menus: (d: Description) => d.menus,
      'roles and rights': (d: Description) => d.roles,
      'display names': (d: Description) => [
        d.contentTypes.map((t) => [t.id, t.label, t.labelPlural, t.titleField, t.fields.map((f) => [f.id, f.label, f.help])]),
        d.lists.map((l) => [l.key, l.label, l.options.map((o) => [o.id, o.label])]),
      ],
    }
    for (const [name, part] of Object.entries(parts)) {
      if (this.live && !same(part(this.live), part(this.next))) this.changes.push(`Update the ${name}`)
    }
  }
}

/** Compares two JSON values. The order of names in an object does not count, because jsonb does not keep it. */
function same(a: unknown, b: unknown): boolean {
  const sorted = (_: string, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v
  return JSON.stringify(a, sorted) === JSON.stringify(b, sorted)
}

/**
 * Previews or publishes a description. Everything happens in one transaction: either the tables and the
 * new version are saved together, or nothing changes.
 */
export async function publish(db: Db, input: unknown, options: { apply: boolean; answers?: Answers }): Promise<Report> {
  const next = parseDescription(input)
  let changes: string[] = []
  try {
    return await db.transaction().execute(async (tx) => {
      await (options.apply ? lockForPublishing(tx) : lockForUse(tx))
      const live = await readLive(tx)
      if (options.apply && live) {
        // Keeps out other programs too, so the checks stay true until the end.
        await sql`SET LOCAL lock_timeout = '10s'`.execute(tx)
        for (const type of live.description.contentTypes) await sql`LOCK TABLE ${table(type)} IN ACCESS EXCLUSIVE MODE`.execute(tx)
      }
      const plan = new Plan(tx, live?.description ?? null, next, options.answers ?? {})
      await plan.build()
      changes = plan.changes
      const report: Report = { changes, problems: plan.problems, published: null }
      if (!options.apply || plan.problems.length || (live && same(live.description, next))) return report

      for (const statement of plan.statements()) await statement.execute(tx)
      const number = (live?.number ?? 0) + 1
      await tx.insertInto('omnitam.version').values({ number, description: JSON.stringify(next) }).execute()
      return { ...report, published: number }
    })
  } catch (error) {
    // PostgreSQL refused a step (SQLSTATE class 23: a rule is broken, 22: a value does not fit) and undid them all.
    const code = (error as { code?: unknown }).code
    if (typeof code !== 'string' || !/^2[23]...$/.test(code)) throw error
    return { changes, problems: [`Nothing was changed, because PostgreSQL refused a step: ${(error as Error).message}`], published: null }
  }
}

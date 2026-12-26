import { sql } from 'kysely'
import { can, type ContentType, type Description, type Field, type ListBlock, type Right } from '../shared/description.ts'
import { parseValue, type Value, type ValueError } from '../shared/values.ts'
import type { Account } from './auth.ts'
import type { Tx } from './db.ts'

/** Values are named by field identity, so a form left open survives a renamed column. */
export interface AppRecord { id: string; version: number; values: { [fieldId: string]: Value } }
export type FieldErrors = { [fieldId: string]: ValueError | 'not_unique' }

export class RequestError extends Error {
  status: number
  code: string
  fields: FieldErrors | undefined
  constructor(status: number, code: string, fields?: FieldErrors) {
    super(code)
    this.status = status
    this.code = code
    this.fields = fields
  }
}

export const PAGE_SIZE = 50
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Reads and saves records as one person, within their rights. */
export class Records {
  tx: Tx
  app: Description
  account: Account

  constructor(tx: Tx, app: Description, account: Account) {
    this.tx = tx
    this.app = app
    this.account = account
  }

  private type(typeId: string, right: Right): ContentType {
    const type = this.app.contentTypes.find((t) => t.id === typeId)
    if (!type || !can(this.app, this.account.role, typeId, 'see')) throw new RequestError(404, 'not_found')
    if (!can(this.app, this.account.role, typeId, right)) throw new RequestError(403, 'forbidden')
    return type
  }

  private select(fields: Field[]) {
    // Text keeps the exact digits of numbers; yes/no is the only other kind of value.
    const columns = fields.map((f) => sql`${f.type === 'yes_no' ? sql.ref(f.key) : sql`${sql.ref(f.key)}::text`} AS ${sql.ref(f.id)}`)
    return sql.join([sql`id AS "@id"`, sql`record_version AS "@version"`, ...columns])
  }

  private toRecord = ({ '@id': id, '@version': version, ...values }: Record<string, unknown>): AppRecord =>
    ({ id: id as string, version: version as number, values: values as AppRecord['values'] })

  async list(blockId: string, search: string, page: number) {
    const block = this.app.pages.flatMap((p) => p.blocks).find((b): b is ListBlock => b.id === blockId && b.type === 'list')
    if (!block) throw new RequestError(404, 'not_found')
    const type = this.type(block.contentType, 'see')
    const field = (id: string) => type.fields.find((f) => f.id === id)!

    const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`
    const where = search && block.search.length
      ? sql`(${sql.join(block.search.map((id) => sql`${sql.ref(field(id).key)}::text ILIKE ${pattern}`), sql` OR `)})`
      : sql`true`
    const order = sql.join([
      // "t." because a bare name would mean the text shown, and numbers would sort as text.
      ...block.sort.map(([id, way]) => sql`${sql.ref(`t.${field(id).key}`)} ${sql.raw(way === 'desc' ? 'DESC NULLS LAST' : 'ASC')}`),
      sql`t.created_at`, sql`t.id`,
    ])
    const from = sql`${sql.table(`app.${type.key}`)} AS t`
    const total = await sql<{ n: string }>`SELECT count(*) AS n FROM ${from} WHERE ${where}`.execute(this.tx)
    const { rows } = await sql<Record<string, unknown>>`
      SELECT ${this.select(block.columns.map(field))} FROM ${from} WHERE ${where}
      ORDER BY ${order} LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`.execute(this.tx)
    return { total: Number(total.rows[0]!.n), pageSize: PAGE_SIZE, records: rows.map(this.toRecord) }
  }

  async read(typeId: string, id: string): Promise<AppRecord> {
    const type = this.type(typeId, 'see')
    const { rows } = await sql<Record<string, unknown>>`
      SELECT ${this.select(type.fields)} FROM ${sql.table(`app.${type.key}`)} WHERE id = ${this.uuid(id)}`.execute(this.tx)
    if (!rows[0]) throw new RequestError(404, 'not_found')
    return this.toRecord(rows[0])
  }

  async add(typeId: string, input: Record<string, unknown>): Promise<{ id: string }> {
    const type = this.type(typeId, 'add')
    // A required field that the form does not show gets its default value, or is reported as missing.
    const missing = type.fields.filter((f) => f.required && !(f.id in input))
    const values = this.parse(type, { ...Object.fromEntries(missing.map((f) => [f.id, f.default])), ...input })
    const columns = [...values.map(([f]) => sql.ref(f.key)), sql.ref('created_by'), sql.ref('updated_by')]
    const { rows } = await this.saving(type, () => sql<{ id: string }>`
      INSERT INTO ${sql.table(`app.${type.key}`)} (${sql.join(columns)})
      VALUES (${sql.join([...values.map(([, v]) => v), this.account.id, this.account.id])}) RETURNING id`.execute(this.tx))
    return rows[0]!
  }

  async edit(typeId: string, id: string, version: number, input: Record<string, unknown>): Promise<void> {
    const type = this.type(typeId, 'edit')
    const changes = [
      ...this.parse(type, input).map(([f, v]) => sql`${sql.ref(f.key)} = ${v}`),
      sql`updated_at = now()`, sql`updated_by = ${this.account.id}`, sql`record_version = record_version + 1`,
    ]
    const result = await this.saving(type, () => sql`
      UPDATE ${sql.table(`app.${type.key}`)} SET ${sql.join(changes)}
      WHERE id = ${this.uuid(id)} AND record_version = ${version}`.execute(this.tx))
    if (!result.numAffectedRows) {
      await this.read(typeId, id) // Not found, unless someone else saved it first.
      throw new RequestError(409, 'changed_by_someone_else')
    }
  }

  async remove(typeId: string, id: string): Promise<void> {
    const type = this.type(typeId, 'delete')
    const result = await sql`DELETE FROM ${sql.table(`app.${type.key}`)} WHERE id = ${this.uuid(id)}`.execute(this.tx)
    if (!result.numAffectedRows) throw new RequestError(404, 'not_found')
  }

  private uuid(id: string) {
    if (!UUID.test(id)) throw new RequestError(404, 'not_found')
    return id
  }

  private parse(type: ContentType, input: Record<string, unknown>): [Field, Value][] {
    const errors: FieldErrors = {}
    const values: [Field, Value][] = []
    for (const [id, raw] of Object.entries(input)) {
      const field = type.fields.find((f) => f.id === id)
      // The form was opened before a publication that removed this field.
      if (!field) throw new RequestError(409, 'app_changed')
      const parsed = parseValue(field, this.app.lists, raw)
      if ('error' in parsed) errors[id] = parsed.error
      else values.push([field, parsed.value])
    }
    if (Object.keys(errors).length) throw new RequestError(422, 'invalid_values', errors)
    return values
  }

  private async saving<T>(type: ContentType, save: () => Promise<T>): Promise<T> {
    try {
      return await save()
    } catch (error) {
      const { code, constraint } = error as { code?: string; constraint?: string }
      const field = type.fields.find((f) => constraint === `${f.id}_unique`)
      if (code === '23505' && field) throw new RequestError(422, 'invalid_values', { [field.id]: 'not_unique' })
      throw error
    }
  }
}

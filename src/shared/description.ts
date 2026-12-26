import { z } from 'zod'
import { parseValue } from './values.ts'

/**
 * The description of an app: its content types, pages, menus and roles.
 *
 * It follows the format of the standard model design. Objects are strict, so a part of the design
 * that this version cannot run yet (relations, charts, filters...) is refused, never ignored.
 */

// Identities never change; names used in the database can. Both end up in SQL identifiers.
const id = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'must be lower-case letters, digits and _, at most 40')
const key = z.string().regex(/^[a-z][a-z0-9_]{0,49}$/, 'must be lower-case letters, digits and _, at most 50')
const label = z.record(z.string(), z.string().trim().min(1))
const origin = z.enum(['template', 'app']).optional()

const option = z.strictObject({ id, code: key, label })
const list = z.strictObject({ id, key, label, options: z.array(option).min(1) })

export const FIELD_TYPES = [
  'text', 'long_text', 'email', 'web_address', 'whole_number', 'decimal', 'yes_no', 'date', 'choice',
] as const

const field = z.strictObject({
  id,
  key,
  label,
  help: label.optional(),
  type: z.enum(FIELD_TYPES),
  list: id.optional(),
  decimals: z.int().min(0).max(10).optional(),
  required: z.boolean().default(false),
  unique: z.boolean().default(false),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
})

const contentType = z.strictObject({
  id,
  key,
  label,
  labelPlural: label,
  origin,
  storage: z.literal('managed'),
  titleField: id,
  fields: z.array(field).min(1),
})

const listBlock = z.strictObject({
  id,
  type: z.literal('list'),
  label: label.optional(),
  contentType: id,
  columns: z.array(id).min(1),
  search: z.array(id).default([]),
  sort: z.array(z.tuple([id, z.enum(['asc', 'desc'])])).default([]),
  opens: id.optional(),
  actions: z.array(z.enum(['add'])).default([]),
})

const formBlock = z.strictObject({
  id,
  type: z.literal('form'),
  label: label.optional(),
  contentType: id,
  inputs: z.array(id).min(1),
})

const page = z.strictObject({
  id,
  key,
  label,
  origin,
  source: id.nullable(),
  record: id.optional(),
  blocks: z.array(z.discriminatedUnion('type', [listBlock, formBlock])),
})

const visibleTo = z.union([z.literal('all'), z.array(id)])
const menuEntry = z.strictObject({ id, label, page: id, roles: visibleTo })
const menu = z.strictObject({
  id,
  label,
  area: z.enum(['side', 'top']).default('side'),
  roles: visibleTo,
  page: id.optional(),
  children: z.array(menuEntry).optional(),
})

const role = z.strictObject({
  id,
  key,
  label,
  origin,
  buildApp: z.enum(['none', 'edit', 'publish']),
  rights: z.record(id, z.strictObject({
    can: z.array(z.enum(['see', 'add', 'edit', 'delete'])),
    restrictedBy: z.array(z.never('is not supported yet')).default([]),
  })),
})

const notYet = z.array(z.never('is not supported yet')).default([])

const schema = z.strictObject({
  formatVersion: z.literal(1),
  app: z.strictObject({ id, key, label }),
  languages: z.strictObject({ default: z.string(), available: z.array(z.string()).min(1) }),
  lists: z.array(list).default([]),
  contentTypes: z.array(contentType),
  databaseViews: notYet,
  relations: notYet,
  pages: z.array(page),
  menus: z.array(menu),
  structures: notYet,
  roles: z.array(role),
})

export type Description = z.infer<typeof schema>
export type ContentType = z.infer<typeof contentType>
export type Field = z.infer<typeof field>
export type ChoiceList = z.infer<typeof list>
export type Page = z.infer<typeof page>
export type ListBlock = z.infer<typeof listBlock>
export type FormBlock = z.infer<typeof formBlock>
export type Menu = z.infer<typeof menu>
export type Role = z.infer<typeof role>
export type Right = Role['rights'][string]['can'][number]
export type Label = z.infer<typeof label>

export const ADMINISTRATOR = 'rol_adm'
/** Columns that Omnitam adds to every table. */
export const SYSTEM_COLUMNS = ['id', 'created_at', 'created_by', 'updated_at', 'updated_by', 'record_version']

export class DescriptionError extends Error {
  problems: string[]
  constructor(problems: string[]) {
    super(`The app description has ${problems.length} problem(s):\n- ${problems.join('\n- ')}`)
    this.problems = problems
  }
}

/** Checks a description and fills in its default settings. Throws a DescriptionError listing every problem. */
export function parseDescription(input: unknown): Description {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new DescriptionError(result.error.issues.map((i) => `${i.path.join('.') || 'description'}: ${i.message}`))
  }
  const problems = findProblems(result.data)
  if (problems.length) throw new DescriptionError(problems)
  return result.data
}

/** Problems that the shape alone cannot show: duplicates and references that lead nowhere. */
function findProblems(d: Description): string[] {
  const problems: string[] = []
  const check = (ok: unknown, message: string) => { if (!ok) problems.push(message) }

  const seen = new Set<string>()
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') {
      for (const [name, child] of Object.entries(value)) {
        if (name === 'id' && typeof child === 'string') {
          check(!seen.has(child), `the identity ${child} is used twice`)
          seen.add(child)
        } else if (name === 'label' || name === 'labelPlural' || name === 'help') {
          if (child) check((child as Label)[d.languages.default], `${(value as { id: string }).id}: ${name} has no text in the default language`)
        } else walk(child)
      }
    }
  }
  walk(d)

  const unique = (what: string, keys: string[]) => {
    for (const k of new Set(keys.filter((k, i) => keys.indexOf(k) !== i))) problems.push(`${what} "${k}" is used twice`)
  }
  check(d.languages.available.includes(d.languages.default), 'the default language is not one of the available languages')
  unique('the table name', d.contentTypes.map((t) => t.key))
  unique('the page name', d.pages.map((p) => p.key))
  unique('the role name', d.roles.map((r) => r.key))

  for (const l of d.lists) unique(`${l.id}: the code`, l.options.map((o) => o.code))

  for (const t of d.contentTypes) {
    unique(`${t.id}: the column name`, t.fields.map((f) => f.key))
    check(t.fields.some((f) => f.id === t.titleField), `${t.id}: the title field ${t.titleField} does not exist`)
    for (const f of t.fields) {
      check(!SYSTEM_COLUMNS.includes(f.key), `${f.id}: the column name "${f.key}" is reserved`)
      const choices = d.lists.find((l) => l.id === f.list)
      if (f.type === 'choice') check(choices, `${f.id}: a choice needs an existing list of allowed values`)
      else check(!f.list, `${f.id}: only a choice can have a list`)
      if (f.type === 'decimal') check(f.decimals !== undefined, `${f.id}: a decimal needs its number of decimals`)
      else check(f.decimals === undefined, `${f.id}: only a decimal can have decimals`)
      if (f.default !== undefined && (f.type !== 'choice' || choices)) {
        const parsed = parseValue(f, d.lists, f.default)
        check('value' in parsed && parsed.value !== null, `${f.id}: the default value is not valid`)
      }
    }
  }

  for (const p of d.pages) {
    const type = (ref: string) => d.contentTypes.find((t) => t.id === ref)
    if (p.source) check(type(p.source), `${p.id}: the main table ${p.source} does not exist`)
    if (p.record) check(type(p.record), `${p.id}: the content type ${p.record} does not exist`)
    for (const b of p.blocks) {
      const t = type(b.contentType)
      if (!t) {
        problems.push(`${b.id}: the content type ${b.contentType} does not exist`)
        continue
      }
      const used = b.type === 'list' ? [...b.columns, ...b.search, ...b.sort.map(([f]) => f)] : b.inputs
      for (const ref of new Set(used)) {
        check(t.fields.some((f) => f.id === ref), `${b.id}: the field ${ref} does not exist in ${t.key}`)
      }
      if (b.type === 'list') {
        unique(`${b.id}: the column`, b.columns)
        const target = d.pages.find((x) => x.id === b.opens)
        if (b.opens) check(target?.record === t.id, `${b.id}: ${b.opens} is not a page for one ${t.key}`)
        if (b.actions.includes('add')) check(b.opens, `${b.id}: adding records needs a page to open`)
      } else {
        unique(`${b.id}: the input`, b.inputs)
        check(p.record === t.id, `${b.id}: a form needs a page whose record is ${t.id}`)
      }
    }
  }

  const checkMenu = (m: { id: string; page?: string | undefined; roles: 'all' | string[] }) => {
    if (m.page) {
      const target = d.pages.find((p) => p.id === m.page)
      check(target, `${m.id}: the page ${m.page} does not exist`)
      check(!target?.record, `${m.id}: a menu cannot open the page of a single record`)
    }
    if (m.roles !== 'all') for (const r of m.roles) check(d.roles.some((x) => x.id === r), `${m.id}: the role ${r} does not exist`)
  }
  for (const m of d.menus) {
    check(!!m.page !== !!m.children, `${m.id}: a menu entry either opens a page or holds other entries`)
    checkMenu(m)
    m.children?.forEach(checkMenu)
  }

  check(d.roles.find((r) => r.id === ADMINISTRATOR)?.buildApp === 'publish', `the role ${ADMINISTRATOR} must exist and be able to publish`)
  for (const r of d.roles) {
    for (const ref of Object.keys(r.rights)) check(d.contentTypes.some((t) => t.id === ref), `${r.id}: the content type ${ref} does not exist`)
  }
  return problems
}

export const can = (d: Description, roleId: string, typeId: string, right: Right): boolean =>
  d.roles.find((r) => r.id === roleId)?.rights[typeId]?.can.includes(right) ?? false

/** The part of the description that one role may know about. */
export function forRole(d: Description, roleId: string): Description {
  const contentTypes = d.contentTypes.filter((t) => can(d, roleId, t.id, 'see'))
  const visibleType = (ref: string) => contentTypes.some((t) => t.id === ref)
  const pages = d.pages
    .filter((p) => (!p.source || visibleType(p.source)) && (!p.record || visibleType(p.record)))
    .map((p) => ({ ...p, blocks: p.blocks.filter((b) => visibleType(b.contentType)) }))
  const shown = (m: { page?: string | undefined; roles: 'all' | string[] }) =>
    (m.roles === 'all' || m.roles.includes(roleId)) && (!m.page || pages.some((p) => p.id === m.page))
  const listsInUse = new Set(contentTypes.flatMap((t) => t.fields.map((f) => f.list)))
  return {
    ...d,
    contentTypes,
    pages,
    lists: d.lists.filter((l) => listsInUse.has(l.id)),
    menus: d.menus
      .filter(shown)
      .map((m) => (m.children ? { ...m, children: m.children.filter(shown) } : m))
      .filter((m) => !m.children || m.children.length > 0),
    roles: d.roles.filter((r) => r.id === roleId),
  }
}

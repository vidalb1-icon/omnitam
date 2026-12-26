import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Description } from '../src/shared/description.ts'
import type { Db } from '../src/server/db.ts'
import { publish } from '../src/server/publish.ts'
import { apply, columns, customer, fieldOf, freshDatabase, mustApply, rows, starter } from './helpers.ts'

let db: Db
beforeEach(async () => {
  db = await freshDatabase()
  await mustApply(db, starter())
  await rows(db, `INSERT INTO app.client (name, sector, email, notes) VALUES
    ('Alpha', 'public', 'a@alpha.fr', '12'), ('Beta', 'industry', NULL, '7.5'), ('Gamma', 'industry', NULL, NULL)`)
})
afterEach(() => db.destroy())

/** The starter app with one change. */
function changed(change: (d: Description) => void): Description {
  const d = starter()
  change(d)
  return d
}
const removeNotes = (d: Description) => {
  d.contentTypes[0]!.fields.pop()
  ;(d.pages[1]!.blocks[0] as { inputs: string[] }).inputs.pop()
}
const versions = async () => (await rows(db, 'SELECT number FROM omnitam.version ORDER BY number')).map((r) => r.number)

describe('publishing', () => {
  it('creates a real table with its rules', async () => {
    expect(await columns(db, 'client')).toMatchObject({ id: 'uuid', name: 'text', sector: 'text', email: 'text', notes: 'text' })
    await expect(rows(db, `INSERT INTO app.client (name) VALUES (NULL)`)).rejects.toThrow(/not-null/)
    await expect(rows(db, `INSERT INTO app.client (name) VALUES ('Alpha')`)).rejects.toThrow(/fld_c1_unique/)
    await expect(rows(db, `INSERT INTO app.client (name, sector) VALUES ('D', 'x')`)).rejects.toThrow(/fld_c2_values/)
    await expect(rows(db, `INSERT INTO app.client (name, email) VALUES ('D', 'x')`)).rejects.toThrow(/fld_c3_format/)
  })

  it('previews without changing anything', async () => {
    const report = await publish(db, customer(), { apply: false })
    expect(report.published).toBeNull()
    expect(report.changes).toContain('Rename the table "client" to "customer"')
    expect(report.problems).toEqual(['2 value(s) of "notes" will be erased for good. Confirm with: --erase fld_c4=2'])
    expect(await columns(db, 'customer')).toEqual({})
    expect(await versions()).toEqual([1])
  })

  it('renames, adds and erases, and keeps every record', async () => {
    const report = await mustApply(db, customer(), { erase: { fld_c4: 2 } })
    expect(report.published).toBe(2)
    expect(await columns(db, 'client')).toEqual({})
    const now = await columns(db, 'customer')
    expect(now).toMatchObject({ contact_email: 'text', since: 'date', active: 'boolean' })
    expect(now).not.toHaveProperty('notes')
    expect(await rows(db, 'SELECT name, contact_email, since, active FROM app.customer ORDER BY name')).toEqual([
      { name: 'Alpha', contact_email: 'a@alpha.fr', since: null, active: true },
      { name: 'Beta', contact_email: null, since: null, active: true },
      { name: 'Gamma', contact_email: null, since: null, active: true },
    ])
    await rows(db, `INSERT INTO app.customer (name, sector) VALUES ('Delta', 'health')`)
  })

  it('stops when more would be erased than was confirmed', async () => {
    expect((await apply(db, changed(removeNotes), { erase: { fld_c4: 1 } })).published).toBeNull()
    expect(await columns(db, 'client')).toHaveProperty('notes')
  })

  it('does not publish the same description twice', async () => {
    expect(await apply(db, starter())).toEqual({ changes: [], problems: [], published: null })
    expect(await versions()).toEqual([1])
  })

  it('lets two columns swap names', async () => {
    await mustApply(db, changed((d) => {
      fieldOf(d, 'fld_c1').key = 'notes'
      fieldOf(d, 'fld_c4').key = 'name'
    }))
    expect(await rows(db, `SELECT notes, name FROM app.client WHERE notes = 'Alpha'`)).toEqual([{ notes: 'Alpha', name: '12' }])
  })

  it('reuses the name of a removed column', async () => {
    await mustApply(db, changed((d) => { Object.assign(fieldOf(d, 'fld_c4'), { id: 'fld_new', type: 'date' }); (d.pages[1]!.blocks[0] as any).inputs[3] = 'fld_new' }), { erase: { fld_c4: 2 } })
    expect(await columns(db, 'client')).toMatchObject({ notes: 'date' })
  })

  it('converts values, and stops when one would be lost or rounded', async () => {
    const to = (type: string, decimals?: number) => changed((d) => { Object.assign(fieldOf(d, 'fld_c4'), { type, ...(decimals === undefined ? {} : { decimals }) }) })
    expect((await apply(db, to('whole_number'))).problems).toEqual(['1 value(s) of "notes" do not fit the new type. Correct them first'])
    expect((await apply(db, to('decimal', 0))).problems).toHaveLength(1)
    expect((await apply(db, to('date'))).problems).toHaveLength(1)
    await mustApply(db, to('decimal', 1))
    expect(await rows(db, 'SELECT notes FROM app.client ORDER BY name')).toEqual([{ notes: '12.0' }, { notes: '7.5' }, { notes: null }])
  })

  it('asks for a value when a field becomes required', async () => {
    const required = changed((d) => { fieldOf(d, 'fld_c3').required = true })
    expect((await apply(db, required)).problems[0]).toMatch(/^2 record\(s\) have no value for the required "email"/)
    expect((await apply(db, required, { fill: { fld_c3: 'nobody' } })).problems[0]).toMatch(/not valid/)
    await mustApply(db, required, { fill: { fld_c3: 'info@example.com' } })
    expect(await rows(db, `SELECT count(*)::int AS n FROM app.client WHERE email = 'info@example.com'`)).toEqual([{ n: 2 }])
  })

  it('asks for a replacement when an allowed value is removed', async () => {
    const removed = changed((d) => { d.lists[0]!.options.splice(1, 1) })
    expect((await apply(db, removed)).problems[0]).toMatch(/^2 record\(s\) use the removed value "industry"/)
    await mustApply(db, removed, { replace: { opt_s2: 'other' } })
    expect(await rows(db, 'SELECT sector FROM app.client ORDER BY name')).toEqual([{ sector: 'public' }, { sector: 'other' }, { sector: 'other' }])
  })

  it('lets two allowed values swap codes', async () => {
    await mustApply(db, changed((d) => {
      const [first, second] = d.lists[0]!.options
      ;[first!.code, second!.code] = [second!.code, first!.code]
    }))
    expect(await rows(db, 'SELECT sector FROM app.client ORDER BY name')).toEqual([{ sector: 'industry' }, { sector: 'public' }, { sector: 'public' }])
  })

  it('refuses to make a field unique while values repeat', async () => {
    expect((await apply(db, changed((d) => { fieldOf(d, 'fld_c2').unique = true }))).problems[0]).toMatch(/shared by several records/)
  })

  it('undoes everything when a step fails', async () => {
    // Both texts become the number 1 only once converted, which PostgreSQL finds out half-way.
    await rows(db, `UPDATE app.client SET notes = CASE name WHEN 'Alpha' THEN '1' WHEN 'Beta' THEN '01' END`)
    const report = await apply(db, changed((d) => {
      d.contentTypes[0]!.key = 'renamed'
      Object.assign(fieldOf(d, 'fld_c4'), { type: 'whole_number', unique: true })
    }))
    expect(report.problems[0]).toMatch(/^Nothing was changed/)
    expect(await columns(db, 'client')).toMatchObject({ notes: 'text' })
    expect(await versions()).toEqual([1])
  })

  it('keeps quotes in a default value', async () => {
    await mustApply(db, changed((d) => { fieldOf(d, 'fld_c4').default = `l'été \\ "x"` }))
    await rows(db, `INSERT INTO app.client (name) VALUES ('Delta')`)
    expect(await rows(db, `SELECT notes FROM app.client WHERE name = 'Delta'`)).toEqual([{ notes: `l'été \\ "x"` }])
  })

  it('removes a content type only on confirmation', async () => {
    const empty = changed((d) => { d.contentTypes = []; d.pages = []; d.menus = []; d.roles.forEach((r) => { r.rights = {} }) })
    expect((await apply(db, empty)).problems[0]).toMatch(/--erase typ_c1=3/)
    await mustApply(db, empty, { erase: { typ_c1: 3 } })
    expect(await columns(db, 'client')).toEqual({})
  })
})

import { describe, expect, it } from 'vitest'
import { forRole, parseDescription } from '../src/shared/description.ts'
import { parseValue } from '../src/shared/values.ts'
import { customer, fieldOf, starter } from './helpers.ts'

describe('description', () => {
  it('accepts the starter app and the example', () => {
    expect(() => parseDescription(starter())).not.toThrow()
    expect(() => parseDescription(customer())).not.toThrow()
  })

  it.each([
    ['a name that is not safe in SQL', (d: any) => { d.contentTypes[0].key = 'x"; DROP TABLE y' }, /contentTypes.0.key/],
    ['a reserved column name', (d: any) => { d.contentTypes[0].fields[0].key = 'created_at' }, /reserved/],
    ['two columns with one name', (d: any) => { d.contentTypes[0].fields[1].key = 'name' }, /"name" is used twice/],
    ['one identity used twice', (d: any) => { d.contentTypes[0].fields[1].id = 'fld_c1' }, /fld_c1 is used twice/],
    ['a page showing a field that is gone', (d: any) => { d.contentTypes[0].fields.pop() }, /blk_k1: the field fld_c4 does not exist/],
    ['a menu opening a page that is gone', (d: any) => { d.menus[0].page = 'pag_x' }, /pag_x does not exist/],
    ['a missing text in the default language', (d: any) => { d.menus[0].label = { fr: 'Clients' } }, /mnu_5: label has no text/],
    ['a default outside the allowed values', (d: any) => { d.contentTypes[0].fields[1].default = 'nope' }, /default value is not valid/],
    ['an app without administrators', (d: any) => { d.roles.shift() }, /rol_adm must exist/],
    ['relations, which are not supported yet', (d: any) => { d.relations = [{ id: 'rel_a' }] }, /relations.0: is not supported yet/],
    ['an unknown setting', (d: any) => { d.pages[0].blocks[0].filter = [] }, /filter/],
  ])('refuses %s', (_, change, message) => {
    const d = starter()
    change(d)
    expect(() => parseDescription(d)).toThrow(message)
  })

  it('hides what a role may not see', () => {
    const d = parseDescription(starter())
    d.roles[1]!.rights = {}
    const seen = forRole(d, 'rol_con')
    expect([seen.contentTypes, seen.pages, seen.menus, seen.lists]).toEqual([[], [], [], []])
    expect(seen.roles.map((r) => r.id)).toEqual(['rol_con'])
  })
})

describe('values', () => {
  const value = (type: string, input: unknown, more = {}) =>
    parseValue({ ...fieldOf(starter(), 'fld_c3'), type, ...more } as any, starter().lists, input)

  it.each([
    ['whole_number', '9007199254740993', '9007199254740993'],
    ['whole_number', '9223372036854775808', 'invalid'],
    ['whole_number', '1.5', 'invalid'],
    ['date', '2026-02-28', '2026-02-28'],
    ['date', '2026-02-30', 'invalid'],
    ['email', 'a@b.fr', 'a@b.fr'],
    ['email', 'nobody', 'invalid'],
    ['web_address', 'javascript:alert(1)', 'invalid'],
    ['yes_no', false, false],
    ['text', '   ', null],
  ])('%s: %s', (type, input, expected) => {
    const result = value(type, input)
    expect('value' in result ? result.value : result.error).toBe(expected)
  })

  it('never rounds a decimal', () => {
    expect(value('decimal', '10.50', { decimals: 1 })).toEqual({ value: '10.50' })
    expect(value('decimal', '10.55', { decimals: 1 })).toEqual({ error: 'too_many_decimals' })
  })
})

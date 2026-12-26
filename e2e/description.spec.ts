import { expect, test } from '@playwright/test'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/server/app.ts'
import { createAccount } from '../src/server/auth.ts'
import type { Db } from '../src/server/db.ts'
import { columns, customer, freshDatabase, mustApply, starter } from '../test/helpers.ts'

let db: Db
let app: FastifyInstance
let address: string

test.beforeAll(async () => {
  db = await freshDatabase()
  await mustApply(db, starter())
  await createAccount(db, { email: 'admin@example.com', name: 'Admin', role: 'rol_adm', password: 'only-for-this-test' })
  app = await buildApp(db)
  address = await app.listen({ host: '127.0.0.1', port: 0 })
})
test.afterAll(async () => {
  await app.close()
  await db.destroy()
})

test('changing the description changes the menu, the list, the form and the table', async ({ page }) => {
  const menu = page.getByRole('navigation', { name: 'Menu' })
  const headers = page.getByRole('columnheader')

  await page.goto(address)
  await page.getByLabel('Email').fill('admin@example.com')
  await page.getByLabel('Password').fill('only-for-this-test')
  await page.getByRole('button', { name: 'Sign in' }).click()

  await expect(menu.getByRole('link')).toHaveText(['Clients'])
  await expect(headers).toHaveText(['Name', 'Sector', 'Contact email'])
  await page.getByRole('link', { name: 'Add' }).click()
  await expect(page.locator('form label')).toHaveText(['Name (required)', 'Sector', 'Contact email', 'Notes'])
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Fill in this field.')).toBeVisible()
  await page.getByLabel('Name').fill('Alpha')
  await page.getByLabel('Sector').selectOption('Industry')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('row')).toHaveText(['NameSectorContact email', 'AlphaIndustry'])
  expect(Object.keys(await columns(db, 'client'))).toEqual(expect.arrayContaining(['name', 'sector', 'email', 'notes']))

  await mustApply(db, customer())
  await page.reload()

  await expect(menu.getByRole('link')).toHaveText(['Customers'])
  // The page was renamed too, so its old address is gone.
  await menu.getByRole('link').click()
  await expect(headers).toHaveText(['Name', 'Sector', 'Customer since', 'Active'])
  await expect(page.getByRole('row').nth(1)).toHaveText('AlphaIndustryYes')
  await page.getByRole('link', { name: 'Alpha' }).click()
  await expect(page.locator('form label')).toHaveText(['Name (required)', 'Sector', 'Contact email', 'Customer since', 'Active'])
  await page.getByLabel('Sector').selectOption('Healthcare')
  await page.getByLabel('Customer since').fill('2026-03-01')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('row').nth(1)).toHaveText('AlphaHealthcare1 Mar 2026Yes')
  expect(Object.keys(await columns(db, 'customer'))).toEqual(expect.arrayContaining(['name', 'sector', 'contact_email', 'since', 'active']))
  expect(await columns(db, 'client')).toEqual({})

  await page.getByLabel('Language').selectOption('fr')
  await expect(headers).toHaveText(['Nom', 'Secteur', 'Client depuis', 'Actif'])
  await expect(menu.getByRole('link')).toHaveText(['Nos clients'])
})

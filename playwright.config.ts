import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  // Set CHROMIUM_PATH to use a browser that is already installed.
  use: { locale: 'en-GB', launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {} },
})

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  retries: process.env['CI'] ? 1 : 0,
  reporter: [['list']],
  timeout: 30_000,
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'node node_modules/tsx/dist/cli.mjs e2e/testServer.ts',
      url: 'http://localhost:4000/api/health',
      reuseExistingServer: !process.env['CI'],
      timeout: 30_000,
    },
    {
      command: 'node node_modules/vite/bin/vite.js client --port 5173',
      url: 'http://localhost:5173/login',
      reuseExistingServer: !process.env['CI'],
      timeout: 30_000,
    },
  ],
});

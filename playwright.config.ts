import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 3100);
// Point to an already running server (e.g. `next dev`, where React reports hydration mismatches
// that production builds stay silent about). When set, no server is started.
const EXTERNAL = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: EXTERNAL ?? `http://localhost:${String(PORT)}`,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      testIgnore: /-mobile\.spec\.ts$/,
    },
    // Mobile first: phone specs run on a Pixel 7 (Chromium, touch, 412 px wide).
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: /-mobile\.spec\.ts$/ },
  ],
  ...(EXTERNAL
    ? {}
    : {
        webServer: {
          command: `npm run start -w @gannar/web -- -p ${String(PORT)}`,
          url: `http://localhost:${String(PORT)}/api/health`,
          reuseExistingServer: !process.env.CI,
          timeout: 120_000,
          // Back office E2E log in through the role picker instead of Auth0.
          // Specs create a fresh player each: lift the per-IP limit for repeated local runs.
          // Short demo schedule: a match every 10 s, offered 40 s ahead, live for 10 s.
          env: {
            AUTH_MODE: 'test',
            PLAYER_CREATE_LIMIT_PER_HOUR: '1000',
            DEMO_SLOT_SEC: '10',
            DEMO_LEAD_SEC: '40',
            DEMO_LIVE_SEC: '10',
          },
        },
      }),
});

const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  forbidOnly: !!process.env.CI,
  use: { baseURL: 'http://localhost:4173' },
  webServer: {
    command: 'npx http-server -p 4173 -s .',
    url: 'http://localhost:4173',
    reuseExistingServer: true,
  },
});

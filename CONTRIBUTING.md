# Contributing

## Local development

Use Node.js 22.18 or newer in the 22.x line (or Node.js 24 or newer) and npm. Install from the lockfile and start the
static development server:

```bash
npm ci
npm start
```

Before opening a pull request, run:

```bash
npm run lint
npx playwright install chromium
npm test
npm audit --audit-level=high
```

The Playwright tests mock speech recognition, microphone access, audio recording and sharing;
they do not require a real microphone. Do not commit `node_modules`, test output or generated
screenshots.

## Changes and releases

Keep changes focused and add or update Playwright tests for user-visible behavior. Update
`CHANGELOG.md` and the package version for a release; deployments are made from `main` after
the CI checks pass.

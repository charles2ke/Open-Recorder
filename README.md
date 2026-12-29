# recorder
Personal Thoughts Recorder

Speak into your microphone and watch your words get transcribed live in the browser.

## Features
- Live transcription with in-progress (interim) text shown in grey and finalized text in white
- Keeps listening through pauses (automatically restarts when the browser stops recognition)
- Language picker that starts in your browser's language and remembers your choice
- Voice commands (English): say “comma”, “period”, “question mark”, “new line”, “new paragraph” and more;
  new sentences are capitalized automatically. Can be turned off.
- Editable transcript: fix mistakes or type notes when you are not recording
- Saved notes: everything is saved in your browser as you go and stays in sync across open tabs.
  Create, rename, switch between and delete notes, and export them all as Markdown
- Optional audio: tick **Save audio** to keep a recording of each session next to its note,
  with playback and download
- Voice messages: press **Send** on an audio clip to open your device's share menu and send the recording
  with apps such as WhatsApp, Telegram or email (the apps offered depend on your device). The button appears in
  browsers that can share files, such as Chrome on Android, Windows and macOS and Safari on iPhone and Mac;
  elsewhere, use **Download** and attach the file to a message
- Recording timer, word count, and <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd> to start or stop
- Copy, download as `.txt`, and clear the transcript (with undo)

Notes and audio are stored only on your device: notes in `localStorage` and audio in IndexedDB.
Clearing site data removes them, so export anything you want to keep.

## Usage
```bash
npm ci
npm start          # serves the app at http://localhost:4173
```
Open http://localhost:4173, click **Start recording**, and allow microphone access.

Transcription uses the browser's built-in [Web Speech API](https://developer.mozilla.org/docs/Web/API/SpeechRecognition),
so it works in Chrome, Edge and Safari (Firefox is not supported). In Chrome, audio is sent to Google's
speech service for recognition, so an internet connection is required. The page must be served from
`localhost` or over HTTPS for microphone access.

## Architecture and deployment

This is a static, client-side app: `index.html` loads `app.js`, `text.js` and `storage.js`,
with presentation in `styles.css`. There is no application server, build/transpile step,
runtime package dependency or environment-specific configuration. Notes and audio remain in
browser storage; Chrome sends speech audio to Google's recognition service as described above.

GitHub Pages deploys the static files from `main` through `.github/workflows/pages.yml`.
That workflow runs lint, dependency audit and browser tests before publishing. The same checks
run for every pull request and push in `.github/workflows/playwright.yml`.

## Development

Install the exact dependency versions from `package-lock.json` with `npm ci`. Run
`npm run lint` for JavaScript static checks and `npm test` for the Playwright suite. CI also
runs `npm audit --audit-level=high`. Dependabot checks npm packages and GitHub Actions weekly;
CodeQL default setup scans JavaScript/TypeScript on default-branch pushes and pull requests
from the repository (not forks), and on a weekly schedule when the repository is active.

## Operational readiness

- **Dependencies and reproducible installs:** direct development tools are pinned in
  `package.json`, the lockfile records the full dependency tree, and Dependabot proposes updates.
- **CI, lint, tests and build:** pull requests run lint, high/critical dependency audit and
  Playwright tests. There is no separate build because the deployed site is static source files.
  Core transcription, note persistence, audio and browser-storage paths are covered by tests.
- **Security and secrets:** CodeQL and Dependabot provide code and dependency scanning. The app
  has no accounts, server-side authorization or application secrets; GitHub Pages deployment
  uses GitHub's built-in token. User-provided content is rendered as text rather than HTML.
- **Documentation and licensing:** see this README, [CONTRIBUTING.md](CONTRIBUTING.md),
  [SECURITY.md](SECURITY.md), [CHANGELOG.md](CHANGELOG.md) and the repository's AGPL-3.0 license.
- **Configuration and environments (N/A):** this static app has no environment variables,
  secrets or staging server. Development uses the local server above and production is GitHub
  Pages.
- **Authentication/authorization (N/A):** there are no user accounts, API or server to protect;
  data is scoped to the visitor's browser.
- **Observability (N/A):** there is no server process or health endpoint. No third-party error
  tracking or analytics are used, preserving the app's local-first privacy.
- **Timeouts, retries, graceful shutdown and load checks (N/A):** there is no application
  service to time out, restart or load-test; static hosting serves the files. Browser speech
  recognition's stop/restart and failure behavior is handled in the client and covered by tests.
- **Release process:** use semantic versions in `package.json`; update `CHANGELOG.md`, run
  `npm ci`, `npm run lint` and `npm test`, then create a matching Git tag/GitHub release.
  Merging to `main` deploys the tested site.

## Live demo
The app is published to GitHub Pages at https://charles2ke.github.io/Open-Recorder/ by the
`Deploy to GitHub Pages` workflow (`.github/workflows/pages.yml`) on every push to `main`.
GitHub Pages must be enabled once by a repository admin before the workflow can deploy
(the workflow's `GITHUB_TOKEN` cannot create the Pages site): set
**Settings → Pages → Build and deployment → Source** to **GitHub Actions**, then re-run the workflow.

## Tests
```bash
npx playwright install chromium
npm test
```
Tests mock `SpeechRecognition` (and the microphone, `MediaRecorder` and the share menu for audio), so no microphone is needed.
Screenshots are written to `test-results/screenshots/`.

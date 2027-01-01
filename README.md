# recorder

[![Sponsor](https://img.shields.io/badge/Sponsor-charles2ke-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/charles2ke)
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
- Search across all notes, with matches highlighted; opening a result selects the match in the note
- Timestamps: each recorded phrase is listed under **Timestamps**. With saved audio, click one to play from that moment
- Exports: `.txt` and Markdown (optionally with `[mm:ss]` timestamps), `.srt` subtitles for each recording, and
  **Print / PDF** through the browser's print dialog
- Backup and restore: **Back up (.json)** saves all notes, optionally with audio; **Import…** brings them back without
  duplicating notes. New backup files target about 100 MB each; existing backup files up to 400 MB can still be imported.
  Audio clips too large to fit are left out and reported. Exported and other Markdown files can be imported too, as text
  without audio or clickable timestamps
- Transcribe existing audio and video files, in any format your browser can decode
- Optional on-device transcription with Whisper, which also works in Firefox (see [below](#on-device-transcription))
- Optional summary with key points and action items. It picks sentences from the note with simple rules (no AI), is not
  saved, and never changes the transcript. Action items are only recognized in English
- Optional audio: tick **Save audio** to keep a recording of each session next to its note,
  with playback and download
- Voice messages: press **Send** on an audio clip to open your device's share menu and send the recording
  with apps such as WhatsApp, Telegram or email (the apps offered depend on your device). The button appears in
  browsers that can share files, such as Chrome on Android, Windows and macOS and Safari on iPhone and Mac;
  elsewhere, use **Download** and attach the file to a message
- Recording timer, word count, and <kbd>Ctrl</kbd>/<kbd>⌘</kbd> + <kbd>Enter</kbd> to start or stop
- Copy, download as `.txt`, and clear the transcript (with undo)

Notes and audio are stored only on your device: notes in `localStorage` and audio in IndexedDB.
Clearing site data removes them, so back up anything you want to keep. The app says where your voice is sent
for transcription before you start recording:

| Transcription | Where audio goes |
| --- | --- |
| Browser speech service in Chrome | Google's speech service |
| Browser speech service in Edge | Microsoft's speech service |
| Browser speech service in Safari | May be sent to Apple |
| On this device (Whisper) | Nowhere; only the model is downloaded, from Hugging Face and jsDelivr |

## Usage
```bash
npm install
npm start          # serves the app at http://localhost:4173
```
Open http://localhost:4173, click **Start recording**, and allow microphone access.

Transcription uses the browser's built-in [Web Speech API](https://developer.mozilla.org/docs/Web/API/SpeechRecognition),
so live transcription works in Chrome, Edge and Safari. In Chrome, audio is sent to Google's
speech service for recognition, so an internet connection is required. The page must be served from
`localhost` or over HTTPS for microphone access.

### On-device transcription
Choose **On this device** under **Transcription** to use [Whisper base](https://huggingface.co/onnx-community/whisper-base)
through [Transformers.js](https://github.com/huggingface/transformers.js) instead. Trade-offs:
- The first transcription downloads about 110 MB. The browser keeps it, but may remove it when space is low
- Text appears after you stop recording, not live, and speed depends on your device
- It makes more mistakes with names, accents and less common languages, and can invent words in silence or noise
- Voice commands are not available
- The audio is always kept with the note, so nothing is lost if the download or transcription fails
- Once downloaded, transcription needs no connection, but the page itself must already be open or be served locally

Timestamps from the browser speech service are estimated from when text first appears, because it does not report
when words were spoken.

## Live demo
The app is published to GitHub Pages at https://charles2ke.github.io/recorder/ by the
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

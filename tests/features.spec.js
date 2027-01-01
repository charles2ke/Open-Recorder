const fs = require('fs');
const { test, expect } = require('@playwright/test');

// Fake SpeechRecognition; say(text) delivers a final phrase, hear(text) an interim one.
const mockSpeech = () => {
  window.SpeechRecognition = class {
    constructor() { window.__rec = this; }
    start() { setTimeout(() => this.onstart && this.onstart(), 0); }
    stop() { setTimeout(() => this.onend && this.onend(), 0); }
    abort() { this.stop(); }
  };
  const emit = (transcript, isFinal) => {
    // As in browsers, final results stay in the list and the next phrase gets a new index.
    const results = window.__rec.results = (window.__rec.results || []).filter((result) => result.isFinal);
    results.push(Object.assign([{ transcript }], { isFinal }));
    window.__rec.onresult({ resultIndex: results.length - 1, results });
  };
  window.hear = (text) => emit(text, false);
  window.say = (text) => emit(text, true);
};

// Fake microphone whose recordings are 30 seconds of real, playable silence.
const mockAudio = (wav) => {
  const bytes = Uint8Array.from(atob(wav), (char) => char.charCodeAt(0));
  navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop() {} }] });
  window.MediaRecorder = class extends EventTarget {
    constructor() { super(); window.__recorder = this; this.state = 'inactive'; this.mimeType = 'audio/wav'; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      setTimeout(() => {
        this.dispatchEvent(Object.assign(new Event('dataavailable'), { data: new Blob([bytes], { type: 'audio/wav' }) }));
        this.dispatchEvent(new Event('stop'));
      }, 0);
    }
  };
};

// Fake on-device engine; set window.__engineFails to simulate a failed download.
const mockEngine = () => {
  window.Worker = class {
    postMessage(request) {
      window.__engineRequest = { language: request.language, samples: request.audio.length };
      setTimeout(() => {
        if (window.__engineFails) return this.onerror(new Event('error'));
        this.onmessage({ data: { type: 'download', loaded: 1, total: 2 } });
        if (window.__engineHangs) return;
        this.onmessage({ data: { type: 'transcribing' } });
        this.onmessage({ data: { type: 'result', chunks: [
          { timestamp: [0, 4], text: ' First sentence.' },
          { timestamp: [4, null], text: ' Second sentence.' },
        ] } });
      }, 0);
    }
    terminate() {}
  };
};

// A mono 16-bit WAV file; `tones` lists [from, to] in seconds that are audible.
const makeWav = (seconds, tones = []) => {
  const rate = 8000;
  const data = Buffer.alloc(seconds * rate * 2);
  for (const [from, to] of tones) {
    for (let i = from * rate; i < to * rate; i++) data.writeInt16LE(Math.round(Math.sin(i / 3) * 12000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
};

const saveDownload = async (page, click) => {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]);
  return { name: download.suggestedFilename(), body: fs.readFileSync(await download.path()) };
};

const importFile = (page, name, body, mimeType = '') =>
  page.setInputFiles('#import-file', { name, mimeType, buffer: Buffer.from(body) });

const clearSiteData = async (page) => {
  await page.evaluate(async () => {
    for (const id of await window.RecorderStorage.listClipIds()) await window.RecorderStorage.deleteClip(id);
    localStorage.clear();
  });
  await page.reload();
  await expect(page.locator('.note-item')).toHaveCount(0);
};

// Records two phrases, first heard 5 and 12 seconds into the audio.
const recordTwoPhrases = async (page) => {
  await page.clock.install({ time: new Date('2025-01-01T10:00:00') });
  await page.addInitScript(mockSpeech);
  await page.addInitScript(mockAudio, makeWav(30).toString('base64'));
  await page.goto('/');
  await page.clock.pauseAt(new Date('2025-01-01T10:05:00'));
  await page.check('#save-audio');
  await page.click('#toggle');
  await page.clock.runFor(100);
  await expect(page.locator('#status')).toHaveText('Listening…');
  await page.clock.runFor(5400);
  await page.evaluate(() => window.hear('call'));
  await page.clock.runFor(2000);
  await page.evaluate(() => window.say('call the bank period'));
  await page.clock.runFor(5000);
  await page.evaluate(() => window.hear('water'));
  await page.clock.runFor(1500);
  await page.evaluate(() => window.say('water the plants period'));
  await page.click('#toggle');
  await page.clock.runFor(100);
  await page.clock.resume();
  await expect(page.locator('#clips .clip')).toHaveCount(1);
};

test('searches all notes, highlights matches and opens the note at the match', async ({ page }) => {
  await page.goto('/');
  await page.fill('#editor', 'intro line\n'.repeat(80) + 'Plant tomatoes\n' + 'more\n'.repeat(80) + 'water the TOMATOES');
  await page.click('#new-note');
  await page.fill('#editor', 'Nothing to see (really)');
  const items = page.locator('.note-item');

  await page.fill('#search', 'tomatoes');
  await expect(items).toHaveCount(1);
  await expect(page.locator('#notes-count')).toHaveText('(1 of 2)');
  await expect(items.locator('.note-snippet mark')).toHaveText('tomatoes');
  await expect(items.locator('.note-meta')).toContainText('2 matches');
  await page.screenshot({ path: 'test-results/screenshots/search.png', fullPage: true });

  const selection = () => page.locator('#editor').evaluate((editor) => ({
    text: editor.value.slice(editor.selectionStart, editor.selectionEnd),
    // Lines are 1.6 × 17.6px high.
    line: editor.value.slice(0, editor.selectionStart).split('\n').length - 1,
    top: editor.scrollTop / 28.16,
    bottom: (editor.scrollTop + editor.clientHeight) / 28.16,
  }));
  await items.click();
  await expect(page.locator('#editor')).toBeFocused();
  const first = await selection();
  expect(first).toMatchObject({ text: 'tomatoes', line: 80 });
  expect(first.top).toBeLessThan(80);
  expect(first.bottom).toBeGreaterThan(81);
  await page.screenshot({ path: 'test-results/screenshots/search-opened.png', fullPage: true });
  await items.click();
  const second = await selection();
  expect(second).toMatchObject({ text: 'TOMATOES', line: 161 });
  expect(second.bottom).toBeGreaterThan(161);

  await page.fill('#search', '(REALLY)');
  await expect(items).toHaveCount(1);
  await page.fill('#search', 'absent');
  await expect(items).toHaveCount(0);
  await expect(page.locator('#search-empty')).toBeVisible();
  await page.fill('#search', '');
  await expect(items).toHaveCount(2);
});

test('plays audio from a timestamp and exports matching timestamps', async ({ page }) => {
  await recordTwoPhrases(page);
  const segments = page.locator('.segment');
  await expect(segments).toHaveText(['00:05Call the bank.', '00:12Water the plants.']);

  const position = () => page.locator('.clip audio').evaluate((audio) => audio.currentTime);
  await segments.nth(1).click();
  await expect.poll(position).toBeGreaterThan(11.5);
  expect(await position()).toBeLessThan(14);
  await segments.nth(0).click();
  await expect.poll(position).toBeLessThan(7);
  expect(await position()).toBeGreaterThan(4.5);
  await page.screenshot({ path: 'test-results/screenshots/timestamps.png', fullPage: true });

  const srt = await saveDownload(page, () => page.getByRole('button', { name: 'Download .srt' }).click());
  expect(srt.name).toMatch(/\.srt$/);
  expect(srt.body.toString()).toMatch(
    /^1\n00:00:05,0\d\d --> 00:00:07,5\d\d\nCall the bank\.\n\n2\n00:00:12,0\d\d --> 00:00:14,0\d\d\nWater the plants\.\n$/);

  let markdown = await saveDownload(page, () => page.click('#export-all'));
  expect(markdown.body.toString()).toContain('\n\nCall the bank. Water the plants.\n');
  await page.check('#timestamps');
  markdown = await saveDownload(page, () => page.click('#export-all'));
  expect(markdown.body.toString()).toContain('\n\n[00:05] Call the bank. [00:12] Water the plants.\n');

  // Corrections keep the timestamps, removed sentences lose theirs, and undoing a clear brings them back.
  await page.fill('#editor', 'Call the big bank. Water the plants.');
  await expect(segments).toHaveText(['00:05Call the big bank.', '00:12Water the plants.']);
  await page.click('#clear');
  await expect(page.locator('#segments')).toBeHidden();
  await page.click('#toast-action');
  await expect(segments).toHaveCount(2);
  await page.fill('#editor', 'Water the plants.');
  await expect(segments).toHaveText(['00:12Water the plants.']);
});

test('restores a backup with audio without duplicating notes', async ({ page }) => {
  await recordTwoPhrases(page);
  await page.fill('#title', 'Chores');
  await page.click('#new-note');
  await page.fill('#editor', 'Second note');
  const file = await saveDownload(page, () => page.click('#backup'));
  expect(file.name).toMatch(/^recorder-backup-.+\.json$/);

  await clearSiteData(page);
  const items = page.locator('.note-item');
  await importFile(page, file.name, file.body);
  await expect(page.locator('#toast-message')).toHaveText('2 notes imported.');
  await expect(items.locator('.note-title')).toHaveText(['Second note', 'Chores']);
  await items.nth(1).click();
  await expect(page.locator('#editor')).toHaveValue('Call the bank. Water the plants.');
  await expect(page.locator('.segment')).toHaveCount(2);
  await expect.poll(() => page.locator('.clip audio').evaluate((audio) => audio.duration)).toBe(30);

  await page.fill('#title', 'Chores today');
  await importFile(page, file.name, file.body);
  await expect(page.locator('#toast-message')).toHaveText('0 notes imported, 2 already here.');
  await expect(items).toHaveCount(2);
  await expect(page.locator('#title')).toHaveValue('Chores today');

  // Audio left out of one backup can still be added from another.
  await clearSiteData(page);
  const withoutAudio = { ...JSON.parse(file.body), audio: {} };
  await importFile(page, 'text.json', JSON.stringify(withoutAudio));
  await expect(items).toHaveCount(2);
  await items.nth(1).click();
  await expect(page.locator('.clip')).toHaveCount(0);
  await importFile(page, file.name, file.body);
  await expect(page.locator('.clip audio')).toHaveCount(1);
  await expect(items).toHaveCount(2);
});

test('rejects files that are not backups and never treats backup data as a web page', async ({ page }) => {
  await page.goto('/');
  await importFile(page, 'other.json', '{"notes":[]}');
  await expect(page.locator('#toast-message')).toContainText('isn’t a backup');

  await importFile(page, 'crafted.json', JSON.stringify({
    format: 'open-recorder-backup', version: 1,
    notes: [{ id: 'x', title: '<img src=x onerror=alert(1)>', text: 'hi', clips: [{ id: 'c', mimeType: 'text/html' }] }],
    audio: { c: { type: 'text/html', data: Buffer.from('<script>alert(1)</script>').toString('base64') } },
  }));
  await expect(page.locator('.note-title')).toHaveText('<img src=x onerror=alert(1)>');
  const type = await page.evaluate(async () => (await window.RecorderStorage.getClip('c')).type);
  expect(type).toBe('audio/webm');
});

test('imports exported and other Markdown once', async ({ page }) => {
  await page.goto('/');
  await page.fill('#editor', 'Shopping\n\n---\n\nmilk');
  await page.click('#new-note');
  await page.fill('#editor', 'body');
  await page.fill('#title', 'Named');
  const file = await saveDownload(page, () => page.click('#export-all'));
  await clearSiteData(page);

  const items = page.locator('.note-item');
  for (let i = 0; i < 2; i++) await importFile(page, 'notes.md', file.body);
  await expect(page.locator('#toast-message')).toHaveText('0 notes imported, 2 already here.');
  await expect(items.locator('.note-title')).toHaveText(['Named', 'Shopping']);
  await items.nth(1).click();
  await expect(page.locator('#editor')).toHaveValue('Shopping\n\n---\n\nmilk');
  await expect(page.locator('#title')).toHaveValue('');

  // Exports made before notes carried an id.
  const old = '# Old one\n\n_Jan 1, 2025 · 2 words_\n\nfirst text\n\n---\n\n# Old two\n\n_1 word_\n\nsecond\n';
  for (let i = 0; i < 2; i++) await importFile(page, 'old.md', old);
  await expect(page.locator('#toast-message')).toHaveText('0 notes imported, 2 already here.');
  await expect(items).toHaveCount(4);

  for (let i = 0; i < 2; i++) await importFile(page, 'journal.md', '# Journal\r\n\r\nDear diary');
  await expect(page.locator('#toast-message')).toHaveText('0 notes imported, 1 already here.');
  await page.fill('#search', 'dear diary');
  await expect(items.locator('.note-title')).toHaveText('Journal');
});

test('says where audio goes before the first recording', async ({ page }) => {
  await page.addInitScript(mockSpeech);
  await page.goto('/');
  await expect(page.locator('#toggle')).toHaveText('Start recording');
  await expect(page.locator('#privacy-text')).toContainText('Chrome sends your voice to Google’s speech service');
  await page.screenshot({ path: 'test-results/screenshots/privacy.png' });
  await page.click('#privacy-ok');
  await page.reload();
  await expect(page.locator('#privacy-ok')).toBeHidden();
  await expect(page.locator('#privacy-text')).toBeVisible();

  await page.selectOption('#engine', 'whisper');
  await expect(page.locator('#privacy-text')).toContainText('is not uploaded');
});

for (const [name, userAgent, expected] of [
  ['Edge', 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0', 'Microsoft'],
  ['Safari', 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 'Apple'],
  ['another browser', 'Mozilla/5.0 (X11) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36 OPR/120.0', 'usually online'],
]) {
  test.describe(() => {
    test.use({ userAgent });
    test(`describes the speech service of ${name}`, async ({ page }) => {
      await page.addInitScript(mockSpeech);
      await page.goto('/');
      await expect(page.locator('#privacy-text')).toContainText(expected);
      await expect(page.locator('#privacy-text')).not.toContainText('Google');
    });
  });
}

test('records with the on-device engine where speech recognition is missing', async ({ page }) => {
  await page.addInitScript(() => {
    delete window.SpeechRecognition;
    delete window.webkitSpeechRecognition;
  });
  await page.addInitScript(mockAudio, makeWav(10, [[2, 3], [6, 8]]).toString('base64'));
  await page.addInitScript(mockEngine);
  await page.goto('/');
  await expect(page.locator('#toggle')).toBeDisabled();
  await page.selectOption('#engine', 'whisper');
  await page.selectOption('#language', 'de-DE');
  await page.screenshot({ path: 'test-results/screenshots/on-device.png' });

  // A failed download keeps the audio, so it can be transcribed later.
  await page.evaluate(() => { window.__engineFails = true; });
  await page.click('#toggle');
  await expect(page.locator('#status')).toHaveText('Recording…');
  await page.click('#toggle');
  await expect(page.locator('#toast-message')).toContainText('couldn’t be downloaded');
  await page.evaluate(() => { window.__engineFails = false; window.__engineHangs = true; });
  const transcribe = page.getByRole('button', { name: 'Transcribe audio 1' });
  await transcribe.click();
  await expect(page.locator('#transcribing')).toContainText('50%');
  await page.click('#cancel-transcribing');
  await expect(page.locator('#transcribing')).toBeHidden();

  await page.evaluate(() => { window.__engineHangs = false; });
  await transcribe.click();
  await expect(page.locator('#editor')).toHaveValue('First sentence. Second sentence.');
  // The engine counts silence as part of a sentence; the timestamps start where there is sound.
  await expect(page.locator('.segment-time')).toHaveText(['00:02', '00:06']);
  await expect(transcribe).toBeHidden();
  expect(await page.evaluate(() => window.__engineRequest)).toEqual({ language: 'de', samples: 160000 });
});

test('transcribes an imported audio file or explains why it cannot', async ({ page }) => {
  await page.addInitScript(mockEngine);
  await page.goto('/');
  await importFile(page, 'broken.mp3', 'not audio', 'audio/mpeg');
  await expect(page.locator('#toast-message')).toContainText('“broken.mp3” couldn’t be read');
  await expect(page.locator('.note-item')).toHaveCount(0);

  await importFile(page, 'interview.wav', makeWav(10, [[1, 3], [5, 8]]), 'audio/wav');
  await expect(page.locator('#toast-message')).toContainText('one-time download');
  await page.click('#toast-action');
  await expect(page.locator('#title')).toHaveValue('interview');
  await expect(page.locator('#editor')).toHaveValue('First sentence. Second sentence.');
  await expect(page.locator('.segment-time')).toHaveText(['00:01', '00:05']);
  await expect(page.locator('.clip audio')).toHaveCount(1);
  await page.locator('#editor').press('Control+End');
  await page.keyboard.type(' Edited.');
  await expect(page.locator('#editor')).toHaveValue('First sentence. Second sentence. Edited.');
  await page.screenshot({ path: 'test-results/screenshots/import-audio.png', fullPage: true });
});

test('summarizes on request without changing the transcript', async ({ page }) => {
  await page.goto('/');
  const text = 'The garden project is going well. It rained today. We need to buy seeds for the garden. Lunch was nice.';
  await page.fill('#editor', text);
  await expect(page.locator('#summary')).toBeHidden();
  await page.click('#summarize');
  await expect(page.locator('#summary')).toContainText('not written by AI');
  await expect(page.locator('#summary-content ul').last()).toHaveText('We need to buy seeds for the garden.');
  await expect(page.locator('#editor')).toHaveValue(text);
  await page.screenshot({ path: 'test-results/screenshots/summary.png', fullPage: true });
  await page.locator('#editor').press('End');
  await page.keyboard.type('!');
  await expect(page.locator('#summary')).toBeHidden();
});

test('prints only the open note', async ({ page }) => {
  await page.goto('/');
  await page.fill('#editor', 'Line one\nLine two');
  await page.fill('#title', 'Printed');
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#print-view')).toContainText('Line one\nLine two');
  await expect(page.locator('#print-view h1')).toHaveText('Printed');
  await expect(page.locator('.app')).toBeHidden();
  await page.screenshot({ path: 'test-results/screenshots/print.png' });
});

test('fits a phone screen without scrolling sideways', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/');
  await page.selectOption('#engine', 'whisper');
  await page.fill('#editor', 'We need to buy seeds.');
  await page.click('#summarize');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.screenshot({ path: 'test-results/screenshots/mobile.png', fullPage: true });
});

test('splits backups that would be too large to import again', async ({ page }) => {
  await page.goto('/');
  const importParts = async (order) => {
    const files = await page.evaluate(async () => {
      const clip = (id) => ({ id, createdAt: 1, duration: 1000, mimeType: 'audio/wav', size: 900 });
      const notes = [{ id: 'n', title: 'Long', text: 'Talk', createdAt: 1, updatedAt: 1, duration: 0, segments: [],
        clips: [clip('one'), clip('two'), clip('huge')] }];
      window.RecorderBackup.maxFileSize = 2000;
      const result = await window.RecorderBackup.create(notes, async (id) =>
        new Blob(['x'.repeat(id === 'huge' ? 3000 : 900)], { type: 'audio/wav' }));
      if (result.missing !== 1) throw new Error('Expected one clip to be left out');
      return Promise.all(result.files.map((file) => file.text()));
    });
    expect(files).toHaveLength(2);
    for (const index of order) {
      await importFile(page, 'part.json', files[index]);
      await expect(page.locator('#toast-message')).toContainText(index === order[0] ? '1 note imported' : '1 updated');
    }
    await expect(page.locator('.note-item')).toHaveCount(1);
    await expect(page.locator('.clip')).toHaveCount(2);
    expect(await page.evaluate(() => window.RecorderStorage.listClipIds())).toEqual(['one', 'two']);
  };
  await importParts([0, 1]);
  await clearSiteData(page);
  await importParts([1, 0]);
});

test('snapshots backup notes and clips before asynchronous audio reads', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const note = { id: 'n', text: 'Before', createdAt: 1, updatedAt: 1, duration: 0,
      segments: [], clips: [{ id: 'one', mimeType: 'audio/wav' }, { id: 'two', mimeType: 'audio/wav' }] };
    let startRead;
    let finishRead;
    const started = new Promise((resolve) => { startRead = resolve; });
    const held = new Promise((resolve) => { finishRead = resolve; });
    const backup = window.RecorderBackup.create([note], async (id) => {
      if (id === 'one') {
        startRead(id);
        await held;
      }
      return new Blob([id], { type: 'audio/wav' });
    });
    const firstClip = await started;
    note.text = 'After';
    note.clips.splice(0, 1);
    finishRead();
    const file = (await backup).files[0];
    return { firstClip, data: JSON.parse(await file.text()) };
  });
  expect(result.firstClip).toBe('one');
  expect(result.data.notes[0].text).toBe('Before');
  expect(result.data.notes[0].clips.map((clip) => clip.id)).toEqual(['one', 'two']);
  expect(Object.keys(result.data.audio)).toEqual(['one', 'two']);
});

test('decodes backup audio lazily in chunks and enforces the compatible file limit', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const type = 'audio/wav';
    const encoded = 'AQID'.repeat(262144) + '\nBAUG';
    const text = JSON.stringify({
      format: 'open-recorder-backup', version: 1,
      notes: [{ id: 'n', text: 'Talk', clips: [{ id: 'c', mimeType: type }] }],
      audio: { c: { type, data: encoded } },
    });
    const maxImportFileSize = window.RecorderBackup.maxImportFileSize;
    window.RecorderBackup.maxImportFileSize = text.length;
    const parsed = window.RecorderBackup.parseIncrementally(text);
    const audio = await parsed.audio.get('c');
    const lastBytes = Array.from(new Uint8Array(await audio.slice(-3).arrayBuffer()));
    let tooLarge = false;
    try {
      window.RecorderBackup.parseIncrementally(text + ' ');
    } catch (error) {
      tooLarge = error.message === 'Backup is too large';
    }
    window.RecorderBackup.maxImportFileSize = maxImportFileSize;
    return {
      notes: parsed.notes.length,
      hasAudio: parsed.audio.has('c'),
      audioType: audio.type,
      audioSize: audio.size,
      lastBytes: lastBytes,
      tooLarge,
      maxImportFileSize,
    };
  });
  expect(result).toMatchObject({
    notes: 1,
    hasAudio: true,
    audioType: 'audio/wav',
    audioSize: 786435,
    lastBytes: [4, 5, 6],
    tooLarge: true,
    maxImportFileSize: 400e6,
  });
});

test('stores each restored clip before decoding the next', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__decodedClips = [];
    const parse = window.RecorderBackup.parseIncrementally;
    window.RecorderBackup.parseIncrementally = (text) => {
      const result = parse(text);
      const get = result.audio.get;
      result.audio.get = (id) => { window.__decodedClips.push(id); return get(id); };
      return result;
    };
    const put = window.RecorderStorage.putClip;
    window.RecorderStorage.putClip = (id, blob) => id === 'one'
      ? new Promise((resolve) => { window.__releaseAudio = () => resolve(put(id, blob)); })
      : put(id, blob);
  });
  const clip = (id) => ({ id, mimeType: 'audio/wav', duration: 1000 });
  const audio = { type: 'audio/wav', data: makeWav(1).toString('base64') };
  await importFile(page, 'backup.json', JSON.stringify({
    format: 'open-recorder-backup', version: 1,
    notes: [{ id: 'n', text: 'Talk', clips: [clip('one'), clip('two')] }],
    audio: { one: audio, two: audio },
  }));
  await expect.poll(() => page.evaluate(() => Boolean(window.__releaseAudio))).toBe(true);
  expect(await page.evaluate(() => window.__decodedClips)).toEqual(['one']);
  await page.evaluate(() => window.__releaseAudio());
  await expect(page.locator('#toast-message')).toContainText('1 note imported');
  expect(await page.evaluate(() => window.__decodedClips)).toEqual(['one', 'two']);
});

test('an imported note with an impossible date does not break the list', async ({ page }) => {
  await page.goto('/');
  await page.fill('#editor', 'Good note');
  await importFile(page, 'bad.json', JSON.stringify({
    format: 'open-recorder-backup', version: 1, notes: [{ id: 'bad', text: 'Bad date', createdAt: 1e20, updatedAt: 1e20 }],
  }));
  await expect(page.locator('.note-item')).toHaveCount(2);
  await page.reload();
  await expect(page.locator('.note-item')).toHaveCount(2);
});

test('transcription messages never cut short the undo of a deletion', async ({ page }) => {
  await page.addInitScript(mockAudio, makeWav(3, [[1, 2]]).toString('base64'));
  await page.addInitScript(mockEngine);
  await page.goto('/');
  await page.evaluate(() => { window.__engineHangs = true; });
  await page.selectOption('#engine', 'whisper');
  await page.click('#toggle');
  await expect(page.locator('#status')).toHaveText('Recording…');
  await page.click('#toggle');
  await expect(page.locator('#transcribing')).toContainText('50%');
  await page.getByRole('button', { name: /^Delete audio/ }).click();
  await page.click('#cancel-transcribing');
  await expect(page.locator('#transcribing')).toBeHidden();
  await importFile(page, 'broken.mp3', 'not audio', 'audio/mpeg');
  await page.waitForTimeout(300);
  await expect(page.locator('#toast-message')).toHaveText('Audio deleted.');
  await page.click('#toast-action');
  await expect(page.locator('.clip audio')).toHaveCount(1);
  await expect(page.locator('#toast-message')).toContainText('“broken.mp3” couldn’t be read');
  expect(await page.evaluate(() => window.RecorderStorage.listClipIds())).toHaveLength(1);
});

test('stops recording when the microphone is lost', async ({ page }) => {
  await page.addInitScript(mockAudio, makeWav(3, [[1, 2]]).toString('base64'));
  await page.addInitScript(mockEngine);
  await page.goto('/');
  await page.selectOption('#engine', 'whisper');
  await page.click('#toggle');
  await expect(page.locator('#status')).toHaveText('Recording…');
  await page.evaluate(() => window.__recorder.stop());
  await expect(page.locator('#status')).toContainText('microphone is no longer available');
  await expect(page.locator('#toggle')).toHaveText('Start recording');
  await expect(page.locator('#editor')).toHaveValue('First sentence. Second sentence.');
});

const backupFile = (note, audio = {}) => JSON.stringify({ format: 'open-recorder-backup', version: 1, notes: [note], audio });
const savedClip = { id: 'c', mimeType: 'audio/wav', duration: 1000 };
const savedAudio = { c: { type: 'audio/wav', data: makeWav(1).toString('base64') } };

test('keeps warning when restored audio cannot be stored', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    window.__put = window.RecorderStorage.putClip;
    window.RecorderStorage.putClip = () => Promise.reject(new DOMException('Full', 'QuotaExceededError'));
  });
  const file = backupFile({ id: 'n', text: 'Talk', updatedAt: 1, clips: [savedClip] }, savedAudio);
  await importFile(page, 'backup.json', file);
  await expect(page.locator('#toast-message')).toContainText('1 note imported. Not all audio could be stored');
  await expect(page.locator('#restore-warning')).toBeVisible();
  await page.screenshot({ path: 'test-results/screenshots/incomplete-restore.png', fullPage: true });
  await page.evaluate(() => { window.RecorderStorage.putClip = window.__put; });
  await importFile(page, 'backup.json', file);
  await expect(page.locator('#restore-warning')).toBeHidden();
});

test('adds audio from an older backup without replacing newer text, and shows it at once', async ({ page }) => {
  await page.goto('/');
  const note = { id: 'n', text: 'Old', createdAt: 1, updatedAt: 1, clips: [savedClip] };
  await importFile(page, 'backup.json', backupFile(note, savedAudio));
  await page.locator('.note-item').click();
  await page.evaluate(() => window.RecorderStorage.deleteClip('c'));
  await page.reload();
  await expect(page.locator('.clip')).toContainText('audio unavailable');
  await page.fill('#editor', 'Newer');
  await importFile(page, 'backup.json', backupFile(note, savedAudio));
  await expect(page.locator('#toast-message')).toContainText('1 updated');
  await expect(page.locator('.clip audio')).toHaveCount(1);
  await expect(page.locator('#editor')).toHaveValue('Newer');
});

test('shows an imported newer note before its audio is written and keeps its empty timestamps', async ({ page }) => {
  await page.goto('/');
  const segments = [{ start: 0, end: 3, time: 1000, endTime: 2000, recording: 'r' }];
  await importFile(page, 'old.json', backupFile({ id: 'n', text: 'Old', createdAt: 1, updatedAt: 1, segments }));
  await page.locator('.note-item').click();
  await expect(page.locator('.segment')).toHaveCount(1);
  await page.evaluate(() => { window.RecorderStorage.putClip = () => new Promise(() => {}); });
  await importFile(page, 'new.json', backupFile(
    { id: 'n', text: 'New', createdAt: 1, updatedAt: Date.now() + 1000, segments: [], clips: [savedClip] }, savedAudio));
  await expect(page.locator('#editor')).toHaveValue('New');
  await expect(page.locator('.segment')).toHaveCount(0);
});

test('does not switch engines from an import prompt while recording', async ({ page }) => {
  await page.addInitScript(mockSpeech);
  await page.goto('/');
  await importFile(page, 'talk.wav', makeWav(1), 'audio/wav');
  await page.click('#toggle');
  await page.click('#toast-action');
  await expect(page.locator('#toast-message')).toContainText('Stop recording');
  await expect(page.locator('#engine')).toHaveValue('browser');
  await expect(page.locator('#privacy-text')).not.toContainText('not uploaded');
});

test('cancelling covers audio being prepared and waiting requests', async ({ page }) => {
  await page.addInitScript(mockEngine);
  await page.goto('/');
  const outcome = await page.evaluate(async () => {
    const transcriber = window.RecorderTranscriber;
    let ready;
    const requests = [new Promise((resolve) => { ready = resolve; }), new Float32Array(16000)]
      .map((audio) => transcriber.transcribe(audio, 'en', () => {}).then(() => 'done', (error) => error.stage));
    transcriber.cancel();
    const stages = await Promise.all(requests);
    ready(new Float32Array(16000));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const started = Boolean(window.__engineRequest);
    const next = await transcriber.transcribe(new Float32Array(16000), 'en', () => {});
    return { stages, started, next: next.length };
  });
  expect(outcome).toEqual({ stages: ['cancelled', 'cancelled'], started: false, next: 2 });
});

test('a loud transient does not trim away quieter speech', async ({ page }) => {
  await page.addInitScript(() => {
    window.Worker = class {
      postMessage() {
        setTimeout(() => this.onmessage({ data: { type: 'result', chunks: [
          { timestamp: [0, 5], text: ' Quiet speech.' },
        ] } }), 0);
      }
      terminate() {}
    };
  });
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const rate = window.RecorderTranscriber.SAMPLE_RATE;
    const samples = new Float32Array(rate * 5);
    samples.fill(0.03, rate, rate * 2);
    samples.fill(1, rate * 4, rate * 4.02);
    return window.RecorderTranscriber.transcribe(samples, 'en', () => {});
  });
  expect(result[0].time).toBe(1000);
  expect(result[0].endTime).toBe(4020);
});

test('saves a finished transcription once', async ({ page }) => {
  await page.addInitScript(mockAudio, makeWav(10, [[2, 3], [6, 8]]).toString('base64'));
  await page.addInitScript(mockEngine);
  await page.goto('/');
  await page.selectOption('#engine', 'whisper');
  await page.evaluate(() => {
    window.__saved = [];
    const save = window.RecorderStorage.saveNote;
    window.RecorderStorage.saveNote = (note) => { window.__saved.push(note.text); return save(note); };
  });
  await page.click('#toggle');
  await expect(page.locator('#status')).toHaveText('Recording…');
  await page.click('#toggle');
  await expect(page.locator('#editor')).toHaveValue('First sentence. Second sentence.');
  expect((await page.evaluate(() => window.__saved)).filter(Boolean)).toEqual(['First sentence. Second sentence.']);
});

test('keeps the right timestamp when one of two identical sentences is deleted', async ({ page }) => {
  await page.goto('/');
  const segment = (start, time) => ({ start, end: start + 6, time, endTime: time + 1000, recording: 'r' });
  await importFile(page, 'twice.json', backupFile(
    { id: 'n', text: 'Hello. Hello.', createdAt: 1, updatedAt: 1, segments: [segment(0, 1000), segment(7, 5000)] }));
  await page.locator('.note-item').click();
  await page.locator('#editor').evaluate((editor) => { editor.focus(); editor.setSelectionRange(0, 7); });
  await page.keyboard.press('Delete');
  await expect(page.locator('.segment')).toHaveText(['00:05Hello.']);
});

test('warns while captured audio is pending or cannot be stored', async ({ page }) => {
  await page.addInitScript(mockAudio, makeWav(1).toString('base64'));
  await page.addInitScript(mockEngine);
  await page.goto('/');
  await page.evaluate(() => {
    window.RecorderStorage.putClip = () => new Promise((resolve, reject) => { window.__rejectAudio = reject; });
  });
  await page.selectOption('#engine', 'whisper');
  await page.click('#toggle');
  await expect(page.locator('#status')).toHaveText('Recording…');
  await page.click('#toggle');
  await expect.poll(() => page.evaluate(() => Boolean(window.__rejectAudio))).toBe(true);
  const warns = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  expect(await warns()).toBe(true);
  await page.evaluate(() => window.__rejectAudio(new DOMException('Full', 'QuotaExceededError')));
  await expect(page.locator('#restore-warning')).toBeVisible();
  expect(await warns()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await expect(page.locator('#restore-warning')).toBeVisible();
});

test('warns before final recorder events and on failed media import', async ({ page }) => {
  await page.addInitScript(mockAudio, makeWav(1).toString('base64'));
  await page.addInitScript(mockEngine);
  await page.goto('/');
  await page.selectOption('#engine', 'whisper');
  await page.click('#toggle');
  await expect(page.locator('#status')).toHaveText('Recording…');
  await page.evaluate(() => { window.__recorder.stop = function () { this.state = 'inactive'; }; });
  await page.click('#toggle');
  expect(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
  await page.evaluate(() => {
    window.__recorder.dispatchEvent(new Event('stop'));
    window.RecorderStorage.putClip = () => Promise.reject(new Error('Full'));
  });
  await importFile(page, 'talk.wav', makeWav(1), 'audio/wav');
  await expect(page.locator('#restore-warning')).toBeVisible();
  await expect(page.locator('.clip audio')).toHaveCount(1);
});

test('failed restore makes missing audio available from memory', async ({ page }) => {
  await page.goto('/');
  const note = { id: 'n', text: 'Old', createdAt: 1, updatedAt: 1, clips: [savedClip] };
  await importFile(page, 'backup.json', backupFile(note, savedAudio));
  await page.locator('.note-item').click();
  await page.evaluate(() => window.RecorderStorage.deleteClip('c'));
  await page.reload();
  await expect(page.locator('.clip')).toContainText('audio unavailable');
  await page.evaluate(() => { window.RecorderStorage.putClip = () => Promise.reject(new Error('Full')); });
  await importFile(page, 'backup.json', backupFile(note, savedAudio));
  await expect(page.locator('#restore-warning')).toBeVisible();
  await expect(page.locator('.clip audio')).toHaveCount(1);
  await expect(page.locator('.clip a')).toHaveCount(1);
});

test('reports busy notes rather than claiming they are already restored', async ({ page }) => {
  await page.addInitScript(mockAudio, makeWav(2).toString('base64'));
  await page.addInitScript(mockEngine);
  await page.goto('/');
  await page.evaluate(() => { window.__engineHangs = true; });
  await page.selectOption('#engine', 'whisper');
  await page.click('#toggle');
  await expect(page.locator('#status')).toHaveText('Recording…');
  await page.click('#toggle');
  await expect(page.locator('#transcribing')).toBeVisible();
  const note = await page.evaluate(() => window.RecorderStorage.loadNotes()[0]);
  await importFile(page, 'backup.json', backupFile({ ...note, text: 'Newer backup', updatedAt: Date.now() + 10000 }));
  await expect(page.locator('#toast-message')).toContainText('1 note busy. Retry');
  await page.click('#cancel-transcribing');
});

test('restores matching JSON segments after Markdown', async ({ page }) => {
  await page.goto('/');
  const note = { id: 'n', text: 'Hello.', createdAt: 1, updatedAt: 2,
    segments: [{ start: 0, end: 6, time: 1000, endTime: 2000, recording: 'r' }] };
  const markdown = await page.evaluate((n) => window.RecorderText.notesToMarkdown([n]), note);
  await importFile(page, 'note.md', markdown);
  await page.locator('.note-item').click();
  await expect(page.locator('.segment')).toHaveCount(0);
  await importFile(page, 'note.json', backupFile(note));
  await expect(page.locator('.segment')).toHaveCount(1);
});

test('prevents a second backup while the first is running', async ({ page }) => {
  await page.goto('/');
  await page.fill('#editor', 'Note');
  await page.evaluate(() => {
    window.__backups = 0;
    window.RecorderBackup.create = () => { window.__backups++; return new Promise((resolve) => { window.__finishBackup = resolve; }); };
  });
  await page.click('#backup');
  await page.fill('#editor', 'Edited note');
  await expect(page.locator('#backup')).toBeDisabled();
  await page.evaluate(() => document.getElementById('backup').dispatchEvent(new MouseEvent('click')));
  expect(await page.evaluate(() => window.__backups)).toBe(1);
  await page.evaluate(() => window.__finishBackup({ files: [], missing: 0 }));
  await expect(page.locator('#backup')).toBeEnabled();
});

test('restores segments on editor undo and redo and refreshes clip controls', async ({ page }) => {
  await page.addInitScript(mockEngine);
  await page.goto('/');
  await page.selectOption('#engine', 'whisper');
  const note = { id: 'n', text: 'Hello.', createdAt: 1, updatedAt: 1, clips: [savedClip],
    segments: [{ start: 0, end: 6, time: 1000, endTime: 2000, recording: 'c' }] };
  await importFile(page, 'note.json', backupFile(note, savedAudio));
  await page.locator('.note-item').click();
  await expect(page.getByRole('button', { name: /Transcribe audio/ })).toBeHidden();
  await page.locator('#editor').focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await expect(page.locator('.segment')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Transcribe audio/ })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#editor')).toHaveValue('Hello.');
  await expect(page.locator('.segment')).toHaveText(['00:01Hello.']);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(page.locator('#editor')).toHaveValue('');
  await expect(page.locator('.segment')).toHaveCount(0);
});

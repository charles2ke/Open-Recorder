(function () {
  'use strict';

  const T = window.RecorderText;
  const store = window.RecorderStorage;
  const backup = window.RecorderBackup;
  const transcriber = window.RecorderTranscriber;
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const canRecordAudio = Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  const hasWebShare = typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  // Deleted audio is kept at least this long, even if another tab starts and removes unused audio meanwhile.
  // It is far longer than the undo message, which stays open while hovered or focused.
  const UNDO_GRACE_MS = 60 * 60 * 1000;
  // Roughly how long after someone starts speaking the first interim text arrives.
  const INTERIM_DELAY_MS = 500;

  const toggleBtn = document.getElementById('toggle');
  const languageSelect = document.getElementById('language');
  const statusEl = document.getElementById('status');
  const timerEl = document.getElementById('timer');
  const commandsInput = document.getElementById('voice-commands');
  const commandsNote = document.getElementById('voice-commands-note');
  const audioInput = document.getElementById('save-audio');
  const audioOption = document.getElementById('save-audio-option');
  const shortcutEl = document.getElementById('shortcut');
  const storageWarningEl = document.getElementById('storage-warning');
  const restoreWarningEl = document.getElementById('restore-warning');
  const titleInput = document.getElementById('title');
  const newNoteBtn = document.getElementById('new-note');
  const transcriptEl = document.getElementById('transcript');
  const finalEl = document.getElementById('final');
  const interimEl = document.getElementById('interim');
  const editorEl = document.getElementById('editor');
  const placeholderEl = document.getElementById('placeholder');
  const statsEl = document.getElementById('note-stats');
  const announcementsEl = document.getElementById('announcements');
  const clipsEl = document.getElementById('clips');
  const copyBtn = document.getElementById('copy');
  const downloadBtn = document.getElementById('download');
  const clearBtn = document.getElementById('clear');
  const deleteNoteBtn = document.getElementById('delete-note');
  const notesListEl = document.getElementById('notes-list');
  const notesCountEl = document.getElementById('notes-count');
  const notesEmptyEl = document.getElementById('notes-empty');
  const exportAllBtn = document.getElementById('export-all');
  const privacyEl = document.getElementById('privacy');
  const privacyTextEl = document.getElementById('privacy-text');
  const privacyOkBtn = document.getElementById('privacy-ok');
  const engineSelect = document.getElementById('engine');
  const engineHintEl = document.getElementById('engine-hint');
  const transcribingEl = document.getElementById('transcribing');
  const transcribingTextEl = document.getElementById('transcribing-text');
  const transcribingProgressEl = document.getElementById('transcribing-progress');
  const cancelTranscribingBtn = document.getElementById('cancel-transcribing');
  const segmentsEl = document.getElementById('segments');
  const segmentsListEl = document.getElementById('segments-list');
  const printBtn = document.getElementById('print');
  const printViewEl = document.getElementById('print-view');
  const summarizeBtn = document.getElementById('summarize');
  const summaryEl = document.getElementById('summary');
  const summaryContentEl = document.getElementById('summary-content');
  const closeSummaryBtn = document.getElementById('close-summary');
  const searchInput = document.getElementById('search');
  const searchEmptyEl = document.getElementById('search-empty');
  const importBtn = document.getElementById('import');
  const importFileInput = document.getElementById('import-file');
  const backupBtn = document.getElementById('backup');
  const backupAudioInput = document.getElementById('backup-audio');
  const timestampsInput = document.getElementById('timestamps');
  const toastEl = document.getElementById('toast');
  const toastMessageEl = document.getElementById('toast-message');
  const toastActionBtn = document.getElementById('toast-action');

  const settings = Object.assign({
    lang: '', voiceCommands: true, saveAudio: false, engine: 'browser', privacySeen: false, backupAudio: true, timestamps: false,
  }, store.loadSettings());
  // Audio recorded in this tab that has not been written to IndexedDB (yet).
  const sessionBlobs = new Map();
  const pendingAudioByNote = new Map();
  // Ids of clips whose audio could not be stored.
  const unrestored = new Set();
  const notes = new Map(store.loadNotes().map(function (note) { return [note.id, note]; }));
  let currentId = null;
  let recognition = null;
  // The active recording: { id, engine, noteId, startedAt, endedAt, origin, lastStart, lastEnd, timer, audio }.
  // `origin` is the moment timestamps count from: the start of the audio once it is being saved.
  let session = null;
  let liveInterim = '';
  let toast = null;
  const waitingToasts = [];
  let renderedClipsKey = '';
  let clipUrls = [];
  let renderedSegmentsKey = '';
  // Players of the shown clips, by clip id: { audio, ready }, where `ready` resolves once the audio can seek.
  const players = new Map();
  // Ids of clips waiting for, or in, on-device transcription.
  const transcribing = new Set();
  let backingUp = false;
  // The text the open summary was made from.
  let summarized = null;
  // The search match opened last, so clicking its note again moves on to the next one: { id, query, index }.
  let openedMatch = null;

  // ---- Notes ----

  function newId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  function createNote() {
    const note = { id: newId(), title: '', text: '', createdAt: 0, updatedAt: 0, duration: 0, clips: [], segments: [] };
    notes.set(note.id, note);
    return note;
  }

  function currentNote() {
    return notes.get(currentId);
  }

  function selectNote(id) {
    currentId = id;
    store.setCurrentId(id);
  }

  function isEmpty(note) {
    return !note.text.trim() && !note.title.trim() && note.clips.length === 0;
  }

  function savedNotes() {
    return Array.from(notes.values())
      .filter(function (note) { return !isEmpty(note); })
      .sort(function (a, b) { return b.createdAt - a.createdAt; });
  }

  // Empty notes are not stored, so a new note only shows up in the list once it has content.
  function persist(note) {
    let saved;
    if (isEmpty(note)) {
      saved = store.removeNote(note.id);
    } else {
      if (!note.createdAt) note.createdAt = Date.now();
      saved = store.saveNote(note);
    }
    if (!saved) storageWarningEl.hidden = false;
    return saved;
  }

  // `editStart` is where the editor changed the text, if known.
  function setText(note, text, editStart) {
    note.segments = T.shiftSegments(note.segments, note.text, text, editStart);
    note.text = text;
  }

  function touch(note) {
    note.updatedAt = Date.now();
    persist(note);
  }

  function saveSettings() {
    if (!store.saveSettings(settings)) storageWarningEl.hidden = false;
  }

  function usesWhisper() {
    return settings.engine === 'whisper' && transcriber.isSupported();
  }

  function canRecord() {
    return usesWhisper() ? canRecordAudio : Boolean(SpeechRecognition);
  }

  // Where this browser's speech service sends audio. Chrome and Safari also appear in other browsers' user agents.
  function describePrivacy() {
    const agent = navigator.userAgent;
    if (usesWhisper()) {
      return 'Audio is transcribed on this device and is not uploaded. The speech engine is downloaded from jsDelivr and ' +
        'Hugging Face the first time, so they can see that you use it, but not what you say.';
    }
    if (!SpeechRecognition) {
      return 'This browser has no speech service, so no audio is sent anywhere. Notes are stored only on this device.';
    }
    let service = 'this browser sends your voice to the speech service it uses, which is usually online';
    if (/Edg\//.test(agent)) service = 'Edge sends your voice to Microsoft’s speech service';
    else if (/Safari\//.test(agent) && !/Chrome\/|Android/.test(agent)) {
      service = 'this browser uses Apple’s speech recognition, which may send your voice to Apple';
    } else if (/Chrome\//.test(agent) && !/OPR\/|SamsungBrowser|Vivaldi|EdgA\//.test(agent) && !navigator.brave) {
      service = 'Chrome sends your voice to Google’s speech service';
    }
    return 'While you record, ' + service + ' to turn it into text. Notes and saved audio are stored only on this device.';
  }

  function speechOptions() {
    return { voiceCommands: settings.voiceCommands && T.supportsVoiceCommands(languageSelect.value) };
  }

  function formatDate(ms) {
    return dateFormat.format(new Date(ms));
  }

  function fileStamp(ms) {
    return new Date(ms || Date.now()).toISOString().replace(/[:.]/g, '-');
  }

  function downloadFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  // ---- Rendering ----

  function setStatus(text, live) {
    statusEl.textContent = text;
    statusEl.classList.toggle('live', Boolean(live));
  }

  // While recording, a read-only live view shows interim text; otherwise the transcript is an editable textarea.
  function renderTranscript() {
    const note = currentNote();
    const live = Boolean(session);
    const wasLive = !transcriptEl.hidden;
    const editorHadFocus = document.activeElement === editorEl;
    const interim = live ? T.speechSuffix(note.text, liveInterim, speechOptions()) : '';

    finalEl.textContent = note.text;
    interimEl.textContent = interim;
    transcriptEl.hidden = !live;
    editorEl.hidden = live;
    if (editorEl.value !== note.text) setEditorValue(note.text);
    placeholderEl.hidden = Boolean(note.text || interim);

    if (live) {
      transcriptEl.scrollTop = transcriptEl.scrollHeight;
      if (editorHadFocus) toggleBtn.focus();
    } else if (wasLive) {
      editorEl.scrollTop = editorEl.scrollHeight;
    }
  }

  // Keeps the caret in place when text changes underneath it (e.g. results arriving after stopping).
  function setEditorValue(text) {
    const focused = document.activeElement === editorEl;
    const start = editorEl.selectionStart;
    const end = editorEl.selectionEnd;
    editorEl.value = text;
    if (focused) editorEl.setSelectionRange(Math.min(start, text.length), Math.min(end, text.length));
  }

  function renderTitle() {
    const note = currentNote();
    if (titleInput.value !== note.title) titleInput.value = note.title;
    titleInput.placeholder = T.summarize(note.text) || 'Untitled note';
  }

  function renderStats() {
    const note = currentNote();
    const parts = [T.pluralize(T.countWords(note.text), 'word')];
    if (note.duration >= 1000) parts.push(T.formatDuration(note.duration) + ' recorded');
    statsEl.textContent = parts.join(' · ');
  }

  function renderTimer() {
    timerEl.hidden = !session;
    if (session) timerEl.textContent = T.formatDuration(Date.now() - session.startedAt);
  }

  function renderControls() {
    const recording = Boolean(session);
    const note = currentNote();
    const hasText = Boolean(note.text.trim());
    const commandsAvailable = Boolean(SpeechRecognition) && !usesWhisper() && T.supportsVoiceCommands(languageSelect.value);

    toggleBtn.disabled = !canRecord();
    engineSelect.disabled = recording;
    engineSelect.value = usesWhisper() ? 'whisper' : 'browser';
    engineHintEl.hidden = !usesWhisper();
    languageSelect.disabled = !SpeechRecognition && !usesWhisper();
    privacyTextEl.textContent = describePrivacy();
    privacyEl.classList.toggle('seen', settings.privacySeen);
    privacyOkBtn.hidden = settings.privacySeen;
    printBtn.disabled = !hasText;
    summarizeBtn.disabled = !hasText;
    importBtn.disabled = recording;
    toggleBtn.textContent = recording ? 'Stop recording' : 'Start recording';
    toggleBtn.classList.toggle('recording', recording);
    copyBtn.disabled = !hasText;
    downloadBtn.disabled = !hasText;
    clearBtn.disabled = !note.text;
    newNoteBtn.disabled = recording || isEmpty(note);
    deleteNoteBtn.disabled = recording || pendingAudioByNote.has(currentId) || isEmpty(note);
    commandsInput.disabled = !commandsAvailable;
    commandsInput.checked = commandsAvailable && settings.voiceCommands;
    commandsNote.hidden = !SpeechRecognition || commandsAvailable;
    commandsNote.textContent = usesWhisper() ? '(browser speech service only)' : '(English only)';
    // On-device transcription works from the saved audio, which also means nothing is lost if it fails.
    audioInput.disabled = recording || !SpeechRecognition || !canRecordAudio || usesWhisper();
    audioInput.checked = canRecordAudio && (usesWhisper() || Boolean(settings.saveAudio));
    audioOption.title = !canRecordAudio
      ? 'Audio recording is not supported in this browser.'
      : usesWhisper() ? 'On-device transcription always saves the audio.'
        : recording ? 'Stop recording to change this.' : '';
  }

  function describeNote(note) {
    const parts = [formatDate(note.createdAt), T.pluralize(T.countWords(note.text), 'word')];
    if (note.duration >= 1000) parts.push(T.formatDuration(note.duration));
    if (note.clips.length) parts.push(T.pluralize(note.clips.length, 'audio clip'));
    return parts.join(' · ');
  }

  function renderNotesList() {
    const all = savedNotes();
    const query = searchInput.value;
    const searching = Boolean(query.trim());
    const list = searching ? all.filter(function (note) {
      return T.findMatches(note.title, query).length || T.findMatches(note.text, query).length;
    }) : all;
    const focused = document.activeElement;
    const focusedId = focused && focused.classList && focused.classList.contains('note-item') ? focused.dataset.id : null;

    notesCountEl.textContent = !all.length ? '' : '(' + (searching ? list.length + ' of ' : '') + all.length + ')';
    notesEmptyEl.hidden = all.length > 0;
    searchEmptyEl.hidden = !searching || !all.length || list.length > 0;
    searchInput.hidden = !all.length;
    exportAllBtn.disabled = all.length === 0;
    backupBtn.disabled = backingUp || all.length === 0;
    notesListEl.replaceChildren(...list.map(function (note) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'note-item';
      button.dataset.id = note.id;
      if (note.id === currentId) button.setAttribute('aria-current', 'true');
      button.disabled = Boolean(session) && note.id !== currentId;
      const title = document.createElement('span');
      title.className = 'note-title';
      highlight(title, T.noteTitle(note), query);
      const meta = document.createElement('span');
      meta.className = 'note-meta';
      meta.textContent = describeNote(note);
      button.append(title, meta);
      const matches = T.findMatches(note.text, query);
      if (matches.length) {
        const snippet = document.createElement('span');
        snippet.className = 'note-snippet';
        const parts = T.matchSnippet(note.text, matches[0]);
        snippet.append(parts[0], createMark(parts[1]), parts[2]);
        button.append(snippet);
        meta.textContent += ' · ' + matches.length + (matches.length === 1 ? ' match' : ' matches');
      }
      item.append(button);
      return item;
    }));

    if (focusedId) {
      const button = noteItem(focusedId);
      if (button && !button.disabled) button.focus();
    }
  }

  function createMark(text) {
    const mark = document.createElement('mark');
    mark.textContent = text;
    return mark;
  }

  function highlight(element, text, query) {
    let position = 0;
    element.textContent = '';
    T.findMatches(text, query).forEach(function (match) {
      element.append(text.slice(position, match.start), createMark(text.slice(match.start, match.end)));
      position = match.end;
    });
    element.append(text.slice(position));
  }

  // Selects a match in the open note and scrolls to it. A textarea can't tell where its text is, so the
  // identically styled live view is shown for a moment to measure it.
  function revealMatch(match) {
    const range = document.createRange();
    transcriptEl.hidden = false;
    range.setStart(finalEl.firstChild, match.start);
    range.setEnd(finalEl.firstChild, match.end);
    const top = range.getBoundingClientRect().top - transcriptEl.getBoundingClientRect().top + transcriptEl.scrollTop;
    transcriptEl.hidden = true;
    editorEl.focus({ preventScroll: true });
    editorEl.setSelectionRange(match.start, match.end);
    editorEl.scrollTop = top - editorEl.clientHeight / 3;
    editorEl.scrollIntoView({ block: 'center' });
  }

  function openSearchResult(id, query) {
    const note = notes.get(id);
    const matches = T.findMatches(note.text, query);
    const next = openedMatch && openedMatch.id === id && openedMatch.query === query ? openedMatch.index + 1 : 0;
    openedMatch = { id: id, query: query, index: matches.length ? next % matches.length : 0 };
    selectNote(id);
    renderAll();
    if (matches.length) {
      revealMatch(matches[openedMatch.index]);
      return;
    }
    const match = T.findMatches(note.title, query)[0];
    titleInput.focus();
    if (match) titleInput.setSelectionRange(match.start, match.end);
  }

  function noteItem(id) {
    return notesListEl.querySelector('[data-id="' + CSS.escape(id) + '"]');
  }

  // Updates one entry in place, which is cheaper than rebuilding the list on every keystroke.
  function refreshNoteInList(note) {
    const button = noteItem(note.id);
    if (Boolean(button) === isEmpty(note) || searchInput.value.trim()) {
      renderNotesList();
    } else if (button) {
      button.querySelector('.note-title').textContent = T.noteTitle(note);
      button.querySelector('.note-meta').textContent = describeNote(note);
    }
  }

  function audioExtension(type) {
    if (/ogg/i.test(type)) return '.ogg';
    if (/mp4|aac|m4a/i.test(type)) return '.m4a';
    if (/mpeg|mp3/i.test(type)) return '.mp3';
    if (/wav/i.test(type)) return '.wav';
    return '.webm';
  }

  // Chrome only shares files whose type exactly matches one it allows, so codecs are left out and MP4 audio is audio/x-m4a.
  const SHARE_TYPES = { '.ogg': 'audio/ogg', '.m4a': 'audio/x-m4a', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.webm': 'audio/webm' };

  // Opens the device's share menu, so the clip can be sent with WhatsApp, Telegram, Messages, email and so on.
  function sendFile(file) {
    navigator.share({ files: [file] }).catch(function (error) {
      // AbortError: the share menu was closed. InvalidStateError: the share menu is already open.
      if (error && (error.name === 'AbortError' || error.name === 'InvalidStateError')) return;
      showToast('Audio couldn’t be sent. Download it and attach it to a message instead.');
    });
  }

  function loadClip(id) {
    if (sessionBlobs.has(id)) return Promise.resolve(sessionBlobs.get(id));
    return store.getClip(id).catch(function () { return null; });
  }

  // Chrome's MediaRecorder writes WebM files without a duration, which breaks seeking.
  // Seeking far past the end once makes the browser work out the real duration.
  function fixUnknownDuration(audio, onReady) {
    audio.addEventListener('loadedmetadata', function () {
      if (audio.duration !== Infinity) {
        onReady();
        return;
      }
      audio.addEventListener('durationchange', function reset() {
        if (audio.duration === Infinity) return;
        audio.removeEventListener('durationchange', reset);
        audio.currentTime = 0;
        onReady();
      });
      audio.currentTime = 1e101;
    }, { once: true });
  }

  function renderClip(note, clip, index) {
    const name = 'Audio ' + (index + 1);
    const item = document.createElement('li');
    item.className = 'clip';
    const label = document.createElement('span');
    label.className = 'clip-label';
    label.textContent = name + ' · ' + T.formatDuration(clip.duration);
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'metadata';
    audio.setAttribute('aria-label', name);
    const send = document.createElement('button');
    send.type = 'button';
    send.textContent = 'Send';
    send.hidden = true;
    send.setAttribute('aria-label', 'Send ' + name.toLowerCase());
    const link = document.createElement('a');
    link.className = 'button';
    link.textContent = 'Download';
    link.setAttribute('aria-label', 'Download ' + name.toLowerCase());
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Delete';
    remove.setAttribute('aria-label', 'Delete ' + name.toLowerCase());
    remove.addEventListener('click', function () { deleteClip(note.id, clip.id); });
    const transcribe = document.createElement('button');
    transcribe.type = 'button';
    transcribe.textContent = 'Transcribe';
    transcribe.hidden = !canTranscribe(note, clip);
    transcribe.setAttribute('aria-label', 'Transcribe ' + name.toLowerCase());
    transcribe.addEventListener('click', function () { transcribeClip(note.id, clip.id); });
    item.append(label, audio, transcribe, send, link, remove);

    loadClip(clip.id).then(function (blob) {
      if (!item.isConnected) return;
      if (!blob) {
        label.textContent += ' (audio unavailable)';
        audio.remove();
        send.remove();
        transcribe.remove();
        link.remove();
        return;
      }
      const url = URL.createObjectURL(blob);
      const extension = audioExtension(blob.type || clip.mimeType);
      const filename = 'recording-' + fileStamp(clip.createdAt) + extension;
      clipUrls.push(url);
      players.set(clip.id, { audio: audio, ready: new Promise(function (resolve) { fixUnknownDuration(audio, resolve); }) });
      audio.src = url;
      link.href = url;
      link.download = filename;
      // The file is prepared in advance because browsers only open the share menu straight after a click.
      const file = new File([blob], filename, { type: SHARE_TYPES[extension] });
      if (hasWebShare && navigator.canShare({ files: [file] })) {
        send.hidden = false;
        send.addEventListener('click', function () { sendFile(file); });
      }
    });
    return item;
  }

  // Offered for audio without any text yet, e.g. after a failed download.
  function canTranscribe(note, clip) {
    return usesWhisper() && !transcribing.has(clip.id) &&
      !note.segments.some(function (segment) { return segment.recording === clip.id; });
  }

  function renderClips() {
    const note = currentNote();
    const key = note.id + ':' + note.clips.map(function (clip) {
      return clip.id + (canTranscribe(note, clip) ? '*' : '');
    }).join(',');
    if (key === renderedClipsKey) return;
    renderedClipsKey = key;
    clipUrls.forEach(function (url) { URL.revokeObjectURL(url); });
    clipUrls = [];
    players.clear();
    clipsEl.replaceChildren(...note.clips.map(function (clip, index) { return renderClip(note, clip, index); }));
    clipsEl.hidden = note.clips.length === 0;
    segmentsEl.open = note.clips.length > 0;
  }

  function playFrom(recording, time) {
    const player = players.get(recording);
    if (!player) return;
    player.ready.then(function () {
      players.forEach(function (other) { if (other !== player) other.audio.pause(); });
      player.audio.currentTime = time / 1000;
      return player.audio.play();
    }).catch(function () { showToast('This audio couldn’t be played.'); });
  }

  function downloadSrt(note, segments) {
    const name = T.slugify(note.title) || 'transcript';
    const blob = new Blob([T.segmentsToSrt(note.text, segments)], { type: 'application/x-subrip;charset=utf-8' });
    downloadFile(blob, name + '-' + fileStamp() + '.srt');
  }

  // Segments are grouped by recording, because each recording's timestamps start from zero.
  function renderSegments() {
    const note = currentNote();
    const clipIds = note.clips.map(function (clip) { return clip.id; });
    const key = JSON.stringify([note.id, clipIds, note.segments, note.text]);
    if (key === renderedSegmentsKey) return;
    renderedSegmentsKey = key;
    segmentsEl.hidden = note.segments.length === 0;
    const recordings = Array.from(new Set(note.segments.map(function (segment) { return segment.recording; })));
    segmentsListEl.replaceChildren(...recordings.map(function (recording) {
      const segments = note.segments.filter(function (segment) { return segment.recording === recording; });
      const clipIndex = clipIds.indexOf(recording);
      const group = document.createElement('section');
      const header = document.createElement('div');
      header.className = 'segments-header';
      const label = document.createElement('span');
      label.className = 'clip-label';
      label.textContent = clipIndex === -1 ? 'Recording without saved audio' : 'Audio ' + (clipIndex + 1);
      const srt = document.createElement('button');
      srt.type = 'button';
      srt.textContent = 'Download .srt';
      srt.addEventListener('click', function () { downloadSrt(currentNote(), segments); });
      header.append(label, srt);
      const list = document.createElement('ol');
      list.append(...segments.map(function (segment) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'segment';
        button.disabled = clipIndex === -1;
        const time = document.createElement('span');
        time.className = 'segment-time';
        time.textContent = T.formatTimestamp(segment.time);
        const text = document.createElement('span');
        text.textContent = note.text.slice(segment.start, segment.end).trim();
        button.append(time, text);
        button.addEventListener('click', function () { playFrom(recording, segment.time); });
        item.append(button);
        return item;
      }));
      group.append(header, list);
      return group;
    }));
  }

  // A summary is only shown for the exact text it was made from.
  function renderSummary() {
    const note = currentNote();
    if (summarized && (summarized.id !== note.id || summarized.text !== note.text)) summarized = null;
    summaryEl.hidden = !summarized;
  }

  function renderNote() {
    renderTranscript();
    renderTitle();
    renderStats();
    renderControls();
    renderSegments();
    renderSummary();
  }

  function renderAll() {
    renderNote();
    transcribingEl.hidden = transcribing.size === 0;
    renderClips();
    renderTimer();
    restoreWarningEl.hidden = !Array.from(unrestored).some(function (id) { return sessionBlobs.has(id); });
    renderNotesList();
  }

  // ---- Toast with optional undo ----

  function scheduleToastExpiry() {
    if (!toast) return;
    clearTimeout(toast.timer);
    if (toastEl.matches(':hover, :focus-within')) return;
    toast.timer = setTimeout(function () {
      expireToast();
      showWaitingToast();
    }, toast.duration);
  }

  function closeToast() {
    const closed = toast;
    toast = null;
    if (closed) clearTimeout(closed.timer);
    toastEl.hidden = true;
    return closed;
  }

  function expireToast() {
    const expired = closeToast();
    if (expired && expired.onExpire) expired.onExpire();
  }

  function showWaitingToast() {
    if (!toast && waitingToasts.length) showToast.apply(null, waitingToasts.shift());
  }

  // Replacing an undo makes its deletion permanent, so only another undo may do that; other messages wait their turn.
  function showToast(message, options) {
    const opts = options || {};
    if (toast && toast.onAction && opts.action !== 'Undo') {
      waitingToasts.push([message, opts]);
      return;
    }
    expireToast();
    toastEl.hidden = false;
    toastMessageEl.textContent = message;
    toastActionBtn.hidden = !opts.action;
    toastActionBtn.textContent = opts.action || '';
    toast = { onAction: opts.onAction, onExpire: opts.onExpire, timer: 0, duration: opts.action ? 10000 : 6000 };
    scheduleToastExpiry();
  }

  toastActionBtn.addEventListener('click', function () {
    const active = closeToast();
    if (active && active.onAction) active.onAction();
    showWaitingToast();
  });
  toastEl.addEventListener('mouseenter', function () { if (toast) clearTimeout(toast.timer); });
  toastEl.addEventListener('focusin', function () { if (toast) clearTimeout(toast.timer); });
  toastEl.addEventListener('mouseleave', scheduleToastExpiry);
  toastEl.addEventListener('focusout', function () { setTimeout(scheduleToastExpiry, 0); });

  function focusTranscript() {
    (session ? toggleBtn : editorEl).focus();
  }

  // ---- Speech recognition ----

  // Adds recognized text to a note and links it to `timing`: { time, endTime, recording }.
  function appendSpeech(noteId, transcript, options, timing) {
    const note = notes.get(noteId);
    if (!note) return '';
    const addition = addSpeech(note, transcript, options, timing);
    if (addition) touch(note);
    return addition;
  }

  // Like appendSpeech, but leaves saving the note to the caller.
  function addSpeech(note, transcript, options, timing) {
    const addition = T.speechSuffix(note.text, transcript, options);
    if (!addition) return '';
    const spoken = addition.trim();
    const start = note.text.length + addition.indexOf(spoken);
    const end = start + spoken.length;
    const last = note.segments[note.segments.length - 1];
    note.text += addition;
    if (T.countWords(spoken)) {
      note.segments.push(Object.assign({ start: start, end: end }, timing));
    } else if (spoken && last && last.recording === timing.recording) {
      last.end = end;
    }
    return addition;
  }

  // When a phrase was spoken. `heardAt` is when its first interim text arrived, if there was any.
  function speechTiming(active, transcript, heardAt) {
    const end = Math.min(Date.now(), active.endedAt || Infinity);
    const start = heardAt
      ? Math.max(heardAt - INTERIM_DELAY_MS, active.lastStart)
      : Math.max(end - T.estimateSpeechMs(transcript), active.lastEnd);
    active.lastStart = Math.min(start, end);
    active.lastEnd = end;
    return {
      time: Math.max(0, active.lastStart - active.origin),
      endTime: Math.max(0, end - active.origin),
      recording: active.id,
    };
  }

  function createRecognition(active) {
    const noteId = active.noteId;
    const heardAt = new Map();
    const rec = new SpeechRecognition();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = languageSelect.value;

    rec.onstart = function () {
      if (recognition !== rec || !session) return;
      setStatus('Listening…', true);
    };

    // Results are bound to the note being recorded, so late results never land in another note.
    rec.onresult = function (event) {
      let interim = '';
      const added = [];
      if (recognition !== rec) return;
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          if (i >= event.resultIndex) {
            const transcript = result[0].transcript;
            const timing = speechTiming(active, transcript, heardAt.get(i));
            const addition = appendSpeech(noteId, transcript, speechOptions(), timing).trim();
            if (addition) added.push(addition);
          }
        } else {
          interim += result[0].transcript;
          if (!heardAt.has(i) && result[0].transcript.trim()) heardAt.set(i, Date.now());
        }
      }
      liveInterim = session ? interim : '';
      renderNote();
      if (added.length) {
        announcementsEl.textContent = added.join(' ');
        refreshNoteInList(notes.get(noteId));
      }
    };

    rec.onerror = function (event) {
      if (recognition !== rec) return;
      if (event.error === 'no-speech' || event.error === 'aborted') return;
      const denied = event.error === 'not-allowed' || event.error === 'service-not-allowed';
      endSession();
      setStatus(denied ? 'Microphone access was denied.' : 'Error: ' + event.error);
    };

    rec.onend = function () {
      if (recognition !== rec) return;
      liveInterim = '';
      heardAt.clear();
      renderNote();
      if (session) {
        // Browsers stop recognition after silence; restart to keep transcribing.
        try {
          rec.start();
          return;
        } catch (e) {
          endSession();
          setStatus('Recording stopped unexpectedly.');
        }
      }
      statusEl.classList.remove('live');
    };

    return rec;
  }

  function startRecognition() {
    setStatus('Starting…');
    recognition = createRecognition(session);
    try {
      recognition.start();
      return true;
    } catch (e) {
      endSession();
      setStatus('Could not start recording.');
      return false;
    }
  }

  function startRecording() {
    if (session || !canRecord()) return;
    const now = Date.now();
    session = {
      id: newId(), engine: usesWhisper() ? 'whisper' : 'browser', noteId: currentId,
      startedAt: now, endedAt: 0, origin: now, lastStart: now, lastEnd: now, timer: 0, audio: null,
    };
    liveInterim = '';
    if (session.engine === 'whisper') {
      recognition = null;
      setStatus('Starting…');
      startAudioCapture(session);
    } else {
      if (!startRecognition()) return;
      if (settings.saveAudio && canRecordAudio) startAudioCapture(session);
    }
    session.timer = setInterval(renderTimer, 250);
    renderAll();
  }

  // Ends the recording session (audio, timer, duration) without touching the recognizer.
  function endSession() {
    const ended = session;
    if (!ended) return;
    session = null;
    ended.endedAt = Date.now();
    clearInterval(ended.timer);
    if (ended.audio) stopAudioCapture(ended.audio);
    const note = notes.get(ended.noteId);
    if (note) {
      note.duration += Date.now() - ended.startedAt;
      persist(note);
    }
    liveInterim = '';
    renderAll();
  }

  function stopRecording() {
    if (!session) return;
    const rec = recognition;
    endSession();
    if (rec) rec.stop();
    setStatus('Idle');
  }

  function toggleRecording() {
    if (session) stopRecording(); else startRecording();
  }

  // ---- Audio capture ----

  function stopTracks(stream) {
    stream.getTracks().forEach(function (track) { track.stop(); });
  }

  function describeMediaError(error) {
    const name = error && error.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') return 'microphone access was denied';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no microphone was found';
    return 'the microphone could not be used';
  }

  function startAudioCapture(active) {
    const capture = { noteId: active.noteId, recorder: null, stream: null, chunks: [], startedAt: 0, stopped: false, finalized: false };
    pendingAudioByNote.set(capture.noteId, (pendingAudioByNote.get(capture.noteId) || 0) + 1);
    active.audio = capture;
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      capture.stream = stream;
      if (capture.stopped) {
        stopTracks(stream);
        finishAudioCapture(capture);
        return;
      }
      const recorder = new MediaRecorder(stream);
      capture.recorder = recorder;
      recorder.addEventListener('dataavailable', function (event) {
        if (event.data && event.data.size) capture.chunks.push(event.data);
      });
      recorder.addEventListener('stop', function () {
        stopTracks(stream);
        // The recorder stops by itself when the microphone is disconnected or its permission is revoked.
        if (session === active && active.engine === 'whisper') {
          endSession();
          setStatus('Recording stopped: the microphone is no longer available.');
        }
        try {
          saveClip(active, capture, recorder.mimeType);
        } finally {
          finishAudioCapture(capture);
        }
      });
      recorder.start();
      capture.startedAt = Date.now();
      moveOrigin(active, capture.startedAt);
      if (active.engine === 'whisper') setStatus('Recording…', true);
    }).catch(function (error) {
      if (capture.stream) stopTracks(capture.stream);
      if (active.audio === capture) active.audio = null;
      finishAudioCapture(capture);
      if (capture.stopped) return;
      if (active.engine === 'whisper') {
        endSession();
        setStatus('Could not start recording: ' + describeMediaError(error) + '.');
        return;
      }
      showToast('Audio isn’t being saved: ' + describeMediaError(error) + '. Transcription continues.');
    });
  }

  // Audio starts a little later than recognition; timestamps have to match the audio.
  function moveOrigin(active, origin) {
    const shift = origin - active.origin;
    const note = notes.get(active.noteId);
    active.origin = origin;
    (note ? note.segments : []).forEach(function (segment) {
      if (segment.recording !== active.id) return;
      segment.time = Math.max(0, segment.time - shift);
      segment.endTime = Math.max(0, segment.endTime - shift);
    });
  }

  function finishAudioCapture(capture) {
    if (capture.finalized) return;
    capture.finalized = true;
    const pending = pendingAudioByNote.get(capture.noteId) || 0;
    if (pending <= 1) pendingAudioByNote.delete(capture.noteId);
    else pendingAudioByNote.set(capture.noteId, pending - 1);
    renderAll();
  }

  function stopAudioCapture(capture) {
    capture.stopped = true;
    if (capture.recorder && capture.recorder.state !== 'inactive') capture.recorder.stop();
    else if (capture.stream) stopTracks(capture.stream);
  }

  // The clip's metadata is saved before its audio, so startup cleanup never deletes audio that a note still uses.
  function saveClip(active, capture, mimeType) {
    const type = mimeType || (capture.chunks[0] && capture.chunks[0].type) || 'audio/webm';
    const blob = new Blob(capture.chunks, { type: type });
    const note = notes.get(active.noteId);
    capture.chunks = [];
    if (!blob.size || !note) return;
    const clip = { id: active.id, createdAt: capture.startedAt, duration: Date.now() - capture.startedAt, mimeType: type, size: blob.size };
    note.clips.push(clip);
    touch(note);
    storeAudio(clip.id, blob);
    if (active.engine === 'whisper') transcribeClip(note.id, clip.id);
    renderAll();
  }

  // Resolves to whether the audio was stored. If not, it is only kept until the page is closed.
  function storeAudio(id, blob) {
    sessionBlobs.set(id, blob);
    return store.putClip(id, blob).then(function () {
      sessionBlobs.delete(id);
      unrestored.delete(id);
      renderAll();
      return true;
    }, function () {
      unrestored.add(id);
      renderAll();
      showToast('Audio couldn’t be stored in this browser. Download it before leaving the page.');
      return false;
    });
  }

  // ---- On-device transcription ----

  function setTranscribingText(text, progress) {
    if (transcribingTextEl.textContent !== text) transcribingTextEl.textContent = text;
    transcribingProgressEl.textContent = progress || '';
  }

  function describeTranscriptionError(error) {
    if (error.stage === 'cancelled') return 'Transcription cancelled. The audio is still in your note.';
    if (error.stage === 'load') {
      return 'The on-device engine couldn’t be downloaded. Check your connection, then press Transcribe next to the audio.';
    }
    return 'The audio couldn’t be transcribed on this device. It is still in your note.';
  }

  // Adds the text of a clip to the end of its note. `decoded` avoids decoding the audio a second time.
  async function transcribeClip(noteId, clipId, decoded) {
    if (transcribing.has(clipId)) return;
    const language = languageSelect.value.split('-')[0];
    transcribing.add(clipId);
    setTranscribingText('Preparing audio…');
    renderAll();
    try {
      // Handed over before it is ready, so cancelling also covers the preparation.
      const audio = decoded || loadClip(clipId).then(transcriber.decode);
      const lines = await transcriber.transcribe(audio, language, function (progress) {
        if (progress.type === 'transcribing') setTranscribingText('Transcribing on this device…');
        else setTranscribingText('Downloading the on-device engine…', Math.floor(progress.loaded / progress.total * 100) + '%');
      });
      const note = notes.get(noteId);
      let added = false;
      (note ? lines : []).forEach(function (line) {
        if (addSpeech(note, line.text, {}, { time: line.time, endTime: line.endTime, recording: clipId })) added = true;
      });
      if (added) touch(note);
      if (!lines.length) showToast('No speech was found in the audio.');
    } catch (error) {
      const note = notes.get(noteId);
      const kept = note && note.clips.some(function (clip) { return clip.id === clipId; });
      if (kept) showToast(describeTranscriptionError(error));
    } finally {
      transcribing.delete(clipId);
      renderAll();
    }
  }

  function isUndoable(deletion) {
    return Math.abs(Date.now() - deletion.time) < UNDO_GRACE_MS;
  }

  // Audio to keep: used by a note here or in storage, or restorable by a deletion that can still be undone in any tab.
  function clipsToKeep() {
    const keep = new Set();
    function addNote(note) {
      note.clips.forEach(function (clip) { keep.add(clip.id); });
    }
    notes.forEach(addNote);
    store.loadNotes().forEach(addNote);
    store.loadDeletions().filter(isUndoable).forEach(function (deletion) {
      deletion.clips.forEach(function (id) { keep.add(id); });
    });
    return keep;
  }

  // A deletion is recorded before its clips leave their note and removed after an undo restores them,
  // so other tabs never see its audio as unused while it can still be restored.
  function startDeletion(clips) {
    const id = newId();
    if (clips.length) store.saveDeletion(id, clips.map(function (clip) { return clip.id; }));
    return id;
  }

  // Called once a deletion can no longer be undone.
  function finishDeletion(deletion, clips) {
    store.removeDeletion(deletion);
    if (!clips.length) return;
    const keep = clipsToKeep();
    clips.forEach(function (clip) {
      if (keep.has(clip.id)) return;
      sessionBlobs.delete(clip.id);
      unrestored.delete(clip.id);
      store.deleteClip(clip.id).catch(function () {});
    });
    renderAll();
  }

  function deleteClip(noteId, clipId) {
    const note = notes.get(noteId);
    const index = note ? note.clips.findIndex(function (clip) { return clip.id === clipId; }) : -1;
    if (index === -1) return;
    const clip = note.clips[index];
    const deletion = startDeletion([clip]);
    note.clips.splice(index, 1);
    touch(note);
    renderAll();
    focusTranscript();
    showToast('Audio deleted.', {
      action: 'Undo',
      onAction: function () {
        const target = notes.get(noteId);
        if (!target) {
          finishDeletion(deletion, [clip]);
          return;
        }
        if (!target.clips.some(function (other) { return other.id === clip.id; })) {
          target.clips.splice(Math.min(index, target.clips.length), 0, clip);
          touch(target);
        }
        store.removeDeletion(deletion);
        renderAll();
      },
      onExpire: function () { finishDeletion(deletion, [clip]); },
    });
  }

  // Removes audio nothing uses, e.g. left behind when a page closed while a deletion could still be undone.
  // Notes are read after listing clips: clip metadata is saved before its audio, so new clips are never removed.
  function removeOrphanClips() {
    store.loadDeletions().forEach(function (deletion) {
      if (!isUndoable(deletion)) store.removeDeletion(deletion.id);
    });
    store.listClipIds().then(function (ids) {
      const keep = clipsToKeep();
      ids.forEach(function (id) {
        if (!keep.has(id)) store.deleteClip(id).catch(function () {});
      });
    }).catch(function () {});
  }

  // ---- Import ----

  function isBusy(noteId) {
    return Boolean(session && session.noteId === noteId) || pendingAudioByNote.has(noteId) ||
      notes.get(noteId).clips.some(function (clip) { return transcribing.has(clip.id); });
  }

  function hasSameContent(note) {
    return savedNotes().some(function (other) {
      return other.text.trim() === note.text.trim() && T.noteTitle(other) === T.noteTitle(note);
    });
  }

  // Adds notes that are not here yet. For notes that are, the most recently edited version wins, as between tabs,
  // and audio is only ever added, even from older versions. Notes are saved before their audio, so other tabs don't
  // remove it as unused. `textOnly` is for Markdown, which has no timestamps.
  async function importNotes(incoming, audio, textOnly) {
    const stored = new Set(await store.listClipIds().catch(function () { return []; }));
    const counts = { added: 0, updated: 0, skipped: 0, busy: 0 };
    let firstAdded = null;
    let failed = false;
    let audioFailed = false;
    let audioUnreadable = false;
    for (const note of incoming) {
      const mine = notes.get(note.id);
      note.clips = note.clips.filter(function (clip) { return audio.has(clip.id) || stored.has(clip.id); });
      if (isEmpty(note)) continue;
      const known = mine && !isEmpty(mine);
      if (known && isBusy(note.id)) {
        counts.busy++;
        continue;
      }
      if (!known && /^md-/.test(note.id) && hasSameContent(note)) {
        counts.skipped++;
        continue;
      }
      if (known) {
        const newer = note.updatedAt > mine.updatedAt;
        const missing = note.clips.filter(function (clip) {
          return !mine.clips.some(function (other) { return other.id === clip.id; });
        });
        const lost = note.clips.some(function (clip) { return audio.has(clip.id) && !stored.has(clip.id); });
        const recoverSegments = !textOnly && note.updatedAt === mine.updatedAt && note.text === mine.text &&
          !mine.segments.length && note.segments.length;
        if (!newer && !missing.length && !lost && !recoverSegments) {
          counts.skipped++;
          continue;
        }
        if (newer) {
          // Markdown has no timestamps to restore, so keep the ones that still fit.
          if (textOnly) note.segments = T.shiftSegments(mine.segments, mine.text, note.text);
        } else {
          const segments = note.segments;
          Object.assign(note, mine);
          if (recoverSegments) note.segments = segments;
        }
        note.clips = mine.clips.concat(missing);
        counts.updated++;
      } else {
        counts.added++;
        firstAdded = firstAdded || note.id;
      }
      notes.set(note.id, note);
      if (!persist(note)) failed = true;
      // The editor must not keep the old text while audio is being written, or typing would bring it back.
      if (note.id === currentId) renderNote();
      for (const clip of note.clips) {
        if (!audio.has(clip.id) || stored.has(clip.id)) continue;
        let blob;
        try {
          blob = await audio.get(clip.id);
        } catch (e) {
          audioUnreadable = true;
          continue;
        }
        const saved = await storeAudio(clip.id, blob);
        // The clip may be shown as unavailable even when its audio is only in memory.
        if (note.id === currentId) {
          renderedClipsKey = '';
          renderClips();
        }
        if (!saved) {
          audioFailed = true;
        } else {
          stored.add(clip.id);
        }
      }
    }
    if (firstAdded && !session && isEmpty(currentNote())) selectNote(firstAdded);
    renderAll();
    if (failed) {
      let message = 'This browser is out of storage, so not every imported note could be saved.';
      if (counts.busy) message += ' ' + T.pluralize(counts.busy, 'note') + ' busy. Retry after recording or transcription finishes.';
      if (audioUnreadable) message += ' Some audio could not be read. Try importing the backup again.';
      showToast(message);
      return;
    }
    const parts = [T.pluralize(counts.added, 'note') + ' imported'];
    if (counts.updated) parts.push(counts.updated + ' updated');
    if (counts.skipped) parts.push(counts.skipped + ' already here');
    let message = parts.join(', ') + '.';
    if (counts.busy) message += ' ' + T.pluralize(counts.busy, 'note') + ' busy. Retry after recording or transcription finishes.';
    if (audioFailed) message += ' Not all audio could be stored. Download it before leaving the page.';
    if (audioUnreadable) message += ' Some audio could not be read. Try importing the backup again.';
    showToast(message);
  }

  function importMedia(file, samples) {
    const known = /^audio\/(mpeg|mp3|wav|wave|x-wav|mp4|m4a|x-m4a|ogg|webm)$/i.test(file.type);
    // Other formats and video are kept as plain audio, which every browser can play and which takes less space.
    const blob = known ? file : transcriber.toWav(samples);
    const duration = Math.round(samples.length / transcriber.SAMPLE_RATE * 1000);
    const note = createNote();
    const clip = { id: newId(), createdAt: Date.now(), duration: duration, mimeType: blob.type, size: blob.size };
    note.title = file.name.replace(/\.[^.]*$/, '').slice(0, 120);
    note.duration = duration;
    note.clips.push(clip);
    touch(note);
    storeAudio(clip.id, blob);
    if (!session) selectNote(note.id);
    transcribeClip(note.id, clip.id, samples);
  }

  async function importFile(file) {
    if (/\.json$/i.test(file.name)) {
      let data;
      try {
        if (file.size > backup.maxImportFileSize) throw new Error('Backup is too large');
        data = backup.parseIncrementally(await file.text());
      } catch (e) {
        showToast('“' + file.name + '” isn’t a backup this version of Recorder can read.');
        return;
      }
      await importNotes(data.notes, data.audio);
      return;
    }
    if (/\.(md|markdown)$/i.test(file.name)) {
      const list = T.markdownToNotes(await file.text(), file.name).map(store.normalizeNote);
      await importNotes(list, new Map(), true);
      return;
    }
    if (!transcriber.isSupported()) {
      showToast('This browser can’t transcribe files, because it can’t run the on-device engine.');
      return;
    }
    let samples;
    try {
      samples = await transcriber.decode(file);
    } catch (e) {
      showToast('“' + file.name + '” couldn’t be read. It has no audio, or this browser doesn’t support its format. Try MP3 or WAV.');
      return;
    }
    if (usesWhisper()) {
      importMedia(file, samples);
      return;
    }
    showToast('Files are transcribed on this device, which needs a one-time download of about 110 MB.', {
      action: 'Download and transcribe',
      onAction: function () {
        // A recording that started meanwhile still sends audio to the browser's service.
        if (session) {
          showToast('Stop recording, then import the file again.');
          return;
        }
        setEngine('whisper');
        importMedia(file, samples);
      },
    });
  }

  function setEngine(engine) {
    settings.engine = engine;
    saveSettings();
    setStatus(canRecord() ? 'Idle' : 'Unavailable');
    renderAll();
  }

  // ---- Setup ----

  function initialLanguage() {
    const available = Array.from(languageSelect.options, function (option) { return option.value; });
    if (available.indexOf(settings.lang) !== -1) return settings.lang;
    const preferred = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language];
    for (let i = 0; i < preferred.length; i++) {
      const wanted = String(preferred[i] || '').toLowerCase();
      if (!wanted) continue;
      const exact = available.find(function (value) { return value.toLowerCase() === wanted; });
      const primary = available.find(function (value) { return value.split('-')[0].toLowerCase() === wanted.split('-')[0]; });
      if (exact || primary) return exact || primary;
    }
    return languageSelect.value;
  }

  languageSelect.value = initialLanguage();
  backupAudioInput.checked = Boolean(settings.backupAudio);
  timestampsInput.checked = Boolean(settings.timestamps);
  engineSelect.options[0].disabled = !SpeechRecognition;
  engineSelect.options[1].disabled = !transcriber.isSupported();
  const platform = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
  if (/mac|iphone|ipad|ipod/i.test(platform)) shortcutEl.textContent = '⌘ + Enter';

  const savedId = store.getCurrentId();
  selectNote(savedId && notes.has(savedId) ? savedId : createNote().id);

  if (!SpeechRecognition) {
    document.getElementById('unsupported').hidden = false;
    document.getElementById('options').hidden = true;
    document.getElementById('help').hidden = true;
  }
  if (!canRecord()) setStatus('Unavailable');

  toggleBtn.addEventListener('click', toggleRecording);

  languageSelect.addEventListener('change', function () {
    settings.lang = languageSelect.value;
    saveSettings();
    if (session && session.engine === 'browser') {
      const old = recognition;
      recognition = null;
      if (old) {
        old.onend = null;
        old.abort();
      }
      liveInterim = '';
      startRecognition();
    }
    renderNote();
  });

  commandsInput.addEventListener('change', function () {
    settings.voiceCommands = commandsInput.checked;
    saveSettings();
    renderNote();
  });

  audioInput.addEventListener('change', function () {
    settings.saveAudio = audioInput.checked;
    saveSettings();
  });

  engineSelect.addEventListener('change', function () { setEngine(engineSelect.value); });

  privacyOkBtn.addEventListener('click', function () {
    settings.privacySeen = true;
    saveSettings();
    renderControls();
    toggleBtn.focus();
  });

  cancelTranscribingBtn.addEventListener('click', transcriber.cancel);

  backupAudioInput.addEventListener('change', function () {
    settings.backupAudio = backupAudioInput.checked;
    saveSettings();
  });

  timestampsInput.addEventListener('change', function () {
    settings.timestamps = timestampsInput.checked;
    saveSettings();
  });

  searchInput.addEventListener('input', renderNotesList);

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    if (event.altKey || event.shiftKey || event.repeat || event.isComposing || toggleBtn.disabled) return;
    event.preventDefault();
    toggleRecording();
  });

  // Where the selection was before an edit. Repeated text alone doesn't show which copy was edited.
  let selectionBeforeInput;
  let editorHistory = null;
  function editorSnapshot(note) {
    return { text: note.text, segments: note.segments.map(function (segment) { return Object.assign({}, segment); }) };
  }

  function prepareEditorHistory(note) {
    const snapshot = editorSnapshot(note);
    const current = editorHistory && editorHistory.states[editorHistory.index];
    if (!editorHistory || editorHistory.id !== note.id || !current || current.text !== snapshot.text ||
        JSON.stringify(current.segments) !== JSON.stringify(snapshot.segments)) {
      editorHistory = { id: note.id, states: [snapshot], index: 0 };
    }
  }

  editorEl.addEventListener('beforeinput', function () { selectionBeforeInput = editorEl.selectionStart; });

  editorEl.addEventListener('input', function (event) {
    const note = currentNote();
    prepareEditorHistory(note);
    const direction = event.inputType === 'historyUndo' ? -1 : event.inputType === 'historyRedo' ? 1 : 0;
    let index = editorHistory.index + direction;
    while (direction && index >= 0 && index < editorHistory.states.length &&
        editorHistory.states[index].text !== editorEl.value) index += direction;
    if (direction && index >= 0 && index < editorHistory.states.length) {
      editorHistory.index = index;
      const snapshot = editorHistory.states[index];
      note.text = snapshot.text;
      note.segments = snapshot.segments.map(function (segment) { return Object.assign({}, segment); });
    } else {
      setText(note, editorEl.value, Math.min(selectionBeforeInput, editorEl.selectionStart));
      editorHistory.states.splice(editorHistory.index + 1);
      editorHistory.states.push(editorSnapshot(note));
      if (editorHistory.states.length > 200) editorHistory.states.shift();
      editorHistory.index = editorHistory.states.length - 1;
    }
    selectionBeforeInput = undefined;
    touch(note);
    renderNote();
    renderClips();
    refreshNoteInList(note);
  });

  titleInput.addEventListener('input', function () {
    const note = currentNote();
    note.title = titleInput.value;
    touch(note);
    renderControls();
    refreshNoteInList(note);
  });

  titleInput.addEventListener('change', function () {
    const note = currentNote();
    const title = titleInput.value.trim();
    if (title === note.title) return;
    note.title = title;
    touch(note);
    renderAll();
  });

  titleInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.isComposing) titleInput.blur();
  });

  notesListEl.addEventListener('click', function (event) {
    const button = event.target.closest('.note-item');
    const id = button && button.dataset.id;
    if (session || !id || !notes.has(id)) return;
    if (searchInput.value.trim()) {
      openSearchResult(id, searchInput.value);
      return;
    }
    if (id === currentId) return;
    selectNote(id);
    renderAll();
    editorEl.scrollTop = 0;
  });

  newNoteBtn.addEventListener('click', function () {
    if (session || isEmpty(currentNote())) return;
    selectNote(createNote().id);
    renderAll();
    editorEl.focus();
  });

  copyBtn.addEventListener('click', function () {
    const text = currentNote().text;
    if (!text.trim()) return;
    if (!navigator.clipboard) {
      setStatus('Copy failed', Boolean(session));
      return;
    }
    navigator.clipboard.writeText(text).then(
      function () { setStatus('Copied to clipboard', Boolean(session)); },
      function () { setStatus('Copy failed', Boolean(session)); }
    );
  });

  downloadBtn.addEventListener('click', function () {
    const note = currentNote();
    if (!note.text.trim()) return;
    const name = T.slugify(note.title) || 'transcript';
    const text = settings.timestamps ? T.textWithTimestamps(note) : note.text;
    downloadFile(new Blob([text], { type: 'text/plain;charset=utf-8' }), name + '-' + fileStamp() + '.txt');
  });

  clearBtn.addEventListener('click', function () {
    const note = currentNote();
    if (!note.text) return;
    const cleared = note.text;
    const clearedSegments = note.segments;
    setText(note, '');
    liveInterim = '';
    touch(note);
    renderAll();
    focusTranscript();
    showToast('Transcript cleared.', {
      action: 'Undo',
      onAction: function () {
        const target = notes.get(note.id);
        if (!target) return;
        const joined = T.joinText(cleared, target.text);
        target.segments = clearedSegments.concat(T.offsetSegments(target.segments, joined.length - target.text.length));
        target.text = joined;
        touch(target);
        renderAll();
        if (target.id === currentId) focusTranscript();
      },
    });
  });

  deleteNoteBtn.addEventListener('click', function () {
    const note = currentNote();
    if (session || pendingAudioByNote.has(note.id) || isEmpty(note)) return;
    const deletion = startDeletion(note.clips);
    notes.delete(note.id);
    store.removeNote(note.id);
    selectNote(createNote().id);
    renderAll();
    editorEl.focus();
    showToast('Note deleted.', {
      action: 'Undo',
      onAction: function () {
        // Another tab may have restored it already, e.g. because it was still recording into it.
        if (!notes.has(note.id)) {
          notes.set(note.id, note);
          persist(note);
        }
        store.removeDeletion(deletion);
        if (!session) {
          const draft = currentNote();
          if (draft && isEmpty(draft)) notes.delete(draft.id);
          selectNote(note.id);
        }
        renderAll();
        if (!session) editorEl.focus();
      },
      onExpire: function () { finishDeletion(deletion, note.clips); },
    });
  });

  exportAllBtn.addEventListener('click', function () {
    const list = savedNotes();
    if (!list.length) return;
    const markdown = T.notesToMarkdown(list, formatDate, { timestamps: settings.timestamps });
    downloadFile(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }), 'recorder-notes-' + fileStamp() + '.md');
  });

  backupBtn.addEventListener('click', function () {
    const list = savedNotes();
    if (!list.length || backingUp) return;
    backingUp = true;
    backupBtn.disabled = true;
    backup.create(list, settings.backupAudio ? loadClip : null).then(function (result) {
      const name = 'recorder-backup-' + fileStamp();
      const total = result.files.length;
      result.files.forEach(function (file, index) {
        downloadFile(file, name + (total > 1 ? '-part-' + (index + 1) + '-of-' + total : '') + '.json');
      });
      const messages = [];
      if (total > 1) messages.push('The backup was split into ' + total + ' files. Import each of them to restore all audio.');
      if (result.missing) {
        messages.push('Not in the backup: ' + T.pluralize(result.missing, 'audio clip') + ' that couldn’t be read or is too large.');
      }
      if (messages.length) showToast(messages.join(' '));
    }).catch(function () {
      showToast('The backup couldn’t be made. Try again without audio.');
    }).then(function () {
      backingUp = false;
      renderNotesList();
    });
  });

  importBtn.addEventListener('click', function () { importFileInput.click(); });

  importFileInput.addEventListener('change', function () {
    const file = importFileInput.files[0];
    importFileInput.value = '';
    if (!file) return;
    importFile(file).catch(function () { showToast('“' + file.name + '” couldn’t be imported.'); });
  });

  function addSummarySection(title, sentences, emptyText) {
    const heading = document.createElement('h3');
    heading.textContent = title;
    summaryContentEl.append(heading);
    if (!sentences.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = emptyText;
      summaryContentEl.append(empty);
      return;
    }
    const list = document.createElement('ul');
    list.append(...sentences.map(function (sentence) {
      const item = document.createElement('li');
      item.textContent = sentence;
      return item;
    }));
    summaryContentEl.append(list);
  }

  summarizeBtn.addEventListener('click', function () {
    const note = currentNote();
    if (!note.text.trim()) return;
    const result = T.summarizeNote(note);
    summarized = { id: note.id, text: note.text };
    summaryContentEl.replaceChildren();
    addSummarySection('Summary', result.summary, 'Nothing to summarize.');
    addSummarySection('Key points', result.keyPoints, 'This note is too short for key points.');
    addSummarySection('Action items', result.actions, 'None found. Only English phrases such as “need to” or “remember to” are recognized.');
    renderSummary();
    summaryEl.focus();
  });

  closeSummaryBtn.addEventListener('click', function () {
    summarized = null;
    renderSummary();
    summarizeBtn.focus();
  });

  printBtn.addEventListener('click', function () { window.print(); });

  // Also covers printing from the browser's menu.
  window.addEventListener('beforeprint', function () {
    const note = currentNote();
    const title = document.createElement('h1');
    title.textContent = T.noteTitle(note);
    const details = document.createElement('p');
    details.textContent = isEmpty(note) ? '' : describeNote(note);
    const text = document.createElement('p');
    text.textContent = settings.timestamps ? T.textWithTimestamps(note) : note.text;
    printViewEl.replaceChildren(title, details, text);
  });

  // Warn while recorded audio is being finalized or exists only in memory.
  window.addEventListener('beforeunload', function (event) {
    if (!(session && session.audio) && !pendingAudioByNote.size && !sessionBlobs.size) return;
    event.preventDefault();
    event.returnValue = '';
  });

  // ---- Other tabs ----

  // Applies another tab's change to a note. The most recently edited version wins, so edits here that could not
  // be saved are kept, and a note this tab is recording into or finalizing audio for is saved rather than dropped.
  function syncNote(id, stored) {
    const mine = notes.get(id);
    if (stored) {
      if (!mine || stored.updatedAt >= mine.updatedAt) notes.set(id, stored);
      return;
    }
    if (!mine || isEmpty(mine)) return;
    if ((session && session.noteId === id) || pendingAudioByNote.has(id)) {
      persist(mine);
      return;
    }
    notes.delete(id);
    if (id === currentId) {
      selectNote(createNote().id);
      showToast('This note was deleted in another tab.');
    }
  }

  function syncAllNotes() {
    const stored = new Map(store.loadNotes().map(function (note) { return [note.id, note]; }));
    new Set(Array.from(notes.keys()).concat(Array.from(stored.keys()))).forEach(function (id) {
      syncNote(id, stored.get(id) || null);
    });
  }

  window.addEventListener('storage', function (event) {
    if (event.key === null) {
      syncAllNotes();
    } else {
      const id = store.noteIdFromKey(event.key);
      if (!id) return;
      syncNote(id, store.loadNote(id));
    }
    renderAll();
  });

  // A page restored from the back/forward cache missed the changes other tabs made meanwhile.
  window.addEventListener('pageshow', function (event) {
    if (!event.persisted) return;
    syncAllNotes();
    renderAll();
  });

  renderAll();
  removeOrphanClips();
})();

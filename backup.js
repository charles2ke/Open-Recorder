// JSON backups that contain notes and, optionally, their audio. Exposed as window.RecorderBackup.
(function (root) {
  'use strict';

  const FORMAT = 'open-recorder-backup';
  const VERSION = 1;
  // Audio is opened from this site's address, so a crafted backup must not be able to pass off another type as audio.
  const AUDIO_TYPE = /^audio\/[\w.+-]+(;\s*codecs="?[\w.,\s-]+"?)?$/i;
  const BASE64_CHUNK_SIZE = 1024 * 1024;

  function toBase64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(reader.result.slice(reader.result.indexOf(',') + 1)); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(blob);
    });
  }

  function fromBase64(data, type) {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: type });
  }

  function fromBase64Incrementally(data, type) {
    const parts = [];
    let carry = '';
    for (let offset = 0; offset < data.length; offset += BASE64_CHUNK_SIZE) {
      const end = Math.min(offset + BASE64_CHUNK_SIZE, data.length);
      const chunk = (carry + data.slice(offset, end)).replace(/\s/g, '');
      const last = end === data.length;
      const completeLength = last ? chunk.length : chunk.length - chunk.length % 4;
      const encoded = chunk.slice(0, completeLength);
      carry = chunk.slice(completeLength);
      if (!encoded) continue;
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      parts.push(new Blob([bytes]));
    }
    if (carry) {
      const binary = atob(carry);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      parts.push(new Blob([bytes]));
    }
    return new Blob(parts, { type: type });
  }

  function read(text) {
    const data = JSON.parse(text);
    if (!data || data.format !== FORMAT || !Array.isArray(data.notes)) throw new Error('Not a backup');
    if (data.version > VERSION) throw new Error('Made by a newer version');
    return data;
  }

  function normalizedNotes(data) {
    return data.notes.map(root.RecorderStorage.normalizeNote).filter(Boolean);
  }

  function audioEntries(data) {
    return Object.entries(data.audio || {}).filter(function (entry) {
      return entry[1] && typeof entry[1].data === 'string';
    });
  }

  function isBase64(data) {
    let length = 0;
    let padding = 0;
    let ended = false;
    for (let i = 0; i < data.length; i++) {
      const code = data.charCodeAt(i);
      if (code === 9 || code === 10 || code === 12 || code === 13 || code === 32) continue;
      if (code === 61) {
        if (!length || padding === 2) return false;
        padding++;
        ended = true;
      } else {
        const valid = code >= 65 && code <= 90 || code >= 97 && code <= 122 ||
          code >= 48 && code <= 57 || code === 43 || code === 47;
        if (!valid || ended) return false;
        length++;
      }
    }
    if (padding === 2) return length % 4 === 2;
    if (padding === 1) return length % 4 === 3;
    return length % 4 !== 1;
  }

  // Returns { files, missing }: the backup, and how many clips could not be included. `loadClip` resolves to a clip's
  // audio or null; leave it out to back up notes only. Browsers can't read very large text files back in, so audio is
  // split over several files when needed. Each has all notes and can be imported by itself, in any order.
  async function create(notes, loadClip) {
    // Keep note data and the clips we visit consistent while asynchronous audio reads are in progress.
    const snapshot = notes.map(function (note) {
      return Object.assign({}, note, {
        clips: note.clips.map(function (clip) { return Object.assign({}, clip); }),
        segments: note.segments.map(function (segment) { return Object.assign({}, segment); }),
      });
    });
    const header = '{"format":' + JSON.stringify(FORMAT) + ',"version":' + VERSION +
      ',"exportedAt":' + JSON.stringify(new Date().toISOString()) + ',"notes":' + JSON.stringify(snapshot) + ',"audio":{';
    const headerSize = new Blob([header]).size;
    const closingSize = 2;
    const files = [];
    let parts = [];
    let size = headerSize;
    let missing = 0;
    const finishFile = function () {
      files.push(new Blob([header].concat(parts, '}}'), { type: 'application/json' }));
      parts = [];
      size = headerSize;
    };
    for (const note of loadClip ? snapshot : []) {
      for (const clip of note.clips) {
        const blob = await loadClip(clip.id);
        const length = blob ? Math.ceil(blob.size / 3) * 4 : 0;
        const firstPrefix = JSON.stringify(clip.id) + ':{"type":' +
          JSON.stringify(blob && (blob.type || clip.mimeType)) + ',"data":"';
        const prefix = (parts.length ? ',' : '') + firstPrefix;
        const suffix = '"}';
        const partSize = new Blob([prefix]).size + length + suffix.length;
        const firstPartSize = new Blob([firstPrefix]).size + length + suffix.length;
        if (!blob || headerSize + firstPartSize + closingSize > api.maxFileSize) {
          missing++;
          continue;
        }
        if (parts.length && size + partSize + closingSize > api.maxFileSize) {
          finishFile();
          const data = await toBase64(blob);
          size += firstPartSize;
          parts.push(new Blob([firstPrefix, data, suffix]));
          continue;
        }
        const data = await toBase64(blob);
        size += partSize;
        parts.push(new Blob([prefix, data, suffix]));
      }
    }
    finishFile();
    return { files: files, missing: missing };
  }

  // Returns { notes, audio }, where audio maps clip ids to blobs. Throws if the text is not a backup.
  function parse(text) {
    const data = read(text);
    const audio = new Map();
    audioEntries(data).forEach(function (entry) {
      const value = entry[1];
      audio.set(entry[0], fromBase64(value.data, AUDIO_TYPE.test(value.type) ? value.type : 'audio/webm'));
    });
    return { notes: normalizedNotes(data), audio: audio };
  }

  // Returns notes and a lazy audio map. Decode only a requested clip, then let its caller persist it before asking
  // for the next one so an import never retains every decoded audio clip at once.
  function parseIncrementally(text) {
    if (text.length > api.maxImportFileSize) throw new Error('Backup is too large');
    const data = read(text);
    const entries = new Map(audioEntries(data));
    entries.forEach(function (value) {
      if (!isBase64(value.data)) throw new Error('Invalid audio data');
    });
    const audio = {
      has: function (id) { return entries.has(id); },
      get: async function (id) {
        const value = entries.get(id);
        if (!value) return undefined;
        const size = Math.ceil(value.data.length / 4) * 3;
        if (size > api.maxImportFileSize) throw new Error('Audio clip is too large');
        return fromBase64Incrementally(value.data, AUDIO_TYPE.test(value.type) ? value.type : 'audio/webm');
      },
    };
    return { notes: normalizedNotes(data), audio: audio };
  }

  const api = {
    create: create, parse: parse, parseIncrementally: parseIncrementally,
    maxFileSize: 100e6, // Export part target; oversized clips increment `missing`.
    maxImportFileSize: 400e6,
  };
  root.RecorderBackup = api;
})(window);

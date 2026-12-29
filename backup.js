// JSON backups that contain notes and, optionally, their audio. Exposed as window.RecorderBackup.
(function (root) {
  'use strict';

  const FORMAT = 'open-recorder-backup';
  const VERSION = 1;
  // Audio is opened from this site's address, so a crafted backup must not be able to pass off another type as audio.
  const AUDIO_TYPE = /^audio\/[\w.+-]+(;\s*codecs="?[\w.,\s-]+"?)?$/i;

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

  // Returns { files, missing }: the backup, and how many clips could not be included. `loadClip` resolves to a clip's
  // audio or null; leave it out to back up notes only. Browsers can't read very large text files back in, so audio is
  // split over several files when needed. Each has all notes and can be imported by itself, in any order.
  async function create(notes, loadClip) {
    const header = '{"format":' + JSON.stringify(FORMAT) + ',"version":' + VERSION +
      ',"exportedAt":' + JSON.stringify(new Date().toISOString()) + ',"notes":' + JSON.stringify(notes) + ',"audio":{';
    const files = [];
    let parts = [];
    let size = header.length;
    let missing = 0;
    const finishFile = function () {
      files.push(new Blob([header].concat(parts, '}}'), { type: 'application/json' }));
      parts = [];
      size = header.length;
    };
    for (const note of loadClip ? notes : []) {
      for (const clip of note.clips) {
        const blob = await loadClip(clip.id);
        const length = blob ? Math.ceil(blob.size / 3) * 4 : 0;
        if (!blob || header.length + length > api.maxFileSize) {
          missing++;
          continue;
        }
        if (parts.length && size + length > api.maxFileSize) finishFile();
        const data = await toBase64(blob);
        size += length;
        parts.push(new Blob([(parts.length ? ',' : '') + JSON.stringify(clip.id) + ':{"type":' +
          JSON.stringify(blob.type || clip.mimeType) + ',"data":"' + data + '"}']));
      }
    }
    finishFile();
    return { files: files, missing: missing };
  }

  // Returns { notes, audio }, where audio maps clip ids to blobs. Throws if the text is not a backup.
  function parse(text) {
    const data = JSON.parse(text);
    if (!data || data.format !== FORMAT || !Array.isArray(data.notes)) throw new Error('Not a backup');
    if (data.version > VERSION) throw new Error('Made by a newer version');
    const audio = new Map();
    Object.entries(data.audio || {}).forEach(function (entry) {
      const value = entry[1];
      if (!value || typeof value.data !== 'string') return;
      audio.set(entry[0], fromBase64(value.data, AUDIO_TYPE.test(value.type) ? value.type : 'audio/webm'));
    });
    return { notes: data.notes.map(root.RecorderStorage.normalizeNote).filter(Boolean), audio: audio };
  }

  const api = { create: create, parse: parse, maxFileSize: 400e6 };
  root.RecorderBackup = api;
})(window);

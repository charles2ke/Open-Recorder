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

  // Returns { blob, missing }: the backup file, and how many clips have no readable audio. `loadClip` resolves to a
  // clip's audio or null; leave it out to back up notes only. The file is built in parts to keep memory use down.
  async function create(notes, loadClip) {
    const parts = ['{"format":' + JSON.stringify(FORMAT) + ',"version":' + VERSION +
      ',"exportedAt":' + JSON.stringify(new Date().toISOString()) + ',"notes":' + JSON.stringify(notes) + ',"audio":{'];
    let count = 0;
    let missing = 0;
    for (const note of loadClip ? notes : []) {
      for (const clip of note.clips) {
        const blob = await loadClip(clip.id);
        if (!blob) {
          missing++;
          continue;
        }
        const data = await toBase64(blob);
        parts.push(new Blob([(count++ ? ',' : '') + JSON.stringify(clip.id) + ':{"type":' +
          JSON.stringify(blob.type || clip.mimeType) + ',"data":"' + data + '"}']));
      }
    }
    parts.push('}}');
    return { blob: new Blob(parts, { type: 'application/json' }), missing: missing };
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

  root.RecorderBackup = { create: create, parse: parse };
})(window);

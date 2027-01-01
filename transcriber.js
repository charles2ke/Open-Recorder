// On-device transcription of recorded or imported audio. Exposed as window.RecorderTranscriber.
(function (root) {
  'use strict';

  const SAMPLE_RATE = 16000;
  const FRAME = SAMPLE_RATE / 50;

  let worker = null;
  let active = null;
  let queue = Promise.resolve();
  // Cancels each unfinished request, whether it is being prepared, waiting or running.
  const pending = new Set();

  function isSupported() {
    return Boolean(root.Worker && root.WebAssembly && root.OfflineAudioContext);
  }

  // Resolves to mono samples at the rate Whisper expects; rejects if the browser can't read the format.
  async function decode(blob) {
    const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    const samples = buffer.getChannelData(0);
    for (let channel = 1; channel < buffer.numberOfChannels; channel++) {
      const other = buffer.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) samples[i] += other[i];
    }
    if (buffer.numberOfChannels > 1) {
      for (let i = 0; i < samples.length; i++) samples[i] /= buffer.numberOfChannels;
    }
    return samples;
  }

  function toWav(samples) {
    const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
    const text = function (offset, value) {
      for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
    };
    text(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    text(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, SAMPLE_RATE, true);
    view.setUint32(28, SAMPLE_RATE * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
    }
    return new Blob([view], { type: 'audio/wav' });
  }

  // Whisper often counts the silence around a sentence as part of it, which can be seconds off.
  // Returns the range between the first and last clearly audible moments, in seconds.
  function trimSilence(samples, start, end) {
    const levels = [];
    const first = Math.max(0, Math.floor(start * SAMPLE_RATE / FRAME));
    const last = Math.min(Math.floor(samples.length / FRAME), Math.ceil(end * SAMPLE_RATE / FRAME));
    for (let frame = first; frame < last; frame++) {
      let sum = 0;
      for (let i = frame * FRAME; i < (frame + 1) * FRAME; i++) sum += samples[i] * samples[i];
      levels.push(Math.sqrt(sum / FRAME));
    }
    if (!levels.length) return { start: start, end: end };
    const maximum = levels.reduce(function (max, level) { return Math.max(max, level); }, 0);
    if (!maximum) return { start: start, end: end };
    const sorted = levels.slice().sort(function (a, b) { return a - b; });
    const floor = sorted[Math.floor((sorted.length - 1) * 0.2)];
    const peak = sorted[Math.floor((sorted.length - 1) * 0.95)] || maximum;
    // A loud transient must not set the threshold: estimate speech above the quieter frame floor.
    const threshold = floor >= maximum * 0.5
      ? maximum * 0.15
      : Math.max(floor * 3, peak * 0.15);
    if (!threshold) return { start: start, end: end };
    const audible = function (level) { return level >= threshold; };
    const firstAudible = levels.findIndex(audible);
    if (firstAudible < 0) return { start: start, end: end };
    const lastAudible = levels.length - 1 - levels.slice().reverse().findIndex(audible);
    return {
      start: Math.max(start, (first + firstAudible) * FRAME / SAMPLE_RATE),
      end: Math.min(end, (first + lastAudible + 1) * FRAME / SAMPLE_RATE),
    };
  }

  function stopWorker() {
    if (worker) worker.terminate();
    worker = null;
  }

  function failure(stage, message) {
    return Object.assign(new Error(message), { stage: stage });
  }

  function run(samples, language, onProgress) {
    return new Promise(function (resolve, reject) {
      const settle = function (callback, value) {
        active = null;
        callback(value);
      };
      const fail = function (stage, message) {
        settle(reject, failure(stage, message));
      };
      active = { cancel: function () { stopWorker(); fail('cancelled', 'Cancelled'); } };
      if (!worker) worker = new Worker('transcriber-worker.js', { type: 'module' });
      // The worker itself fails to start when the library can't be downloaded.
      worker.onerror = function () { stopWorker(); fail('load', 'The engine could not be loaded'); };
      worker.onmessage = function (event) {
        const data = event.data;
        if (data.type === 'result') settle(resolve, data.chunks);
        else if (data.type === 'error') fail(data.stage, data.message);
        else onProgress(data);
      };
      worker.postMessage({ audio: samples, language: language });
    });
  }

  // Resolves to [{ text, time, endTime }] with times in milliseconds. Requests are handled one at a time.
  // `audio` is the samples, or a promise of them.
  function transcribe(audio, language, onProgress) {
    let cancelled = false;
    let abort;
    const aborted = new Promise(function (resolve, reject) {
      abort = function () {
        cancelled = true;
        reject(failure('cancelled', 'Cancelled'));
      };
    });
    pending.add(abort);
    const source = Promise.resolve(audio);
    // Failures are handled when the request's turn comes.
    source.catch(function () {});
    let samples;
    const work = queue.then(function () { return source; }).then(function (ready) {
      // Checked here so that a cancelled request never starts the engine.
      if (cancelled) throw failure('cancelled', 'Cancelled');
      samples = ready;
      return run(samples, language, onProgress);
    }).then(function (chunks) {
      const length = samples.length / SAMPLE_RATE;
      return chunks.filter(function (chunk) { return chunk.text.trim(); }).map(function (chunk) {
        const start = Math.min(Number(chunk.timestamp[0]) || 0, length);
        // The last chunk has no end when the audio stops mid-sentence.
        const end = chunk.timestamp[1] === null ? length : Math.min(chunk.timestamp[1], length);
        const range = trimSilence(samples, start, end);
        return { text: chunk.text.trim(), time: Math.round(range.start * 1000), endTime: Math.round(range.end * 1000) };
      });
    });
    const result = Promise.race([work, aborted]).finally(function () { pending.delete(abort); });
    queue = result.catch(function () {});
    return result;
  }

  function cancel() {
    pending.forEach(function (abort) { abort(); });
    pending.clear();
    if (active) active.cancel();
  }

  root.RecorderTranscriber = {
    SAMPLE_RATE: SAMPLE_RATE,
    isSupported: isSupported,
    decode: decode,
    toWav: toWav,
    transcribe: transcribe,
    cancel: cancel,
  };
})(window);

// Runs Whisper in the background. The library and model are only downloaded once this worker is started;
// audio is processed here and never leaves the device.
import { pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.4.0/dist/transformers.min.js';

const MODEL = 'onnx-community/whisper-base';
const REVISION = '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c';

let loading = null;

function load() {
  if (!loading) {
    const files = new Map();
    loading = pipeline('automatic-speech-recognition', MODEL, {
      revision: REVISION,
      device: 'wasm',
      dtype: 'int8',
      progress_callback: function (event) {
        if (event.status !== 'progress' || !event.total) return;
        files.set(event.file, event);
        let loaded = 0;
        let total = 0;
        files.forEach(function (file) { loaded += file.loaded; total += file.total; });
        self.postMessage({ type: 'download', loaded: loaded, total: total });
      },
    });
  }
  return loading;
}

self.onmessage = async function (event) {
  const { audio, language } = event.data;
  let stage = 'load';
  try {
    const transcribe = await load();
    stage = 'transcribe';
    self.postMessage({ type: 'transcribing' });
    const output = await transcribe(audio, {
      language: language,
      task: 'transcribe',
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
    });
    self.postMessage({ type: 'result', chunks: output.chunks || [] });
  } catch (error) {
    if (stage === 'load') loading = null;
    self.postMessage({ type: 'error', stage: stage, message: String((error && error.message) || error) });
  }
};

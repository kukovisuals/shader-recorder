import { Output, Mp4OutputFormat, BufferTarget, CanvasSource, AudioBufferSource } from 'mediabunny';

/** Bits per pixel per frame, by quality tier. */
const BPP = { draft: 0.06, good: 0.12, max: 0.20 };

export function bitrateFor(width, height, fps, quality) {
  const bpp = BPP[quality] ?? BPP.good;
  const raw = width * height * fps * bpp;
  return Math.round(Math.min(Math.max(raw, 2_000_000), 60_000_000));
}

export async function checkSupport(width, height, fps, bitrate) {
  if (typeof VideoEncoder === 'undefined') {
    return { ok: false, reason: 'This browser has no WebCodecs video encoder. Use Chrome, Edge, or Arc.' };
  }
  const candidates = ['avc1.640034', 'avc1.4d0034', 'avc1.42001f'];
  for (const codec of candidates) {
    try {
      const res = await VideoEncoder.isConfigSupported({
        codec, width, height, framerate: fps, bitrate,
      });
      if (res.supported) return { ok: true, codec };
    } catch { /* try the next one */ }
  }
  return { ok: false, reason: 'No H.264 encoder accepted this size. Try a smaller output or a lower frame rate.' };
}

/**
 * Renders and encodes frames one at a time. Nothing is dropped: a slow shader
 * just makes the export take longer.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {(time:number, frame:number, dt:number)=>void} renderFrame  absolute shader time
 * @param {object} opts
 * @returns {Promise<Blob>}
 */
export async function recordShader(canvas, renderFrame, opts) {
  const {
    fps = 60,
    duration = 8,
    preRoll = 0,
    startTime = 0,
    quality = 'good',
    audioBuffer = null,
    audioBitrate = 192_000,
    onProgress = () => {},
    signal,
  } = opts;

  const dt = 1 / fps;
  const preRollFrames = Math.max(0, Math.round(preRoll * fps));
  const recordFrames = Math.max(1, Math.round(duration * fps));
  const bitrate = bitrateFor(canvas.width, canvas.height, fps, quality);

  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new BufferTarget(),
  });
  const video = new CanvasSource(canvas, { codec: 'avc', bitrate });
  output.addVideoTrack(video, { frameRate: fps });

  // The track is a second stream in the same file. Nothing about the video
  // path changes, and the two never need aligning: both start at zero.
  let audio = null;
  if (audioBuffer) {
    audio = new AudioBufferSource({ codec: 'aac', bitrate: audioBitrate });
    output.addAudioTrack(audio);
  }

  const abort = () => { throw new DOMException('Export cancelled', 'AbortError'); };

  try {
    // Warm-up: render but do not encode. Lets feedback systems settle first.
    for (let i = 0; i < preRollFrames; i++) {
      if (signal?.aborted) abort();
      renderFrame(startTime + i * dt, i, dt);
      onProgress({ phase: 'preroll', done: i + 1, total: preRollFrames });
      if ((i & 15) === 0) await yieldToUI();
    }

    await output.start();

    if (audio) {
      onProgress({ phase: 'audio', done: 0, total: recordFrames });
      await audio.add(audioBuffer);
      closeSource(audio);
    }

    for (let i = 0; i < recordFrames; i++) {
      if (signal?.aborted) abort();
      const absFrame = preRollFrames + i;
      renderFrame(startTime + absFrame * dt, absFrame, dt);
      await video.add(i * dt, dt, i === 0 ? { keyFrame: true } : undefined);
      onProgress({ phase: 'record', done: i + 1, total: recordFrames });
      if ((i & 7) === 0) await yieldToUI();
    }

    onProgress({ phase: 'finalize', done: recordFrames, total: recordFrames });
    closeSource(video);
    await output.finalize();
    return new Blob([output.target.buffer], { type: 'video/mp4' });
  } catch (err) {
    try { await output.cancel(); } catch { /* already torn down */ }
    throw err;
  }
}

/** Signals a source has no more data. Guarded: older builds may not expose it. */
function closeSource(source) {
  try {
    if (source && typeof source.close === 'function') source.close();
  } catch { /* nothing more to add either way */ }
}

function yieldToUI() {
  return new Promise(r => setTimeout(r, 0));
}

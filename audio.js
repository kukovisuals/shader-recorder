/**
 * Everything the exporter knows about sound. The shader never sees any of it —
 * the track rides along as a second stream in the same file.
 */

const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|oga|flac|opus)$/i;

export function isAudioFile(file) {
  return (file.type && file.type.startsWith('audio/')) || AUDIO_EXT.test(file.name);
}

/** Decode a dropped file into raw samples. */
export async function decodeAudioFile(file) {
  const bytes = await file.arrayBuffer();
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  try {
    const buffer = await ctx.decodeAudioData(bytes);
    return buffer;
  } catch {
    throw new Error(`Could not decode "${file.name}". Try a plain mp3, wav, or m4a.`);
  } finally {
    ctx.close().catch(() => {});
  }
}

/**
 * Cut the track to exactly the recorded window.
 * Anything past the end of the track comes back as silence rather than a
 * shorter buffer, so the audio never outlives or undercuts the picture.
 *
 * @returns {{buffer: AudioBuffer, silentTail: number}} silentTail in seconds
 */
export function sliceForExport(source, startSeconds, durationSeconds) {
  const rate = source.sampleRate;
  const channels = source.numberOfChannels;
  const total = Math.max(1, Math.round(durationSeconds * rate));
  const from = Math.max(0, Math.round(startSeconds * rate));

  const out = new AudioBuffer({
    length: total,
    numberOfChannels: channels,
    sampleRate: rate,
  });

  let copied = 0;
  for (let c = 0; c < channels; c++) {
    const src = source.getChannelData(c);
    const dst = out.getChannelData(c);
    const available = Math.max(0, Math.min(total, src.length - from));
    if (available > 0) dst.set(src.subarray(from, from + available), 0);
    copied = available; // same for every channel
  }

  return { buffer: out, silentTail: (total - copied) / rate };
}

/** Is there an AAC encoder here? Ask once, at startup, not mid-export. */
export async function checkAudioSupport(sampleRate, channels, bitrate) {
  if (typeof AudioEncoder === 'undefined') {
    return { ok: false, reason: 'This browser has no WebCodecs audio encoder, so the export will be silent.' };
  }
  try {
    const res = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels: channels,
      bitrate,
    });
    if (res.supported) return { ok: true };
  } catch { /* fall through */ }
  return { ok: false, reason: 'No AAC encoder accepted this track, so the export will be silent. Attach the audio in Premiere, or with ffmpeg -c copy.' };
}

export function clockString(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

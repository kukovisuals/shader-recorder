/**
 * Parses a Shadertoy JSON export into a normalised pass graph.
 * Handles both shapes that Shadertoy hands out:
 *   { "Shader": { info, renderpass: [...] } }     (the Export button)
 *   [ { info, renderpass: [...] } ]               (the REST API)
 */

const BUFFER_LETTERS = ['A', 'B', 'C', 'D'];

/** Human-readable description of what a channel is wired to. */
export function channelLabel(c) {
  if (!c) return '—';
  if (c.kind === 'buffer') return 'Buf ' + c.buffer;
  if (c.kind === 'texture') return c.file;
  return (c.note || 'unknown') + ' (blank)';
}

function bufferLetterFor(pass, index) {
  const m = /Buf(?:fer)?\s*([A-D])/i.exec(pass.name || '');
  if (m) return m[1].toUpperCase();
  return BUFFER_LETTERS[index] || `X${index}`;
}

function basename(path) {
  return String(path || '').split('/').pop().split('?')[0];
}

function normaliseSampler(sampler) {
  const s = sampler || {};
  return {
    filter: s.filter || 'linear',        // 'nearest' | 'linear' | 'mipmap'
    wrap: s.wrap || 'clamp',             // 'clamp' | 'repeat'
    vflip: String(s.vflip) !== 'false',
    srgb: String(s.srgb) === 'true',
  };
}

export function parseShadertoy(raw) {
  let shader = raw;
  if (raw && raw.Shader) shader = raw.Shader;
  else if (Array.isArray(raw)) shader = raw[0];

  const renderpass = shader && shader.renderpass;
  if (!Array.isArray(renderpass) || renderpass.length === 0) {
    throw new Error('This file has no renderpass list. Export a shader from Shadertoy with the Export button and load the .json it gives you.');
  }

  const info = shader.info || {};
  const common = (renderpass.find(p => p.type === 'common') || {}).code || '';
  const imagePass = renderpass.find(p => p.type === 'image');
  if (!imagePass) throw new Error('No Image pass in this shader. There is nothing to record.');

  const bufferPasses = renderpass.filter(p => p.type === 'buffer');
  const soundPass = renderpass.find(p => p.type === 'sound');
  const cubePasses = renderpass.filter(p => p.type === 'cubemap');

  // Map each buffer pass's output id to its letter, so inputs can be resolved.
  const outputIdToBuffer = new Map();
  const buffers = bufferPasses.map((p, i) => {
    const letter = bufferLetterFor(p, i);
    (p.outputs || []).forEach(o => outputIdToBuffer.set(String(o.id), letter));
    return { letter, pass: p };
  });
  buffers.sort((a, b) => BUFFER_LETTERS.indexOf(a.letter) - BUFFER_LETTERS.indexOf(b.letter));

  const unsupported = new Set();

  function resolveChannels(pass) {
    const channels = [null, null, null, null];
    for (const input of pass.inputs || []) {
      const ch = input.channel | 0;
      if (ch < 0 || ch > 3) continue;
      const sampler = normaliseSampler(input.sampler);
      // The Export button writes ctype/src; the Public API writes type/filepath.
      const ctype = input.ctype || input.type || '';
      const src = input.src || input.filepath || '';
      switch (ctype) {
        case 'buffer': {
          const letter = outputIdToBuffer.get(String(input.id));
          if (letter) channels[ch] = { kind: 'buffer', buffer: letter, sampler };
          else unsupported.add('a buffer input that points at a pass this file does not contain');
          break;
        }
        case 'texture': {
          channels[ch] = {
            kind: 'texture',
            src,
            file: basename(src),
            sampler,
          };
          break;
        }
        case 'keyboard':
          channels[ch] = { kind: 'blank', sampler, note: 'keyboard' };
          unsupported.add('keyboard input (bound to a blank texture)');
          break;
        case 'music':
        case 'musicstream':
        case 'mic':
          channels[ch] = { kind: 'blank', sampler, note: 'audio' };
          unsupported.add('audio input (bound to a blank texture — silent export only)');
          break;
        case 'video':
        case 'webcam':
          channels[ch] = { kind: 'blank', sampler, note: ctype };
          unsupported.add(`${ctype} input (bound to a blank texture)`);
          break;
        case 'cubemap':
        case 'volume':
          channels[ch] = { kind: 'blank', sampler, note: ctype };
          unsupported.add(`${ctype} input (bound to a blank texture)`);
          break;
        default:
          channels[ch] = { kind: 'blank', sampler, note: ctype };
          unsupported.add(`${ctype || 'unknown'} input (bound to a blank texture)`);
      }
    }
    return channels;
  }

  const passes = [
    ...buffers.map(b => ({
      key: b.letter,
      label: `Buffer ${b.letter}`,
      isImage: false,
      code: b.pass.code || '',
      channels: resolveChannels(b.pass),
    })),
    {
      key: 'Image',
      label: 'Image',
      isImage: true,
      code: imagePass.code || '',
      channels: resolveChannels(imagePass),
    },
  ];

  if (soundPass) unsupported.add('a Sound pass (ignored — this exporter is silent)');
  if (cubePasses.length) unsupported.add('a Cubemap pass (ignored)');

  // Every distinct external image this shader wants.
  const textureFiles = new Set();
  for (const p of passes) {
    for (const c of p.channels) {
      if (c && c.kind === 'texture') textureFiles.add(c.file);
    }
  }

  return {
    name: info.name || 'shader',
    author: info.username || '',
    id: info.id || '',
    common,
    passes,
    bufferLetters: buffers.map(b => b.letter),
    textureFiles: [...textureFiles],
    warnings: [...unsupported],
  };
}

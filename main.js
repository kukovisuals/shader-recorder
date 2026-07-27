import { PRESETS, evenClamp } from './presets.js';
import { parseShadertoy, channelLabel } from './shadertoy.js';
import { ShadertoyRenderer, PassCompileError } from './renderer.js';
import { recordShader, checkSupport, bitrateFor } from './recorder.js';
import { isAudioFile, decodeAudioFile, sliceForExport, checkAudioSupport, clockString } from './audio.js';

const $ = id => document.getElementById(id);
const canvas = $('view');
const msgs = $('msgs');

let renderer = null;
let graph = null;
const imageBlobs = new Map();      // filename -> object URL
let activePreset = 'square';
let quality = 'good';
let previewing = false;
let previewRaf = 0;
let recording = false;
let abortCtl = null;
let lastDownload = null;

const AUDIO_BITRATE = 192_000;
let track = null;        // { name, buffer, url, el }
let audioChecked = null; // cached AAC support answer

/* ── messages ───────────────────────────────────────────────────────────── */

function clearMsgs() { msgs.innerHTML = ''; }

function say(text, kind = '') {
  const el = document.createElement('div');
  el.className = 'msg' + (kind ? ' ' + kind : '');
  el.textContent = text;
  msgs.appendChild(el);
  return el;
}

/* ── controls ───────────────────────────────────────────────────────────── */

function buildPresets() {
  const host = $('presets');
  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.id = p.id;
    b.innerHTML = `${p.label}<span class="ratio">${p.width}×${p.height}</span>`;
    b.addEventListener('click', () => applyPreset(p.id));
    host.appendChild(b);
  }
}

function applyPreset(id) {
  activePreset = id;
  const p = PRESETS.find(x => x.id === id);
  if (p) { $('w').value = p.width; $('h').value = p.height; }
  syncPresetButtons();
  resize();
}

function syncPresetButtons() {
  const w = Number($('w').value), h = Number($('h').value);
  for (const b of $('presets').children) {
    const p = PRESETS.find(x => x.id === b.dataset.id);
    b.setAttribute('aria-pressed', String(p.width === w && p.height === h));
  }
}

function buildQuality() {
  const host = $('quality');
  const tiers = [
    ['draft', 'Draft', 'fast'],
    ['good', 'Good', 'social'],
    ['max', 'Max', 'archive'],
  ];
  for (const [id, label, note] of tiers) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.q = id;
    b.innerHTML = `${label}<span class="ratio">${note}</span>`;
    b.addEventListener('click', () => { quality = id; syncQuality(); });
    host.appendChild(b);
  }
  syncQuality();
}

function syncQuality() {
  for (const b of $('quality').children) {
    b.setAttribute('aria-pressed', String(b.dataset.q === quality));
  }
}

function resize() {
  const w = evenClamp($('w').value);
  const h = evenClamp($('h').value);
  $('w').value = w; $('h').value = h;
  syncPresetButtons();
  if (renderer) {
    renderer.setSize(w, h);
    if (graph) renderer.renderFrame(Number($('start').value) || 0, 0, 1 / fpsValue());
  } else {
    canvas.width = w; canvas.height = h;
  }
  updateTotals();
}

function fpsValue() { return Math.max(1, Math.min(120, Math.round(Number($('fps').value) || 60))); }

function updateTotals() {
  const total = Math.max(1, Math.round((Number($('dur').value) || 0) * fpsValue()));
  $('total').textContent = '/ ' + String(total).padStart(4, '0');
}

/* ── loading ────────────────────────────────────────────────────────────── */

async function handleFiles(fileList) {
  const files = [...fileList];

  const song = files.find(isAudioFile);
  if (song) await loadTrack(song);

  const images = files.filter(f => f.type.startsWith('image/') && !isAudioFile(f));
  for (const img of images) {
    imageBlobs.set(img.name, URL.createObjectURL(img));
  }
  const json = files.find(f => /\.json$/i.test(f.name) || f.type === 'application/json');

  if (json) {
    const text = await json.text();
    await loadJSON(text);
  } else if (images.length) {
    if (graph) await compile();
    else say(`Holding ${images.length} image${images.length > 1 ? 's' : ''}. Load a shader .json next.`);
  }
}

async function loadJSON(text) {
  clearMsgs();
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    say('That file is not valid JSON. Use the Export button on Shadertoy and load the file it downloads.', 'err');
    return;
  }
  try {
    graph = parseShadertoy(raw);
  } catch (e) {
    say(e.message, 'err');
    return;
  }
  await compile();
}

async function compile() {
  stopPreview();
  if (!renderer) {
    try {
      renderer = new ShadertoyRenderer(canvas);
    } catch (e) { say(e.message, 'err'); return; }
  }

  try {
    await renderer.load(graph, imageBlobs);
  } catch (e) {
    if (e instanceof PassCompileError) {
      say(`${e.passLabel} did not compile.\n\n${e.log}`, 'err');
    } else {
      say(e.message, 'err');
    }
    $('record').disabled = true;
    $('preview').disabled = true;
    return;
  }

  resize();
  renderMeta();
  clearMsgs();
  for (const w of graph.warnings) say('Not supported yet: ' + w, 'warn');
  for (const n of renderer.notes) say(n, 'warn');
  $('record').disabled = false;
  $('preview').disabled = false;
  renderer.reset();
  renderer.renderFrame(Number($('start').value) || 0, 0, 1 / fpsValue());
}

function renderMeta() {
  const host = $('meta');
  host.innerHTML = '';

  const line1 = document.createElement('div');
  line1.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;width:100%';
  const title = document.createElement('span');
  title.textContent = graph.author ? `${graph.name} — ${graph.author}` : graph.name;
  line1.appendChild(title);
  for (const p of graph.passes) {
    const c = document.createElement('span');
    c.className = 'chip' + (p.isImage ? ' img' : '');
    c.textContent = p.label;
    line1.appendChild(c);
  }
  const fmt = document.createElement('span');
  fmt.className = 'chip';
  fmt.textContent = renderer.targetFormat;
  line1.appendChild(fmt);
  host.appendChild(line1);

  // Channel wiring. If a buffer read shows up as "(blank)", the export was
  // misread and the shader will render empty.
  for (const p of graph.passes) {
    const used = p.channels.map((c, i) => [i, c]).filter(([, c]) => c);
    if (!used.length) continue;
    const row = document.createElement('div');
    row.style.cssText = 'width:100%;color:#7c8697';
    row.textContent = `${p.label}  ` +
      used.map(([i, c]) => `ch${i}←${channelLabel(c)}`).join('  ·  ');
    host.appendChild(row);
  }
}

/* ── track ──────────────────────────────────────────────────────────────── */

async function loadTrack(file) {
  try {
    const buffer = await decodeAudioFile(file);
    clearTrack();
    const url = URL.createObjectURL(file);
    const el = new Audio(url);
    el.preload = 'auto';
    track = { name: file.name, buffer, url, el };
    audioChecked = await checkAudioSupport(buffer.sampleRate, buffer.numberOfChannels, AUDIO_BITRATE);
    if (!audioChecked.ok) say(audioChecked.reason, 'warn');
  } catch (e) {
    say(e.message, 'err');
  }
  renderTrack();
}

function clearTrack() {
  if (!track) return;
  track.el.pause();
  URL.revokeObjectURL(track.url);
  track = null;
  audioChecked = null;
}

function musicStart() { return Math.max(0, Number($('mstart').value) || 0); }

function renderTrack() {
  const drop = $('adrop');
  const clear = $('aclear');
  if (!track) {
    drop.classList.remove('loaded');
    $('aname').textContent = 'No track';
    $('ahint').textContent = 'Drop an mp3, wav, or m4a. The shader ignores it — it rides along as a second track.';
    $('ainfo').textContent = '';
    clear.hidden = true;
    return;
  }
  drop.classList.add('loaded');
  $('aname').textContent = track.name;
  $('ahint').textContent = audioChecked && audioChecked.ok
    ? 'Rides along as an AAC track.'
    : 'No AAC encoder here — the export will be silent.';
  clear.hidden = false;

  const exportSecs = Math.max(0.5, Number($('dur').value) || 8);
  const usable = track.buffer.duration - musicStart();
  const short = exportSecs - usable;
  $('ainfo').textContent =
    `track ${clockString(track.buffer.duration)} · using ${exportSecs.toFixed(1)}s from ${clockString(musicStart())}` +
    (short > 0.05 ? ` · last ${short.toFixed(1)}s silent` : '');
}

function playTrackForPreview() {
  if (!track) return;
  track.el.volume = Math.min(1, Math.max(0, (Number($('mvol').value) || 0) / 100));
  try {
    track.el.currentTime = musicStart();
    track.el.play().catch(() => {});
  } catch { /* seek can throw before metadata lands */ }
}

/* ── preview ────────────────────────────────────────────────────────────── */

function startPreview() {
  if (!renderer || !graph || recording) return;
  previewing = true;
  $('preview').setAttribute('aria-pressed', 'true');
  $('preview').textContent = 'Stop';
  const fps = fpsValue();
  const dt = 1 / fps;
  const start = Number($('start').value) || 0;
  let frame = 0;
  renderer.reset();
  playTrackForPreview();
  const tick = () => {
    if (!previewing) return;
    renderer.renderFrame(start + frame * dt, frame, dt);
    frame++;
    $('count').textContent = String(frame).padStart(4, '0');
    previewRaf = requestAnimationFrame(tick);
  };
  previewRaf = requestAnimationFrame(tick);
}

function stopPreview() {
  previewing = false;
  if (track) track.el.pause();
  cancelAnimationFrame(previewRaf);
  $('preview').setAttribute('aria-pressed', 'false');
  $('preview').textContent = 'Preview';
}

/* ── record ─────────────────────────────────────────────────────────────── */

async function startRecording() {
  if (!renderer || !graph) return;
  stopPreview();
  clearMsgs();
  resize();

  const fps = fpsValue();
  const duration = Math.max(0.5, Number($('dur').value) || 8);
  const preRoll = Math.max(0, Number($('preroll').value) || 0);
  const startTime = Math.max(0, Number($('start').value) || 0);
  const bitrate = bitrateFor(canvas.width, canvas.height, fps, quality);

  const support = await checkSupport(canvas.width, canvas.height, fps, bitrate);
  if (!support.ok) { say(support.reason, 'err'); return; }

  let audioBuffer = null;
  if (track && audioChecked && audioChecked.ok) {
    const cut = sliceForExport(track.buffer, musicStart(), duration);
    audioBuffer = cut.buffer;
    if (cut.silentTail > 0.05) {
      say(`Track runs out ${cut.silentTail.toFixed(1)}s before the end. That tail exports silent.`, 'warn');
    }
  } else if (track) {
    say('Exporting silent — no AAC encoder. Attach the track in Premiere, or with ffmpeg -c copy.', 'warn');
  }

  recording = true;
  abortCtl = new AbortController();
  $('record').textContent = 'Cancel';
  $('preview').disabled = true;
  $('lamp').classList.add('on');
  renderer.reset();

  const t0 = performance.now();
  try {
    const blob = await recordShader(canvas, (t, f, dt) => renderer.renderFrame(t, f, dt), {
      fps, duration, preRoll, startTime, quality,
      audioBuffer, audioBitrate: AUDIO_BITRATE,
      signal: abortCtl.signal,
      onProgress: ({ phase, done, total }) => {
        $('count').textContent = String(done).padStart(4, '0');
        $('total').textContent = '/ ' + String(total).padStart(4, '0');
        $('bar').style.width = (done / total * 100) + '%';
        $('phase').textContent =
          phase === 'preroll' ? 'Warming up' :
          phase === 'audio' ? 'Encoding sound' :
          phase === 'record' ? 'Encoding' : 'Writing file';
      },
    });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    offerDownload(blob, secs, !!audioBuffer);
  } catch (e) {
    if (e.name === 'AbortError') say('Export cancelled.', 'warn');
    else say('Export stopped: ' + e.message, 'err');
  } finally {
    recording = false;
    abortCtl = null;
    $('record').textContent = 'Record';
    $('preview').disabled = false;
    $('lamp').classList.remove('on');
    $('phase').textContent = 'Idle';
  }
}

function offerDownload(blob, secs, withSound) {
  if (lastDownload) URL.revokeObjectURL(lastDownload);
  lastDownload = URL.createObjectURL(blob);
  const safe = (graph.name || 'shader').replace(/[^a-z0-9\-_]+/gi, '-').toLowerCase();
  const name = `${safe}-${canvas.width}x${canvas.height}.mp4`;
  const mb = (blob.size / 1048576).toFixed(1);

  const el = say('', 'ok');
  el.textContent = `Done in ${secs}s — ${mb} MB, ${withSound ? 'with sound' : 'silent'}. `;
  const a = document.createElement('a');
  a.href = lastDownload;
  a.download = name;
  a.textContent = 'Save ' + name;
  el.appendChild(a);

  a.click();
}

/* ── wiring ─────────────────────────────────────────────────────────────── */

buildPresets();
buildQuality();
applyPreset('square');
updateTotals();

for (const id of ['w', 'h']) $(id).addEventListener('change', resize);
for (const id of ['dur', 'fps']) $(id).addEventListener('input', () => { updateTotals(); renderTrack(); });
$('mstart').addEventListener('input', renderTrack);

$('adrop').addEventListener('click', () => $('afile').click());
$('adrop').addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('afile').click(); }
});
$('afile').addEventListener('change', e => {
  const f = e.target.files[0];
  if (f) loadTrack(f);
});
$('aclear').addEventListener('click', () => { clearTrack(); renderTrack(); });
renderTrack();

$('preview').addEventListener('click', () => previewing ? stopPreview() : startPreview());
$('record').addEventListener('click', () => recording ? abortCtl?.abort() : startRecording());

const drop = $('drop');
drop.addEventListener('click', () => $('file').click());
drop.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); }
});
$('file').addEventListener('change', e => handleFiles(e.target.files));

for (const type of ['dragenter', 'dragover']) {
  document.addEventListener(type, e => { e.preventDefault(); drop.classList.add('over'); });
}
for (const type of ['dragleave', 'drop']) {
  document.addEventListener(type, e => { e.preventDefault(); drop.classList.remove('over'); });
}
document.addEventListener('drop', e => {
  if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
});

window.addEventListener('beforeunload', e => {
  if (recording) { e.preventDefault(); e.returnValue = ''; }
});

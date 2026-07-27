/** H.264 needs even dimensions, so every preset here is even on both axes. */
export const PRESETS = [
  { id: 'vertical', label: 'Vertical',  ratio: '9:16', width: 1080, height: 1920 },
  { id: 'feed',     label: 'IG feed',   ratio: '4:5',  width: 1080, height: 1350 },
  { id: 'square',   label: 'Square',    ratio: '1:1',  width: 1080, height: 1080 },
  { id: 'x',        label: 'X wide',    ratio: '16:9', width: 1280, height: 720 },
  { id: 'hd',       label: 'Full HD',   ratio: '16:9', width: 1920, height: 1080 },
  { id: 'toy',      label: 'Toy',       ratio: '16:9', width: 960,  height: 540 },
];

export function evenClamp(n, min = 16, max = 3840) {
  const v = Math.round(Number(n) || 0);
  const clamped = Math.min(Math.max(v, min), max);
  return clamped - (clamped % 2);
}

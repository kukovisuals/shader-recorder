# Shader Recorder

Loads a Shadertoy JSON export, renders it frame by frame, and writes an MP4.
Silent, deterministic, browser-only. No server, no ffmpeg.

## Run it

```
cd video-kuko
npx serve .
```

Open the address it prints in Chrome, Edge, or Arc. Safari and Firefox do not
ship the H.264 encoder this needs.

It must be served over http — ES modules will not load from `file://`.

## Use it

1. Get the JSON — either the **Export** button on Shadertoy, or the Public API
   (`/api/v1/shaders/<id>`). Both dialects load; they name their input fields
   differently and the parser accepts either.
2. Drop that file on the page.
3. Pick a size, set seconds and frame rate, hit **Record**.

The file saves itself when encoding finishes.

## Sound

Drop an mp3, wav, or m4a on the page. It becomes an AAC track in the same MP4.

The shader never sees it. There is no audio texture, no FFT, and no reaction —
the track is a second stream riding alongside the picture. If you want the
shader to react to music, that is a separate job and it is not in here.

- **Music starts at** picks a point in the track. It is not the same control as
  **Start at sec**, which moves shader time. Two different numbers on purpose.
- **Audio time zero is recorded frame zero.** Warm-up frames consume no audio,
  so the music always lands on the first visible frame.
- **A short track exports a silent tail** rather than a shorter video, and the
  panel tells you how many seconds went quiet.
- **No AAC encoder?** The export still runs and comes out silent, with a note.
  Attach the track in Premiere, or with `ffmpeg -i silent.mp4 -i track.mp3
  -c copy -shortest out.mp4` — copy mode, so the picture is untouched.

During preview the track plays out loud. It may stutter on a heavy shader and
it does not matter: nothing in the render depends on it.

### Controls worth knowing

**Warm-up sec** renders frames without recording them. Point it at your
cellular automata: give a sponge 20 seconds of warm-up and the recording starts
after the pattern has developed instead of on an empty grid.

**Start at sec** offsets shader time instead of simulating it. Use this for
shaders driven purely by a clock. Use warm-up instead for anything with
feedback, because a feedback buffer cannot be fast-forwarded.

**Frames are never dropped.** A heavy shader makes the export take longer than
real time, and the output is still perfectly smooth. A 10-second 1080×1920
export of a slow shader can take a few minutes. That is normal.

## Reading the panel

Under the preview you get the pass list, the render target format, and the
channel wiring of every pass — `Buffer A  ch0←Buf A`. If a channel that should
read a buffer instead says `(blank)`, the export was misread and the shader
will render empty. That line is the first place to look when nothing moves.

Feedback shaders that count in the alpha channel need `RGBA32F` or `RGBA16F`.
If the chip says `RGBA8`, values clamp at 1 and the simulation dies.

## What works

- Common tab, Buffer A–D, Image
- Ping-pong feedback, including a buffer reading itself
- Buffers rendered in order A→B→C→D→Image, so a later buffer sees the current
  frame of an earlier one, matching Shadertoy
- Float render targets when the machine supports them, 16-bit float otherwise
- Per-channel wrap, filter, and mipmap settings
- Texture channels — drop the image files on the page alongside the JSON and
  they get matched by filename. Shadertoy's own media server blocks
  cross-origin fetches, so a checkerboard stands in until you supply the file.

## What does not

- Sound pass, audio channels, mic — this exporter is silent by design
- Keyboard, webcam, video, cubemap, and volume channels bind to a blank texture
- Mouse is fixed at zero

## Sizes

Presets cover Reels/Stories/TikTok (1080×1920), Instagram feed (1080×1350),
square (1080×1080), X landscape (1280×720), Full HD, and Shadertoy's own
960×540. Custom sizes get rounded to even numbers because H.264 requires it.

A shader composed for 16:9 will usually not survive a 9:16 crop untouched.
Check the preview before you commit to a long export.

## Compile errors

Error line numbers are mapped back to the lines you actually wrote, so line 1
means line 1 of that pass. One exception: an error inside the **Common** tab
reports as line 1 of the pass that included it.

## Using your own runtime

`recorder.js` knows nothing about shaders. It takes a canvas and a callback:

```js
recordShader(canvas, (time, frame, dt) => myRuntime.draw(time, frame, dt), {
  fps: 60, duration: 8, preRoll: 0, quality: 'good', audioBuffer,
});
```

That is the whole contract. To drive your own WebGL2 runtime instead of the one
here, implement that callback and delete `renderer.js` and `shader-glue.js` —
nothing else imports them. `shadertoy.js` stays useful on its own: it turns an
export into a pass graph with channels already resolved, and never touches the
source text.

## Files

| | |
|---|---|
| `index.html` | the panel |
| `main.js` | wiring, preview, download |
| `audio.js` | decode, trim, encoder check |
| `recorder.js` | frame loop, encoding, muxing |
| `renderer.js` | WebGL2 multipass runtime |
| `shadertoy.js` | JSON → pass graph |
| `shader-glue.js` | Shadertoy uniform environment |
| `presets.js` | output sizes |

## Dependency

Mediabunny, loaded from jsDelivr via the import map in `index.html`. If you'd
rather vendor it, `npm i mediabunny` and point the import map at your copy.

/**
 * ── ISOLATED GLUE FILE ────────────────────────────────────────────────────
 * This is the only file in the project that contains shader source text.
 * It exists solely to reproduce Shadertoy's uniform environment.
 * If you swap in your own WebGL2 runtime (see README > "Using your own
 * runtime"), delete this file and renderer.js. Nothing else references it.
 * ──────────────────────────────────────────────────────────────────────────
 */

export const VERTEX_SOURCE = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const PRELUDE = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform vec3  iResolution;
uniform float iTime;
uniform float iTimeDelta;
uniform float iFrameRate;
uniform int   iFrame;
uniform float iChannelTime[4];
uniform vec3  iChannelResolution[4];
uniform vec4  iMouse;
uniform vec4  iDate;
uniform float iSampleRate;
uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform sampler2D iChannel2;
uniform sampler2D iChannel3;

out vec4 st_fragColor_out;

#define texture2D texture
#define texture2DLod textureLod
#define texture2DProj textureProj
#define textureCube texture
#define textureCubeLod textureLod

void mainImage(out vec4 c, in vec2 f);
`;

const EPILOGUE_IMAGE = `
void main() {
  vec4 c = vec4(0.0, 0.0, 0.0, 1.0);
  mainImage(c, gl_FragCoord.xy);
  st_fragColor_out = vec4(c.rgb, 1.0);
}
`;

const EPILOGUE_BUFFER = `
void main() {
  vec4 c = vec4(0.0);
  mainImage(c, gl_FragCoord.xy);
  st_fragColor_out = c;
}
`;

/** Number of lines the prelude adds, so compile errors can be re-numbered. */
export function preludeLineCount(commonCode) {
  const common = commonCode ? commonCode + '\n' : '';
  return (PRELUDE + common).split('\n').length - 1;
}

/**
 * Assemble a complete fragment program from a Shadertoy pass.
 * @param {string} passCode  the pass's own source, verbatim
 * @param {string} commonCode the Common tab's source, or ''
 * @param {boolean} isImagePass image pass forces opaque alpha, buffers do not
 */
export function assembleFragment(passCode, commonCode, isImagePass) {
  const common = commonCode ? commonCode + '\n' : '';
  const epilogue = isImagePass ? EPILOGUE_IMAGE : EPILOGUE_BUFFER;
  return PRELUDE + common + passCode + '\n' + epilogue;
}

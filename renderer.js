import { VERTEX_SOURCE, assembleFragment, preludeLineCount } from './shader-glue.js';

const SHADERTOY_MEDIA = 'https://www.shadertoy.com';

/** Thrown when a pass fails to compile, with line numbers mapped back to the
 *  user's own source rather than the assembled program. */
export class PassCompileError extends Error {
  constructor(passLabel, log) {
    super(`${passLabel} failed to compile`);
    this.passLabel = passLabel;
    this.log = log;
  }
}

function makeCheckerTexture(gl, size = 256) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const on = ((x >> 5) + (y >> 5)) & 1;
      const v = on ? 190 : 60;
      const i = (y * size + x) * 4;
      data[i] = v; data[i + 1] = v; data[i + 2] = v; data[i + 3] = 255;
    }
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.generateMipmap(gl.TEXTURE_2D);
  return { tex, width: size, height: size };
}

function makeBlankTexture(gl) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
    new Uint8Array([0, 0, 0, 255]));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  return { tex, width: 1, height: 1 };
}

export class ShadertoyRenderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      depth: false,
      stencil: false,
      antialias: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('This browser did not give us a WebGL2 context. Try Chrome or Edge.');
    this.canvas = canvas;
    this.gl = gl;
    this.capabilityNotes = [];
    this.notes = [];
    const notes = this.capabilityNotes;

    this.floatExt = gl.getExtension('EXT_color_buffer_float');
    this.linearFloatExt = gl.getExtension('OES_texture_float_linear');
    if (!this.floatExt) {
      notes.push('Float render targets are unavailable, so buffers run at 8 bits. Feedback shaders may band or drift.');
      this.bufferInternal = gl.RGBA8;
      this.bufferType = gl.UNSIGNED_BYTE;
      this.targetFormat = 'RGBA8';
    } else if (this.linearFloatExt) {
      this.bufferInternal = gl.RGBA32F;
      this.bufferType = gl.FLOAT;
      this.targetFormat = 'RGBA32F';
    } else {
      this.bufferInternal = gl.RGBA16F;
      this.bufferType = gl.HALF_FLOAT;
      this.targetFormat = 'RGBA16F';
      notes.push('32-bit float filtering is unavailable, so buffers run at 16-bit float.');
    }

    this.vao = gl.createVertexArray();
    this.vertexShader = this._compile(gl.VERTEX_SHADER, VERTEX_SOURCE);
    this.blank = makeBlankTexture(gl);
    this.checker = makeCheckerTexture(gl);

    this.graph = null;
    this.programs = new Map();   // pass key -> { program, uniforms }
    this.buffers = new Map();    // letter -> { read, write, needsMipmap }
    this.textures = new Map();   // filename -> { tex, width, height }
    this.width = 0;
    this.height = 0;
    this.frame = 0;
  }

  _compile(type, source) {
    const gl = this.gl;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      const err = new Error(log);
      err.rawLog = log;
      throw err;
    }
    return sh;
  }

  _buildProgram(pass, common) {
    const gl = this.gl;
    const source = assembleFragment(pass.code, common, pass.isImage);
    const offset = preludeLineCount(common);
    let fs;
    try {
      fs = this._compile(gl.FRAGMENT_SHADER, source);
    } catch (e) {
      // Re-number "ERROR: 0:NNN:" back to the line the user actually wrote.
      const log = String(e.rawLog || e.message).replace(
        /(\d+):(\d+)/g,
        (m, a, b) => `${a}:${Math.max(1, Number(b) - offset)}`
      );
      throw new PassCompileError(pass.label, log.trim());
    }
    const program = gl.createProgram();
    gl.attachShader(program, this.vertexShader);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program);
      gl.deleteProgram(program);
      throw new PassCompileError(pass.label, log);
    }
    const u = {};
    for (const name of [
      'iResolution', 'iTime', 'iTimeDelta', 'iFrameRate', 'iFrame',
      'iChannelTime', 'iChannelResolution', 'iMouse', 'iDate', 'iSampleRate',
      'iChannel0', 'iChannel1', 'iChannel2', 'iChannel3',
    ]) {
      u[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms: u };
  }

  async _loadTexture(file, srcPath, vflip, mediaBase, blobs) {
    const gl = this.gl;
    if (this.textures.has(file)) return;

    const url = blobs.get(file) || (mediaBase.replace(/\/$/, '') + srcPath);

    try {
      const img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.crossOrigin = 'anonymous';
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('load failed'));
        im.src = url;
      });
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, vflip);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.textures.set(file, { tex, width: img.naturalWidth, height: img.naturalHeight });
    } catch {
      this.textures.set(file, this.checker);
      this.notes.push(`Could not fetch "${file}". Drop that image file onto the page to use the real one — a checker stands in for now.`);
    }
  }

  /**
   * @param {object} graph  output of parseShadertoy()
   * @param {Map<string,string>} blobs  filename -> object URL for locally supplied images
   */
  async load(graph, blobs = new Map(), mediaBase = SHADERTOY_MEDIA) {
    this.dispose(false);
    this.graph = graph;
    this.notes = [...this.capabilityNotes];

    for (const pass of graph.passes) {
      this.programs.set(pass.key, this._buildProgram(pass, graph.common));
    }

    const wanted = new Map();
    for (const pass of graph.passes) {
      for (const c of pass.channels) {
        if (c && c.kind === 'texture' && !wanted.has(c.file)) wanted.set(c.file, c);
      }
    }
    await Promise.all([...wanted.values()].map(c =>
      this._loadTexture(c.file, c.src, c.sampler.vflip, mediaBase, blobs)));

    // Which buffers get read through a mipmapped sampler?
    const mip = new Set();
    for (const pass of graph.passes) {
      for (const c of pass.channels) {
        if (c && c.kind === 'buffer' && c.sampler.filter === 'mipmap') mip.add(c.buffer);
      }
    }
    for (const letter of graph.bufferLetters) {
      this.buffers.set(letter, { read: null, write: null, needsMipmap: mip.has(letter) });
    }
    if (this.width && this.height) this.setSize(this.width, this.height);
  }

  _makeTarget(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, this.bufferInternal, w, h, 0, gl.RGBA, this.bufferType, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error('Could not allocate a render target at this size. Try a smaller output.');
    }
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fbo };
  }

  setSize(width, height) {
    const gl = this.gl;
    this.width = width;
    this.height = height;
    this.canvas.width = width;
    this.canvas.height = height;
    for (const [letter, b] of this.buffers) {
      for (const t of [b.read, b.write]) {
        if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
      }
      b.read = this._makeTarget(width, height);
      b.write = this._makeTarget(width, height);
    }
    this.frame = 0;
  }

  reset() {
    const gl = this.gl;
    for (const b of this.buffers.values()) {
      for (const t of [b.read, b.write]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.frame = 0;
  }

  _bindChannel(unit, channel, uniformLoc) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    let entry = this.blank;
    let sampler = null;

    if (channel) {
      sampler = channel.sampler;
      if (channel.kind === 'buffer') {
        const b = this.buffers.get(channel.buffer);
        if (b) entry = { tex: b.read.tex, width: this.width, height: this.height };
      } else if (channel.kind === 'texture') {
        entry = this.textures.get(channel.file) || this.checker;
      }
    }

    gl.bindTexture(gl.TEXTURE_2D, entry.tex);
    if (sampler) {
      const wrap = sampler.wrap === 'repeat' ? gl.REPEAT : gl.CLAMP_TO_EDGE;
      const mag = sampler.filter === 'nearest' ? gl.NEAREST : gl.LINEAR;
      const min = sampler.filter === 'nearest' ? gl.NEAREST
        : sampler.filter === 'mipmap' ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mag);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, min);
    }
    if (uniformLoc) gl.uniform1i(uniformLoc, unit);
    return entry;
  }

  /** Render one frame. `time` is absolute shader time in seconds. */
  renderFrame(time, frameIndex, dt) {
    const gl = this.gl;
    if (!this.graph) return;
    const now = new Date();
    const date = [
      now.getFullYear(), now.getMonth(), now.getDate(),
      now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds() + now.getMilliseconds() / 1000,
    ];

    gl.bindVertexArray(this.vao);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    for (const pass of this.graph.passes) {
      const p = this.programs.get(pass.key);
      if (!p) continue;
      const buf = pass.isImage ? null : this.buffers.get(pass.key);

      gl.bindFramebuffer(gl.FRAMEBUFFER, buf ? buf.write.fbo : null);
      gl.viewport(0, 0, this.width, this.height);
      gl.useProgram(p.program);

      const chRes = new Float32Array(12);
      for (let i = 0; i < 4; i++) {
        const e = this._bindChannel(i, pass.channels[i], p.uniforms[`iChannel${i}`]);
        chRes[i * 3] = e.width; chRes[i * 3 + 1] = e.height; chRes[i * 3 + 2] = 1;
      }

      const u = p.uniforms;
      if (u.iResolution) gl.uniform3f(u.iResolution, this.width, this.height, 1);
      if (u.iTime) gl.uniform1f(u.iTime, time);
      if (u.iTimeDelta) gl.uniform1f(u.iTimeDelta, dt);
      if (u.iFrameRate) gl.uniform1f(u.iFrameRate, 1 / dt);
      if (u.iFrame) gl.uniform1i(u.iFrame, frameIndex);
      if (u.iMouse) gl.uniform4f(u.iMouse, 0, 0, 0, 0);
      if (u.iDate) gl.uniform4f(u.iDate, date[0], date[1], date[2], date[3]);
      if (u.iSampleRate) gl.uniform1f(u.iSampleRate, 44100);
      if (u.iChannelTime) gl.uniform1fv(u.iChannelTime, new Float32Array([time, time, time, time]));
      if (u.iChannelResolution) gl.uniform3fv(u.iChannelResolution, chRes);

      gl.drawArrays(gl.TRIANGLES, 0, 3);

      if (buf) {
        if (buf.needsMipmap) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, buf.write.tex);
          gl.generateMipmap(gl.TEXTURE_2D);
        }
        const t = buf.read; buf.read = buf.write; buf.write = t;
      }
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.frame = frameIndex + 1;
  }

  dispose(full = true) {
    const gl = this.gl;
    for (const p of this.programs.values()) gl.deleteProgram(p.program);
    this.programs.clear();
    for (const b of this.buffers.values()) {
      for (const t of [b.read, b.write]) {
        if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }
      }
    }
    this.buffers.clear();
    if (full) {
      for (const t of this.textures.values()) {
        if (t !== this.checker) gl.deleteTexture(t.tex);
      }
      this.textures.clear();
    }
  }
}

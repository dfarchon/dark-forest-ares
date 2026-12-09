import { ProgramUtils } from './WebGL/ProgramUtils';

/** Screen pixels per low-resolution sample. */
const PIXEL_BLOCK = 3;

/** Texture unit kept clear of the glyph atlas and sprite atlases. */
const BLIT_TEXTURE_UNIT = 15;

const BLIT_VERT = `#version 300 es
out vec2 v_uv;
void main() {
  vec2 pos = vec2(-1.0, -1.0);
  if (gl_VertexID == 1) pos = vec2(3.0, -1.0);
  else if (gl_VertexID == 2) pos = vec2(-1.0, 3.0);
  v_uv = pos * 0.5 + 0.5;
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const BLIT_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
out vec4 outColor;
void main() {
  outColor = texture(u_tex, v_uv);
}
`;

/**
 * Draws the universe into a smaller framebuffer, then copies it back with
 * nearest-neighbor sampling so the map is made of visible pixel blocks.
 * Planet colors are left intact; only the sample grid changes.
 */
export class PixelPostProcess {
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private texLoc: WebGLUniformLocation;
  private fbo: WebGLFramebuffer | null = null;
  private colorTex: WebGLTexture | null = null;
  private depthRb: WebGLRenderbuffer | null = null;
  private width = 0;
  private height = 0;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const program = ProgramUtils.programFromSources(gl, BLIT_VERT, BLIT_FRAG);
    if (!program) throw new Error('pixel blit program failed to compile');
    this.program = program;

    const texLoc = gl.getUniformLocation(program, 'u_tex');
    if (!texLoc) throw new Error('pixel blit uniform u_tex missing');
    this.texLoc = texLoc;

    const vao = gl.createVertexArray();
    if (!vao) throw new Error('pixel blit vertex array failed');
    this.vao = vao;
  }

  /**
   * Bind the low-resolution target. Returns false when the canvas has no size
   * or the framebuffer cannot be created, in which case drawing stays on screen.
   */
  begin(canvasWidth: number, canvasHeight: number): boolean {
    if (!(canvasWidth > 0) || !(canvasHeight > 0)) return false;

    const width = Math.max(1, Math.floor(canvasWidth / PIXEL_BLOCK));
    const height = Math.max(1, Math.floor(canvasHeight / PIXEL_BLOCK));
    if (width !== this.width || height !== this.height) {
      if (!this.allocate(width, height)) return false;
    }

    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.width, this.height);
    return true;
  }

  /** Copy the low-resolution image back onto the canvas. */
  end(canvasWidth: number, canvasHeight: number): void {
    const { gl } = this;
    const stencil = gl.isEnabled(gl.STENCIL_TEST);
    const depth = gl.isEnabled(gl.DEPTH_TEST);
    const blend = gl.isEnabled(gl.BLEND);
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    const colorMask = gl.getParameter(gl.COLOR_WRITEMASK) as [
      boolean,
      boolean,
      boolean,
      boolean
    ];

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvasWidth, canvasHeight);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);

    gl.useProgram(this.program);
    const previousActive = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    gl.activeTexture(gl.TEXTURE0 + BLIT_TEXTURE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.colorTex);
    gl.uniform1i(this.texLoc, BLIT_TEXTURE_UNIT);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.activeTexture(previousActive);

    gl.colorMask(colorMask[0], colorMask[1], colorMask[2], colorMask[3]);
    if (stencil) gl.enable(gl.STENCIL_TEST);
    if (depth) gl.enable(gl.DEPTH_TEST);
    if (scissor) gl.enable(gl.SCISSOR_TEST);
    if (blend) gl.enable(gl.BLEND);
  }

  private allocate(width: number, height: number): boolean {
    const { gl } = this;
    if (!this.colorTex) this.colorTex = gl.createTexture();
    if (!this.depthRb) this.depthRb = gl.createRenderbuffer();
    if (!this.fbo) this.fbo = gl.createFramebuffer();
    if (!this.colorTex || !this.depthRb || !this.fbo) return false;

    gl.bindTexture(gl.TEXTURE_2D, this.colorTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindRenderbuffer(gl.RENDERBUFFER, this.depthRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, width, height);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.colorTex, 0);
    gl.framebufferRenderbuffer(
      gl.FRAMEBUFFER,
      gl.DEPTH_STENCIL_ATTACHMENT,
      gl.RENDERBUFFER,
      this.depthRb
    );

    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) {
      console.error('pixel framebuffer incomplete');
      return false;
    }

    this.width = width;
    this.height = height;
    return true;
  }
}

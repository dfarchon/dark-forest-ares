import { SpaceType } from '@dfares/types';
import type { Renderer } from './Renderer';
import { GameGLManager } from './WebGL/GameGLManager';
import { ProgramUtils } from './WebGL/ProgramUtils';

/**
 * Screen-space Conway field drawn with real monospace glyphs.
 * Cell size is in canvas pixels, so zooming the map does not resize or
 * reshuffle the characters. Each cell takes its alphabet and tint from the
 * space type underneath.
 *
 * The glyph sets follow the age ramps on https://onchainreality.xyz/blog :
 * young marks, older marks, and a fading corpse set.
 */

const FONT_PX = 14;
const CELL_W = FONT_PX * 0.62;
const CELL_H = FONT_PX * 1.05;
const STEP_MS = 300;
/** Screen cells with no explored chunk. Not a space type. */
const UNMAPPED = 255;

type Ramp = {
  empty: string;
  young: string;
  mid: string;
  old: string;
  oldest: string;
  dying: string;
  ink: [number, number, number];
  wash: [number, number, number];
  washAlpha: number;
  /** Unexplored cells ignore Conway and repeat `empty`. */
  still?: boolean;
};

const STILL_RAMP: Ramp = {
  empty: '.',
  young: '.',
  mid: '.',
  old: '.',
  oldest: '.',
  dying: '.',
  ink: [230, 230, 234],
  wash: [230, 230, 234],
  washAlpha: 0.22,
  still: true,
};

const RAMPS: Record<number, Ramp> = {
  [SpaceType.NEBULA]: {
    empty: '.',
    young: '*',
    mid: '*',
    old: '*',
    oldest: '*',
    dying: '.',
    ink: [255, 170, 220],
    wash: [255, 170, 220],
    washAlpha: 0.16,
  },
  [SpaceType.SPACE]: {
    empty: '0',
    young: '1',
    mid: '1',
    old: '1',
    oldest: '1',
    dying: '0',
    ink: [120, 255, 235],
    wash: [120, 255, 235],
    washAlpha: 0.16,
  },
  [SpaceType.DEEP_SPACE]: {
    empty: '.',
    young: ':',
    mid: ':',
    old: '.',
    oldest: ':',
    dying: '.',
    ink: [220, 220, 245],
    wash: [220, 220, 245],
    washAlpha: 0.16,
  },
  [SpaceType.DEAD_SPACE]: {
    empty: 'x',
    young: '#',
    mid: '#',
    old: 'x',
    oldest: '#',
    dying: 'x',
    ink: [190, 255, 80],
    wash: [190, 255, 80],
    washAlpha: 0.16,
  },
};

const SEEDS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [
    [0, 1],
    [1, 2],
    [2, 0],
    [2, 1],
    [2, 2],
  ],
  [
    [0, 0],
    [0, 1],
    [0, 2],
  ],
  [
    [1, 0],
    [2, 0],
    [0, 1],
    [3, 1],
    [1, 2],
    [2, 2],
  ],
  [
    [0, 1],
    [1, 0],
    [1, 2],
    [2, 1],
  ],
];

const BLIT_VERT = `#version 300 es
void main() {
  vec2 pos = vec2(-1.0, -1.0);
  if (gl_VertexID == 1) pos = vec2(3.0, -1.0);
  else if (gl_VertexID == 2) pos = vec2(-1.0, 3.0);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const BLIT_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_size;
out vec4 outColor;
void main() {
  outColor = texture(u_tex, gl_FragCoord.xy / u_size);
}
`;

function pick(chars: string, phase: number): string {
  if (!chars.length) return '';
  const i = Math.floor(phase) % chars.length;
  return chars[i < 0 ? i + chars.length : i];
}

export class LifeGlyphField {
  private readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly program: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly tex: WebGLTexture;
  private readonly texUnit: number;
  private readonly texLoc: WebGLUniformLocation;
  private readonly sizeLoc: WebGLUniformLocation;

  private cells = new Int16Array(0);
  private next = new Int16Array(0);
  private terrain = new Uint8Array(0);
  private pending = new Uint8Array(0);
  private terrainKey = '';
  private cols = 0;
  private rows = 0;
  private generation = 0;
  private lastStep = 0;
  private texW = 0;
  private texH = 0;
  private scaleSeen = Number.NaN;
  private scaleStableSince = 0;
  private heat = new Float32Array(0);
  private pointerX = -1e4;
  private pointerY = -1e4;
  private pointerInside = false;
  private stirredX = -1e4;
  private stirredY = -1e4;

  constructor(manager: GameGLManager) {
    const gl = manager.gl;
    this.gl = gl;
    this.canvas = document.createElement('canvas');
    const ctx = this.canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('life glyph canvas failed');
    this.ctx = ctx;

    const program = ProgramUtils.programFromSources(gl, BLIT_VERT, BLIT_FRAG);
    if (!program) throw new Error('life glyph blit failed to compile');
    this.program = program;
    const texLoc = gl.getUniformLocation(program, 'u_tex');
    const sizeLoc = gl.getUniformLocation(program, 'u_size');
    if (!texLoc || !sizeLoc) throw new Error('life glyph blit uniforms missing');
    this.texLoc = texLoc;
    this.sizeLoc = sizeLoc;

    const vao = gl.createVertexArray();
    const tex = gl.createTexture();
    if (!vao || !tex) throw new Error('life glyph resources failed');
    this.vao = vao;
    this.tex = tex;
    this.texUnit = manager.getTexIdx();

    gl.activeTexture(gl.TEXTURE0 + this.texUnit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.watchPointer(manager.renderer.canvas);
  }

  private watchPointer(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('mousemove', (event) => {
      const rect = canvas.getBoundingClientRect();
      this.pointerX = event.clientX - rect.left;
      this.pointerY = event.clientY - rect.top;
      this.pointerInside = true;
    });
    canvas.addEventListener('mouseleave', () => {
      this.pointerInside = false;
    });
  }

  /** Paint the field onto the current framebuffer, under whatever is drawn next. */
  present(renderer: Renderer, width: number, height: number): void {
    if (!(width > 0) || !(height > 0)) return;
    const now = performance.now();
    const resized = this.ensureGrid(width, height);
    let life = false;
    if (now - this.lastStep >= STEP_MS) {
      this.sowPointer();
      this.step();
      this.lastStep = now;
      life = true;
    }
    // Zoom keeps the previous mask until the scale settles, so the glyphs
    // do not churn mid-gesture. Panning updates on the frame the map moves.
    const moved = this.maskMoved(renderer, now);
    if (resized || moved) this.coverChunks(renderer);

    let dirty = false;
    if (life || resized) {
      if (resized || moved) this.terrain.set(this.pending);
      this.paintAll(width, height);
      dirty = true;
    } else if (moved) {
      dirty = this.paintChanges();
    }
    if (this.fadeGlow(!(life || resized))) dirty = true;
    this.blit(width, height, dirty);
  }

  private ensureGrid(width: number, height: number): boolean {
    const cols = Math.max(1, Math.ceil(width / CELL_W));
    const rows = Math.max(1, Math.ceil(height / CELL_H));
    if (cols === this.cols && rows === this.rows) return false;

    const prev = this.cells;
    const prevCols = this.cols;
    const prevRows = this.rows;
    this.cols = cols;
    this.rows = rows;
    this.cells = new Int16Array(cols * rows);
    this.next = new Int16Array(cols * rows);
    this.terrain = new Uint8Array(cols * rows);
    this.pending = new Uint8Array(cols * rows);
    this.terrain.fill(UNMAPPED);
    this.pending.fill(UNMAPPED);
    this.heat = new Float32Array(cols * rows);
    this.terrainKey = '';

    this.lastStep = performance.now();
    if (prevCols > 0) {
      const copyRows = Math.min(prevRows, rows);
      const copyCols = Math.min(prevCols, cols);
      for (let y = 0; y < copyRows; y++) {
        this.cells.set(prev.subarray(y * prevCols, y * prevCols + copyCols), y * cols);
      }
    } else {
      this.sprinkle(Math.floor((cols * rows) / 28));
    }
    return true;
  }

  private maskMoved(renderer: Renderer, now: number): boolean {
    const viewport = renderer.getViewport();
    if (viewport.scale !== this.scaleSeen) {
      this.scaleSeen = viewport.scale;
      this.scaleStableSince = now;
      return false;
    }
    if (now - this.scaleStableSince < 150) return false;
    const origin = viewport.canvasToWorldCoords({ x: 0, y: 0 });
    const key = `${viewport.scale}|${origin.x}|${origin.y}|${this.cols}|${this.rows}`;
    if (key === this.terrainKey) return false;
    this.terrainKey = key;
    return true;
  }

  private sprinkle(count: number): void {
    for (let i = 0; i < count; i++) {
      const seed = SEEDS[Math.floor(Math.random() * SEEDS.length)];
      this.stamp(seed, Math.floor(Math.random() * this.rows), Math.floor(Math.random() * this.cols));
    }
  }

  private stamp(cells: ReadonlyArray<readonly [number, number]>, row: number, col: number): void {
    const flipX = Math.random() > 0.5;
    const flipY = Math.random() > 0.5;
    for (const [y, x] of cells) {
      const rr = (row + (flipY ? -y : y) + this.rows) % this.rows;
      const cc = (col + (flipX ? -x : x) + this.cols) % this.cols;
      const i = rr * this.cols + cc;
      if (this.cells[i] <= 0) this.cells[i] = 1;
    }
  }

  private step(): void {
    const { cols, rows, cells, next } = this;
    const n = cols * rows;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        let neighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = (y + dy + rows) % rows;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            if (cells[yy * cols + ((x + dx + cols) % cols)] > 0) neighbors++;
          }
        }
        const i = y * cols + x;
        const age = cells[i];
        if (age > 0) next[i] = neighbors === 2 || neighbors === 3 ? (age < 50 ? age + 1 : 50) : -1;
        else if (neighbors === 3) next[i] = 1;
        else if (age < 0) next[i] = age - 1 < -15 ? 0 : age - 1;
        else next[i] = 0;
      }
    }
    this.cells = next;
    this.next = cells;
    this.generation++;

    if (this.generation % 30 === 0) {
      let alive = 0;
      for (let i = 0; i < n; i++) if (this.cells[i] > 0) alive++;
      if (alive / n < 0.025) this.sprinkle(4);
    }
  }

  private coverChunks(renderer: Renderer): void {
    this.pending.fill(UNMAPPED);

    const viewport = renderer.getViewport();
    const { chunks } = renderer.context.getLocationsAndChunks();
    for (const chunk of chunks) {
      if (!viewport.intersectsViewport(chunk)) continue;
      const { bottomLeft, sideLength } = chunk.chunkFootprint;
      const dist = Math.hypot(bottomLeft.x + sideLength / 2, bottomLeft.y + sideLength / 2);
      const space = renderer.context.spaceTypeFromPerlin(chunk.perlin, dist) as number;

      const bl = viewport.worldToCanvasCoords(bottomLeft);
      const tr = viewport.worldToCanvasCoords({
        x: bottomLeft.x + sideLength,
        y: bottomLeft.y + sideLength,
      });
      const col0 = Math.max(0, Math.floor(Math.min(bl.x, tr.x) / CELL_W));
      const col1 = Math.min(this.cols - 1, Math.floor((Math.max(bl.x, tr.x) - 1) / CELL_W));
      const row0 = Math.max(0, Math.floor(Math.min(bl.y, tr.y) / CELL_H));
      const row1 = Math.min(this.rows - 1, Math.floor((Math.max(bl.y, tr.y) - 1) / CELL_H));
      for (let y = row0; y <= row1; y++) {
        this.pending.fill(space, y * this.cols + col0, y * this.cols + col1 + 1);
      }
    }
  }

  private paintChanges(): boolean {
    const { ctx, terrain, pending, cols } = this;
    ctx.font = `${FONT_PX}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.textBaseline = 'top';
    let changed = false;
    for (let i = 0; i < terrain.length; i++) {
      if (terrain[i] === pending[i]) continue;
      changed = true;
      terrain[i] = pending[i];
      const x = i % cols;
      const y = (i / cols) | 0;
      ctx.clearRect(x * CELL_W, y * CELL_H, CELL_W + 1, CELL_H + 1);
      this.drawCell(x, y, pending[i]);
    }
    return changed;
  }

  private paintAll(width: number, height: number): void {
    const { ctx, cols, rows } = this;
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    ctx.font = `${FONT_PX}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
    ctx.textBaseline = 'top';

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        this.drawCell(x, y, this.terrain[y * cols + x]);
      }
    }
  }

  /** Same gesture as the blog: after the pointer travels, drop a small pattern. */
  private sowPointer(): void {
    if (!this.pointerInside || this.cols === 0) return;
    const dx = this.pointerX - this.stirredX;
    const dy = this.pointerY - this.stirredY;
    if (dx * dx + dy * dy < 625) return;
    this.stirredX = this.pointerX;
    this.stirredY = this.pointerY;

    const col = Math.round(this.pointerX / CELL_W);
    const row = Math.round(this.pointerY / CELL_H);
    const seed = SEEDS[Math.floor(Math.random() * SEEDS.length)];
    const flipX = Math.random() > 0.5;
    const flipY = Math.random() > 0.5;
    for (const [y, x] of seed) {
      const rr = row + (flipY ? -y : y);
      const cc = col + (flipX ? -x : x);
      if (rr < 0 || cc < 0 || rr >= this.rows || cc >= this.cols) continue;
      const index = rr * this.cols + cc;
      if (this.terrain[index] === UNMAPPED || this.cells[index] > 0) continue;
      this.cells[index] = 1;
    }
    for (let y = row - 8; y <= row + 8; y++) {
      for (let x = col - 8; x <= col + 8; x++) {
        if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) continue;
        const dist = (x - col) * (x - col) + (y - row) * (y - row);
        if (dist >= 64) continue;
        const index = y * this.cols + x;
        if (this.terrain[index] === UNMAPPED) continue;
        const glow = 1 - dist / 64;
        this.heat[index] = Math.min(1, Math.max(this.heat[index], glow * glow));
      }
    }
  }

  private fadeGlow(redraw: boolean): boolean {
    let changed = false;
    for (let i = 0; i < this.heat.length; i++) {
      const heat = this.heat[i];
      if (heat <= 0) continue;
      const next = heat * 0.93;
      this.heat[i] = next < 0.02 ? 0 : next;
      if (redraw) {
        const x = i % this.cols;
        const y = (i / this.cols) | 0;
        this.ctx.font = `${FONT_PX}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        this.ctx.textBaseline = 'top';
        this.ctx.clearRect(x * CELL_W, y * CELL_H, CELL_W + 1, CELL_H + 1);
        this.drawCell(x, y, this.terrain[i]);
      }
      changed = true;
    }
    return changed && redraw;
  }

  private drawCell(x: number, y: number, space: number): void {
    const ramp = space === UNMAPPED ? STILL_RAMP : RAMPS[space] ?? STILL_RAMP;
    const drawn = ramp.still
      ? this.stillGlyph(ramp)
      : this.style(
          this.cells[y * this.cols + x],
          ramp,
          this.generation + y * 0.37 + x * 0.23,
          this.heat[y * this.cols + x] || 0
        );
    if (!drawn) return;
    this.ctx.fillStyle = drawn.color;
    this.ctx.fillText(drawn.glyph, x * CELL_W, y * CELL_H);
  }

  private stillGlyph(ramp: Ramp): { glyph: string; color: string } | null {
    const glyph = ramp.empty[0];
    if (!glyph || glyph === ' ') return null;
    const [r, g, b] = ramp.ink;
    return { glyph, color: `rgba(${r},${g},${b},${ramp.washAlpha})` };
  }

  private style(
    age: number,
    ramp: Ramp,
    phase: number,
    heat: number
  ): { glyph: string; color: string } | null {
    let chars: string;
    let alpha: number;
    let rgb: [number, number, number];
    if (age > 0) {
      if (age <= 3) {
        chars = ramp.young;
        alpha = 0.34;
      } else if (age <= 12) {
        chars = ramp.mid;
        alpha = 0.3;
      } else if (age <= 35) {
        chars = ramp.old;
        alpha = 0.26;
      } else {
        chars = ramp.oldest;
        alpha = 0.24;
      }
      rgb = ramp.ink;
    } else if (age < 0) {
      const fade = -age / 15;
      chars = ramp.dying;
      alpha = Math.max(0, 0.2 * (1 - fade));
      rgb = ramp.wash;
    } else {
      chars = ramp.empty;
      alpha = ramp.washAlpha;
      rgb = ramp.wash;
    }
    const glyph = pick(chars, phase);
    if (!glyph || glyph === ' ') return null;
    if (heat > 0.02) alpha = Math.min(0.48, alpha + heat * 0.12);
    if (alpha < 0.02) return null;
    return { glyph, color: `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha.toFixed(3)})` };
  }

  private blit(width: number, height: number, upload: boolean): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + this.texUnit);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    if (upload) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      if (this.canvas.width !== this.texW || this.canvas.height !== this.texH) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.canvas);
        this.texW = this.canvas.width;
        this.texH = this.canvas.height;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.canvas);
      }
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    }

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.uniform1i(this.texLoc, this.texUnit);
    gl.uniform2f(this.sizeLoc, width, height);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }
}

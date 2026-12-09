import React, { useEffect, useRef, useState } from 'react';
import styled from 'styled-components';

type Terrain = {
  id: string;
  name: string;
  mode: 'life' | 'still';
  bg: string;
  empty: string;
  young: string;
  mid: string;
  old: string;
  oldest: string;
  dying: string;
  ink: [number, number, number];
  wash: [number, number, number];
  tint: [number, number, number];
  gain: number;
  washAlpha: number;
};

type View = {
  terrain: Terrain;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  cols: number;
  rows: number;
  cells: Int16Array;
  next: Int16Array;
  generation: number;
  lastStep: number;
  cellW: number;
  cellH: number;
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

function terrains(): Terrain[] {
  return [
    {
      id: 'nebula',
      name: 'Nebula',
      mode: 'life',
      bg: '#001452',
      empty: '.',
      young: '*',
      mid: '*',
      old: '*',
      oldest: '*',
      dying: '.',
      ink: [255, 170, 220],
      wash: [255, 170, 220],
      tint: [1, 1, 1],
      gain: 1,
      washAlpha: 0.16,
    },
    {
      id: 'space',
      name: 'Space',
      mode: 'life',
      bg: '#00052b',
      empty: '0',
      young: '1',
      mid: '1',
      old: '1',
      oldest: '1',
      dying: '0',
      ink: [120, 255, 235],
      wash: [120, 255, 235],
      tint: [1, 1, 1],
      gain: 1,
      washAlpha: 0.16,
    },
    {
      id: 'deep',
      name: 'Deep Space',
      mode: 'life',
      bg: '#020006',
      empty: '.',
      young: ':',
      mid: ':',
      old: '.',
      oldest: ':',
      dying: '.',
      ink: [220, 220, 245],
      wash: [220, 220, 245],
      tint: [1, 1, 1],
      gain: 1,
      washAlpha: 0.16,
    },
    {
      id: 'dead',
      name: 'Dead Space',
      mode: 'life',
      bg: '#002400',
      empty: 'x',
      young: '#',
      mid: '#',
      old: 'x',
      oldest: '#',
      dying: 'x',
      ink: [190, 255, 80],
      wash: [190, 255, 80],
      tint: [1, 1, 1],
      gain: 1,
      washAlpha: 0.16,
    },
    {
      id: 'none',
      name: 'Unexplored',
      mode: 'still',
      bg: '#4d4d59',
      empty: '.',
      young: '',
      mid: '',
      old: '',
      oldest: '',
      dying: '',
      ink: [230, 230, 234],
      wash: [230, 230, 234],
      tint: [1, 1, 1],
      gain: 0.22,
      washAlpha: 0.22,
    },
  ];
}

function pick(chars: string, phase: number): string {
  if (!chars) return '';
  const index = Math.floor(phase) % chars.length;
  return chars[index < 0 ? index + chars.length : index];
}

function tinted(rgb: number[], tint: number[], alpha: number): string {
  return `rgba(${Math.round(rgb[0] * tint[0])},${Math.round(rgb[1] * tint[1])},${Math.round(
    rgb[2] * tint[2]
  )},${alpha})`;
}

function stamp(state: View, cells: ReadonlyArray<readonly [number, number]>): void {
  const row = Math.floor(Math.random() * state.rows);
  const col = Math.floor(Math.random() * state.cols);
  const flipX = Math.random() > 0.5;
  const flipY = Math.random() > 0.5;
  for (const [y, x] of cells) {
    const rr = (row + (flipY ? -y : y) + state.rows) % state.rows;
    const cc = (col + (flipX ? -x : x) + state.cols) % state.cols;
    const index = rr * state.cols + cc;
    if (state.cells[index] <= 0) state.cells[index] = 1;
  }
}

function seed(state: View): void {
  const count = Math.floor((state.cols * state.rows) / 28);
  for (let i = 0; i < count; i++) stamp(state, SEEDS[i % SEEDS.length]);
}

function resize(state: View, font: number): void {
  const rect = state.canvas.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));
  const dpr = window.devicePixelRatio || 1;
  state.canvas.width = Math.floor(width * dpr);
  state.canvas.height = Math.floor(height * dpr);
  const cellW = font * 0.62;
  const cellH = font * 1.05;
  const cols = Math.max(1, Math.ceil(width / cellW));
  const rows = Math.max(1, Math.ceil(height / cellH));
  state.cellW = cellW;
  state.cellH = cellH;
  if (cols === state.cols && rows === state.rows) return;
  state.cols = cols;
  state.rows = rows;
  state.cells = new Int16Array(cols * rows);
  state.next = new Int16Array(cols * rows);
  if (state.terrain.mode !== 'still') seed(state);
}

function step(state: View): void {
  const { cols, rows, cells, next } = state;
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
      const index = y * cols + x;
      const age = cells[index];
      if (age > 0) next[index] = neighbors === 2 || neighbors === 3 ? Math.min(age + 1, 50) : -1;
      else if (neighbors === 3) next[index] = 1;
      else if (age < 0) next[index] = age - 1 < -15 ? 0 : age - 1;
      else next[index] = 0;
    }
  }
  state.cells = next;
  state.next = cells;
  state.generation++;
  let alive = 0;
  for (let i = 0; i < state.cells.length; i++) if (state.cells[i] > 0) alive++;
  if (state.generation % 30 === 0 && alive / state.cells.length < 0.025) {
    for (let i = 0; i < 4; i++) stamp(state, SEEDS[Math.floor(Math.random() * SEEDS.length)]);
  }
}

function glyphOf(
  terrain: Terrain,
  age: number,
  phase: number
): { glyph: string; color: string } | null {
  let chars: string;
  let alpha: number;
  let rgb: number[];
  if (age > 0) {
    if (age <= 3) {
      chars = terrain.young;
      alpha = 0.34;
    } else if (age <= 12) {
      chars = terrain.mid;
      alpha = 0.3;
    } else if (age <= 35) {
      chars = terrain.old;
      alpha = 0.26;
    } else {
      chars = terrain.oldest;
      alpha = 0.24;
    }
    rgb = terrain.ink;
  } else if (age < 0) {
    const fade = -age / 15;
    chars = terrain.dying;
    alpha = Math.max(0, 0.2 * (1 - fade));
    rgb = terrain.wash;
  } else {
    chars = terrain.empty;
    alpha = terrain.washAlpha;
    rgb = terrain.wash;
  }
  const glyph = pick(chars, phase);
  if (!glyph || glyph === ' ') return null;
  alpha *= terrain.gain;
  if (alpha < 0.02) return null;
  return { glyph, color: tinted(rgb, terrain.tint, alpha) };
}

function prepare(state: View, font: number): void {
  const { ctx, canvas, terrain } = state;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = terrain.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.font = `${font}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
  ctx.textBaseline = 'top';
}

function draw(state: View, font: number): void {
  if (state.terrain.mode === 'still') {
    prepare(state, font);
    const glyph = (state.terrain.empty || '.')[0];
    state.ctx.fillStyle = tinted(state.terrain.ink, state.terrain.tint, state.terrain.gain);
    for (let y = 0; y < state.rows; y++) {
      for (let x = 0; x < state.cols; x++) {
        state.ctx.fillText(glyph, x * state.cellW, y * state.cellH);
      }
    }
    return;
  }
  prepare(state, font);
  for (let y = 0; y < state.rows; y++) {
    for (let x = 0; x < state.cols; x++) {
      const drawn = glyphOf(
        state.terrain,
        state.cells[y * state.cols + x],
        state.generation + y * 0.37 + x * 0.23
      );
      if (!drawn) continue;
      state.ctx.fillStyle = drawn.color;
      state.ctx.fillText(drawn.glyph, x * state.cellW, y * state.cellH);
    }
  }
}

export function GlyphPreviewPage() {
  const list = useRef(terrains()).current;
  const views = useRef<View[]>([]);
  const fontRef = useRef(14);
  const stepRef = useRef(200);
  const canvasRefs = useRef<Record<string, HTMLCanvasElement | null>>({});
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const ready = list.flatMap((terrain) => {
      const canvas = canvasRefs.current[terrain.id];
      if (!canvas) return [];
      const ctx = canvas.getContext('2d');
      if (!ctx) return [];
      const view: View = {
        terrain,
        canvas,
        ctx,
        cols: 0,
        rows: 0,
        cells: new Int16Array(0),
        next: new Int16Array(0),
        generation: 0,
        lastStep: performance.now(),
        cellW: 1,
        cellH: 1,
      };
      resize(view, fontRef.current);
      return [view];
    });
    views.current = ready;

    let frameId = 0;
    const frame = (now: number) => {
      for (const view of views.current) {
        if (view.terrain.mode !== 'still' && now - view.lastStep >= stepRef.current) {
          step(view);
          view.lastStep = now;
        }
        draw(view, fontRef.current);
      }
      frameId = requestAnimationFrame(frame);
    };
    frameId = requestAnimationFrame(frame);
    const onResize = () => {
      for (const view of views.current) resize(view, fontRef.current);
    };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(frameId);
      window.removeEventListener('resize', onResize);
    };
  }, [list]);

  const setField = (terrain: Terrain, key: string, value: string) => {
    if (key === 'gain') terrain.gain = Number(value);
    else if (key === 'tr') terrain.tint[0] = Number(value);
    else if (key === 'tg') terrain.tint[1] = Number(value);
    else if (key === 'tb') terrain.tint[2] = Number(value);
    else if (key === 'empty') terrain.empty = value;
    else if (key === 'young') terrain.young = value;
    else if (key === 'mid') terrain.mid = value;
    else if (key === 'old') terrain.old = value;
    else if (key === 'oldest') terrain.oldest = value;
    else if (key === 'dying') terrain.dying = value;
  };

  const copy = async () => {
    const text = JSON.stringify(list, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 900);
    } catch (error) {
      window.prompt('Copy settings', text);
    }
  };

  return (
    <Page>
      <header>
        <div>
          <h1>Glyphs on five terrains</h1>
          <p>
            Same Conway rules on every mapped terrain. Terrains differ by glyph. Unexplored is a
            still field of one basic glyph.
          </p>
        </div>
        <div className='globals'>
          <label>
            Size
            <input
              type='number'
              min={8}
              max={28}
              defaultValue={14}
              onChange={(event) => {
                fontRef.current = Number(event.target.value) || 14;
                for (const view of views.current) resize(view, fontRef.current);
              }}
            />
          </label>
          <label>
            Step ms
            <input
              type='number'
              min={40}
              max={1000}
              step={20}
              defaultValue={300}
              onChange={(event) => {
                stepRef.current = Number(event.target.value) || 200;
              }}
            />
          </label>
          <button type='button' onClick={copy}>
            {copied ? 'Copied' : 'Copy settings'}
          </button>
        </div>
      </header>
      <main>
        {list.map((terrain) => (
          <section key={terrain.id}>
            <h2>{terrain.name}</h2>
            <canvas
              ref={(node) => {
                canvasRefs.current[terrain.id] = node;
              }}
            />
            <div className='fields'>
              {terrain.mode === 'still' ? (
                <label>
                  Glyph
                  <input
                    defaultValue={terrain.empty}
                    onChange={(event) => setField(terrain, 'empty', event.target.value)}
                  />
                </label>
              ) : (
                <>
                  {(
                    [
                      ['empty', 'Empty'],
                      ['young', 'Young'],
                      ['mid', 'Mid'],
                      ['old', 'Old'],
                      ['oldest', 'Oldest'],
                      ['dying', 'Dying'],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key}>
                      {label}
                      <input
                        defaultValue={terrain[key]}
                        onChange={(event) => setField(terrain, key, event.target.value)}
                      />
                    </label>
                  ))}
                </>
              )}
            </div>
            <div className='row'>
              <label>
                Gain
                <input
                  type='number'
                  min={0.2}
                  max={3}
                  step={0.05}
                  defaultValue={terrain.gain}
                  onChange={(event) => setField(terrain, 'gain', event.target.value)}
                />
              </label>
              <label>
                R
                <input
                  type='number'
                  min={0}
                  max={2}
                  step={0.01}
                  defaultValue={terrain.tint[0]}
                  onChange={(event) => setField(terrain, 'tr', event.target.value)}
                />
              </label>
              <label>
                G
                <input
                  type='number'
                  min={0}
                  max={2}
                  step={0.01}
                  defaultValue={terrain.tint[1]}
                  onChange={(event) => setField(terrain, 'tg', event.target.value)}
                />
              </label>
              <label>
                B
                <input
                  type='number'
                  min={0}
                  max={2}
                  step={0.01}
                  defaultValue={terrain.tint[2]}
                  onChange={(event) => setField(terrain, 'tb', event.target.value)}
                />
              </label>
            </div>
          </section>
        ))}
      </main>
    </Page>
  );
}

const Page = styled.div`
  min-height: 100vh;
  background: #12141a;
  color: #e7e4dc;
  font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;

  header {
    display: flex;
    gap: 16px;
    align-items: end;
    flex-wrap: wrap;
    padding: 16px 18px 8px;
  }

  h1 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }

  p {
    margin: 0;
    color: #9a958c;
    max-width: 52em;
  }

  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }

  .globals {
    display: flex;
    gap: 14px;
    align-items: end;
    margin-left: auto;
  }

  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    color: #9a958c;
    font-size: 11px;
  }

  input,
  button {
    font: inherit;
    color: #e7e4dc;
    background: #1c2028;
    border: 1px solid #2c3038;
    border-radius: 4px;
    padding: 4px 6px;
  }

  button {
    cursor: pointer;
  }

  main {
    display: grid;
    grid-template-columns: repeat(5, minmax(220px, 1fr));
    gap: 12px;
    padding: 12px 18px 24px;
  }

  section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  canvas {
    width: 100%;
    height: 420px;
    border-radius: 6px;
    display: block;
  }

  .fields {
    display: grid;
    grid-template-columns: 52px 1fr;
    gap: 4px 8px;
    align-items: center;
  }

  .fields label {
    display: contents;
  }

  .row {
    display: flex;
    gap: 8px;
  }

  .row label {
    flex: 1;
  }

  @media (max-width: 1200px) {
    main {
      grid-template-columns: repeat(2, minmax(240px, 1fr));
    }
  }
`;

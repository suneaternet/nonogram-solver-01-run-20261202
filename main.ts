// Nonogram solver for make.fun's nonogram-solver-01-run-20261202.
//
// Approach, written from scratch:
//  1. Exact line solving by dynamic programming. For one line (row or column) with
//     known cells and a clue, a forward and a backward DP table decide, for every
//     cell, whether it can be filled or empty in some valid completion. A cell that
//     can only be one of them is forced. This is exact (no placement enumeration,
//     so lines of 70 cells with many blocks stay cheap) and runs in O(n * k) per
//     line, n the line length and k the number of blocks.
//  2. Propagation to a fixed point over all rows and columns with a work queue:
//     only lines touching a newly forced cell are re-solved.
//  3. Depth-first search when propagation stalls: branch on one unknown cell of
//     the most constrained line (fewest unknowns), filled first, then empty, with
//     propagation after every guess. The search budget is counted in branch nodes,
//     never in wall-clock time, so two executions of this program on the same set
//     always write the same bytes (the grader runs every entry twice).
//  4. Any puzzle left unsolved when its budget runs out is still answered with a
//     grid in the stated format (unknown cells written '.'), so the entry stays
//     fully answered even if that instance scores 0.
//
// Runtime: Node 22 runs this file as it is (erasable TypeScript only: plain
// JavaScript plus type annotations). No network, no files outside /input, /output
// and /bot, no environment reads except the input/output directories the harness
// sets (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR, defaulting to /input, /output).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Node budget per puzzle, by its larger side. Small puzzles solve in a
// handful of nodes; the 40-50 tier sometimes needs a few dozen (i006 took
// 28) and sometimes far more than any budget could buy (i005 burned 20,000
// nodes without finishing); the 60-70 tier is out of reach of this search
// entirely (500 nodes resolve ~600 of ~4,000 cells). So the caps spend the
// work where it can still win a puzzle, and keep the whole set far inside
// the 60-second wall even on a slower grader machine. Counted, never timed:
// the same input always takes the same path, so both grader executions
// agree byte for byte.
function nodeCapFor(puzzle: Puzzle): number {
  const side = Math.max(puzzle.width, puzzle.height);
  if (side <= 30) return 1000;
  if (side <= 50) return 1500;
  return 200;
}

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const parts = lines[0].trim().split(/\s+/);
  const width = Number(parts[0]);
  const height = Number(parts[1]);
  const clue = (line: string): number[] => {
    const t = line.trim();
    return t === '0' || t === '' ? [] : t.split(/\s+/).map(Number);
  };
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

// ---------------------------------------------------------------------------
// Exact line solver (dynamic programming).
// ---------------------------------------------------------------------------

// Scratch DP tables, grown on demand and reused across calls (single thread).
let tabF = new Uint8Array(0);
let tabG = new Uint8Array(0);
let tabCap = 0;
// Scratch difference array for the possible-filled marks, reused per call.
let tabDiff = new Int32Array(0);
// Scratch line buffers and queue markers for propagate, reused per call.
let lineBuf = new Int8Array(0);
let prevBuf = new Int8Array(0);
let inQueueScratch = new Uint8Array(0);

function ensureTables(n: number, k: number): void {
  const need = (n + 1) * (k + 1);
  if (need > tabCap) {
    tabCap = need * 2;
    tabF = new Uint8Array(tabCap);
    tabG = new Uint8Array(tabCap);
  }
}

// Solve one line exactly. `cells` holds UNKNOWN / EMPTY / FILLED per position and
// is mutated in place with every forced value. Returns the number of newly forced
// cells, or -1 when no completion of the line exists (contradiction).
function solveLine(cells: Int8Array, clue: number[]): number {
  const n = cells.length;
  const k = clue.length;
  ensureTables(n, k);
  const w = k + 1;
  const F = tabF;
  const G = tabG;
  const canFill = (i: number): boolean => cells[i] !== EMPTY;
  const canEmpty = (i: number): boolean => cells[i] !== FILLED;

  // Forward table: F[i][j] = the first j blocks fit in cells [0, i), every cell
  // in [0, i) outside a block being empty-compatible.
  F[0] = 1;
  for (let j = 1; j <= k; j++) F[j] = 0;
  for (let i = 1; i <= n; i++) {
    F[i * w] = F[(i - 1) * w] && canEmpty(i - 1) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = 0;
      if (F[(i - 1) * w + j] && canEmpty(i - 1)) {
        v = 1;
      } else {
        const b = clue[j - 1];
        const s = i - b;
        if (s >= 0) {
          let ok = true;
          for (let p = s; p < i; p++) {
            if (!canFill(p)) { ok = false; break; }
          }
          if (ok && (s === 0 || canEmpty(s - 1))) {
            const prev = s === 0 ? (j - 1 === 0 ? 1 : 0) : F[(s - 1) * w + (j - 1)];
            if (prev) v = 1;
          }
        }
      }
      F[i * w + j] = v;
    }
  }
  if (!F[n * w + k]) return -1;

  // Backward table: G[i][j] = blocks j..k-1 fit in cells [i, n), every cell in
  // [i, n) outside a block being empty-compatible.
  G[n * w + k] = 1;
  for (let j = 0; j < k; j++) G[n * w + j] = 0;
  for (let i = n - 1; i >= 0; i--) {
    G[i * w + k] = G[(i + 1) * w + k] && canEmpty(i) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      let v = 0;
      if (G[(i + 1) * w + j] && canEmpty(i)) {
        v = 1;
      } else {
        const b = clue[j];
        const e = i + b;
        if (e <= n) {
          let ok = true;
          for (let p = i; p < e; p++) {
            if (!canFill(p)) { ok = false; break; }
          }
          if (ok) {
            if (e === n) {
              if (j + 1 === k) v = 1;
            } else if (canEmpty(e) && G[(e + 1) * w + (j + 1)]) {
              v = 1;
            }
          }
        }
      }
      G[i * w + j] = v;
    }
  }

  // Which cells can be filled: enumerate every valid placement of every block
  // (a placement is valid when the prefix before it, the block itself and the
  // suffix after it all check out) and mark its cells with a difference array.
  if (tabDiff.length < n + 1) tabDiff = new Int32Array((n + 1) * 2);
  const diff = tabDiff;
  diff.fill(0, 0, n + 1);
  for (let j = 0; j < k; j++) {
    const b = clue[j];
    for (let s = 0; s + b <= n; s++) {
      const pre = s === 0 ? (j === 0 ? 1 : 0)
        : (F[(s - 1) * w + j] && canEmpty(s - 1) ? 1 : 0);
      if (!pre) continue;
      let ok = true;
      for (let p = s; p < s + b; p++) {
        if (!canFill(p)) { ok = false; break; }
      }
      if (!ok) continue;
      const e = s + b;
      const suf = e === n ? (j + 1 === k ? 1 : 0)
        : (canEmpty(e) && G[(e + 1) * w + (j + 1)] ? 1 : 0);
      if (!suf) continue;
      diff[s]++;
      diff[e]--;
    }
  }

  let forced = 0;
  let cover = 0;
  for (let p = 0; p < n; p++) {
    cover += diff[p];
    if (cells[p] !== UNKNOWN) continue;
    const canBeFilled = cover > 0;
    let canBeEmpty = false;
    if (canEmpty(p)) {
      for (let j = 0; j <= k; j++) {
        if (F[p * w + j] && G[(p + 1) * w + j]) { canBeEmpty = true; break; }
      }
    }
    if (canBeFilled && !canBeEmpty) {
      cells[p] = FILLED;
      forced++;
    } else if (canBeEmpty && !canBeFilled) {
      cells[p] = EMPTY;
      forced++;
    } else if (!canBeFilled && !canBeEmpty) {
      return -1;
    }
  }
  return forced;
}

// ---------------------------------------------------------------------------
// Whole-puzzle solver: propagation + depth-first search.
// ---------------------------------------------------------------------------

interface State {
  grid: Int8Array; // row-major, height * width
  rowUnknown: Int16Array; // unknown cells per row
  colUnknown: Int16Array; // unknown cells per column
  totalUnknown: number;
}

function newState(puzzle: Puzzle): State {
  const { width, height } = puzzle;
  return {
    grid: new Int8Array(width * height).fill(UNKNOWN),
    rowUnknown: new Int16Array(height).fill(width),
    colUnknown: new Int16Array(width).fill(height),
    totalUnknown: width * height,
  };
}

function copyState(s: State): State {
  return {
    grid: s.grid.slice(),
    rowUnknown: s.rowUnknown.slice(),
    colUnknown: s.colUnknown.slice(),
    totalUnknown: s.totalUnknown,
  };
}

// Line ids: 0..height-1 are rows, height..height+width-1 are columns.
function propagate(
  st: State,
  puzzle: Puzzle,
  queue: number[],
): boolean {
  const { width: W, height: H } = puzzle;
  // Scratch line buffers, reused across calls (single thread).
  if (lineBuf.length < Math.max(W, H)) {
    lineBuf = new Int8Array(Math.max(W, H) * 2);
    prevBuf = new Int8Array(Math.max(W, H) * 2);
  }
  if (inQueueScratch.length < H + W) inQueueScratch = new Uint8Array((H + W) * 2);
  const inQueue = inQueueScratch;
  inQueue.fill(0, 0, H + W);
  for (const id of queue) inQueue[id] = 1;
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    inQueue[id] = 0;
    if (id < H) {
      // Row id.
      const y = id;
      const base = y * W;
      for (let x = 0; x < W; x++) {
        lineBuf[x] = st.grid[base + x];
        prevBuf[x] = lineBuf[x];
      }
      const forced = solveLine(lineBuf.subarray(0, W), puzzle.rows[y]);
      if (forced < 0) return false;
      if (forced === 0) continue;
      for (let x = 0; x < W; x++) {
        if (lineBuf[x] !== prevBuf[x] && prevBuf[x] === UNKNOWN) {
          st.grid[base + x] = lineBuf[x];
          st.rowUnknown[y]--;
          st.colUnknown[x]--;
          st.totalUnknown--;
          const colId = H + x;
          if (!inQueue[colId]) {
            inQueue[colId] = 1;
            queue.push(colId);
          }
        }
      }
    } else {
      // Column id - H.
      const x = id - H;
      for (let y = 0; y < H; y++) {
        lineBuf[y] = st.grid[y * W + x];
        prevBuf[y] = lineBuf[y];
      }
      const forced = solveLine(lineBuf.subarray(0, H), puzzle.cols[x]);
      if (forced < 0) return false;
      if (forced === 0) continue;
      for (let y = 0; y < H; y++) {
        if (lineBuf[y] !== prevBuf[y] && prevBuf[y] === UNKNOWN) {
          st.grid[y * W + x] = lineBuf[y];
          st.rowUnknown[y]--;
          st.colUnknown[x]--;
          st.totalUnknown--;
          if (!inQueue[y]) {
            inQueue[y] = 1;
            queue.push(y);
          }
        }
      }
    }
  }
  return true;
}

// Count the completions of one line, capped at cap + 1 (a return above cap
// just means "more than cap"). Counting DP mirroring solveLine's forward
// table: Fc[i][j] is the number of ways the first j blocks fit in cells
// [0, i) with every non-block cell empty-compatible.
function countLine(cells: Int8Array, clue: number[], cap: number): number {
  const n = cells.length;
  const k = clue.length;
  const w = k + 1;
  const Fc = new Float64Array((n + 1) * w);
  const canFill = (i: number): boolean => cells[i] !== EMPTY;
  const canEmpty = (i: number): boolean => cells[i] !== FILLED;
  Fc[0] = 1;
  for (let i = 1; i <= n; i++) {
    Fc[i * w] = Fc[(i - 1) * w] && canEmpty(i - 1) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      let v = 0;
      if (Fc[(i - 1) * w + j] && canEmpty(i - 1)) v = Fc[(i - 1) * w + j];
      const b = clue[j - 1];
      const s = i - b;
      if (s >= 0) {
        let ok = true;
        for (let p = s; p < i; p++) {
          if (!canFill(p)) { ok = false; break; }
        }
        if (ok && (s === 0 || canEmpty(s - 1))) {
          const prev = s === 0 ? (j - 1 === 0 ? 1 : 0) : Fc[(s - 1) * w + (j - 1)];
          v += prev;
        }
      }
      Fc[i * w + j] = v > cap ? cap + 1 : v;
    }
  }
  return Fc[n * w + k];
}

// Enumerate the completions of one line (full assignments of its cells
// consistent with the known cells and the clue), up to `limit` of them.
// Returns null when there are more than `limit` completions.
function enumerateLine(cells: Int8Array, clue: number[], limit: number): Int8Array[] | null {
  const n = cells.length;
  const k = clue.length;
  const out: Int8Array[] = [];
  const assign = new Int8Array(n);
  const sufSum: number[] = new Array(k + 1).fill(0);
  for (let j = k - 1; j >= 0; j--) sufSum[j] = sufSum[j + 1] + clue[j];
  const need = (j: number): number => sufSum[j] + (k - j - 1);
  const rec = (i: number, j: number): boolean => {
    if (out.length > limit) return false;
    if (j === k) {
      for (let p = i; p < n; p++) {
        if (cells[p] === FILLED) return true;
        assign[p] = EMPTY;
      }
      out.push(assign.slice());
      return out.length <= limit;
    }
    if (i >= n) return true;
    if (n - i < need(j)) return true;
    // Option 1: cell i empty.
    if (cells[i] !== FILLED) {
      assign[i] = EMPTY;
      if (!rec(i + 1, j)) return false;
    }
    // Option 2: place block j at i.
    const b = clue[j];
    if (i + b <= n) {
      let ok = true;
      for (let p = i; p < i + b; p++) {
        if (cells[p] === EMPTY) { ok = false; break; }
      }
      if (ok && (i + b === n ? j + 1 === k : cells[i + b] !== FILLED)) {
        for (let p = i; p < i + b; p++) assign[p] = FILLED;
        if (i + b < n) assign[i + b] = EMPTY; // separator cell
        if (!rec(i + b + 1, j + 1)) return false;
      }
    }
    return true;
  };
  rec(0, 0);
  return out.length > limit ? null : out;
}

function extractLine(st: State, puzzle: Puzzle, id: number): Int8Array {
  const { width: W, height: H } = puzzle;
  if (id < H) return st.grid.slice(id * W, id * W + W);
  const x = id - H;
  const out = new Int8Array(H);
  for (let y = 0; y < H; y++) out[y] = st.grid[y * W + x];
  return out;
}

// The line (row or column) with the fewest unknown cells left, or -1.
function bestLine(st: State, puzzle: Puzzle): number {
  const { width: W, height: H } = puzzle;
  let bestId = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    const u = st.rowUnknown[y];
    if (u > 0 && u < bestCount) {
      bestCount = u;
      bestId = y;
    }
  }
  for (let x = 0; x < W; x++) {
    const u = st.colUnknown[x];
    if (u > 0 && u < bestCount) {
      bestCount = u;
      bestId = H + x;
    }
  }
  return bestId;
}

// Pick the next branch cell: first unknown cell of the line (row or column)
// with the fewest unknown cells left. Deterministic: lowest line id wins ties.
function pickCell(st: State, puzzle: Puzzle): { r: number; c: number } | null {
  if (st.totalUnknown === 0) return null;
  const lineId = bestLine(st, puzzle);
  if (lineId < 0) return null;
  const { width: W, height: H } = puzzle;
  if (lineId < H) {
    for (let x = 0; x < W; x++) {
      if (st.grid[lineId * W + x] === UNKNOWN) return { r: lineId, c: x };
    }
  } else {
    const x = lineId - H;
    for (let y = 0; y < H; y++) {
      if (st.grid[y * W + x] === UNKNOWN) return { r: y, c: x };
    }
  }
  return null;
}

// Probe every unknown cell of one line: try both values on a copy with
// propagation; a value that contradicts forces the other value in the real
// state. Returns -1 on contradiction, 0 if nothing was forced, 1 if at least
// one cell was forced.
function probeLine(st: State, puzzle: Puzzle, lineId: number): number {
  const { width: W, height: H } = puzzle;
  const cells: { r: number; c: number }[] = [];
  if (lineId < H) {
    for (let x = 0; x < W; x++) {
      if (st.grid[lineId * W + x] === UNKNOWN) cells.push({ r: lineId, c: x });
    }
  } else {
    const x = lineId - H;
    for (let y = 0; y < H; y++) {
      if (st.grid[y * W + x] === UNKNOWN) cells.push({ r: y, c: x });
    }
  }
  let forcedAny = 0;
  for (const { r, c } of cells) {
    if (st.grid[r * W + c] !== UNKNOWN) continue;
    let copy = copyState(st);
    copy.grid[r * W + c] = FILLED;
    copy.rowUnknown[r]--;
    copy.colUnknown[c]--;
    copy.totalUnknown--;
    const okF = propagate(copy, puzzle, [r, H + c]);
    copy = copyState(st);
    copy.grid[r * W + c] = EMPTY;
    copy.rowUnknown[r]--;
    copy.colUnknown[c]--;
    copy.totalUnknown--;
    const okE = propagate(copy, puzzle, [r, H + c]);
    if (!okF && !okE) return -1;
    if (!okF) {
      st.grid[r * W + c] = EMPTY;
      st.rowUnknown[r]--;
      st.colUnknown[c]--;
      st.totalUnknown--;
      if (!propagate(st, puzzle, [r, H + c])) return -1;
      forcedAny = 1;
    } else if (!okE) {
      st.grid[r * W + c] = FILLED;
      st.rowUnknown[r]--;
      st.colUnknown[c]--;
      st.totalUnknown--;
      if (!propagate(st, puzzle, [r, H + c])) return -1;
      forcedAny = 1;
    }
  }
  return forcedAny;
}

type Assignment =
  | { kind: 'cell'; r: number; c: number; v: number }
  | { kind: 'line'; id: number; cells: Int8Array };

interface ChoiceFrame {
  snap: State;
  alts: Assignment[];
  next: number;
}

// Apply one assignment to the state; returns the line ids to seed propagation.
function applyAssignment(st: State, puzzle: Puzzle, a: Assignment): number[] {
  const { width: W, height: H } = puzzle;
  if (a.kind === 'cell') {
    st.grid[a.r * W + a.c] = a.v;
    st.rowUnknown[a.r]--;
    st.colUnknown[a.c]--;
    st.totalUnknown--;
    return [a.r, H + a.c];
  }
  const seed: number[] = [];
  if (a.id < H) {
    const y = a.id;
    for (let x = 0; x < W; x++) {
      if (st.grid[y * W + x] === UNKNOWN && a.cells[x] !== UNKNOWN) {
        st.grid[y * W + x] = a.cells[x];
        st.rowUnknown[y]--;
        st.colUnknown[x]--;
        st.totalUnknown--;
        seed.push(H + x);
      }
    }
  } else {
    const x = a.id - H;
    for (let y = 0; y < H; y++) {
      if (st.grid[y * W + x] === UNKNOWN && a.cells[y] !== UNKNOWN) {
        st.grid[y * W + x] = a.cells[y];
        st.rowUnknown[y]--;
        st.colUnknown[x]--;
        st.totalUnknown--;
        seed.push(y);
      }
    }
  }
  return seed;
}

// Branch on a whole line when it has few completions: one branch per
// completion assigns many cells at once, which is far stronger than guessing
// a single cell. Otherwise fall back to a single cell of the most
// constrained line (filled first, then empty).
const LINE_BRANCH_MAX = 32;
const LINE_CANDIDATE_MAX_UNKNOWN = 16;

function makeChoice(st: State, puzzle: Puzzle): Assignment[] | null {
  if (st.totalUnknown === 0) return null;
  const { width: W, height: H } = puzzle;
  const lineIds: number[] = [];
  for (let y = 0; y < H; y++) {
    if (st.rowUnknown[y] > 0 && st.rowUnknown[y] <= LINE_CANDIDATE_MAX_UNKNOWN) lineIds.push(y);
  }
  for (let x = 0; x < W; x++) {
    if (st.colUnknown[x] > 0 && st.colUnknown[x] <= LINE_CANDIDATE_MAX_UNKNOWN) lineIds.push(H + x);
  }
  lineIds.sort((a, b) => {
    const ua = a < H ? st.rowUnknown[a] : st.colUnknown[a - H];
    const ub = b < H ? st.rowUnknown[b] : st.colUnknown[b - H];
    return ua - ub || a - b;
  });
  for (const id of lineIds.slice(0, 8)) {
    const cells = extractLine(st, puzzle, id);
    const clue = id < H ? puzzle.rows[id] : puzzle.cols[id - H];
    const count = countLine(cells, clue, LINE_BRANCH_MAX);
    if (count >= 1 && count <= LINE_BRANCH_MAX) {
      const completions = enumerateLine(cells, clue, LINE_BRANCH_MAX);
      if (completions !== null && completions.length > 0) {
        return completions.map((cs) => ({ kind: 'line', id, cells: cs }) as Assignment);
      }
    }
  }
  const cell = pickCell(st, puzzle);
  if (cell === null) return null;
  return [
    { kind: 'cell', r: cell.r, c: cell.c, v: FILLED },
    { kind: 'cell', r: cell.r, c: cell.c, v: EMPTY },
  ];
}

// Solve one puzzle. Returns the grid (row-major Int8Array); cells left unknown
// when the node budget runs out stay UNKNOWN and are written '.' by the caller.
function solvePuzzle(puzzle: Puzzle, budget: { nodes: number }): Int8Array {
  const { width: W, height: H } = puzzle;
  let st = newState(puzzle);
  const allLines: number[] = [];
  for (let i = 0; i < H + W; i++) allLines.push(i);
  if (!propagate(st, puzzle, allLines)) return st.grid;
  if (st.totalUnknown === 0) return st.grid;

  const stack: ChoiceFrame[] = [];
  for (;;) {
    if (st.totalUnknown === 0) return st.grid;
    if (budget.nodes <= 0) return st.grid;
    // Probe the most constrained line first when it is small: a probe that
    // forces a cell is pure progress and keeps the search tree small.
    let ok = true;
    const probeId = bestLine(st, puzzle);
    if (probeId >= 0) {
      const unknowns = probeId < H ? st.rowUnknown[probeId] : st.colUnknown[probeId - H];
      if (unknowns <= 10) {
        const pr = probeLine(st, puzzle, probeId);
        if (pr < 0) ok = false;
        else if (pr > 0) continue;
      }
    }
    if (ok) {
      const choice = makeChoice(st, puzzle);
      if (choice === null) return st.grid;
      budget.nodes--;
      stack.push({ snap: copyState(st), alts: choice, next: 1 });
      ok = propagate(st, puzzle, applyAssignment(st, puzzle, choice[0]));
    }
    while (!ok) {
      let advanced = false;
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        if (top.next < top.alts.length) {
          st = copyState(top.snap);
          const alt = top.alts[top.next++];
          ok = propagate(st, puzzle, applyAssignment(st, puzzle, alt));
          advanced = true;
          break;
        }
        stack.pop();
      }
      if (!advanced) return st.grid; // search exhausted: no solution found
    }
  }
}

function gridText(puzzle: Puzzle, grid: Int8Array): string {
  const { width: W, height: H } = puzzle;
  const lines: string[] = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) {
      row += grid[y * W + x] === FILLED ? '#' : '.';
    }
    lines.push(row);
  }
  return lines.join('\n') + '\n';
}

function main(): void {
  for (const id of readdirSync(INPUT).sort()) {
    const puzzle = parsePuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
    const budget = { nodes: nodeCapFor(puzzle) };
    const grid = solvePuzzle(puzzle, budget);
    mkdirSync(join(OUTPUT, id), { recursive: true });
    writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puzzle, grid));
  }
}

main();

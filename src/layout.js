// Where each pane goes. Pure geometry: no terminal, no processes.
//
// A rect is { x, y, w, h } in cells, relative to the pane area (the screen minus the
// top bar). The first row of a rect is the pane's title bar, the rest is its terminal.
// Rects plus dividers always tile the whole area, so a frame never leaves stale cells.

export const VIEWS = ['grid', 'main', 'single'];

// A pane about three times as wide (in cells) as it is tall reads best for an agent
// transcript: cells are roughly twice as tall as they are wide.
const IDEAL_ASPECT = 3;

function split(total, parts) {
  const base = Math.floor(total / parts);
  const extra = total - base * parts;
  return Array.from({ length: parts }, (_, i) => base + (i < extra ? 1 : 0));
}

/** How many columns the grid should have for `n` panes in a W x H area. */
export function gridColumns(n, W, H) {
  let best = 1;
  let bestScore = Infinity;
  for (let c = 1; c <= n; c++) {
    const r = Math.ceil(n / c);
    const pw = (W - (c - 1)) / c;
    const ph = H / r;
    if (pw < 1 || ph < 2) continue;
    let score = Math.abs(Math.log(pw / ph / IDEAL_ASPECT));
    // A short last row is stretched to fill, so uneven grids cost only a little.
    score += (c * r - n) * 0.15;
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

/**
 * @param {number} n       number of panes
 * @param {number} W       area width
 * @param {number} H       area height
 * @param {'grid'|'main'|'single'} view
 * @param {number} focus   index of the focused pane
 * @param {boolean} [blank] keep one more tile, the last slot, empty: room for a floating
 *   video (picture in picture) to sit over without hiding an agent
 * @returns {{ rects: ({x:number,y:number,w:number,h:number})[], visible: number[],
 *             dividers: {x:number,y:number,h:number}[], blank: {x:number,y:number,w:number,h:number}|null }}
 */
export function computeLayout(n, W, H, view, focus, blank = false) {
  if (blank && n > 0 && view !== 'single') {
    // Lay out one extra tile, then take it back out: it gets a slot like any agent,
    // but is never shown as one, focused or moved to.
    const layout = place(n + 1, W, H, view, Math.min(Math.max(focus, 0), n - 1), true);
    const rect = layout.rects.pop();
    // Only when every agent keeps room to show some of its work; otherwise the agents
    // need the space more than the video does.
    if (rect && layout.rects.every((r) => r.h >= MIN_ROWS)) {
      return { ...layout, visible: layout.visible.filter((i) => i < n), blank: rect };
    }
  }
  return { ...place(n, W, H, view, focus, false), blank: null };
}

// A tile shorter than this (title bar included) shows too little of its agent.
const MIN_ROWS = 4;

/**
 * How many tiles go in each grid row. When the last tile is the blank one it never
 * gets a row to itself: stretched to the full width it would waste a whole row.
 */
function rowSizes(n, cols, lastIsBlank) {
  const sizes = [];
  for (let left = n; left > 0; left -= cols) sizes.push(Math.min(cols, left));
  if (lastIsBlank && sizes.length > 1 && sizes[sizes.length - 1] === 1) {
    sizes.pop();
    sizes[sizes.length - 1]++;
  }
  return sizes;
}

function place(n, W, H, view, focus, lastIsBlank) {
  const rects = [];
  const dividers = [];
  if (n === 0 || W < 1 || H < 1) return { rects, visible: [], dividers };
  const f = Math.min(Math.max(focus, 0), n - 1);

  if (view === 'single' || n === 1) {
    for (let i = 0; i < n; i++) rects.push({ x: 0, y: 0, w: W, h: H });
    return { rects, visible: [f], dividers };
  }

  if (view === 'main') {
    // The focused agent takes the left; the rest stack in a column on the right.
    const sideW = Math.max(1, Math.min(W - 2, Math.floor(W * 0.36)));
    const mainW = W - sideW - 1;
    const others = [];
    for (let i = 0; i < n; i++) if (i !== f) others.push(i);
    const heights = split(H, others.length);
    let y = 0;
    others.forEach((idx, k) => {
      rects[idx] = { x: mainW + 1, y, w: sideW, h: heights[k] };
      y += heights[k];
    });
    rects[f] = { x: 0, y: 0, w: mainW, h: H };
    dividers.push({ x: mainW, y: 0, h: H });
    return { rects, visible: [f, ...others].sort((a, b) => a - b), dividers };
  }

  const sizes = rowSizes(n, gridColumns(n, W, H), lastIsBlank);
  const heights = split(H, sizes.length);
  let y = 0;
  for (let r = 0; r < sizes.length; r++) {
    const inRow = sizes[r];
    let widths = split(W - (inRow - 1), inRow);
    const widest = Math.max(...sizes);
    if (lastIsBlank && r === sizes.length - 1 && inRow > 1 && inRow < widest) {
      // The blank only needs room for a video: one ordinary tile's width. The agents
      // beside it share whatever is left of the row.
      const blankW = split(W - (widest - 1), widest)[0];
      widths = [...split(W - (inRow - 1) - blankW, inRow - 1), blankW];
    }
    let x = 0;
    for (let k = 0; k < inRow; k++) {
      rects.push({ x, y, w: widths[k], h: heights[r] });
      x += widths[k];
      if (k < inRow - 1) {
        dividers.push({ x, y, h: heights[r] });
        x += 1;
      }
    }
    y += heights[r];
  }
  return { rects, visible: rects.map((_, k) => k), dividers };
}

// The app's blank tile is a fixed size, so the tiles fit around it. Below these (in
// pixels) a tile shows too little of its agent, and a gentler fit is tried.
const FIT_MIN_W = 240;
const FIT_MIN_H = 100;

/**
 * Make room for the app's blank tile: a fixed-size box, about a picture-in-picture
 * video's, in the bottom-right corner of a W x H pixel area. The tiles are fitted
 * around it so their edges line up with it and no space is left empty beside it.
 *
 * - Grid of two rows or more: the bottom row takes the blank's height and its tiles
 *   share the width to its left; the rows above share the rest of the height.
 * - Otherwise (main + side, one row, or no room for that): the tiles above the blank
 *   share the height above it, and the blank is as wide as they are. In main + side
 *   that is the side column, widened first if it is narrower than the blank.
 *
 * @param {{x:number,y:number,w:number,h:number}[]} rects each tile's outer box in
 *   pixels (no gap), together covering the area, as computeLayout lays them out
 * @param {number[]} visible the tiles shown; only these move
 * @param {'grid'|'main'|'single'} view
 * @param {number} bw the blank's outer width
 * @param {number} bh the blank's outer height
 * @returns {{ rects: object[], blank: {x:number,y:number,w:number,h:number} }}
 */
export function fitBlank(rects, visible, W, H, view, bw, bh) {
  const out = rects.map((r) => r && { ...r });
  const shown = visible.filter((i) => out[i]);
  const bx = Math.max(0, W - bw);
  const by = Math.max(0, H - bh);
  const x1 = (r) => r.x + r.w;
  const y1 = (r) => r.y + r.h;
  // Moves an edge from a range [0, from] to [0, to]: neighbours keep meeting exactly.
  const scale = (v, from, to) => (from ? Math.round((v * to) / from) : 0);
  const blank = { x: bx, y: by, w: W - bx, h: H - by };

  if (view === 'grid' && shown.length > 1) {
    const lastY = Math.max(...shown.map((i) => out[i].y));
    const bottom = shown.filter((i) => out[i].y === lastY);
    const above = shown.filter((i) => out[i].y !== lastY);
    const fits =
      lastY > 0 &&
      bottom.every((i) => scale(x1(out[i]), W, bx) - scale(out[i].x, W, bx) >= FIT_MIN_W) &&
      above.every((i) => scale(y1(out[i]), lastY, by) - scale(out[i].y, lastY, by) >= FIT_MIN_H);
    if (fits) {
      for (const i of above) {
        const r = out[i];
        const top = scale(r.y, lastY, by);
        r.h = scale(y1(r), lastY, by) - top;
        r.y = top;
      }
      for (const i of bottom) {
        const r = out[i];
        const left = scale(r.x, W, bx);
        r.w = scale(x1(r), W, bx) - left;
        r.x = left;
        r.y = by;
        r.h = H - by;
      }
      return { rects: out, blank };
    }
  }

  if (view === 'main') {
    // The side column (the tiles reaching the right edge) is at least as wide as the
    // blank: the main tile gives up the difference.
    const side = shown.filter((i) => x1(out[i]) >= W);
    const left = Math.min(...side.map((i) => out[i].x));
    if (side.length && left > bx) {
      for (const i of shown) {
        const r = out[i];
        if (side.includes(i)) {
          r.w = x1(r) - bx;
          r.x = bx;
        } else if (x1(r) <= left) r.w = Math.max(0, r.w - (left - bx));
      }
    }
  }

  // The tiles above the blank: every tile reaching into its width, and then every tile
  // reaching into theirs, so none of them can move up into a tile left out.
  let left = bx;
  let above = [];
  for (;;) {
    above = shown.filter((i) => x1(out[i]) > left);
    const next = Math.min(left, ...above.map((i) => out[i].x));
    if (next === left) break;
    left = next;
  }
  for (const i of above) {
    const r = out[i];
    const top = scale(r.y, H, by);
    r.h = scale(y1(r), H, by) - top;
    r.y = top;
  }
  return { rects: out, blank: { x: left, y: by, w: W - left, h: H - by } };
}

/**
 * The pane you land on when moving focus in a direction, or -1 when there is none.
 * Prefers a pane that actually lines up with the current one over a nearer diagonal.
 */
export function neighbor(layout, from, dir) {
  const a = layout.rects[from];
  if (!a) return -1;
  const horizontal = dir === 'left' || dir === 'right';
  let best = -1;
  let bestScore = Infinity;
  for (const i of layout.visible) {
    if (i === from) continue;
    const b = layout.rects[i];
    let gap;
    if (dir === 'left') gap = a.x - (b.x + b.w);
    else if (dir === 'right') gap = b.x - (a.x + a.w);
    else if (dir === 'up') gap = a.y - (b.y + b.h);
    else gap = b.y - (a.y + a.h);
    if (gap < 0) continue;
    const [a0, a1, b0, b1] = horizontal
      ? [a.y, a.y + a.h, b.y, b.y + b.h]
      : [a.x, a.x + a.w, b.x, b.x + b.w];
    const overlap = Math.min(a1, b1) - Math.max(a0, b0);
    const offAxis = overlap > 0 ? 0 : 1000 + Math.abs((a0 + a1) / 2 - (b0 + b1) / 2);
    // Among panes that line up, take the one starting nearest this pane's own start,
    // so moving down from the left of a wide pane lands on the left pane below it.
    const score = gap * 10000 + offAxis * 10 + Math.abs(a0 - b0) / 1000;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

// Below this a tile shows too little of its agent to be worth having in the window.
const READABLE_W = 30;
const READABLE_H = 6;

/**
 * How many agents fit in a W x H area while every tile stays readable: the number of
 * tiles a window takes when no fixed limit is set. Always at least one. The one-agent
 * view pages through the same agents as the grid, so it counts like the grid.
 */
export function capacity(W, H, view, blank = false, most = 64) {
  const v = view === 'single' ? 'grid' : view;
  let fits = 1;
  for (let n = 2; n <= most; n++) {
    const { rects } = computeLayout(n, W, H, v, 0, blank);
    if (rects.some((r) => r.w < READABLE_W || r.h < READABLE_H)) break;
    fits = n;
  }
  return fits;
}

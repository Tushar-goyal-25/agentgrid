import test from 'node:test';
import assert from 'node:assert/strict';
import { capacity, computeLayout, fitBlank, neighbor, VIEWS } from '../src/layout.js';

// The frame is only correct if tiles and dividers cover every cell exactly once:
// a gap leaves stale text on screen, an overlap draws one agent over another.
test('tiles and dividers cover the area exactly, for every view and tile count', () => {
  for (const [W, H] of [[120, 29], [200, 55], [83, 21], [61, 40]]) {
    for (const view of VIEWS) {
      for (let n = 1; n <= 10; n++) {
        for (const focus of [0, n - 1]) {
          const layout = computeLayout(n, W, H, view, focus);
          const seen = new Uint8Array(W * H);
          const paint = (x, y, w, h) => {
            for (let yy = y; yy < y + h; yy++) {
              for (let xx = x; xx < x + w; xx++) {
                assert.ok(xx >= 0 && xx < W && yy >= 0 && yy < H, `${view} n=${n}: outside the area`);
                seen[yy * W + xx]++;
              }
            }
          };
          for (const i of layout.visible) {
            const r = layout.rects[i];
            paint(r.x, r.y, r.w, r.h);
          }
          for (const d of layout.dividers) paint(d.x, d.y, 1, d.h);
          assert.ok(seen.every((c) => c === 1), `${view} n=${n} ${W}x${H}: a cell is uncovered or covered twice`);
          assert.equal(layout.rects.length, n, 'every tile has a size, shown or not');
          assert.ok(layout.visible.includes(focus), 'the focused tile is always shown');
        }
      }
    }
  }
});

test('moving focus lands on the tile that is actually next to it', () => {
  // Five tiles: three on top, two wider ones below.
  const layout = computeLayout(5, 200, 50, 'grid', 0);
  assert.equal(layout.rects[3].y, layout.rects[4].y, 'tiles 4 and 5 share the bottom row');
  assert.equal(neighbor(layout, 0, 'right'), 1);
  assert.equal(neighbor(layout, 1, 'right'), 2);
  assert.equal(neighbor(layout, 2, 'right'), -1, 'nothing to the right of the last column');
  assert.equal(neighbor(layout, 0, 'down'), 3);
  assert.equal(neighbor(layout, 2, 'down'), 4);
  assert.ok([1, 2].includes(neighbor(layout, 4, 'up')), 'up from the bottom-right tile goes to a tile above it');
});

// The blank tile is empty space kept free for a floating video (picture in picture).
test('a blank tile takes the last slot, still tiles the area, and is never focused', () => {
  for (const [W, H] of [[120, 29], [200, 55], [83, 21]]) {
    for (const view of ['grid', 'main']) {
      for (let n = 1; n <= 10; n++) {
        const layout = computeLayout(n, W, H, view, n - 1, true);
        if (!layout.blank) {
          // Allowed only when the blank would squeeze an agent below a readable height.
          assert.equal(view, 'main', `${view} n=${n} ${W}x${H}: there is a blank tile`);
          assert.ok(Math.floor(H / n) < 4, `main n=${n} ${W}x${H}: the blank was dropped with room to spare`);
          continue;
        }
        assert.equal(layout.rects.length, n, 'agents keep one tile each');
        assert.ok(layout.visible.every((i) => i < n), 'the blank tile is not an agent tile');
        const seen = new Uint8Array(W * H);
        const paint = ({ x, y, w, h }) => {
          for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) seen[yy * W + xx]++;
        };
        layout.visible.forEach((i) => paint(layout.rects[i]));
        paint(layout.blank);
        for (const d of layout.dividers) paint({ ...d, w: 1 });
        assert.ok(seen.every((c) => c === 1), `${view} n=${n} ${W}x${H}: a cell is uncovered or covered twice`);
        if (view === 'grid') {
          assert.ok(layout.rects.some((r) => r.y === layout.blank.y),
            `grid n=${n} ${W}x${H}: the blank tile never has a row to itself`);
        }
        if (n > 1) {
          // Every agent tile can still reach another one: the blank never cuts one off.
          for (const i of layout.visible) {
            assert.ok(['left', 'right', 'up', 'down'].some((dir) => neighbor(layout, i, dir) >= 0), `${view} n=${n}: tile ${i} is cut off`);
          }
        }
      }
    }
  }
  // Two agents and the blank share one row rather than the blank taking half the screen.
  const two = computeLayout(2, 150, 43, 'grid', 0, true);
  assert.equal(two.blank.h, 43, 'the blank shares the row with the agents');
  assert.equal(neighbor(two, 0, 'right'), 1);
  assert.equal(neighbor(two, 1, 'right'), -1, 'moving right from the last agent stops before the blank');
  // Too short for one more tile: the agents keep the space.
  assert.equal(computeLayout(10, 120, 12, 'main', 0, true).blank, null, 'no blank when tiles would be too short');
  // In a short row the blank stays the size of one tile; the agent beside it takes the rest.
  const four = computeLayout(4, 170, 40, 'grid', 0, true);
  const fullRow = four.rects.filter((r) => r.y === 0);
  const besideBlank = four.rects.find((r) => r.y === four.blank.y);
  assert.equal(fullRow.length, 3, 'three agents across the top');
  assert.ok(four.blank.w <= fullRow[0].w + 1, `the blank is no wider than a top tile (${four.blank.w} vs ${fullRow[0].w})`);
  assert.ok(besideBlank.w > four.blank.w, 'the agent beside it is wider');
  const grid = computeLayout(4, 200, 50, 'grid', 0, true);
  assert.equal(grid.blank.x + grid.blank.w, 200, 'in the grid it sits at the right edge');
  assert.equal(grid.blank.y + grid.blank.h, 50, 'and at the bottom');
  assert.equal(computeLayout(4, 200, 50, 'single', 0, true).blank, null, 'one-agent view has no room for it');
  assert.equal(computeLayout(0, 200, 50, 'grid', 0, true).blank, null, 'no agents, no blank tile');
});

// With no --tiles cap, a window takes every agent while their tiles stay readable.
test('capacity grows with the window and keeps every tile readable', () => {
  const big = capacity(200, 55, 'grid', false);
  assert.ok(big > 6, `a big window holds more than six agents (got ${big})`);
  assert.ok(capacity(80, 23, 'grid', false) < big, 'a small window holds fewer');
  assert.ok(capacity(20, 5, 'grid', false) >= 1, 'there is always room for one');
  for (const [W, H] of [[200, 55], [120, 29], [80, 23]]) {
    for (const view of ['grid', 'main']) {
      for (const pip of [false, true]) {
        const n = capacity(W, H, view, pip);
        const layout = computeLayout(n, W, H, view, 0, pip);
        if (n > 1) {
          assert.ok(layout.rects.every((r) => r.w >= 30 && r.h >= 6), `${view} ${W}x${H} pip=${pip}: ${n} tiles stay readable`);
        }
        const more = computeLayout(n + 1, W, H, view, 0, pip);
        assert.ok(more.rects.some((r) => r.w < 30 || r.h < 6), `${view} ${W}x${H} pip=${pip}: ${n} is the most that fit`);
      }
    }
  }
  assert.equal(capacity(200, 55, 'single', false), capacity(200, 55, 'grid', false), 'one-agent view pages like the grid');
});

// The app's blank tile is a fixed size: the tiles must fit around it with nothing left
// empty beside it (one tile shrinking alone used to leave a gap the video did not fill).
test('tiles fit around the app\'s fixed-size blank tile, leaving no empty space beside it', () => {
  const BW = 406;
  const BH = 231;
  for (const [AW, AH] of [[1440, 820], [2560, 1400], [1000, 640], [1728, 1040]]) {
    const W = Math.floor(AW / 8);
    const H = Math.floor(AH / 17);
    for (const view of VIEWS) {
      for (let n = 1; n <= 10; n++) {
        const layout = computeLayout(n, W, H, view, 0);
        const sx = AW / W;
        const sy = AH / H;
        const outer = layout.rects.map((r) => {
          const x = Math.round(r.x * sx);
          const y = Math.round(r.y * sy);
          return { x, y, w: Math.round((r.x + r.w) * sx) - x, h: Math.round((r.y + r.h) * sy) - y };
        });
        const { rects, blank } = fitBlank(outer, layout.visible, AW, AH, view, BW, BH);
        const where = `${view} n=${n} ${AW}x${AH}`;
        const shown = layout.visible.map((i) => rects[i]);
        assert.equal(blank.y, AH - BH, `${where}: the blank keeps its height`);
        assert.equal(blank.x + blank.w, AW, `${where}: the blank sits in the corner`);
        assert.ok(blank.w >= BW, `${where}: the blank is never narrower than the video`);
        const meet = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        for (const [k, a] of shown.entries()) {
          assert.ok(a.w > 0 && a.h > 0 && a.x >= 0 && a.y >= 0 && a.x + a.w <= AW && a.y + a.h <= AH, `${where}: tile ${k} is inside the area`);
          assert.ok(!meet(a, blank), `${where}: tile ${k} is under the blank`);
          shown.slice(k + 1).forEach((b, j) => assert.ok(!meet(a, b), `${where}: tiles ${k} and ${k + j + 1} overlap`));
        }
        // Straight above the blank, the nearest tile ends right at its top: no strip between.
        for (let x = blank.x; x < AW; x += 4) {
          const over = shown.filter((a) => a.x <= x && x < a.x + a.w);
          if (over.length) assert.equal(Math.max(...over.map((a) => a.y + a.h)), blank.y, `${where}: a tile stops short of the blank at x=${x}`);
        }
        // Just left of the blank, tiles run beside it all the way down: no empty space there.
        if (blank.x > 0) {
          for (let y = blank.y; y < AH; y += 4) {
            assert.ok(
              shown.some((a) => a.x + a.w <= blank.x && a.x + a.w >= blank.x - 16 && a.y <= y && y < a.y + a.h),
              `${where}: empty space beside the blank at y=${y}`,
            );
          }
        }
      }
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, neighbor, VIEWS } from '../src/layout.js';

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

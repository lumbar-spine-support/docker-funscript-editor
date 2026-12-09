import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Pchip, cleanSpan, simplifyRdp, speedColor, segmentSpeed } from '@fse/funscript-core';

describe('Pchip', () => {
  it('passes through the knots', () => {
    const p = new Pchip([0, 1, 2, 3], [0, 10, 5, 20]);
    for (const [x, y] of [[0, 0], [1, 10], [2, 5], [3, 20]] as const) assert.ok(Math.abs(p.eval(x) - y) < 1e-9);
  });

  it('does not overshoot monotone data', () => {
    const p = new Pchip([0, 1, 2, 3], [0, 0, 100, 100]);
    for (let x = 0; x <= 3; x += 0.01) {
      const y = p.eval(x);
      assert.ok(y >= -1e-9 && y <= 100 + 1e-9, `overshoot at ${x}: ${y}`);
    }
  });

  it('matches scipy reference values', () => {
    // scipy.interpolate.PchipInterpolator([0,1,2,3],[0,1,4,9])(1.5) == 2.21875
    const p = new Pchip([0, 1, 2, 3], [0, 1, 4, 9]);
    assert.ok(Math.abs(p.eval(1.5) - 2.21875) < 1e-9);
  });

  it('rejects bad input', () => {
    assert.throws(() => new Pchip([0], [0]));
    assert.throws(() => new Pchip([0, 0], [0, 1]));
  });
});

describe('simplifyRdp', () => {
  it('drops points within tolerance and keeps peaks', () => {
    const pts = [{ at: 0, pos: 0 }, { at: 100, pos: 51 }, { at: 200, pos: 100 }, { at: 300, pos: 0 }];
    assert.deepEqual(simplifyRdp(pts, 3).map((p) => p.at), [0, 200, 300]);
    assert.deepEqual(simplifyRdp(pts, 0.5).map((p) => p.at), [0, 100, 200, 300]);
  });
});

describe('cleanSpan', () => {
  it('smooths noise and keeps original timestamps', () => {
    const span = [0, 100, 200, 300, 400].map((at, i) => ({ at, pos: i * 20 + (i % 2 ? 2 : -2) + 10 }));
    const out = cleanSpan(span, undefined, undefined, { epsilon: 5, maxPos: 100 });
    assert.deepEqual(out.map((a) => a.at), span.map((a) => a.at));
    // result is monotone increasing since the trend is
    for (let i = 1; i < out.length; i++) assert.ok(out[i]!.pos >= out[i - 1]!.pos);
  });

  it('respects neighbours for edge slopes', () => {
    const span = [{ at: 100, pos: 50 }, { at: 200, pos: 50 }];
    const flat = cleanSpan([...span.slice(0, 1), { at: 150, pos: 50 }, ...span.slice(1)], undefined, undefined, { epsilon: 1, maxPos: 100 });
    assert.ok(flat.every((a) => a.pos === 50));
    // with a rising neighbour before, the curve leaves the first knot with an upward
    // slope only if the data supports it; PCHIP sets slope 0 at local extrema so values stay in range
    const dense = [100, 125, 150, 175, 200].map((at) => ({ at, pos: 50 }));
    const withNeighbours = cleanSpan(dense, { at: 0, pos: 0 }, { at: 300, pos: 100 }, { epsilon: 1, maxPos: 100 });
    assert.equal(withNeighbours[0]!.pos, 50);
    assert.equal(withNeighbours.at(-1)!.pos, 50);
    assert.ok(withNeighbours.every((a) => a.pos >= 50 && a.pos <= 100));
  });

  it('snaps interior timestamps to the grid without adding points', () => {
    const span = [{ at: 10, pos: 0 }, { at: 33, pos: 30 }, { at: 41, pos: 40 }, { at: 70, pos: 70 }, { at: 95, pos: 100 }];
    const out = cleanSpan(span, undefined, undefined, { epsilon: 1, maxPos: 100, resampleGridMs: 25 });
    assert.deepEqual(out.map((a) => a.at), [10, 25, 50, 75, 95]);
  });
});

describe('velocity', () => {
  it('computes speed and colors', () => {
    assert.equal(segmentSpeed({ at: 0, pos: 0 }, { at: 500, pos: 100 }), 200);
    assert.equal(speedColor(0), 'hsl(240 95% 55%)');
    assert.equal(speedColor(10_000), 'hsl(0 95% 55%)');
  });
});

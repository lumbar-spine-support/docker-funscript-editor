import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { History, generatePattern, patternPeriodMs, toRelativePattern, type PatternContext, type SnapSettings } from '@fse/funscript-core';

const noSnap: SnapSettings = { enabled: false, xGridMs: 50, yGrid: 5 };
const ctx = (anchorPos: number, extra: Partial<PatternContext> = {}): PatternContext =>
  ({ anchor: { at: 1000, pos: anchorPos }, minPos: 0, maxPos: 100, snap: noSnap, loops: 1, ...extra });

describe('generatePattern: sine / cosine', () => {
  it('goes down from an anchor in the upper half (cosine) and up from the lower half', () => {
    const down = generatePattern({ type: 'sine', frequencyHz: 1, amplitude: 60 }, ctx(90));
    assert.deepEqual(down[0], { at: 1000, pos: 90 });
    assert.deepEqual(down.find((p) => p.at === 1500), { at: 1500, pos: 30 }, 'trough at half period');
    assert.deepEqual(down.at(-1), { at: 2000, pos: 90 });
    assert.ok(down.every((p) => p.pos <= 90 && p.pos >= 30));
    const up = generatePattern({ type: 'sine', frequencyHz: 1, amplitude: 60 }, ctx(10));
    assert.deepEqual(up.find((p) => p.at === 1500), { at: 1500, pos: 70 });
    assert.ok(up.every((p) => p.pos >= 10));
  });

  it('samples at the X grid and keeps the extremes', () => {
    const pts = generatePattern({ type: 'sine', frequencyHz: 3, amplitude: 50 }, ctx(0, { snap: { enabled: true, xGridMs: 100, yGrid: 5 } }));
    // period 333.3 ms: samples every 100 ms, plus the peak (snapped to 200) and the end
    assert.ok(pts.every((p) => (p.at - 1000) % 100 === 0), 'times on the X grid');
    assert.ok(pts.every((p) => p.pos % 5 === 0), 'positions on the Y grid');
    assert.ok(pts.some((p) => p.pos === 50), 'peak kept');
  });

  it('repeats loops back to back and clamps to the range', () => {
    const pts = generatePattern({ type: 'sine', frequencyHz: 2, amplitude: 500 }, ctx(80, { loops: 3 }));
    assert.equal(pts.at(-1)!.at, 2500);
    assert.equal(Math.min(...pts.map((p) => p.pos)), 0);
    assert.equal(pts.filter((p) => p.pos === 80).length, 4, 'start + end of each of 3 loops');
  });
});

describe('generatePattern: rectangle and sawtooth', () => {
  it('ramps, holds, ramps back and rests for the gap', () => {
    const spec = { type: 'rectangle', amplitude: 80, rampUpMs: 100, rampDownMs: 200, holdMs: 300, gapMs: 400 } as const;
    assert.deepEqual(generatePattern(spec, ctx(10)), [
      { at: 1000, pos: 10 }, { at: 1100, pos: 90 }, { at: 1400, pos: 90 }, { at: 1600, pos: 10 }, { at: 2000, pos: 10 },
    ]);
    assert.equal(patternPeriodMs(spec), 1000);
  });

  it('repeats with the gap between loops; zero gap starts the next ramp right away', () => {
    const spec = { type: 'rectangle', amplitude: 50, rampUpMs: 100, rampDownMs: 100, holdMs: 200, gapMs: 250 } as const;
    assert.deepEqual(generatePattern(spec, ctx(90, { loops: 2 })).map((p) => p.at), [1000, 1100, 1300, 1400, 1650, 1750, 1950, 2050, 2300]);
    const tight = generatePattern({ ...spec, gapMs: 0 }, ctx(90, { loops: 2 }));
    assert.deepEqual(tight, [
      { at: 1000, pos: 90 }, { at: 1100, pos: 40 }, { at: 1300, pos: 40 }, { at: 1400, pos: 90 },
      { at: 1500, pos: 40 }, { at: 1700, pos: 40 }, { at: 1800, pos: 90 },
    ]);
  });

  it('sawtooth ramps in then out; swapping the ramps inverts it', () => {
    const saw = { type: 'sawtooth', amplitude: 50, rampInMs: 600, rampOutMs: 200 } as const;
    assert.deepEqual(generatePattern(saw, ctx(90, { loops: 2 })), [
      { at: 1000, pos: 90 }, { at: 1600, pos: 40 }, { at: 1800, pos: 90 }, { at: 2400, pos: 40 }, { at: 2600, pos: 90 },
    ]);
    assert.equal(patternPeriodMs(saw), 800);
    const inv = generatePattern({ ...saw, rampInMs: 200, rampOutMs: 600 }, ctx(90));
    assert.deepEqual(inv.map((p) => p.at), [1000, 1200, 1800]);
  });
});

describe('generatePattern: custom', () => {
  it('shifts the pattern to the anchor position and clamps', () => {
    const points = toRelativePattern([{ at: 5000, pos: 20 }, { at: 5250, pos: 70 }, { at: 5500, pos: 20 }]);
    assert.deepEqual(points, [{ at: 0, pos: 20 }, { at: 250, pos: 70 }, { at: 500, pos: 20 }]);
    assert.deepEqual(generatePattern({ type: 'custom', points }, ctx(60, { loops: 2 })), [
      { at: 1000, pos: 60 }, { at: 1250, pos: 100 }, { at: 1500, pos: 60 }, { at: 1750, pos: 100 }, { at: 2000, pos: 60 },
    ]);
  });
});

describe('History.peek', () => {
  it('returns the command undo() would revert', () => {
    const h = new History();
    const cmd = { label: 'x', apply: () => {}, revert: () => {} };
    assert.equal(h.peek(), undefined);
    h.execute(cmd);
    assert.equal(h.peek(), cmd);
    h.undo();
    assert.equal(h.peek(), undefined);
  });
});

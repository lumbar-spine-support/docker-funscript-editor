import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { LinearScheduler, intensityAt } from '../../packages/haptics/src/scheduler.ts';
import { HapticSync, type HapticOutput } from '../../packages/haptics/src/sync.ts';

const actions = [{ at: 0, pos: 0 }, { at: 1000, pos: 100 }, { at: 1500, pos: 0 }];

describe('LinearScheduler', () => {
  it('sends one move per segment with remaining duration', () => {
    const s = new LinearScheduler();
    assert.deepEqual(s.update(actions, 200, 100), { position: 1, durationMs: 800 });
    assert.equal(s.update(actions, 400, 100), null);
    assert.deepEqual(s.update(actions, 1000, 100), { position: 0, durationMs: 500 });
    assert.equal(s.update(actions, 2000, 100), null);
    s.reset();
    assert.deepEqual(s.update(actions, 1200, 100), { position: 0, durationMs: 300 });
  });
});

describe('intensityAt', () => {
  it('normalizes interpolated position', () => {
    assert.equal(intensityAt(actions, 500, 100), 0.5);
    assert.equal(intensityAt([], 500, 100), 0);
  });
});

describe('HapticSync', () => {
  it('drives outputs while playing and stops on pause', () => {
    const calls: string[] = [];
    const out: HapticOutput = {
      sendContinuous: (s, i) => calls.push(`c:${s}:${i}`),
      sendLinear: (s, p, d) => calls.push(`l:${s}:${p}:${d}`),
      stopAll: async () => void calls.push('stop'),
    };
    const sync = new HapticSync(out, () => [{ suffix: 'roll', actions, maxPos: 100 }]);
    sync.tick(500, true);
    sync.tick(600, true);
    sync.tick(700, false);
    assert.deepEqual(calls, ['l:roll:1:500', 'c:roll:0.5', 'c:roll:0.6', 'stop']);
  });
});

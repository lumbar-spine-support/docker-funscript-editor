import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ColumnAggregate, segmentSpeed, type Action } from '@fse/funscript-core';

describe('ColumnAggregate', () => {
  const actions: Action[] = [
    { at: -50, pos: 10 }, // off-screen left
    { at: 0, pos: 20 },
    { at: 3, pos: 90 },
    { at: 6, pos: 5 },
    { at: 9, pos: 40 },
    { at: 25, pos: 60 },
    { at: 45, pos: 0 }, // off-screen right
  ];

  it('keeps first, last, min and max per column', () => {
    const agg = new ColumnAggregate().update(actions, 0, actions.length, 0, 10, 4);
    assert.equal(agg.columns, 4);
    assert.deepEqual([...agg.count.subarray(0, 4)], [4, 0, 1, 0]);
    assert.equal(agg.first[0], 20);
    assert.equal(agg.last[0], 40);
    assert.equal(agg.min[0], 5);
    assert.equal(agg.max[0], 90);
    assert.equal(agg.first[2], 60);
    assert.equal(agg.last[2], 60);
  });

  it('records the mean speed of the segments ending in a column, including the one entering it', () => {
    const agg = new ColumnAggregate().update(actions, 0, actions.length, 0, 10, 4);
    const mean = [1, 2, 3, 4].reduce((sum, i) => sum + segmentSpeed(actions[i - 1]!, actions[i]!), 0) / 4;
    assert.ok(Math.abs(agg.speed[0]! - mean) < 1e-3);
    assert.ok(Math.abs(agg.speed[2]! - segmentSpeed(actions[4]!, actions[5]!)) < 1e-3);
    assert.equal(agg.speed[1], 0);
  });

  it('resets reused buffers between updates', () => {
    const agg = new ColumnAggregate(2);
    agg.update(actions, 0, actions.length, 0, 10, 4);
    agg.update(actions, 0, actions.length, 20, 10, 2);
    assert.deepEqual([...agg.count.subarray(0, 2)], [1, 0]);
    assert.equal(agg.first[0], 60);
  });
});

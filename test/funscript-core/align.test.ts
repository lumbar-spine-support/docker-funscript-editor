import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { alignDelta, type Action, type AlignTrack } from '@fse/funscript-core';

const pts = (...ats: number[]): Action[] => ats.map((at) => ({ at, pos: 50 }));

describe('alignDelta', () => {
  const tracks: AlignTrack[] = [
    { id: 'a', actions: pts(0, 1000, 2000) },
    { id: 'b', actions: pts(500, 1210, 3000) },
  ];

  it('snaps onto the nearest point of another track within the threshold', () => {
    assert.deepEqual(alignDelta(new Map([['a', [1000]]]), tracks, 190, 25), { dAt: 210, alignAt: 1210 });
  });

  it('returns null beyond the threshold', () => {
    assert.equal(alignDelta(new Map([['a', [1000]]]), tracks, 150, 25), null);
  });

  it('ignores the moving point\'s own track and skipped (moving) points', () => {
    // 1990 would be near a@2000 (own track) and b@1210 is skipped
    assert.equal(alignDelta(new Map([['a', [1000]]]), tracks, 990, 25), null);
    const skipping: AlignTrack[] = [tracks[0]!, { ...tracks[1]!, skip: new Set([1210]) }];
    assert.equal(alignDelta(new Map([['a', [1000]]]), skipping, 200, 25), null);
  });

  it('picks the closest match over all moving points', () => {
    // 1000+195 is 15 from b@1210; 2000+195 is 5 from nothing; 0+195 … ; 300+195 is 5 from b@500
    assert.deepEqual(alignDelta(new Map([['a', [300, 1000]]]), tracks, 195, 25), { dAt: 200, alignAt: 500 });
  });
});

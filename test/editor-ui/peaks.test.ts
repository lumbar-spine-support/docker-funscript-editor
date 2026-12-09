import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseAudioPeaks } from '../../packages/editor-ui/src/peaks.ts';

function file(magic: string, pps: number, count: number, channels: number | null, data: number[]): ArrayBuffer {
  const header = channels === null ? 12 : 16;
  const buf = new ArrayBuffer(header + data.length);
  const view = new DataView(buf);
  for (let i = 0; i < 4; i++) view.setUint8(i, magic.charCodeAt(i));
  view.setUint32(4, pps, true);
  view.setUint32(8, count, true);
  if (channels !== null) view.setUint32(12, channels, true);
  new Int8Array(buf, header).set(data);
  return buf;
}

describe('parseAudioPeaks', () => {
  it('reads the old mono format', () => {
    const p = parseAudioPeaks(file('FSEP', 250, 2, null, [-10, 10, -20, 20]));
    assert.equal(p.left, null);
    assert.equal(p.mix.maxAbs, 20);
    assert.equal(p.mix.durationMs, 8);
  });

  it('reads a mix-only file', () => {
    const p = parseAudioPeaks(file('FSE2', 250, 1, 1, [-5, 5]));
    assert.equal(p.left, null);
    assert.equal(p.right, null);
    assert.equal(p.mix.maxAbs, 5);
  });

  it('reads mix, left and right; both channels share one scale', () => {
    const p = parseAudioPeaks(file('FSE2', 250, 1, 3, [-4, 4, -100, 50, -10, 10]));
    assert.equal(p.mix.maxAbs, 4);
    assert.equal(p.left!.maxAbs, 100);
    assert.equal(p.right!.maxAbs, 100);
    const out = new Float32Array(2);
    p.right!.columns(0, 4, 1, out);
    assert.deepEqual([...out], [-0.1, 0.1].map(Math.fround));
  });

  it('rejects unknown data', () => {
    assert.throws(() => parseAudioPeaks(file('XXXX', 250, 0, 1, [])), /Invalid peaks/);
  });
});

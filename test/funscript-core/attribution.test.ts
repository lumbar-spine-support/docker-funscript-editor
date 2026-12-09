import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { funscriptFileName, groupByMedia, isValidSuffix } from '@fse/funscript-core';

describe('attribution', () => {
  it('groups funscripts by media base name', () => {
    const groups = groupByMedia([
      'clip.mp4',
      'clip.funscript',
      'clip.roll.funscript',
      'clip.twist.funscript',
      'song.v2.mp3',
      'song.v2.vibe.funscript',
      'lonely.funscript',
      'readme.txt',
    ]);
    const clip = groups.find((g) => g.media === 'clip.mp4')!;
    assert.equal(clip.kind, 'video');
    assert.deepEqual(clip.scripts.map((s) => s.suffix), ['', 'roll', 'twist']);
    const song = groups.find((g) => g.media === 'song.v2.mp3')!;
    assert.equal(song.kind, 'audio');
    assert.deepEqual(song.scripts, [{ fileName: 'song.v2.vibe.funscript', suffix: 'vibe' }]);
    const orphan = groups.find((g) => g.media === null)!;
    assert.equal(orphan.base, 'lonely');
    assert.equal(groups.length, 3);
  });

  it('treats everything after the media name as the suffix, dots included', () => {
    const groups = groupByMedia(['a.mp4', 'a.b.c.funscript', 'a.vibrator.cock.funscript']);
    assert.deepEqual(groups.find((g) => g.media === 'a.mp4')!.scripts.map((s) => s.suffix), ['b.c', 'vibrator.cock']);
    assert.equal(groups.length, 1);
  });

  it('prefers the longest matching media base name', () => {
    const groups = groupByMedia(['a.mp4', 'a.b.mp4', 'a.b.c.funscript', 'a.x.y.funscript']);
    assert.deepEqual(groups.find((g) => g.media === 'a.b.mp4')!.scripts.map((s) => s.suffix), ['c']);
    assert.deepEqual(groups.find((g) => g.media === 'a.mp4')!.scripts.map((s) => s.suffix), ['x.y']);
  });

  it('builds file names', () => {
    assert.equal(funscriptFileName('My Video.mkv', ''), 'My Video.funscript');
    assert.equal(funscriptFileName('My Video.mkv', 'roll'), 'My Video.roll.funscript');
    assert.equal(funscriptFileName('My Video.mkv', 'vibrator.cock'), 'My Video.vibrator.cock.funscript');
  });

  it('validates suffixes', () => {
    assert.ok(isValidSuffix('roll'));
    assert.ok(isValidSuffix('left hand'));
    assert.ok(isValidSuffix('vibrator.cock'));
    for (const bad of ['', '.a', 'a.', 'a..b', 'a/b', ' x', 'x ', 'a:b']) assert.equal(isValidSuffix(bad), false, bad);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FunscriptProject, type SavePlan, funscriptFileName, groupByMedia, isValidDelimiter, isValidSuffix, type SnapSettings } from '@fse/funscript-core';
import { intensityAt } from '../../packages/haptics/src/scheduler.ts';

/** The file changes of a save plan (without its history mark). */
const files = (plan: SavePlan) => ({ writes: plan.writes, deletes: plan.deletes });
const snapOn: SnapSettings = { enabled: true, xGridMs: 50, yGrid: 5 };

function script(actions: [number, number][]): string {
  return JSON.stringify({ version: '1.0', actions: actions.map(([at, pos]) => ({ at, pos })) });
}

describe('pastePoints', () => {
  it('pastes a pattern at an anchor, repeatable to build a loop', () => {
    const p = FunscriptProject.load('v.mp4', [{ fileName: 'v.funscript', suffix: '', text: script([[0, 0], [100, 100], [200, 0]]) }]);
    const t = p.tracks[0]!;
    const pattern = [{ at: 0, pos: 0 }, { at: 100, pos: 100 }, { at: 200, pos: 0 }];
    // anchor = last point of the copied block: first pasted point replaces it
    assert.deepEqual(p.pastePoints(t.id, pattern, 200), [200, 300, 400]);
    assert.deepEqual(p.pastePoints(t.id, pattern, 400), [400, 500, 600]);
    assert.deepEqual(t.script.actions.map((a) => a.at), [0, 100, 200, 300, 400, 500, 600]);
    p.undo();
    assert.deepEqual(t.script.actions.map((a) => a.at), [0, 100, 200, 300, 400]);
  });

  it('replaces existing points inside the pasted span and clamps positions', () => {
    const p = FunscriptProject.load('v.mp4', [{ fileName: 'v.funscript', suffix: '', text: script([[0, 50], [150, 50], [250, 50], [400, 50]]) }]);
    p.minPos = 10;
    p.maxPos = 90;
    const t = p.tracks[0]!;
    p.pastePoints(t.id, [{ at: 1000, pos: 0 }, { at: 1200, pos: 100 }], 100);
    assert.deepEqual(t.script.actions, [{ at: 0, pos: 50 }, { at: 100, pos: 10 }, { at: 300, pos: 90 }, { at: 400, pos: 50 }]);
  });
});

describe('minPos', () => {
  it('clamps inserts and moves to the minimum position', () => {
    const p = FunscriptProject.load('v.mp4', [{ fileName: 'v.funscript', suffix: '', text: script([[0, 50]]) }]);
    p.minPos = 20;
    const t = p.tracks[0]!;
    assert.deepEqual(p.insertPoint(t.id, 100, 3, snapOn), { at: 100, pos: 20 });
    p.movePoints(new Map([[t.id, [0]]]), 0, -100);
    assert.equal(t.script.actions[0]!.pos, 20);
  });

  it('normalizes haptic intensity over [min, max]', () => {
    assert.equal(intensityAt([{ at: 0, pos: 20 }, { at: 100, pos: 20 }], 50, 100, 20), 0);
    assert.equal(intensityAt([{ at: 0, pos: 60 }], 0, 100, 20), 0.5);
  });
});

describe('suffix delimiter', () => {
  it('builds and attributes file names with a custom delimiter', () => {
    assert.equal(funscriptFileName('clip.mp4', 'roll', '_'), 'clip_roll.funscript');
    assert.equal(funscriptFileName('clip.mp4', '', '_'), 'clip.funscript');
    const [g] = groupByMedia(['clip.mp4', 'clip.funscript', 'clip_roll.funscript'], '_');
    assert.deepEqual(g!.scripts, [{ fileName: 'clip.funscript', suffix: '' }, { fileName: 'clip_roll.funscript', suffix: 'roll' }]);
    const p = FunscriptProject.load('clip.mp4', [], '_');
    const t = p.addTrack('twist');
    assert.equal(p.fileNameOf(t), 'clip_twist.funscript');
    // names may contain the delimiter and dots; the longest media base still matches
    assert.equal(p.fileNameOf(p.addTrack('a_b.c')), 'clip_a_b.c.funscript');
    const [g2] = groupByMedia(['clip.mp4', 'clip_a_b.c.funscript'], '_');
    assert.deepEqual(g2!.scripts.map((s) => s.suffix), ['a_b.c']);
  });

  it('validates delimiters and suffixes', () => {
    assert.ok(isValidDelimiter('.'));
    assert.ok(isValidDelimiter('_'));
    assert.ok(isValidDelimiter(' - '));
    for (const bad of ['', '/', 'abcd', '   ']) assert.equal(isValidDelimiter(bad), false, bad);
    assert.ok(isValidSuffix('a-b'));
    assert.ok(isValidSuffix('vibrator.cock'));
  });
});

describe('updateChapters', () => {
  it('resizes adjacent chapters in one undo step', () => {
    const p = FunscriptProject.load('v.mp4', []);
    p.addChapter(0, 1000, 'A');
    p.addChapter(1000, 2000, 'B');
    p.updateChapters([{ index: 0, patch: { endMs: 1500 } }, { index: 1, patch: { startMs: 1500 } }]);
    assert.deepEqual(p.chapters.map((c) => [c.startMs, c.endMs]), [[0, 1500], [1500, 2000]]);
    assert.equal(p.history.undoLabel, 'Resize chapters');
    p.undo();
    assert.deepEqual(p.chapters.map((c) => [c.startMs, c.endMs]), [[0, 1000], [1000, 2000]]);
  });
});

describe('chapterGapStart', () => {
  it('finds the free gap the playhead is in, also before the first chapter', () => {
    const p = FunscriptProject.load('v.mp4', []);
    assert.equal(p.chapterGapStart(500), 0);
    p.addChapter(2000, 3000, 'A');
    p.addChapter(5000, 6000, 'B');
    assert.equal(p.chapterGapStart(1500), 0);
    assert.equal(p.chapterGapStart(2500), null);
    assert.equal(p.chapterGapStart(4000), 3000);
    assert.equal(p.chapterGapStart(9000), 6000);
    // on a boundary the playhead is outside both chapters
    assert.equal(p.chapterGapStart(3000), 3000);
  });
});

describe('saving chapters and metadata without a funscript', () => {
  it('creates the default funscript for chapters only', () => {
    const p = FunscriptProject.load('clip.mp4', []);
    assert.equal(p.ensureTrackForUnsavedData(), null);
    assert.deepEqual(files(p.savePlan()), { writes: [], deletes: [] });
    p.addChapter(1000, 2000, 'Intro');
    assert.ok(p.needsDefaultTrack);
    const t = p.ensureTrackForUnsavedData();
    assert.equal(t?.suffix, '');
    assert.equal(p.ensureTrackForUnsavedData(), null);
    const plan = p.savePlan();
    assert.deepEqual(plan.writes.map((w) => w.fileName), ['clip.funscript']);
    assert.equal(JSON.parse(plan.writes[0]!.text).metadata.chapters[0].name, 'Intro');
    p.markSaved(plan);
    assert.deepEqual(files(p.savePlan()), { writes: [], deletes: [] });
  });

  it('keeps metadata edited without a funscript (undoable) and hands it to the first one', () => {
    const p = FunscriptProject.load('clip.mp4', []);
    p.setMetadata([], { title: 'My clip', tags: ['a'] });
    assert.deepEqual(p.looseMetadata, { title: 'My clip', tags: ['a'] });
    assert.ok(p.needsDefaultTrack);
    p.undo();
    assert.deepEqual(p.looseMetadata, {});
    assert.equal(p.needsDefaultTrack, false);
    p.redo();
    p.ensureTrackForUnsavedData();
    const md = JSON.parse(p.savePlan().writes[0]!.text).metadata;
    assert.equal(md.title, 'My clip');
    assert.deepEqual(md.tags, ['a']);
  });

  it('a funscript added by the user also takes over the loose metadata', () => {
    const p = FunscriptProject.load('clip.mp4', []);
    p.setMetadata([], { creator: 'me' });
    const t = p.addTrack('roll');
    assert.equal(t.script.metadata.creator, 'me');
    assert.equal(p.needsDefaultTrack, false);
  });
});

describe('splitChapter', () => {
  it('splits at the given time in one undo step', () => {
    const p = FunscriptProject.load('v.mp4', []);
    p.addChapter(0, 1000, 'Intro');
    p.addChapter(1000, 3000, 'Main');
    const r = p.splitChapter(1, 2000, 50);
    assert.ok('parts' in r);
    assert.deepEqual(p.chapters.map((c) => [c.name, c.startMs, c.endMs]), [['Intro', 0, 1000], ['Main', 1000, 2000], ['Main (2)', 2000, 3000]]);
    assert.equal(p.history.undoLabel, 'Split chapter');
    p.undo();
    assert.deepEqual(p.chapters.map((c) => c.name), ['Intro', 'Main']);
  });

  it('refuses chapters shorter than twice the grid and keeps parts at least one grid long', () => {
    const p = FunscriptProject.load('v.mp4', []);
    p.addChapter(0, 99, 'Short');
    assert.deepEqual(p.splitChapter(0, 50, 50), { error: 'Chapter too short' });
    p.addChapter(1000, 2000, 'Long');
    assert.deepEqual(p.splitChapter(1, 2500, 50), { error: 'Current time is not inside the chapter' });
    p.splitChapter(1, 1010, 50);
    assert.deepEqual(p.chapters.slice(1).map((c) => [c.startMs, c.endMs]), [[1000, 1050], [1050, 2000]]);
  });
});

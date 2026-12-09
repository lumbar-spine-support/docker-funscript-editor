import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FunscriptProject, type SavePlan, ProjectError, Selection, masterDelta, type SnapSettings } from '@fse/funscript-core';

const snapOff: SnapSettings = { enabled: false, xGridMs: 50, yGrid: 5 };
const snapOn: SnapSettings = { enabled: true, xGridMs: 50, yGrid: 5 };

function script(actions: [number, number][], metadata: object = {}): string {
  return JSON.stringify({ version: '1.0', actions: actions.map(([at, pos]) => ({ at, pos })), metadata });
}

function load(): FunscriptProject {
  return FunscriptProject.load('video.mp4', [
    { fileName: 'video.funscript', suffix: '', text: script([[0, 0], [100, 100], [200, 0]]) },
    { fileName: 'video.roll.funscript', suffix: 'roll', text: script([[0, 50], [500, 50]]) },
  ]);
}

/** The file changes of a save plan (without its history mark). */
const files = (plan: SavePlan) => ({ writes: plan.writes, deletes: plan.deletes });
const sel = (id: string, ats: number[]) => new Map([[id, ats]]);

describe('FunscriptProject points', () => {
  it('inserts with snapping and rejects duplicates', () => {
    const p = load();
    const t = p.tracks[0]!;
    assert.deepEqual(p.insertPoint(t.id, 141, 47, snapOn), { at: 150, pos: 45 });
    assert.equal(p.insertPoint(t.id, 160, 10, snapOn), null, 'snaps onto existing 150');
    assert.equal(p.insertPoint(t.id, 100, 10, snapOff), null);
    assert.equal(t.script.actions.length, 4);
    assert.ok(p.isDirty);
    p.undo();
    assert.equal(t.script.actions.length, 3);
    assert.equal(p.isDirty, false);
    p.redo();
    assert.equal(t.script.actions.length, 4);
  });

  it('deletes across tracks in one undo step', () => {
    const p = load();
    const [a, b] = p.tracks;
    p.deletePoints(new Map([[a!.id, [0, 100]], [b!.id, [500]]]));
    assert.deepEqual(a!.script.actions, [{ at: 200, pos: 0 }]);
    assert.deepEqual(b!.script.actions, [{ at: 0, pos: 50 }]);
    p.undo();
    assert.equal(a!.script.actions.length, 3);
    assert.equal(b!.script.actions.length, 2);
  });

  it('moves selections rigidly, clamps and overwrites collisions', () => {
    const p = load();
    const t = p.tracks[0]!;
    // move 100 → 200 overwrites the unselected point at 200
    const moved = p.movePoints(sel(t.id, [100]), 100, 0);
    assert.deepEqual(moved.get(t.id), [200]);
    assert.deepEqual(t.script.actions, [{ at: 0, pos: 0 }, { at: 200, pos: 100 }]);
    p.undo();
    assert.deepEqual(t.script.actions, [{ at: 0, pos: 0 }, { at: 100, pos: 100 }, { at: 200, pos: 0 }]);
    // clamp: pos delta limited so the 100 point stays at max, shape preserved
    p.movePoints(sel(t.id, [0, 100]), -50, 30);
    assert.deepEqual(t.script.actions, [{ at: 0, pos: 0 }, { at: 100, pos: 100 }, { at: 200, pos: 0 }]);
  });

  it('master delta snaps the point under the cursor', () => {
    const d = masterDelta({ at: 130, pos: 42 }, 262, 61, snapOn, 100);
    assert.deepEqual(d, { dAt: 120, dPos: 18 });
  });

  it('snaps points to grid', () => {
    const p = FunscriptProject.load('v.mp4', [{ fileName: 'v.funscript', suffix: '', text: script([[12, 13], [61, 98]]) }]);
    const t = p.tracks[0]!;
    p.snapPoints(sel(t.id, [12, 61]), snapOn);
    assert.deepEqual(t.script.actions, [{ at: 0, pos: 15 }, { at: 50, pos: 100 }]);
  });

  it('cleans a span as one undo step', () => {
    const p = FunscriptProject.load('v.mp4', [{
      fileName: 'v.funscript', suffix: '', text: script([[0, 0], [100, 22], [200, 38], [300, 62], [400, 78], [500, 100]]),
    }]);
    const t = p.tracks[0]!;
    const before = t.script.actions.map((a) => ({ ...a }));
    p.cleanPoints(sel(t.id, [100, 400]), { epsilon: 5 });
    assert.equal(t.script.actions.length, 6);
    assert.deepEqual(t.script.actions[0], before[0]);
    assert.deepEqual(t.script.actions[5], before[5]);
    p.undo();
    assert.deepEqual(t.script.actions, before);
  });
});

describe('FunscriptProject tracks & saving', () => {
  it('adds, renames and removes tracks producing the right save plan', () => {
    const p = load();
    assert.deepEqual(files(p.savePlan()), { writes: [], deletes: [] }, 'unchanged after normalization');
    assert.throws(() => p.addTrack('roll'), ProjectError);
    assert.throws(() => p.addTrack('a/b'), ProjectError);
    assert.equal(((q) => q.fileNameOf(q.addTrack('vibrator.cock')))(load()), 'video.vibrator.cock.funscript');
    const twist = p.addTrack('twist');
    p.renameTrack(p.tracks.find((t) => t.suffix === 'roll')!.id, 'pitch');
    p.removeTracks([p.tracks.find((t) => t.suffix === '')!.id]);
    const plan = p.savePlan();
    assert.deepEqual(plan.writes.map((w) => w.fileName).sort(), ['video.pitch.funscript', 'video.twist.funscript']);
    assert.deepEqual(plan.deletes.sort(), ['video.funscript', 'video.roll.funscript']);
    p.markSaved(plan);
    assert.equal(p.isDirty, false);
    assert.deepEqual(files(p.savePlan()), { writes: [], deletes: [] });
    assert.ok(twist.id);
  });

  it('clones a track after its source as one undo step', () => {
    const p = load();
    const src = p.tracks.find((t) => t.suffix === 'roll')!;
    const copy = p.cloneTrack(src.id, 'roll.copy');
    assert.equal(p.tracks.indexOf(copy), p.tracks.indexOf(src) + 1);
    assert.deepEqual(copy.script.actions, src.script.actions);
    assert.notEqual(copy.script.actions, src.script.actions);
    assert.throws(() => p.cloneTrack(src.id, 'roll'), ProjectError);
    assert.deepEqual(p.savePlan().writes.map((w) => w.fileName), ['video.roll.copy.funscript']);
    p.undo();
    assert.ok(!p.tracks.includes(copy));
  });

  it('fills the gap between two points on the X grid as one undo step', () => {
    const p = load();
    const t = p.addTrack('fill');
    p.pastePoints(t.id, [{ at: 0, pos: 0 }, { at: 90, pos: 30 }, { at: 200, pos: 100 }], 1030);
    const before = t.script.actions.map((a) => ({ ...a }));
    const ats = p.fillPoints(t.id, 1230, 1030, 50);
    assert.deepEqual(ats, [1030, 1050, 1100, 1150, 1200, 1230]);
    assert.deepEqual(t.script.actions.map((a) => a.pos), [0, 10, 35, 60, 85, 100], 'interpolated, the point in the gap replaced');
    assert.deepEqual(p.fillPoints(t.id, 1200, 1230, 50), [], 'no grid step in between');
    p.undo();
    assert.deepEqual(t.script.actions, before);
  });

  it('inverts selected points within the range as one undo step', () => {
    const p = load();
    const [main, roll] = p.tracks;
    p.maxPos = 90;
    p.invertPoints(new Map([[main!.id, [0, 100]], [roll!.id, [0]]]));
    assert.deepEqual(main!.script.actions, [{ at: 0, pos: 90 }, { at: 100, pos: 0 }, { at: 200, pos: 0 }]);
    assert.deepEqual(roll!.script.actions, [{ at: 0, pos: 40 }, { at: 500, pos: 50 }]);
    p.undo();
    assert.deepEqual(main!.script.actions, [{ at: 0, pos: 0 }, { at: 100, pos: 100 }, { at: 200, pos: 0 }]);
    assert.deepEqual(roll!.script.actions, [{ at: 0, pos: 50 }, { at: 500, pos: 50 }]);
  });

  it('recovers a snapshot on top of the files on disk', () => {
    const disk = [
      { fileName: 'video.funscript', suffix: '', text: script([[0, 0], [100, 100], [200, 0]]) },
      { fileName: 'video.roll.funscript', suffix: 'roll', text: script([[0, 50], [500, 50]]) },
    ];
    const p = FunscriptProject.load('video.mp4', disk);
    p.insertPoint(p.tracks[0]!.id, 300, 70, snapOff);
    p.renameTrack(p.tracks[1]!.id, 'pitch');
    const snap = p.snapshot();
    const r = FunscriptProject.recover('video.mp4', snap, disk);
    assert.equal(r.isDirty, true);
    assert.deepEqual(r.tracks[0]!.script.actions.at(-1), { at: 300, pos: 70 });
    const plan = r.savePlan();
    assert.deepEqual(plan.writes.map((w) => w.fileName).sort(), ['video.funscript', 'video.pitch.funscript']);
    assert.deepEqual(plan.deletes, ['video.roll.funscript']);
    r.markSaved(plan);
    assert.equal(r.isDirty, false);
    // a snapshot equal to the disk state has nothing to restore
    assert.deepEqual(files(FunscriptProject.recover('video.mp4', FunscriptProject.load('video.mp4', disk).snapshot(), disk).savePlan()), { writes: [], deletes: [] });
  });

  it('keeps edits made while a save is in flight dirty', () => {
    const p = load();
    const id = p.tracks[0]!.id;
    p.insertPoint(id, 5000, 50, snapOff);
    const plan = p.savePlan();
    p.insertPoint(id, 6000, 60, snapOff); // edited while the writes are awaited
    p.markSaved(plan);
    assert.equal(p.isDirty, true);
    assert.deepEqual(p.savePlan().writes.map((w) => w.fileName), ['video.funscript']);
    p.markSaved(p.savePlan());
    assert.equal(p.isDirty, false);
  });

  it('undoing a delete cancels the pending file deletion', () => {
    const p = load();
    p.removeTracks([p.tracks[1]!.id]);
    assert.deepEqual(p.savePlan().deletes, ['video.roll.funscript']);
    p.undo();
    assert.deepEqual(files(p.savePlan()), { writes: [], deletes: [] });
  });

  it('merges chapters from all scripts and writes them to all', () => {
    const ch = (name: string, s: string, e: string) => ({ name, startTime: s, endTime: e });
    const p = FunscriptProject.load('v.mp4', [
      { fileName: 'v.funscript', suffix: '', text: script([], { chapters: [ch('Intro', '00:00:00.000', '00:00:10.000')] }) },
      { fileName: 'v.x.funscript', suffix: 'x', text: script([], { chapters: [ch('Intro', '00:00:00.000', '00:00:10.000'), ch('Main', '00:00:10.000', '00:01:00.000')] }) },
    ]);
    assert.deepEqual(p.chapters.map((c) => c.name), ['Intro', 'Main']);
    assert.equal(p.chaptersEnd, 60_000);
    p.updateChapter(1, { name: 'Body' });
    p.addChapter(60_000, 90_000);
    const plan = p.savePlan();
    assert.equal(plan.writes.length, 2);
    for (const w of plan.writes) {
      const chapters = JSON.parse(w.text).metadata.chapters;
      assert.deepEqual(chapters.map((c: { name: string }) => c.name), ['Intro', 'Body', 'Chapter 3']);
      assert.equal(chapters[2].endTime, '00:01:30.000');
    }
    p.removeChapter(0);
    p.removeChapter(0);
    p.removeChapter(0);
    for (const w of p.savePlan().writes) assert.equal(JSON.parse(w.text).metadata.chapters, undefined);
  });

  it('edits metadata with undo', () => {
    const p = load();
    const ids = p.tracks.map((t) => t.id);
    p.setMetadata(ids, { title: 'Hello', tags: ['a'] });
    assert.equal(p.tracks[1]!.script.metadata.title, 'Hello');
    p.setMetadata([ids[0]!], { title: undefined });
    assert.equal('title' in p.tracks[0]!.script.metadata, false);
    p.undo();
    p.undo();
    assert.equal(p.tracks[0]!.script.metadata.title, undefined);
    assert.equal(p.isDirty, false);
  });
});

describe('Selection', () => {
  it('remove deselects only the given points (Ctrl+click / Ctrl+drag)', () => {
    const s = new Selection();
    s.set('a', [100, 200, 300]);
    s.set('b', [50], true);
    let emits = 0;
    s.subscribe(() => emits++);
    s.remove('a', [200]);
    assert.deepEqual([...s.get('a')], [100, 300]);
    assert.deepEqual([...s.get('b')], [50]);
    s.remove('a', [999]);
    s.remove('c', [1]);
    assert.equal(emits, 1);
    const actions = [{ at: 100, pos: 10 }, { at: 200, pos: 50 }, { at: 300, pos: 90 }];
    s.remove('a', Selection.inBox(actions, 0, 400, 80, 100));
    assert.deepEqual([...s.get('a')], [100]);
  });
  it('click, shift-click, box and prune', () => {
    const s = new Selection();
    s.click('a', 100, false);
    s.click('a', 200, true);
    s.click('a', 100, true);
    assert.deepEqual([...s.get('a')], [200]);
    s.box('b', [{ at: 0, pos: 0 }, { at: 50, pos: 50 }, { at: 100, pos: 90 }], 0, 120, 40, 100, true);
    assert.deepEqual([...s.get('b')], [50, 100]);
    assert.equal(s.size, 3);
    s.prune('b', [{ at: 50, pos: 50 }]);
    assert.deepEqual([...s.get('b')], [50]);
    s.clear();
    assert.ok(s.isEmpty());
  });
});

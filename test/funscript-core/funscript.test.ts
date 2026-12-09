import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FunscriptParseError,
  formatTimestamp,
  parseFunscript,
  parseTimestamp,
  positionAt,
  serializeFunscript,
  visibleRange,
  nearestAction,
} from '@fse/funscript-core';

describe('parse/serialize', () => {
  it('sorts, dedupes and rounds actions', () => {
    const s = parseFunscript('{"actions":[{"at":200.4,"pos":10},{"at":100,"pos":5},{"at":200,"pos":20},{"at":-5,"pos":1},{"at":"x","pos":1}]}');
    assert.deepEqual(s.actions, [{ at: 100, pos: 5 }, { at: 200, pos: 20 }]);
  });

  it('preserves unknown top-level keys and key order', () => {
    const text = JSON.stringify({ version: '1.0', axes: [{ id: 'R1', actions: [] }], inverted: true, range: 90, actions: [{ at: 0, pos: 1 }], metadata: { title: 'x', custom: { a: 1 } } });
    const out = JSON.parse(serializeFunscript(parseFunscript(text)));
    assert.deepEqual(Object.keys(out), ['version', 'axes', 'inverted', 'range', 'actions', 'metadata']);
    assert.deepEqual(out.axes, [{ id: 'R1', actions: [] }]);
    assert.equal(out.inverted, true);
    assert.equal(out.range, 90);
    assert.deepEqual(out.metadata.custom, { a: 1 });
  });

  it('round-trips byte-identically once normalized', () => {
    const once = serializeFunscript(parseFunscript('{"version":"1.0","actions":[{"at":0,"pos":0},{"at":500,"pos":100}],"metadata":{}}'));
    assert.equal(serializeFunscript(parseFunscript(once)), once);
    assert.match(once, /\n {4}\{"at":500,"pos":100\}\n/);
  });

  it('rejects invalid input', () => {
    assert.throws(() => parseFunscript('nope'), FunscriptParseError);
    assert.throws(() => parseFunscript('[]'), FunscriptParseError);
    assert.throws(() => parseFunscript('{"actions":{}}'), FunscriptParseError);
  });
});

describe('time', () => {
  it('formats and parses timestamps', () => {
    assert.equal(formatTimestamp(3_723_045), '01:02:03.045');
    assert.equal(parseTimestamp('01:02:03.045'), 3_723_045);
    assert.equal(parseTimestamp('02:03.5'), 123_500);
    assert.equal(parseTimestamp('7'), 7000);
    assert.ok(Number.isNaN(parseTimestamp('1:x')));
  });
});

describe('search', () => {
  const actions = [{ at: 0, pos: 0 }, { at: 100, pos: 100 }, { at: 200, pos: 0 }, { at: 300, pos: 50 }];
  it('interpolates position', () => {
    assert.equal(positionAt(actions, 50), 50);
    assert.equal(positionAt(actions, 1000), 50);
    assert.ok(Number.isNaN(positionAt([], 0)));
  });
  it('visible range includes one neighbour each side', () => {
    assert.deepEqual(visibleRange(actions, 150, 160), [1, 3]);
    assert.deepEqual(visibleRange(actions, -10, 1000), [0, 4]);
  });
  it('nearest action', () => {
    assert.equal(nearestAction(actions, 140)!.at, 100);
    assert.equal(nearestAction(actions, 160)!.at, 200);
  });
});

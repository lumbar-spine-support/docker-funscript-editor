import { DEFAULT_MAX_POS, type Action, type FunscriptMetadata } from './types.ts';

/**
 * In-memory funscript. Only `actions` and `metadata` are interpreted; every other
 * top-level key is preserved verbatim (including key order) so saving never drops data.
 */
export class Funscript {
  actions: Action[];
  metadata: FunscriptMetadata;
  /** Unknown / passthrough top-level keys (version, inverted, range, axes, …). */
  extra: Record<string, unknown>;
  /** Top-level key order of the source file, used on serialize. */
  keyOrder: string[];

  constructor(init: Partial<Pick<Funscript, 'actions' | 'metadata' | 'extra' | 'keyOrder'>> = {}) {
    this.actions = init.actions ?? [];
    this.metadata = init.metadata ?? {};
    this.extra = init.extra ?? { version: '1.0', inverted: false, range: DEFAULT_MAX_POS };
    this.keyOrder = init.keyOrder ?? ['version', 'inverted', 'range', 'metadata', 'actions'];
  }

  clone(): Funscript {
    return new Funscript({
      actions: this.actions.map((a) => ({ ...a })),
      metadata: structuredClone(this.metadata),
      extra: structuredClone(this.extra),
      keyOrder: [...this.keyOrder],
    });
  }
}

export class FunscriptParseError extends Error {
  override name = 'FunscriptParseError';
}

/** Normalize a list of raw actions: integer ms, numeric pos, sorted, unique `at` (last wins). */
export function normalizeActions(raw: readonly { at: unknown; pos: unknown }[]): Action[] {
  const byAt = new Map<number, number>();
  for (const a of raw) {
    const at = Math.round(Number(a.at));
    const pos = Number(a.pos);
    if (!Number.isFinite(at) || !Number.isFinite(pos) || at < 0) continue;
    byAt.set(at, pos);
  }
  return [...byAt.entries()].sort((x, y) => x[0] - y[0]).map(([at, pos]) => ({ at, pos }));
}

export function parseFunscript(text: string): Funscript {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new FunscriptParseError(`Invalid JSON: ${(err as Error).message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new FunscriptParseError('Funscript must be a JSON object');
  }
  const obj = data as Record<string, unknown>;
  const rawActions = obj.actions ?? [];
  if (!Array.isArray(rawActions)) throw new FunscriptParseError('"actions" must be an array');
  const metadata = obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
    ? (obj.metadata as FunscriptMetadata)
    : {};
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k !== 'actions' && k !== 'metadata') extra[k] = v;
  }
  const keyOrder = Object.keys(obj);
  if (!keyOrder.includes('metadata')) keyOrder.push('metadata');
  if (!keyOrder.includes('actions')) keyOrder.push('actions');
  return new Funscript({
    actions: normalizeActions(rawActions as { at: unknown; pos: unknown }[]),
    metadata,
    extra,
    keyOrder,
  });
}

const ACTIONS_PLACEHOLDER = '"__FSE_ACTIONS__"';

/**
 * Serialize with 2-space indentation, but one compact `{"at":…,"pos":…}` per line
 * for actions so large scripts stay diffable and reasonably small.
 */
export function serializeFunscript(script: Funscript): string {
  const out: Record<string, unknown> = {};
  const keys = [...script.keyOrder];
  for (const k of Object.keys(script.extra)) if (!keys.includes(k)) keys.push(k);
  for (const k of keys) {
    if (k === 'actions') out[k] = '__FSE_ACTIONS__';
    else if (k === 'metadata') {
      if (Object.keys(script.metadata).length > 0 || script.keyOrder.includes('metadata')) out[k] = script.metadata;
    } else if (k in script.extra) out[k] = script.extra[k];
  }
  const json = JSON.stringify(out, null, 2);
  const actions = script.actions.length === 0
    ? '[]'
    : `[\n${script.actions.map((a) => `    {"at":${Math.round(a.at)},"pos":${roundPos(a.pos)}}`).join(',\n')}\n  ]`;
  return `${json.replace(ACTIONS_PLACEHOLDER, actions)}\n`;
}

function roundPos(pos: number): number {
  return Math.round(pos * 100) / 100;
}

/** The script's declared range (max position), falling back to 100. */
export function scriptRange(script: Funscript): number {
  const r = Number(script.extra.range);
  return Number.isFinite(r) && r > 0 ? r : DEFAULT_MAX_POS;
}

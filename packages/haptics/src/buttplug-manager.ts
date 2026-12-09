import {
  ButtplugBrowserWebsocketClientConnector,
  ButtplugClient,
  DeviceOutputCommand,
  OutputType,
  type ButtplugClientDevice,
  type IButtplugClientDeviceFeature,
} from 'buttplug';
import { clamp01, readJson, writeJson } from './storage.ts';
import type { ConnectionState, DeviceFeature, FeatureKind, HapticDeviceInfo, StrokerRange } from './types.ts';

// Ported from HAPPY (jellyfin-haptic-player) src/client/components/haptic/buttplugClient.ts,
// simplified: a "channel" here is the suffix of a funscript track.

const ASSIGNMENTS_KEY = 'fse-feature-assignments';
const STRENGTHS_KEY = 'fse-device-strengths';
const STROKER_RANGES_KEY = 'fse-stroker-ranges';

const UNSUPPORTED: ReadonlySet<OutputType> = new Set([OutputType.Temperature, OutputType.Led, OutputType.Spray]);

const ICONS: Partial<Record<OutputType, string>> = {
  [OutputType.Vibrate]: 'bi-phone-vibrate',
  [OutputType.Rotate]: 'bi-arrow-repeat',
  [OutputType.HwPositionWithDuration]: 'bi-arrows-vertical',
  [OutputType.Oscillate]: 'bi-water',
  [OutputType.Constrict]: 'bi-arrows-angle-contract',
  [OutputType.Inflate]: 'bi-arrows-angle-expand',
  [OutputType.Temperature]: 'bi-thermometer-half',
  [OutputType.Led]: 'bi-lightbulb-fill',
  [OutputType.Spray]: 'bi-droplet-fill',
};

interface BpFeature extends DeviceFeature {
  output: OutputType;
  range: readonly [number, number];
  durationRange?: readonly [number, number] | undefined;
  source: IButtplugClientDeviceFeature;
}

type Listener<T> = (value: T) => void;

class Emitter<T> {
  private ls = new Set<Listener<T>>();
  on(l: Listener<T>): () => void {
    this.ls.add(l);
    return () => this.ls.delete(l);
  }
  emit(v: T): void {
    for (const l of this.ls) l(v);
  }
}

/**
 * Intiface Central connection plus feature → funscript track assignment.
 * Assignments are keyed by track suffix ('' = main script) and persisted in
 * localStorage, so they carry across media files.
 */
export class ButtplugManager {
  private client: ButtplugClient | null = null;
  private _state: ConnectionState = 'disconnected';
  private _error = '';
  private readonly stateChanged = new Emitter<ConnectionState>();
  private readonly devicesChanged = new Emitter<HapticDeviceInfo[]>();
  private readonly assignmentsChanged = new Emitter<void>();
  private readonly assignments: Map<string, string>;
  private readonly strengths: Map<string, number>;
  private readonly strokerRanges: Map<string, StrokerRange>;
  private featureCache = new Map<ButtplugClientDevice, BpFeature[]>();
  private lastSent = new Map<string, number>();
  private lastSendAt = new Map<ButtplugClientDevice, number>();

  constructor(readonly clientName = 'Funscript Editor') {
    this.assignments = new Map(Object.entries(readJson<Record<string, string>>(ASSIGNMENTS_KEY, {})));
    this.strengths = new Map(Object.entries(readJson<Record<string, number>>(STRENGTHS_KEY, {})));
    this.strokerRanges = new Map(Object.entries(readJson<Record<string, StrokerRange>>(STROKER_RANGES_KEY, {})));
  }

  get state(): ConnectionState {
    return this._state;
  }

  get lastError(): string {
    return this._error;
  }

  onStateChange(l: Listener<ConnectionState>): () => void {
    return this.stateChanged.on(l);
  }

  onDevicesChange(l: Listener<HapticDeviceInfo[]>): () => void {
    return this.devicesChanged.on(l);
  }

  onAssignmentsChange(l: Listener<void>): () => void {
    return this.assignmentsChanged.on(l);
  }

  async connect(address: string): Promise<void> {
    if (this._state === 'connecting' || this._state === 'connected') return;
    this.setState('connecting');
    try {
      const client = new ButtplugClient(this.clientName);
      client.addListener('deviceadded', () => this.emitDevices());
      client.addListener('deviceremoved', () => this.emitDevices());
      client.addListener('disconnect', () => this.setState('disconnected'));
      this.client = client;
      await client.connect(new ButtplugBrowserWebsocketClientConnector(address));
      this.setState('connected');
      this.emitDevices();
      await client.startScanning();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
      this.client = null;
      this.setState('error');
    }
  }

  async disconnect(): Promise<void> {
    const c = this.client;
    this.client = null;
    if (c?.connected) await c.disconnect().catch(() => undefined);
    this.setState('disconnected');
    this.devicesChanged.emit([]);
  }

  async startScanning(): Promise<void> {
    await this.client?.startScanning().catch(() => undefined);
  }

  get devices(): HapticDeviceInfo[] {
    return this.connectedDevices().map((d) => ({
      name: d.name,
      displayName: d.displayName || d.name,
      features: this.featuresOf(d).map(({ id, deviceName, kind, index, descriptor, label, icon, unsupported }) => ({
        id, deviceName, kind, index, descriptor, label, icon, unsupported,
      })),
    }));
  }

  // ------------------------------------------------------------ assignment

  /** Track suffix assigned to a feature, or null. */
  getAssignment(featureId: string): string | null {
    return this.assignments.get(featureId) ?? null;
  }

  setAssignment(featureId: string, suffix: string | null): void {
    if (suffix === null) this.assignments.delete(featureId);
    else this.assignments.set(featureId, suffix);
    writeJson(ASSIGNMENTS_KEY, Object.fromEntries(this.assignments));
    this.assignmentsChanged.emit();
  }

  /** Feature ids (connected or not) assigned to a suffix. */
  assignedFeatures(suffix: string): string[] {
    return [...this.assignments].filter(([, s]) => s === suffix).map(([id]) => id);
  }

  getStrength(deviceName: string): number {
    return this.strengths.get(deviceName) ?? 1;
  }

  setStrength(deviceName: string, v: number): void {
    this.strengths.set(deviceName, clamp01(v));
    writeJson(STRENGTHS_KEY, Object.fromEntries(this.strengths));
  }

  getStrokerRange(deviceName: string): StrokerRange {
    return this.strokerRanges.get(deviceName) ?? { min: 0, max: 1 };
  }

  setStrokerRange(deviceName: string, r: StrokerRange): void {
    this.strokerRanges.set(deviceName, { min: clamp01(r.min), max: clamp01(r.max) });
    writeJson(STROKER_RANGES_KEY, Object.fromEntries(this.strokerRanges));
  }

  /** Whether any connected linear actuator is assigned to the suffix. */
  hasKind(suffix: string, kind: FeatureKind): boolean {
    return this.resolve(suffix).some((r) => r.feature.kind === kind);
  }

  // ------------------------------------------------------------ output

  /** Continuous output (vibrate / rotate / oscillate …) with intensity 0..1. */
  sendContinuous(suffix: string, intensity: number): void {
    if (this._state !== 'connected') return;
    const now = performance.now();
    for (const { device, feature } of this.resolve(suffix)) {
      if (feature.kind === 'linear') continue;
      const gap = device.messageTimingGap ?? 0;
      if (gap > 0 && now - (this.lastSendAt.get(device) ?? -Infinity) < gap) continue;
      const strength = this.getStrength(device.name);
      const [min] = feature.range;
      // signed ranges (e.g. rotation direction): 0..1 maps onto the positive half only
      const target = clamp01(intensity) * strength;
      const percent = min < 0 ? (target + 1) / 2 : target;
      const steps = Math.ceil(feature.range[0] + (feature.range[1] - feature.range[0]) * percent);
      if (this.lastSent.get(feature.id) === steps) continue;
      this.lastSent.set(feature.id, steps);
      this.lastSendAt.set(device, now);
      void feature.source.runOutput(DeviceOutputCommand.createPercent(feature.output, percent))
        .catch((err: unknown) => console.debug('[buttplug] output failed', err));
    }
  }

  /** Timed move for linear (stroker) actuators. Position 0..1. */
  sendLinear(suffix: string, position: number, durationMs: number): void {
    if (this._state !== 'connected') return;
    const duration = Math.max(1, Math.round(durationMs));
    for (const { device, feature } of this.resolve(suffix)) {
      if (feature.kind !== 'linear') continue;
      const { min, max } = this.getStrokerRange(device.name);
      const scaled = min + clamp01(position) * (max - min);
      const [dMin, dMax] = feature.durationRange ?? [duration, duration];
      const clamped = Math.min(dMax, Math.max(dMin, duration));
      void feature.source
        .runOutput(DeviceOutputCommand.createPercent(OutputType.HwPositionWithDuration, scaled, clamped))
        .catch((err: unknown) => console.debug('[buttplug] linear failed', err));
    }
  }

  async stopAll(): Promise<void> {
    this.lastSent.clear();
    if (this._state !== 'connected' || !this.client) return;
    await this.client.stopAllDevices().catch(() => undefined);
  }

  // ------------------------------------------------------------ internals

  private resolve(suffix: string): { device: ButtplugClientDevice; feature: BpFeature }[] {
    const out: { device: ButtplugClientDevice; feature: BpFeature }[] = [];
    for (const device of this.connectedDevices()) {
      for (const feature of this.featuresOf(device)) {
        if (!feature.unsupported && this.assignments.get(feature.id) === suffix) out.push({ device, feature });
      }
    }
    return out;
  }

  private featuresOf(device: ButtplugClientDevice): BpFeature[] {
    let f = this.featureCache.get(device);
    if (!f) {
      f = buildFeatures(device);
      this.featureCache.set(device, f);
    }
    return f;
  }

  private connectedDevices(): ButtplugClientDevice[] {
    if (!this.client?.connected) return [];
    return [...this.client.devices.values()];
  }

  private emitDevices(): void {
    this.featureCache.clear();
    this.lastSent.clear();
    this.lastSendAt.clear();
    this.devicesChanged.emit(this.devices);
  }

  private setState(s: ConnectionState): void {
    this._state = s;
    if (s !== 'connected') {
      this.featureCache.clear();
      this.lastSent.clear();
    }
    if (s !== 'error') this._error = '';
    this.stateChanged.emit(s);
  }
}

function buildFeatures(device: ButtplugClientDevice): BpFeature[] {
  const out: BpFeature[] = [];
  const counts = new Map<string, number>();
  for (const source of device.features.values()) {
    for (const output of source.outputs.values()) {
      const kind = outputKind(output.type);
      if (!kind) continue;
      const name = outputLabel(output.type);
      const n = (counts.get(name) ?? 0) + 1;
      counts.set(name, n);
      out.push({
        id: `${device.name}#${kind}#${source.index}`,
        deviceName: device.name,
        kind,
        index: source.index,
        descriptor: source.featureDescriptor,
        label: n > 1 ? `${name} ${n}` : name,
        icon: ICONS[output.type] ?? 'bi-cpu',
        unsupported: UNSUPPORTED.has(output.type),
        output: output.type,
        range: output.valueRange,
        durationRange: output.durationRange,
        source,
      });
    }
  }
  return out;
}

function outputKind(type: OutputType): FeatureKind | null {
  if (type === OutputType.Rotate) return 'rotate';
  if (type === OutputType.HwPositionWithDuration) return 'linear';
  return type === OutputType.Position ? null : 'scalar';
}

function outputLabel(type: OutputType): string {
  switch (type) {
    case OutputType.HwPositionWithDuration:
      return 'Stroker';
    case OutputType.Led:
      return 'LED';
    default:
      return String(type);
  }
}

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error';

/** How a single actuator is driven. */
export type FeatureKind = 'scalar' | 'rotate' | 'linear';

/** One individually addressable actuator of a device. */
export interface DeviceFeature {
  /** Stable identity across reconnects: device name + kind + feature index. */
  id: string;
  deviceName: string;
  kind: FeatureKind;
  index: number;
  /** Device reported descriptor (e.g. "Vibrator 1"). */
  descriptor: string;
  /** Human label, e.g. "Vibrate", "Stroker", "Rotate 2". */
  label: string;
  /** bootstrap-icons class. */
  icon: string;
  /** Visible but cannot be assigned (LED, temperature, …). */
  unsupported: boolean;
}

export interface HapticDeviceInfo {
  /** Stable key (device name). */
  name: string;
  displayName: string;
  features: DeviceFeature[];
}

export interface StrokerRange {
  min: number;
  max: number;
}

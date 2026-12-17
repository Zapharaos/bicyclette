// Web Bluetooth: a FTMS smart trainer (power, cadence, sim slope) and a heart-rate broadcaster.
// Minimal typings: the DOM lib has none for Web Bluetooth and we use only these calls.
interface GattCharacteristic extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<GattCharacteristic>;
  writeValueWithResponse(v: BufferSource): Promise<void>;
}
interface GattService {
  getCharacteristic(uuid: number): Promise<GattCharacteristic>;
}
interface BluetoothDevice extends EventTarget {
  name?: string;
  gatt?: { connect(): Promise<{ getPrimaryService(uuid: number): Promise<GattService> }>; disconnect(): void };
}
interface Bluetooth {
  requestDevice(o: { filters: { services: number[] }[] }): Promise<BluetoothDevice>;
}

const FTMS = 0x1826;
const BIKE_DATA = 0x2ad2;
const CONTROL_POINT = 0x2ad9;
const HEART_RATE = 0x180d;
const HR_MEASUREMENT = 0x2a37;

export const bluetoothAvailable = () => 'bluetooth' in navigator;
const bluetooth = () => (navigator as unknown as { bluetooth: Bluetooth }).bluetooth;

export interface BikeData {
  power?: number;
  cadence?: number;
  heartRate?: number;
}

/** Indoor Bike Data (FTMS 4.9): a flags word, then only the fields it announces, in order. */
export function parseBikeData(v: DataView): BikeData {
  const flags = v.getUint16(0, true);
  const out: BikeData = {};
  let o = 2;
  if (!(flags & 0x1)) o += 2; // instantaneous speed (present when bit 0 is clear)
  if (flags & 0x2) o += 2; // average speed
  if (flags & 0x4) { out.cadence = v.getUint16(o, true) / 2; o += 2; }
  if (flags & 0x8) o += 2; // average cadence
  if (flags & 0x10) o += 3; // total distance
  if (flags & 0x20) o += 2; // resistance level
  if (flags & 0x40) { out.power = v.getInt16(o, true); o += 2; }
  if (flags & 0x80) o += 2; // average power
  if (flags & 0x100) o += 5; // expended energy
  if (flags & 0x200) out.heartRate = v.getUint8(o);
  return out;
}

/** Heart Rate Measurement: 8- or 16-bit bpm after the flags byte. */
export function parseHeartRate(v: DataView): number {
  return v.getUint8(0) & 0x1 ? v.getUint16(1, true) : v.getUint8(1);
}

async function listen(c: GattCharacteristic, onValue: (v: DataView) => void): Promise<void> {
  c.addEventListener('characteristicvaluechanged', () => c.value && onValue(c.value));
  await c.startNotifications();
}

export interface Trainer {
  name: string;
  /** Ask for a slope in %; writes are queued, one at a time, as GATT wants. */
  setGrade(grade: number): void;
  disconnect(): void;
}

export async function connectTrainer(onData: (d: BikeData) => void, onGone: () => void): Promise<Trainer> {
  const device = await bluetooth().requestDevice({ filters: [{ services: [FTMS] }] });
  device.addEventListener('gattserverdisconnected', onGone);
  const ftms = await (await device.gatt!.connect()).getPrimaryService(FTMS);
  await listen(await ftms.getCharacteristic(BIKE_DATA), (v) => onData(parseBikeData(v)));
  const cp = await ftms.getCharacteristic(CONTROL_POINT);
  await cp.startNotifications(); // the control point answers by indication; it refuses writes until they are on
  await cp.writeValueWithResponse(Uint8Array.of(0x00)); // request control
  await cp.writeValueWithResponse(Uint8Array.of(0x07)); // start or resume
  let queue = Promise.resolve();
  return {
    name: device.name ?? 'Trainer',
    setGrade(grade) {
      const msg = new DataView(new ArrayBuffer(7));
      msg.setUint8(0, 0x11); // set indoor bike simulation parameters
      msg.setInt16(1, 0, true); // wind speed, 0.001 m/s
      msg.setInt16(3, Math.round(grade * 100), true); // grade, 0.01 %
      msg.setUint8(5, 40); // Crr 0.004, unit 0.0001
      msg.setUint8(6, 51); // CdA·ρ ≈ 0.51 kg/m, unit 0.01
      queue = queue.then(() => cp.writeValueWithResponse(msg.buffer)).catch(() => undefined);
    },
    disconnect: () => device.gatt?.disconnect(),
  };
}

export async function connectHeartRate(onBpm: (bpm: number) => void, onGone: () => void): Promise<{ name: string; disconnect(): void }> {
  const device = await bluetooth().requestDevice({ filters: [{ services: [HEART_RATE] }] });
  device.addEventListener('gattserverdisconnected', onGone);
  const hr = await (await device.gatt!.connect()).getPrimaryService(HEART_RATE);
  await listen(await hr.getCharacteristic(HR_MEASUREMENT), (v) => onBpm(parseHeartRate(v)));
  return { name: device.name ?? 'Heart rate', disconnect: () => device.gatt?.disconnect() };
}

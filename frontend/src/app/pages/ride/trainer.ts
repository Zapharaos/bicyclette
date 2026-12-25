import { Injectable, signal } from '@angular/core';

// Web Bluetooth: a smart trainer (FTMS: power, cadence, sim slope; or a plain Cycling Power trainer)
// a heart-rate strap and a cadence sensor. Shared app-wide so a device paired on the Ride page stays paired in the ride.
// Minimal typings: the DOM lib has none for Web Bluetooth and we use only these calls.
interface GattCharacteristic extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<GattCharacteristic>;
  writeValueWithResponse(v: BufferSource): Promise<void>;
}
interface GattService {
  uuid: string;
  getCharacteristic(uuid: number): Promise<GattCharacteristic>;
}
interface BluetoothDevice extends EventTarget {
  name?: string;
  gatt?: { connect(): Promise<{ getPrimaryServices(): Promise<GattService[]> }>; disconnect(): void };
}
interface Bluetooth {
  requestDevice(o: { filters: { services: number[] }[]; optionalServices?: number[] }): Promise<BluetoothDevice>;
}

const FTMS = 0x1826;
const BIKE_DATA = 0x2ad2;
const CONTROL_POINT = 0x2ad9;
const CYCLING_POWER = 0x1818;
const POWER_MEASUREMENT = 0x2a63;
const HEART_RATE = 0x180d;
const HR_MEASUREMENT = 0x2a37;
const SPEED_CADENCE = 0x1816;
const CSC_MEASUREMENT = 0x2a5b;
const uuid = (n: number) => `0000${n.toString(16)}-0000-1000-8000-00805f9b34fb`;
/** Seconds between tries after a signal drop; then we give up. */
const RETRY_S = [1, 2, 4, 8, 16];
/** No pedal stroke for this long means the rider stopped: crank events only come with a turn. */
const CRANK_IDLE_MS = 3000;

export const bluetoothAvailable = () => typeof navigator !== 'undefined' && 'bluetooth' in navigator;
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

export interface CrankEvent {
  /** Cumulative crank revolutions, wraps at 2^16. */
  revs: number;
  /** Last crank event time in 1/1024 s, wraps at 2^16. */
  time: number;
}

/** Cycling Power Measurement (CPS 3.2): power, then optional fields; crank data gives cadence. */
export function parseCyclingPower(v: DataView): { power: number; crank?: CrankEvent } {
  const flags = v.getUint16(0, true);
  const power = v.getInt16(2, true);
  let o = 4;
  if (flags & 0x1) o += 1; // pedal power balance
  if (flags & 0x4) o += 2; // accumulated torque
  if (flags & 0x10) o += 6; // wheel revolutions and event time
  if (!(flags & 0x20)) return { power };
  return { power, crank: { revs: v.getUint16(o, true), time: v.getUint16(o + 2, true) } };
}

/** CSC Measurement (CSCP 3.1): crank data, absent when a combined sensor is in speed mode. */
export function parseSpeedCadence(v: DataView): CrankEvent | undefined {
  const flags = v.getUint8(0);
  if (!(flags & 0x2)) return undefined;
  const o = flags & 0x1 ? 7 : 1; // wheel revolutions and event time come first
  return { revs: v.getUint16(o, true), time: v.getUint16(o + 2, true) };
}

/** rpm between two crank events, across counter wrap; undefined when no new stroke came in. */
export function cadenceBetween(a: CrankEvent, b: CrankEvent): number | undefined {
  const dt = (b.time - a.time) & 0xffff;
  if (!dt) return undefined;
  return Math.round((((b.revs - a.revs) & 0xffff) * 60 * 1024) / dt);
}

export type SensorKind = 'trainer' | 'hr' | 'cadence';
/** connecting covers both the first pairing and retries after a drop. */
export type SensorState = 'off' | 'connecting' | 'on';

const FALLBACK_NAME: Record<SensorKind, string> = { trainer: 'Trainer', hr: 'Heart rate', cadence: 'Cadence' };
const PICKER: Record<SensorKind, Parameters<Bluetooth['requestDevice']>[0]> = {
  trainer: { filters: [{ services: [FTMS] }, { services: [CYCLING_POWER] }], optionalServices: [FTMS, CYCLING_POWER] },
  hr: { filters: [{ services: [HEART_RATE] }] },
  cadence: { filters: [{ services: [SPEED_CADENCE] }] },
};

@Injectable({ providedIn: 'root' })
export class Sensors {
  readonly available = bluetoothAvailable();
  readonly state = { trainer: signal<SensorState>('off'), hr: signal<SensorState>('off'), cadence: signal<SensorState>('off') };
  readonly name = { trainer: signal(''), hr: signal(''), cadence: signal('') };
  readonly power = signal(0);
  readonly cadence = signal(0);
  readonly heartRate = signal(0);
  /** Set when a device dropped and every retry failed, for the ride to say so. */
  readonly lost = signal<SensorKind | null>(null);

  private readonly devices: Partial<Record<SensorKind, BluetoothDevice>> = {};
  private controlPoint?: GattCharacteristic;
  private writes = Promise.resolve();
  private grade?: number;
  private crank?: CrankEvent & { from: SensorKind };
  /** Runs while pedalling; when it fires, cadence drops to 0. */
  private crankIdle?: ReturnType<typeof setTimeout>;

  /** Opens the browser's device picker: call it from a click. Rejects with NotFoundError if the rider closes it. */
  async connect(kind: SensorKind): Promise<void> {
    this.lost.set(null);
    this.state[kind].set('connecting');
    try {
      const device = await bluetooth().requestDevice(PICKER[kind]);
      await this.attach(kind, device);
      this.devices[kind] = device;
      this.name[kind].set(device.name || FALLBACK_NAME[kind]);
      this.state[kind].set('on');
    } catch (e) {
      this.reset(kind);
      throw e;
    }
  }

  disconnect(kind: SensorKind): void {
    const device = this.devices[kind];
    this.reset(kind); // first, so the disconnect event does not start a retry
    device?.gatt?.disconnect();
  }

  /** Ask the trainer for a slope in %; FTMS trainers only. Writes are queued, one at a time, as GATT wants. */
  setGrade(grade: number): void {
    if (grade === this.grade) return; // only real changes, so the queue stays short
    this.grade = grade;
    this.sendGrade(grade);
  }

  private sendGrade(grade: number): void {
    const cp = this.controlPoint;
    if (!cp) return;
    const msg = new DataView(new ArrayBuffer(7));
    msg.setUint8(0, 0x11); // set indoor bike simulation parameters
    msg.setInt16(1, 0, true); // wind speed, 0.001 m/s
    msg.setInt16(3, Math.round(grade * 100), true); // grade, 0.01 %
    msg.setUint8(5, 40); // Crr 0.004, unit 0.0001
    msg.setUint8(6, 51); // CdA·ρ ≈ 0.51 kg/m, unit 0.01
    this.writes = this.writes.then(() => cp.writeValueWithResponse(msg.buffer)).catch(() => undefined);
  }

  private async attach(kind: SensorKind, device: BluetoothDevice): Promise<void> {
    const services = await (await device.gatt!.connect()).getPrimaryServices();
    const service = (n: number) => services.find((s) => s.uuid === uuid(n));
    device.addEventListener('gattserverdisconnected', () => this.retry(kind, device), { once: true });

    if (kind === 'hr') {
      await listen(await service(HEART_RATE)!.getCharacteristic(HR_MEASUREMENT), (v) => this.heartRate.set(parseHeartRate(v)));
      return;
    }
    if (kind === 'cadence') {
      await listen(await service(SPEED_CADENCE)!.getCharacteristic(CSC_MEASUREMENT), (v) => {
        const crank = parseSpeedCadence(v);
        if (crank && this.state.cadence() === 'on') this.onCrank('cadence', crank);
      });
      this.zero('cadence'); // the sensor takes over: drop the trainer's last reading
      return;
    }
    const ftms = service(FTMS);
    if (!ftms) {
      await listen(await service(CYCLING_POWER)!.getCharacteristic(POWER_MEASUREMENT), (v) => this.onPower(v));
      return;
    }
    await listen(await ftms.getCharacteristic(BIKE_DATA), (v) => this.onBikeData(parseBikeData(v)));
    const cp = await ftms.getCharacteristic(CONTROL_POINT);
    await cp.startNotifications(); // the control point answers by indication; it refuses writes until they are on
    await cp.writeValueWithResponse(Uint8Array.of(0x00)); // request control
    await cp.writeValueWithResponse(Uint8Array.of(0x07)); // start or resume
    this.controlPoint = cp;
    if (this.grade !== undefined) this.sendGrade(this.grade); // after a reconnect, back to the slope we were on
  }

  /** The signal dropped: the browser still knows the device, so retry it without a picker, then give up. */
  private async retry(kind: SensorKind, device: BluetoothDevice): Promise<void> {
    if (this.devices[kind] !== device) return; // the rider disconnected it
    this.state[kind].set('connecting');
    if (kind === 'trainer') this.controlPoint = undefined;
    this.zero(kind);
    for (const s of RETRY_S) {
      await new Promise((r) => setTimeout(r, s * 1000));
      if (this.devices[kind] !== device) return; // disconnected while we waited
      try {
        await this.attach(kind, device);
        this.state[kind].set('on');
        return;
      } catch {
        // still out of reach: wait and try again
      }
    }
    this.reset(kind);
    this.lost.set(kind);
  }

  private onBikeData(d: BikeData): void {
    if (d.power !== undefined) this.power.set(Math.max(0, d.power));
    // Same for cadence: a paired sensor wins over the trainer.
    if (d.cadence !== undefined && this.state.cadence() !== 'on') this.cadence.set(d.cadence);
    // A strap paired to the trainer shows up here; a strap connected directly wins.
    if (d.heartRate && this.state.hr() === 'off') this.heartRate.set(d.heartRate);
  }

  private onPower(v: DataView): void {
    const { power, crank } = parseCyclingPower(v);
    this.power.set(Math.max(0, power));
    if (crank && this.state.cadence() !== 'on') this.onCrank('trainer', crank);
  }

  private onCrank(from: SensorKind, crank: CrankEvent): void {
    const last = this.crank?.from === from ? this.crank : undefined;
    const rpm = last && cadenceBetween(last, crank);
    this.crank = { ...crank, from };
    if (last && rpm === undefined) return; // no new stroke: let the idle timer run
    // The first stroke after a stop spans the whole stop, so it only starts the count again.
    if (rpm !== undefined && this.crankIdle !== undefined) this.cadence.set(rpm);
    clearTimeout(this.crankIdle);
    this.crankIdle = setTimeout(() => this.stopCrank(), CRANK_IDLE_MS);
  }

  private stopCrank(): void {
    clearTimeout(this.crankIdle);
    this.crankIdle = undefined;
    this.cadence.set(0);
  }

  private reset(kind: SensorKind): void {
    delete this.devices[kind];
    this.state[kind].set('off');
    this.name[kind].set('');
    if (kind === 'trainer') this.controlPoint = undefined;
    this.zero(kind);
  }

  private zero(kind: SensorKind): void {
    if (kind === 'hr') this.heartRate.set(0);
    if (kind === 'trainer') this.power.set(0);
    if (kind === 'cadence' || (kind === 'trainer' && this.state.cadence() !== 'on')) {
      this.stopCrank();
      this.crank = undefined;
    }
  }
}

async function listen(c: GattCharacteristic, onValue: (v: DataView) => void): Promise<void> {
  c.addEventListener('characteristicvaluechanged', () => c.value && onValue(c.value));
  await c.startNotifications();
}

import { TestBed } from '@angular/core/testing';

import { cadenceBetween, parseBikeData, parseCyclingPower, parseHeartRate, parseSpeedCadence, Sensors } from './trainer';

const view = (...bytes: number[]) => new DataView(Uint8Array.from(bytes).buffer);
const uuid = (n: number) => `0000${n.toString(16)}-0000-1000-8000-00805f9b34fb`;

describe('Bluetooth parsers', () => {
  it('reads 8- and 16-bit heart rates', () => {
    expect(parseHeartRate(view(0x00, 72))).toBe(72);
    expect(parseHeartRate(view(0x01, 0x2c, 0x01))).toBe(300);
  });

  it('reads FTMS bike data, skipping the fields it does not use', () => {
    // flags 0x0044: speed (bit 0 clear), cadence 90, power 250
    expect(parseBikeData(view(0x44, 0x00, 0xc4, 0x09, 0xb4, 0x00, 0xfa, 0x00))).toEqual({ cadence: 90, power: 250 });
    // flags 0x03ff: every optional field up to heart rate
    const all = [0xff, 0x03, 1, 0, 0xb4, 0, 2, 0, 1, 2, 3, 4, 0, 0xc8, 0, 9, 0, 1, 2, 3, 4, 5, 140];
    expect(parseBikeData(view(...all))).toEqual({ cadence: 90, power: 200, heartRate: 140 });
    expect(parseBikeData(view(0x41, 0x00, 0xf6, 0xff)).power).toBe(-10);
  });

  it('reads cycling power with and without crank data', () => {
    expect(parseCyclingPower(view(0x00, 0x00, 0xc8, 0x00))).toEqual({ power: 200 });
    // flags 0x0035: balance, torque, wheel, crank
    const all = [0x35, 0x00, 0x2c, 0x01, 50, 1, 2, 1, 2, 3, 4, 5, 6, 0x0a, 0x00, 0x00, 0x04];
    expect(parseCyclingPower(view(...all))).toEqual({ power: 300, crank: { revs: 10, time: 1024 } });
  });

  it('reads crank data from a cadence sensor, after wheel data if any', () => {
    expect(parseSpeedCadence(view(0x02, 10, 0, 0x00, 0x04))).toEqual({ revs: 10, time: 1024 });
    expect(parseSpeedCadence(view(0x03, 1, 2, 3, 4, 5, 6, 10, 0, 0x00, 0x04))).toEqual({ revs: 10, time: 1024 });
    expect(parseSpeedCadence(view(0x01, 1, 2, 3, 4, 5, 6))).toBeUndefined();
  });

  it('works out cadence between crank events, across counter wrap', () => {
    expect(cadenceBetween({ revs: 10, time: 1024 }, { revs: 11, time: 1024 + 683 })).toBe(90);
    expect(cadenceBetween({ revs: 0xffff, time: 0xff00 }, { revs: 1, time: (0xff00 + 1365) & 0xffff })).toBe(90);
    expect(cadenceBetween({ revs: 5, time: 100 }, { revs: 5, time: 100 })).toBeUndefined();
  });
});

describe('Sensors', () => {
  /** A device offering one service whose characteristics all notify through `emit`. */
  function fakeDevice(service: number) {
    const writes: number[][] = [];
    const ch = Object.assign(new EventTarget(), {
      value: undefined as DataView | undefined,
      startNotifications: async () => ch,
      writeValueWithResponse: async (v: BufferSource) => void writes.push([...new Uint8Array(v as ArrayBuffer)]),
    });
    const gatt = {
      connect: vi.fn(async () => ({ getPrimaryServices: async () => [{ uuid: uuid(service), getCharacteristic: async () => ch }] })),
      disconnect: () => device.dispatchEvent(new Event('gattserverdisconnected')),
    };
    const device = Object.assign(new EventTarget(), { name: 'Fake', gatt });
    const emit = (v: DataView) => ((ch.value = v), ch.dispatchEvent(new Event('characteristicvaluechanged')));
    const drop = () => device.dispatchEvent(new Event('gattserverdisconnected'));
    return { device, gatt, emit, drop, writes };
  }

  function setup(device: unknown) {
    const requestDevice = vi.fn(async () => device);
    vi.stubGlobal('navigator', { bluetooth: { requestDevice } });
    return { sensors: TestBed.inject(Sensors), requestDevice };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('streams heart rate from a strap and clears it on disconnect', async () => {
    const { device, emit } = fakeDevice(0x180d);
    const { sensors } = setup(device);
    await sensors.connect('hr');
    expect([sensors.state.hr(), sensors.name.hr()]).toEqual(['on', 'Fake']);
    emit(view(0x00, 130));
    expect(sensors.heartRate()).toBe(130);
    sensors.disconnect('hr');
    expect([sensors.state.hr(), sensors.heartRate()]).toEqual(['off', 0]);
  });

  it('drives an FTMS trainer: data in, control taken, slope sent once per change', async () => {
    const { device, emit, writes } = fakeDevice(0x1826);
    const { sensors, requestDevice } = setup(device);
    await sensors.connect('trainer');
    expect(requestDevice).toHaveBeenCalledWith(expect.objectContaining({ optionalServices: [0x1826, 0x1818] }));
    emit(view(0x44, 0x00, 0xc4, 0x09, 0xb4, 0x00, 0xfa, 0x00));
    expect([sensors.power(), sensors.cadence()]).toEqual([250, 90]);
    expect(writes).toEqual([[0x00], [0x07]]);
    sensors.setGrade(5);
    sensors.setGrade(5);
    await Promise.resolve();
    await Promise.resolve();
    expect(writes.slice(2)).toEqual([[0x11, 0, 0, 0xf4, 0x01, 40, 51]]);
  });

  it("uses the trainer's heart rate only while no strap is paired", async () => {
    const { device, emit } = fakeDevice(0x1826);
    const { sensors } = setup(device);
    await sensors.connect('trainer');
    emit(view(0x01, 0x02, 120));
    expect(sensors.heartRate()).toBe(120);
    sensors.state.hr.set('on');
    emit(view(0x01, 0x02, 99));
    expect(sensors.heartRate()).toBe(120);
  });

  it('falls back to a Cycling Power trainer and derives cadence from crank events', async () => {
    const { device, emit } = fakeDevice(0x1818);
    const { sensors } = setup(device);
    await sensors.connect('trainer');
    emit(view(0x20, 0x00, 0xc8, 0x00, 10, 0, 0x00, 0x04));
    expect([sensors.power(), sensors.cadence()]).toEqual([200, 0]);
    emit(view(0x20, 0x00, 0xd2, 0x00, 11, 0, 0xab, 0x06));
    expect([sensors.power(), sensors.cadence()]).toEqual([210, 90]);
    sensors.setGrade(4); // no control point: nothing to write, nothing to break
  });

  it('prefers a cadence sensor over the trainer, and hands back when it disconnects', async () => {
    const trainer = fakeDevice(0x1826);
    const sensor = fakeDevice(0x1816);
    const { sensors, requestDevice } = setup(trainer.device);
    const trainerData = () => trainer.emit(view(0x44, 0x00, 0xc4, 0x09, 0xa0, 0x00, 0xfa, 0x00)); // 80 rpm, 250 W
    await sensors.connect('trainer');
    trainerData();
    expect(sensors.cadence()).toBe(80);
    requestDevice.mockResolvedValueOnce(sensor.device);
    await sensors.connect('cadence');
    expect(sensors.cadence()).toBe(0);
    sensor.emit(view(0x02, 10, 0, 0x00, 0x04));
    sensor.emit(view(0x02, 11, 0, 0xab, 0x06));
    trainerData();
    expect([sensors.power(), sensors.cadence()]).toEqual([250, 90]);
    sensors.disconnect('trainer');
    expect([sensors.power(), sensors.cadence()]).toEqual([0, 90]);
    requestDevice.mockResolvedValueOnce(trainer.device);
    await sensors.connect('trainer');
    sensors.disconnect('cadence');
    expect(sensors.cadence()).toBe(0);
    trainerData();
    expect(sensors.cadence()).toBe(80);
  });

  it.each([
    ['cadence', 0x1816, [0x02]],
    ['trainer', 0x1818, [0x20, 0x00, 0xc8, 0x00]],
  ] as const)('drops cadence to 0 when the pedals stop (%s)', async (kind, service, head) => {
    vi.useFakeTimers();
    const { device, emit } = fakeDevice(service);
    const { sensors } = setup(device);
    await sensors.connect(kind);
    const stroke = (revs: number, time: number) => emit(view(...head, revs, 0, time & 0xff, (time >> 8) & 0xff));
    stroke(10, 1024);
    stroke(11, 1707);
    await vi.advanceTimersByTimeAsync(2000);
    stroke(11, 1707); // still reporting, no new turn
    expect(sensors.cadence()).toBe(90);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sensors.cadence()).toBe(0);
    stroke(12, 1807); // back after the clock wrapped: would read 614 rpm
    expect(sensors.cadence()).toBe(0);
    stroke(13, 2490);
    expect(sensors.cadence()).toBe(90);
  });

  it('reconnects after a drop without the picker and restores the slope', async () => {
    vi.useFakeTimers();
    const { device, gatt, emit, drop, writes } = fakeDevice(0x1826);
    const { sensors, requestDevice } = setup(device);
    await sensors.connect('trainer');
    sensors.setGrade(3);
    gatt.connect.mockRejectedValueOnce(new Error('out of range'));
    drop();
    expect([sensors.state.trainer(), sensors.power()]).toEqual(['connecting', 0]);
    await vi.advanceTimersByTimeAsync(1000); // first try fails
    expect(sensors.state.trainer()).toBe('connecting');
    await vi.advanceTimersByTimeAsync(2000); // second works
    expect(sensors.state.trainer()).toBe('on');
    expect(requestDevice).toHaveBeenCalledOnce();
    expect(writes.at(-1)).toEqual([0x11, 0, 0, 0x2c, 0x01, 40, 51]);
    emit(view(0x41, 0x00, 0x64, 0x00));
    expect(sensors.power()).toBe(100);
  });

  it('gives up after the last retry and says which device was lost', async () => {
    vi.useFakeTimers();
    const { device, gatt, drop } = fakeDevice(0x180d);
    const { sensors } = setup(device);
    await sensors.connect('hr');
    gatt.connect.mockRejectedValue(new Error('gone'));
    drop();
    await vi.advanceTimersByTimeAsync(31_000);
    expect([sensors.state.hr(), sensors.lost()]).toEqual(['off', 'hr']);
  });

  it('does not reconnect a device the rider disconnected', async () => {
    vi.useFakeTimers();
    const { device, gatt } = fakeDevice(0x180d);
    const { sensors } = setup(device);
    await sensors.connect('hr');
    sensors.disconnect('hr');
    await vi.advanceTimersByTimeAsync(31_000);
    expect(gatt.connect).toHaveBeenCalledOnce();
    expect(sensors.lost()).toBeNull();
  });

  it('goes back to off when the picker is closed', async () => {
    const { sensors, requestDevice } = setup(undefined);
    requestDevice.mockRejectedValueOnce(new DOMException('cancelled', 'NotFoundError'));
    await expect(sensors.connect('trainer')).rejects.toThrow('cancelled');
    expect(sensors.state.trainer()).toBe('off');
  });
});

import { HR_ZONES, mergeSteps, POWER_ZONES, step, stepSamples, stepsOf, trainerGrade, zoneOf } from './ride-physics';
import { parseBikeData, parseHeartRate } from './trainer';

const settle = (power: number, grade: number) => {
  let v = 0;
  for (let t = 0; t < 600; t += 0.25) v = step(v, power, grade, 84, 0.25);
  return v * 3.6;
};

describe('ride physics', () => {
  it('lists the steps with their pauses, and merges two of them', () => {
    const at = (t: number, d: number, n: number) => [t, 0, 0, 0, d, 0, 0, 0, n];
    const samples = [at(100, 0, 1), at(101, 10, 1), at(400, 20, 2), at(401, 30, 2), at(402, 40, 2), at(1000, 50, 3)];
    expect(stepsOf(samples).map((s) => [s.n, s.distanceM, s.movingS, s.pauseBeforeS])).toEqual([[1, 10, 2, 0], [2, 20, 3, 299], [3, 0, 1, 598]]);
    expect(stepSamples(samples, 3)).toEqual([at(1000, 50, 1)]);
    mergeSteps(samples, 1);
    expect(stepsOf(samples).map((s) => s.n)).toEqual([1, 2]);
    expect(stepsOf([])).toEqual([]);
  });


  it('rides 200 W at a believable speed on the flat and up a climb', () => {
    expect(settle(200, 0)).toBeGreaterThan(30);
    expect(settle(200, 0)).toBeLessThan(37);
    expect(settle(200, 8)).toBeGreaterThan(8);
    expect(settle(200, 8)).toBeLessThan(13);
    expect(settle(0, 0)).toBe(0);
  });

  it('shifts the trainer slope by gear, within limits', () => {
    expect(trainerGrade(3, 7)).toBe(3);
    expect(trainerGrade(3, 9)).toBe(5);
    expect(trainerGrade(19, 12)).toBe(20);
  });

  it('finds the zone', () => {
    expect(zoneOf(POWER_ZONES, 200, 200).n).toBe(4);
    expect(zoneOf(POWER_ZONES, 1000, 200).n).toBe(7);
    expect(zoneOf(HR_ZONES, 100, 200).n).toBe(1);
  });
});

describe('bluetooth parsing', () => {
  it('reads cadence and power after the speed field', () => {
    // flags: speed present (bit 0 clear), cadence (bit 2), power (bit 6)
    const v = new DataView(Uint8Array.of(0x44, 0x00, 0x10, 0x0e, 0xaa, 0x00, 0xfa, 0x00).buffer);
    expect(parseBikeData(v)).toEqual({ cadence: 85, power: 250 });
  });

  it('reads 8- and 16-bit heart rate', () => {
    expect(parseHeartRate(new DataView(Uint8Array.of(0x00, 142).buffer))).toBe(142);
    expect(parseHeartRate(new DataView(Uint8Array.of(0x01, 0x2c, 0x01).buffer))).toBe(300);
  });
});

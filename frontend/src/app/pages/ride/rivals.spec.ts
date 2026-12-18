import { gap, ghostDistance } from './rivals';

describe('rivals', () => {
  const track = [[0, 0], [1, 8], [3, 8], [4, 20]];

  it('places a ghost by moving time, holding at its end', () => {
    expect(ghostDistance(track, 0)).toBe(0);
    expect(ghostDistance(track, 0.5)).toBe(4);
    expect(ghostDistance(track, 2)).toBe(8);
    expect(ghostDistance(track, 3.5)).toBe(14);
    expect(ghostDistance(track, 99)).toBe(20);
    expect(ghostDistance([], 5)).toBe(0);
  });

  it('says how far a rival is', () => {
    expect(gap(185, 100)).toBe('85 m ahead');
    expect(gap(100, 1300)).toBe('1.2 km behind');
    expect(gap(102, 100)).toBe('level');
  });
});

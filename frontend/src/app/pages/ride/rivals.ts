/** Someone else on the road: a recorded ride (ghost) or, in a group ride, a friend riding now. */
export interface Rival {
  id: string;
  name: string;
  /** m along the route. */
  distance: number;
  ghost: boolean;
}

/** Where a ghost was after `t` moving seconds; track is [moving s, distance m] pairs in time order. */
export function ghostDistance(track: number[][], t: number): number {
  if (!track.length) return 0;
  let lo = 0;
  let hi = track.length - 1;
  if (t >= track[hi][0]) return track[hi][1];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (track[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const [t0, d0] = track[lo];
  const [t1, d1] = track[hi];
  return t1 > t0 ? d0 + ((d1 - d0) * Math.max(0, t - t0)) / (t1 - t0) : d0;
}

/** "85 m ahead", "1.2 km behind", "level". */
export function gap(rival: number, me: number): string {
  const m = rival - me;
  if (Math.abs(m) < 5) return 'level';
  const size = Math.abs(m) >= 1000 ? `${(Math.abs(m) / 1000).toFixed(1)} km` : `${Math.round(Math.abs(m))} m`;
  return `${size} ${m > 0 ? 'ahead' : 'behind'}`;
}

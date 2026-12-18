/** Someone else on the road: a recorded ride (ghost) or, in a group ride, a friend riding now. */
export interface Rival {
  id: string;
  name: string;
  /** m along the route. */
  distance: number;
  ghost: boolean;
  /** Still riding: their legs turn on the road. */
  moving: boolean;
  /** Jersey and dot colour, the same on the road, the progress bar and the profile. */
  color: string;
}

/** Jerseys for the others; yours stays signal green. */
export const RIVAL_COLORS = ['oklch(0.74 0.14 240)', 'oklch(0.78 0.16 60)', 'oklch(0.72 0.17 350)', 'oklch(0.74 0.15 300)', 'oklch(0.8 0.13 190)'];
/** A ghost rides in grey, see-through. */
export const GHOST_COLOR = 'oklch(0.85 0.01 215)';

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

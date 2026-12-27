import type { RoutesPoint } from '@core/api';

export type { RoutesPoint as Point, RoutesRoute as Route, RoutesSummary as Summary } from '@core/api';

/** Server error text → sentence for the rider. */
export function explainImport(error: unknown): string {
  const code = (error as { error?: unknown })?.error;
  const messages: Record<string, string> = {
    'gpx-invalid': 'This is not a GPX file we can read.',
    'gpx-no-track': 'This GPX file has no track with elevations.',
    'gpx-too-long': 'This GPX file is too long: 100,000 points at most.',
  };
  return (typeof code === 'string' && messages[code.trim()]) || 'That did not work. Try again in a moment.';
}

export const km = (m: number) => (m / 1000).toLocaleString('en', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
export const metres = (m: number) => Math.round(m).toLocaleString('en');
export const percent = (g: number) => g.toLocaleString('en', { maximumFractionDigits: 1, minimumFractionDigits: 1 });

/** Index of the last point at or before dist (points sorted by dist). */
export function indexAt(points: RoutesPoint[], dist: number): number {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid].dist <= dist) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Percent grade around point i, over about 100 m so GPS jitter does not show as a wall. */
export function gradeAt(points: RoutesPoint[], i: number): number {
  const d = points[i].dist;
  const a = points[indexAt(points, d - 50)];
  const b = points[Math.min(points.length - 1, indexAt(points, d + 50) + 1)];
  const run = b.dist - a.dist;
  return run > 0 ? ((b.ele - a.ele) / run) * 100 : 0;
}

/** Grade bands, coolest to hottest; the chart and the breakdown share their colours. */
export const BANDS = [
  { label: 'Descent', from: -Infinity, color: 'oklch(0.7 0.11 235)' },
  { label: 'Flat', from: -2, color: 'oklch(0.62 0.03 200)' },
  { label: '2–5 %', from: 2, color: 'oklch(0.84 0.19 132)' },
  { label: '5–8 %', from: 5, color: 'oklch(0.88 0.17 98)' },
  { label: '8–12 %', from: 8, color: 'oklch(0.76 0.17 58)' },
  { label: '12 % and up', from: 12, color: 'oklch(0.66 0.21 25)' },
] as const;

/** Index into BANDS for a percent grade. */
export function bandOf(grade: number): number {
  let b = 0;
  while (b + 1 < BANDS.length && grade >= BANDS[b + 1].from) b++;
  return b;
}

/** Metres of the route ridden in each band, in BANDS order. */
export function gradeBands(points: RoutesPoint[]): number[] {
  const metres = BANDS.map(() => 0);
  for (let i = 1; i < points.length; i++) metres[bandOf(gradeAt(points, i))] += points[i].dist - points[i - 1].dist;
  return metres;
}

/** "4:57", hours and minutes. */
export function hoursMinutes(seconds: number): string {
  const m = Math.round(seconds / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}

/** "45 s", "12 min", "2 h 05", "1 d 3 h": a ride's steps and the pauses between them. */
export function shortDuration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ${String(Math.round((seconds % 3600) / 60)).padStart(2, '0')}`;
  return `${Math.floor(seconds / 86400)} d ${Math.round((seconds % 86400) / 3600)} h`;
}

/**
 * Our own rating, from distance and climbing: about one point per km and one per 10 m up.
 * shortcut: fixed thresholds for any rider; scale them by the rider's FTP once Settings has it.
 */
export function difficulty(distanceM: number, gainM: number): 'Easy' | 'Moderate' | 'Hard' {
  const score = distanceM / 1000 + gainM / 10;
  return score < 50 ? 'Easy' : score < 100 ? 'Moderate' : 'Hard';
}

const speedKey = (id: string) => `route-speed:${id}`;

/** km/h the rider set for a route, or that their latest ride on it averaged; 0 if neither. */
export const storedRouteSpeed = (id: string) => Number(localStorage.getItem(speedKey(id))) || 0;
export const saveRouteSpeed = (id: string, kmh: number) => localStorage.setItem(speedKey(id), String(kmh));

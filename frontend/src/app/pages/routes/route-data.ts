import type { RoutesPoint } from '@core/api';

export type { RoutesPoint as Point, RoutesRoute as Route, RoutesSummary as Summary } from '@core/api';

/** Server error text → sentence for the rider. */
export function explainImport(error: unknown): string {
  const code = (error as { error?: unknown })?.error;
  const messages: Record<string, string> = {
    'gpx-invalid': 'This is not a GPX file we can read.',
    'gpx-no-track': 'This GPX file has no track with elevations.',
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

export interface GradeBand {
  label: string;
  /** Lower bound in percent; the band runs up to the next one. */
  from: number;
  metres: number;
}

/** How much of the route is ridden at each grade. */
export function gradeBands(points: RoutesPoint[]): GradeBand[] {
  const bands: GradeBand[] = [
    { label: 'Descent', from: -Infinity, metres: 0 },
    { label: 'Flat', from: -2, metres: 0 },
    { label: '2–5 %', from: 2, metres: 0 },
    { label: '5–8 %', from: 5, metres: 0 },
    { label: '8–12 %', from: 8, metres: 0 },
    { label: '12 % and up', from: 12, metres: 0 },
  ];
  for (let i = 1; i < points.length; i++) {
    const g = gradeAt(points, i);
    const band = [...bands].reverse().find((b) => g >= b.from)!;
    band.metres += points[i].dist - points[i - 1].dist;
  }
  return bands;
}

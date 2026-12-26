/** Rider settings, kept on this device: one rider per browser. */
export interface RiderProfile {
  weightKg: number;
  bikeKg: number;
  ftp: number;
  maxHr: number;
  /** Ride view: the street and place you are in, from OpenStreetMap. */
  showPlaces: boolean;
  /** Ride view: draw the whole route at once instead of the stretch around the rider. */
  fullRoad: boolean;
}

const PROFILE_KEY = 'rider-profile';
export const DEFAULT_PROFILE: RiderProfile = { weightKg: 75, bikeKg: 9, ftp: 200, maxHr: 185, showPlaces: false, fullRoad: false };

export function loadProfile(): RiderProfile {
  try {
    return { ...DEFAULT_PROFILE, ...JSON.parse(localStorage.getItem(PROFILE_KEY) ?? '{}') };
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function saveProfile(p: RiderProfile): void {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
}

/**
 * Speed after dt seconds of pedalling `power` W up `grade` %: rolling, gravity and air drag against the push.
 * shortcut: fixed CdA and Crr (hoods, road tyres); add them to the profile if riders ask.
 */
export function step(speed: number, power: number, grade: number, massKg: number, dt: number): number {
  const theta = Math.atan(grade / 100);
  const resist = massKg * 9.81 * (0.004 * Math.cos(theta) + Math.sin(theta)) + 0.5 * 1.225 * 0.32 * speed * speed;
  // Below 1 m/s the push is capped, as a real standing start is.
  const push = power / Math.max(speed, 1);
  return Math.max(0, speed + ((push - resist) / massKg) * dt);
}

/** Virtual gears: 1 (easiest) to 12, 7 rides the route as it is. */
export const GEARS = 12;
export const NEUTRAL_GEAR = 7;

/**
 * The slope the trainer is asked for: each gear above neutral adds 1 %, each below takes 1 % off.
 * shortcut: a grade offset, not a true ratio; it feels right on a FTMS trainer in sim mode.
 */
export function trainerGrade(routeGrade: number, gear: number): number {
  return Math.max(-10, Math.min(20, routeGrade + (gear - NEUTRAL_GEAR)));
}

export interface Zone {
  n: number;
  name: string;
  color: string;
}

const ZONE_COLORS = ['oklch(0.62 0.03 200)', 'oklch(0.7 0.11 235)', 'oklch(0.84 0.19 132)', 'oklch(0.88 0.17 98)', 'oklch(0.76 0.17 58)', 'oklch(0.66 0.21 25)', 'oklch(0.6 0.2 330)'];

/** Coggan's 7 power zones, upper bounds in % of FTP. */
export const POWER_ZONES = [55, 75, 90, 105, 120, 150, Infinity].map((top, i) => ({
  top,
  n: i + 1,
  name: ['Recovery', 'Endurance', 'Tempo', 'Threshold', 'VO2 max', 'Anaerobic', 'Sprint'][i],
  color: ZONE_COLORS[i],
}));

/** 5 heart-rate zones, upper bounds in % of max HR. */
export const HR_ZONES = [60, 70, 80, 90, Infinity].map((top, i) => ({
  top,
  n: i + 1,
  name: ['Easy', 'Aerobic', 'Tempo', 'Threshold', 'Maximum'][i],
  color: ZONE_COLORS[i + 1],
}));

export function zoneOf(zones: (Zone & { top: number })[], value: number, reference: number): Zone {
  const pct = (value / reference) * 100;
  return zones.find((z) => pct <= z.top) ?? zones[zones.length - 1];
}

/** A started, unsaved ride, kept so leaving the page (or a reload) does not lose it. One at a time. */
export interface RideInProgress {
  routeId: string;
  routeName: string;
  distance: number;
  elapsed: number;
  climbed: number;
  gear: number;
  startedAt: string;
  finished: boolean;
  sums: { power: number; cadence: number; hr: number; hrTime: number; maxPower: number; maxHr: number };
}

const RIDE_KEY = 'ride-in-progress';

export function loadRideInProgress(): RideInProgress | null {
  try {
    return JSON.parse(localStorage.getItem(RIDE_KEY) ?? 'null');
  } catch {
    return null;
  }
}

export const saveRideInProgress = (r: RideInProgress | null) => {
  if (r) localStorage.setItem(RIDE_KEY, JSON.stringify(r));
  else [RIDE_KEY, SAMPLES_KEY, GHOST_KEY].forEach((k) => localStorage.removeItem(k));
};

/** The ghost picked on a route, so a reload races the same one. */
const GHOST_KEY = 'ride-in-progress-ghost';

export function loadGhostChoice(routeId: string): string | null {
  try {
    const g = JSON.parse(localStorage.getItem(GHOST_KEY) ?? 'null');
    return g?.routeId === routeId ? g.rideId : null;
  } catch {
    return null;
  }
}

export const saveGhostChoice = (routeId: string, rideId: string) =>
  rideId ? localStorage.setItem(GHOST_KEY, JSON.stringify({ routeId, rideId })) : localStorage.removeItem(GHOST_KEY);

/** One second of a ride: [unix s, lat, lon, ele, distance m, power W, cadence rpm, hr bpm, part]. */
export type Sample = number[];
const SAMPLES_KEY = 'ride-in-progress-samples';

/** A stretch ridden without a pause. Every pause starts a new step; the rider can merge them back. */
export interface Step {
  n: number;
  /** Unix seconds of its first and last sample. */
  start: number;
  end: number;
  distanceM: number;
  /** Seconds of riding: one sample a second. */
  movingS: number;
  /** Seconds paused before it; 0 for the first step. */
  pauseBeforeS: number;
}

export function stepsOf(samples: Sample[]): Step[] {
  const steps: Step[] = [];
  let first = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const next = samples[i + 1];
    if (next && next[8] === s[8]) continue;
    const prev = steps.at(-1);
    steps.push({ n: s[8], start: samples[first][0], end: s[0], distanceM: s[4] - samples[first][4], movingS: i - first + 1, pauseBeforeS: prev ? samples[first][0] - prev.end : 0 });
    first = i + 1;
  }
  return steps;
}

/** Joins step n+1 into step n: the steps after it move down by one. Changes the samples in place. */
export function mergeSteps(samples: Sample[], n: number): void {
  for (const s of samples) if (s[8] > n) s[8] -= 1;
}

/** The samples of step n, renumbered as step 1 of their own. */
export const stepSamples = (samples: Sample[], n: number): Sample[] => samples.filter((s) => s[8] === n).map((s) => [...s.slice(0, 8), 1]);

export function loadSamples(): Sample[] {
  try {
    return JSON.parse(localStorage.getItem(SAMPLES_KEY) ?? '[]');
  } catch {
    return [];
  }
}

export const saveSamples = (s: Sample[]) => {
  try {
    localStorage.setItem(SAMPLES_KEY, JSON.stringify(s));
  } catch {
    // Storage full: the samples still go to the server at the end, as long as the page stays open.
  }
};

/** "1:02:05" or "12:05". */
export function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const mm = String(Math.floor(s / 60) % 60).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${Math.floor(s / 60)}:${ss}`;
}

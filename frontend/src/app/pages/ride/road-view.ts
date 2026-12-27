import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, inject, input, signal } from '@angular/core';

import { indexAt, Point } from '../routes/route-data';
import { Rival, gap } from './rivals';

/** A rider off the stretch shown, as a card with the gap. */
interface Card { id: string; name: string; color: string; gap: string }

/** Metres shown ahead of and behind the rider. */
const AHEAD = 350;
const BEHIND = 80;
/** Rider's place in the 200 × 300 view, and pixels per metre. */
const RY = 230;
const SCALE = RY / AHEAD;
/** Sideways gap between riders on the road, in view units. */
const LANE = 16;

/** The road seen from above, heading up: what is left ahead in pale ink, what is ridden in green. */
@Component({
  selector: 'app-road-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block overflow-hidden rounded-2xl border border-line bg-ground', role: 'img', 'aria-label': 'The road ahead, seen from above' },
  styles: `
    .torso { transform-box: fill-box; transform-origin: 50% 85%; }
    /* Knee and shoe sweep forward and back, half a turn apart, eased like a real pedal stroke. */
    .pedalling .leg { animation: stroke var(--turn) cubic-bezier(0.45, 0, 0.55, 1) infinite; }
    .pedalling .right { animation-delay: calc(var(--turn) / -2); }
    .pedalling .torso { animation: rock var(--turn) ease-in-out infinite; }
    .tread { stroke: oklch(0.45 0.01 215); stroke-width: 1; stroke-dasharray: 1.5 2.5; }
    .rolling .tread { animation: roll var(--spin) linear infinite; }
    @keyframes stroke {
      0%, 100% { transform: translate(0, 0); }
      25% { transform: translate(0.4px, -3.2px); }
      50% { transform: translate(0, -5.5px); }
      75% { transform: translate(-0.3px, -2.4px); }
    }
    @keyframes rock { 0%, 100% { transform: rotate(-1.6deg); } 50% { transform: rotate(1.6deg); } }
    @keyframes roll { to { stroke-dashoffset: -4; } }
    @media (prefers-reduced-motion: reduce) { .pedalling .leg, .pedalling .torso, .rolling .tread { animation: none; } }
  `,
  template: `
    <svg [attr.viewBox]="'0 0 ' + width() + ' 300'" class="block h-full w-full">
      <defs>
        <linearGradient id="road-fade" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${RY}">
          <stop offset="0" stop-color="oklch(0.7 0.11 235)" stop-opacity="0" />
          <stop offset="1" stop-color="oklch(0.85 0.06 220)" stop-opacity="0.9" />
        </linearGradient>
        <filter id="rider-shadow" x="-1" y="-1" width="3" height="3"><feGaussianBlur stdDeviation="2.2" /></filter>
        <radialGradient id="jersey" cx="0.35" cy="0.3" r="0.9">
          <stop offset="0" stop-color="oklch(0.92 0.17 132)" />
          <stop offset="0.6" stop-color="oklch(0.78 0.19 136)" />
          <stop offset="1" stop-color="oklch(0.55 0.15 145)" />
        </radialGradient>
        <linearGradient id="jersey-arm" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="oklch(0.7 0.18 138)" /><stop offset="1" stop-color="oklch(0.86 0.18 132)" />
        </linearGradient>
        <radialGradient id="helmet" cx="0.35" cy="0.35" r="0.8">
          <stop offset="0" stop-color="oklch(0.99 0 0)" /><stop offset="1" stop-color="oklch(0.72 0.02 215)" />
        </radialGradient>
        <linearGradient id="skin" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="oklch(0.62 0.06 50)" /><stop offset="1" stop-color="oklch(0.78 0.06 55)" />
        </linearGradient>
      </defs>
      <polyline [attr.points]="lines().ahead" fill="none" stroke="oklch(0.7 0.11 235)" stroke-opacity="0.18" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" />
      <polyline [attr.points]="lines().ahead" fill="none" stroke="url(#road-fade)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
      <polyline [attr.points]="lines().behind" fill="none" stroke="var(--color-go)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" />
      <!-- Each rider from above, heading along the road: a road bike, arms on the hoods, knees driving the pedals. You come last, on top. -->
      @for (r of riders().near; track r.id) {
      <g [attr.transform]="'translate(' + r.x + ' ' + r.y + ') rotate(' + r.rot + ') translate(' + r.lane + ' 0) scale(0.8)'" class="rider" [attr.opacity]="r.opacity" [class.pedalling]="r.pedalling" [class.rolling]="r.spin" [style.--turn]="r.turn" [style.--spin]="r.spin">
        <ellipse cx="2" cy="2" rx="9" ry="24" fill="black" opacity="0.4" filter="url(#rider-shadow)" />
        <!-- Wheels: dark tyres whose tread runs with the speed. -->
        <g class="wheel"><rect x="-1.6" y="-31" width="3.2" height="15" rx="1.6" fill="oklch(0.12 0.01 215)" /><line x1="0" y1="-30" x2="0" y2="-17" class="tread" /></g>
        <g class="wheel"><rect x="-1.6" y="7" width="3.2" height="15" rx="1.6" fill="oklch(0.12 0.01 215)" /><line x1="0" y1="8" x2="0" y2="21" class="tread" /></g>
        <!-- Frame and bars with hoods. -->
        <rect x="-0.9" y="-18" width="1.8" height="27" rx="0.9" fill="oklch(0.85 0.01 200)" />
        <path d="M-7 -19.5 Q0 -21.5 7 -19.5" fill="none" stroke="oklch(0.25 0.01 215)" stroke-width="1.8" stroke-linecap="round" />
        <circle cx="-6.8" cy="-19.2" r="1.3" fill="oklch(0.2 0.01 215)" /><circle cx="6.8" cy="-19.2" r="1.3" fill="oklch(0.2 0.01 215)" />
        <!-- Legs behind the torso: thigh from the hip, knee and shoe travel through the stroke. -->
        <g class="leg left">
          <path d="M-3.2 -1 L-4.2 -8" stroke="url(#skin)" stroke-width="3.4" stroke-linecap="round" />
          <path d="M-3.4 -1 L-3.6 4" stroke="oklch(0.16 0.015 215)" stroke-width="4.2" stroke-linecap="round" />
          <ellipse cx="-4.3" cy="-8.6" rx="1.6" ry="2.4" fill="oklch(0.97 0 0)" />
        </g>
        <g class="leg right">
          <path d="M3.2 -1 L4.2 -8" stroke="url(#skin)" stroke-width="3.4" stroke-linecap="round" />
          <path d="M3.4 -1 L3.6 4" stroke="oklch(0.16 0.015 215)" stroke-width="4.2" stroke-linecap="round" />
          <ellipse cx="4.3" cy="-8.6" rx="1.6" ry="2.4" fill="oklch(0.97 0 0)" />
        </g>
        <g class="torso">
          <!-- Shorts over the saddle, then the jersey, back leaning forward to the bars. -->
          <ellipse cx="0" cy="3" rx="5.2" ry="4" fill="oklch(0.16 0.015 215)" />
          <path d="M-5.6 2.5 C-6.6 -4 -7.4 -9 -7 -12.5 L7 -12.5 C7.4 -9 6.6 -4 5.6 2.5 Q0 4.5 -5.6 2.5 Z" [attr.fill]="r.jersey" />
          <path d="M-1.2 -12 L1.2 -12 L0.9 2.5 L-0.9 2.5 Z" fill="oklch(0.2 0.035 215)" opacity="0.35" />
          <path d="M-7 -12 L-6.8 -18.6" [attr.stroke]="r.arm" stroke-width="2.8" stroke-linecap="round" />
          <path d="M7 -12 L6.8 -18.6" [attr.stroke]="r.arm" stroke-width="2.8" stroke-linecap="round" />
          <!-- Helmet: shaded shell, three vents, visor towards the road. -->
          <ellipse cx="0" cy="-12.5" rx="4.3" ry="5" fill="url(#helmet)" />
          <path d="M-1.8 -15.6 L-1.6 -10 M0 -16.3 L0 -9.5 M1.8 -15.6 L1.6 -10" stroke="oklch(0.25 0.02 215)" stroke-width="0.8" stroke-linecap="round" />
          <path d="M-3 -16.8 Q0 -18.4 3 -16.8" fill="none" stroke="oklch(0.2 0.02 215)" stroke-width="1.1" stroke-linecap="round" />
        </g>
      </g>
      @if (r.name) {
        <!-- Beside the rider, on the outer side, so neighbours' names never overlap. -->
        <text [attr.x]="r.x + r.lane + (r.lane < 0 ? -10 : 10)" [attr.y]="r.y + 3" [attr.text-anchor]="r.lane < 0 ? 'end' : 'start'" [attr.font-size]="nameSize()" class="fill-ink font-semibold" paint-order="stroke" stroke="var(--color-ground)" stroke-width="3">{{ r.name }}</text>
      }
      }
    </svg>
    <!-- Riders off the stretch shown: a card each, ahead at the top, behind at the bottom. -->
    @for (side of [riders().ahead, riders().behind]; track $index) {
      @if (side.length) {
        <ul class="pointer-events-none absolute right-3 left-17 flex flex-col items-end gap-1" [class]="$index ? 'bottom-3 short:in-data-focus:bottom-16' : place() ? 'top-17' : 'top-3'">
          @for (c of side; track c.id) {
            <li class="flex max-w-full items-center gap-1.5 rounded-lg border border-line bg-surface/85 px-2 py-1 text-xs tabular-nums">
              <span class="size-2 shrink-0 rounded-full" [style.background]="c.color"></span>
              <span class="truncate font-semibold">{{ c.name }}</span><span class="shrink-0 text-ink-muted">{{ c.gap }}</span>
            </li>
          }
        </ul>
      }
    }
    @if (place(); as p) {
      <!-- Right of the map button, which the page around puts in the corner. -->
      <p class="pointer-events-none absolute top-3 right-4 left-17 [text-shadow:0_1px_3px_var(--color-ground),0_0_12px_var(--color-ground)]" aria-live="polite">
        @if (p.street) { <span class="block truncate text-lg font-semibold">{{ p.street }}</span> }
        @if (p.area) { <span class="block truncate text-sm text-ink-muted">{{ p.area }}</span> }
      </p>
    }
  `,
})
export class RoadView {
  readonly points = input.required<Point[]>();
  /** Metres ridden from the start. */
  readonly distance = input(0);
  /** rpm: the legs turn at it; 0 holds them still. */
  readonly cadence = input(0);
  /**
   * View width in SVG units for a 300-unit height, matched to the box's own shape:
   * the rider stays centred and the same size whatever space the page gives.
   */
  protected readonly width = signal(200);
  /** Names keep 12 px on screen at least, however low the box is. */
  protected readonly nameSize = signal(9);

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const watch = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      if (!width || !height) return;
      this.width.set(Math.round((300 * width) / height));
      this.nameSize.set(Math.max(9, (12 * 300) / height));
    });
    watch.observe(host);
    inject(DestroyRef).onDestroy(() => watch.disconnect());
  }
  /** m/s: the tyre tread runs with it. */
  readonly speed = input(0);
  /** Seconds for the tread to move one dash; null holds it still. */
  protected readonly spin = computed(() => {
    const v = this.speed();
    return v > 0.3 ? `${Math.max(0.03, 4 / (v * SCALE * 0.8)).toFixed(3)}s` : null;
  });
  /** Street and area under the rider, when Settings asks for them. */
  readonly place = input<{ street: string; area: string } | null>(null);
  /** Draw the whole route instead of the stretch around the rider. */
  readonly full = input(false);
  /** Seconds per pedal turn, cadence rounded to 5 rpm so the legs do not stutter at every reading. */
  protected readonly turn = computed(() => `${60 / (Math.round(this.cadence() / 5) * 5 || 60)}s`);

  /** The others on the road: ridden in the window like you, or a card with the gap when off it. */
  readonly others = input<Rival[]>([]);

  protected readonly riders = computed(() => {
    const pts = this.points();
    const d = this.distance();
    const { project, angle } = this.lines();
    const w = this.width();
    const near = [];
    const ahead: Card[] = [];
    const behind: Card[] = [];
    let n = 0;
    for (const o of this.others()) {
      const { x, y } = project(positionAt(pts, o.distance));
      if (x > 8 && x < w - 8 && y > 30 && y < 295) {
        const moving = o.moving;
        // Side by side rather than on top of each other: left, right, then further out.
        const lane = (n % 2 ? 1 : -1) * LANE * (Math.floor(n / 2) + 1);
        n++;
        near.push({ id: o.id, x, y, lane, rot: ((heading(pts, o.distance) - angle) * 180) / Math.PI, opacity: o.ghost ? 0.5 : 1, pedalling: moving, turn: '0.7s', spin: moving ? '0.12s' : null, jersey: o.color, arm: o.color, name: o.name });
      } else (o.distance > d ? ahead : behind).push({ id: o.id, name: o.name, color: o.color, gap: gap(o.distance, d) });
    }
    near.push({ id: '', x: w / 2, y: RY, lane: 0, rot: 0, opacity: 1, pedalling: this.cadence() > 0, turn: this.turn(), spin: this.spin(), jersey: 'url(#jersey)', arm: 'url(#jersey-arm)', name: '' });
    return { near, ahead, behind };
  });

  protected readonly lines = computed(() => {
    const pts = this.points();
    const d = this.distance();
    const here = positionAt(pts, d);
    const angle = heading(pts, d);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const rx = this.width() / 2;
    const project = (p: Point) => {
      const m = local(p, here);
      // Rotate so the heading points up; SVG y grows downwards.
      return { x: rx + (m.x * cos - m.y * sin) * SCALE, y: RY - (m.x * sin + m.y * cos) * SCALE };
    };
    const toView = (p: Point) => {
      const { x, y } = project(p);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    };
    // shortcut: full redraws every point each frame; fine for a few thousand, decimate if long routes stutter.
    const from = this.full() ? 0 : indexAt(pts, d - BEHIND);
    const to = this.full() ? pts.length : indexAt(pts, d + AHEAD) + 1;
    const behind = [...pts.slice(from, indexAt(pts, d) + 1), here].map(toView).join(' ');
    const ahead = [here, ...pts.slice(indexAt(pts, d) + 1, to + 1)].map(toView).join(' ');
    return { behind, ahead, project, angle };
  });
}

/** Heading at a distance, from 30 m back to 30 m ahead, so the road does not twitch at every GPS step. */
function heading(pts: Point[], d: number): number {
  const here = positionAt(pts, d);
  const a = local(positionAt(pts, d - 30), here);
  const b = local(positionAt(pts, d + 30), here);
  return Math.atan2(b.x - a.x, b.y - a.y);
}

/** The track's position at a distance, between its two points. */
export function positionAt(pts: Point[], d: number): Point {
  const i = indexAt(pts, d);
  const p = pts[i];
  const q = pts[Math.min(i + 1, pts.length - 1)];
  const t = q.dist > p.dist ? Math.min(1, Math.max(0, (d - p.dist) / (q.dist - p.dist))) : 0;
  return { lat: p.lat + (q.lat - p.lat) * t, lon: p.lon + (q.lon - p.lon) * t, ele: p.ele + (q.ele - p.ele) * t, dist: d };
}

/** Metres east (x) and north (y) of the origin: flat earth is fine over a few hundred metres. */
function local(p: Point, o: Point): { x: number; y: number } {
  return { x: (p.lon - o.lon) * 111320 * Math.cos((o.lat * Math.PI) / 180), y: (p.lat - o.lat) * 110540 };
}


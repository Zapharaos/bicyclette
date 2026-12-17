import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';

import { Point, gradeAt, indexAt, km, metres, percent } from './route-data';

const W = 1000;
const H = 260;
const PAD = { top: 12, right: 8, bottom: 28, left: 64 };

/** The elevation profile, with a cursor the rider moves by pointer or arrow keys. */
@Component({
  selector: 'app-elevation-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="relative">
      <svg
        [attr.viewBox]="'0 0 ' + w + ' ' + h"
        class="block w-full touch-none select-none"
        tabindex="0"
        role="img"
        [attr.aria-label]="label()"
        (pointermove)="pointer($event)"
        (pointerdown)="pointer($event)"
        (pointerleave)="cursor.set(null)"
        (keydown)="key($event)"
      >
        @for (t of yTicks(); track t.v) {
          <line [attr.x1]="pad.left" [attr.x2]="w - pad.right" [attr.y1]="t.y" [attr.y2]="t.y" class="stroke-line" stroke-dasharray="2 6" />
          <text [attr.x]="pad.left - 8" [attr.y]="t.y + 5" text-anchor="end" class="fill-ink-muted text-[15px]">{{ t.v }} m</text>
        }
        @for (t of xTicks(); track t.v) {
          <text [attr.x]="t.x" [attr.y]="h - 6" text-anchor="middle" class="fill-ink-muted text-[15px]">{{ t.v }} km</text>
        }
        <path [attr.d]="area()" class="fill-go/15" />
        <path [attr.d]="line()" fill="none" class="stroke-go" stroke-width="2.5" stroke-linejoin="round" />
        @if (hover(); as c) {
          <line [attr.x1]="c.x" [attr.x2]="c.x" [attr.y1]="pad.top" [attr.y2]="h - pad.bottom" class="stroke-ink" stroke-width="1" />
          <circle [attr.cx]="c.x" [attr.cy]="c.y" r="6" class="fill-go stroke-ground" stroke-width="2" />
        }
      </svg>
      <p class="mt-2 flex min-h-7 flex-wrap gap-x-6 font-display text-lg tabular-nums" aria-live="polite">
        @if (hover(); as c) {
          <span>{{ c.km }} km</span><span>{{ c.ele }} m</span><span [class.text-go]="c.grade >= 5">{{ c.gradeText }} %</span>
        } @else {
          <span class="font-sans text-base text-ink-muted">Point at the profile, or focus it and use the arrow keys.</span>
        }
      </p>
    </div>
  `,
})
export class ElevationChart {
  readonly points = input.required<Point[]>();
  /** Index of the point under the cursor, shared with the map. */
  readonly cursor = model<number | null>(null);

  protected readonly w = W;
  protected readonly h = H;
  protected readonly pad = PAD;

  private readonly scale = computed(() => {
    const pts = this.points();
    const total = pts[pts.length - 1].dist || 1;
    let lo = Math.min(...pts.map((p) => p.ele));
    let hi = Math.max(...pts.map((p) => p.ele));
    // A flat route still gets 50 m of headroom, so it reads as flat instead of filling the chart.
    const span = Math.max(hi - lo, 50);
    lo -= span * 0.1;
    hi = lo + span * 1.2;
    return {
      x: (d: number) => PAD.left + (d / total) * (W - PAD.left - PAD.right),
      y: (e: number) => PAD.top + (1 - (e - lo) / (hi - lo)) * (H - PAD.top - PAD.bottom),
      total,
      lo,
      hi,
    };
  });

  /** At most one point per horizontal pixel or so. */
  private readonly drawn = computed(() => {
    const pts = this.points();
    const step = Math.max(1, Math.floor(pts.length / W));
    return pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
  });

  protected readonly line = computed(() => {
    const { x, y } = this.scale();
    return this.drawn()
      .map((p, i) => `${i ? 'L' : 'M'}${x(p.dist).toFixed(1)},${y(p.ele).toFixed(1)}`)
      .join('');
  });

  protected readonly area = computed(() => {
    const { x, total } = this.scale();
    const base = H - PAD.bottom;
    return `${this.line()}L${x(total)},${base}L${x(0)},${base}Z`;
  });

  protected readonly yTicks = computed(() => {
    const { y, lo, hi } = this.scale();
    const step = niceStep((hi - lo) / 5);
    const ticks = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push({ v, y: y(v) });
    return ticks;
  });

  protected readonly xTicks = computed(() => {
    const { x, total } = this.scale();
    const step = niceStep(total / 1000 / 6);
    const ticks = [];
    for (let v = 0; v <= total / 1000; v += step) ticks.push({ v: +v.toFixed(1), x: Math.max(PAD.left + 12, x(v * 1000)) });
    return ticks;
  });

  protected readonly hover = computed(() => {
    const i = this.cursor();
    if (i === null) return null;
    const pts = this.points();
    const p = pts[i];
    const { x, y } = this.scale();
    const grade = gradeAt(pts, i);
    return { x: x(p.dist), y: y(p.ele), km: km(p.dist), ele: metres(p.ele), grade, gradeText: percent(grade) };
  });

  protected readonly label = computed(() => {
    const { lo, hi, total } = this.scale();
    return `Elevation profile, ${km(total)} km, between ${metres(lo)} and ${metres(hi)} m`;
  });

  protected pointer(e: PointerEvent): void {
    const svg = e.currentTarget as SVGSVGElement;
    const box = svg.getBoundingClientRect();
    if (!box.width) return;
    const vx = ((e.clientX - box.left) / box.width) * W;
    const d = ((vx - PAD.left) / (W - PAD.left - PAD.right)) * this.scale().total;
    this.cursor.set(indexAt(this.points(), Math.max(0, d)));
  }

  protected key(e: KeyboardEvent): void {
    const pts = this.points();
    const at = pts[this.cursor() ?? 0].dist;
    const stride = e.shiftKey ? 1000 : 100;
    const moves: Record<string, number> = { ArrowRight: at + stride, ArrowLeft: at - stride, Home: 0, End: Infinity };
    if (!(e.key in moves)) return;
    e.preventDefault();
    this.cursor.set(indexAt(pts, Math.max(0, moves[e.key])));
  }
}

/** 1, 2 or 5 times a power of ten, at least raw. */
function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
}

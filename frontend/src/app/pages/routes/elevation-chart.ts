import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, inject, input, model, signal } from '@angular/core';

import { BANDS, Point, bandOf, gradeAt, hoursMinutes, indexAt, km, metres, percent } from './route-data';

/** Height of a rider's name, and rows of them kept free above the profile at most. */
const ROW = 18;
const MAX_ROWS = 4;

/** The elevation profile, with a cursor the rider moves by pointer or arrow keys. */
@Component({
  selector: 'app-elevation-chart',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="relative">
      <svg
        [attr.viewBox]="'0 0 ' + w() + ' ' + h()"
        class="block w-full touch-pan-y select-none"
        tabindex="0"
        role="img"
        [attr.aria-label]="label()"
        (pointermove)="pointer($event)"
        (pointerdown)="pointer($event)"
        (pointerleave)="cursor.set(null)"
        (keydown)="key($event)"
      >
        @for (t of yTicks(); track t.v) {
          <line [attr.x1]="pad().left" [attr.x2]="w() - pad().right" [attr.y1]="t.y" [attr.y2]="t.y" class="stroke-line" stroke-dasharray="2 6" />
          <text [attr.x]="pad().left - 8" [attr.y]="t.y + 5" text-anchor="end" class="fill-ink-muted text-[13px] sm:text-[15px]">{{ t.v }} m</text>
        }
        @for (t of xTicks(); track t.v) {
          <text [attr.x]="t.x" [attr.y]="h() - 6" text-anchor="middle" class="fill-ink-muted text-[13px] sm:text-[15px]">{{ t.v }} km</text>
        }
        @for (s of slices(); track $index) {
          <path [attr.d]="s.d" [attr.fill]="s.color" fill-opacity="0.85" />
        }
        <path [attr.d]="line()" fill="none" class="stroke-ink" stroke-width="2" stroke-linejoin="round" />
        @for (r of dots(); track r.id) {
          <circle [attr.cx]="r.x" [attr.cy]="r.y" r="7" [attr.fill]="r.color" [attr.fill-opacity]="r.ghost ? 0.6 : 1" class="stroke-ground" stroke-width="2" />
          <text [attr.x]="r.labelX" [attr.y]="r.labelY" text-anchor="middle" class="fill-ink text-[14px] font-semibold" paint-order="stroke" stroke="var(--color-ground)" stroke-width="4">{{ r.name }}</text>
        }
        @if (hover(); as c) {
          <line [attr.x1]="c.x" [attr.x2]="c.x" [attr.y1]="pad().top" [attr.y2]="h() - pad().bottom" class="stroke-ink" stroke-width="1" />
          <circle [attr.cx]="c.x" [attr.cy]="c.y" r="6" class="fill-go stroke-ground" stroke-width="2" />
        }
      </svg>
      @if (hover(); as c) {
        <!-- Beside the cursor, flipped to its left past the middle so it never leaves the chart; on phones, a strip above the chart. -->
        <dl
          class="pointer-events-none absolute top-2 z-10 grid w-max max-sm:-top-2 max-sm:right-0 max-sm:left-0! max-sm:w-auto max-sm:-translate-y-full max-sm:transform-none! max-sm:px-3 max-sm:py-2 max-sm:text-xs grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl border border-line bg-raised/95 px-4 py-3 text-sm shadow-lg shadow-black/40"
          [style.left.%]="c.leftPct"
          [style.transform]="c.flip ? 'translateX(calc(-100% - 14px))' : 'translateX(14px)'"
          aria-live="polite"
        >
          <dt class="font-semibold">After</dt>
          <dd class="text-right tabular-nums sm:whitespace-nowrap">{{ c.km }} km <span class="text-ink-muted">({{ c.time }}, ↗ {{ c.climbed }} m)</span></dd>
          <dt class="font-semibold">Elevation</dt>
          <dd class="text-right tabular-nums">{{ c.ele }} m</dd>
          <dt class="font-semibold">Incline</dt>
          <dd class="flex items-center justify-end gap-2 tabular-nums">~ {{ c.gradeText }} %<span class="size-3 rounded-sm" [style.background]="c.color"></span></dd>
        </dl>
      }
      <p class="mt-2 text-sm text-ink-muted max-sm:hidden">Point at the profile, or focus it and use the arrow keys.</p>
    </div>
  `,
})
export class ElevationChart {
  readonly points = input.required<Point[]>();
  /** Index of the point under the cursor, shared with the map. */
  readonly cursor = model<number | null>(null);
  /** km/h, for the time it takes to reach the cursor. */
  readonly speed = input(0);
  /** Others on the route while riding: a dot each where they are. */
  readonly riders = input<{ id: string; name: string; distance: number; color: string; ghost: boolean }[]>([]);

  protected readonly dots = computed(() => {
    const pts = this.points();
    const { x, y } = this.scale();
    const placed: { labelX: number; labelY: number; half: number }[] = [];
    // Names of riders close together stack upwards instead of printing over each other.
    const dots = this.labels().map((l) => {
      const dot = { ...l, x: x(l.distance), y: y(pts[indexAt(pts, l.distance)].ele), labelY: 0 };
      dot.labelY = dot.y - 13;
      for (const o of placed.filter((p) => beside(p, l)).sort((a, b) => b.labelY - a.labelY)) {
        if (Math.abs(o.labelY - dot.labelY) < ROW) dot.labelY = o.labelY - ROW;
      }
      placed.push(dot);
      return dot;
    });
    return dots.sort((a, b) => a.order - b.order); // drawn in the order given: the last one, you, on top
  });

  /** Names along the profile, kept inside the chart. */
  private readonly labels = computed(() => {
    const { left, right } = SIDES(this.w());
    const width = this.w();
    const total = this.points().at(-1)!.dist || 1;
    return this.riders()
      .map((r, order) => {
        const half = r.name.length * 3.6 + 4; // of its width, at 14 px
        const x = left + (r.distance / total) * (width - left - right);
        return { ...r, order, half, labelX: Math.max(half, Math.min(width - half, x)), labelY: 0 };
      })
      .sort((a, b) => a.labelX - b.labelX);
  });

  /** Rows of names to keep free above the profile. */
  private readonly rows = computed(() => {
    const all = this.labels();
    return Math.min(MAX_ROWS, Math.max(0, ...all.map((l, i) => 1 + all.slice(0, i).filter((o) => beside(o, l)).length)));
  });

  /** Metres climbed from the start to each point, counted like the route's total (1 m threshold). */
  private readonly climbedTo = computed(() => {
    const pts = this.points();
    const out = new Array<number>(pts.length);
    let ref = pts[0].ele;
    let sum = 0;
    pts.forEach((p, i) => {
      const d = p.ele - ref;
      if (d >= 1) sum += d;
      if (Math.abs(d) >= 1) ref = p.ele;
      out[i] = sum;
    });
    return out;
  });

  /** The view is as wide as its box, in pixels: the text keeps its size on a phone. */
  protected readonly w = signal(1000);
  protected readonly h = computed(() => Math.round(Math.max(200, Math.min(290, this.w() * 0.26))));
  protected readonly pad = computed(() => ({ ...SIDES(this.w()), top: 12 + this.rows() * ROW, bottom: 28 }));

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const watch = new ResizeObserver(([e]) => {
      const width = Math.round(e.contentRect.width);
      if (width) this.w.set(width);
    });
    watch.observe(host);
    inject(DestroyRef).onDestroy(() => watch.disconnect());
  }

  private readonly scale = computed(() => {
    const pts = this.points();
    const pad = this.pad();
    const w = this.w();
    const h = this.h();
    const total = pts[pts.length - 1].dist || 1;
    let lo = Math.min(...pts.map((p) => p.ele));
    let hi = Math.max(...pts.map((p) => p.ele));
    // A flat route still gets 50 m of headroom, so it reads as flat instead of filling the chart.
    const span = Math.max(hi - lo, 50);
    lo -= span * 0.1;
    hi = lo + span * 1.2;
    return {
      x: (d: number) => pad.left + (d / total) * (w - pad.left - pad.right),
      y: (e: number) => pad.top + (1 - (e - lo) / (hi - lo)) * (h - pad.top - pad.bottom),
      total,
      lo,
      hi,
    };
  });

  /** Indexes of the points drawn: at most one per horizontal pixel or so. */
  private readonly drawnIdx = computed(() => {
    const n = this.points().length;
    const step = Math.max(1, Math.floor(n / this.w()));
    const idx = [];
    for (let i = 0; i < n; i += step) idx.push(i);
    if (idx[idx.length - 1] !== n - 1) idx.push(n - 1);
    return idx;
  });

  private readonly drawn = computed(() => this.drawnIdx().map((i) => this.points()[i]));

  protected readonly line = computed(() => {
    const { x, y } = this.scale();
    return this.drawn()
      .map((p, i) => `${i ? 'L' : 'M'}${x(p.dist).toFixed(1)},${y(p.ele).toFixed(1)}`)
      .join('');
  });

  /** The area under the line, cut where the grade band changes and filled with that band's colour. */
  protected readonly slices = computed(() => {
    const { x, y } = this.scale();
    const pts = this.points();
    const idx = this.drawnIdx();
    const base = this.h() - this.pad().bottom;
    const out: { d: string; color: string }[] = [];
    let run: string[] = [];
    let band = -1;
    for (let k = 1; k < idx.length; k++) {
      const a = pts[idx[k - 1]];
      const b = pts[idx[k]];
      const bnd = bandOf(gradeAt(pts, idx[k]));
      if (bnd !== band && run.length) {
        out.push({ d: close(run), color: BANDS[band].color });
        run = [];
      }
      if (!run.length) run.push(`${x(a.dist).toFixed(1)},${y(a.ele).toFixed(1)}`);
      run.push(`${x(b.dist).toFixed(1)},${y(b.ele).toFixed(1)}`);
      band = bnd;
    }
    if (run.length) out.push({ d: close(run), color: BANDS[band].color });
    return out;

    function close(run: string[]): string {
      const x0 = run[0].split(',')[0];
      const x1 = run[run.length - 1].split(',')[0];
      return `M${x0},${base}L${run.join('L')}L${x1},${base}Z`;
    }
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
    const step = niceStep(total / 1000 / Math.min(6, this.w() / 70));
    const ticks = [];
    for (let v = 0; v <= total / 1000; v += step) ticks.push({ v: +v.toFixed(1), x: Math.min(this.w() - 20, Math.max(this.pad().left + 12, x(v * 1000))) });
    return ticks;
  });

  protected readonly hover = computed(() => {
    const i = this.cursor();
    if (i === null) return null;
    const pts = this.points();
    const p = pts[i];
    const { x, y } = this.scale();
    const grade = gradeAt(pts, i);
    const speed = this.speed();
    return {
      x: x(p.dist),
      y: y(p.ele),
      leftPct: (x(p.dist) / this.w()) * 100,
      flip: x(p.dist) > this.w() / 2,
      km: km(p.dist),
      time: speed > 0 ? hoursMinutes(p.dist / (speed / 3.6)) : '–',
      climbed: metres(this.climbedTo()[i]),
      ele: metres(p.ele),
      gradeText: percent(grade),
      color: BANDS[bandOf(grade)].color,
    };
  });

  protected readonly label = computed(() => {
    const { lo, hi, total } = this.scale();
    return `Elevation profile, ${km(total)} km, between ${metres(lo)} and ${metres(hi)} m`;
  });

  protected pointer(e: PointerEvent): void {
    const svg = e.currentTarget as SVGSVGElement;
    const box = svg.getBoundingClientRect();
    if (!box.width) return;
    const vx = ((e.clientX - box.left) / box.width) * this.w();
    const { left, right } = this.pad();
    const d = ((vx - left) / (this.w() - left - right)) * this.scale().total;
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

/** Room left and right of the profile, for the elevations. */
const SIDES = (width: number) => ({ left: width < 500 ? 52 : 64, right: 8 });

/** Two names that would touch on the same row. */
const beside = (a: { labelX: number; half: number }, b: { labelX: number; half: number }) => Math.abs(a.labelX - b.labelX) < a.half + b.half;

/** 1, 2 or 5 times a power of ten, at least raw. */
function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
}

import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

const SIZE = 100;
const PAD = 8;

/** The route's line alone, no map: north up, true proportions, start dot filled, finish dot hollow. */
@Component({
  selector: 'app-route-outline',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (shape(); as s) {
      <svg [attr.viewBox]="'0 0 ' + size + ' ' + size" class="block size-full" fill="none" aria-hidden="true">
        @if (done() === null) {
          <polyline [attr.points]="s.line" class="stroke-go" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
        } @else {
          <!-- As on the road: what is left in pale blue, what is ridden in green. -->
          <polyline [attr.points]="s.line" stroke="oklch(0.7 0.11 235)" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
          <polyline [attr.points]="s.line" class="stroke-go" stroke-width="1.8" stroke-linejoin="round" pathLength="1" [attr.stroke-dasharray]="done() + ' 2'" />
        }
        <circle [attr.cx]="s.start[0]" [attr.cy]="s.start[1]" r="3.5" class="fill-go" />
        <circle [attr.cx]="s.end[0]" [attr.cy]="s.end[1]" r="3.5" class="fill-surface stroke-go" stroke-width="2" vector-effect="non-scaling-stroke" />
        @for (d of s.dots; track $index) {
          <circle [attr.cx]="d.x" [attr.cy]="d.y" [attr.r]="d.r" [attr.fill]="d.color" [class]="d.me ? 'stroke-ink' : 'stroke-ground'" stroke-width="1.5" />
        }
      </svg>
    }
  `,
})
export class RouteOutline {
  /** [lat, lon] pairs. */
  readonly preview = input.required<number[][]>();
  /** Riders on it, drawn over the line; the last one on top. */
  readonly dots = input<{ lat: number; lon: number; color: string; r?: number; me?: boolean }[]>([]);
  /** Part ridden, 0 to 1; null when nobody is riding it. */
  readonly done = input<number | null>(null);

  protected readonly size = SIZE;

  protected readonly shape = computed(() => {
    const pts = this.preview();
    if (pts.length < 2) return null;
    // Equirectangular: a degree of longitude shrinks by cos(latitude), enough at route scale.
    const k = Math.cos((pts.reduce((sum, p) => sum + p[0], 0) / pts.length) * (Math.PI / 180));
    const xy = pts.map(([lat, lon]) => [lon * k, -lat]);
    const xs = xy.map((p) => p[0]);
    const ys = xy.map((p) => p[1]);
    const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
    const w = Math.max(...xs) - x0;
    const h = Math.max(...ys) - y0;
    const scale = (SIZE - 2 * PAD) / (Math.max(w, h) || 1);
    // Centre the shorter side.
    const ox = PAD + (SIZE - 2 * PAD - w * scale) / 2;
    const oy = PAD + (SIZE - 2 * PAD - h * scale) / 2;
    const at = (p: number[]) => [+(ox + (p[0] - x0) * scale).toFixed(1), +(oy + (p[1] - y0) * scale).toFixed(1)];
    const placed = xy.map(at);
    const dots = this.dots().map((d) => {
      const [x, y] = at([d.lon * k, -d.lat]);
      return { x, y, color: d.color, r: d.r ?? 4, me: d.me };
    });
    return { line: placed.map((p) => p.join(',')).join(' '), start: placed[0], end: placed[placed.length - 1], dots };
  });
}

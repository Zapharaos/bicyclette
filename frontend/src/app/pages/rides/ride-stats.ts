import { DatePipe, formatDate } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { RidesService, RoutesRide } from '@core/api';
import { hoursMinutes, km, metres } from '../routes/route-data';

/** The rider's own statistics: this period, a 12-period chart, records and routes. */
@Component({
  selector: 'app-ride-stats',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe],
  template: `
    @if (stats.error()) {
      <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">
        Your statistics could not be loaded.
        <button type="button" class="underline" (click)="stats.reload()">Retry</button>
      </p>
    }
    @if (view(); as v) {
      @if (!v.allTime.rides) {
        <p class="text-ink-muted">
          No rides yet. Your statistics appear here after your first ride.
        </p>
      } @else {
        <section aria-labelledby="stats-period-title">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h2 id="stats-period-title" class="section-title">This {{ period() }}</h2>
            <div class="flex rounded-full border border-line p-1" role="group" aria-label="Period">
              @for (p of periods; track p.id) {
                <button
                  type="button"
                  class="min-h-9 rounded-full px-4 text-sm font-medium transition-colors"
                  [class.bg-go]="period() === p.id"
                  [class.text-go-ink]="period() === p.id"
                  [class.text-ink-muted]="period() !== p.id"
                  [attr.aria-pressed]="period() === p.id"
                  (click)="period.set(p.id)"
                >
                  {{ p.label }}
                </button>
              }
            </div>
          </div>
          <div class="mt-3 grid gap-3 md:grid-cols-[1fr_20rem]">
            <dl class="grid grid-cols-2 gap-3">
              @for (t of v.current; track t.label) {
                <div class="rounded-2xl border border-line bg-surface px-3 py-2.5 sm:px-4 sm:py-3">
                  <dt class="text-sm text-ink-muted">{{ t.label }}</dt>
                  <dd class="font-display text-2xl font-semibold tabular-nums sm:text-3xl">
                    {{ t.value }}<span class="ml-1 text-base text-ink-muted">{{ t.unit }}</span>
                  </dd>
                </div>
              }
            </dl>
            <figure class="flex flex-col rounded-2xl border border-line bg-surface p-4">
              <!-- The hovered or focused bar's figures replace the caption. -->
              <figcaption class="min-h-10 text-sm text-ink-muted" aria-live="polite">
                @if (v.bars[hover() ?? -1]; as b) {
                  <span class="block font-medium text-ink">{{ b.name }}</span>
                  <span class="tabular-nums"
                    >{{ b.label }} km · {{ b.rides }} {{ b.rides === 1 ? 'ride' : 'rides' }} ·
                    {{ b.time }} h</span
                  >
                } @else {
                  <span class="block">Distance, last {{ v.bars.length }} {{ period() }}s</span>
                  <span class="text-xs">Pick a bar to see its figures</span>
                }
              </figcaption>
              <ol class="mt-3 flex min-h-24 flex-1 gap-1" (mouseleave)="hover.set(null)">
                @for (b of v.bars; track b.name; let last = $last; let i = $index) {
                  <li
                    tabindex="0"
                    class="relative flex-1 rounded-t-md outline-offset-2 focus-visible:outline-2 focus-visible:outline-go"
                    (mouseenter)="hover.set(i)"
                    (focus)="hover.set(i)"
                    (blur)="hover.set(null)"
                  >
                    <!-- The whole column answers, however short its bar. -->
                    <span class="absolute inset-x-0 bottom-0 rounded-t-md transition-colors" [class]="last || hover() === i ? 'bg-go' : 'bg-line'" [style.height.%]="b.m ? Math.max(6, b.share) : 3"></span>
                    <span class="sr-only">{{ b.name }}: {{ b.label }} km, {{ b.rides }} rides</span>
                  </li>
                }
              </ol>
              <p class="mt-1.5 flex justify-between text-xs text-ink-muted">
                <span>{{ v.bars[0].short }}</span><span>This {{ period() }}</span>
              </p>
            </figure>
          </div>
        </section>

        <section class="mt-8 sm:mt-10" aria-labelledby="stats-all-title">
          <h2 id="stats-all-title" class="section-title">All time</h2>
          <dl class="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
            @for (t of v.allTimeTiles; track t.label) {
              <div class="rounded-2xl border border-line bg-surface px-3 py-2.5 sm:px-4 sm:py-3">
                <dt class="text-sm text-ink-muted">{{ t.label }}</dt>
                <dd class="font-display text-2xl font-semibold tabular-nums sm:text-3xl">
                  {{ t.value }}<span class="ml-1 text-base text-ink-muted">{{ t.unit }}</span>
                </dd>
              </div>
            }
          </dl>
        </section>

        <section class="mt-8 sm:mt-10" aria-labelledby="stats-bests-title">
          <h2 id="stats-bests-title" class="section-title">Records</h2>
          <ul class="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            @for (b of v.bests; track b.label) {
              <li class="rounded-2xl border border-line bg-surface px-4 py-3">
                <p class="text-sm text-ink-muted">{{ b.label }}</p>
                <p class="font-display text-2xl font-semibold tabular-nums">
                  {{ b.value }}<span class="ml-1 text-base text-ink-muted">{{ b.unit }}</span>
                </p>
                <p class="truncate text-sm text-ink-muted">
                  {{ b.ride.routeName }} · {{ b.ride.startedAt | date: 'd MMM y' }}
                </p>
              </li>
            }
          </ul>
        </section>

        <section class="mt-8 sm:mt-10" aria-labelledby="stats-routes-title">
          <h2 id="stats-routes-title" class="section-title">By route</h2>
          <div class="mt-3 overflow-x-auto rounded-2xl border border-line bg-surface">
            <table class="w-full text-left">
              <thead class="text-sm text-ink-muted">
                <tr>
                  <th scope="col" class="px-4 py-2.5 font-medium">Route</th>
                  <th scope="col" class="px-4 py-2.5 text-right font-medium">Rides</th>
                  <th scope="col" class="px-4 py-2.5 text-right font-medium">Finished</th>
                  <th scope="col" class="px-4 py-2.5 text-right font-medium">Best time</th>
                </tr>
              </thead>
              <tbody class="tabular-nums">
                @for (r of v.routes; track r.routeId ?? r.routeName) {
                  <tr class="border-t border-line">
                    <td class="px-4 py-2.5">{{ r.routeName }}</td>
                    <td class="px-4 py-2.5 text-right">{{ r.rides }}</td>
                    <td class="px-4 py-2.5 text-right">{{ r.completed }}</td>
                    <td class="px-4 py-2.5 text-right">
                      {{ r.bestDurationS ? hoursMinutes(r.bestDurationS) : '—' }}
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        </section>
      }
    }
  `,
})
export class RideStats {
  private readonly api = inject(RidesService);
  protected readonly Math = Math;
  protected readonly hoursMinutes = hoursMinutes;
  protected readonly periods = [
    { id: 'week', label: 'Week' },
    { id: 'month', label: 'Month' },
    { id: 'year', label: 'Year' },
  ] as const;
  protected readonly period = signal<'week' | 'month' | 'year'>('week');
  /** Index of the bar under the pointer or keyboard focus. */
  protected readonly hover = signal<number | null>(null);
  private readonly tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

  protected readonly stats = rxResource({
    params: () => this.period(),
    stream: ({ params }) => this.api.getRideStats(params, this.tz),
  });

  protected readonly view = computed(() => {
    // value() throws while the resource is in error; the template shows Retry instead.
    if (!this.stats.hasValue()) return null;
    const s = this.stats.value();
    const unit = this.period();
    const name = { week: "'Week of' d MMM y", month: 'MMMM y', year: 'y' }[unit];
    const short = { week: 'd MMM', month: 'MMM', year: 'y' }[unit];
    const bars = s.series.map((p) => {
      // 'YYYY-MM-DD' with a time is read as local midnight, so the right day is shown.
      const start = new Date(`${p.start}T00:00`);
      return {
        m: p.distanceM,
        rides: p.rides,
        time: hoursMinutes(p.durationS),
        name: formatDate(start, name, 'en'),
        short: formatDate(start, short, 'en'),
      };
    });
    const top = Math.max(1, ...bars.map((b) => b.m));
    const cur = s.series.at(-1)!;
    const best = (
      label: string,
      ride: RoutesRide | undefined,
      value: (r: RoutesRide) => string,
      unit: string,
    ) => (ride ? [{ label, ride, value: value(ride), unit }] : []);
    return {
      allTime: s.allTime,
      bars: bars.map((b) => ({ ...b, share: (b.m / top) * 100, label: km(b.m) })),
      current: [
        { label: 'Rides', value: String(cur.rides), unit: '' },
        { label: 'Distance', value: km(cur.distanceM), unit: 'km' },
        { label: 'Time', value: hoursMinutes(cur.durationS), unit: 'h' },
        { label: 'Climbing', value: metres(cur.elevationGainM), unit: 'm' },
      ],
      allTimeTiles: [
        { label: 'Rides', value: String(s.allTime.rides), unit: '' },
        { label: 'Distance', value: km(s.allTime.distanceM), unit: 'km' },
        { label: 'Time', value: hoursMinutes(s.allTime.durationS), unit: 'h' },
        { label: 'Climbing', value: metres(s.allTime.elevationGainM), unit: 'm' },
      ],
      bests: [
        ...best('Longest ride', s.bests.longest, (r) => km(r.distanceM), 'km'),
        ...best('Most climbing', s.bests.mostElevation, (r) => metres(r.elevationGainM), 'm'),
        ...best(
          'Best average power',
          s.bests.avgPower,
          (r) => String(Math.round(r.avgPowerW)),
          'W',
        ),
        ...best('Best average speed', s.bests.avgSpeed, (r) => r.avgSpeedKmh.toFixed(1), 'km/h'),
      ],
      routes: s.routes,
    };
  });
}

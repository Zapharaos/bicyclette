import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import {
  LucideArrowDownRight,
  LucideArrowDownToLine,
  LucideArrowLeft,
  LucideArrowUpRight,
  LucideArrowUpToLine,
  LucideGauge,
  LucideMoveHorizontal,
  LucideTimer,
  LucideTrendingUp,
} from '@lucide/angular';

import { RoutesService } from '@core/api';
import { ElevationChart } from './elevation-chart';
import { RouteMap } from './route-map';
import { BANDS, difficulty, gradeBands, hoursMinutes, km, metres, percent } from './route-data';

@Component({
  selector: 'app-route-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    ElevationChart,
    RouteMap,
    LucideArrowLeft,
    LucideTimer,
    LucideMoveHorizontal,
    LucideGauge,
    LucideArrowUpRight,
    LucideArrowDownRight,
    LucideArrowUpToLine,
    LucideArrowDownToLine,
    LucideTrendingUp,
  ],
  template: `
    <main class="page">
      <a routerLink="/routes" class="inline-flex min-h-11 items-center gap-2 text-ink-muted hover:text-ink">
        <svg lucideArrowLeft class="size-5" aria-hidden="true"></svg> All routes
      </a>
      @if (route.error()) {
        <p class="mt-6 rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">This route could not be loaded. It may have been deleted.</p>
      }
      @if (route.value(); as r) {
        <div class="mt-2 flex flex-wrap items-end gap-4">
          <h1 class="page-title flex-1 break-words">{{ r.name }}</h1>
          <button type="button" class="btn-quiet disabled:opacity-60" [disabled]="busy()" (click)="remove(r.id, r.name)">Delete</button>
        </div>

        <ul class="mt-5 flex flex-wrap items-center gap-x-6 gap-y-3 font-display text-2xl font-semibold tabular-nums" aria-label="Route summary">
          <li class="rounded-md bg-ink px-2.5 py-0.5 font-sans text-sm font-semibold text-ground" title="Our rating, from distance and climbing">{{ rating() }}</li>
          <li class="flex items-center gap-2" [title]="r.durationEstimated ? 'Estimated: this file had no planned times' : 'Planned time from the file'">
            <svg lucideTimer class="size-6 text-ink-muted" aria-hidden="true"></svg>
            <span class="sr-only">Duration</span>{{ r.durationEstimated ? '≈ ' : '' }}{{ duration() }}
          </li>
          <li class="flex items-center gap-2">
            <svg lucideMoveHorizontal class="size-6 text-ink-muted" aria-hidden="true"></svg>
            <span class="sr-only">Distance</span>{{ km(r.distanceM) }}<span class="text-lg text-ink-muted">km</span>
          </li>
          <li class="flex items-center gap-2">
            <svg lucideGauge class="size-6 text-ink-muted" aria-hidden="true"></svg>
            <span class="sr-only">Average speed</span>{{ speed() }}<span class="text-lg text-ink-muted">km/h</span>
          </li>
          <li class="flex items-center gap-2">
            <svg lucideArrowUpRight class="size-6 text-ink-muted" aria-hidden="true"></svg>
            <span class="sr-only">Uphill</span>{{ metres(r.elevationGainM) }}<span class="text-lg text-ink-muted">m</span>
          </li>
          <li class="flex items-center gap-2">
            <svg lucideArrowDownRight class="size-6 text-ink-muted" aria-hidden="true"></svg>
            <span class="sr-only">Downhill</span>{{ metres(r.elevationLossM) }}<span class="text-lg text-ink-muted">m</span>
          </li>
        </ul>

        <section class="mt-8" aria-labelledby="map-title">
          <h2 id="map-title" class="font-display text-2xl font-semibold uppercase">Map</h2>
          <app-route-map class="mt-3" [points]="r.points" [cursor]="cursor()" />
        </section>

        <section class="mt-8" aria-labelledby="profile-title">
          <h2 id="profile-title" class="font-display text-2xl font-semibold uppercase">Elevation</h2>
          <dl class="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            @for (s of elevationStats(); track s.label) {
              <div class="rounded-2xl border border-line bg-surface px-4 py-3">
                <dt class="flex items-center gap-2 text-sm text-ink-muted">
                  @switch (s.icon) {
                    @case ('up') { <svg lucideArrowUpRight class="size-4" aria-hidden="true"></svg> }
                    @case ('down') { <svg lucideArrowDownRight class="size-4" aria-hidden="true"></svg> }
                    @case ('high') { <svg lucideArrowUpToLine class="size-4" aria-hidden="true"></svg> }
                    @case ('low') { <svg lucideArrowDownToLine class="size-4" aria-hidden="true"></svg> }
                    @case ('steep') { <svg lucideTrendingUp class="size-4" aria-hidden="true"></svg> }
                  }
                  {{ s.label }}
                </dt>
                <dd class="font-display text-3xl font-semibold tabular-nums">{{ s.value }}<span class="ml-1 text-lg text-ink-muted">{{ s.unit }}</span></dd>
              </div>
            }
          </dl>
          <div class="mt-3 rounded-2xl border border-line bg-surface p-3 md:p-5">
            <app-elevation-chart [points]="r.points" [(cursor)]="cursor" />
          </div>

          <h3 class="mt-6 text-lg font-semibold">Gradients</h3>
          <ul class="mt-2 grid gap-2">
            @for (b of bands(); track b.label) {
              <li class="grid grid-cols-[7.5rem_1fr_5rem] items-center gap-3">
                <span class="flex items-center gap-2 text-ink-muted"><span class="size-3 rounded-full" [style.background]="b.color"></span>{{ b.label }}</span>
                <span class="h-3 overflow-hidden rounded-full bg-raised">
                  <span class="block h-full rounded-full" [style.background]="b.color" [style.width.%]="b.share"></span>
                </span>
                <span class="text-right tabular-nums">{{ b.km }} km</span>
              </li>
            }
          </ul>
        </section>
      }
    </main>
  `,
})
export class RouteDetail {
  private readonly api = inject(RoutesService);
  private readonly router = inject(Router);
  /** From the URL (withComponentInputBinding). */
  readonly id = input.required<string>();

  protected readonly route = rxResource({ params: () => this.id(), stream: ({ params }) => this.api.getRoute(params) });
  protected readonly cursor = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly km = km;
  protected readonly metres = metres;

  protected readonly rating = computed(() => {
    const r = this.route.value();
    return r ? difficulty(r.distanceM, r.elevationGainM) : '';
  });
  protected readonly duration = computed(() => hoursMinutes(this.route.value()?.durationS ?? 0));
  protected readonly speed = computed(() => {
    const r = this.route.value();
    return r && r.durationS > 0 ? percent(r.distanceM / r.durationS * 3.6) : '–';
  });

  protected readonly elevationStats = computed(() => {
    const r = this.route.value();
    if (!r) return [];
    return [
      { icon: 'up', label: 'Uphill', value: metres(r.elevationGainM), unit: 'm' },
      { icon: 'down', label: 'Downhill', value: metres(r.elevationLossM), unit: 'm' },
      { icon: 'high', label: 'Highest point', value: metres(r.maxElevationM), unit: 'm' },
      { icon: 'low', label: 'Lowest point', value: metres(r.minElevationM), unit: 'm' },
      { icon: 'steep', label: 'Steepest', value: percent(r.maxGrade), unit: '%' },
    ];
  });

  protected readonly bands = computed(() => {
    const r = this.route.value();
    if (!r) return [];
    const total = r.distanceM || 1;
    return gradeBands(r.points).map((m, i) => ({ label: BANDS[i].label, color: BANDS[i].color, km: km(m), share: (m / total) * 100 }));
  });

  protected remove(id: string, name: string): void {
    if (!confirm(`Delete "${name}"? This cannot be undone.`)) return;
    this.busy.set(true);
    this.api.deleteRoute(id).subscribe({
      next: () => this.router.navigate(['/routes']),
      error: () => this.busy.set(false),
    });
  }
}

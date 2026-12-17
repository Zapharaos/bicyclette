import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';

import { RoutesService } from '@core/api';
import { ElevationChart } from './elevation-chart';
import { RouteMap } from './route-map';
import { gradeBands, km, metres, percent } from './route-data';

@Component({
  selector: 'app-route-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, ElevationChart, RouteMap],
  template: `
    <main class="page">
      <a routerLink="/routes" class="text-ink-muted hover:text-ink">← All routes</a>
      @if (route.error()) {
        <p class="mt-6 rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">This route could not be loaded. It may have been deleted.</p>
      }
      @if (route.value(); as r) {
        <div class="mt-3 flex flex-wrap items-end gap-4">
          <h1 class="page-title flex-1 break-words">{{ r.name }}</h1>
          <button type="button" class="btn-quiet disabled:opacity-60" [disabled]="busy()" (click)="remove(r.id, r.name)">Delete</button>
        </div>

        <dl class="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          @for (s of stats(); track s.label) {
            <div class="rounded-2xl border border-line bg-surface px-4 py-3">
              <dt class="text-sm text-ink-muted">{{ s.label }}</dt>
              <dd class="font-display text-3xl font-semibold tabular-nums">{{ s.value }}<span class="ml-1 text-lg text-ink-muted">{{ s.unit }}</span></dd>
            </div>
          }
        </dl>

        <section class="mt-8" aria-labelledby="profile-title">
          <h2 id="profile-title" class="font-display text-2xl font-semibold uppercase">Elevation</h2>
          <div class="mt-3 rounded-2xl border border-line bg-surface p-3 md:p-5">
            <app-elevation-chart [points]="r.points" [(cursor)]="cursor" />
          </div>
        </section>

        <section class="mt-8" aria-labelledby="map-title">
          <h2 id="map-title" class="font-display text-2xl font-semibold uppercase">Map</h2>
          <app-route-map class="mt-3" [points]="r.points" [cursor]="cursor()" />
        </section>

        <section class="mt-8" aria-labelledby="grades-title">
          <h2 id="grades-title" class="font-display text-2xl font-semibold uppercase">Gradients</h2>
          <ul class="mt-3 grid gap-2">
            @for (b of bands(); track b.label) {
              <li class="grid grid-cols-[7rem_1fr_5rem] items-center gap-3">
                <span class="text-ink-muted">{{ b.label }}</span>
                <span class="h-3 overflow-hidden rounded-full bg-raised">
                  <span class="block h-full rounded-full bg-go" [style.width.%]="b.share"></span>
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

  protected readonly stats = computed(() => {
    const r = this.route.value();
    if (!r) return [];
    return [
      { label: 'Distance', value: km(r.distanceM), unit: 'km' },
      { label: 'Climbing', value: metres(r.elevationGainM), unit: 'm' },
      { label: 'Descent', value: metres(r.elevationLossM), unit: 'm' },
      { label: 'Highest', value: metres(r.maxElevationM), unit: 'm' },
      { label: 'Lowest', value: metres(r.minElevationM), unit: 'm' },
      { label: 'Steepest', value: percent(r.maxGrade), unit: '%' },
    ];
  });

  protected readonly bands = computed(() => {
    const r = this.route.value();
    if (!r) return [];
    const total = r.distanceM || 1;
    return gradeBands(r.points).map((b) => ({ label: b.label, km: km(b.metres), share: (b.metres / total) * 100 }));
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

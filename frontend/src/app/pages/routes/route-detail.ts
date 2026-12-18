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
import { ask } from '@core/ui/confirm';

import { FriendsService, GroupRidesService, RidesService, RoutesService } from '@core/api';
import { map } from 'rxjs';
import { RideList } from '../rides/ride-list';
import { ElevationChart } from './elevation-chart';
import { RouteMap } from './route-map';
import { BANDS, difficulty, gradeBands, hoursMinutes, km, metres, percent, saveRouteSpeed, storedRouteSpeed } from './route-data';

@Component({
  selector: 'app-route-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    ElevationChart,
    RouteMap,
    RideList,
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
        <div class="mt-2 flex flex-wrap items-end gap-3 sm:gap-4">
          <h1 class="page-title basis-full break-words max-sm:text-3xl sm:flex-1 sm:basis-auto">{{ r.name }}</h1>
          @if (r.mine) {
            <a [routerLink]="['/ride', r.id]" class="btn-go">Ride this route</a>
            <button type="button" class="btn-quiet" (click)="inviting.set(!inviting())" [attr.aria-expanded]="inviting()">Ride with friends</button>
            <button type="button" class="btn-quiet disabled:opacity-60" [disabled]="busy()" (click)="remove(r.id, r.name)">Delete</button>
          } @else {
            <!-- A friend's route: riding it needs a copy of your own, where your rides are saved. -->
            <button type="button" class="btn-go disabled:opacity-60" [disabled]="busy()" (click)="copy(r.id)">Copy to my routes</button>
          }
        </div>

        @if (inviting()) {
          <form class="mt-4 rounded-2xl border border-line bg-surface p-4" (submit)="$event.preventDefault(); rideTogether(r.id)">
            <h2 class="font-semibold">Who rides with you?</h2>
            @if (friends.value(); as list) {
              @if (list.length) {
                <ul class="mt-2 flex flex-wrap gap-2">
                  @for (f of list; track f.id) {
                    <li>
                      <label class="inline-flex min-h-11 items-center gap-2 rounded-full border border-line px-4 has-checked:border-go has-checked:text-go">
                        <input type="checkbox" class="accent-(--color-go)" [checked]="invited().has(f.id)" (change)="toggleInvite(f.id)" />{{ f.displayName }}
                      </label>
                    </li>
                  }
                </ul>
                <button type="submit" class="btn-go mt-3 disabled:opacity-60" [disabled]="!invited().size || busy()">Invite and open the ride</button>
              } @else {
                <p class="mt-1 text-ink-muted">No friends yet. <a routerLink="/friends" class="underline">Add one</a> first.</p>
              }
            }
          </form>
        }

        <ul class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 font-display text-xl font-semibold tabular-nums sm:mt-5 sm:gap-x-6 sm:gap-y-3 sm:text-2xl" aria-label="Route summary">
          <li class="rounded-md bg-ink px-2.5 py-0.5 font-sans text-sm font-semibold text-ground" title="Our rating, from distance and climbing">{{ rating() }}</li>
          <li class="flex items-center gap-2" title="Time at the average speed">
            <svg lucideTimer class="size-5 text-ink-muted sm:size-6" aria-hidden="true"></svg>
            <span class="sr-only">Duration</span>{{ duration() }}
          </li>
          <li class="flex items-center gap-2">
            <svg lucideMoveHorizontal class="size-5 text-ink-muted sm:size-6" aria-hidden="true"></svg>
            <span class="sr-only">Distance</span>{{ km(r.distanceM) }}<span class="text-base text-ink-muted sm:text-lg">km</span>
          </li>
          <li>
            <label class="flex items-center gap-2" title="Your average speed: the time follows it">
              <svg lucideGauge class="size-5 text-ink-muted sm:size-6" aria-hidden="true"></svg>
              <span class="sr-only">Average speed</span>
              <input
                type="number"
                min="5"
                max="60"
                step="0.5"
                inputmode="decimal"
                class="min-h-11 w-[5.5ch] rounded-lg border border-line bg-raised px-1.5 text-center font-display tabular-nums [appearance:textfield] hover:border-ink [&::-webkit-inner-spin-button]:appearance-none"
                [value]="speed()"
                (change)="setSpeed(r.id, $any($event.target))"
              />
              <span class="text-base text-ink-muted sm:text-lg">km/h</span>
            </label>
          </li>
          <li class="flex items-center gap-2">
            <svg lucideArrowUpRight class="size-5 text-ink-muted sm:size-6" aria-hidden="true"></svg>
            <span class="sr-only">Uphill</span>{{ metres(r.elevationGainM) }}<span class="text-base text-ink-muted sm:text-lg">m</span>
          </li>
          <li class="flex items-center gap-2">
            <svg lucideArrowDownRight class="size-5 text-ink-muted sm:size-6" aria-hidden="true"></svg>
            <span class="sr-only">Downhill</span>{{ metres(r.elevationLossM) }}<span class="text-base text-ink-muted sm:text-lg">m</span>
          </li>
        </ul>

        <app-route-map class="mt-4 sm:mt-6" [points]="r.points" [cursor]="cursor()" />

        <section class="mt-8" aria-labelledby="profile-title">
          <h2 id="profile-title" class="section-title">Elevation</h2>
          <dl class="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            @for (s of elevationStats(); track s.label) {
              <div class="rounded-2xl border border-line bg-surface px-3 py-2.5 sm:px-4 sm:py-3">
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
                <dd class="font-display text-2xl font-semibold tabular-nums sm:text-3xl">{{ s.value }}<span class="ml-1 text-lg text-ink-muted">{{ s.unit }}</span></dd>
              </div>
            }
          </dl>
          <div class="mt-3 rounded-2xl border border-line bg-surface p-3 md:p-5">
            <app-elevation-chart [points]="r.points" [speed]="speed()" [(cursor)]="cursor" />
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

        <section class="mt-8" aria-labelledby="history-title">
          <h2 id="history-title" class="section-title">Your rides here</h2>
          @if (rides.value(); as list) {
            <app-ride-list class="mt-3 block" [rides]="list" [showRoute]="false" />
          }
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
  private readonly ridesApi = inject(RidesService);
  protected readonly rides = rxResource({ params: () => this.id(), stream: ({ params }) => this.ridesApi.listRides(params) });
  protected readonly cursor = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly km = km;
  protected readonly metres = metres;

  protected readonly rating = computed(() => {
    const r = this.route.value();
    return r ? difficulty(r.distanceM, r.elevationGainM) : '';
  });
  /** The rider's own speed for this route, if they changed it. */
  private readonly customSpeed = signal<{ id: string; kmh: number } | null>(null);
  /** km/h: the rider's or their latest ride's here, else the one the file plans (or our estimate). */
  protected readonly speed = computed(() => {
    const r = this.route.value();
    if (!r) return 0;
    const lastRide = this.rides.value()?.[0];
    const stored = storedRouteSpeed(r.id) || (lastRide ? Math.round(lastRide.avgSpeedKmh * 10) / 10 : 0);
    const custom = this.customSpeed();
    return custom?.id === r.id ? custom.kmh : (stored > 0 ? stored : Math.round((r.distanceM / r.durationS) * 36) / 10);
  });
  protected readonly duration = computed(() => {
    const r = this.route.value();
    return r && this.speed() > 0 ? hoursMinutes(r.distanceM / (this.speed() / 3.6)) : '–';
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

  protected setSpeed(id: string, field: HTMLInputElement): void {
    const kmh = field.valueAsNumber;
    if (!(kmh >= 5 && kmh <= 60)) {
      field.value = String(this.speed());
      return;
    }
    saveRouteSpeed(id, kmh);
    this.customSpeed.set({ id, kmh });
  }

  private readonly groupApi = inject(GroupRidesService);
  private readonly friendsApi = inject(FriendsService);
  protected readonly inviting = signal(false);
  protected readonly friends = rxResource({
    params: () => this.inviting() || undefined,
    stream: () => this.friendsApi.listFriends().pipe(map((l) => l.filter((f) => f.status === 'friend'))),
  });
  protected readonly invited = signal(new Set<string>());

  protected toggleInvite(id: string): void {
    this.invited.update((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected rideTogether(routeId: string): void {
    this.busy.set(true);
    this.groupApi.createGroupRide({ routeId, friendIds: [...this.invited()] }).subscribe({
      next: (g) => void this.router.navigate(['/ride', g.routeId], { queryParams: { group: g.id } }),
      error: () => this.busy.set(false),
    });
  }

  protected copy(id: string): void {
    this.busy.set(true);
    this.api.copyRoute(id).subscribe({
      next: (c) => {
        this.busy.set(false);
        void this.router.navigate(['/routes', c.id]);
      },
      error: () => this.busy.set(false),
    });
  }

  protected async remove(id: string, name: string): Promise<void> {
    if (!(await ask(`Delete "${name}"? This cannot be undone.`, 'Delete', 'Cancel', true))) return;
    this.busy.set(true);
    this.api.deleteRoute(id).subscribe({
      next: () => this.router.navigate(['/routes']),
      error: () => this.busy.set(false),
    });
  }
}

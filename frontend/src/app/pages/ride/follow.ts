import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { rxResource, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { catchError, exhaustMap, of, timeout, timer } from 'rxjs';

import { RidesService, RoutesLiveRide, RoutesService } from '@core/api';
import { keepAwake } from '@core/ui/keep-awake';
import { ElevationChart } from '../routes/elevation-chart';
import { BANDS, bandOf, gradeAt, indexAt, km, percent } from '../routes/route-data';
import { clock } from './ride-physics';
import { RoadView } from './road-view';

/** Seconds without news before we stop moving the rider on and say so. */
const LOST_S = 5;

/** Where the rider is now: moved on from the last shared distance at the shared speed, for a few seconds at most. */
export function followedDistance(r: RoutesLiveRide, sinceReceivedS: number): number {
  return r.running ? r.distanceM + r.speedMs * Math.min(LOST_S, r.ageS + sinceReceivedS) : r.distanceM;
}

/** The ride being ridden on the rider's other device (the one holding the Bluetooth sensors), read-only. */
@Component({
  selector: 'app-follow',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RoadView, ElevationChart],
  template: `
    @if (live(); as l) {
      <main class="mx-auto flex max-w-3xl flex-col gap-3 p-3 md:p-5">
        <h1 class="truncate font-display text-2xl leading-tight font-semibold uppercase">{{ road()?.name ?? 'Your ride' }}</h1>
        @if (lost()) {
          <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-2" role="alert">Connection lost, trying again. Your ride goes on on the other device.</p>
        } @else if (l.finished) {
          <p class="rounded-xl border border-go/60 bg-go/10 px-4 py-2 font-medium" role="status">Finish! End the ride on the other device to save it.</p>
        } @else if (!l.running) {
          <p class="rounded-xl border border-line bg-surface px-4 py-2" role="status">Paused. Resume on the other device.</p>
        }
        <div class="grid gap-3 short:grid-cols-2">
          <div class="relative h-[38dvh] short:h-auto">
            @if (road(); as r) {
              <app-road-view class="absolute inset-0" [points]="r.points" [distance]="distance()" [cadence]="legCadence()" [speed]="l.running ? l.speedMs : 0" />
            } @else if (route.error()) {
              <p class="p-4 text-ink-muted">The road could not be loaded. <button type="button" class="min-h-11 underline" (click)="route.reload()">Retry</button></p>
            }
          </div>
          <section class="overflow-hidden rounded-2xl border border-line bg-surface" aria-label="Live numbers">
            <p class="flex justify-between px-4 pt-3 text-sm text-ink-muted"><span>Speed</span><span>Time <span class="ml-1 font-display text-2xl leading-none font-semibold text-ink tabular-nums">{{ time() }}</span></span></p>
            <p class="px-4 pb-2 font-display text-8xl leading-none font-semibold tabular-nums short:text-6xl">{{ (l.running ? l.speedMs * 3.6 : 0).toFixed(1) }}<span class="ml-1 text-3xl text-ink-muted">km/h</span></p>
            <dl class="grid grid-cols-3 gap-px border-t border-line bg-line">
              @for (n of numbers(); track n.label) {
                <div class="bg-surface px-4 py-2">
                  <dt class="text-sm text-ink-muted">{{ n.label }}</dt>
                  <dd class="font-display text-3xl font-semibold tabular-nums" [style.color]="n.color">{{ n.value }}<span class="ml-1 text-base text-ink-muted">{{ n.unit }}</span></dd>
                </div>
              }
            </dl>
          </section>
        </div>
        @if (road(); as r) {
          <div class="rounded-2xl border border-line bg-surface p-2">
            <app-elevation-chart [points]="r.points" [riders]="me()" />
          </div>
        }
      </main>
    } @else {
      <main class="page">
        <h1 class="page-title">Follow your ride</h1>
        <p class="mt-4 max-w-[52ch] text-ink-muted" role="status">{{ lost() ? 'The server cannot be reached. Trying again…' : 'Nothing to follow yet. Start a ride on the device with your trainer, signed in to the same account: it shows up here by itself.' }}</p>
        <a routerLink="/ride" class="btn-quiet mt-6">Back to Ride</a>
      </main>
    }
  `,
})
export class Follow {
  private readonly rides = inject(RidesService);
  private readonly routes = inject(RoutesService);

  protected readonly live = signal<RoutesLiveRide | null>(null);
  private heardAt = performance.now();
  protected readonly lost = signal(false);
  /** Glides towards where the rider is, so the road does not step at each update. */
  protected readonly distance = signal(0);

  private readonly routeId = computed(() => this.live()?.routeId);
  protected readonly route = rxResource({ params: () => this.routeId(), stream: ({ params }) => this.routes.getRoute(params) });
  /** value() throws when the route could not be loaded. */
  protected readonly road = computed(() => (this.route.hasValue() ? this.route.value() : undefined));

  protected readonly index = computed(() => {
    const r = this.road();
    return r ? indexAt(r.points, this.distance()) : null;
  });
  /** A dot on the profile, moved at each update rather than each frame. */
  protected readonly me = computed(() => [{ id: 'me', name: 'You', distance: this.live()?.distanceM ?? 0, color: 'var(--color-go)', ghost: false }]);
  /** As on the riding screen: a steady 85 when nothing measures the cadence. */
  protected readonly legCadence = computed(() => {
    const l = this.live();
    return l?.running ? l.cadenceRpm || (l.speedMs > 0.5 ? 85 : 0) : 0;
  });
  protected readonly time = computed(() => clock(this.live()?.elapsedS ?? 0));
  protected readonly numbers = computed(() => {
    const l = this.live();
    if (!l) return [];
    const r = this.road();
    const i = this.index();
    const grade = r && i !== null ? gradeAt(r.points, i) : 0;
    return [
      { label: 'Power', value: Math.round(l.running ? l.powerW : 0), unit: 'W' },
      { label: 'Cadence', value: Math.round(l.cadenceRpm) || '–', unit: 'rpm' },
      { label: 'HR', value: Math.round(l.heartRateBpm) || '–', unit: 'bpm' },
      { label: 'Grade', value: percent(grade), unit: '%', color: BANDS[bandOf(grade)].color },
      { label: 'Done', value: km(l.distanceM), unit: 'km' },
      { label: 'To go', value: r ? km(Math.max(0, r.distanceM - l.distanceM)) : '–', unit: 'km' },
    ];
  });

  constructor() {
    keepAwake();
    timer(0, 1000)
      .pipe(
        // undefined: no answer. null: nobody is riding.
        exhaustMap(() => this.rides.getLiveRide().pipe(timeout(LOST_S * 1000), catchError(() => of(undefined)))),
        takeUntilDestroyed(),
      )
      .subscribe((l) => {
        if (l === undefined) return;
        this.heardAt = performance.now();
        this.live.set(l);
      });
    let frame = 0;
    const draw = () => {
      const since = (performance.now() - this.heardAt) / 1000;
      this.lost.set(since > LOST_S);
      const l = this.live();
      if (l) {
        const target = Math.min(this.road()?.distanceM ?? Infinity, followedDistance(l, since));
        const off = target - this.distance();
        this.distance.set(Math.abs(off) > 50 || Math.abs(off) < 0.01 ? target : this.distance() + off * 0.1);
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    inject(DestroyRef).onDestroy(() => cancelAnimationFrame(frame));
  }
}

import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { catchError, exhaustMap, map, of, timeout, timer } from 'rxjs';

import { RidesService, RoutesLiveRide, RoutesService } from '@core/api';
import { ask } from '@core/ui/confirm';
import { RouteOutline } from '../routes/route-outline';
import { hoursMinutes, km, metres } from '../routes/route-data';
import { loadRideInProgress, saveRideInProgress } from './ride-physics';

/** Start of the week (Monday 00:00) or month holding t, local time, `back` periods earlier. */
function periodStart(t: Date, unit: 'week' | 'month', back = 0): number {
  if (unit === 'month') return new Date(t.getFullYear(), t.getMonth() - back, 1).getTime();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate() - ((t.getDay() + 6) % 7) - back * 7).getTime();
}

@Component({
  selector: 'app-ride',
  imports: [RouterLink, RouteOutline, DatePipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ride.html',
})
export class Ride {
  private readonly routesApi = inject(RoutesService);
  private readonly ridesApi = inject(RidesService);
  protected readonly routes = rxResource({ stream: () => this.routesApi.listRoutes() });
  protected readonly rides = rxResource({ stream: () => this.ridesApi.listRides() });
  protected readonly unfinished = signal(loadRideInProgress());
  /** The ride being ridden on another screen: shared every half second, so an older one was just left. */
  private readonly live = rxResource({
    stream: () =>
      timer(0, 3000).pipe(
        exhaustMap(() => this.ridesApi.getLiveRide().pipe(timeout(5000), catchError(() => of(null)))),
        // The first answer may still be the ride left a moment ago on this very screen: wait for the next to tell.
        map((l, i) => (l && l.ageS < 2 && (i > 0 || !this.isMine(l)) ? l : null)),
      ),
  });
  protected readonly elsewhere = computed(() => this.live.value() ?? null);
  /** The unfinished ride to resume, unless another window of this browser is riding it. */
  protected readonly paused = computed(() => {
    const l = this.elsewhere();
    return l && this.isMine(l) ? null : this.unfinished();
  });
  private isMine(l: RoutesLiveRide): boolean {
    const mine = this.unfinished();
    return !!mine && Date.parse(mine.startedAt) === Date.parse(l.startedAt);
  }
  protected readonly km = km;
  protected readonly metres = metres;
  protected readonly hoursMinutes = hoursMinutes;
  protected readonly Math = Math;
  protected readonly periods = [{ id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }] as const;

  /** Each route with what the rider did on it: rides, best average, last time. */
  protected readonly list = computed(() => {
    const rides = this.rides.value() ?? [];
    return (this.routes.value() ?? []).map((route) => {
      const mine = rides.filter((r) => r.routeId === route.id);
      return {
        route,
        count: mine.length,
        best: mine.length ? Math.max(...mine.map((r) => r.avgSpeedKmh)) : 0,
        last: mine[0]?.startedAt ?? null,
      };
    });
  });

  /** The route to offer first: the last one ridden, else the newest. */
  protected readonly next = computed(() => {
    const lastId = this.rides.value()?.[0]?.routeId;
    const all = this.list();
    return all.find((x) => x.route.id === lastId) ?? all[0] ?? null;
  });

  protected readonly period = signal<'week' | 'month'>('week');
  protected readonly query = signal('');
  protected readonly order = signal<'recent' | 'most' | 'last'>('recent');

  /** Your routes as searched and ordered: newest imported, most ridden, or last ridden first. */
  protected readonly shown = computed(() => {
    const q = this.query().trim().toLowerCase();
    const rows = this.list().filter((x) => x.route.name.toLowerCase().includes(q));
    if (this.order() === 'most') return rows.sort((a, b) => b.count - a.count);
    if (this.order() === 'last') return rows.sort((a, b) => (b.last ?? '').localeCompare(a.last ?? ''));
    return rows;
  });

  /** This period's totals and the distance of each of the last 8 periods, oldest first. */
  protected readonly stats = computed(() => {
    const unit = this.period();
    const rides = this.rides.value() ?? [];
    const now = new Date();
    const current = periodStart(now, unit);
    const bars = Array.from({ length: 8 }, (_, i) => ({ start: periodStart(now, unit, 7 - i), m: 0 }));
    for (const r of rides) {
      const b = bars.find((w) => w.start === periodStart(new Date(r.startedAt), unit));
      if (b) b.m += r.distanceM;
    }
    const top = Math.max(1, ...bars.map((b) => b.m));
    const inPeriod = rides.filter((r) => periodStart(new Date(r.startedAt), unit) === current);
    return {
      bars: bars.map((b) => ({ ...b, share: (b.m / top) * 100, label: km(b.m) })),
      totals: [
        { label: 'Rides', value: String(inPeriod.length), unit: '' },
        { label: 'Distance', value: km(inPeriod.reduce((s, r) => s + r.distanceM, 0)), unit: 'km' },
        { label: 'Time', value: hoursMinutes(inPeriod.reduce((s, r) => s + r.durationS, 0)), unit: 'h' },
        { label: 'Climbing', value: metres(inPeriod.reduce((s, r) => s + r.elevationGainM, 0)), unit: 'm' },
      ],
    };
  });

  protected async discard(): Promise<void> {
    if (!(await ask('Discard this unfinished ride? It will not be saved.', 'Discard', 'Keep it', true))) return;
    saveRideInProgress(null);
    this.unfinished.set(null);
  }
}

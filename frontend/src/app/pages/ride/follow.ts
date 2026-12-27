import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, isDevMode, signal } from '@angular/core';
import { rxResource, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { catchError, exhaustMap, of, timeout, timer } from 'rxjs';

import { RidesService, RoutesLiveRide, RoutesService } from '@core/api';
import { ask } from '@core/ui/confirm';
import { keepAwake } from '@core/ui/keep-awake';
import { ElevationChart } from '../routes/elevation-chart';
import { DEFAULT_PROFILE, GEARS, NEUTRAL_GEAR } from './ride-physics';
import { RideNumbers, RideView } from './ride-view';

/** Seconds without news before we stop moving the rider on and say so. */
const LOST_S = 5;

/** Where the rider is now: moved on from the last shared distance at the shared speed, for a few seconds at most. */
export function followedDistance(r: RoutesLiveRide, sinceReceivedS: number): number {
  return r.running ? r.distanceM + r.speedMs * Math.min(LOST_S, r.ageS + sinceReceivedS) : r.distanceM;
}

/** The ride being ridden on the rider's other device (the one holding the Bluetooth sensors), with its gears, pause and end at hand. */
@Component({
  selector: 'app-follow',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, RideView, ElevationChart],
  template: `
    @if (live(); as l) {
      <app-ride-view
        [name]="l.routeName" [route]="road()" [numbers]="numbers()" [distance]="distance()" [legs]="legCadence()" [rivals]="rivals()" [step]="l.step" [finished]="l.finished"
        [trainer]="l.trainer" [start]="start()" [note]="!l.trainer && !dev ? 'Connect the trainer on the other screen first.' : l.elapsedS ? 'Resuming starts step ' + (l.step + 1) + '.' : ''" [problem]="problem()" [busy]="ending()" [disabled]="lost()"
        (startPause)="send(l.running ? 'pause' : 'resume')" (end)="end(l.finished)" (shift)="shiftGear($event)"
      >
        @if (lost()) {
          <p notice class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-2" role="alert">No news from the other screen, trying again.</p>
        }
        @if (route.error()) {
          <p road class="p-4 text-ink-muted">The road could not be loaded. <button type="button" class="min-h-11 underline" (click)="route.reload()">Retry</button></p>
        }
        @if (road(); as r) {
          <div class="rounded-2xl border border-line bg-surface p-2">
            <app-elevation-chart [points]="r.points" [riders]="riders()" />
          </div>
        }
      </app-ride-view>
    } @else {
      <main class="page">
        <h1 class="page-title">Follow your ride</h1>
        <p class="mt-4 max-w-[52ch] text-ink-muted" role="status">{{ lost() ? 'The server cannot be reached. Trying again…' : 'Nothing to follow yet. Open a route on the device with your trainer, signed in to the same account: it shows up here by itself.' }}</p>
        <a routerLink="/ride" class="btn-quiet mt-6">Back to Ride</a>
      </main>
    }
  `,
})
export class Follow {
  private readonly rides = inject(RidesService);
  private readonly routes = inject(RoutesService);
  private readonly router = inject(Router);
  protected readonly dev = isDevMode();
  protected readonly problem = signal('');
  /** End was asked for: the riding screen is saving. */
  protected readonly ending = signal(false);

  protected readonly live = signal<RoutesLiveRide | null>(null);
  private heardAt = performance.now();
  /** The gear asked for here, shown at once: the other screen's answer takes up to a second, and waiting for it invites a second tap. */
  private readonly askedGear = signal<number | null>(null);
  private askedAt = 0;
  protected readonly lost = signal(false);
  /** Glides towards where the rider is, so the road does not step at each update. */
  protected readonly distance = signal(0);

  private readonly routeId = computed(() => this.live()?.routeId);
  protected readonly route = rxResource({ params: () => this.routeId(), stream: ({ params }) => this.routes.getRoute(params) });
  /** value() throws when the route could not be loaded. */
  protected readonly road = computed(() => (this.route.hasValue() ? this.route.value() : undefined));

  /** Dots on the profile, moved at each update rather than each frame. */
  protected readonly riders = computed(() => {
    const l = this.live();
    return l ? [...l.rivals, { id: 'me', name: 'You', distance: l.distanceM, color: 'var(--color-go)', ghost: false }] : [];
  });
  /** The ghost and friends, moved on as much as you are: the gaps stay those of the riding screen. */
  protected readonly rivals = computed(() => {
    const l = this.live();
    if (!l) return [];
    const ahead = this.distance() - l.distanceM;
    const end = this.road()?.distanceM ?? Infinity;
    return l.rivals.map((x) => (x.moving ? { ...x, distance: Math.max(0, Math.min(end, x.distance + ahead)) } : x));
  });
  /** As on the riding screen: a steady 85 when nothing measures the cadence. */
  protected readonly legCadence = computed(() => {
    const l = this.live();
    return l?.running ? l.cadenceRpm || (l.speedMs > 0.5 ? 85 : 0) : 0;
  });
  protected readonly numbers = computed<RideNumbers>(() => {
    const l = this.live();
    return {
      running: l?.running ?? false,
      power: l?.powerW ?? 0,
      heartRate: l?.heartRateBpm ?? 0,
      cadence: l?.cadenceRpm ?? 0,
      speed: l?.speedMs ?? 0,
      gear: this.askedGear() ?? l?.gear ?? NEUTRAL_GEAR,
      distance: l?.distanceM ?? 0,
      elapsed: l?.elapsedS ?? 0,
      climbed: l?.climbedM ?? 0,
      // The rider's own numbers live on the riding screen, so the zones match it.
      ftp: l?.ftpW || DEFAULT_PROFILE.ftp,
      maxHr: l?.maxHrBpm || DEFAULT_PROFILE.maxHr,
    };
  });
  /** Friends are only there in a group ride: before its start, the one who can start it is the host. */
  protected readonly start = computed(() => {
    const l = this.live();
    if (!l || l.running || l.elapsedS) return 'ready';
    return !l.canStart ? 'waiting' : l.rivals.some((x) => !x.ghost) ? 'host' : 'ready';
  });

  constructor() {
    keepAwake();
    timer(0, 500)
      .pipe(
        // undefined: no answer. null: nobody is riding.
        exhaustMap(() => this.rides.getLiveRide(true).pipe(timeout(LOST_S * 1000), catchError(() => of(undefined)))),
        takeUntilDestroyed(),
      )
      .subscribe((l) => {
        if (l === undefined) return;
        this.heardAt = performance.now();
        this.live.set(l);
        if (l?.gear === this.askedGear() || this.heardAt - this.askedAt > LOST_S * 1000) this.askedGear.set(null);
        if (!l && this.ending()) void this.router.navigate(['/rides']);
      });
    let frame = 0;
    const draw = () => {
      const since = (performance.now() - this.heardAt) / 1000;
      const l = this.live();
      this.lost.set(since + (l?.ageS ?? 0) > LOST_S); // our connection, or the riding screen's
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

  protected shiftGear(by: number): void {
    this.askedGear.set(Math.max(1, Math.min(GEARS, this.numbers().gear + by)));
    this.askedAt = performance.now();
    this.send(by > 0 ? 'harder' : 'easier');
  }

  /** The riding screen does it within a second, and the new gear or state comes back like the rest. */
  protected send(action: 'easier' | 'harder' | 'pause' | 'resume' | 'end'): void {
    this.problem.set('');
    this.rides.commandLiveRide({ action }).pipe(timeout(LOST_S * 1000)).subscribe({
      error: () => {
        this.ending.set(false);
        this.askedGear.set(null);
        this.problem.set('That did not reach the other device. Try again.');
      },
    });
  }

  protected async end(finished: boolean): Promise<void> {
    if (!finished && !(await ask('End this ride and save it?', 'End and save', 'Keep riding'))) return;
    this.ending.set(true);
    this.send('end');
    // Still there after a while: the save failed on the riding screen, so let the rider try again.
    setTimeout(() => this.ending.set(false), 20_000);
  }
}

import { ChangeDetectionStrategy, Component, DOCUMENT, DestroyRef, computed, effect, inject, signal } from '@angular/core';
import { rxResource, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { LucideLayers, LucideMap, LucidePause, LucidePlay } from '@lucide/angular';
import { catchError, exhaustMap, of, timeout, timer } from 'rxjs';

import { RidesService, RoutesLiveRide, RoutesService } from '@core/api';
import { ask } from '@core/ui/confirm';
import { keepAwake } from '@core/ui/keep-awake';
import { ElevationChart } from '../routes/elevation-chart';
import { gradeAt, indexAt } from '../routes/route-data';
import { RouteOutline } from '../routes/route-outline';
import { hudOf, LivePanel } from './live-panel';
import { DEFAULT_PROFILE, NEUTRAL_GEAR } from './ride-physics';
import { positionAt, RoadView } from './road-view';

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
  imports: [RouterLink, RoadView, ElevationChart, RouteOutline, LivePanel, LucideLayers, LucideMap, LucidePause, LucidePlay],
  template: `
    @if (live(); as l) {
      @let h = hud();
      <main class="mx-auto flex max-w-6xl flex-col gap-3 p-3 md:p-5 short:gap-2 short:p-2">
        <header class="flex flex-wrap items-center gap-2 short:in-data-focus:hidden">
          <div class="mr-auto min-w-0">
            <h1 class="truncate font-display text-2xl font-semibold uppercase leading-tight">{{ l.routeName }}</h1>
          </div>
          @if (l.step > 1) {
            <span class="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-go/60 px-3.5 text-sm font-medium text-go"><svg lucideLayers class="size-4" aria-hidden="true"></svg>Step {{ l.step }}</span>
          }
          <div class="flex basis-full gap-2 sm:basis-auto">
            @if (!l.running && l.elapsedS >= 1) {
              <button type="button" class="btn-quiet flex-1 justify-center disabled:opacity-50 sm:flex-none" [disabled]="lost() || ending()" (click)="end(l.finished)">{{ ending() ? 'Saving…' : 'End' }}</button>
            }
            @if (!l.canStart) {
              <span class="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-line px-5 text-ink-muted sm:flex-none" role="status">Waiting for the host</span>
            } @else if (!l.finished) {
              <button type="button" class="btn-go flex-1 justify-center gap-2 disabled:opacity-50 sm:min-w-32 sm:flex-none" [disabled]="lost() || ending()" (click)="toggleRun(l.running)">
                @if (l.running) { <svg lucidePause class="size-5" aria-hidden="true"></svg> Pause } @else { <svg lucidePlay class="size-5" aria-hidden="true"></svg> {{ l.elapsedS ? 'Resume' : 'Start' }} }
              </button>
            }
          </div>
        </header>

        <div class="relative h-1.5 shrink-0 rounded-full bg-raised short:in-data-focus:hidden" role="progressbar" aria-label="Route done" [attr.aria-valuenow]="h.progress" aria-valuemin="0" aria-valuemax="100">
          <div class="h-full rounded-full bg-go transition-[width] duration-300" [style.width.%]="h.progress"></div>
          @for (x of l.rivals; track x.id) {
            <span class="absolute top-1/2 size-3 -translate-1/2 rounded-full border-2 border-ground transition-[left] duration-300" [style.background]="x.color" [style.left.%]="(x.distance / (road()?.distanceM || 1)) * 100" [title]="x.name"></span>
          }
        </div>

        @if (lost()) {
          <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-2" role="alert">No news from the other screen, trying again.</p>
        }
        @if (problem()) {
          <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-2" role="alert">{{ problem() }}</p>
        }

        <div class="grid gap-3 lg:grid-cols-[1fr_20rem] short:h-[calc(100dvh-1rem)] short:grid-cols-[1fr_18rem] short:gap-2">
          <div class="relative h-[max(8rem,calc(100dvh-37rem))] sm:h-80 lg:h-auto lg:min-h-80 short:h-auto short:min-h-0">
            @if (l.running) {
              <button type="button" class="absolute inset-0 z-10 hidden short:block" [attr.aria-label]="showTop() ? 'Hide the controls' : 'Show the controls'" (click)="showTop.update((v) => !v)">
                <span class="absolute top-3 left-16 hidden min-h-11 items-center rounded-full border border-line bg-surface/80 px-3.5 text-sm text-ink-muted short:in-data-focus:inline-flex">Controls</span>
              </button>
            }
            @if (road(); as r) {
              @if (showMap()) {
                <div class="absolute inset-0 rounded-2xl border border-line bg-ground p-6" role="img" aria-label="The whole route, with everyone on it"><app-route-outline [preview]="r.preview" [dots]="mapDots()" /></div>
              } @else {
                <app-road-view class="absolute inset-0" [points]="r.points" [distance]="distance()" [cadence]="legCadence()" [speed]="l.speedMs" [others]="rivals()" />
              }
              <div class="absolute top-3 left-3 z-20">
                <button type="button" class="grid size-11 place-items-center rounded-full border border-line bg-surface/85 text-ink-muted hover:text-ink" [attr.aria-pressed]="showMap()" [attr.aria-label]="showMap() ? 'Show the road' : 'Show the whole route'" (click)="showMap.set(!showMap())">
                  <svg lucideMap class="size-5" aria-hidden="true"></svg>
                </button>
              </div>
            } @else if (route.error()) {
              <p class="p-4 text-ink-muted">The road could not be loaded. <button type="button" class="min-h-11 underline" (click)="route.reload()">Retry</button></p>
            }
            @if (l.finished) {
              <p class="pointer-events-none absolute inset-x-0 top-1/3 text-center font-display text-3xl font-semibold uppercase tracking-wide text-go">Finish! Press End to save</p>
            } @else if (!l.running) {
              <p class="pointer-events-none absolute inset-x-0 text-center font-display text-3xl font-semibold uppercase tracking-wide text-ink/80" [class.top-1/3]="l.elapsedS" [class.top-1/4]="!l.elapsedS">{{ l.elapsedS ? 'Paused' : !l.canStart ? 'Waiting for the host' : l.trainer ? 'Pedal to start' : 'Press Start' }}</p>
              @if (l.elapsedS) { <p class="pointer-events-none absolute inset-x-0 top-1/3 mt-12 text-center text-ink-muted">Resuming starts step {{ l.step + 1 }}.</p> }
            }
          </div>
          <app-live-panel [hud]="h" [gear]="l.gear" [disabled]="lost()" (shift)="send($event > 0 ? 'harder' : 'easier')" />
        </div>
        @if (road(); as r) {
          <div class="rounded-2xl border border-line bg-surface p-2">
            <app-elevation-chart [points]="r.points" [riders]="riders()" />
          </div>
        }
      </main>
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
  protected readonly problem = signal('');
  /** End was asked for: the riding screen is saving. */
  protected readonly ending = signal(false);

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
  protected readonly hud = computed(() => {
    const l = this.live();
    const r = this.road();
    const i = this.index();
    return hudOf({
      total: r?.distanceM ?? 0,
      grade: r && i !== null ? gradeAt(r.points, i) : 0,
      running: l?.running ?? false,
      power: l?.powerW ?? 0,
      heartRate: l?.heartRateBpm ?? 0,
      cadence: l?.cadenceRpm ?? 0,
      speed: l?.speedMs ?? 0,
      gear: l?.gear ?? NEUTRAL_GEAR,
      distance: l?.distanceM ?? 0,
      elapsed: l?.elapsedS ?? 0,
      climbed: l?.climbedM ?? 0,
      // The rider's own numbers live on the riding screen, so the zones match it.
      ftp: l?.ftpW || DEFAULT_PROFILE.ftp,
      maxHr: l?.maxHrBpm || DEFAULT_PROFILE.maxHr,
    });
  });
  protected readonly showMap = signal(false);
  protected readonly mapDots = computed(() => {
    const r = this.road();
    if (!r) return [];
    return [...this.rivals().map((x) => ({ ...positionAt(r.points, x.distance), color: x.color, r: 3.5 })), { ...positionAt(r.points, this.distance()), color: 'var(--color-go)', r: 5 }];
  });
  /** As on the riding screen: on a short screen the header and menu hide while riding; a tap on the road shows them. */
  protected readonly showTop = signal(false);
  private readonly focus = computed(() => !!this.live()?.running && !this.showTop() && !this.lost());

  constructor() {
    keepAwake();
    const root = inject(DOCUMENT).documentElement;
    effect(() => root.toggleAttribute('data-focus', this.focus()));
    inject(DestroyRef).onDestroy(() => root.removeAttribute('data-focus'));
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

  protected toggleRun(running: boolean): void {
    this.showTop.set(false);
    this.send(running ? 'pause' : 'resume');
  }

  /** The riding screen does it within a second, and the new gear or state comes back like the rest. */
  protected send(action: 'easier' | 'harder' | 'pause' | 'resume' | 'end'): void {
    this.problem.set('');
    this.rides.commandLiveRide({ action }).pipe(timeout(LOST_S * 1000)).subscribe({
      error: () => {
        this.ending.set(false);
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

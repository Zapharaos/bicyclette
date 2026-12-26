import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { rxResource, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { LucideChevronDown, LucideChevronUp, LucidePause, LucidePlay } from '@lucide/angular';
import { catchError, exhaustMap, of, timeout, timer } from 'rxjs';

import { RidesService, RoutesLiveRide, RoutesService } from '@core/api';
import { ask } from '@core/ui/confirm';
import { keepAwake } from '@core/ui/keep-awake';
import { ElevationChart } from '../routes/elevation-chart';
import { BANDS, bandOf, gradeAt, indexAt, km, percent } from '../routes/route-data';
import { clock, GEARS } from './ride-physics';
import { RoadView } from './road-view';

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
  imports: [RouterLink, RoadView, ElevationChart, LucideChevronDown, LucideChevronUp, LucidePause, LucidePlay],
  template: `
    @if (live(); as l) {
      <main class="mx-auto flex max-w-3xl flex-col gap-3 p-3 md:p-5">
        <h1 class="truncate font-display text-2xl leading-tight font-semibold uppercase">{{ road()?.name ?? 'Your ride' }}</h1>
        @if (lost()) {
          <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-2" role="alert">No news from the other screen, trying again.</p>
        } @else if (l.finished) {
          <p class="rounded-xl border border-go/60 bg-go/10 px-4 py-2 font-medium" role="status">Finish! Press End to save.</p>
        } @else if (!l.elapsedS && !l.running) {
          <p class="rounded-xl border border-line bg-surface px-4 py-2" role="status">{{ !l.canStart ? 'In the group, waiting for the host to start.' : l.trainer ? 'Ready: press Start, or just pedal.' : 'Ready: press Start here or on the other screen.' }}</p>
        } @else if (!l.running) {
          <p class="rounded-xl border border-line bg-surface px-4 py-2" role="status">Paused</p>
        }
        @if (problem()) {
          <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-2" role="alert">{{ problem() }}</p>
        }
        <div class="grid gap-3 short:grid-cols-2">
          <div class="relative h-[32dvh] short:h-auto">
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
        <!-- Always in reach, above the menu: this is what the rider touches while riding. -->
        <div class="sticky bottom-[4.5rem] z-10 flex items-stretch gap-2 rounded-2xl border border-line bg-surface p-2 md:bottom-3">
          <button type="button" class="grid min-h-16 flex-1 place-items-center rounded-xl bg-raised active:bg-line disabled:opacity-35" aria-label="Easier gear" [disabled]="lost() || l.gear <= 1" (click)="send('easier')"><svg lucideChevronDown class="size-8" aria-hidden="true"></svg></button>
          <p class="w-14 self-center text-center text-xs text-ink-muted">Gear<span class="block font-display text-4xl leading-none font-semibold text-ink tabular-nums" aria-live="polite">{{ l.gear }}</span></p>
          <button type="button" class="grid min-h-16 flex-1 place-items-center rounded-xl bg-raised active:bg-line disabled:opacity-35" aria-label="Harder gear" [disabled]="lost() || l.gear >= gears" (click)="send('harder')"><svg lucideChevronUp class="size-8" aria-hidden="true"></svg></button>
          @if (!l.running && l.elapsedS >= 1) {
            <button type="button" class="btn-quiet justify-center disabled:opacity-50" [disabled]="lost() || ending()" (click)="end(l.finished)">{{ ending() ? 'Saving…' : 'End' }}</button>
          }
          @if (!l.finished) {
            <button type="button" class="btn-go justify-center disabled:opacity-50" [disabled]="lost() || ending() || !l.canStart" [attr.aria-label]="l.running ? 'Pause' : l.elapsedS ? 'Resume' : null" (click)="send(l.running ? 'pause' : 'resume')">
              @if (l.running) { <svg lucidePause class="size-6" aria-hidden="true"></svg> } @else { <svg lucidePlay class="size-6" aria-hidden="true"></svg> }
              @if (!l.elapsedS && !l.running) { <span class="ml-2">Start</span> }
            </button>
          }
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
  protected readonly gears = GEARS;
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
    timer(0, 500)
      .pipe(
        // undefined: no answer. null: nobody is riding.
        exhaustMap(() => this.rides.getLiveRide().pipe(timeout(LOST_S * 1000), catchError(() => of(undefined)))),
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

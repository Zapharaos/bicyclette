import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { catchError, exhaustMap, filter, fromEvent, map, merge, of, timeout, timer } from 'rxjs';

import { RidesService, RoutesLiveRide } from '@core/api';
import { km } from '../routes/route-data';

const KEY = 'screen-id';

/** This tab, across reloads, so it neither follows itself nor loses its ride. Not randomUUID: it needs HTTPS. */
export const SCREEN_ID = sessionStorage.getItem(KEY) ?? Math.random().toString(36).slice(2);
sessionStorage.setItem(KEY, SCREEN_ID);

/** On every page: the ride open on another of the rider's screens, one tap away. */
@Component({
  selector: 'app-join-ride',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (elsewhere(); as l) {
      <a routerLink="/ride/live" class="sticky top-0 z-20 flex items-center gap-3 border-b border-go/60 bg-surface px-4 py-2 transition-colors hover:bg-raised">
        <span class="size-2.5 shrink-0 rounded-full bg-go motion-safe:animate-pulse" aria-hidden="true"></span>
        <span class="min-w-0 flex-1">
          <span class="block truncate font-semibold">{{ l.routeName }}</span>
          <span class="block truncate text-sm text-ink-muted tabular-nums">{{ l.running ? 'Riding now' : l.finished ? 'Finished' : l.elapsedS ? 'Paused' : 'Ready to start' }} on your other screen{{ l.elapsedS ? ' · ' + km(l.distanceM) + ' km' : '' }}</span>
        </span>
        <span class="btn-go">Join</span>
      </a>
    }
  `,
})
export class JoinRide {
  private readonly rides = inject(RidesService);
  private readonly router = inject(Router);
  protected readonly km = km;
  private readonly live = signal<RoutesLiveRide | null>(null);
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map((e) => e.urlAfterRedirects)), { initialValue: this.router.url });
  /** On the riding or following screen: nothing to join. */
  private readonly riding = computed(() => this.url().startsWith('/ride/'));
  protected readonly elsewhere = computed(() => {
    const l = this.live();
    // Shared every 3 s at least: an older one was just closed.
    return l && l.screenId !== SCREEN_ID && l.ageS < 8 && !this.riding() ? l : null;
  });

  constructor() {
    // Asks nothing while hidden or riding, and at once when the rider comes back to the tab.
    merge(timer(0, 3000), fromEvent(document, 'visibilitychange'))
      .pipe(exhaustMap(() => document.hidden || this.riding() ? of(null) : this.rides.getLiveRide().pipe(timeout(5000), catchError(() => of(null)))), takeUntilDestroyed())
      .subscribe((l) => this.live.set(l));
  }
}

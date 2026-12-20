import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';

import { RidesService } from '@core/api';
import { hoursMinutes, km } from '../routes/route-data';
import { RideList } from './ride-list';
import { RideStats } from './ride-stats';
import { FriendRides } from './friend-rides';

@Component({
  selector: 'app-rides',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RideList, RideStats, FriendRides],
  template: `
    <main class="page">
      <h1 class="page-title">Activities</h1>
      <p class="page-lede">Every ride you finished or ended, with how it went.</p>
      <div class="tabs mt-5 w-fit sm:mt-6" role="group" aria-label="Activities view">
        <button
          type="button"
          class="tab"
          [attr.aria-pressed]="tab() === 'rides'"
          (click)="tab.set('rides')"
        >
          <span class="tab-label">Rides</span>
        </button>
        <button
          type="button"
          class="tab"
          [attr.aria-pressed]="tab() === 'stats'"
          (click)="tab.set('stats')"
        >
          <span class="tab-label">Statistics</span>
        </button>
        <button
          type="button"
          class="tab"
          [attr.aria-pressed]="tab() === 'friends'"
          (click)="tab.set('friends')"
        >
          <span class="tab-label">Friends</span>
        </button>
      </div>
      @if (tab() === 'stats') {
        <app-ride-stats class="mt-6 block" />
      } @else if (tab() === 'friends') {
        <app-friend-rides class="mt-6 block" />
      } @else {
        @if (rides.error()) {
          <p class="mt-6 rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">
            Your rides could not be loaded.
            <button type="button" class="underline" (click)="rides.reload()">Retry</button>
          </p>
        }
        @if (rides.value(); as list) {
          @if (list.length) {
            <dl class="mt-5 grid grid-cols-3 gap-2 sm:mt-6 sm:gap-3">
              @for (t of totals(); track t.label) {
                <div class="rounded-2xl border border-line bg-surface px-3 py-2.5 sm:px-4 sm:py-3">
                  <dt class="text-sm text-ink-muted">{{ t.label }}</dt>
                  <dd
                    class="font-display text-2xl font-semibold whitespace-nowrap tabular-nums sm:text-3xl"
                  >
                    {{ t.value }}
                  </dd>
                </div>
              }
            </dl>
          }
          <app-ride-list class="mt-6 block" [rides]="list" [openExport]="export()" (deleted)="rides.reload()" />
        }
      }
    </main>
  `,
})
export class Rides {
  private readonly api = inject(RidesService);
  /** ?export= after a ride is saved: its export sheet opens. */
  readonly export = input<string>();
  protected readonly tab = signal<'rides' | 'stats' | 'friends'>('rides');
  protected readonly rides = rxResource({ stream: () => this.api.listRides() });
  protected readonly totals = computed(() => {
    const list = this.rides.value() ?? [];
    return [
      { label: 'Rides', value: String(list.length) },
      { label: 'Distance', value: `${km(list.reduce((s, r) => s + r.distanceM, 0))} km` },
      { label: 'Time', value: hoursMinutes(list.reduce((s, r) => s + r.durationS, 0)) },
    ];
  });
}

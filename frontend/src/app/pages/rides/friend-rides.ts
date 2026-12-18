import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { DatePipe, DecimalPipe } from '@angular/common';
import { RouterLink } from '@angular/router';

import { RidesService } from '@core/api';
import { Avatar } from '../friends/avatar';
import { hoursMinutes, km } from '../routes/route-data';

/** The friends' latest rides; a route still there links to it, to look at or copy. */
@Component({
  selector: 'app-friend-rides',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, DecimalPipe, RouterLink, Avatar],
  template: `
    @if (rides.error()) {
      <p class="rounded-xl border border-stop/60 bg-stop/10 px-4 py-3" role="alert">
        Your friends' rides could not be loaded.
        <button type="button" class="underline" (click)="rides.reload()">Retry</button>
      </p>
    }
    @if (rides.value(); as list) {
      @if (list.length === 0) {
        <p class="rounded-2xl border border-line bg-surface p-5 text-ink-muted">
          No rides from friends yet. <a routerLink="/friends" class="underline">Add a friend</a>
        </p>
      } @else {
        <ul class="divide-y divide-line rounded-2xl border border-line bg-surface">
          @for (r of list; track r.id) {
            <li class="flex items-center gap-3 px-4 py-3">
              <app-avatar [url]="r.riderAvatarUrl" [name]="r.riderName" />
              <div class="min-w-0 flex-1">
                <p class="truncate">
                  <span class="font-semibold">{{ r.riderName }}</span> rode
                  @if (r.routeId) {
                    <a [routerLink]="['/routes', r.routeId]" class="underline underline-offset-4 hover:text-go">{{ r.routeName }}</a>
                  } @else {
                    {{ r.routeName }}
                  }
                </p>
                <p class="text-sm text-ink-muted">{{ r.startedAt | date: 'd MMM y, HH:mm' }}</p>
              </div>
              <p class="text-right tabular-nums">
                {{ km(r.distanceM) }} km · {{ hoursMinutes(r.durationS) }}
                <span class="block text-sm text-ink-muted">{{ r.avgPowerW | number: '1.0-0' }} W avg</span>
              </p>
            </li>
          }
        </ul>
      }
    }
  `,
})
export class FriendRides {
  private readonly api = inject(RidesService);
  protected readonly rides = rxResource({ stream: () => this.api.listFriendRides() });
  protected readonly km = km;
  protected readonly hoursMinutes = hoursMinutes;
}

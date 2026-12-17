import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';

import { RoutesRide } from '@core/api';
import { hoursMinutes, km, metres } from '../routes/route-data';

/** Rides with their performance, newest first; the route name links back to the route. */
@Component({
  selector: 'app-ride-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink],
  template: `
    @if (rides().length === 0) {
      <p class="rounded-2xl border border-line bg-surface p-5 text-ink-muted">No rides yet.</p>
    } @else {
      <div class="overflow-x-auto rounded-2xl border border-line bg-surface">
        <table class="w-full text-left tabular-nums">
          <thead class="text-sm text-ink-muted">
            <tr class="border-b border-line">
              <th scope="col" class="px-4 py-3 font-medium">Date</th>
              @if (showRoute()) { <th scope="col" class="px-4 py-3 font-medium">Route</th> }
              <th scope="col" class="px-4 py-3 text-right font-medium">Time</th>
              <th scope="col" class="px-4 py-3 text-right font-medium">km</th>
              <th scope="col" class="px-4 py-3 text-right font-medium">Avg km/h</th>
              <th scope="col" class="px-4 py-3 text-right font-medium">Avg / max W</th>
              <th scope="col" class="px-4 py-3 text-right font-medium">Avg / max bpm</th>
              <th scope="col" class="px-4 py-3 text-right font-medium">rpm</th>
              <th scope="col" class="px-4 py-3 text-right font-medium">↗ m</th>
            </tr>
          </thead>
          <tbody>
            @for (r of rides(); track r.id) {
              <tr class="border-b border-line last:border-0">
                <td class="px-4 py-3 whitespace-nowrap">
                  {{ r.startedAt | date: 'd MMM y, HH:mm' }}
                  @if (!r.completed) { <span class="ml-1 text-sm text-ink-muted">(stopped early)</span> }
                </td>
                @if (showRoute()) {
                  <td class="px-4 py-3">
                    @if (r.routeId) { <a [routerLink]="['/routes', r.routeId]" class="underline-offset-4 hover:text-go hover:underline">{{ r.routeName }}</a> } @else { {{ r.routeName }} }
                  </td>
                }
                <td class="px-4 py-3 text-right">{{ hoursMinutes(r.durationS) }}</td>
                <td class="px-4 py-3 text-right">{{ km(r.distanceM) }}</td>
                <td class="px-4 py-3 text-right font-semibold">{{ r.avgSpeedKmh.toFixed(1) }}</td>
                <td class="px-4 py-3 text-right">{{ round(r.avgPowerW) }} / {{ round(r.maxPowerW) }}</td>
                <td class="px-4 py-3 text-right">{{ r.avgHrBpm ? round(r.avgHrBpm) + ' / ' + round(r.maxHrBpm) : '–' }}</td>
                <td class="px-4 py-3 text-right">{{ round(r.avgCadenceRpm) || '–' }}</td>
                <td class="px-4 py-3 text-right">{{ metres(r.elevationGainM) }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
  `,
})
export class RideList {
  readonly rides = input.required<RoutesRide[]>();
  readonly showRoute = input(true);
  protected readonly hoursMinutes = hoursMinutes;
  protected readonly km = km;
  protected readonly metres = metres;
  protected readonly round = Math.round;
}

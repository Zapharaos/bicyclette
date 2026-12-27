import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core';
import { LucideArrowDown, LucideArrowUp, LucideArrowUpDown, LucideChevronRight, LucideFlag, LucideFlagOff } from '@lucide/angular';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';

import { RoutesRide } from '@core/api';
import { hoursMinutes, km, metres } from '../routes/route-data';
import { RideDialog } from './ride-dialog';

type SortKey = 'startedAt' | 'routeName' | 'durationS' | 'distanceM' | 'avgSpeedKmh' | 'avgPowerW' | 'avgHrBpm' | 'avgCadenceRpm' | 'elevationGainM';

/** label heads the column; name spells it out where there is no column. */
const COLUMNS: { key: SortKey; label: string; name?: string; right?: boolean }[] = [
  { key: 'startedAt', label: 'Date' },
  { key: 'routeName', label: 'Route' },
  { key: 'durationS', label: 'Time', right: true },
  { key: 'distanceM', label: 'km', name: 'Distance', right: true },
  { key: 'avgSpeedKmh', label: 'Avg km/h', name: 'Average speed', right: true },
  { key: 'avgPowerW', label: 'Avg / max W', name: 'Average power', right: true },
  { key: 'avgHrBpm', label: 'Avg / max bpm', name: 'Average heart rate', right: true },
  { key: 'avgCadenceRpm', label: 'rpm', name: 'Average cadence', right: true },
  { key: 'elevationGainM', label: '↗ m', name: 'Climbing', right: true },
];

/** Rides with their performance, newest first; the route name links back to the route. */
@Component({
  selector: 'app-ride-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, RideDialog, LucideArrowUp, LucideArrowDown, LucideArrowUpDown, LucideFlag, LucideFlagOff, LucideChevronRight],
  template: `
    @if (rides().length === 0) {
      <p class="rounded-2xl border border-line bg-surface p-5 text-ink-muted">No rides yet.</p>
    } @else {
      <!-- The table is too wide for a phone or a tablet: there, a line or two per ride. -->
      <div class="lg:hidden">
        <div class="mb-3 flex items-center justify-end gap-2 text-sm">
          <label class="flex items-center gap-2 text-ink-muted">
            Sort by
            <select class="min-h-11 rounded-xl border border-line bg-raised px-3 text-ink" (change)="sortBy($any($event.target).value)">
              @for (c of columns(); track c.key) { <option [value]="c.key" [selected]="sortKey() === c.key">{{ c.name ?? c.label }}</option> }
            </select>
          </label>
          <button type="button" class="open border border-line" [attr.aria-label]="desc() ? 'Descending, switch to ascending' : 'Ascending, switch to descending'" (click)="desc.set(!desc())">
            @if (desc()) { <svg lucideArrowDown class="size-5" aria-hidden="true"></svg> } @else { <svg lucideArrowUp class="size-5" aria-hidden="true"></svg> }
          </button>
        </div>
        <ul class="divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
          @for (r of sorted(); track r.id) {
            <li>
              <button type="button" class="flex w-full items-center gap-3 px-4 py-3 text-left tabular-nums transition-colors hover:bg-raised" (click)="selected.set(r)">
                <span class="min-w-0 flex-1">
                  @if (showRoute()) { <span class="block truncate font-semibold">{{ r.routeName }}</span> }
                  <span class="flex items-center gap-1.5 text-sm text-ink-muted">
                    {{ r.startedAt | date: 'd MMM y, HH:mm' }}
                    @if (r.completed) { <svg lucideFlag class="size-4 text-go" aria-hidden="true"></svg><span class="sr-only">Finished</span> } @else { <svg lucideFlagOff class="size-4" aria-hidden="true"></svg><span class="sr-only">Stopped early</span> }
                  </span>
                  <span class="mt-1 flex flex-wrap gap-x-4">
                    <span>{{ hoursMinutes(r.durationS) }} <span class="text-sm text-ink-muted">h</span></span>
                    <span>{{ km(r.distanceM) }} <span class="text-sm text-ink-muted">km</span></span>
                    <span>{{ r.avgSpeedKmh.toFixed(1) }} <span class="text-sm text-ink-muted">km/h</span></span>
                    <span>{{ round(r.avgPowerW) }} <span class="text-sm text-ink-muted">W</span></span>
                  </span>
                </span>
                <svg lucideChevronRight class="size-5 shrink-0 text-ink-muted" aria-hidden="true"></svg>
              </button>
            </li>
          }
        </ul>
      </div>
      <!-- relative: keeps the sr-only labels inside, or they widen the whole page on phones. -->
      <div class="relative overflow-x-auto rounded-2xl max-lg:hidden border border-line bg-surface">
        <table class="w-full text-left tabular-nums">
          <thead class="text-sm text-ink-muted">
            <tr class="border-b border-line">
              @for (c of columns(); track c.key) {
                <th scope="col" class="px-2 py-2 font-medium" [class.text-right]="c.right" [attr.aria-sort]="sortKey() === c.key ? (desc() ? 'descending' : 'ascending') : null">
                  <button type="button" class="sort" [class.flex-row-reverse]="c.right" [class.active]="sortKey() === c.key" (click)="sortBy(c.key)">
                    {{ c.label }}
                    @if (sortKey() !== c.key) { <svg lucideArrowUpDown class="size-3.5 opacity-40" aria-hidden="true"></svg> }
                    @else if (desc()) { <svg lucideArrowDown class="size-3.5" aria-hidden="true"></svg> }
                    @else { <svg lucideArrowUp class="size-3.5" aria-hidden="true"></svg> }
                  </button>
                </th>
              }
              <th scope="col" class="w-0 px-2 py-3"><span class="sr-only">Open</span></th>
            </tr>
          </thead>
          <tbody>
            @for (r of sorted(); track r.id) {
              <tr class="ride-row border-b border-line last:border-0" (click)="selected.set(r)">
                <td class="px-4 py-3 whitespace-nowrap">
                  {{ r.startedAt | date: 'd MMM y, HH:mm' }}
                  @if (r.completed) {
                    <span class="ml-1.5 inline-flex align-[-0.125em] text-go" title="Finished the route"><svg lucideFlag class="size-4" aria-hidden="true"></svg><span class="sr-only">Finished</span></span>
                  } @else {
                    <span class="ml-1.5 inline-flex align-[-0.125em] text-ink-muted" title="Stopped before the finish"><svg lucideFlagOff class="size-4" aria-hidden="true"></svg><span class="sr-only">Stopped early</span></span>
                  }
                </td>
                @if (showRoute()) {
                  <td class="px-4 py-3">
                    <div class="max-w-64 truncate whitespace-nowrap" [title]="r.routeName">
                      @if (r.routeId) { <a [routerLink]="['/routes', r.routeId]" (click)="$event.stopPropagation()" class="underline-offset-4 hover:text-go hover:underline">{{ r.routeName }}</a> } @else { {{ r.routeName }} }
                    </div>
                  </td>
                }
                <td class="px-4 py-3 text-right">{{ hoursMinutes(r.durationS) }}</td>
                <td class="px-4 py-3 text-right">{{ km(r.distanceM) }}</td>
                <td class="px-4 py-3 text-right font-semibold">{{ r.avgSpeedKmh.toFixed(1) }}</td>
                <td class="px-4 py-3 text-right">{{ round(r.avgPowerW) }} / {{ round(r.maxPowerW) }}</td>
                <td class="px-4 py-3 text-right">{{ r.avgHrBpm ? round(r.avgHrBpm) + ' / ' + round(r.maxHrBpm) : '–' }}</td>
                <td class="px-4 py-3 text-right">{{ round(r.avgCadenceRpm) || '–' }}</td>
                <td class="px-4 py-3 text-right">{{ metres(r.elevationGainM) }}</td>
                <td class="px-2 py-1 text-right">
                  <!-- The whole row opens the ride; this button is the keyboard and screen-reader way in. -->
                  <button type="button" class="open" [attr.aria-label]="'Open the ride of ' + (r.startedAt | date: 'd MMM y, HH:mm')" (click)="$event.stopPropagation(); selected.set(r)">
                    <svg lucideChevronRight class="size-5" aria-hidden="true"></svg>
                  </button>
                </td>
              </tr>
            }
          </tbody>
        </table>
      </div>
    }
    <app-ride-dialog [ride]="selected()" (closed)="selected.set(null)" (deleted)="deleted.emit($event)" />
  `,
  styles: `
    .sort {
      display: inline-flex; align-items: center; gap: 0.25rem; min-height: 2.75rem; padding: 0 0.5rem;
      border-radius: 0.5rem; white-space: nowrap; transition: background 0.15s, color 0.15s;
    }
    .sort:hover { background: var(--color-raised); color: var(--color-ink); }
    .sort.active { color: var(--color-go); }
    .ride-row { cursor: pointer; transition: background 0.15s; }
    .ride-row:hover { background: var(--color-raised); }
    .ride-row:hover .open { color: var(--color-go); }
    .open {
      display: inline-grid; place-items: center; width: 2.75rem; height: 2.75rem; border-radius: 9999px;
      color: var(--color-ink-muted); cursor: pointer; transition: color 0.15s;
    }
  `,
})
export class RideList {
  readonly rides = input.required<RoutesRide[]>();
  readonly showRoute = input(true);
  /** A ride was deleted from its dialog. */
  readonly deleted = output<string>();
  /** Opens this ride, right after it was saved. */
  readonly openExport = input<string>();

  /** The ride shown in the dialog. */
  protected readonly selected = signal<RoutesRide | null>(null);

  constructor() {
    let opened = false;
    effect(() => {
      const ride = this.rides().find((r) => r.id === this.openExport());
      if (ride && !opened) {
        opened = true;
        this.selected.set(ride);
      }
    });
  }

  protected readonly sortKey = signal<SortKey>('startedAt');
  protected readonly desc = signal(true);
  protected readonly columns = computed(() =>
    COLUMNS.filter((c) => this.showRoute() || c.key !== 'routeName'),
  );
  protected readonly sorted = computed(() => {
    const key = this.sortKey();
    const dir = this.desc() ? -1 : 1;
    return [...this.rides()].sort((a, b) => {
      const x = a[key] ?? 0;
      const y = b[key] ?? 0;
      return (typeof x === 'string' ? x.localeCompare(String(y)) : Number(x) - Number(y)) * dir;
    });
  });

  /** First click sorts biggest (or newest) first, the next one flips it. */
  protected sortBy(key: SortKey): void {
    if (this.sortKey() === key) this.desc.update((d) => !d);
    else {
      this.sortKey.set(key);
      this.desc.set(key !== 'routeName');
    }
  }
  protected readonly hoursMinutes = hoursMinutes;
  protected readonly km = km;
  protected readonly metres = metres;
  protected readonly round = Math.round;
}

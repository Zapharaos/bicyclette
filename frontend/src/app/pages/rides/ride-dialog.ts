import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { DatePipe } from '@angular/common';
import { rxResource } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { LucideArrowUpRight, LucideFlag, LucideFlagOff, LucideGauge, LucideHeartPulse, LucideMerge, LucideMoveHorizontal, LucideRefreshCw, LucideTimer, LucideTrash2, LucideX, LucideZap } from '@lucide/angular';
import { ask } from '@core/ui/confirm';

import { RidesService, RoutesRide, RoutesService, RoutesStep } from '@core/api';
import { RouteMap } from '../routes/route-map';
import { hoursMinutes, km, metres, shortDuration } from '../routes/route-data';
import { DIALOG_CLASS, ExportPanel } from './ride-export';

/** One ride from the history: its numbers, its steps (merge the ones that belong together) and its export. */
@Component({
  selector: 'app-ride-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe, RouterLink, ExportPanel, RouteMap, LucideX, LucideMerge, LucideFlag, LucideFlagOff, LucideTimer, LucideMoveHorizontal, LucideGauge, LucideArrowUpRight, LucideZap, LucideHeartPulse, LucideRefreshCw, LucideTrash2],
  template: `
    <dialog #dialog [class]="dialogClass" closedby="any" (close)="closed.emit()" aria-labelledby="ride-dialog-title">
      @if (ride(); as r) {
        <header class="sticky top-0 z-10 flex items-start gap-3 border-b border-line bg-surface px-5 py-4">
          <div class="min-w-0 flex-1">
            <h2 id="ride-dialog-title" class="truncate font-display text-2xl font-semibold uppercase leading-tight" [title]="r.routeName">
              @if (r.routeId) { <a [routerLink]="['/routes', r.routeId]" (click)="close()" class="underline-offset-4 hover:text-go hover:underline">{{ r.routeName }}</a> } @else { {{ r.routeName }} }
            </h2>
            <p class="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
              {{ r.startedAt | date: 'EEEE d MMMM y, HH:mm' }}
              @if (r.completed) {
                <span class="inline-flex items-center gap-1 text-go"><svg lucideFlag class="size-4" aria-hidden="true"></svg>Finished</span>
              } @else {
                <span class="inline-flex items-center gap-1"><svg lucideFlagOff class="size-4" aria-hidden="true"></svg>Stopped early</span>
              }
            </p>
          </div>
          <button type="button" class="close" aria-label="Close" (click)="close()"><svg lucideX class="size-5" aria-hidden="true"></svg></button>
        </header>

        <div class="flex flex-col gap-6 p-5">
          <div>
            <ul class="flex flex-wrap items-center gap-x-6 gap-y-2 font-display text-2xl font-semibold tabular-nums" aria-label="Ride summary">
              <li class="flex items-center gap-2"><svg lucideTimer class="size-6 text-ink-muted" aria-hidden="true"></svg><span class="sr-only">Time</span>{{ hoursMinutes(r.durationS) }}</li>
              <li class="flex items-center gap-2"><svg lucideMoveHorizontal class="size-6 text-ink-muted" aria-hidden="true"></svg><span class="sr-only">Distance</span>{{ km(r.distanceM) }}<span class="text-lg text-ink-muted">km</span></li>
              <li class="flex items-center gap-2"><svg lucideGauge class="size-6 text-ink-muted" aria-hidden="true"></svg><span class="sr-only">Average speed</span>{{ r.avgSpeedKmh.toFixed(1) }}<span class="text-lg text-ink-muted">km/h</span></li>
              <li class="flex items-center gap-2"><svg lucideArrowUpRight class="size-6 text-ink-muted" aria-hidden="true"></svg><span class="sr-only">Climbed</span>{{ metres(r.elevationGainM) }}<span class="text-lg text-ink-muted">m</span></li>
            </ul>
            <ul class="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-ink-muted tabular-nums" aria-label="Effort">
              <li class="flex items-center gap-1.5" title="Average / max power"><svg lucideZap class="size-4" aria-hidden="true"></svg><span class="font-semibold text-ink">{{ round(r.avgPowerW) }}</span> / {{ round(r.maxPowerW) }} W</li>
              @if (r.avgHrBpm) {
                <li class="flex items-center gap-1.5" title="Average / max heart rate"><svg lucideHeartPulse class="size-4" aria-hidden="true"></svg><span class="font-semibold text-ink">{{ round(r.avgHrBpm) }}</span> / {{ round(r.maxHrBpm) }} bpm</li>
              }
              @if (round(r.avgCadenceRpm)) {
                <li class="flex items-center gap-1.5" title="Average cadence"><svg lucideRefreshCw class="size-4" aria-hidden="true"></svg><span class="font-semibold text-ink">{{ round(r.avgCadenceRpm) }}</span> rpm</li>
              }
            </ul>
          </div>

          @if (route.value(); as rt) {
            <app-route-map class="!h-56 sm:!h-64" [points]="rt.points" [ridden]="r.distanceM" />
          }

          @if (steps().length > 1) {
            <section aria-labelledby="steps-title">
              <h3 id="steps-title" class="section-title">Steps</h3>
              <p class="mb-3 text-sm text-ink-muted">Every pause started a new step. Merge the ones that belong together.</p>
              @if (problem()) { <p class="mb-2 text-sm text-stop" role="alert">{{ problem() }}</p> }
              <ol class="overflow-hidden rounded-xl border border-line">
                @for (s of steps(); track s.n) {
                  @if (s.pauseBeforeS) {
                    <li class="flex items-center gap-3 border-y border-dashed border-line bg-ground/50 py-1 pr-2 pl-4 text-sm text-ink-muted">
                      <span class="min-w-0 flex-1">Pause · {{ duration(s.pauseBeforeS) }}</span>
                      <button type="button" class="merge" [attr.aria-label]="'Merge steps ' + (s.n - 1) + ' and ' + s.n" [disabled]="merging()" (click)="merge(s.n - 1)">
                        <svg lucideMerge class="size-4" aria-hidden="true"></svg>Merge
                      </button>
                    </li>
                  }
                  <li class="flex items-baseline gap-3 px-4 py-2.5 tabular-nums">
                    <span class="w-16 flex-none font-display text-lg font-semibold uppercase">Step {{ s.n }}</span>
                    <span class="min-w-0 flex-1 truncate text-sm text-ink-muted">{{ s.start | date: 'EEE d MMM, HH:mm' }}–{{ s.end | date: 'HH:mm' }}</span>
                    <span class="flex-none text-sm"><span class="font-semibold">{{ km(s.distanceM) }}</span> km · {{ duration(s.movingS) }}</span>
                  </li>
                }
              </ol>
            </section>
          }

          <section aria-labelledby="export-title">
            <h3 id="export-title" class="section-title">Export</h3>
            @if (r.parts) {
              <p class="mb-3 text-sm text-ink-muted">As a TCX file for any training app{{ panel()?.stravaLinkable() ? ', or straight to Strava' : '' }}.</p>
              <app-export-panel #exportRef [ride]="r" [steps]="steps()" />
            } @else {
              <p class="text-sm text-ink-muted">This ride was recorded before rides kept their data second by second, so it cannot be exported.</p>
            }
          </section>

          <div class="flex flex-wrap items-center gap-3 border-t border-line pt-4">
            @if (deleteProblem()) { <p class="min-w-0 flex-1 text-sm text-stop" role="alert">{{ deleteProblem() }}</p> }
            <button type="button" class="merge ml-auto hover:!text-stop" [disabled]="deleting()" (click)="remove()">
              <svg lucideTrash2 class="size-4" aria-hidden="true"></svg>{{ deleting() ? 'Deleting…' : 'Delete ride' }}
            </button>
          </div>
        </div>
      }
    </dialog>
  `,
  styles: `
    .section-title { margin-bottom: 0.25rem; font-family: var(--font-display); font-size: 1.125rem; font-weight: 600; text-transform: uppercase; }
    .close {
      display: inline-grid; place-items: center; width: 2.75rem; height: 2.75rem; flex: none; border-radius: 9999px;
      color: var(--color-ink-muted); transition: background 0.15s, color 0.15s;
    }
    .close:hover { background: var(--color-raised); color: var(--color-ink); }
    .merge {
      display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.75rem; padding: 0 0.875rem;
      border-radius: 9999px; color: var(--color-ink); font-weight: 500; transition: background 0.15s, color 0.15s;
    }
    .merge:hover:not(:disabled) { background: var(--color-raised); color: var(--color-go); }
    .merge:disabled { opacity: 0.5; }
  `,
})
export class RideDialog {
  private readonly api = inject(RidesService);
  private readonly routes = inject(RoutesService);
  /** The ride to show; null closes the dialog. */
  readonly ride = input<RoutesRide | null>(null);
  readonly closed = output<void>();
  /** The ride was deleted: the list should drop it. */
  readonly deleted = output<string>();

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly panel = viewChild<ExportPanel>('exportRef');
  protected readonly dialogClass = DIALOG_CLASS;
  protected readonly steps = signal<RoutesStep[]>([]);
  protected readonly merging = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly deleting = signal(false);
  protected readonly deleteProblem = signal<string | null>(null);
  protected readonly km = km;
  protected readonly duration = shortDuration;

  /** The route, for the map: none when it was deleted since. */
  protected readonly route = rxResource({
    params: () => this.ride()?.routeId ?? undefined,
    stream: ({ params }) => this.routes.getRoute(params),
  });
  protected readonly hoursMinutes = hoursMinutes;
  protected readonly metres = metres;
  protected readonly round = Math.round;

  constructor() {
    effect(() => {
      const r = this.ride();
      const d = this.dialog().nativeElement;
      this.steps.set([]);
      this.problem.set(null);
      this.deleteProblem.set(null);
      if (!r) {
        if (d.open) d.close();
        return;
      }
      if (!d.open) d.showModal();
      if (r.parts > 1) this.api.listRideSteps(r.id).subscribe({ next: (s) => this.steps.set(s), error: () => this.problem.set('The steps could not be loaded.') });
    });
  }

  protected close(): void {
    this.dialog().nativeElement.close();
  }

  protected async remove(): Promise<void> {
    const r = this.ride()!;
    if (!(await ask(`Delete this ride on ${r.routeName}? It cannot be undone.`, 'Delete', 'Keep', true))) return;
    this.deleting.set(true);
    this.deleteProblem.set(null);
    this.api.deleteRide(r.id).subscribe({
      next: () => {
        this.deleting.set(false);
        this.deleted.emit(r.id);
        this.close();
      },
      error: () => {
        this.deleting.set(false);
        this.deleteProblem.set('The ride could not be deleted. Try again in a moment.');
      },
    });
  }

  protected merge(n: number): void {
    this.merging.set(true);
    this.problem.set(null);
    this.api.mergeRideSteps(this.ride()!.id, n).subscribe({
      next: (list) => {
        this.steps.set(list);
        this.merging.set(false);
      },
      error: () => {
        this.merging.set(false);
        this.problem.set('Those steps could not be merged. Try again in a moment.');
      },
    });
  }
}

import { ChangeDetectionStrategy, Component, LOCALE_ID, computed, effect, inject, input, signal } from '@angular/core';
import { formatDate } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { LucideCheck, LucideDownload, LucideExternalLink, LucideLoaderCircle, LucideShare2, LucideUpload, LucideX } from '@lucide/angular';

import { RidesService, RoutesRide, RoutesStep, UserService } from '@core/api';
import { AuthConfigService } from '@core/auth/auth-config';
import { CurrentUser } from '@core/auth/current-user';
import { km, shortDuration } from '../routes/route-data';

/** A finished step of a ride in progress, exported before the ride is saved. */
export interface StepExport {
  name: string;
  label: string;
  samples: number[][];
  distanceM: number;
}

/** What came back from Strava, per row: the whole ride is part 0. */
type StravaState = { busy: true } | { activityId?: number } | { error: string };

const GPS_KEY = 'export-gps';

const STRAVA_ERRORS: Record<string, string> = {
  'strava-not-linked': 'Strava access ran out. Connect Strava again.',
  'strava-duplicate': 'Strava already has this ride.',
};

/** Shared look of the app's dialogs: the ride dialog and the step export sheet. */
export const DIALOG_CLASS =
  'm-auto w-[min(40rem,calc(100vw-2rem))] outline-none max-h-[90dvh] overflow-y-auto overscroll-contain whitespace-normal rounded-2xl border border-line bg-surface p-0 text-left text-ink shadow-2xl backdrop:bg-ground/80 backdrop:backdrop-blur-sm';

/**
 * Export a saved ride (whole, or one step) or a step of a ride in progress: a TCX file for any training app
 * (Garmin Connect, intervals.icu, TrainingPeaks…), or straight to Strava when the server has it.
 */
@Component({
  selector: 'app-export-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideDownload, LucideUpload, LucideCheck, LucideExternalLink, LucideLoaderCircle],
  host: { class: 'flex flex-col gap-3' },
  template: `
    <label class="flex cursor-pointer items-center gap-3 rounded-xl bg-raised/60 px-4 py-3">
      <span class="min-w-0 flex-1">
        <span class="block font-medium">Include the GPS route</span>
        <span class="block text-sm text-ink-muted">{{ gps() ? 'Shows the map and matches the real roads’ segments.' : 'No map, no real-world Strava segments.' }}</span>
      </span>
      <input type="checkbox" role="switch" class="switch" [checked]="gps()" (change)="setGps($any($event.target).checked)" />
    </label>

    <ul class="flex flex-col gap-2">
      @for (row of rows(); track row.part) {
        @let st = strava()[row.part];
        <li class="rounded-xl border border-line px-4 py-3">
          <div class="flex items-center gap-3">
            <div class="min-w-0 flex-1">
              <p class="font-medium">{{ row.label }}</p>
              <p class="truncate text-sm text-ink-muted tabular-nums" [title]="row.hint">{{ row.hint }}</p>
            </div>
            <button type="button" class="icon-btn" [attr.aria-label]="'Download ' + row.label + ' as TCX'" title="Download TCX" [disabled]="downloading() === row.part" (click)="download(row.part)">
              @if (downloading() === row.part) { <svg lucideLoaderCircle class="size-5 animate-spin" aria-hidden="true"></svg> } @else { <svg lucideDownload class="size-5" aria-hidden="true"></svg> }
            </button>
            @if (st && 'activityId' in st) {
              @if (st.activityId) {
                <a class="strava done" [href]="'https://www.strava.com/activities/' + st.activityId" target="_blank" rel="noopener" aria-label="View on Strava">
                  <svg lucideCheck class="size-4" aria-hidden="true"></svg>Strava<svg lucideExternalLink class="size-3.5" aria-hidden="true"></svg>
                </a>
              } @else {
                <span class="strava done" title="Strava is still processing it"><svg lucideCheck class="size-4" aria-hidden="true"></svg>Sent</span>
              }
            } @else if (stravaLinked()) {
              <button type="button" class="strava" [attr.aria-label]="'Send ' + row.label + ' to Strava'" [disabled]="st && 'busy' in st" (click)="send(row.part)">
                @if (st && 'busy' in st) { <svg lucideLoaderCircle class="size-4 animate-spin" aria-hidden="true"></svg> } @else { <svg lucideUpload class="size-4" aria-hidden="true"></svg> }
                Strava
              </button>
            }
          </div>
          @if (st && 'error' in st) { <p class="mt-1 text-sm text-stop" role="alert">{{ st.error }}</p> }
        </li>
      }
    </ul>

    @if ((!stravaLinked() || relink()) && stravaLinkable()) {
      <div class="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-4 py-3">
        <p class="min-w-0 flex-1 text-sm text-ink-muted">Connect Strava to send rides there in one click.</p>
        <button type="button" class="strava" [disabled]="linking()" (click)="connectStrava()">Connect Strava</button>
      </div>
    }
  `,
  styles: `
    .icon-btn {
      display: inline-grid; place-items: center; width: 2.75rem; height: 2.75rem; flex: none; border-radius: 9999px;
      border: 1px solid var(--color-line); color: var(--color-ink); transition: background 0.15s, border-color 0.15s;
    }
    .icon-btn:hover:not(:disabled) { background: var(--color-raised); border-color: var(--color-ink); }
    .icon-btn:disabled { opacity: 0.5; }
    /* Strava's orange, as their brand guidelines ask for actions that go to Strava. */
    .strava {
      display: inline-flex; align-items: center; gap: 0.375rem; min-height: 2.75rem; padding: 0 1rem; flex: none;
      border-radius: 9999px; background: #fc4c02; color: white; font-weight: 600; transition: filter 0.15s;
    }
    .strava:hover:not(:disabled) { filter: brightness(1.1); }
    .strava:disabled { opacity: 0.7; }
    .strava.done { background: transparent; color: #fc4c02; border: 1px solid #fc4c02; }
    .switch {
      appearance: none; flex: none; position: relative; width: 2.75rem; height: 1.5rem; border-radius: 9999px;
      background: var(--color-line); cursor: pointer; transition: background 0.15s;
    }
    .switch::after {
      content: ''; position: absolute; top: 0.1875rem; left: 0.1875rem; width: 1.125rem; height: 1.125rem;
      border-radius: 9999px; background: var(--color-ink); transition: translate 0.15s;
    }
    .switch:checked { background: var(--color-go); }
    .switch:checked::after { translate: 1.25rem 0; background: var(--color-go-ink); }
  `,
})
export class ExportPanel {
  private readonly api = inject(RidesService);
  private readonly users = inject(UserService);
  private readonly user = inject(CurrentUser).user;
  private readonly config = inject(AuthConfigService).config;
  private readonly locale = inject(LOCALE_ID);

  /** A saved ride, with its steps when it has several… */
  readonly ride = input<RoutesRide>();
  readonly steps = input<RoutesStep[]>([]);
  /** …or a step of the ride being ridden. */
  readonly step = input<StepExport>();

  protected readonly downloading = signal<number | null>(null);
  protected readonly strava = signal<Record<number, StravaState>>({});
  protected readonly linking = signal(false);
  /** Off unless the rider turned it on: an indoor ride on real roads should not touch real segments. */
  protected readonly gps = signal(localStorage.getItem(GPS_KEY) === 'true');
  /** Strava refused our tokens: the rider must connect again. */
  protected readonly relink = signal(false);

  protected readonly stravaLinked = computed(() => !!this.user.value()?.identities.some((i) => i.provider === 'strava'));
  readonly stravaLinkable = computed(() => !!this.config.value()?.linkable?.includes('strava'));

  /** The whole ride, then each step when there are several. */
  protected readonly rows = computed(() => {
    const step = this.step();
    if (step) return [{ part: 0, label: step.label, hint: `${km(step.distanceM)} km` }];
    const r = this.ride();
    if (!r) return [];
    const steps = this.steps();
    const many = steps.length > 1;
    const rows = [{ part: 0, label: many ? 'Whole ride' : 'Ride', hint: `${km(r.distanceM)} km${many ? ` · ${steps.length} steps as one activity` : ''}` }];
    for (const s of many ? steps : []) {
      const when = `${formatDate(s.start, 'EEE d MMM, HH:mm', this.locale)}–${formatDate(s.end, 'HH:mm', this.locale)}`;
      rows.push({ part: s.n, label: `Step ${s.n}`, hint: `${when} · ${km(s.distanceM)} km · ${shortDuration(s.movingS)}` });
    }
    return rows;
  });

  private readonly title = computed(() => this.ride()?.routeName ?? this.step()?.name ?? 'ride');

  constructor() {
    // Merging renumbers the steps: results shown for the old numbers would be wrong.
    effect(() => {
      this.steps();
      this.strava.set({});
    });
  }

  protected download(part: number): void {
    const r = this.ride();
    const step = this.step();
    this.downloading.set(part);
    const file = step ? this.api.exportStep({ name: step.name, samples: step.samples }, this.gps()) : this.api.exportRide(r!.id, part || undefined, this.gps());
    const date = step ? new Date(step.samples[0][0] * 1000).toISOString() : r!.startedAt;
    file.subscribe({
      next: (blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        const name = this.title().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'ride';
        a.download = `${name}-${date.slice(0, 10)}${part ? `-step-${part}` : ''}.tcx`;
        a.click();
        URL.revokeObjectURL(a.href);
        this.downloading.set(null);
      },
      error: () => {
        this.downloading.set(null);
        this.setStrava(part, { error: 'The file could not be made. Try again in a moment.' });
      },
    });
  }

  protected send(part: number): void {
    this.setStrava(part, { busy: true });
    const step = this.step();
    const upload = step ? this.api.uploadStepToStrava({ name: step.name, samples: step.samples }, this.gps()) : this.api.uploadRideToStrava(this.ride()!.id, part || undefined, this.gps());
    upload.subscribe({
      next: (up) => this.setStrava(part, { activityId: up.activityId }),
      error: (e: HttpErrorResponse) => {
        const code = typeof e.error === 'string' ? e.error.trim() : '';
        if (code === 'strava-not-linked') this.relink.set(true);
        this.setStrava(part, { error: STRAVA_ERRORS[code] ?? 'Strava could not take the ride. Try again in a moment.' });
      },
    });
  }

  /** Linking goes through Strava's page and lands on Settings. */
  protected connectStrava(): void {
    this.linking.set(true);
    this.users.link('strava').subscribe({
      next: ({ url }) => window.location.assign(url),
      error: () => this.linking.set(false),
    });
  }

  protected setGps(on: boolean): void {
    this.gps.set(on);
    localStorage.setItem(GPS_KEY, String(on));
  }

  private setStrava(part: number, st: StravaState): void {
    this.strava.update((s) => ({ ...s, [part]: st }));
  }
}

/** Share button for a step of the ride being ridden, opening the export in a dialog. */
@Component({
  selector: 'app-ride-export',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ExportPanel, LucideShare2, LucideX],
  template: `
    <button type="button" class="share" [attr.aria-label]="'Export ' + step().label" title="Export" (click)="sheet.showModal()">
      <svg lucideShare2 class="size-5" aria-hidden="true"></svg>
    </button>
    <dialog #sheet [class]="dialogClass" closedby="any">
      <header class="sticky top-0 z-10 flex items-start gap-3 border-b border-line bg-surface px-5 py-4">
        <div class="min-w-0 flex-1">
          <h2 class="font-display text-2xl font-semibold uppercase leading-tight">Export {{ step().label }}</h2>
          <p class="truncate text-sm text-ink-muted">{{ step().name }}</p>
        </div>
        <button type="button" class="close" aria-label="Close" (click)="sheet.close()"><svg lucideX class="size-5" aria-hidden="true"></svg></button>
      </header>
      <app-export-panel class="p-5" [step]="step()" />
    </dialog>
  `,
  styles: `
    .share, .close {
      display: inline-grid; place-items: center; width: 2.75rem; height: 2.75rem; flex: none; border-radius: 9999px;
      color: var(--color-ink-muted); transition: background 0.15s, color 0.15s;
    }
    .share:hover, .close:hover { background: var(--color-raised); color: var(--color-ink); }
  `,
})
export class RideExport {
  readonly step = input.required<StepExport>();
  protected readonly dialogClass = DIALOG_CLASS;
}
